/**
 * Copilot SDK Agent for Repo Analysis
 * Uses Microsoft Copilot SDK with agentic tool-calling to analyze repositories
 */

import chalk from "chalk";
import * as fs from "fs";
import * as path from "path";
import { createHash } from "crypto";
import type { Tool } from "@microsoft/copilot-sdk";
import type {
  AgentSelection,
  AnalyzeRepoDependencies,
  BootcampOptions,
  LlmClient,
  LlmSession,
  LlmSessionConfig,
  LlmSessionEvent,
  RepoFacts,
  RepoInfo,
  ScanResult,
} from "./types.js";
import { getStyleConfig, type StyleConfig } from "./plugins.js";
import { getRepoTools } from "./tools.js";
import { createCommandLlmClient, validateAgentSelection } from "./agent-provider.js";
import { validateRepoFacts, getMissingFieldsSummary, type ValidatedRepoFacts } from "./schema.js";
import { getErrorMessage } from "./utils.js";
import { readContainedFileSync } from "./fs-safe.js";

/**
 * System prompt for the repo analysis agent
 */
const CUSTOM_PROMPT_FILE = ".bootcamp-prompts.md";
const CUSTOM_PROMPT_MAX_CHARS = 8000;
const MAX_FILE_LIST_ITEMS = 50;
const MAX_FAST_FILE_LIST_ITEMS = 30;
const DEFAULT_MAX_KEY_FILE_CHARS = 5000;
const DEFAULT_MAX_ENTRY_POINT_CHARS = 3000;
const STREAM_PROGRESS_INTERVAL_MS = 250;
const STREAM_PROGRESS_BATCH_CHARS = 180;
const STREAM_PROGRESS_PREVIEW_CHARS = 140;
const FAST_MODE_TIMEOUT_MS = 300_000; // 5 minutes
const STANDARD_MODE_TIMEOUT_MS = 600_000; // 10 minutes
const TIMEOUT_ERROR_CODES = new Set(["ETIMEDOUT", "ESOCKETTIMEDOUT", "ERR_TIMEOUT", "ABORT_ERR"]);
const TIMEOUT_ERROR_PATTERNS = ["timeout", "timed out", "deadline exceeded", "request timed out"];
export const TEST_LLM_RESPONSE_FILE_ENV = "REPO_BOOTCAMP_TEST_LLM_RESPONSE_FILE";

interface PromptCharBudget {
  maxKeyFileChars: number;
  maxEntryPointChars: number;
}

interface ResponseStreamHandler {
  onDelta: (delta: string) => void;
  onFallbackMessage: (content: string) => void;
  flushProgress: () => void;
}

function getModelContextWindow(model?: string): number {
  if (!model) return 128_000;
  const normalized = model.toLowerCase();
  if (normalized.includes("1m")) return 1_000_000;
  if (
    normalized.includes("claude-opus") ||
    normalized.includes("claude-sonnet") ||
    normalized.includes("claude-haiku")
  ) {
    return 200_000;
  }
  if (
    normalized.includes("gpt-6") ||
    normalized.includes("gpt-5") ||
    normalized.includes("gpt-4") ||
    normalized.includes("gpt-4o") ||
    normalized.includes("o1") ||
    normalized.includes("o3")
  ) {
    return 128_000;
  }
  return 64_000;
}

function getPromptCharBudget(model?: string): PromptCharBudget {
  const contextWindow = getModelContextWindow(model);
  if (contextWindow >= 1_000_000) {
    return { maxKeyFileChars: 12_000, maxEntryPointChars: 7_000 };
  }
  if (contextWindow >= 200_000) {
    return { maxKeyFileChars: 8_000, maxEntryPointChars: 4_500 };
  }
  if (contextWindow >= 128_000) {
    return {
      maxKeyFileChars: DEFAULT_MAX_KEY_FILE_CHARS,
      maxEntryPointChars: DEFAULT_MAX_ENTRY_POINT_CHARS,
    };
  }
  return { maxKeyFileChars: 3_500, maxEntryPointChars: 2_500 };
}

function createResponseStreamHandler(
  verbose: boolean,
  onProgress?: (message: string) => void
): ResponseStreamHandler {
  let progressBuffer = "";
  let lastProgressAt = 0;

  const emitProgress = (force = false): void => {
    if (!onProgress || progressBuffer.length === 0) return;

    const now = Date.now();
    if (
      !force &&
      now - lastProgressAt < STREAM_PROGRESS_INTERVAL_MS &&
      progressBuffer.length < STREAM_PROGRESS_BATCH_CHARS
    ) {
      return;
    }

    const compact = progressBuffer.replace(/\s+/g, " ").trim();
    progressBuffer = "";
    if (!compact) return;

    const preview =
      compact.length > STREAM_PROGRESS_PREVIEW_CHARS
        ? compact.slice(-STREAM_PROGRESS_PREVIEW_CHARS)
        : compact;
    onProgress(`LLM: ${preview}`);
    lastProgressAt = now;
  };

  return {
    onDelta: (delta: string) => {
      if (!delta) return;
      if (verbose) {
        process.stdout.write(delta);
        return;
      }
      if (onProgress) {
        progressBuffer += delta;
        emitProgress();
      }
    },
    onFallbackMessage: (content: string) => {
      if (!content) return;
      if (verbose) {
        process.stdout.write(content);
        return;
      }
      if (onProgress) {
        progressBuffer += content;
        emitProgress(true);
      }
    },
    flushProgress: () => {
      emitProgress(true);
    },
  };
}

function isTimeoutError(error: unknown): boolean {
  const message = getErrorMessage(error).toLowerCase();
  if (TIMEOUT_ERROR_PATTERNS.some((pattern) => message.includes(pattern))) {
    return true;
  }

  if (error instanceof Error) {
    const code = (error as NodeJS.ErrnoException).code;
    return typeof code === "string" && TIMEOUT_ERROR_CODES.has(code.toUpperCase());
  }

  if (error && typeof error === "object") {
    const maybeError = error as { code?: unknown; name?: unknown };
    if (
      typeof maybeError.code === "string" &&
      TIMEOUT_ERROR_CODES.has(maybeError.code.toUpperCase())
    ) {
      return true;
    }
    return typeof maybeError.name === "string" && maybeError.name.toLowerCase() === "aborterror";
  }

  return false;
}

async function sendAndWaitWithTimeoutBoundary(
  session: LlmSession,
  prompt: string,
  timeoutMs: number,
  operation: string
): Promise<void> {
  try {
    await session.sendAndWait({ prompt }, timeoutMs);
  } catch (error: unknown) {
    if (isTimeoutError(error)) {
      throw new Error(`${operation} timed out after ${Math.round(timeoutMs / 1000)}s`, {
        cause: error,
      });
    }
    throw error;
  }
}

