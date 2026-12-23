/**
 * Document Generator
 * Generates markdown documentation from repo_facts.json
 */

import type {
  RepoFacts,
  BootcampOptions,
  RepoInfo,
  ScanResult,
  EvidenceCitation,
} from "./types.js";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { getStyleConfig, type StyleConfig } from "./plugins.js";
import { markdownToHtml } from "./formatter.js";
import { buildBlobUrl, buildRelativeSourceUrl, sourcePathCode } from "./source-links.js";
import { commandCoverageNote, findGuidanceCommand } from "./command-guidance.js";
import type { ComponentLink } from "./component-graph.js";
import { evidenceUrl, verifyCitation } from "./evidence.js";
import { describeFactPathCheck } from "./fact-paths.js";
import { isLanguageFile } from "./ingest.js";
import { isTestFile } from "./utils.js";
import {
  isMultilineCode,
  markdownCodeBlock,
  markdownCodeSpan,
  markdownCommandName,
} from "./markdown-code.js";

/** Maximum items shown in summary sections of BOOTCAMP.md */
const MAX_BOOTCAMP_SUMMARY_ITEMS = 5;
/** Maximum beginner tasks shown in the quick-start section */
const MAX_QUICK_TASKS = 3;
/** Maximum audience-specific files shown in focused sections */
const MAX_AUDIENCE_FILES = 6;
/** Maximum highlighted tasks shown in audience guidance sections */
const MAX_AUDIENCE_TASKS = 3;

type Audience = BootcampOptions["audience"];
type RepoTask = RepoFacts["firstTasks"][number];

function guidanceEvidenceLabel(
  citation: EvidenceCitation | undefined,
  scan: Pick<ScanResult, "files" | "keySourceFiles"> | undefined,
  repoInfo?: RepoInfo
): string {
  const evidence = verifyCitation(citation, scan);
  if (evidence.status === "unverified") return "**Evidence:** Unverified; check the repository.";
  const range =
    evidence.lineStart === evidence.lineEnd
      ? String(evidence.lineStart)
      : `${evidence.lineStart}-${evidence.lineEnd}`;
  const label = sourcePathCode(`${evidence.path}:${range}`);
  const url = evidenceUrl(evidence, repoInfo);
  return `**Source excerpt:** ${url ? `[${label}](${url})` : label} (text match)`;
}

const GUIDANCE_EVIDENCE_NOTE =
  "Source excerpts are matched against scanned text; they do not prove the guidance is correct. Check unverified guidance before acting.";

/** Checkout metadata for setup instructions; paths describe the selected scope. */
export interface OnboardingCheckoutContext {
  repoInfo: RepoInfo;
  localPath?: string;
  /** Explicit analyzed branch or tag, including refs that produce detached HEAD. */
  ref?: string;
}

/** Document availability supplied by the kit assembler; standalone calls keep style defaults. */
export interface BootcampDocumentContext {
  availableDocuments: ReadonlySet<string>;
  /** Temporary ownership markers used only while formatter plugins run. */
  navigationMarkers?: readonly [string, string];
}

function quoteBashArgument(value: string): string {
  return `'${value.replace(/'/g, `'"'"'`)}'`;
}

const AUDIENCE_PROFILES: Record<
  Audience,
  {
    label: string;
    onboardingTitle: string;
    onboardingDescription: string;
    architectureTitle: string;
    architectureDescription: string;
    firstTaskTitle: string;
    firstTaskDescription: string;
    architectureChecklist: string[];
    categoryOrder: RepoTask["category"][];
    filePatterns: RegExp[];
  }
