import chalk from "chalk";
import pkg from "../../package.json" with { type: "json" };
import { readContainedFile } from "../fs-safe.js";

import { buildSecuritySarifLog } from "../sarif.js";
import {
  analyzeSecurityPatterns,
  getSecurityGrade,
  type SecurityAnalysis,
  type Severity,
} from "../security.js";
import { scanRepositoryFiles } from "../services/clone-service.js";
import { finiteOr } from "../utils.js";
import { resolveCommandScanScope, withResolvedRepo } from "./_shared.js";
import { DEFAULT_MAX_FILES } from "../scan-limits.js";

/** Output formats accepted by `bootcamp security`. */
export type SecurityOutputFormat = "text" | "json" | "sarif";

/** Options accepted by the `bootcamp security` command. */
export interface SecurityCommandOptions {
  branch?: string;
  /** Restrict analysis to a relative sub-path of the repository. */
  subdir?: string;
  /** Extra glob patterns to skip during the file scan. */
  exclude?: string[];
  /** Opt-in to allow Git credentials/SSH for private or enterprise repositories. */
  auth?: boolean;
  /** Custom self-hosted Git host-to-provider mappings. */
  customHosts?: Record<string, import("../types.js").RepoProvider>;
  /** Emit the report as JSON for machine consumption. */
  json?: boolean;
  /** Output format: text (default), json, or sarif (SARIF 2.1.0). */
  format?: SecurityOutputFormat;
  /** Exit non-zero on a partial scan or when the security score is below `minScore`. */
  check?: boolean;
  /** Minimum passing score for `--check` (0-100). Defaults to 70. */
  minScore?: number;
  /** Maximum files to scan. Defaults to 500. */
  maxFiles?: number;
  /** Keep the temporary clone (remote repos only). */
  keepTemp?: boolean;
  verbose?: boolean;
}

const SEVERITY_ICON: Record<Severity, string> = {
  critical: "🔴",
  high: "🟠",
  medium: "🟡",
  low: "🔵",
  info: "⚪",
};

const SEVERITY_ORDER: Severity[] = ["critical", "high", "medium", "low", "info"];

function scoreColor(score: number): typeof chalk.green {
  if (score >= 80) return chalk.green;
  if (score >= 60) return chalk.yellow;
  return chalk.red;
}

function checkmark(value: boolean): string {
  return value ? chalk.green("✓") : chalk.dim("·");
}

function printReport(analysis: SecurityAnalysis, repoName: string, filesScanned: number): void {
  const grade = getSecurityGrade(analysis.score, analysis.sourceFilesScanned);
  const emoji = analysis.score >= 80 ? "🟢" : analysis.score >= 60 ? "🟡" : "🔴";
  const color = scoreColor(analysis.score);

  console.log(chalk.bold("\n🔒 Security Analysis"));
  console.log(chalk.dim(`Repository: ${repoName}`));
  console.log(chalk.dim(`Scanned ${filesScanned} files\n`));

  console.log(`${emoji} ` + color.bold(`${analysis.score}/100 (Grade: ${grade})`));

  const counts = SEVERITY_ORDER.map(
    (sev) => [sev, analysis.findings.filter((f) => f.severity === sev).length] as const
  ).filter(([, n]) => n > 0);
  if (counts.length > 0) {
    console.log(
      chalk.dim("Findings: ") +
        counts.map(([sev, n]) => `${SEVERITY_ICON[sev]} ${n} ${sev}`).join(chalk.dim(" · "))
    );
  } else {
    console.log(chalk.green("No pattern-based findings detected."));
  }
  console.log();

  console.log(chalk.bold("Protections"));
  console.log(
    `  ${checkmark(analysis.headers.hasHelmet)} security headers (helmet)` +
      `   ${checkmark(analysis.headers.hasCors)} CORS` +
      `   ${checkmark(analysis.headers.hasCSP)} CSP`
  );
  console.log(
    `  ${checkmark(analysis.hasRateLimiting)} rate limiting` +
      `   ${checkmark(analysis.hasInputValidation)} input validation` +
      `   ${checkmark(analysis.hasSqlInjectionPrevention)} SQL-injection prevention`
  );
  console.log(
    `  ${checkmark(analysis.secretsHandling.gitignoreSecrets)} secrets git-ignored` +
      `   ${checkmark(analysis.secretsHandling.hasEnvExample)} .env.example present`
  );
  if (analysis.servesHttp === false) {
    console.log(
      chalk.dim("  No HTTP server detected, so headers, rate limiting and validation do not apply.")
    );
  }
  console.log();

  if (analysis.securityDeps.length > 0) {
    console.log(chalk.bold("Security dependencies"));
    for (const dep of analysis.securityDeps) {
      console.log(
        `  ${chalk.cyan(dep.name)}` + (dep.purpose ? chalk.dim(` — ${dep.purpose}`) : "")
      );
    }
    console.log();
  }

  if (analysis.findings.length > 0) {
    console.log(chalk.bold("Findings") + chalk.dim(" (most severe first)"));
    const sorted = [...analysis.findings].sort(
      (a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity)
    );
    for (const finding of sorted) {
      const where = finding.file
        ? chalk.dim(` (${finding.file}${finding.line ? `:${finding.line}` : ""})`)
        : "";
      console.log(`  ${SEVERITY_ICON[finding.severity]} ` + chalk.cyan(finding.title) + where);
      if (finding.recommendation) {
        console.log(chalk.dim(`      → ${finding.recommendation}`));
      }
    }
    console.log();
  }
}

