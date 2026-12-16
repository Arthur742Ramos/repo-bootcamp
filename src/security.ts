/**
 * Security Analysis Module
 * Detects security patterns, auth flows, secrets handling, and potential concerns
 */

import { readFile } from "fs/promises";
import { readContainedFile } from "./fs-safe.js";
import { join, basename } from "path";
import type { FileInfo } from "./types.js";
import { isTestFile } from "./utils.js";
import frameworkMaps from "./data/framework-maps.json" with { type: "json" };

/**
 * Security finding severity levels
 */
export type Severity = "critical" | "high" | "medium" | "low" | "info";

/**
 * A security finding or observation
 */
export interface SecurityFinding {
  category: string;
  title: string;
  description: string;
  severity: Severity;
  file?: string;
  line?: number;
  recommendation?: string;
}

/**
 * Authentication pattern detected
 */
export interface AuthPattern {
  type: string;
  library?: string;
  files: string[];
  description: string;
}

/**
 * Security-related dependency
 */
export interface SecurityDependency {
  name: string;
  purpose: string;
  type: "auth" | "crypto" | "validation" | "security-header" | "rate-limit" | "other";
}

/**
 * Full security analysis result
 */
export interface SecurityAnalysis {
  score: number; // 0-100, higher is better
  authPatterns: AuthPattern[];
  securityDeps: SecurityDependency[];
  findings: SecurityFinding[];
  secretsHandling: {
    envFiles: string[];
    configFiles: string[];
    gitignoreSecrets: boolean;
    hasEnvExample: boolean;
  };
  headers: {
    hasHelmet: boolean;
    hasCors: boolean;
    hasCSP: boolean;
  };
  hasRateLimiting: boolean;
  hasInputValidation: boolean;
  hasSqlInjectionPrevention: boolean;
  /**
   * Number of source files actually read and scanned for patterns, capped at
   * `maxSourceFiles` (default `MAX_SECURITY_SCAN_FILES`). `0` means nothing
   * scannable was found, so a clean result is a coverage gap rather than
   * evidence of a secure codebase.
   */
  sourceFilesScanned?: number;
  /**
   * True when eligible source files were skipped (for example because the
   * `maxSourceFiles` cap was hit or a source file could not be read).
   */
  sourceFilesTruncated?: boolean;
  /**
   * Whether the project serves HTTP itself. `true` when a server framework is a
   * runtime dependency or first-party code starts a server; `false` when manifests
   * were read and showed neither; absent when there was nothing to tell from.
   * Header, rate-limiting and validation advice only applies when this is not `false`.
   */
  servesHttp?: boolean;
}

/**
 * Options controlling security pattern scanning
 */
export interface AnalyzeSecurityOptions {
  /**
   * Maximum number of eligible source files to scan for patterns.
   * Defaults to 50 for fast sampling; pass `Infinity` for exhaustive analysis
   * (such as SARIF export).
   */
  maxSourceFiles?: number;
}

import securityPackagesJson from "./data/security-packages.json" with { type: "json" };
import securityPatternsJson from "./data/security-patterns.json" with { type: "json" };

const SECURITY_PACKAGES: Record<string, SecurityDependency> = securityPackagesJson as Record<
  string,
  SecurityDependency
>;

/**
 * Patterns that might indicate security issues (loaded from JSON, compiled to RegExp)
 */
const CONCERN_PATTERNS: Array<{
  pattern: RegExp;
  title: string;
  severity: Severity;
  category: string;
  description: string;
  recommendation: string;
}> = securityPatternsJson.concernPatterns.map((p) => ({
  ...p,
  pattern: new RegExp(p.pattern, (p as { flags?: string }).flags),
  severity: p.severity as Severity,
}));

/**
 * Auth pattern detection rules (loaded from JSON, compiled to RegExp)
 */
const AUTH_PATTERNS: Array<{
  pattern: RegExp;
  type: string;
  library?: string;
  description: string;
}> = securityPatternsJson.authPatterns.map((p) => ({
  ...p,
  pattern: new RegExp(p.pattern, (p as { flags?: string }).flags),
}));

const SERVER_FRAMEWORK_NAMES = new Set(frameworkMaps.serverFrameworks);

/** Dependency names (as written in manifests) of frameworks that serve HTTP. */
const SERVER_DEPENDENCY_NAMES: string[] = Object.entries(frameworkMaps.dependencyFrameworks)
  .filter(([, framework]) => SERVER_FRAMEWORK_NAMES.has(framework))
  .map(([dep]) => dep);