> = {
  all: {
    label: "all engineers",
    onboardingTitle: "Start Here",
    onboardingDescription: "General onboarding — explore the codebase at your own pace.",
    architectureTitle: "Architecture Focus",
    architectureDescription: "Use this view to understand the overall system design.",
    firstTaskTitle: "Recommended first tasks",
    firstTaskDescription: "Starter tasks across different areas of the codebase.",
    architectureChecklist: [
      "Trace one key flow from entry point to output.",
      "Identify the main abstractions and their relationships.",
      "Run the test suite and understand how tests are structured.",
    ],
    categoryOrder: ["bug-fix", "test", "feature", "docs", "refactor"],
    filePatterns: [/.*/],
  },
  backend: {
    label: "backend engineers",
    onboardingTitle: "Backend Start Here",
    onboardingDescription:
      "Focus first on request handling, service logic, and persistence boundaries.",
    architectureTitle: "Backend Architecture Focus",
    architectureDescription:
      "Use this view to understand server-side execution paths and data movement.",
    firstTaskTitle: "Backend-first task picks",
    firstTaskDescription: "Prioritized tasks with server-side impact and API/data ownership.",
    architectureChecklist: [
      "Trace one request from entrypoint to business logic and data access.",
      "Map validation/auth boundaries before adding or changing endpoints.",
      "Confirm backend tests covering the touched flow.",
    ],
    categoryOrder: ["feature", "bug-fix", "test", "refactor", "docs"],
    filePatterns: [
      /(api|server|backend|service|controller|handler|route|middleware|db|database|sql|schema|model|repository|worker|queue)/i,
      /\.(go|py|java|rb|php|cs|rs)$/i,
    ],
  },
  frontend: {
    label: "frontend engineers",
    onboardingTitle: "Frontend Start Here",
    onboardingDescription:
      "Focus first on UI flows, state updates, and client-side rendering boundaries.",
    architectureTitle: "Frontend Architecture Focus",
    architectureDescription:
      "Use this view to understand component composition and client data flow.",
    firstTaskTitle: "Frontend-first task picks",
    firstTaskDescription: "Prioritized tasks that improve UI behavior, quality, and UX confidence.",
    architectureChecklist: [
      "Trace one user flow from route entry to rendered component state.",
      "Identify state ownership and data-fetch boundaries before changes.",
      "Run UI-focused tests for components and interaction paths.",
    ],
    categoryOrder: ["feature", "test", "bug-fix", "refactor", "docs"],
    filePatterns: [
      /(frontend|client|ui|web|component|components|view|views|page|pages|layout|style|styles|css|sass|scss|tailwind|hook|hooks|state|redux|store|router)/i,
      /\.(tsx|jsx|css|scss|sass|html)$/i,
    ],
  },
  sre: {
    label: "sre engineers",
    onboardingTitle: "SRE Start Here",
    onboardingDescription:
      "Focus first on deploy paths, observability, and operational safety controls.",
    architectureTitle: "Operations & Reliability Focus",
    architectureDescription:
      "Use this view to understand runtime behavior, release flow, and failure handling.",
    firstTaskTitle: "SRE-first task picks",
    firstTaskDescription:
      "Prioritized tasks that improve reliability, visibility, and incident readiness.",
    architectureChecklist: [
      "Follow the release path from CI checks to deployment targets.",
      "Confirm metrics/logging/alerting coverage for critical flows.",
      "Review runbook and incident checks before production changes.",
    ],
    categoryOrder: ["docs", "feature", "bug-fix", "refactor", "test"],
    filePatterns: [
      /(deploy|deployment|infra|infrastructure|k8s|kubernetes|helm|terraform|ansible|docker|compose|ops|runbook|incident|monitor|metrics|prometheus|grafana|alert|slo|workflow|ci|cd)/i,
      /^\.github\/workflows\//i,
      /(dockerfile|compose|kustomization|chart)/i,
    ],
  },
};

function getAudienceProfile(audience?: Audience) {
  return AUDIENCE_PROFILES[audience || "backend"];
}

function scorePathForAudience(path: string, audience?: Audience): number {
  const profile = getAudienceProfile(audience);
  const target = path.toLowerCase();
  return profile.filePatterns.reduce((score, pattern) => score + (pattern.test(target) ? 2 : 0), 0);
}

/** Reading order when nothing about the audience decides: lower comes first. */
function readingRank(path: string, facts: RepoFacts): number {
  if (/^(?:readme|contributing)(?:\.\w+)?$/i.test(path)) return 0;
  if (facts.structure.entrypoints.some((entrypoint) => entrypoint.path === path)) return 1;
  if (path.startsWith(".")) return 5;
  if (path.endsWith("/")) return 4;
  if (!facts.stack.languages.some((language) => isLanguageFile(path, language))) return 4;
  return isTestFile(path) ? 3 : 2;
}

function getAudienceFiles(
  facts: RepoFacts,
  audience?: Audience,
  limit = MAX_AUDIENCE_FILES
): string[] {
  const candidates = new Set<string>();

  for (const entrypoint of facts.structure.entrypoints) {
    candidates.add(entrypoint.path);
  }
  for (const dir of facts.structure.keyDirs) {
    candidates.add(dir.path);
    for (const file of dir.keyFiles || []) {
      candidates.add(file);
    }
  }
  for (const workflow of facts.ci.workflows) {
    candidates.add(workflow.file);
  }
  for (const dir of facts.structure.docsDirs) {
    candidates.add(dir);
  }
  for (const source of facts.architecture.sources || []) {
    candidates.add(source);
  }
  for (const source of facts.runbook?.sources || []) {
    candidates.add(source);
  }

  const ranked = [...candidates]
    .filter(Boolean)
    .map((item) => ({
      item,
      score: scorePathForAudience(item, audience),
      rank: readingRank(item, facts),
    }))
    .sort((a, b) => b.score - a.score || a.rank - b.rank || a.item.localeCompare(b.item))
    .map((entry) => entry.item);

  return ranked.slice(0, limit);
}

function scoreTaskForAudience(task: RepoTask, audience?: Audience): number {
  const profile = getAudienceProfile(audience);
  const categoryBoost = profile.categoryOrder.length - profile.categoryOrder.indexOf(task.category);
  const fileBoost = task.files.reduce((sum, file) => sum + scorePathForAudience(file, audience), 0);
  return categoryBoost + fileBoost;
}

function getAudienceTasks(facts: RepoFacts, audience?: Audience): RepoTask[] {
  return [...facts.firstTasks].sort(
    (a, b) => scoreTaskForAudience(b, audience) - scoreTaskForAudience(a, audience)
  );
}