function getSectionDepthGuidance(depth: StyleConfig["sectionDepth"]): string {
  const guidance: Record<StyleConfig["sectionDepth"], string> = {
    minimal: "Keep sections concise, with only high-signal details.",
    standard: "Use balanced detail with practical examples and quick context.",
    deep: "Provide deeper context, rationale, and implementation details where useful.",
  };
  return guidance[depth];
}

function styleSectionLists(styleConfig: StyleConfig): { enabled: string[]; disabled: string[] } {
  const sectionNames = [
    { enabled: styleConfig.sections.showRunbook, name: "runbook" },
    { enabled: styleConfig.sections.showSecurityDetails, name: "security analysis" },
    { enabled: styleConfig.sections.showDependencyGraph, name: "dependency graph" },
    { enabled: styleConfig.sections.showRadar, name: "technology radar" },
    { enabled: styleConfig.sections.showImpact, name: "change impact" },
  ];

  return {
    enabled: sectionNames.filter((s) => s.enabled).map((s) => s.name),
    disabled: sectionNames.filter((s) => !s.enabled).map((s) => s.name),
  };
}

function buildSystemPrompt(styleConfig: StyleConfig, fastMode = false): string {
  const { enabled, disabled } = styleSectionLists(styleConfig);
  const toolSection = fastMode
    ? ""
    : `

You have access to tools to explore the repository:
- read_file: Read contents of any file
- list_files: List files and directories
- search: Search for patterns in code using ripgrep
- get_repo_metadata: Get repository statistics

EFFICIENCY GUIDELINES:
1. Make ONE batch of tool calls to gather key info (README, package.json, entry point, one source file)
2. Make at most 2-3 additional targeted tool calls if needed
3. Then IMMEDIATELY produce your JSON output
4. DO NOT exhaustively read every file - sample intelligently`;

  return `You are an expert software architect and technical writer. Your job is to analyze codebases and produce comprehensive onboarding documentation.

STYLE PACK (${styleConfig.name}):
- Write in a ${styleConfig.tone} tone.
- ${getSectionDepthGuidance(styleConfig.sectionDepth)}
- Target exactly ${styleConfig.firstTasksCount} firstTasks.
- Prefer sections: ${enabled.length > 0 ? enabled.join(", ") : "core onboarding essentials only"}.
${disabled.length > 0 ? `- Avoid over-emphasizing: ${disabled.join(", ")}.` : ""}
${toolSection}

IMPORTANT:
- ${fastMode ? "No tools are available in this mode; rely on provided context only." : "Limit yourself to 10-15 total tool calls maximum."}
- Prioritize: README > package.json/config > main entry point > 1-2 source files
- After gathering basics, produce output - don't over-research
- Always return valid JSON as the final output`;
}

function formatStylePromptSection(styleConfig: StyleConfig): string {
  const { enabled, disabled } = styleSectionLists(styleConfig);
  return `## Style Pack Requirements (${styleConfig.name})
- Tone: ${styleConfig.tone}
- Section depth: ${styleConfig.sectionDepth}
- Intro direction: ${styleConfig.introText}
- First tasks target: exactly ${styleConfig.firstTasksCount}
- Prioritize sections: ${enabled.length > 0 ? enabled.join(", ") : "core onboarding essentials only"}
${disabled.length > 0 ? `- Keep these lightweight or omitted when not useful: ${disabled.join(", ")}` : ""}`;
}

export function readCustomPrompt(repoPath: string, overridePath?: string): string | null {
  try {
    // An explicit override is deliberately allowed outside the repository.
    // Implicit guidance uses the same containment/cap policy as other metadata.
    const content = (
      overridePath
        ? fs.readFileSync(path.resolve(overridePath), "utf-8")
        : readContainedFileSync(repoPath, CUSTOM_PROMPT_FILE)
    ).trim();
    if (!content) {
      return null;
    }
    return content.substring(0, CUSTOM_PROMPT_MAX_CHARS);
  } catch (err: unknown) {
    // Log and return null on failure
    if (process.env.DEBUG) console.error("[debug]", getErrorMessage(err));
    return null;
  }
}

export function formatCustomPromptSection(customPrompt?: string | null): string {
  if (!customPrompt) {
    return "";
  }
  return `\n## Repository Guidance (.bootcamp-prompts.md)\n${customPrompt}\n`;
}

/** The effective prompt inputs, resolved once for cache identity and execution. */
export interface ResolvedAnalysisInputs {
  fast: boolean;
  customPrompt: string | null;
  styleConfig: StyleConfig;
  systemPrompt: string;
  fingerprint: string;
}

export function resolveAnalysisInputs(
  repoPath: string,
  options: BootcampOptions,
  styleConfigOverride?: StyleConfig
): ResolvedAnalysisInputs {
  validateAgentSelection(options);
  const externalAgent = Boolean(options.agent && options.agent !== "copilot");
  const fast = Boolean(options.fast || externalAgent);
  const styleConfig = styleConfigOverride || getStyleConfig(options.style);
  const customPrompt = readCustomPrompt(repoPath, options.repoPrompts);
  const systemPrompt = options.systemPrompt?.trim() || buildSystemPrompt(styleConfig, fast);
  // Hash effective content, including only style settings used by prompts.
  // File paths and output-only style settings do not affect model behavior.
  const descriptor = [
    fast ? "fast" : "full",
    systemPrompt,
    customPrompt,
    formatStylePromptSection(styleConfig),
    ...(externalAgent
      ? [options.agent, options.agentCommand, options.agentExecutable, options.agentArgs ?? []]
      : ["copilot-catalog-general-v2"]),
  ];
  return {
    fast,
    customPrompt,
    styleConfig,
    systemPrompt,
    fingerprint: createHash("sha256").update(JSON.stringify(descriptor)).digest("hex"),
  };
}

