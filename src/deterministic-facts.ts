/**
 * Deterministic Repository Facts Builder
 *
 * Synthesizes a valid RepoFacts payload strictly from static scan signals
 * (manifests, file tree, detected tasks, CI workflows, README, and health
 * checks) so `bootcamp <repo> --no-ai` can emit a full onboarding kit with no
 * Copilot token or network LLM call.
 */

import { computeRepoHealth } from "./health.js";
import { commandCoverageNote, findGuidanceCommand } from "./command-guidance.js";
import { isLanguageFile } from "./ingest.js";
import type { Entrypoint, FileInfo, RepoFacts, RepoInfo, ScanResult } from "./types.js";
import { isTestFile } from "./utils.js";

const DIR_PURPOSE_HINTS: Record<string, string> = {
  src: "Primary application or library source code",
  lib: "Core library modules",
  app: "Application routes, pages, or entry modules",
  cmd: "Executable command entrypoints",
  internal: "Private internal packages",
  pkg: "Reusable public packages",
  packages: "Monorepo workspace packages",
  apps: "Monorepo applications",
  services: "Backend services",
  api: "API routes and handlers",
  web: "Web frontend or server assets",
  client: "Client-side application code",
  server: "Server-side application code",
  test: "Automated test suite",
  tests: "Automated test suite",
  __tests__: "Automated test suite",
  spec: "Test specifications",
  docs: "Project documentation",
  doc: "Project documentation",
  scripts: "Developer automation and maintenance scripts",
  config: "Configuration files",
  infra: "Infrastructure and deployment definitions",
  deploy: "Deployment manifests and configuration",
  examples: "Usage examples",
  ".github": "GitHub Actions workflows and repository templates",
};

/** Cut at the last whole word that fits and show that text was left out. */
function truncateWords(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > 0 ? cut.slice(0, lastSpace) : cut).replace(/[\s,;:(]+$/, "")}…`;
}

/**
 * The name a root document has in this repository. Repositories also use
 * `readme.md` or `README.rst`, and a name that is not there reads as a wrong path.
 */
function rootDocument(files: FileInfo[], stem: "readme" | "contributing"): string {
  const extensions = ["", ".md", ".rst", ".txt"];
  const names = files
    .filter((file) => !file.isDirectory)
    .map((file) => file.path)
    .filter((path) => path.toLowerCase().startsWith(stem));
  for (const extension of extensions) {
    const name = names.find((path) => path.toLowerCase() === `${stem}${extension}`);
    if (name) return name;
  }
  return `${stem.toUpperCase()}.md`;
}

function extractReadmeSummary(readme: string | null): { purpose?: string; description?: string } {
  if (!readme) return {};
  // `[Name]` is a link only where the README also defines `[Name]: address`.
  const linkLabels = new Set(
    [...readme.matchAll(/^\s{0,3}\[([^\]]+)\]:\s/gm)].map((match) => match[1].toLowerCase())
  );
  const plainText = (text: string): string =>
    text
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1")
      .replace(/\[([^\]]+)\]/g, (whole: string, label: string) =>
        linkLabels.has(label.toLowerCase()) ? label : whole
      );
  const lines = readme.split(/\r?\n/);
  const paragraphs: string[] = [];
  let current: string[] = [];
  let inFence = false;

  const flush = (): void => {
    const text = current.join(" ").replace(/\s+/g, " ").trim();
    current = [];
    if (!text) return;
    // Skip badge-only lines, HTML layout tags, and horizontal rules
    if (/^(?:<[^>]+>|!\[|\[!\[|---|\*\*\*|___)/.test(text)) return;
    if (text.length < 15) return;
    paragraphs.push(text);
  };

  for (const raw of lines) {
    // The summary is placed in a quote of its own, so drop the README's marker.
    const line = raw.trim().replace(/^(?:>\s?)+/, "");
    if (/^```|^~~~/.test(line)) {
      inFence = !inFence;
      flush();
      continue;
    }
    if (inFence) continue;
    // A row of punctuation under a single line makes that line a heading.
    if (/^([=\-*^"])\1{2,}$/.test(line)) {
      if (current.length === 1) current = [];
      flush();
      continue;
    }
    if (/^\[[^\]]+\]:\s/.test(line)) {
      flush();
      continue;
    }
    if (!line || /^#{1,6}\s/.test(line) || /^<div\b|^<\/div>|^<p\b|^<\/p>/.test(line)) {
      flush();
      continue;
    }
    current.push(line);
  }
  flush();

  if (paragraphs.length === 0) return {};
  const first = plainText(paragraphs[0]).trim();
  const sentenceMatch = first.match(/^(.+?[.!?])(?:\s|$)/);
  const purpose = truncateWords(sentenceMatch ? sentenceMatch[1] : first, 160);
  const description = truncateWords(
    plainText(
      paragraphs
        .slice(0, 2)
        .map((paragraph) => (/[.!?:;]\W*$/.test(paragraph) ? paragraph : `${paragraph}.`))
        .join(" ")
    ),
    420
  );
  return { purpose, description };
}