/** Audience-ranked picks with the section numbers used in FIRST_TASKS.md. */
export function getFirstTaskRecommendations(
  facts: RepoFacts,
  options?: Pick<BootcampOptions, "audience" | "style">,
  styleConfig?: StyleConfig
): Array<RepoTask & { taskNumber: number; taskHeadingHtml: string }> {
  const ranked = getAudienceTasks(facts, options?.audience)
    .slice(0, resolveStyleConfig(options, styleConfig).firstTasksCount)
    .map((task, rank) => ({ task, rank }));
  const displayOrder = ["beginner", "intermediate", "advanced"].flatMap((difficulty) =>
    ranked.filter(({ task }) => task.difficulty === difficulty)
  );
  return ranked.map(({ task, rank }) => {
    const taskNumber = displayOrder.findIndex((entry) => entry.rank === rank) + 1;
    return {
      ...task,
      taskNumber,
      taskHeadingHtml: markdownToHtml(`### ${taskNumber}. ${task.title}`),
    };
  });
}

function resolveStyleConfig(
  options?: Pick<BootcampOptions, "style">,
  styleConfig?: StyleConfig
): StyleConfig {
  return styleConfig || getStyleConfig(options?.style);
}

function getSectionDepthLimits(sectionDepth: StyleConfig["sectionDepth"]): {
  summaryItems: number;
  quickTasks: number;
} {
  const limits: Record<StyleConfig["sectionDepth"], { summaryItems: number; quickTasks: number }> =
    {
      minimal: { summaryItems: 3, quickTasks: 2 },
      standard: { summaryItems: MAX_BOOTCAMP_SUMMARY_ITEMS, quickTasks: MAX_QUICK_TASKS },
      deep: { summaryItems: 8, quickTasks: 5 },
    };
  return limits[sectionDepth];
}

function tonePrefix(styleConfig: StyleConfig): string {
  const prefix = styleConfig.emoji ? "✨ " : "";
  const toneLine: Record<StyleConfig["tone"], string> = {
    formal: "Structured guidance for predictable execution.",
    casual: "Friendly guidance to help you ship quickly.",
    technical: "Technical guidance focused on precision and system understanding.",
  };
  return `${prefix}${styleConfig.introText}\n\n> ${toneLine[styleConfig.tone]}`;
}

/** Explain a confidence lowered because analysis named missing paths. */
function pathCheckNote(facts: RepoFacts): string {
  const description = describeFactPathCheck(facts.pathCheck);
  return description ? `\n\n*Confidence lowered: ${description}*` : "";
}

/**
 * Format confidence as a badge
 */
function confidenceBadge(confidence?: "high" | "medium" | "low"): string {
  if (!confidence) return "";
  const badges: Record<string, string> = {
    high: "![Confidence: High](https://img.shields.io/badge/confidence-high-brightgreen)",
    medium: "![Confidence: Medium](https://img.shields.io/badge/confidence-medium-yellow)",
    low: "![Confidence: Low](https://img.shields.io/badge/confidence-low-red)",
  };
  return badges[confidence] || "";
}

/**
 * Format sources as a collapsible section
 */
function sourcesSection(sources?: string[], label = "Sources"): string {
  if (!sources || sources.length === 0) return "";
  return `
<details>
<summary>${label}</summary>

${sources.map((s) => `- ${sourcePathCode(s)}`).join("\n")}

</details>
`;
}

/**
 * Render a file path as a clickable markdown link to its remote blob when a
 * remote is known, otherwise as a bare inline-code span (local reading).
 */
function fileLink(filePath: string, repoInfo?: RepoInfo, table = false, relative = false): string {
  const url =
    buildBlobUrl(repoInfo, filePath) ?? (relative ? buildRelativeSourceUrl(filePath) : null);
  const label = sourcePathCode(filePath, table);
  return url ? `[${label}](${url})` : label;
}

/**
 * Generate BOOTCAMP.md - the main 1-page overview
 */