/**
 * Run the standalone `bootcamp security` command: clone/resolve the target
 * repo, scan it, run the deterministic security pattern analysis, and report
 * it (human or JSON). With `--check`, exits non-zero on a partial scan or when
 * the score is below `--min-score`. Reuses the same `analyzeSecurityPatterns` engine that powers
 * `SECURITY.md` — mirroring `bootcamp health` and `bootcamp metrics`.
 */
export async function runSecurityCommand(
  repoUrl: string,
  opts: SecurityCommandOptions
): Promise<void> {
  const minScore = finiteOr(opts.minScore, 70);
  const format: SecurityOutputFormat = opts.format ?? (opts.json ? "json" : "text");
  if (format !== "text" && format !== "json" && format !== "sarif") {
    console.error(chalk.red(`Invalid format: ${String(format)}. Use: text, json, or sarif.`));
    process.exit(1);
    return;
  }
  const machineOutput = format === "json" || format === "sarif";

  await withResolvedRepo(
    repoUrl,
    { ...opts, json: machineOutput },
    "Security analysis failed",
    async (repoSource) => {
      const maxFiles = finiteOr(opts.maxFiles, DEFAULT_MAX_FILES, { min: 1 });
      const { scanRoot, subdir, scanOpts } = await resolveCommandScanScope(repoSource.path, opts);
      const scan = await scanRepositoryFiles(repoSource.path, maxFiles, scanOpts);
      const scanTruncated = scan.scanTruncated === true;
      const scanWalkIncomplete = scan.scanWalkIncomplete === true;
      const packageJson = await readContainedFile(scanRoot, "package.json")
        .then((content) => JSON.parse(content) as Record<string, unknown>)
        .catch(() => undefined);
      const analysis =
        format === "sarif"
          ? await analyzeSecurityPatterns(scanRoot, scan.files, packageJson, {
              maxSourceFiles: Infinity,
            })
          : await analyzeSecurityPatterns(scanRoot, scan.files, packageJson);
      const filesScanned = scan.files.length;

      if (format === "sarif") {
        const sarif = buildSecuritySarifLog(analysis, {
          toolVersion: pkg.version,
          ...(subdir ? { subdir } : {}),
          scanTruncated,
          scanWalkIncomplete,
        });
        console.log(JSON.stringify(sarif, null, 2));
        if (scanTruncated || scanWalkIncomplete || analysis.sourceFilesTruncated) {
          console.error(
            chalk.red(
              "SARIF export is incomplete because not all eligible files were scanned. Increase --max-files for a complete report."
            )
          );
          return 1;
        }
      } else if (format === "json") {
        console.log(
          JSON.stringify(
            {
              repo: repoSource.repoInfo.fullName,
              filesScanned,
              scanTruncated,
              scanWalkIncomplete,
              grade: getSecurityGrade(analysis.score, analysis.sourceFilesScanned),
              ...analysis,
            },
            null,
            2
          )
        );
      } else {
        if (scanTruncated) {
          console.log(
            chalk.yellow(
              `Partial report: --max-files ${maxFiles} was exceeded. The score is provisional; increase --max-files for a complete check.`
            )
          );
        }
        if (scanWalkIncomplete) {
          console.log(
            chalk.yellow(
              "Partial report: some directories or files could not be read. The score is provisional; fix their permissions for a complete check."
            )
          );
        }
        printReport(analysis, repoSource.repoInfo.fullName, filesScanned);
      }

      if (opts.check && (scanTruncated || scanWalkIncomplete)) return 1;

      if (opts.check && analysis.score < minScore) {
        if (!machineOutput) {
          console.error(
            chalk.red(
              `❌ Security score ${analysis.score}/100 is below the required minimum of ${minScore}.`
            )
          );
        }
        return 1;
      }

      return 0;
    }
  );
}
