import chalk from "chalk";

import { buildImportGraph } from "../impact.js";
import { scanRepositoryFiles } from "../services/clone-service.js";
import { detectCyclesInImportGraph, type Cycle } from "../cycles.js";
import type { RepoProvider } from "../types.js";
import { finiteOr } from "../utils.js";
import { resolveCommandScanScope, withResolvedRepo } from "./_shared.js";
import { DEFAULT_MAX_FILES } from "../scan-limits.js";

/** Options accepted by the `bootcamp cycles` command. */
export interface CyclesCommandOptions {
  branch?: string;
  /** Restrict analysis to a relative sub-path of the repository. */
  subdir?: string;
  /** Extra glob patterns to skip during the file scan. */
  exclude?: string[];
  /** Opt-in to allow Git credentials/SSH for private or enterprise repositories. */
  auth?: boolean;
  /** Custom self-hosted Git host-to-provider mappings. */
  customHosts?: Record<string, RepoProvider>;
  /** Emit the cycle report as JSON for machine consumption. */
  json?: boolean;
  /** Exit non-zero if the scan hits its cap or exceeds maxCycles (CI gate). */
  check?: boolean;
  /** Threshold for --check. Defaults to 0 (fail if any cycle exists). */
  maxCycles?: number;
  /** Maximum files to scan. Defaults to 500. */
  maxFiles?: number;
  /** Keep the temporary clone (remote repos only). */
  keepTemp?: boolean;
  verbose?: boolean;
}

function printReport(
  repoName: string,
  moduleCount: number,
  cycles: Cycle[],
  rings: string[],
  scanTruncated: boolean
): void {
  console.log(chalk.bold("\n🔄  Circular Dependencies"));
  console.log(chalk.dim(`Repository: ${repoName}`));

  if (moduleCount === 0) {
    // A clean result would claim more than was checked, for example on a Rust repository.
    console.log(
      chalk.yellow(
        "No source files with imports that can be read were found, so none were checked."
      )
    );
    console.log();
    return;
  }

  if (cycles.length === 0) {
    console.log(
      chalk.green(
        scanTruncated
          ? "No circular dependencies found in the scanned entries."
          : "✓ No circular dependencies found."
      ) + chalk.dim(`  (${moduleCount} modules scanned)`)
    );
    console.log();
    return;
  }

  console.log(
    chalk.dim(`${moduleCount} modules · ${cycles.length} circular dependency group(s)\n`)
  );
  cycles.forEach((cycle, i) => {
    const suffix = cycle.size === 1 ? "self-import" : `${cycle.size} files`;
    console.log(
      `${chalk.red("⛔")} ${chalk.red(String(i + 1).padStart(2))}  ${rings[i]}  ${chalk.dim(`(${suffix})`)}`
    );
  });
  console.log();
  console.log(
    chalk.dim(
      "Break a cycle by extracting the shared code into a third module, or by\ninverting one import (depend on an interface/callback instead of the concrete module)."
    )
  );
  console.log();
}

/**
 * Run the standalone `bootcamp cycles` command: clone/resolve the target repo,
 * build the import graph, and report circular import groups. Reuses the same
 * `buildImportGraph` engine as `IMPACT.md` and `bootcamp coupling`, so it never
 * invokes the LLM.
 */
export async function runCyclesCommand(repoUrl: string, opts: CyclesCommandOptions): Promise<void> {
  const maxCycles = finiteOr(opts.maxCycles, 0, { min: 0 });

  const maxFiles = finiteOr(opts.maxFiles, DEFAULT_MAX_FILES, { min: 1 });

  await withResolvedRepo(repoUrl, opts, "Cycle analysis failed", async (repoSource) => {
    const { scanRoot, scanOpts } = await resolveCommandScanScope(repoSource.path, opts);
    // Probe one additional entry to tell a partial scan from an exact fit.
    const scan = scanOpts
      ? await scanRepositoryFiles(repoSource.path, maxFiles + 1, scanOpts)
      : await scanRepositoryFiles(repoSource.path, maxFiles + 1);
    const scanTruncated = scan.files.length > maxFiles;
    const files = scanTruncated ? scan.files.slice(0, maxFiles) : scan.files;
    const fullGraph = await buildImportGraph(scanRoot, files);
    const { moduleCount, cycles, rings } = detectCyclesInImportGraph(fullGraph);

    if (opts.json) {
      console.log(
        JSON.stringify(
          {
            repo: repoSource.repoInfo.fullName,
            moduleCount,
            scanTruncated,
            cycleCount: cycles.length,
            largestCycleSize: cycles.length > 0 ? cycles[0].size : 0,
            cycles,
          },
          null,
          2
        )
      );
    } else {
      if (scanTruncated) {
        console.log(
          chalk.yellow(
            `Partial report: --max-files ${maxFiles} was exceeded. Increase --max-files to check more entries.`
          )
        );
      }
      printReport(repoSource.repoInfo.fullName, moduleCount, cycles, rings, scanTruncated);
    }

    if (opts.check && cycles.length > maxCycles) {
      if (!opts.json) {
        console.error(
          chalk.red(
            `❌ Found ${cycles.length} circular dependency group(s); maximum allowed is ${maxCycles}.`
          )
        );
      }
      return 1;
    }

    return opts.check && scanTruncated ? 1 : 0;
  });
}