export function generateBootcamp(
  facts: RepoFacts,
  options: BootcampOptions,
  styleConfig?: StyleConfig,
  documents?: BootcampDocumentContext
): string {
  const resolvedStyle = resolveStyleConfig(options, styleConfig);
  const depthLimits = getSectionDepthLimits(resolvedStyle.sectionDepth);
  const prereqs = facts.quickstart.prerequisites.map((p) => `- ${p}`).join("\n");
  const steps = facts.quickstart.steps.map((s, i) => `${i + 1}. ${s}`).join("\n");
  const summaryCommands = facts.quickstart.commands.slice(0, depthLimits.summaryItems);
  const commands = summaryCommands.some((c) => isMultilineCode(c.command))
    ? "\n\n" + summaryCommands.map((c) => markdownCodeBlock(c.command, "bash")).join("\n\n")
    : summaryCommands.map((c) => markdownCodeSpan(c.command)).join(", ");

  const keyDirs = facts.structure.keyDirs
    .slice(0, depthLimits.summaryItems)
    .map((d) => `- ${sourcePathCode(d.path)} - ${d.purpose}`)
    .join("\n");

  const quickTasks = facts.firstTasks
    .filter((t) => t.difficulty === "beginner")
    .slice(0, Math.min(depthLimits.quickTasks, resolvedStyle.firstTasksCount))
    .map((t) => `- **${t.title}**: ${t.description}`)
    .join("\n");

  // Only promise "Run the dev server" when a dev/start/serve command actually
  // exists. Libraries (no dev script) fall back to a neutral build/verify label
  // instead of telling a newcomer to "Run the dev server: npm install".
  const devCommand = findGuidanceCommand(facts.quickstart.commands, "dev");
  const { languages } = facts.stack;
  const fallback =
    findGuidanceCommand(facts.quickstart.commands, "build", languages) ??
    findGuidanceCommand(facts.quickstart.commands, "test", languages);
  const fallbackCommand = fallback?.command;
  const fallbackNote = commandCoverageNote(fallback, languages);
  const verifyCommand = devCommand?.command ?? fallbackCommand;
  const multilineVerification =
    verifyCommand && isMultilineCode(verifyCommand)
      ? `\n\n**Command for step 2:**\n\n${markdownCodeBlock(verifyCommand, "bash")}`
      : "";
  const runVerifyStep = devCommand
    ? isMultilineCode(devCommand.command)
      ? "Run the dev server using the command below"
      : `Run the dev server: ${markdownCodeSpan(devCommand.command)}`
    : fallbackCommand
      ? isMultilineCode(fallbackCommand)
        ? `Build/verify using the command below${fallbackNote && "."}${fallbackNote}`
        : `Build/verify: ${markdownCodeSpan(fallbackCommand)}${fallbackNote && `.${fallbackNote}`}`
      : "Build/verify the project to confirm your setup works";

  const links: [string, string, string, boolean | undefined][] = [
    ["ONBOARDING.md", "📖", "Full setup guide", true],
    ["ARCHITECTURE.md", "🏗️", "System design", true],
    ["CODEMAP.md", "🗺️", "Directory tour", true],
    ["FIRST_TASKS.md", "✅", "Starter issues", true],
    ["RUNBOOK.md", "📘", "Operational reference", resolvedStyle.sections.showRunbook],
    ["DEPENDENCIES.md", "🧩", "Dependency graph", resolvedStyle.sections.showDependencyGraph],
    ["SECURITY.md", "🔐", "Security findings", resolvedStyle.sections.showSecurityDetails],
    ["RADAR.md", "📡", "Technology risk radar", resolvedStyle.sections.showRadar],
    ["IMPACT.md", "🎯", "Change impact analysis", resolvedStyle.sections.showImpact],
  ];
  const nextStepLinks = links
    .filter(([name, , , enabled]) => (documents ? documents.availableDocuments.has(name) : enabled))
    .map(([name, emoji, description]) => `- ${emoji} [${name}](./${name}) - ${description}`)
    .join("\n");
  const nextSteps = documents?.navigationMarkers
    ? `${documents.navigationMarkers[0]}\n${nextStepLinks}\n${documents.navigationMarkers[1]}`
    : nextStepLinks;

  return `# ${facts.repoName} Bootcamp

${confidenceBadge(facts.confidence)}${pathCheckNote(facts)}

> ${facts.purpose}

${facts.description}

${tonePrefix(resolvedStyle)}
${sourcesSection(facts.sources, "Based on")}

## Quick Facts

| | |
|---|---|
| **Languages** | ${facts.stack.languages.join(", ")} |
| **Frameworks** | ${facts.stack.frameworks.join(", ") || "None"} |
| **Build System** | ${facts.stack.buildSystem || "Not detected"} |
| **Package Manager** | ${facts.stack.packageManager || "N/A"} |

## Prerequisites

${prereqs}

## Quick Start

${steps}

**Key commands:** ${commands}

## Project Structure

${keyDirs}

## If You Only Have 30 Minutes

1. Read this document
2. ${runVerifyStep}
3. Pick one of these starter tasks:

${quickTasks || "- *No beginner tasks suggested*"}${multilineVerification}

## Next Steps

${nextSteps}

---
*Generated by [Repo Bootcamp](https://github.com/Arthur742Ramos/repo-bootcamp)*
`;
}

/** The directory described as source code, or undefined when none is known. */
function findSourceDirectory(facts: RepoFacts): string | undefined {
  return facts.structure.keyDirs.find((dir) => /\b(?:source|main)\b/i.test(dir.purpose))?.path;
}

/**
 * Generate ONBOARDING.md - detailed setup guide
 */