function getAudiencePromptGuidance(audience: BootcampOptions["audience"]): string {
  const guidance: Record<BootcampOptions["audience"], string> = {
    all: `## Audience Guidance (general)
- Cover the full codebase without bias toward any particular role.
- In firstTasks, include a mix of categories accessible to various skill levels.
- In architecture, focus on the overall system design and key abstractions.`,
    backend: `## Audience Guidance (backend)
- Prioritize API, service, worker, database, and backend config files.
- In firstTasks, emphasize endpoint behavior, data validation/persistence, and integration tests.
- In architecture, focus on request/data flows, service boundaries, and backend reliability concerns.`,
    frontend: `## Audience Guidance (frontend)
- Prioritize UI/component, routing, state management, styling, and frontend build files.
- In firstTasks, emphasize component improvements, UI bugs, accessibility, and frontend tests.
- In architecture, focus on UI composition, client-side data flow, and rendering boundaries.`,
    sre: `## Audience Guidance (sre)
- Prioritize deployment, infra, CI/CD, observability, and runtime config files.
- In firstTasks, emphasize runbook quality, alerts/metrics coverage, incident drills, and release safety.
- In architecture, focus on production topology, operational dependencies, and failure recovery paths.`,
  };
  return guidance[audience];
}

function buildRepoHeader(repoInfo: RepoInfo, scanResult: ScanResult): string {
  const monorepoSummary = scanResult.monorepo?.isMonorepo
    ? `\nMonorepo: true\nMonorepo Managers: ${scanResult.monorepo.managers.join(", ") || "Unknown"}\nWorkspace Packages: ${scanResult.monorepo.workspacePackages.length}`
    : "";
  return `## Repository
- Name: ${repoInfo.fullName}
- URL: ${repoInfo.url}
- Branch: ${repoInfo.branch}

## Pre-detected Information
Languages: ${scanResult.stack.languages.join(", ") || "Unknown"}
Frameworks: ${scanResult.stack.frameworks.join(", ") || "None detected"}
Build System: ${scanResult.stack.buildSystem || "Unknown"}
Has CI: ${scanResult.stack.hasCi}
Has Docker: ${scanResult.stack.hasDocker}${monorepoSummary}`;
}

function buildCommandList(scanResult: ScanResult): string {
  return scanResult.commands.map((c) => `- ${c.name}: ${c.command}`).join("\n");
}

function buildPromptFooter(
  options: BootcampOptions,
  resolvedStyle: StyleConfig,
  customPrompt?: string | null
): string {
  const audienceSection = getAudiencePromptGuidance(options.audience);
  const styleSection = formatStylePromptSection(resolvedStyle);
  const customSection = formatCustomPromptSection(customPrompt);
  return `Focus: ${options.focus}
Target audience: ${options.audience}
${audienceSection}
${styleSection}
${customSection}`;
}

/**
 * Canonical RepoFacts enum value lists, kept in sync with the zod enums in
 * schema.ts (the runtime source of truth). Interpolated into both the standard
 * ({@link buildJsonSchema}) and fast ({@link createFastAnalysisPrompt}) prompt
 * builders so the two hand-authored copies cannot silently drift apart again —
 * the standard prompt's entrypoint list had already fallen behind the schema
 * (it was missing "binary" and "web").
 *
 * NOTE: firstTasks `category` is intentionally not shared here — the two prompt
 * blocks list its values in different orders, so a single constant cannot
 * reproduce both verbatim. Its value *set* already matches the schema.
 */
const CONFIDENCE_VALUES = ["high", "medium", "low"] as const;
const ENTRYPOINT_TYPE_VALUES = ["main", "binary", "server", "cli", "web", "library"] as const;
const DIFFICULTY_VALUES = ["beginner", "intermediate", "advanced"] as const;

/** Render enum values as a pipe-joined JSON placeholder, e.g. `high|medium|low`. */
function enumPipeList(values: readonly string[]): string {
  return values.join("|");
}

/** Render enum values as a quoted, comma-separated "or" list, e.g. `"high", "medium", or "low"`. */
function enumQuotedOrList(values: readonly string[]): string {
  const quoted = values.map((value) => `"${value}"`);
  if (quoted.length <= 1) return quoted.join("");
  return `${quoted.slice(0, -1).join(", ")}, or ${quoted[quoted.length - 1]}`;
}

function buildJsonSchema(repoInfo: RepoInfo): string {
  return `Return a JSON object with this structure. Include "sources" arrays citing which files informed each section.
For each command and first task, include optional "evidence": {"path": "relative/file", "quote": "exact excerpt"} only when you can quote the source literally. Do not invent excerpts; omit evidence when uncertain.

\`\`\`json
{
  "repoName": "${repoInfo.fullName}",
  "purpose": "one-line description",
  "description": "2-3 sentence technical description (NO welcome/intro text — just describe the project)",
  "sources": ["README.md", "package.json"],
  "confidence": "${enumPipeList(CONFIDENCE_VALUES)}",
  "stack": {
    "languages": [],
    "frameworks": [],
    "buildSystem": "",
    "packageManager": "",
    "hasDocker": false,
    "hasCi": true
  },
  "quickstart": {
    "prerequisites": [],
    "steps": [],
    "commands": [{"name": "", "command": "", "source": "", "evidence": {"path": "", "quote": ""}}],
    "commonErrors": [{"error": "", "fix": ""}],
    "sources": []
  },
  "structure": {
    "keyDirs": [{"path": "", "purpose": "", "keyFiles": []}],
    "entrypoints": [{"path": "", "type": "${enumPipeList(ENTRYPOINT_TYPE_VALUES)}", "description": ""}],
    "testDirs": [],
    "docsDirs": [],
    "sources": []
  },
  "ci": {
    "workflows": [{"name": "", "file": "", "triggers": [], "mainSteps": []}],
    "mainChecks": [],
    "sources": []
  },
  "contrib": {
    "howToAddFeature": [],
    "howToAddTest": [],
    "codeStyle": "",
    "sources": []
  },
  "architecture": {
    "overview": "",
    "components": [{"name": "", "description": "", "directory": ""}],
    "dataFlow": "",
    "keyAbstractions": [{"name": "", "description": ""}],
    "codeExamples": [{"title": "", "file": "", "code": "", "explanation": ""}],
    "sources": []
  },
  "firstTasks": [
    {
      "title": "",
      "description": "",
      "difficulty": "${enumPipeList(DIFFICULTY_VALUES)}",
      "category": "test|docs|refactor|feature|bug-fix",
      "files": [],
      "why": "",
      "evidence": {"path": "", "quote": ""}
    }
  ],
  "runbook": {
    "applicable": true,
    "deploySteps": [],
    "observability": [],
    "incidents": [{"name": "", "check": ""}],
    "sources": []
  }
}
\`\`\``;
}

/**
 * Create the analysis prompt with scan results
 */
