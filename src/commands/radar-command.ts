import chalk from "chalk";
import { readContainedFile } from "../fs-safe.js";

import { extractDependencies } from "../deps.js";
import { generateTechRadar, getRiskEmoji } from "../radar.js";
import { analyzeSecurityPatterns } from "../security.js";
import { scanRepositoryFiles } from "../services/clone-service.js";
import type { RepoProvider, TechRadar } from "../types.js";
import { finiteOr } from "../utils.js";
import { resolveCommandScanScope, withResolvedRepo } from "./_shared.js";
import { DEFAULT_MAX_FILES } from "../scan-limits.js";

/** Options accepted by the `bootcamp radar` command. */
export interface RadarCommandOptions {
  branch?: string;
  /** Restrict analysis to a relative sub-path of the repository. */
  subdir?: string;
  /** Extra glob patterns to skip during the file scan. */
  exclude?: string[];
  /** Opt-in to allow Git credentials/SSH for private or enterprise repositories. */
  auth?: boolean;
  /** Custom self-hosted Git host-to-provider mappings. */
  customHosts?: Record<string, RepoProvider>;
  /** Emit the radar report as JSON for machine consumption. */
  json?: boolean;
  /** Exit non-zero on a partial scan or when the onboarding-risk score exceeds `maxRisk` (CI gate). */
  check?: boolean;
  /** Maximum acceptable onboarding-risk score for `--check` (0-100). Defaults to 50. */
  maxRisk?: number;
  /** Maximum files to scan. Defaults to 500. */
  maxFiles?: number;
  /** Keep the temporary clone (remote repos only). */
  keepTemp?: boolean;
  verbose?: boolean;
}

/** Display metadata for each radar ring, in best-to-worst order. */
const CATEGORY_META: Array<{
  key: "modern" | "stable" | "legacy" | "risky";
  label: string;
  color: typeof chalk.green;
}> = [
  { key: "modern", label: "Modern", color: chalk.green },
  { key: "stable", label: "Stable", color: chalk.cyan },
  { key: "legacy", label: "Legacy", color: chalk.yellow },
  { key: "risky", label: "Risky", color: chalk.red },
];

function printReport(radar: TechRadar, repoName: string, filesScanned: number): void {
  const { onboardingRisk } = radar;

  console.log(chalk.bold("\n🛰️  Tech Radar"));
  console.log(chalk.dim(`Repository: ${repoName}`));
  console.log(chalk.dim(`Scanned ${filesScanned} files\n`));

  console.log(
    `${getRiskEmoji(onboardingRisk.grade)} ` +
      chalk.bold(`Onboarding risk ${onboardingRisk.score}/100 (Grade: ${onboardingRisk.grade})`) +
      chalk.dim("  — lower is better")
  );
  if (onboardingRisk.factors.length > 0) {
    for (const factor of onboardingRisk.factors) {
      console.log(chalk.dim("  • ") + factor);
    }
  } else {
    console.log(chalk.dim("  • ") + chalk.green("No onboarding-risk factors detected"));
  }
  console.log();

  for (const { key, label, color } of CATEGORY_META) {
    const signals = radar[key];
    console.log(color.bold(`${label} (${signals.length})`));
    if (signals.length === 0) {
      console.log(chalk.dim("  —"));
    } else {
      for (const signal of signals) {
        console.log(
          `  ${color("•")} ${chalk.bold(signal.name)}${chalk.dim(` — ${signal.reason}`)}`
        );
      }
    }
    console.log();
  }
}

/**
 * Run the standalone `bootcamp radar` command: clone/resolve the target repo,
 * scan it once, gather the deterministic dependency and security analyses, and
 * map the tech stack onto a modern/stable/legacy/risky radar plus a 0-100
 * onboarding-risk score (lower is better). Prints a human-readable report or
 * `--json`. With `--check`, exits non-zero when the risk score exceeds
 * `--max-risk`. Reuses the same `generateTechRadar` engine that powers
 * `RADAR.md`, so it never invokes the LLM.
 */
export async function runRadarCommand(repoUrl: string, opts: RadarCommandOptions): Promise<void> {
  const maxRisk = finiteOr(opts.maxRisk, 50);

  await withResolvedRepo(repoUrl, opts, "Radar analysis failed", async (repoSource) => {
    const maxFiles = finiteOr(opts.maxFiles, DEFAULT_MAX_FILES, { min: 1 });
    const { scanRoot, scanOpts } = await resolveCommandScanScope(repoSource.path, opts);
    const scan = await scanRepositoryFiles(repoSource.path, maxFiles, scanOpts);
    const scanTruncated = scan.scanTruncated === true;
    const packageJson = await readContainedFile(scanRoot, "package.json")
      .then((content) => JSON.parse(content) as Record<string, unknown>)
      .catch(() => undefined);

    const deps = await extractDependencies(scanRoot, {
      repositoryRoot: repoSource.path,
      files: scan.files,
    });
    const security = await analyzeSecurityPatterns(scanRoot, scan.files, packageJson);
    const radar = generateTechRadar(
      scan.stack,
      scan.files,
      deps,
      security,
      !!scan.readme,
      !!scan.contributing
    );
    const filesScanned = scan.files.length;

    if (opts.json) {
      console.log(
        JSON.stringify(
          {
            repo: repoSource.repoInfo.fullName,
            filesScanned,
            scanTruncated,
            onboardingRisk: radar.onboardingRisk,
            modern: radar.modern,
            stable: radar.stable,
            legacy: radar.legacy,
            risky: radar.risky,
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
      printReport(radar, repoSource.repoInfo.fullName, filesScanned);
    }

    if (opts.check && scanTruncated) return 1;

    if (opts.check && radar.onboardingRisk.score > maxRisk) {
      if (!opts.json) {
        console.error(
          chalk.red(
            `❌ Onboarding-risk score ${radar.onboardingRisk.score}/100 exceeds the maximum of ${maxRisk}.`
          )
        );
      }
      return 1;
    }

    return 0;
  });
}