export function generateOnboarding(
  facts: RepoFacts,
  options?: Pick<BootcampOptions, "audience">,
  checkout?: OnboardingCheckoutContext,
  scan?: Pick<ScanResult, "files" | "keySourceFiles">
): string {
  const profile = getAudienceProfile(options?.audience);
  const prereqs = facts.quickstart.prerequisites.map((p) => `- [ ] ${p}`).join("\n");
  const commands = facts.quickstart.commands
    .map(
      (c) =>
        `### ${markdownCommandName(c.name)}\n${markdownCodeBlock(c.command, "bash")}\n${c.description ? `> ${c.description}\n\n` : ""}${guidanceEvidenceLabel(c.evidence, scan, checkout?.repoInfo)}`
    )
    .join("\n\n");

  const errors =
    facts.quickstart.commonErrors?.map((e) => `### ${e.error}\n**Fix:** ${e.fix}`).join("\n\n") ||
    "*No common errors documented*";

  const testDirs = facts.structure.testDirs.map((d) => `- ${sourcePathCode(d)}`).join("\n");
  const testCmd = findGuidanceCommand(facts.quickstart.commands, "test", facts.stack.languages);
  const testNote = commandCoverageNote(testCmd, facts.stack.languages);
  const audienceFiles = getAudienceFiles(facts, options?.audience)
    .map((file) => `- ${sourcePathCode(file)}`)
    .join("\n");
  const audienceTasks = getAudienceTasks(facts, options?.audience)
    .slice(0, MAX_AUDIENCE_TASKS)
    .map(
      (task) =>
        `- **${task.title}** (${task.category}) - ${task.files[0] ? `start in ${sourcePathCode(task.files[0])}` : "pick the implementation file from FIRST_TASKS.md"}`
    )
    .join("\n");

  // Mirror the BOOTCAMP fix: only tell newcomers to start a dev server when one
  // exists; libraries get a build/verify loop instead.
  const devCommand = findGuidanceCommand(facts.quickstart.commands, "dev");
  const devLoopStep = devCommand
    ? isMultilineCode(devCommand.command)
      ? "Start the dev server/watch mode using Available Commands above"
      : `Start the dev server/watch mode (${markdownCodeSpan(devCommand.command)})`
    : "Build the project and run it to verify your setup";

  const sourceDir = findSourceDirectory(facts);
  const usesWebTooling = facts.stack.languages.some((language) =>
    ["TypeScript", "JavaScript"].includes(language)
  );
  const docsDir = facts.structure.docsDirs[0];

  const isLocal = checkout?.repoInfo.url.startsWith("file://") ?? false;
  const checkoutTitle = isLocal ? "Checkout & Install" : "Clone & Install";
  let checkoutCommands = `# Clone the repository\ngit clone https://github.com/${facts.repoName}.git\ncd ${facts.repoName.split("/")[1]}`;
  if (checkout) {
    if (isLocal) {
      const localPath =
        checkout.localPath ??
        join(fileURLToPath(checkout.repoInfo.url), checkout.repoInfo.sourcePathPrefix ?? "");
      const bashPath = /^[A-Za-z]:\\/.test(localPath) ? localPath.replace(/\\/g, "/") : localPath;
      checkoutCommands = `# Use the existing checkout\ncd -- ${quoteBashArgument(bashPath)}`;
    } else {
      const repositoryUrl = checkout.repoInfo.url.replace(/\/$/, "");
      const cloneUrl = repositoryUrl.endsWith(".git") ? repositoryUrl : `${repositoryUrl}.git`;
      const directory = [checkout.repoInfo.repo, checkout.repoInfo.sourcePathPrefix]
        .filter(Boolean)
        .join("/");
      const ref = checkout.ref || checkout.repoInfo.branch;
      const branchOption = ref && ref !== "HEAD" ? ` --branch ${quoteBashArgument(ref)}` : "";
      checkoutCommands = `# Clone the repository\ngit clone${branchOption} -- ${quoteBashArgument(cloneUrl)}\ncd -- ${quoteBashArgument(directory)}`;
    }
  }
  const documentedInstall = facts.quickstart.commands.find((c) => c.name === "install");
  const manager = facts.stack.packageManager;
  const installCommand =
    documentedInstall?.command ||
    (manager && ["npm", "pnpm", "yarn", "bun"].includes(manager) ? `${manager} install` : null);
  const installation = installCommand
    ? ""
    : "\n\nFollow the repository's README or contribution guide for dependency installation and environment setup.";
  const checkoutBlock = markdownCodeBlock(
    checkoutCommands + (installCommand ? `\n\n# Install dependencies\n${installCommand}` : ""),
    "bash"
  );

  return `# Onboarding Guide: ${facts.repoName}

## Prerequisites Checklist

${prereqs}

## ${checkoutTitle}

${checkoutBlock}${installation}

## Available Commands

${GUIDANCE_EVIDENCE_NOTE}

${commands}

## Development Loop

1. ${devLoopStep}
2. ${sourceDir ? `Make changes to files in ${sourcePathCode(sourceDir)}` : "Make a small change"}
3. Run tests before committing

## ${profile.onboardingTitle}

${profile.onboardingDescription}

**Files to read first**
${audienceFiles || "- `_No role-specific files detected_`"}

**Suggested first tasks**
${audienceTasks || "- `_No tasks available yet_`"}

## Running Tests

${testCmd ? `${markdownCodeBlock(testCmd.command, "bash")}${testNote && `\n\n${testNote.trim()}`}` : "*No test command detected*"}

Test directories:
${testDirs || "*No test directories detected*"}

## Common Errors & Fixes

${errors}

## Editor Setup

${facts.contrib.codeStyle ? `This project uses: **${facts.contrib.codeStyle}**` : "Check for an `.editorconfig` or formatter configuration."}

Recommended extensions:
${usesWebTooling ? "- ESLint / Prettier (if applicable)\n" : ""}- Language-specific extensions for ${facts.stack.languages.join(", ")}

## Getting Help

- ${checkout ? "Check existing repository issues" : "Check existing issues on GitHub"}
${docsDir ? `- Read through the docs in ${sourcePathCode(docsDir)}\n` : ""}- Look at existing code for patterns

---
*Generated by [Repo Bootcamp](https://github.com/Arthur742Ramos/repo-bootcamp)*
`;
}