function createAnalysisPrompt(
  repoInfo: RepoInfo,
  scanResult: ScanResult,
  options: BootcampOptions,
  customPrompt?: string | null,
  styleConfig?: StyleConfig
): string {
  const resolvedStyle = styleConfig || getStyleConfig(options.style);
  const fileList = scanResult.files
    .filter((f) => !f.isDirectory)
    .slice(0, MAX_FILE_LIST_ITEMS)
    .map((f) => f.path)
    .join("\n");

  const repoHeader = buildRepoHeader(repoInfo, scanResult);
  const cmdList = buildCommandList(scanResult);
  const jsonSchema = buildJsonSchema(repoInfo);
  const promptFooter = buildPromptFooter(options, resolvedStyle, customPrompt);

  return `Analyze this GitHub repository and produce a comprehensive onboarding kit.

${repoHeader}

## File Tree Preview (first 50 files)
${fileList}

## Detected Commands
${cmdList || "None detected"}

---

## Your Task

Quickly explore this repository using tools, then produce JSON output.

**Step 1: Quick Exploration** (max 10-15 tool calls total)
- Read README and package.json/pyproject.toml/Cargo.toml
- Glance at the main entry point
- Optionally check 1-2 source files if architecture is unclear

**Step 2: Produce Output Immediately**

${jsonSchema}

${promptFooter}

Provide exactly ${resolvedStyle.firstTasksCount} firstTasks spread across difficulty levels when possible. Be specific about file paths.
Set runbook.applicable = false for libraries/tools that aren't deployed as services.
Include 2-4 codeExamples showing key patterns/usage (short snippets of 5-15 lines with explanations).

REMEMBER: Limit tool calls. After reading key files, produce output immediately. Don't over-research.`;
}

/** Bounded excerpts from the actual scan, respecting its file/scope selections. */
export function formatSnapshotExcerpts(scanResult: ScanResult): string {
  const allowed = new Set(
    scanResult.files.filter((file) => !file.isDirectory).map((file) => file.path)
  );
  let remaining = 45_000;
  const sections: string[] = [];
  for (const [name, content] of scanResult.keySourceFiles) {
    if (!allowed.has(name) || remaining <= 0) continue;
    const excerpt = content.slice(0, Math.min(5_000, remaining));
    const section = `### ${name}\n\`\`\`\n${excerpt}\n\`\`\``;
    if (section.length > remaining) break;
    sections.push(section);
    remaining -= section.length;
  }
  return sections.join("\n\n") || "No source excerpts were available from the selected scan.";
}

/**
 * Create a fast analysis prompt with inline file contents (no tools needed)
 */
function createFastAnalysisPrompt(
  repoPath: string,
  repoInfo: RepoInfo,
  scanResult: ScanResult,
  options: BootcampOptions,
  customPrompt?: string | null,
  styleConfig?: StyleConfig,
  model?: string,
  snapshotOnly = false
): string {
  const resolvedStyle = styleConfig || getStyleConfig(options.style);
  const promptBudget = getPromptCharBudget(model);
  // Read key files inline
  const keyFiles = [
    "README.md",
    "readme.md",
    "package.json",
    "pyproject.toml",
    "Cargo.toml",
    "go.mod",
  ];
  const inlineContents: string[] = [];

  if (snapshotOnly || (options.agent && options.agent !== "copilot")) {
    inlineContents.push(formatSnapshotExcerpts(scanResult));
  } else {
    for (const filename of keyFiles) {
      const filePath = path.join(repoPath, filename);
      if (fs.existsSync(filePath)) {
        try {
          const content = readContainedFileSync(repoPath, filename).substring(
            0,
            promptBudget.maxKeyFileChars
          );
          inlineContents.push(`### ${filename}\n\`\`\`\n${content}\n\`\`\``);
        } catch (err: unknown) {
          // Skip unreadable files
          if (process.env.DEBUG) console.error("[debug]", getErrorMessage(err));
        }
      }
    }

    // Also try to read main entry point
    const entryPoints = [
      "index.ts",
      "index.js",
      "src/index.ts",
      "src/index.js",
      "main.py",
      "lib.rs",
      "main.go",
    ];
    for (const entry of entryPoints) {
      const filePath = path.join(repoPath, entry);
      if (fs.existsSync(filePath)) {
        try {
          const content = readContainedFileSync(repoPath, entry).substring(
            0,
            promptBudget.maxEntryPointChars
          );
          inlineContents.push(`### ${entry}\n\`\`\`\n${content}\n\`\`\``);
          break; // Only include first found entry point
        } catch (err: unknown) {
          // Skip
          if (process.env.DEBUG) console.error("[debug]", getErrorMessage(err));
        }
      }
    }
  }

  const fileList = scanResult.files
    .filter((f) => !f.isDirectory)
    .slice(0, MAX_FAST_FILE_LIST_ITEMS)
    .map((f) => f.path)
    .join("\n");

  const repoHeader = buildRepoHeader(repoInfo, scanResult);
  const cmdList = buildCommandList(scanResult);
  const promptFooter = buildPromptFooter(options, resolvedStyle, customPrompt);

  return `Analyze this repository and produce a comprehensive onboarding kit.

${repoHeader}

## File Tree (first 30 files)
${fileList}

## Detected Commands
${cmdList || "None detected"}

## Key File Contents (READ THESE - no tools available)
${inlineContents.join("\n\n")}

---

Based on the above information, produce a JSON object. Follow this structure with these EXACT field names and enum values.
For each command and first task, include optional "evidence": {"path": "relative/file", "quote": "exact excerpt"} only when an excerpt appears literally in the supplied files. Do not invent excerpts; omit evidence when uncertain.

## CRITICAL SCHEMA REQUIREMENTS:

### Enum Values (use EXACTLY these strings):
- confidence: ${enumQuotedOrList(CONFIDENCE_VALUES)}
- entrypoints[].type: ${enumQuotedOrList(ENTRYPOINT_TYPE_VALUES)}
- firstTasks[].difficulty: ${enumQuotedOrList(DIFFICULTY_VALUES)}
- firstTasks[].category: "bug-fix", "test", "docs", "refactor", or "feature"

### Required Fields:
- repoName, purpose, description (all strings)
- stack.languages, stack.frameworks (arrays of strings)
- stack.buildSystem (string), stack.packageManager (string or null)
- stack.hasDocker, stack.hasCi (booleans)
- quickstart.prerequisites, quickstart.steps (arrays of strings)
- quickstart.commands (array of {name, command, source})
- structure.keyDirs (array of {path, purpose})
- structure.entrypoints (array of {path, type, description})
- structure.testDirs, structure.docsDirs (arrays of strings)
- ci.workflows (array of {name, file, triggers, mainSteps})
- ci.mainChecks (array of strings)
- contrib.howToAddFeature, contrib.howToAddTest (arrays of strings)
- architecture.overview (string)
- architecture.components (array of {name, description, directory})
- firstTasks (array with title, description, difficulty, category, files, why)

\`\`\`json
{
  "repoName": "${repoInfo.fullName}",
  "purpose": "one-line description of what this repo does",
  "description": "2-3 sentence technical description (NO welcome/intro text — just describe the project)",
  "sources": ["README.md", "package.json"],
  "confidence": "high",
  "stack": {
    "languages": ["TypeScript"],
    "frameworks": ["Node.js"],
    "buildSystem": "npm",
    "packageManager": "npm",
    "hasDocker": false,
    "hasCi": true
  },
  "quickstart": {
    "prerequisites": ["Node.js >= 18"],
    "steps": ["Clone the repository", "Run npm install", "Run npm test"],
    "commands": [{"name": "install", "command": "npm install", "source": "package.json", "evidence": {"path": "README.md", "quote": "exact excerpt from this file"}}],
    "commonErrors": [{"error": "Missing dependencies", "fix": "Run npm install"}],
    "sources": ["README.md"]
  },
  "structure": {
    "keyDirs": [{"path": "src", "purpose": "Source code", "keyFiles": ["index.ts"]}],
    "entrypoints": [{"path": "src/index.ts", "type": "library", "description": "Main export"}],
    "testDirs": ["test"],
    "docsDirs": [],
    "sources": ["package.json"]
  },
  "ci": {
    "workflows": [{"name": "CI", "file": ".github/workflows/main.yml", "triggers": ["push", "pull_request"], "mainSteps": ["test", "lint"]}],
    "mainChecks": ["Tests must pass"],
    "sources": [".github/workflows/main.yml"]
  },
  "contrib": {
    "howToAddFeature": ["Create a new file in src/", "Export from index.ts", "Add tests"],
    "howToAddTest": ["Add test file in test/ directory", "Run npm test"],
    "codeStyle": "Standard JavaScript style",
    "sources": ["README.md"]
  },
  "architecture": {
    "overview": "Simple single-purpose utility library",
    "components": [{"name": "Core", "description": "Main functionality", "directory": "src"}],
    "dataFlow": "Input -> Process -> Output",
    "keyAbstractions": [{"name": "Main function", "description": "Primary export"}],
    "codeExamples": [{"title": "Basic usage", "file": "src/index.ts", "code": "import x from 'lib'", "explanation": "Import and use"}],
    "sources": ["src/index.ts"]
  },
  "firstTasks": [
    {
      "title": "Add a test case",
      "description": "Add a new test case for edge cases",
      "difficulty": "beginner",
      "category": "test",
      "files": ["test/test.js"],
      "why": "Good first contribution to understand the codebase",
      "evidence": {"path": "test/test.js", "quote": "exact excerpt from this file"}
    }
  ],
  "runbook": {
    "applicable": false,
    "deploySteps": [],
    "observability": [],
    "incidents": [],
    "sources": []
  }
}
\`\`\`

${promptFooter}

INSTRUCTIONS:
1. Replace the example values above with actual data from this repository
2. Provide exactly ${resolvedStyle.firstTasksCount} firstTasks with varying difficulty levels when possible
3. Set runbook.applicable = false for libraries that aren't deployed as services
4. Use ONLY the exact enum values listed in the CRITICAL SCHEMA REQUIREMENTS section

IMPORTANT: Return ONLY the JSON object, no other text or markdown.`;
}