function inferKeyDirs(scanResult: ScanResult): RepoFacts["structure"]["keyDirs"] {
  const byTopDir = new Map<string, string[]>();
  for (const file of scanResult.files) {
    if (file.isDirectory || !file.path.includes("/")) continue;
    const top = file.path.split("/")[0];
    const list = byTopDir.get(top) ?? [];
    list.push(file.path);
    byTopDir.set(top, list);
  }

  return [...byTopDir.entries()]
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .slice(0, 12)
    .map(([dir, files]) => ({
      path: `${dir}/`,
      purpose:
        DIR_PURPOSE_HINTS[dir] ??
        DIR_PURPOSE_HINTS[dir.toLowerCase()] ??
        `Contains ${files.length} scanned file${files.length === 1 ? "" : "s"}`,
      keyFiles: files.slice(0, 5),
    }));
}

function inferComponents(scanResult: ScanResult): RepoFacts["architecture"]["components"] {
  if (scanResult.monorepo?.isMonorepo && scanResult.monorepo.workspacePackages.length > 0) {
    // Test fixtures can be workspace packages too, but are not what the project is made of.
    const { workspacePackages } = scanResult.monorepo;
    const projectPackages = workspacePackages.filter((pkg) => !isTestFile(`${pkg.path}/file`));
    const packages = projectPackages.length > 0 ? projectPackages : workspacePackages;
    return packages.slice(0, 12).map((pkg) => ({
      name: pkg.name,
      description: `Workspace package at ${pkg.path}`,
      directory: pkg.path,
    }));
  }

  const srcSubdirs = new Map<string, number>();
  for (const file of scanResult.files) {
    if (file.isDirectory) continue;
    const parts = file.path.split("/");
    if (parts.length >= 3 && (parts[0] === "src" || parts[0] === "lib" || parts[0] === "app")) {
      const key = `${parts[0]}/${parts[1]}`;
      srcSubdirs.set(key, (srcSubdirs.get(key) ?? 0) + 1);
    }
  }

  if (srcSubdirs.size > 0) {
    return [...srcSubdirs.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 10)
      .map(([directory, count]) => ({
        name: directory.split("/")[1],
        description: `Module group containing ${count} scanned file${count === 1 ? "" : "s"}`,
        directory,
      }));
  }

  return inferKeyDirs(scanResult)
    .slice(0, 8)
    .map((dir) => ({
      name: dir.path.replace(/\/$/, ""),
      description: dir.purpose,
      directory: dir.path.replace(/\/$/, ""),
    }));
}

function inferEntrypoints(scanResult: ScanResult): Entrypoint[] {
  const candidates: Array<{ pattern: RegExp; type: Entrypoint["type"]; description: string }> = [
    { pattern: /^(?:src\/)?cli\.[cm]?[jt]sx?$/i, type: "cli", description: "CLI entrypoint" },
    {
      pattern: /^(?:src\/)?(?:server|web\/server)\.[cm]?[jt]sx?$/i,
      type: "server",
      description: "Server entrypoint",
    },
    {
      pattern: /^(?:src\/|source\/)?(?:index|main)\.[cm]?[jt]sx?$/i,
      type: "main",
      description: "Main module entrypoint",
    },
    { pattern: /^(?:cmd\/[^/]+\/)?main\.go$/i, type: "binary", description: "Go main binary" },
    { pattern: /^src\/main\.rs$/i, type: "binary", description: "Rust binary entrypoint" },
    { pattern: /^src\/lib\.rs$/i, type: "library", description: "Rust library crate root" },
    {
      pattern: /^(?:src\/[^/]+\/)?(?:__main__|main|app|cli|wsgi|asgi)\.py$/i,
      type: "main",
      description: "Python entrypoint",
    },
    { pattern: /(?:^|\/)Program\.cs$/i, type: "main", description: ".NET application entrypoint" },
    {
      pattern: /(?:^|\/)(?:Main|Application)\.java$/i,
      type: "main",
      description: "Java application entrypoint",
    },
  ];

  const found: Entrypoint[] = [];
  const seen = new Set<string>();
  for (const file of scanResult.files) {
    if (file.isDirectory || seen.has(file.path)) continue;
    for (const rule of candidates) {
      if (rule.pattern.test(file.path)) {
        seen.add(file.path);
        found.push({ path: file.path, type: rule.type, description: rule.description });
        break;
      }
    }
    if (found.length >= 10) break;
  }
  return found;
}

