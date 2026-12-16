/**
 * Tests for security analysis
 */

import { describe, it, expect, afterEach } from "vitest";
import {
  generateSecurityDocs,
  getSecurityGrade,
  analyzeSecurityPatterns,
  type SecurityAnalysis,
} from "../src/security.js";
import { buildSecuritySarifLog } from "../src/sarif.js";
import { mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import type { FileInfo } from "../src/types.js";

describe("getSecurityGrade", () => {
  it("should return A for 90+", () => {
    expect(getSecurityGrade(90)).toBe("A");
    expect(getSecurityGrade(95)).toBe("A");
    expect(getSecurityGrade(100)).toBe("A");
  });

  it("should return B for 80-89", () => {
    expect(getSecurityGrade(80)).toBe("B");
    expect(getSecurityGrade(85)).toBe("B");
    expect(getSecurityGrade(89)).toBe("B");
  });

  it("should return C for 70-79", () => {
    expect(getSecurityGrade(70)).toBe("C");
    expect(getSecurityGrade(75)).toBe("C");
  });

  it("should return D for 60-69", () => {
    expect(getSecurityGrade(60)).toBe("D");
    expect(getSecurityGrade(65)).toBe("D");
  });

  it("should return F for below 60", () => {
    expect(getSecurityGrade(59)).toBe("F");
    expect(getSecurityGrade(0)).toBe("F");
  });
});

describe("generateSecurityDocs", () => {
  const mockAnalysis: SecurityAnalysis = {
    score: 85,
    authPatterns: [
      {
        type: "JWT",
        library: "jsonwebtoken",
        files: ["src/auth.ts"],
        description: "Uses JSON Web Tokens for stateless auth",
      },
    ],
    securityDeps: [
      { name: "helmet", purpose: "Security headers middleware", type: "security-header" },
      { name: "bcrypt", purpose: "Password hashing", type: "crypto" },
      { name: "zod", purpose: "Schema validation", type: "validation" },
    ],
    findings: [
      {
        category: "XSS",
        title: "dangerouslySetInnerHTML usage",
        description: "React's dangerouslySetInnerHTML can introduce XSS vulnerabilities",
        severity: "medium",
        file: "src/components/Content.tsx",
        line: 42,
        recommendation: "Ensure content is sanitized before use",
      },
    ],
    secretsHandling: {
      envFiles: [".env"],
      configFiles: [],
      gitignoreSecrets: true,
      hasEnvExample: true,
    },
    headers: {
      hasHelmet: true,
      hasCors: true,
      hasCSP: false,
    },
    hasRateLimiting: false,
    hasInputValidation: true,
    hasSqlInjectionPrevention: true,
  };

  it("should generate markdown documentation", () => {
    const docs = generateSecurityDocs(mockAnalysis, "my-app");

    expect(docs).toContain("# Security Overview");
    expect(docs).toContain("my-app");
  });

  it("should show security score", () => {
    const docs = generateSecurityDocs(mockAnalysis, "my-app");

    expect(docs).toContain("## Security Score");
    expect(docs).toContain("85/100");
    expect(docs).toContain("Grade: B");
  });

  it("should list security measures", () => {
    const docs = generateSecurityDocs(mockAnalysis, "my-app");

    expect(docs).toContain("## Security Measures");
    expect(docs).toContain("Security headers (Helmet)");
    expect(docs).toContain("CORS configured");
    expect(docs).toContain("Input validation");
  });

  it("should show authentication patterns", () => {
    const docs = generateSecurityDocs(mockAnalysis, "my-app");

    expect(docs).toContain("## Authentication");
    expect(docs).toContain("### JWT");
    expect(docs).toContain("jsonwebtoken");
  });

  it("should list security dependencies", () => {
    const docs = generateSecurityDocs(mockAnalysis, "my-app");

    expect(docs).toContain("## Security Dependencies");
    expect(docs).toContain("helmet");
    expect(docs).toContain("bcrypt");
    expect(docs).toContain("zod");
  });

  it("should show findings by severity", () => {
    const docs = generateSecurityDocs(mockAnalysis, "my-app");

    expect(docs).toContain("## Findings");
    expect(docs).toContain("Medium");
    expect(docs).toContain("dangerouslySetInnerHTML usage");
  });

  it("should show secrets handling info", () => {
    const docs = generateSecurityDocs(mockAnalysis, "my-app");

    expect(docs).toContain("## Secrets Handling");
    expect(docs).toContain(".env");
  });

  it("should include recommendations", () => {
    const docs = generateSecurityDocs(mockAnalysis, "my-app");

    expect(docs).toContain("## Recommendations");
    // Should recommend rate limiting since it's missing
    expect(docs).toContain("rate limiting");
  });
});

describe("SecurityAnalysis with critical findings", () => {
  const criticalAnalysis: SecurityAnalysis = {
    score: 45,
    authPatterns: [],
    securityDeps: [],
    findings: [
      {
        category: "Secrets",
        title: "Hardcoded password",
        description: "Passwords should not be hardcoded",
        severity: "critical",
        file: "src/config.ts",
        line: 10,
        recommendation: "Use environment variables",
      },
      {
        category: "SQL Injection",
        title: "Potential SQL injection",
        description: "Template literals in SQL queries",
        severity: "critical",
        file: "src/db.ts",
        line: 25,
        recommendation: "Use parameterized queries",
      },
    ],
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

  it("should show critical findings prominently", () => {
    const docs = generateSecurityDocs(criticalAnalysis, "insecure-app");

    expect(docs).toContain("Critical");
    expect(docs).toContain("Hardcoded password");
    expect(docs).toContain("SQL injection");
  });

  it("should show low score for insecure app", () => {
    const docs = generateSecurityDocs(criticalAnalysis, "insecure-app");

    expect(docs).toContain("45/100");
    expect(getSecurityGrade(45)).toBe("F");
  });

  it("should prioritize addressing critical findings", () => {
    const docs = generateSecurityDocs(criticalAnalysis, "insecure-app");

    expect(docs).toContain("Priority");
    expect(docs).toContain("critical security findings");
  });
});

describe("SecurityAnalysis with no findings", () => {
  const cleanAnalysis: SecurityAnalysis = {
    score: 100,
    authPatterns: [],
    securityDeps: [{ name: "helmet", purpose: "Security headers", type: "security-header" }],
    findings: [],
    secretsHandling: {
      envFiles: [],
      configFiles: [],
      gitignoreSecrets: true,
      hasEnvExample: true,
    },
    headers: {
      hasHelmet: true,
      hasCors: true,
      hasCSP: true,
    },
    hasRateLimiting: true,
    hasInputValidation: true,
    hasSqlInjectionPrevention: true,
  };

  it("should show clean message when no findings", () => {
    const docs = generateSecurityDocs(cleanAnalysis, "secure-app");

    expect(docs).toContain("No security concerns detected");
  });

  it("should show good recommendations message", () => {
    const docs = generateSecurityDocs(cleanAnalysis, "secure-app");

    expect(docs).toContain("security posture looks good");
  });
});

describe("edge cases", () => {
  it("handles edge of grade boundaries", () => {
    expect(getSecurityGrade(90)).toBe("A");
    expect(getSecurityGrade(89.9)).toBe("B");
    expect(getSecurityGrade(80)).toBe("B");
    expect(getSecurityGrade(79.9)).toBe("C");
    expect(getSecurityGrade(70)).toBe("C");
    expect(getSecurityGrade(69.9)).toBe("D");
    expect(getSecurityGrade(60)).toBe("D");
    expect(getSecurityGrade(59.9)).toBe("F");
  });

  it("handles negative scores", () => {
    expect(getSecurityGrade(-10)).toBe("F");
  });

  it("handles scores over 100", () => {
    expect(getSecurityGrade(110)).toBe("A");
  });

  it("handles empty repo name", () => {
    const minimalAnalysis: SecurityAnalysis = {
      score: 50,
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
    const docs = generateSecurityDocs(minimalAnalysis, "");
    expect(docs).toContain("# Security Overview");
  });

  it("handles special characters in repo name", () => {
    const minimalAnalysis: SecurityAnalysis = {
      score: 75,
      authPatterns: [],
      securityDeps: [],
      findings: [],
      secretsHandling: {
        envFiles: [],
        configFiles: [],
        gitignoreSecrets: true,
        hasEnvExample: true,
      },
      headers: {
        hasHelmet: false,
        hasCors: false,
        hasCSP: false,
      },
      hasRateLimiting: false,
      hasInputValidation: true,
      hasSqlInjectionPrevention: true,
    };
    const docs = generateSecurityDocs(minimalAnalysis, "@org/my-pkg");
    expect(docs).toContain("@org/my-pkg");
  });

  it("handles high severity findings", () => {
    const highSeverityAnalysis: SecurityAnalysis = {
      score: 55,
      authPatterns: [],
      securityDeps: [],
      findings: [
        {
          category: "XSS",
          title: "Script injection",
          description: "User input not sanitized",
          severity: "high",
          file: "src/render.ts",
          line: 100,
          recommendation: "Sanitize input",
        },
      ],
      secretsHandling: {
        envFiles: [],
        configFiles: [],
        gitignoreSecrets: true,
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
    const docs = generateSecurityDocs(highSeverityAnalysis, "app");
    expect(docs).toContain("High");
    expect(docs).toContain("Script injection");
  });

  it("handles low severity findings", () => {
    const lowSeverityAnalysis: SecurityAnalysis = {
      score: 90,
      authPatterns: [],
      securityDeps: [],
      findings: [
        {
          category: "Info",
          title: "Missing strict mode",
          description: "Consider using strict mode",
          severity: "low",
          file: "src/index.ts",
          line: 1,
          recommendation: "Add 'use strict'",
        },
      ],
      secretsHandling: {
        envFiles: [],
        configFiles: [],
        gitignoreSecrets: true,
        hasEnvExample: true,
      },
      headers: {
        hasHelmet: true,
        hasCors: true,
        hasCSP: false,
      },
      hasRateLimiting: true,
      hasInputValidation: true,
      hasSqlInjectionPrevention: true,
    };
    const docs = generateSecurityDocs(lowSeverityAnalysis, "app");
    // Low severity is grouped as "Informational"
    expect(docs).toContain("Informational");
    expect(docs).toContain("1 informational findings");
  });
});

describe("analyzeSecurityPatterns", () => {
  const testDir = "/tmp/test-security-analysis";

  async function setupTestRepo(files: Record<string, string>): Promise<FileInfo[]> {
    await rm(testDir, { recursive: true, force: true });
    await mkdir(testDir, { recursive: true });

    const fileInfos: FileInfo[] = [];
    for (const [name, content] of Object.entries(files)) {
      const dir = join(testDir, name.includes("/") ? name.substring(0, name.lastIndexOf("/")) : "");
      await mkdir(dir, { recursive: true });
      await writeFile(join(testDir, name), content);
      fileInfos.push({ path: name, size: content.length, isDirectory: false });
    }
    return fileInfos;
  }

  afterEach(async () => {
    await rm(testDir, { recursive: true, force: true });
  });

  it("detects helmet dependency as security header", async () => {
    const files = await setupTestRepo({ "src/app.ts": "const app = express();" });
    const result = await analyzeSecurityPatterns(testDir, files, {
      dependencies: { helmet: "^7.0.0" },
    });

    expect(result.headers.hasHelmet).toBe(true);
    expect(result.securityDeps.some((d) => d.name === "helmet")).toBe(true);
  });

  it("detects ORM as SQL injection prevention", async () => {
    const files = await setupTestRepo({
      "src/db.ts": "import { PrismaClient } from '@prisma/client';",
    });
    const result = await analyzeSecurityPatterns(testDir, files, {
      dependencies: { "@prisma/client": "^5.0.0" },
    });

    expect(result.hasSqlInjectionPrevention).toBe(true);
  });

  it("detects rate limiting package", async () => {
    const files = await setupTestRepo({ "src/app.ts": "const app = express();" });
    const result = await analyzeSecurityPatterns(testDir, files, {
      dependencies: { "express-rate-limit": "^7.0.0" },
    });

    expect(result.hasRateLimiting).toBe(true);
  });

  it("detects .env files in secrets handling", async () => {
    const files: FileInfo[] = [
      { path: ".env", size: 100, isDirectory: false },
      { path: ".env.local", size: 50, isDirectory: false },
      { path: ".env.example", size: 30, isDirectory: false },
      { path: "src/app.ts", size: 200, isDirectory: false },
    ];
    await setupTestRepo({ "src/app.ts": "console.log('hello');" });

    const result = await analyzeSecurityPatterns(testDir, files);

    expect(result.secretsHandling.envFiles).toContain(".env");
    expect(result.secretsHandling.envFiles).toContain(".env.local");
    expect(result.secretsHandling.hasEnvExample).toBe(true);
    // .env.example should NOT be in envFiles
    expect(result.secretsHandling.envFiles).not.toContain(".env.example");
  });

  it("detects gitignore secrets patterns", async () => {
    const files = await setupTestRepo({
      ".gitignore": ".env\n*.pem\nsecrets/\nnode_modules/",
      "src/app.ts": "console.log('safe');",
    });

    const result = await analyzeSecurityPatterns(testDir, files);

    expect(result.secretsHandling.gitignoreSecrets).toBe(true);
  });

  it("starts with score 100 for clean repo with no deps", async () => {
    const files = await setupTestRepo({
      "src/clean.ts": "export function add(a: number, b: number) { return a + b; }",
    });

    const result = await analyzeSecurityPatterns(testDir, files);

    expect(result.score).toBe(100);
    // A source file was genuinely scanned, so 100/Grade A is earned coverage, not a gap.
    expect(result.sourceFilesScanned).toBe(1);
    expect(getSecurityGrade(result.score, result.sourceFilesScanned)).toBe("A");
  });

  it("reports insufficient coverage instead of grade A when no source files are scanned", async () => {
    // Docs-only repo: nothing matches the source-file filter, so nothing is audited.
    const files = await setupTestRepo({
      "README.md": "# Docs only\n",
      "notes.txt": "no code here\n",
    });

    const result = await analyzeSecurityPatterns(testDir, files);

    expect(result.sourceFilesScanned).toBe(0);
    expect(result.findings.length).toBe(0);
    // The grade must NOT be a clean "A" when zero files were scanned.
    expect(getSecurityGrade(result.score, result.sourceFilesScanned)).not.toBe("A");

    const docs = generateSecurityDocs(result, "docs-only");
    expect(docs).toContain("Insufficient coverage");
    expect(docs).not.toContain("No security concerns detected");
  });

  it("importance-sorts files so a secret past the 50-file scan cap is still caught", async () => {
    const repo: Record<string, string> = {};
    // 60 trivial, security-irrelevant modules with neutral names (priority from src/ only).
    for (let i = 0; i < 60; i++) {
      repo[`src/mod${i}.ts`] = `export const v${i} = ${i};\n`;
    }
    // A high-value file (config.ts) carrying a secret, added last in traversal order.
    repo["src/config.ts"] = 'export const password = "s3cr3t-p@ssw0rd-value";\n';

    const files = await setupTestRepo(repo);
    const result = await analyzeSecurityPatterns(testDir, files);

    // Only MAX_SECURITY_SCAN_FILES (50) source files are read...
    expect(result.sourceFilesScanned).toBe(50);
    // ...but importance ranking pulls config.ts into that window, so the secret is found
    // regardless of the walker's traversal order.
    expect(result.findings.some((f) => f.title === "Hardcoded password")).toBe(true);
  });

  it("scans all eligible source files when maxSourceFiles is Infinity and flags truncation otherwise", async () => {
    const repo: Record<string, string> = {};
    for (let i = 0; i < 55; i++) {
      const name = `src/mod${String(i).padStart(2, "0")}.ts`;
      repo[name] =
        i === 54
          ? 'export const password = "s3cr3t-p@ssw0rd-value";\n'
          : `export const v${i} = ${i};\n`;
    }

    const files = await setupTestRepo(repo);

    const sampled = await analyzeSecurityPatterns(testDir, files);
    expect(sampled.sourceFilesScanned).toBe(50);
    expect(sampled.sourceFilesTruncated).toBe(true);
    expect(sampled.findings.some((f) => f.file === "src/mod54.ts")).toBe(false);

    const exhaustive = await analyzeSecurityPatterns(testDir, files, undefined, {
      maxSourceFiles: Infinity,
    });
    expect(exhaustive.sourceFilesScanned).toBe(55);
    expect(exhaustive.sourceFilesTruncated).toBeUndefined();
    expect(exhaustive.findings.some((f) => f.file === "src/mod54.ts")).toBe(true);
  });

  it("marks the scan incomplete when an oversized source file is skipped", async () => {
    const files = await setupTestRepo({ "src/large.ts": `// ${"x".repeat(100_001)}\n` });
    const result = await analyzeSecurityPatterns(testDir, files, undefined, {
      maxSourceFiles: Infinity,
    });
    expect(result.sourceFilesScanned).toBe(0);
    expect(result.sourceFilesTruncated).toBe(true);
    const sarif = buildSecuritySarifLog(result, { toolVersion: "1.0.0" });
    expect(sarif.runs[0].invocations[0].executionSuccessful).toBe(false);
  });

  it("deducts score for security findings", async () => {
    const files = await setupTestRepo({
      "src/bad.ts": 'const password = "hardcoded123";',
    });

    const result = await analyzeSecurityPatterns(testDir, files);

    expect(result.score).toBeLessThan(100);
  });

  it("skips test files for security concerns", async () => {
    const files = await setupTestRepo({
      "src/app.test.ts": 'const password = "test123"; // test fixture',
    });

    const result = await analyzeSecurityPatterns(testDir, files);

    expect(result.findings.length).toBe(0);
  });

  it("skips comment lines for security concerns", async () => {
    const files = await setupTestRepo({
      "src/app.ts": '// const password = "old_password";\nconst x = 1;',
    });

    const result = await analyzeSecurityPatterns(testDir, files);

    const passwordFindings = result.findings.filter((f) =>
      f.title.toLowerCase().includes("password")
    );
    expect(passwordFindings.length).toBe(0);
  });

  it("handles missing .gitignore gracefully", async () => {
    const files = await setupTestRepo({
      "src/app.ts": "export const x = 1;",
    });

    const result = await analyzeSecurityPatterns(testDir, files);

    expect(result.secretsHandling.gitignoreSecrets).toBe(false);
  });

  it("clamps score between 0 and 100", async () => {
    const files = await setupTestRepo({
      ".gitignore": ".env\n*.pem",
      "src/app.ts": "export const x = 1;",
    });

    const result = await analyzeSecurityPatterns(testDir, files, {
      dependencies: {
        helmet: "^7.0.0",
        cors: "^2.0.0",
        "express-rate-limit": "^7.0.0",
        zod: "^3.0.0",
        "@prisma/client": "^5.0.0",
      },
    });

    expect(result.score).toBeLessThanOrEqual(100);
    expect(result.score).toBeGreaterThanOrEqual(0);
  });

  it("detects CSP in source files", async () => {
    const files = await setupTestRepo({
      "src/server.ts": 'res.setHeader("Content-Security-Policy", "default-src \'self\'");',
    });

    const result = await analyzeSecurityPatterns(testDir, files);

    expect(result.headers.hasCSP).toBe(true);
  });

  it("filters non-source files from scanning", async () => {
    const files: FileInfo[] = [
      { path: "README.md", size: 500, isDirectory: false },
      { path: "image.png", size: 10000, isDirectory: false },
      { path: "data.csv", size: 2000, isDirectory: false },
    ];
    await setupTestRepo({ "README.md": "# Docs" });

    const result = await analyzeSecurityPatterns(testDir, files);

    expect(result.findings.length).toBe(0);
  });
});

describe("HTTP server awareness", () => {
  let dir: string;

  async function repo(files: Record<string, string>): Promise<FileInfo[]> {
    dir = await mkdtemp(join(tmpdir(), "rb-security-server-"));
    const infos: FileInfo[] = [];
    for (const [name, content] of Object.entries(files)) {
      await mkdir(dirname(join(dir, name)), { recursive: true });
      await writeFile(join(dir, name), content);
      infos.push({ path: name, size: content.length, isDirectory: false });
    }
    return infos;
  }

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  const libraryAnalysis = (overrides: Partial<SecurityAnalysis> = {}): SecurityAnalysis => ({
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
    headers: { hasHelmet: false, hasCors: false, hasCSP: false },
    hasRateLimiting: false,
    hasInputValidation: false,
    hasSqlInjectionPrevention: false,
    sourceFilesScanned: 3,
    servesHttp: false,
    ...overrides,
  });

  it("does not treat a server framework used only in tests as a server", async () => {
    const files = await repo({
      "source/index.ts": "export default function fetchJson(url: string) { return fetch(url); }",
      "test/helpers/server.ts": "import express from 'express';\nconst app = express();",
    });
    const result = await analyzeSecurityPatterns(dir, files, {
      name: "http-client",
      devDependencies: { express: "^4.0.0" },
    });
    expect(result.servesHttp).toBe(false);
  });

  it("detects a server from a runtime dependency", async () => {
    const files = await repo({ "src/index.ts": "export {};" });
    const result = await analyzeSecurityPatterns(dir, files, {
      dependencies: { fastify: "^5.0.0" },
    });
    expect(result.servesHttp).toBe(true);
  });

  it("detects a server from first-party source", async () => {
    const files = await repo({
      "src/server.ts": "import http from 'node:http';\nhttp.createServer(handler).listen(3000);",
    });
    const result = await analyzeSecurityPatterns(dir, files, { dependencies: {} });
    expect(result.servesHttp).toBe(true);
  });

  it("detects a server framework in a Python or Go manifest", async () => {
    const python = await repo({ "requirements.txt": "requests==2.31\nFlask>=3.0\n" });
    expect((await analyzeSecurityPatterns(dir, python)).servesHttp).toBe(true);
    await rm(dir, { recursive: true, force: true });

    const go = await repo({
      "go.mod": "module example.com/api\n\nrequire github.com/gin-gonic/gin v1.10.0\n",
    });
    expect((await analyzeSecurityPatterns(dir, go)).servesHttp).toBe(true);
  });

  it("reports no server when manifests list no server framework", async () => {
    const files = await repo({
      "pyproject.toml": '[project]\nname = "parser"\ndependencies = ["requests>=2"]\n',
      "parser/core.py": "def parse(text):\n    return text.split()\n",
    });
    expect((await analyzeSecurityPatterns(dir, files)).servesHttp).toBe(false);
  });

  it("leaves server status unknown when there is nothing to tell from", async () => {
    const files = await repo({ "lib/util.rb": "def helper; end" });
    expect((await analyzeSecurityPatterns(dir, files)).servesHttp).toBeUndefined();
  });

  it("skips server-only advice for a project with no HTTP server", () => {
    const docs = generateSecurityDocs(libraryAnalysis(), "http-client");
    expect(docs).toContain("No HTTP server detected");
    expect(docs).not.toContain("helmet");
    expect(docs).not.toContain("rate limiting for API endpoints");
    expect(docs).not.toContain("No validation library detected");
    expect(docs).not.toContain(".env.example");
    expect(docs).toContain("No major recommendations");
  });

  it("still asks for .env.example when a non-server project has env files", () => {
    const docs = generateSecurityDocs(
      libraryAnalysis({
        secretsHandling: {
          envFiles: [".env"],
          configFiles: [],
          gitignoreSecrets: true,
          hasEnvExample: false,
        },
      }),
      "worker"
    );
    expect(docs).toContain(".env.example");
  });

  it("keeps server advice when server status is unknown", () => {
    const docs = generateSecurityDocs(libraryAnalysis({ servesHttp: undefined }), "app");
    expect(docs).toContain("Add `helmet` middleware");
    expect(docs).toContain("No rate limiting detected");
  });
});

describe("buildSecuritySarifLog", () => {
  const baseAnalysis = (overrides: Partial<SecurityAnalysis> = {}): SecurityAnalysis => ({
    score: 80,
    authPatterns: [],
    securityDeps: [],
    findings: [],
    secretsHandling: {
      envFiles: [],
      configFiles: [],
      gitignoreSecrets: true,
      hasEnvExample: true,
    },
    headers: { hasHelmet: true, hasCors: true, hasCSP: true },
    hasRateLimiting: true,
    hasInputValidation: true,
    hasSqlInjectionPrevention: true,
    sourceFilesScanned: 5,
    ...overrides,
  });

  it("percent-encodes URI path segments while preserving slash separators and subdir", () => {
    const analysis = baseAnalysis({
      findings: [
        {
          category: "Secrets",
          title: "Hardcoded password",
          description: "Hardcoded credential.",
          severity: "high",
          file: "src/a#b.ts",
          line: 4,
        },
        {
          category: "XSS",
          title: "Unsafe HTML",
          description: "Unescaped HTML.",
          severity: "medium",
          file: "src\\[id]\\my file?.ts",
          line: 12,
        },
      ],
    });

    const withSubdir = buildSecuritySarifLog(analysis, {
      toolVersion: "1.0.0",
      subdir: "packages/my app#1/",
    });
    const uris = withSubdir.runs[0].results.map(
      (r) => r.locations?.[0].physicalLocation.artifactLocation.uri
    );
    expect(uris).toEqual([
      "packages/my%20app%231/src/a%23b.ts",
      "packages/my%20app%231/src/%5Bid%5D/my%20file%3F.ts",
    ]);

    const parsed = new URL(uris[0]!, "file:///repo/");
    expect(parsed.hash).toBe("");
    expect(parsed.search).toBe("");
    expect(decodeURIComponent(parsed.pathname)).toBe("/repo/packages/my app#1/src/a#b.ts");

    const withoutSubdir = buildSecuritySarifLog(
      baseAnalysis({
        findings: [
          {
            category: "Secrets",
            title: "Hardcoded password",
            description: "Hardcoded credential.",
            severity: "high",
            file: "./src/100%safe.ts",
          },
        ],
      }),
      { toolVersion: "1.0.0" }
    );
    expect(
      withoutSubdir.runs[0].results[0].locations?.[0].physicalLocation.artifactLocation.uri
    ).toBe("src/100%25safe.ts");
  });

  it("marks SARIF invocations unsuccessful when file walk or source scan is truncated", () => {
    const complete = buildSecuritySarifLog(baseAnalysis(), { toolVersion: "1.0.0" });
    expect(complete.runs[0].invocations).toEqual([{ executionSuccessful: true }]);

    const walkTruncated = buildSecuritySarifLog(baseAnalysis(), {
      toolVersion: "1.0.0",
      scanTruncated: true,
    });
    expect(walkTruncated.runs[0].invocations[0].executionSuccessful).toBe(false);
    expect(walkTruncated.runs[0].invocations[0].toolExecutionNotifications).toEqual([
      expect.objectContaining({
        level: "error",
        message: { text: expect.stringContaining("--max-files") },
      }),
    ]);

    const unreadableDirectory = buildSecuritySarifLog(baseAnalysis(), {
      toolVersion: "1.0.0",
      scanWalkIncomplete: true,
    });
    expect(unreadableDirectory.runs[0].invocations[0].executionSuccessful).toBe(false);
    expect(
      unreadableDirectory.runs[0].invocations[0].toolExecutionNotifications?.[0].message.text
    ).toContain("unreadable directories");

    const sourceTruncated = buildSecuritySarifLog(baseAnalysis({ sourceFilesTruncated: true }), {
      toolVersion: "1.0.0",
    });
    expect(sourceTruncated.runs[0].invocations[0].executionSuccessful).toBe(false);
    expect(sourceTruncated.runs[0].invocations[0].toolExecutionNotifications).toEqual([
      expect.objectContaining({
        level: "error",
        message: { text: expect.stringContaining("eligible source files") },
      }),
    ]);
  });
});