/**
 * Parse the JSON response from Copilot and validate against schema
 */
function parseAndValidateRepoFacts(
  response: string,
  verbose: boolean = false
): { facts: ValidatedRepoFacts | null; errors?: string[]; warnings?: string[] } {
  if (verbose) {
    console.log("\n[DEBUG] Raw response length:", response.length);
    console.log("[DEBUG] Response preview:", response.substring(0, 500));
  }

  if (!response || response.trim().length === 0) {
    return { facts: null, errors: ["Empty response received from agent"] };
  }

  let parsed: unknown = null;

  // Try to find JSON in markdown code block
  const jsonMatch = response.match(/```json\s*([\s\S]*?)\s*```/);
  if (jsonMatch) {
    try {
      parsed = JSON.parse(jsonMatch[1]);
    } catch (e: unknown) {
      if (verbose) {
        console.error("Failed to parse JSON from code block:", getErrorMessage(e));
      }
    }
  }

  // Try to find any JSON object in the response
  if (!parsed) {
    const jsonObjectMatch = response.match(/\{[\s\S]*"repoName"[\s\S]*\}/);
    if (jsonObjectMatch) {
      try {
        parsed = JSON.parse(jsonObjectMatch[0]);
      } catch (e: unknown) {
        if (verbose) {
          console.error("Failed to parse extracted JSON object:", getErrorMessage(e));
        }
      }
    }
  }

  // Try to parse entire response as JSON
  if (!parsed) {
    try {
      parsed = JSON.parse(response);
    } catch (e: unknown) {
      if (verbose) {
        console.error("Failed to parse response as JSON:", getErrorMessage(e));
      }
      return { facts: null, errors: ["Could not find valid JSON in response"] };
    }
  }

  // Validate against schema
  const validation = validateRepoFacts(parsed);

  if (validation.success && validation.data) {
    return {
      facts: validation.data,
      warnings: validation.warnings,
    };
  }

  return {
    facts: null,
    errors: validation.errors || ["Schema validation failed"],
  };
}

/**
 * Fallback models to try, in order, when the Copilot account's own model list
 * cannot be read. Prefer current general-purpose models, not premium
 * reasoning models. These IDs are documented by the Copilot CLI reference.
 */
export const PREFERRED_MODELS = ["gpt-6.2-sol", "claude-sonnet-5.5", "claude-haiku-5.5"];

/** Minimal model metadata read from the Copilot SDK's `listModels()`. */
export interface AvailableModelInfo {
  id: string;
  policy?: { state?: string };
  capabilities?: { supports?: { toolCalls?: boolean } };
  utility?: boolean;
  modelPickerCategory?: string;
  modelPickerPriceCategory?: string;
}

const CLAUDE_FAMILY_RANK: Record<string, number> = { opus: 0, sonnet: 1, haiku: 2 };
const PLAIN_CLAUDE_MODEL_ID = /^claude-(opus|sonnet|haiku)-(\d+(?:\.\d+)*)$/;

/**
 * Legacy opt-in ranking helper retained for API compatibility: Opus before Sonnet before Haiku,
 * newest version first. Variants with a suffix (such as `-fast`) and models
 * whose policy is disabled are skipped.
 */