/**
 * Generate ARCHITECTURE.md
 */
export function generateArchitecture(
  facts: RepoFacts,
  options?: Pick<BootcampOptions, "audience">,
  repoInfo?: RepoInfo,
  componentLinks: readonly ComponentLink[] = []
): string {
  const profile = getAudienceProfile(options?.audience);
  const components = facts.architecture.components
    .map(
      (c) =>
        `### ${c.name}\n\n${c.directory ? `**Directory:** ${sourcePathCode(c.directory)}\n\n` : ""}${c.description}`
    )
    .join("\n\n");

  const abstractions =
    facts.architecture.keyAbstractions
      ?.map((a) => `- **${a.name}**: ${a.description}`)
      .join("\n") || "*None documented*";

  // Generate code examples section
  let codeExamplesSection = "";
  if (facts.architecture.codeExamples && facts.architecture.codeExamples.length > 0) {
    const examples = facts.architecture.codeExamples
      .map((ex) => {
        // Detect language from file extension
        const ext = ex.file.split(".").pop() || "";
        const langMap: Record<string, string> = {
          ts: "typescript",
          tsx: "typescript",
          js: "javascript",
          jsx: "javascript",
          py: "python",
          go: "go",
          rs: "rust",
          java: "java",
          rb: "ruby",
          php: "php",
          cs: "csharp",
          cpp: "cpp",
          c: "c",
        };
        const lang = langMap[ext] || ext;

        return `### ${ex.title}

**File:** ${sourcePathCode(ex.file)}

\`\`\`${lang}
${ex.code}
\`\`\`

${ex.explanation}`;
      })
      .join("\n\n");

    codeExamplesSection = `## Code Examples

${examples}

`;
  }

  const componentDiagram = generateComponentDiagram(facts, componentLinks);
  const systemDiagram = componentDiagram
    ? `## System Diagram

Arrows show imports found in the code: \`A --> B\` means files in A import files in B.

\`\`\`mermaid
${componentDiagram}
\`\`\`

`
    : "";
  const sourceDir = findSourceDirectory(facts);
  const testDir = facts.structure.testDirs[0];
  const workflow = facts.ci.workflows[0]?.file;
  const changeLocations = [
    sourceDir && `| Add a new feature | ${sourcePathCode(sourceDir, true)} |`,
    testDir && `| Add tests | ${sourcePathCode(testDir, true)} |`,
    facts.stack.buildSystem === "npm" && "| Modify build | `package.json` |",
    workflow && `| Update CI | ${sourcePathCode(workflow, true)} |`,
  ].filter(Boolean);
  const audienceComponents = facts.architecture.components
    .filter(
      (component) =>
        scorePathForAudience(
          `${component.name} ${component.directory} ${component.description}`,
          options?.audience
        ) > 0
    )
    .slice(0, MAX_AUDIENCE_TASKS)
    .map((component) =>
      component.directory
        ? `- **${component.name}** (${sourcePathCode(component.directory)})`
        : `- **${component.name}**`
    )
    .join("\n");
  const audienceFiles = getAudienceFiles(facts, options?.audience)
    .slice(0, MAX_AUDIENCE_TASKS)
    .map((file) => `- ${sourcePathCode(file)}`)
    .join("\n");
  const audienceChecklist = profile.architectureChecklist.map((item) => `- ${item}`).join("\n");

  return `# Architecture: ${facts.repoName}

## Overview

${facts.architecture.overview}
${sourcesSection(facts.architecture.sources)}

${systemDiagram}## Components

${components}

${
  options?.audience && options.audience !== "all"
    ? `## ${profile.architectureTitle}

${profile.architectureDescription}

${audienceChecklist}

### Components to trace first
${audienceComponents || "- *No role-specific components detected*"}

### Files to inspect first
${audienceFiles || "- *No role-specific files detected*"}

`
    : ""
}${codeExamplesSection}## Data Flow

${facts.architecture.dataFlow || "*Data flow not documented*"}

## Key Abstractions

${abstractions}

## Entrypoints

| Path | Type | Description |
|------|------|-------------|
${
  facts.structure.entrypoints.length > 0
    ? facts.structure.entrypoints
        .map((e) => `| ${fileLink(e.path, repoInfo, true)} | ${e.type} | ${e.description || "-"} |`)
        .join("\n")
    : "| *None detected* | - | - |"
}

${
  changeLocations.length > 0
    ? `## Where to Change What

| Task | Location |
|------|----------|
${changeLocations.join("\n")}

`
    : ""
}---
*Generated by [Repo Bootcamp](https://github.com/Arthur742Ramos/repo-bootcamp)*
`;
}

/** Quote a Mermaid label; the entity form is how Mermaid escapes a quote. */
function mermaidLabel(text: string): string {
  return `"${text.replace(/\s+/g, " ").trim().replaceAll('"', "#quot;")}"`;
}

