import chalk from "chalk";

import { analyzeChangeImpact, buildImportGraph, getKeyFilesForImpact } from "../impact.js";
import { scanRepositoryFiles } from "../services/clone-service.js";
import type { ChangeImpact, RepoProvider } from "../types.js";
import { finiteOr } from "../utils.js";
import { resolveCommandScanScope, withResolvedRepo } from "./_shared.js";
import { DEFAULT_MAX_FILES } from "../scan-limits.js";

/** Options accepted by the `bootcamp impact` command. */
export interface ImpactCommandOptions {
  branch?: string;
  /** Restrict analysis to a relative sub-path of the repository. */
  subdir?: string;
  /** Extra glob patterns to skip during the file scan. */
  exclude?: string[];
  /** Opt-in to allow Git credentials/SSH for private or enterprise repositories. */
  auth?: boolean;
  /** Custom self-hosted Git host-to-provider mappings. */
  customHosts?: Record<string, RepoProvider>;
  /** Emit the impact analysis as JSON for machine consumption. */
  json?: boolean;
  /** When no file is given, how many key files to analyze. Defaults to 10. */
  top?: number;
  /** Maximum scan entries, including directories. Defaults to 500. */
  maxFiles?: number;
  /** Keep the temporary clone (remote repos only). */
  keepTemp?: boolean;
  verbose?: boolean;
}

/** Normalize simple path aliases without resolving the path on disk. */
function normalizePath(file: string): string {
  return file
    .replace(/\\/g, "/")
    .replace(/\/+/g, "/")
    .replace(/(^|\/)\.(?=\/)/g, "")
    .replace(/^\/+/, "");
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function impactCounts(impact: ChangeImpact): string {
  return (
    `imported by ${impact.importedBy.length}` +
    ` · affects ${plural(impact.affectedFiles.length, "file")}` +
    ` · ${plural(impact.affectedTests.length, "test")}` +
    ` · ${plural(impact.affectedDocs.length, "doc")}`
  );
}

function printList(label: string, items: string[], color: typeof chalk.green, cap = 25): void {
  console.log(color.bold(`${label} (${items.length})`));
  if (items.length === 0) {
    console.log(chalk.dim("  —"));
  } else {
    for (const item of items.slice(0, cap)) {
      console.log(`  ${color("•")} ${item}`);
    }
    if (items.length > cap) {
      console.log(chalk.dim(`  … +${items.length - cap} more`));
    }
  }
}

function printDetail(impact: ChangeImpact): void {
  console.log(chalk.bold(`\n🎯 ${impact.file}`));
  console.log(chalk.dim(`  ${impactCounts(impact)}\n`));
  printList("Imports", impact.imports, chalk.cyan);
  printList("Imported by", impact.importedBy, chalk.blue);
  printList("Affected files", impact.affectedFiles, chalk.yellow);
  printList("Affected tests", impact.affectedTests, chalk.green);
  printList("Affected docs", impact.affectedDocs, chalk.magenta);
}

function printSummary(impacts: ChangeImpact[]): void {
  for (const impact of impacts) {
    console.log(chalk.bold(impact.file));
    console.log(chalk.dim(`  ${impactCounts(impact)}`));
  }
}

/**
 * Run the standalone `bootcamp impact` command: clone/resolve the target repo,
 * scan it, and build an import graph to compute change-impact ("blast radius").
 * With a `<file>` argument, prints the files, tests, and docs that a change to
 * that file would affect; without one, summarizes the repo's key entry-point
 * files. Reuses the same `buildImportGraph`/`analyzeChangeImpact` engine that
 * powers `IMPACT.md`, so it never invokes the LLM.
 */
export async function runImpactCommand(
  repoUrl: string,
  file: string | undefined,
  opts: ImpactCommandOptions
): Promise<void> {
  const normalized = file === undefined ? undefined : normalizePath(file);
  if (normalized === "") {
    console.error(chalk.red("Pass a repository-relative path to a source file."));
    process.exit(1);
    return;
  }
  const top = finiteOr(opts.top, 10, { min: 1 });

  await withResolvedRepo(repoUrl, opts, "Impact analysis failed", async (repoSource) => {
    const maxFiles = finiteOr(opts.maxFiles, DEFAULT_MAX_FILES, { min: 1 });
    const { scanRoot, scanOpts } = await resolveCommandScanScope(repoSource.path, opts);
    // Read one extra entry to distinguish an exact fit from a partial scan.
    const scan = scanOpts
      ? await scanRepositoryFiles(repoSource.path, maxFiles + 1, scanOpts)
      : await scanRepositoryFiles(repoSource.path, maxFiles + 1);
    const scanTruncated = scan.files.length > maxFiles;
    const files = scanTruncated ? scan.files.slice(0, maxFiles) : scan.files;
    const graph = await buildImportGraph(scanRoot, files);

    if (normalized && !graph.has(normalized)) {
      console.error(chalk.red(`File not found in scanned sources: ${normalized}`));
      console.error(
        chalk.dim(
          scanTruncated
            ? `Increase --max-files (currently ${maxFiles}) and retry; the scan was partial.`
            : "Pass a repository-relative path to a scanned source file (e.g. src/index.ts)."
        )
      );
      return 1;
    }

    const targets = normalized ? [normalized] : getKeyFilesForImpact(files).slice(0, top);

    const impacts: ChangeImpact[] = [];
    for (const target of targets) {
      impacts.push(await analyzeChangeImpact(scanRoot, files, target, graph));
    }

    if (!opts.json && scanTruncated) {
      console.log(
        chalk.yellow(
          `Partial report: --max-files ${maxFiles} was exceeded. Results cover only the scanned entries.`
        )
      );
    }

    if (opts.json) {
      console.log(
        JSON.stringify({ repo: repoSource.repoInfo.fullName, scanTruncated, impacts }, null, 2)
      );
    } else if (impacts.length === 0) {
      console.log(chalk.yellow("\n🎯 No key source files detected to analyze."));
      console.log(chalk.dim("Pass a specific file: bootcamp impact <repo> <path>\n"));
    } else {
      console.log(chalk.bold("\n🎯 Change Impact"));
      console.log(chalk.dim(`Repository: ${repoSource.repoInfo.fullName}`));
      if (normalized) {
        printDetail(impacts[0]);
        console.log();
      } else {
        console.log(
          chalk.dim(`Top ${impacts.length} key files — run with a file path for full detail\n`)
        );
        printSummary(impacts);
        console.log();
      }
    }

    return 0;
  });
}