export function rankAvailableClaudeModels(models: readonly AvailableModelInfo[]): string[] {
  const ranked: { id: string; family: number; version: number[] }[] = [];
  for (const model of models) {
    if (!model || typeof model.id !== "string") continue;
    if (model.policy?.state === "disabled") continue;
    const match = PLAIN_CLAUDE_MODEL_ID.exec(model.id);
    if (!match) continue;
    ranked.push({
      id: model.id,
      family: CLAUDE_FAMILY_RANK[match[1]],
      version: match[2].split(".").map(Number),
    });
  }
  ranked.sort((a, b) => {
    if (a.family !== b.family) return a.family - b.family;
    const length = Math.max(a.version.length, b.version.length);
    for (let i = 0; i < length; i++) {
      const difference = (b.version[i] ?? 0) - (a.version[i] ?? 0);
      if (difference !== 0) return difference;
    }
    return 0;
  });
  return [...new Set(ranked.map((entry) => entry.id))];
}

/** Select only enabled, broadly capable models by default. A user can still
 * explicitly request a premium or legacy model with --model. New minor
 * versions within a recognized modern family need no code change.
 */
export function rankAvailableGeneralModels(models: readonly AvailableModelInfo[]): string[] {
  const ranked: Array<{ id: string; family: number; version: number[] }> = [];
  for (const model of models) {
    if (
      !model ||
      typeof model.id !== "string" ||
      model.policy?.state === "disabled" ||
      model.utility ||
      model.capabilities?.supports?.toolCalls === false ||
      model.modelPickerCategory === "powerful" ||
      model.modelPickerPriceCategory === "high" ||
      model.modelPickerPriceCategory === "very_high"
    )
      continue;
    const gpt = /^gpt-(\d+(?:\.\d+)*)-(sol|luna)$/.exec(model.id);
    const claude = /^claude-(sonnet|haiku)-(\d+(?:\.\d+)*)$/.exec(model.id);
    if (gpt) {
      const version = gpt[1].split(".").map(Number);
      if (version[0] < 6) continue;
      ranked.push({ id: model.id, family: gpt[2] === "sol" ? 0 : 3, version });
    } else if (claude) {
      const version = claude[2].split(".").map(Number);
      if (version[0] < 5) continue;
      ranked.push({ id: model.id, family: claude[1] === "sonnet" ? 1 : 2, version });
    } else if (
      model.id !== "auto" &&
      !/opus|astra|fable|mythos|fast-mode/i.test(model.id) &&
      !/^(gpt-|claude-)/i.test(model.id) &&
      (model.modelPickerCategory === "versatile" || model.modelPickerCategory === "lightweight") &&
      (model.modelPickerPriceCategory === "low" || model.modelPickerPriceCategory === "medium")
    ) {
      // A new model family can be selected using advertised capabilities and
      // price tiers, rather than requiring a new hard-coded list.
      ranked.push({ id: model.id, family: 4, version: [] });
    }
  }
  ranked.sort((a, b) => {
    if (a.family !== b.family) return a.family - b.family;
    for (let i = 0; i < Math.max(a.version.length, b.version.length); i++) {
      const delta = (b.version[i] ?? 0) - (a.version[i] ?? 0);
      if (delta !== 0) return delta;
    }
    return a.id.localeCompare(b.id);
  });
  return [...new Set(ranked.map((model) => model.id))];
}

interface ModelListingClient {
  nativeModelDefault?: string;
  start?: () => Promise<unknown>;
  listModels?: () => Promise<readonly AvailableModelInfo[]>;
}

/**
 * Use the account's current eligible model catalog when available. Use
 * documented fallbacks only when discovery is unavailable or empty.
 */
export async function resolvePreferredModels(
  client: ModelListingClient,
  verbose: boolean = false
): Promise<string[]> {
  if (typeof client.listModels !== "function") return [...PREFERRED_MODELS];
  try {
    if (typeof client.start === "function") await client.start();
    const catalog = await client.listModels();
    return catalog.length ? rankAvailableGeneralModels(catalog) : [...PREFERRED_MODELS];
  } catch (error: unknown) {
    if (verbose) {
      console.log(chalk.gray(`Could not list Copilot models: ${getErrorMessage(error)}`));
    }
    return [...PREFERRED_MODELS];
  }
}

export async function createDefaultLlmClient(): Promise<LlmClient> {
  const { CopilotClient, RuntimeConnection } = await import("@microsoft/copilot-sdk");
  const client = new CopilotClient({
    mode: "coding-agent",
    runtime: RuntimeConnection.forSpawnedStdio(),
  });
  return {
    async createSession(config: LlmSessionConfig): Promise<LlmSession> {
      const definitions = config.tools?.map((tool) => {
        if (
          typeof tool !== "object" ||
          tool === null ||
          !("name" in tool) ||
          typeof tool.name !== "string"
        ) {
          throw new Error("Copilot SDK tools must have a name.");
        }
        return tool as Tool;
      });
      const session = await client.createSession({
        model: config.model,
        systemMessage: config.systemMessage,
        ...(config.streaming !== undefined ? { events: { streaming: config.streaming } } : {}),
        tools: {
          ...(definitions ? { definitions } : {}),
          availableTools: definitions?.length ? ["custom:*"] : [],
        },
      });
      return {
        on: (handler) => session.on((event) => handler({ ...event, data: { ...event.data } })),
        sendAndWait: (input, timeout) => session.sendAndWait(input, timeout),
      };
    },
    start: () => client.start(),
    listModels: () => client.listModels(),
    stop: () => client.stop(),
  };
}

export function getLlmToolCall(
  event: LlmSessionEvent
): { name: string; args: unknown } | undefined {
  if (event.type !== "tool.execution_start" && event.type !== "tool.call") return undefined;
  const name = event.type === "tool.execution_start" ? event.data.toolName : event.data.name;
  if (typeof name !== "string") return undefined;
  return {
    name: name.startsWith("custom:") ? name.slice("custom:".length) : name,
    args: event.data.arguments,
  };
}

export function createFixtureLlmClient(response: string): LlmClient {
  return {
    async createSession() {
      const listeners: Array<(event: LlmSessionEvent) => void> = [];

      return {
        on(handler) {
          listeners.push(handler);
          return undefined;
        },
        async sendAndWait() {
          for (const listener of listeners) {
            listener({
              type: "assistant.message_delta",
              data: {
                deltaContent: response,
              },
            });
          }
        },
      };
    },
    async stop() {
      return undefined;
    },
  };
}