function buildDeterministicFirstTasks(
  scanResult: ScanResult,
  entrypoints: Entrypoint[]
): RepoFacts["firstTasks"] {
  const tasks: RepoFacts["firstTasks"] = [];
  const filePaths = new Set(scanResult.files.filter((f) => !f.isDirectory).map((f) => f.path));
  const pickExisting = (candidates: string[]): string[] =>
    candidates.filter((p) => filePaths.has(p)).slice(0, 4);

  const { languages } = scanResult.stack;
  const testCmd = findGuidanceCommand(scanResult.commands, "test", languages);
  const testNote = commandCoverageNote(testCmd, languages);
  const entryFiles = pickExisting(entrypoints.map((e) => e.path));
  const testFiles = [...filePaths]
    .filter(
      (path) =>
        /(?:test|spec)[^/]*$/i.test(path) &&
        isTestFile(path) &&
        languages.some((language) => isLanguageFile(path, language))
    )
    .slice(0, 3);

  const hasEntrypoint = entryFiles.length > 0;
  if (testCmd) {
    tasks.push({
      title: hasEntrypoint
        ? "Run the test suite and trace one entrypoint"
        : "Run the test suite and trace one test",
      description: `Execute \`${testCmd.command}\` locally to verify your setup, then ${
        hasEntrypoint
          ? "read through the main entrypoint to see how requests or commands flow"
          : "follow one test into the code it covers"
      }.${testNote}`,
      difficulty: "beginner",
      category: "test",
      files: entryFiles.length > 0 ? entryFiles : testFiles,
      why: "Confirms a working local development loop before making changes.",
      ...(testCmd.evidence ? { evidence: testCmd.evidence } : {}),
    });
  }

  const health = computeRepoHealth(scanResult);
  const failingChecks = health.checks.filter((c) => c.status === "fail" || c.status === "warn");
  for (const check of failingChecks.slice(0, 3)) {
    const related = pickExisting([
      rootDocument(scanResult.files, "readme"),
      rootDocument(scanResult.files, "contributing"),
      "package.json",
      "Cargo.toml",
      "pyproject.toml",
      "go.mod",
    ]);
    tasks.push({
      title: `Improve onboarding readiness: ${check.label}`,
      description: check.recommendation || check.detail,
      difficulty: check.category === "Documentation" ? "beginner" : "intermediate",
      category: check.category === "Documentation" ? "docs" : "refactor",
      files: related,
      why: `Addresses deterministic health check (${check.category}): ${check.detail}.`,
    });
  }

  if (tasks.length === 0) {
    const sampleFiles = scanResult.files
      .filter((f) => !f.isDirectory)
      .slice(0, 3)
      .map((f) => f.path);
    tasks.push({
      title: "Explore the codebase entrypoints and add a focused test",
      description:
        "Walk through the primary source modules, run the build/test commands, and add a test covering an edge case.",
      difficulty: "beginner",
      category: "test",
      files: entryFiles.length > 0 ? entryFiles : sampleFiles,
      why: "Builds familiarity with project structure and verification conventions.",
    });
  }

  return tasks;
}

/**
 * Build a schema-compatible RepoFacts object deterministically from ScanResult
 * without calling any LLM.
 */