/** Non-npm manifests whose dependency lists can show a server framework. */
const SERVER_MANIFESTS = [
  "requirements.txt",
  "pyproject.toml",
  "Pipfile",
  "setup.py",
  "go.mod",
  "Cargo.toml",
  "Gemfile",
];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Matches a server framework's dependency name as a whole token in manifest text. */
const SERVER_DEPENDENCY_IN_MANIFEST = new RegExp(
  `(^|[\\s"'\\[,(])(${SERVER_DEPENDENCY_NAMES.map(escapeRegExp).join("|")})(?=$|[\\s"'=<>~!\\[\\];,)@])`,
  "im"
);

/** First-party source that starts an HTTP server or builds a web app. */
const SERVER_SOURCE_PATTERNS: RegExp[] = [
  /\b(?:http|https|http2)\.createServer\s*\(/,
  /\bexpress\s*\(\s*\)/,
  /\bfastify\s*\(/,
  /\bnew\s+(?:Hono|Koa)\s*\(/,
  /\bNestFactory\.create\b/,
  /\b(?:Bun|Deno)\.serve\s*\(/,
  /\bFlask\s*\(\s*__name__/,
  /\bFastAPI\s*\(/,
  /\bhttp\.ListenAndServe(?:TLS)?\s*\(/,
  /\bgin\.(?:Default|New)\s*\(\s*\)/,
  /\becho\.New\s*\(\s*\)/,
  /\bfiber\.New\s*\(/,
  /\bHttpServer::new\b/,
  /\baxum::(?:serve|Server)\b/,
];

/** Test, fixture and example code does not show what the project itself serves. */
function isNonProductionPath(path: string): boolean {
  return (
    isTestFile(path) ||
    /(?:^|\/)(?:tests?|__tests__|__mocks__|fixtures?|examples?|mocks?|benchmarks?)\//i.test(path)
  );
}

/**
 * Analyze a repository for security patterns and concerns
 */
export async function analyzeSecurityPatterns(
  repoPath: string,
  files: FileInfo[],
  packageJson?: Record<string, unknown>,
  options?: AnalyzeSecurityOptions
): Promise<SecurityAnalysis> {
  const analysis: SecurityAnalysis = {
    score: 100,
    authPatterns: [],
    securityDeps: [],
    findings: [],
    secretsHandling: {
      envFiles: [],
      configFiles: [],
      gitignoreSecrets: false,
      hasEnvExample: false,
    },
    headers: {
      hasHelmet: false,
      hasCors: false,
      hasCSP: false,
    },
    hasRateLimiting: false,
    hasInputValidation: false,
    hasSqlInjectionPrevention: false,
  };

  // Evidence for whether the project serves HTTP, which decides whether header,
  // rate-limiting and validation advice applies. Dev dependencies do not count: an
  // HTTP client library often starts Express only in its tests.
  let manifestRead = false;
  let serverEvidence = false;
  if (packageJson) {
    manifestRead = true;
    const runtimeDeps = Object.keys((packageJson.dependencies as Record<string, string>) || {});
    serverEvidence = runtimeDeps.some((name) =>
      SERVER_DEPENDENCY_NAMES.includes(name.toLowerCase())
    );
  }

  // Check dependencies for security packages
  if (packageJson) {
    const allDeps = {
      ...((packageJson.dependencies as Record<string, string>) || {}),
      ...((packageJson.devDependencies as Record<string, string>) || {}),
    };

    for (const [name, info] of Object.entries(SECURITY_PACKAGES)) {
      if (allDeps[name]) {
        analysis.securityDeps.push(info);

        // Update analysis flags
        if (info.type === "security-header" && name === "helmet") {
          analysis.headers.hasHelmet = true;
        }
        if (info.type === "security-header" && name === "cors") {
          analysis.headers.hasCors = true;
        }
        if (info.type === "rate-limit") {
          analysis.hasRateLimiting = true;
        }
        if (info.type === "validation") {
          analysis.hasInputValidation = true;
        }
      }
    }

    // Check for ORM (SQL injection prevention)
    const orms = ["prisma", "@prisma/client", "sequelize", "typeorm", "drizzle-orm", "knex"];
    if (orms.some((orm) => allDeps[orm])) {
      analysis.hasSqlInjectionPrevention = true;
    }
  }

  // Check for env files and gitignore
  const fileNames = files.map((f) => f.path);
  analysis.secretsHandling.envFiles = fileNames.filter(
    (f) => /^\.env(\..+)?$/.test(basename(f)) && !/\.(example|sample|template)$/i.test(basename(f))
  );
  analysis.secretsHandling.hasEnvExample = fileNames.some(
    (f) => f.includes(".env.example") || f.includes(".env.sample")
  );
  analysis.secretsHandling.configFiles = fileNames.filter(
    (f) => /config\.(json|yaml|yml)$/i.test(f) && !f.includes("tsconfig")
  );

  for (const manifest of SERVER_MANIFESTS) {
    if (serverEvidence) break;
    if (!fileNames.includes(manifest)) continue;
    try {
      const content = await readContainedFile(repoPath, manifest);
      manifestRead = true;
      if (SERVER_DEPENDENCY_IN_MANIFEST.test(content)) serverEvidence = true;
    } catch {
      // Unreadable manifest: no evidence either way.
    }
  }
  if (
    !serverEvidence &&
    fileNames.some((f) => /(?:^|\/)(?:manage|wsgi|asgi)\.py$/.test(f) && !isNonProductionPath(f))
  ) {
    serverEvidence = true;
  }

  // Check .gitignore for secrets patterns
  try {
    const gitignore = await readContainedFile(repoPath, ".gitignore");
    analysis.secretsHandling.gitignoreSecrets =
      gitignore.includes(".env") || gitignore.includes("*.pem") || gitignore.includes("secrets");
  } catch {
    // No .gitignore
  }

  // Scan source files for security patterns and concerns
  const candidateSourceFiles = files.filter(
    (f) =>
      !f.isDirectory &&
      /\.(ts|js|tsx|jsx|py|go|rs|java)$/.test(f.path) &&
      !f.path.includes("node_modules") &&
      !f.path.includes(".min.")
  );
  const hasOversizedSourceFiles = candidateSourceFiles.some(
    (file) => file.size >= MAX_SECURITY_FILE_SIZE
  );
  const sourceFiles = candidateSourceFiles.filter((file) => file.size < MAX_SECURITY_FILE_SIZE);

  // Rank the most security-relevant files first so the MAX_SECURITY_SCAN_FILES cap
  // samples config/auth/db/secret code instead of whatever order the walker yielded.
  // The path tiebreak keeps the sampled subset (and therefore the score) deterministic.
  sourceFiles.sort((a, b) => {
    const byPriority = securityScanPriority(b) - securityScanPriority(a);
    return byPriority !== 0 ? byPriority : a.path.localeCompare(b.path);
  });

  const authPatternMap = new Map<string, AuthPattern>();

  const rawMax = options?.maxSourceFiles;
  const maxScanFiles =
    rawMax === Infinity
      ? sourceFiles.length
      : typeof rawMax === "number" && Number.isFinite(rawMax) && rawMax >= 0
        ? Math.floor(rawMax)
        : MAX_SECURITY_SCAN_FILES;
  const scanLimit = Math.min(sourceFiles.length, maxScanFiles);

  // Read all source files in parallel batches for performance
  const BATCH_SIZE = 10;
  let sourceFilesScanned = 0;
  for (let i = 0; i < scanLimit; i += BATCH_SIZE) {
    const batch = sourceFiles.slice(i, Math.min(i + BATCH_SIZE, scanLimit));
    const contents = await Promise.all(
      batch.map(async (file) => {
        try {
          return { file, content: await readFile(join(repoPath, file.path), "utf-8") };
        } catch {
          return null;
        }
      })
    );

    for (const result of contents) {
      if (!result) continue;
      sourceFilesScanned++;
      const { file, content } = result;

      // Check for auth patterns
      for (const { pattern, type, library, description } of AUTH_PATTERNS) {
        if (pattern.test(content)) {
          const existing = authPatternMap.get(type);
          if (existing) {
            existing.files.push(file.path);
          } else {
            authPatternMap.set(type, {
              type,
              library,
              files: [file.path],
              description,
            });
          }
        }
      }

      // Check for security concerns
      const lines = content.split("\n");
      const seenFindings = new Set<string>(analysis.findings.map((f) => `${f.title}::${f.file}`));
      for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
        const line = lines[lineIdx];

        // Skip comments and test files
        if (line.trim().startsWith("//") || line.trim().startsWith("#")) continue;
        if (file.path.includes(".test.") || file.path.includes(".spec.")) continue;

        for (const concern of CONCERN_PATTERNS) {
          if (concern.pattern.test(line)) {
            // Avoid duplicates (O(1) Set lookup)
            const key = `${concern.title}::${file.path}`;
            if (!seenFindings.has(key)) {
              seenFindings.add(key);
              analysis.findings.push({
                category: concern.category,
                title: concern.title,
                description: concern.description,
                severity: concern.severity,
                file: file.path,
                line: lineIdx + 1,
                recommendation: concern.recommendation,
              });
            }
          }
        }
      }

      // Check for CSP
      if (/Content-Security-Policy|contentSecurityPolicy/i.test(content)) {
        analysis.headers.hasCSP = true;
      }

      if (
        !serverEvidence &&
        !isNonProductionPath(file.path) &&
        SERVER_SOURCE_PATTERNS.some((pattern) => pattern.test(content))
      ) {
        serverEvidence = true;
      }
    }
  }

  analysis.authPatterns = Array.from(authPatternMap.values());
  analysis.sourceFilesScanned = sourceFilesScanned;
  if (hasOversizedSourceFiles || sourceFilesScanned < sourceFiles.length) {
    analysis.sourceFilesTruncated = true;
  }
  if (serverEvidence) analysis.servesHttp = true;
  else if (manifestRead) analysis.servesHttp = false;

  // Calculate security score
  analysis.score = calculateSecurityScore(analysis);

  return analysis;
}

/**
 * Scoring constants for security grade calculation
 */
const SEVERITY_PENALTIES: Record<Severity, number> = {
  critical: 15,
  high: 10,
  medium: 5,
  low: 2,
  info: 0,
};

const SECURITY_BONUS = {
  helmet: 5,
  cors: 2,
  csp: 5,
  rateLimiting: 5,
  inputValidation: 5,
  sqlInjectionPrevention: 5,
  gitignoreSecrets: 3,
  envExample: 2,
  noAuthCrypto: -5,
} as const;

/** Maximum number of source files to scan for security patterns */
const MAX_SECURITY_SCAN_FILES = 50;

/** Maximum file size (bytes) to scan for security patterns */
const MAX_SECURITY_FILE_SIZE = 100_000;

/** Filename/path fragments that tend to carry secrets, auth, or query-building code. */
const SECURITY_RELEVANT_NAME =
  /auth|login|logout|session|secret|credential|password|passwd|token|jwt|oauth|config|env|security|crypto|db|database|sql|query|api|server|middleware|user|account|admin|payment|billing/i;

/**
 * Rank a source file by how likely it is to hold a security-relevant pattern, so the
 * MAX_SECURITY_SCAN_FILES cap keeps the highest-value files. Higher is scanned first.
 */
function securityScanPriority(file: FileInfo): number {
  const path = file.path.toLowerCase();
  const name = basename(path);
  let priority = 0;
  if (SECURITY_RELEVANT_NAME.test(name)) priority += 10;
  else if (SECURITY_RELEVANT_NAME.test(path)) priority += 5;
  // De-prioritise tests/fixtures/examples/generated code — findings there are noise.
  if (
    /\.(?:test|spec)\./.test(name) ||
    /(?:^|\/)(?:tests?|__tests__|__mocks__|fixtures?|examples?|mocks?|dist|build|vendor)\//.test(
      path
    )
  ) {
    priority -= 8;
  }
  // Prefer first-party source over co-located config/scripts at the repo root.
  if (path.startsWith("src/")) priority += 1;
  return priority;
}

/**
 * Calculate a security score based on findings
 */
function calculateSecurityScore(analysis: SecurityAnalysis): number {
  let score = 100;

  // Deduct for findings by severity
  for (const finding of analysis.findings) {
    score -= SEVERITY_PENALTIES[finding.severity];
  }

  // Bonus for security measures
  if (analysis.headers.hasHelmet) score += SECURITY_BONUS.helmet;
  if (analysis.headers.hasCors) score += SECURITY_BONUS.cors;
  if (analysis.headers.hasCSP) score += SECURITY_BONUS.csp;
  if (analysis.hasRateLimiting) score += SECURITY_BONUS.rateLimiting;
  if (analysis.hasInputValidation) score += SECURITY_BONUS.inputValidation;
  if (analysis.hasSqlInjectionPrevention) score += SECURITY_BONUS.sqlInjectionPrevention;
  if (analysis.secretsHandling.gitignoreSecrets) score += SECURITY_BONUS.gitignoreSecrets;
  if (analysis.secretsHandling.hasEnvExample) score += SECURITY_BONUS.envExample;

  // Deduct if no auth security deps but has auth patterns
  if (analysis.authPatterns.length > 0 && !analysis.securityDeps.some((d) => d.type === "crypto")) {
    score += SECURITY_BONUS.noAuthCrypto;
  }

  return Math.max(0, Math.min(100, score));
}

/**
 * Get a letter grade from score.
 *
 * When `sourceFilesScanned` is passed and is `0`, no source was actually audited,
 * so we withhold the letter grade ("N/A") rather than implying a clean "A" from a
 * score that only ever subtracts penalties. Callers that omit the argument keep the
 * original numeric-only behaviour.
 */
export function getSecurityGrade(score: number, sourceFilesScanned?: number): string {
  if (sourceFilesScanned === 0) return "N/A";
  if (score >= 90) return "A";
  if (score >= 80) return "B";
  if (score >= 70) return "C";
  if (score >= 60) return "D";
  return "F";
}

/**
 * Generate security documentation
 */
export function generateSecurityDocs(analysis: SecurityAnalysis, projectName: string): string {
  const lines: string[] = [];
  // A `0` scan count means nothing was audited, so refuse to present a clean grade.
  const insufficientCoverage = analysis.sourceFilesScanned === 0;
  const grade = getSecurityGrade(analysis.score, analysis.sourceFilesScanned);

  lines.push("# Security Overview");
  lines.push("");
  lines.push(`Security analysis for **${projectName}**.`);
  lines.push("");

  // Score badge
  lines.push("## Security Score");
  lines.push("");
  if (insufficientCoverage) {
    lines.push(
      "⚠️ **Insufficient coverage** — no source files were scanned, so no security grade can be assigned."
    );
  } else {
    const scoreColor = analysis.score >= 80 ? "🟢" : analysis.score >= 60 ? "🟡" : "🔴";
    lines.push(`${scoreColor} **${analysis.score}/100** (Grade: ${grade})`);
  }
  lines.push("");

  // Security measures in place
  lines.push("## Security Measures");
  lines.push("");

  // Header, rate-limiting and validation advice is for code that serves requests. For
  // a library or CLI with no HTTP server, missing middleware is not a gap.
  const noHttpServer = analysis.servesHttp === false;
  const measures: string[] = [];
  if (analysis.headers.hasHelmet) measures.push("✅ Security headers (Helmet)");
  else if (!noHttpServer) measures.push("⚠️ No security headers middleware detected");

  if (analysis.headers.hasCors) measures.push("✅ CORS configured");
  if (analysis.headers.hasCSP) measures.push("✅ Content Security Policy");
  if (analysis.hasRateLimiting) measures.push("✅ Rate limiting");
  else if (!noHttpServer) measures.push("⚠️ No rate limiting detected");

  if (analysis.hasInputValidation) measures.push("✅ Input validation");
  else if (!noHttpServer) measures.push("⚠️ No validation library detected");

  if (noHttpServer) {
    measures.push(
      "ℹ️ No HTTP server detected, so security headers, rate limiting and request validation do not apply"
    );
  }

  if (analysis.hasSqlInjectionPrevention) measures.push("✅ SQL injection prevention (ORM)");
  if (analysis.secretsHandling.gitignoreSecrets) measures.push("✅ Secrets excluded from git");
  if (analysis.secretsHandling.hasEnvExample) measures.push("✅ Environment example file provided");

  lines.push(measures.join("\n"));
  lines.push("");

  // Auth patterns
  if (analysis.authPatterns.length > 0) {
    lines.push("## Authentication");
    lines.push("");
    for (const auth of analysis.authPatterns) {
      lines.push(`### ${auth.type}`);
      lines.push("");
      lines.push(auth.description);
      if (auth.library) {
        lines.push(`- **Library:** \`${auth.library}\``);
      }
      lines.push(
        `- **Files:** ${auth.files
          .slice(0, 5)
          .map((f) => `\`${f}\``)
          .join(", ")}`
      );
      lines.push("");
    }
  }

  // Security dependencies
  if (analysis.securityDeps.length > 0) {
    lines.push("## Security Dependencies");
    lines.push("");
    lines.push("| Package | Purpose | Type |");
    lines.push("|---------|---------|------|");
    for (const dep of analysis.securityDeps) {
      lines.push(`| ${dep.name} | ${dep.purpose} | ${dep.type} |`);
    }
    lines.push("");
  }

  // Findings
  const criticalFindings = analysis.findings.filter((f) => f.severity === "critical");
  const highFindings = analysis.findings.filter((f) => f.severity === "high");
  const mediumFindings = analysis.findings.filter((f) => f.severity === "medium");
  const otherFindings = analysis.findings.filter(
    (f) => f.severity === "low" || f.severity === "info"
  );

  if (analysis.findings.length > 0) {
    lines.push("## Findings");
    lines.push("");

    if (criticalFindings.length > 0) {
      lines.push("### 🔴 Critical");
      lines.push("");
      for (const finding of criticalFindings) {
        lines.push(`#### ${finding.title}`);
        lines.push("");
        lines.push(`- **File:** \`${finding.file}:${finding.line}\``);
        lines.push(`- **Issue:** ${finding.description}`);
        lines.push(`- **Recommendation:** ${finding.recommendation}`);
        lines.push("");
      }
    }

    if (highFindings.length > 0) {
      lines.push("### 🟠 High");
      lines.push("");
      for (const finding of highFindings) {
        lines.push(`#### ${finding.title}`);
        lines.push("");
        lines.push(`- **File:** \`${finding.file}:${finding.line}\``);
        lines.push(`- **Issue:** ${finding.description}`);
        lines.push(`- **Recommendation:** ${finding.recommendation}`);
        lines.push("");
      }
    }

    if (mediumFindings.length > 0) {
      lines.push("### 🟡 Medium");
      lines.push("");
      for (const finding of mediumFindings.slice(0, 10)) {
        lines.push(`- **${finding.title}** in \`${finding.file}:${finding.line}\``);
        lines.push(`  - ${finding.recommendation}`);
      }
      if (mediumFindings.length > 10) {
        lines.push(`- ... and ${mediumFindings.length - 10} more`);
      }
      lines.push("");
    }

    if (otherFindings.length > 0) {
      lines.push("### ℹ️ Informational");
      lines.push("");
      lines.push(`${otherFindings.length} informational findings (not shown).`);
      lines.push("");
    }
  } else {
    lines.push("## Findings");
    lines.push("");
    if (insufficientCoverage) {
      lines.push(
        "⚠️ No source files were scanned, so the absence of findings is not evidence of a clean codebase."
      );
    } else {
      lines.push("✅ No security concerns detected in the scanned files.");
    }
    lines.push("");
  }

  // Secrets handling
  lines.push("## Secrets Handling");
  lines.push("");
  if (analysis.secretsHandling.envFiles.length > 0) {
    lines.push(`**Environment files found:** ${analysis.secretsHandling.envFiles.join(", ")}`);
    lines.push("");
    if (!analysis.secretsHandling.gitignoreSecrets) {
      lines.push("⚠️ **Warning:** Ensure `.env` files are in `.gitignore`");
    }
  } else {
    lines.push("No environment files detected in repository.");
  }
  lines.push("");

  // Recommendations
  lines.push("## Recommendations");
  lines.push("");

  const recs: string[] = [];
  if (!noHttpServer) {
    if (!analysis.headers.hasHelmet) {
      recs.push("- Add `helmet` middleware for security headers");
    }
    if (!analysis.hasRateLimiting) {
      recs.push("- Implement rate limiting for API endpoints");
    }
    if (!analysis.hasInputValidation) {
      recs.push("- Add input validation using `zod`, `joi`, or similar");
    }
  }
  // A library with no server and no env files has no environment to document.
  if (
    !analysis.secretsHandling.hasEnvExample &&
    (!noHttpServer || analysis.secretsHandling.envFiles.length > 0)
  ) {
    recs.push("- Create `.env.example` to document required environment variables");
  }
  if (criticalFindings.length > 0) {
    recs.push("- **Priority:** Address critical security findings immediately");
  }

  if (recs.length > 0) {
    lines.push(recs.join("\n"));
  } else {
    lines.push("✅ No major recommendations - security posture looks good!");
  }
  lines.push("");

  return lines.join("\n");
}