export function readTestLlmFixtureResponse(): string | null {
  if (process.env.NODE_ENV !== "test") {
    return null;
  }

  const responsePath = process.env[TEST_LLM_RESPONSE_FILE_ENV];
  if (!responsePath) {
    return null;
  }

  try {
    return fs.readFileSync(responsePath, "utf-8");
  } catch (error: unknown) {
    throw new Error(`Failed to read ${TEST_LLM_RESPONSE_FILE_ENV}: ${getErrorMessage(error)}`, {
      cause: error,
    });
  }
}

function resolveFixtureLlmClient(): LlmClient | null {
  const response = readTestLlmFixtureResponse();
  if (response === null) {
    return null;
  }

  return createFixtureLlmClient(response);
}

export async function resolveLlmClient(
  dependencies?: AnalyzeRepoDependencies,
  options: AgentSelection = {}
): Promise<LlmClient> {
  if (dependencies?.client) {
    return dependencies.client;
  }
  if (dependencies?.createClient) {
    return await dependencies.createClient();
  }
  const fixtureClient = resolveFixtureLlmClient();
  if (fixtureClient) {
    return fixtureClient;
  }
  return options.agent && options.agent !== "copilot"
    ? createCommandLlmClient(options)
    : await createDefaultLlmClient();
}

/**
 * Try to create a session with the preferred model, falling back to alternatives
 */
export async function createSessionWithFallback<TConfig extends Record<string, unknown>, TSession>(
  client: { createSession(config: TConfig): Promise<TSession> } & ModelListingClient,
  config: TConfig,
  verbose: boolean = false,
  overrideModel?: string
): Promise<{ session: TSession; model: string }> {
  if (client.nativeModelDefault) {
    const session = await client.createSession({
      ...config,
      ...(overrideModel ? { model: overrideModel } : {}),
    });
    return { session, model: overrideModel ?? client.nativeModelDefault };
  }
  // If a specific model is requested, try it first
  const preferredModels = await resolvePreferredModels(client, verbose);
  const modelsToTry = overrideModel
    ? [...new Set([overrideModel, ...preferredModels])]
    : preferredModels;

  for (const model of modelsToTry) {
    try {
      if (verbose) {
        console.log(chalk.gray(`Trying model: ${model}`));
      }
      const session = await client.createSession({
        ...config,
        model,
      } as TConfig);
      return { session, model };
    } catch (error: unknown) {
      // If model not available, try next one
      const errorMessage = getErrorMessage(error).toLowerCase();
      if (errorMessage.includes("model") || errorMessage.includes("not available")) {
        continue;
      }
      // For other errors, throw immediately
      throw error;
    }
  }

  // Never escalate to premium or retired defaults when only those are offered.
  if (modelsToTry.length === 0)
    throw new Error(
      "No eligible general-purpose models in the Copilot catalog. Select an available model with --model."
    );
  throw new Error(`No available models. Tried: ${modelsToTry.join(", ")}`);
}

/**
 * Statistics tracked during analysis
 */
export interface AnalysisStats {
  model: string;
  toolCalls: { name: string; args: string; duration?: number }[];
  totalEvents: number;
  responseLength: number;
  startTime: number;
  endTime?: number;
}

/**
 * Analyze a repository using Copilot SDK with agentic tool-calling
 */
