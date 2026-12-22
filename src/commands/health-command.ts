import chalk from "chalk";

import {
  computeRepoHealth,
  type HealthCategory,
  type HealthStatus,
  type RepoHealth,
} from "../health.js";
import { scanRepositoryFiles } from "../services/clone-service.js";
import type { RepoProvider } from "../types.js";
import { finiteOr } from "../utils.js";
import { resolveCommandScanScope, withResolvedRepo } from "./_shared.js";
import { DEFAULT_MAX_FILES } from "../scan-limits.js";

/** Options accepted by the `bootcamp health` command. */
export interface HealthCommandOptions {
  branch?: string;
  /** Restrict analysis to a relative sub-path of the repository. */
  subdir?: string;
  /** Extra glob patterns to skip during the file scan. */
  exclude?: string[];
  /** Opt-in to allow Git credentials/SSH for private or enterprise repositories. */
  auth?: boolean;
  /** Custom self-hosted Git host-to-provider mappings. */
  customHosts?: Record<string, RepoProvider>;
  /** Emit the report as JSON for machine consumption. */
  json?: boolean;
  /** Exit non-zero when the scan is partial or the score is below `minScore` (CI gate). */
  check?: boolean;
  /** Minimum passing score for `--check` (0-100). Defaults to 70. */
  minScore?: number;
  /** Maximum files to scan. Defaults to 500. */
  maxFiles?: number;
  /** Keep the temporary clone (remote repos only). */
  keepTemp?: boolean;
  verbose?: boolean;
}

const STATUS_ICON: Record<HealthStatus, string> = {
  pass: "✅",
  warn: "⚠️",
  fail: "❌",
};

const CATEGORY_ORDER: HealthCategory[] = ["Documentation", "Community", "Quality", "Automation"];

function scoreColor(score: number): typeof chalk.green {
  if (score >= 80) return chalk.green;
  if (score >= 60) return chalk.yellow;
  return chalk.red;
}

function printReport(
  health: RepoHealth,
  repoName: string,
  filesScanned: number,
  scanTruncated: boolean
): void {
  const emoji = health.score >= 80 ? "🟢" : health.score >= 60 ? "🟡" : "🔴";
  const color = scoreColor(health.score);

  console.log(chalk.bold("\n🩺 Repo Health"));
  console.log(chalk.dim(`Repository: ${repoName}`));
  console.log(chalk.dim(`Scanned ${filesScanned} files\n`));

  console.log(`${emoji} ` + color.bold(`${health.score}/100 (Grade: ${health.grade})`));
  console.log(
    chalk.dim(
      `${health.passCount} passed · ${health.warnCount} warning${health.warnCount === 1 ? "" : "s"} · ${health.failCount} missing\n`
    )
  );

  for (const category of CATEGORY_ORDER) {
    const checks = health.checks.filter((check) => check.category === category);
    if (checks.length === 0) continue;
    console.log(chalk.bold(category));
    for (const check of checks) {
      console.log(
        `  ${STATUS_ICON[check.status]} ` +
          chalk.cyan(check.label) +
          chalk.dim(` — ${check.detail}`)
      );
    }
    console.log();
  }

  if (health.recommendations.length > 0) {
    console.log(chalk.bold("Recommendations") + chalk.dim(" (highest impact first)"));
    health.recommendations.forEach((recommendation, index) => {
      console.log(chalk.dim(`  ${index + 1}. `) + recommendation);
    });
    console.log();
  } else if (!scanTruncated) {
    console.log(
      chalk.green(
        "🎉 No gaps detected — this repository covers the onboarding-readiness checklist.\n"
      )
    );
  }
}

/**
 * Run the standalone `bootcamp health` command: clone/resolve the target repo,
 * scan it, compute the deterministic onboarding-readiness score, and report it
 * (human-readable or JSON). With `--check`, exits non-zero for a partial scan or a score below `--min-score`.
 */
export async function runHealthCommand(repoUrl: string, opts: HealthCommandOptions): Promise<void> {
  const minScore = finiteOr(opts.minScore, 70);

  await withResolvedRepo(repoUrl, opts, "Health analysis failed", async (repoSource) => {
    const maxFiles = finiteOr(opts.maxFiles, DEFAULT_MAX_FILES, { min: 1 });
    const { scanOpts } = await resolveCommandScanScope(repoSource.path, opts);
    const scan = await scanRepositoryFiles(repoSource.path, maxFiles, scanOpts);
    const scanTruncated = scan.scanTruncated === true;
    const health = computeRepoHealth(scan);
    const filesScanned = scan.files.length;

    if (opts.json) {
      console.log(
        JSON.stringify(
          {
            repo: repoSource.repoInfo.fullName,
            filesScanned,
            scanTruncated,
            score: health.score,
            grade: health.grade,
            passCount: health.passCount,
            warnCount: health.warnCount,
            failCount: health.failCount,
            earnedWeight: health.earnedWeight,
            totalWeight: health.totalWeight,
            checks: health.checks,
            recommendations: health.recommendations,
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
      printReport(health, repoSource.repoInfo.fullName, filesScanned, scanTruncated);
    }

    if (opts.check && scanTruncated) return 1;

    if (opts.check && health.score < minScore) {
      if (!opts.json) {
        console.error(
          chalk.red(
            `❌ Repo health ${health.score}/100 is below the required minimum of ${minScore}.`
          )
        );
      }
      return 1;
    }

    return 0;
  });
}