/**
 * Draw the components that import each other. Returns null without any import
 * between components: their order in the facts says nothing about how they
 * relate, so there is nothing true to draw.
 */
function generateComponentDiagram(
  facts: RepoFacts,
  links: readonly ComponentLink[]
): string | null {
  if (links.length === 0) return null;
  const linked = new Set(links.flatMap((link) => [link.from, link.to]));
  const nodes = facts.architecture.components.flatMap((component, index) =>
    linked.has(index) ? [`    C${index}[${mermaidLabel(component.name)}]`] : []
  );
  const arrows = links.map((link) => `    C${link.from} --> C${link.to}`);
  return ["graph LR", ...nodes, ...arrows].join("\n");
}

/** Draw which events start each known workflow, or null when none is known. */
function generateWorkflowDiagram(facts: RepoFacts): string | null {
  const triggers = [...new Set(facts.ci.workflows.flatMap((workflow) => workflow.triggers))];
  if (triggers.length === 0) return null;
  const lines = ["graph LR"];
  triggers.forEach((trigger, index) => lines.push(`    T${index}[${mermaidLabel(trigger)}]`));
  facts.ci.workflows.forEach((workflow, index) => {
    if (workflow.triggers.length === 0) return;
    lines.push(`    W${index}[${mermaidLabel(workflow.name || workflow.file)}]`);
    for (const trigger of new Set(workflow.triggers)) {
      lines.push(`    T${triggers.indexOf(trigger)} --> W${index}`);
    }
  });
  return lines.join("\n");
}

/**
 * Generate CODEMAP.md
 */
export function generateCodemap(facts: RepoFacts, repoInfo?: RepoInfo): string {
  const dirs = facts.structure.keyDirs
    .map((d) => {
      const files = d.keyFiles?.map((f) => `  - ${fileLink(f, repoInfo)}`).join("\n") || "";
      return `### ${sourcePathCode(d.path)}

${d.purpose}

${files ? `Key files:\n${files}` : ""}`;
    })
    .join("\n\n");

  const entrypoints = facts.structure.entrypoints
    .map((e) => `- ${fileLink(e.path, repoInfo, false, true)} - ${e.description || e.type}`)
    .join("\n");

  const entrypoint = facts.structure.entrypoints[0]?.path;
  const readingOrder = [
    "Start with the README",
    ...(entrypoint ? [`Look at the main entry point: ${sourcePathCode(entrypoint)}`] : []),
    "Trace through one user flow",
    "Read the tests to understand expected behavior",
    "Check CI to understand quality gates",
  ]
    .map((step, index) => `${index + 1}. ${step}`)
    .join("\n");

  return `# Code Map: ${facts.repoName}

A guided tour of the codebase for new contributors.

## Start Here

${
  entrypoints
    ? `${entrypoints}\n\nThese are the main entry points to understand how the code flows.`
    : "No entry point was detected. Start with the README and the directory guide below."
}

## Directory Guide

${dirs}

## Test Structure

| Directory | Purpose |
|-----------|---------|
${
  facts.structure.testDirs.length > 0
    ? facts.structure.testDirs.map((d) => `| ${sourcePathCode(d, true)} | Test files |`).join("\n")
    : "| *None detected* | - |"
}

## CI/CD

| Workflow | Triggers |
|----------|----------|
${
  facts.ci.workflows.length > 0
    ? facts.ci.workflows
        .map((w) => `| ${sourcePathCode(w.file, true)} | ${w.triggers.join(", ") || "-"} |`)
        .join("\n")
    : "| *None detected* | - |"
}

## Reading Order for New Contributors

${readingOrder}

---
*Generated by [Repo Bootcamp](https://github.com/Arthur742Ramos/repo-bootcamp)*
`;
}

/**
 * Generate FIRST_TASKS.md
 */