export async function analyzeRepo(
  repoPath: string,
  repoInfo: RepoInfo,
  scanResult: ScanResult,
  options: BootcampOptions,
  onProgress?: (message: string) => void,
  styleConfigOverride?: StyleConfig,
  dependencies?: AnalyzeRepoDependencies,
  resolvedInputs?: ResolvedAnalysisInputs
): Promise<{ facts: RepoFacts; stats: AnalysisStats }> {
  const stats: AnalysisStats = {
    model: "",
    toolCalls: [],
    totalEvents: 0,
    responseLength: 0,
    startTime: Date.now(),
  };

  const client = await resolveLlmClient(dependencies, options);
  const inputs =
    client.supportsTools === false && !resolvedInputs?.fast
      ? resolveAnalysisInputs(repoPath, { ...options, fast: true }, styleConfigOverride)
      : resolvedInputs || resolveAnalysisInputs(repoPath, options, styleConfigOverride);
  const { customPrompt, styleConfig: resolvedStyleConfig, systemPrompt } = inputs;

  if (customPrompt) {
    const source = options.repoPrompts || path.join(repoPath, CUSTOM_PROMPT_FILE);
    console.log(
      chalk.cyan(`📋 Custom prompts loaded from ${source} (${customPrompt.length} chars)`)
    );
  }

  // Fast mode: no tools, inline file contents
  if (inputs.fast) {
    try {
      const { session, model } = await createSessionWithFallback(
        client,
        {
          streaming: true,
          systemMessage: { content: systemPrompt },
          // No tools in fast mode
        },
        options.verbose,
        options.model
      );

      stats.model = model;
      if (!options.quiet) {
        console.log(chalk.blue(`\nUsing model: ${model}`));
        console.log(chalk.yellow(`⚡ Fast mode: no tools, inline file contents\n`));
      }

      const prompt = createFastAnalysisPrompt(
        repoPath,
        repoInfo,
        scanResult,
        options,
        customPrompt,
        resolvedStyleConfig,
        model,
        client.supportsTools === false
      );
      let fullResponse = "";
      const responseStream = createResponseStreamHandler(options.verbose, onProgress);

      session.on((event: LlmSessionEvent) => {
        stats.totalEvents++;
        const eventAny = event as Record<string, unknown>;
        if (event.type === "assistant.message_delta") {
          const delta = event.data.deltaContent;
          if (delta) {
            fullResponse += delta;
            responseStream.onDelta(delta);
          }
        }

        if (event.type === "assistant.message") {
          const data = eventAny.data as Record<string, unknown> | undefined;
          const content = data?.content as string | undefined;
          if (content && !fullResponse) {
            fullResponse = content;
            responseStream.onFallbackMessage(content);
          }
        }
      });

      await sendAndWaitWithTimeoutBoundary(
        session,
        prompt,
        FAST_MODE_TIMEOUT_MS,
        "Fast analysis request"
      );
      responseStream.flushProgress();
      stats.responseLength = fullResponse.length;
      stats.endTime = Date.now();

      const { facts, errors, warnings } = parseAndValidateRepoFacts(fullResponse, options.verbose);

      if (!facts) {
        throw new Error(`Analysis failed: ${errors?.join(", ") || "Unknown error"}`);
      }

      if (warnings?.length) {
        console.log(chalk.yellow("\n[Warnings]"));
        warnings.forEach((w) => console.log(chalk.yellow(`  - ${w}`)));
      }

      return { facts: facts as RepoFacts, stats };
    } catch (error: unknown) {
      throw new Error(`Fast analysis failed: ${getErrorMessage(error)}`, { cause: error });
    } finally {
      await client.stop();
    }
  }

  // Standard mode with tools
  const tools = getRepoTools({
    repoPath,
    verbose: options.verbose,
    onToolCall: (name, args) => {
      const argsStr = JSON.stringify(args).substring(0, 100);
      stats.toolCalls.push({ name, args: argsStr });
      if (options.verbose) {
        console.log(chalk.cyan(`\n[Tool Call] ${name}`), chalk.gray(argsStr));
      } else if (onProgress) {
        onProgress(`Tool: ${name}`);
      }
    },
    onToolResult: (name, result) => {
      if (options.verbose) {
        console.log(chalk.green(`[Tool Result] ${name}:`), chalk.gray(result.substring(0, 100)));
      }
    },
  });

  try {
    // Create session with best available model and tools
    const { session, model } = await createSessionWithFallback(
      client,
      {
        streaming: true,
        systemMessage: { content: systemPrompt },
        tools,
      },
      options.verbose,
      options.model
    );

    stats.model = model;
    if (!options.quiet) {
      console.log(chalk.blue(`\nUsing model: ${model}`));
      console.log(chalk.gray(`Tools available: ${tools.map((t) => t.name).join(", ")}\n`));
    }

    const prompt = createAnalysisPrompt(
      repoInfo,
      scanResult,
      options,
      customPrompt,
      resolvedStyleConfig
    );
    let fullResponse = "";
    const responseStream = createResponseStreamHandler(options.verbose, onProgress);

    // Set up event handlers
    session.on((event: LlmSessionEvent) => {
      stats.totalEvents++;
      const eventAny = event as Record<string, unknown>;

      // Stream deltas (actual response text)
      if (event.type === "assistant.message_delta") {
        const delta = event.data.deltaContent;
        if (delta) {
          fullResponse += delta;
          responseStream.onDelta(delta);
        }
      }

      // Reasoning updates
      if (event.type === "assistant.reasoning_delta") {
        if (options.verbose) {
          const reasoning = event.data?.deltaContent || "";
          process.stdout.write(chalk.gray(reasoning));
        } else if (onProgress) {
          onProgress("thinking...");
        }
      }

      // Log tool calls (handled by our tool handlers too)
      const toolCall = getLlmToolCall(event);
      if (toolCall && options.verbose) {
        console.log(chalk.yellow(`\n[SDK Tool Call] ${toolCall.name}`));
      }

      // Final message (fallback if no deltas)
      if (event.type === "assistant.message") {
        const data = eventAny.data as Record<string, unknown> | undefined;
        const content = data?.content as string | undefined;
        if (content && !fullResponse) {
          fullResponse = content;
          responseStream.onFallbackMessage(content);
        }
      }
    });

    // Send the analysis prompt
    await sendAndWaitWithTimeoutBoundary(
      session,
      prompt,
      STANDARD_MODE_TIMEOUT_MS,
      "Analysis request"
    ); // 10 minute timeout for tool-calling
    responseStream.flushProgress();

    stats.endTime = Date.now();
    stats.responseLength = fullResponse.length;

    if (options.verbose) {
      console.log(
        chalk.gray(`\n[Stats] Events: ${stats.totalEvents}, Tool calls: ${stats.toolCalls.length}`)
      );
      console.log(chalk.gray(`[Stats] Response length: ${stats.responseLength}`));
      console.log(
        chalk.gray(`[Stats] Duration: ${((stats.endTime - stats.startTime) / 1000).toFixed(1)}s`)
      );
    }

    // Parse and validate the response
    let result = parseAndValidateRepoFacts(fullResponse, options.verbose);
    let retryCount = 0;
    const maxRetries = 2;

    // Retry with targeted prompts if validation fails
    while (!result.facts && retryCount < maxRetries) {
      retryCount++;
      const errorSummary = result.errors
        ? getMissingFieldsSummary(result.errors)
        : "Invalid JSON structure";

      console.log(chalk.yellow(`\nRetrying (${retryCount}/${maxRetries}): ${errorSummary}`));

      const retryPrompt =
        retryCount === 1
          ? `Your previous response had validation issues: ${errorSummary}
           
Please return ONLY a valid JSON object with the complete repo analysis structure.
Make sure all required fields are present: repoName, purpose, description, stack, quickstart, structure, ci, contrib, architecture, firstTasks.
No markdown, no explanations, just the JSON object starting with { and ending with }.`
          : `Return ONLY valid JSON. Start with { and end with }. Include these required fields:
- repoName (string)
- purpose (string) 
- description (string)
- stack: { languages: [], frameworks: [], buildSystem: "", packageManager: null, hasDocker: false, hasCi: false }
- quickstart: { prerequisites: [], steps: [], commands: [] }
- structure: { keyDirs: [], entrypoints: [], testDirs: [], docsDirs: [] }
- ci: { workflows: [], mainChecks: [] }
- contrib: { howToAddFeature: [], howToAddTest: [] }
- architecture: { overview: "", components: [] }
- firstTasks: [{ title, description, difficulty, category, files, why }]`;

      fullResponse = "";
      await sendAndWaitWithTimeoutBoundary(
        session,
        retryPrompt,
        FAST_MODE_TIMEOUT_MS,
        `Analysis retry ${retryCount}`
      );
      responseStream.flushProgress();
      result = parseAndValidateRepoFacts(fullResponse, options.verbose);
    }

    if (!result.facts) {
      console.error(chalk.red("\n[ERROR] Could not parse/validate response after retries."));
      if (result.errors) {
        console.error(chalk.red("Validation errors:"));
        result.errors.forEach((e) => console.error(chalk.red(`  - ${e}`)));
      }
      console.error(chalk.gray("\nResponse preview:"), fullResponse.substring(0, 1000));
      throw new Error("Failed to parse repo facts from agent response");
    }

    // Log any warnings
    if (result.warnings && options.verbose) {
      console.log(chalk.yellow("\n[Warnings]"));
      result.warnings.forEach((w) => console.log(chalk.yellow(`  - ${w}`)));
    }

    // Cast to RepoFacts (ValidatedRepoFacts is compatible)
    const facts = result.facts as unknown as RepoFacts;

    // Merge with detected stack info (trust deterministic detection)
    facts.stack = {
      ...facts.stack,
      ...scanResult.stack,
      frameworks: [
        ...new Set([...scanResult.stack.frameworks, ...(facts.stack?.frameworks || [])]),
      ],
    };

    await client.stop();

    return { facts, stats };
  } catch (error) {
    await client.stop();
    throw error;
  }
}