export function buildDeterministicRepoFacts(repoInfo: RepoInfo, scanResult: ScanResult): RepoFacts {
  const readmeSummary = extractReadmeSummary(scanResult.readme);
  const stackLanguages =
    scanResult.stack.languages.length > 0 ? scanResult.stack.languages.join(", ") : "software";
  const frameworkSuffix =
    scanResult.stack.frameworks.length > 0
      ? ` using ${scanResult.stack.frameworks.slice(0, 3).join(", ")}`
      : "";

  const purpose =
    readmeSummary.purpose || `${repoInfo.repo} — ${stackLanguages} repository${frameworkSuffix}`;
  const description =
    readmeSummary.description ||
    `${repoInfo.fullName} is a ${stackLanguages} project${frameworkSuffix} built with ${scanResult.stack.buildSystem || "standard tooling"} (${scanResult.files.filter((f) => !f.isDirectory).length} scanned files). Generated deterministically with --no-ai.`;

  const keyDirs = inferKeyDirs(scanResult);
  const entrypoints = inferEntrypoints(scanResult);
  const testDirs = keyDirs
    .map((d) => d.path)
    .filter((p) => /^(?:tests?|__tests__|spec|e2e)\/$/i.test(p));
  const docsDirs = keyDirs.map((d) => d.path).filter((p) => /^docs?\/$/i.test(p));

  const prerequisites: string[] = [];
  if (
    scanResult.stack.languages.includes("TypeScript") ||
    scanResult.stack.languages.includes("JavaScript")
  ) {
    prerequisites.push("Node.js");
  }
  if (scanResult.stack.packageManager) {
    prerequisites.push(scanResult.stack.packageManager);
  }
  if (scanResult.stack.languages.includes("Python")) prerequisites.push("Python");
  if (scanResult.stack.languages.includes("Go")) prerequisites.push("Go");
  if (scanResult.stack.languages.includes("Rust")) prerequisites.push("Rust / Cargo");
  if (
    scanResult.stack.languages.includes("Java") ||
    scanResult.stack.languages.includes("Kotlin")
  ) {
    prerequisites.push("JDK");
  }
  if (scanResult.stack.languages.includes("C#")) prerequisites.push(".NET SDK");
  if (scanResult.stack.hasDocker) prerequisites.push("Docker (optional)");

  const nodeManager = ["npm", "pnpm", "yarn", "bun"].find(
    (manager) => manager === scanResult.stack.packageManager
  );
  const installCommand =
    scanResult.commands.find((c) => /^(?:install|setup)$/i.test(c.name))?.command ??
    (nodeManager ? `${nodeManager} install` : undefined);
  const { languages } = scanResult.stack;
  const testCmd = findGuidanceCommand(scanResult.commands, "test", languages);
  const testNote = commandCoverageNote(testCmd, languages);
  const buildCmd = findGuidanceCommand(scanResult.commands, "build", languages);
  const buildNote = commandCoverageNote(buildCmd, languages);
  const devCmd = findGuidanceCommand(scanResult.commands, "dev");

  const steps: string[] = [];
  if (installCommand) steps.push(`Install dependencies: \`${installCommand}\``);
  if (buildCmd)
    steps.push(`Build the project: \`${buildCmd.command}\`${buildNote && `.${buildNote}`}`);
  if (testCmd)
    steps.push(`Run the test suite: \`${testCmd.command}\`${testNote && `.${testNote}`}`);
  if (devCmd) steps.push(`Start local development: \`${devCmd.command}\``);
  if (steps.length === 0) {
    steps.push("Inspect the repository README and manifest files for setup instructions.");
  }

  const contributingFile = rootDocument(scanResult.files, "contributing");
  const sources = [
    ...(scanResult.readme ? [rootDocument(scanResult.files, "readme")] : []),
    ...(scanResult.contributing ? [contributingFile] : []),
    ...new Set(scanResult.commands.map((c) => c.source).filter(Boolean)),
  ].slice(0, 12);

  const mainChecks = [
    ...new Set(scanResult.ciWorkflows.flatMap((w) => w.mainSteps).filter(Boolean)),
  ].slice(0, 10);

  return {
    repoName: repoInfo.fullName,
    purpose,
    description,
    confidence: "medium",
    sources,
    stack: { ...scanResult.stack },
    quickstart: {
      prerequisites: [...new Set(prerequisites)],
      steps,
      commands: scanResult.commands.map((c) => ({ ...c })),
      sources,
    },
    structure: {
      keyDirs,
      entrypoints,
      testDirs,
      docsDirs,
      sources,
    },
    ci: {
      workflows: scanResult.ciWorkflows.map((w) => ({ ...w })),
      mainChecks,
      sources: scanResult.ciWorkflows.map((w) => w.file),
    },
    contrib: {
      howToAddFeature: [
        "Locate the relevant module in the repository layout and review the files that import it before changing it.",
        "Implement the change following existing patterns in neighboring files.",
        ...(testCmd
          ? [`Verify with \`${testCmd.command}\`.${testNote}`]
          : ["Run the project test suite."]),
      ],
      howToAddTest: [
        ...(testDirs.length > 0
          ? [`Add focused test cases under ${testDirs.join(", ")}.`]
          : ["Add tests alongside the modified module."]),
        ...(testCmd ? [`Run \`${testCmd.command}\` to confirm tests pass.${testNote}`] : []),
      ],
      sources: scanResult.contributing ? [contributingFile] : sources,
    },
    architecture: {
      overview: `Deterministic structural summary of ${repoInfo.fullName} (${stackLanguages}${frameworkSuffix}). Run without --no-ai for narrative LLM synthesis.`,
      components: inferComponents(scanResult),
      sources,
    },
    firstTasks: buildDeterministicFirstTasks(scanResult, entrypoints),
    runbook: {
      applicable: scanResult.stack.hasDocker || scanResult.stack.hasCi,
      deploySteps: scanResult.stack.hasDocker
        ? ["Build and run using the repository's Dockerfile / Docker Compose configuration."]
        : [],
      observability: [],
      incidents: [],
      sources,
    },
  };
}