export function generateFirstTasks(
  facts: RepoFacts,
  options?: Pick<BootcampOptions, "audience" | "style">,
  styleConfig?: StyleConfig,
  repoInfo?: RepoInfo,
  scan?: Pick<ScanResult, "files" | "keySourceFiles">
): string {
  const resolvedStyle = resolveStyleConfig(options, styleConfig);
  const profile = getAudienceProfile(options?.audience);
  const prioritizedTasks = getFirstTaskRecommendations(facts, options, resolvedStyle);
  const tasksByCategory = {
    beginner: prioritizedTasks.filter((t) => t.difficulty === "beginner"),
    intermediate: prioritizedTasks.filter((t) => t.difficulty === "intermediate"),
    advanced: prioritizedTasks.filter((t) => t.difficulty === "advanced"),
  };
  const audiencePicks = prioritizedTasks
    .slice(0, Math.min(MAX_AUDIENCE_TASKS, resolvedStyle.firstTasksCount))
    .map((task) => `- **${task.title}** (${task.difficulty}, ${task.category})`)
    .join("\n");
  const hiddenTasks = Math.max(0, facts.firstTasks.length - prioritizedTasks.length);
  const styleLimitNote =
    hiddenTasks > 0
      ? `*Showing top ${prioritizedTasks.length} tasks for the ${resolvedStyle.name} style pack (${hiddenTasks} hidden).*`
      : "";
  const includeFullTaskDetails = resolvedStyle.sectionDepth !== "minimal";

  const formatTask = (t: RepoTask & { taskNumber: number }) => `### ${t.taskNumber}. ${t.title}

**Difficulty:** ${t.difficulty} | **Category:** ${t.category}

${t.description}

${guidanceEvidenceLabel(t.evidence, scan, repoInfo)}

${includeFullTaskDetails ? `**Why this matters:** ${t.why}` : ""}

${
  includeFullTaskDetails
    ? `**Files to look at:**\n${t.files.map((f) => `- ${fileLink(f, repoInfo)}`).join("\n")}`
    : `**Start in:** ${t.files[0] ? fileLink(t.files[0], repoInfo) : "*No file provided*"}`
}
`;

  return `# First Tasks: ${facts.repoName}

Suggested starter tasks for new contributors, organized by difficulty.
${GUIDANCE_EVIDENCE_NOTE}

${tonePrefix(resolvedStyle)}

## ${profile.firstTaskTitle}

${profile.firstTaskDescription}
${styleLimitNote}

${audiencePicks || "*No tasks suggested yet*"}

## Beginner Tasks (Safe Small Wins)

${tasksByCategory.beginner.map(formatTask).join("\n") || "*No beginner tasks suggested*"}

## Intermediate Tasks

${tasksByCategory.intermediate.map(formatTask).join("\n") || "*No intermediate tasks suggested*"}

## Advanced Tasks

${tasksByCategory.advanced.map(formatTask).join("\n") || "*No advanced tasks suggested*"}

## How to Pick a Task

1. **New to the codebase?** Start with a beginner task
2. **Want to learn the architecture?** Pick an intermediate refactor
3. **Ready for a challenge?** Try an advanced feature task

## Before You Start

1. Read [ARCHITECTURE.md](./ARCHITECTURE.md) to understand the system
2. Check if there's an existing issue for the task
3. Create a feature branch
4. Write tests for your changes
5. Submit a PR referencing this task

---
*Generated by [Repo Bootcamp](https://github.com/Arthur742Ramos/repo-bootcamp)*
`;
}

/**
 * Generate RUNBOOK.md
 */
export function generateRunbook(facts: RepoFacts): string {
  // Check if runbook is applicable
  const notApplicable =
    facts.runbook?.applicable === false ||
    (!facts.runbook?.deploySteps?.length &&
      !facts.runbook?.observability?.length &&
      !facts.runbook?.incidents?.length);

  if (notApplicable) {
    const buildCommand = findGuidanceCommand(
      facts.quickstart.commands,
      "build",
      facts.stack.languages
    );
    return `# Runbook: ${facts.repoName}

> This repository is a library/tool and does not require operational runbook documentation.

For usage instructions, see [ONBOARDING.md](./ONBOARDING.md).

## Build & Release

${buildCommand?.command ? markdownCodeBlock(buildCommand.command, "bash") : "*No build command detected*"}

## Publishing (if applicable)

- Ensure all tests pass
- Update version in ${facts.stack.buildSystem === "npm" ? "package.json" : "config file"}
- Create a git tag
- Push to trigger CI/CD

---
*Generated by [Repo Bootcamp](https://github.com/Arthur742Ramos/repo-bootcamp)*
`;
  }

  const runbook = facts.runbook!;
  const deploySteps =
    runbook.deploySteps?.map((s, i) => `${i + 1}. ${s}`).join("\n") || "*Not documented*";
  const observability =
    runbook.observability?.map((o) => `- ${o}`).join("\n") || "*Not documented*";
  const incidents =
    runbook.incidents?.map((i) => `### ${i.name}\n\n**Check:** ${i.check}`).join("\n\n") ||
    "*No incidents documented*";

  return `# Runbook: ${facts.repoName}

Operational guide for deploying and maintaining this service.
${sourcesSection(runbook.sources)}

## Deployment

${deploySteps}

## Observability

${observability}

## Incident Response

${incidents}

## Health Checks

- Check CI status on GitHub
- Verify deployment succeeded
- Monitor error rates post-deploy

---
*Generated by [Repo Bootcamp](https://github.com/Arthur742Ramos/repo-bootcamp)*
`;
}

/**
 * Generate Mermaid diagrams file. A diagram is left out when nothing is known
 * to draw it from.
 */
export function generateDiagrams(
  facts: RepoFacts,
  componentLinks: readonly ComponentLink[] = []
): string {
  const directories = facts.structure.keyDirs.map((dir, index) => `    D${index}["${dir.path}"]`);
  const diagrams: [string, string | null][] = [
    ["Component Architecture", generateComponentDiagram(facts, componentLinks)],
    [
      "Directory Structure",
      directories.length > 0 ? ["graph TD", ...directories].join("\n") : null,
    ],
    ["CI Workflows", generateWorkflowDiagram(facts)],
  ];
  const sections = diagrams.flatMap(([title, code]) =>
    code ? [`## ${title}\n\n\`\`\`mermaid\n${code}\n\`\`\``] : []
  );
  return `# Diagrams: ${facts.repoName}

${sections.join("\n\n") || "No diagram could be drawn from this repository."}
`;
}
