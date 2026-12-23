import chalk from "chalk";

import {
  extractDependencies,
  generateDependencyDiagram,
  type Dependency,
  type DependencyAnalysis,
} from "../deps.js";
import type { RepoProvider } from "../types.js";
import { resolveCommandScanScope, withResolvedRepo } from "./_shared.js";

/** Options accepted by the `bootcamp deps` command. */
export interface DepsCommandOptions {
  branch?: string;
  /** Restrict dependency inspection to a relative sub-path of the repository. */
  subdir?: string;
  /** Extra glob patterns whose manifests are skipped during dependency discovery. */
  exclude?: string[];
  /** Opt-in to allow Git credentials/SSH for private or enterprise repositories. */
  auth?: boolean;
  /** Custom self-hosted Git host-to-provider mappings. */
  customHosts?: Record<string, RepoProvider>;
  /** Emit the dependency analysis as JSON for machine consumption. */
  json?: boolean;
  /** Print the Mermaid dependency graph instead of the human-readable report. */
  diagram?: boolean;
  /** Keep the temporary clone (remote repos only). */
  keepTemp?: boolean;
  verbose?: boolean;
}

/** Human-friendly label (with source file) for each detected package manager. */
const MANAGER_LABEL: Record<string, string> = {
  npm: "npm (package.json)",
  cargo: "Cargo (Cargo.toml)",
  poetry: "Poetry (pyproject.toml)",
  pip: "pip (pyproject.toml or requirements.txt)",
  go: "Go modules (go.mod)",
  nuget: "NuGet (.csproj / Directory.Packages.props)",
  maven: "Maven (pom.xml)",
  gradle: "Gradle (build.gradle)",
};

function managerLabel(packageManager: string): string {
  return MANAGER_LABEL[packageManager] ?? packageManager;
}

function countLine(label: string, count: number, color: typeof chalk.green): string {
  return `  ${chalk.bold(label.padEnd(12))}${color(String(count).padStart(4))}`;
}

function printDepTable(title: string, list: Dependency[], cap: number): void {
  if (list.length === 0) return;
  console.log(chalk.bold(title));
  const nameWidth = Math.min(40, Math.max(10, ...list.slice(0, cap).map((dep) => dep.name.length)));
  for (const dep of list.slice(0, cap)) {
    console.log(
      `  ${dep.name.padEnd(nameWidth)} ${chalk.dim(dep.version)}${dep.ecosystem ? chalk.dim(` (${dep.ecosystem}; ${dep.sourceFile})`) : ""}`
    );
  }
  if (list.length > cap) {
    console.log(chalk.dim(`  … +${list.length - cap} more`));
  }
  console.log();
}

function printReport(deps: DependencyAnalysis, repoName: string): void {
  console.log(chalk.bold("\n📦 Dependencies"));
  console.log(chalk.dim(`Repository: ${repoName}`));
  console.log(
    chalk.dim(
      deps.packageManagers
        ? `Package managers: ${deps.packageManagers.map((manager) => managerLabel(manager).split(" (")[0]).join(", ")}\n`
        : `Package manager: ${managerLabel(deps.packageManager)}\n`
    )
  );

  console.log(countLine("Runtime", deps.runtime.length, chalk.green));
  console.log(countLine("Development", deps.dev.length, chalk.cyan));
  if (deps.peer.length > 0) {
    console.log(countLine("Peer", deps.peer.length, chalk.magenta));
  }
  console.log(countLine("Total", deps.totalCount, chalk.bold));
  console.log();

  if (deps.categories.length > 0) {
    console.log(chalk.bold("By category"));
    for (const category of deps.categories.slice(0, 10)) {
      const shown = category.deps.slice(0, 8).join(", ");
      const extra = category.deps.length > 8 ? chalk.dim(` +${category.deps.length - 8} more`) : "";
      console.log(`  ${chalk.cyan(category.name)}${chalk.dim(": ")}${shown}${extra}`);
    }
    console.log();
  }

  printDepTable("Runtime dependencies", deps.runtime, 40);
  printDepTable("Development dependencies", deps.dev, 20);
  printDepTable("Peer dependencies", deps.peer, 20);
}

/**
 * Run the standalone `bootcamp deps` command: clone/resolve the target repo,
 * detect its package manager (npm, Cargo, pip/Poetry, or Go), and report the
 * dependency breakdown — grouped by smart categories — as a human-readable
 * table, machine-readable `--json`, or a Mermaid `--diagram`. Reuses the same
 * deterministic `extractDependencies` engine that powers `DEPENDENCIES.md`,
 * so it never invokes the LLM.
 */
export async function runDepsCommand(repoUrl: string, opts: DepsCommandOptions): Promise<void> {
  await withResolvedRepo(repoUrl, opts, "Dependency analysis failed", async (repoSource) => {
    const { scanRoot, exclude } = await resolveCommandScanScope(repoSource.path, opts);
    // Exclusions filter the bounded manifest walk with the file scanner's glob semantics.
    const deps = await extractDependencies(scanRoot, {
      repositoryRoot: repoSource.path,
      ...(exclude ? { exclude } : {}),
    });

    if (!deps) {
      if (opts.json) {
        console.log(
          JSON.stringify({ repo: repoSource.repoInfo.fullName, dependencies: null }, null, 2)
        );
      } else if (opts.diagram) {
        console.log('graph TD\n  empty["No recognized dependency manifest found."]');
      } else {
        console.log(chalk.yellow("\n📦 No recognized dependency manifest found."));
        console.log(
          chalk.dim(
            "Looked for package.json, Cargo.toml, pyproject.toml, requirements.txt, go.mod, .csproj/Directory.Packages.props, pom.xml, and build.gradle.\n"
          )
        );
      }
      return;
    }

    if (opts.diagram) {
      // Raw Mermaid graph, ready to pipe into a renderer or a Markdown fence.
      console.log(generateDependencyDiagram(deps, repoSource.repoInfo.repo));
    } else if (opts.json) {
      console.log(
        JSON.stringify(
          {
            repo: repoSource.repoInfo.fullName,
            packageManager: deps.packageManager,
            ...(deps.packageManagers ? { packageManagers: deps.packageManagers } : {}),
            totalCount: deps.totalCount,
            counts: {
              runtime: deps.runtime.length,
              dev: deps.dev.length,
              peer: deps.peer.length,
            },
            runtime: deps.runtime,
            dev: deps.dev,
            peer: deps.peer,
            categories: deps.categories,
            ...(deps.discoveryTruncated ? { discoveryTruncated: true } : {}),
          },
          null,
          2
        )
      );
    } else {
      printReport(deps, repoSource.repoInfo.fullName);
    }
    if (deps.discoveryTruncated) {
      // Route to stderr under --json/--diagram so stdout stays machine-readable.
      const note = chalk.yellow(
        "Nested manifest discovery hit its limit; some dependencies may be missing. Narrow the scan with --subdir or --exclude."
      );
      if (opts.json || opts.diagram) console.error(note);
      else console.log(note);
    }
  });
}
