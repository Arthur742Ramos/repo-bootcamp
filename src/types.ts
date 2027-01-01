/**
 * Types for Repo Bootcamp Generator
 */

import type { OutputFormat } from "./formatter.js";

export type AgentProvider = "copilot" | "codex" | "claude-code" | "command";

/** The local operator selects an agent; never infer executable paths from repository content. */
export interface AgentSelection {
  agent?: AgentProvider;
  agentCommand?: string;
  /** Explicit absolute native launcher path for Codex/Claude Code. */
  agentExecutable?: string;
  agentArgs?: string[];
}

// CLI Options
/** CLI options for the bootcamp generator command. */
export interface BootcampOptions extends AgentSelection {
  branch: string;
  focus: "onboarding" | "architecture" | "contributing" | "all";
  audience: "all" | "backend" | "frontend" | "sre";
  output: string;
  maxFiles: number;
  /** When true, the main command expects a local repository path input instead of cloning. */
  noClone: boolean;
  verbose: boolean;
  /** When true, suppress decorative output (banner, phase overview, spinners, file tree) for scripting/CI. */
  quiet?: boolean;
  model?: string;
  keepTemp?: boolean;
  jsonOnly?: boolean;
  stats?: boolean;
  fast?: boolean;
  // New features
  interactive?: boolean;
  transcript?: boolean;
  compare?: string;
  createIssues?: boolean;
  dryRun?: boolean;
  format?: OutputFormat;
  renderDiagrams?: boolean;
  diagramFormat?: "svg" | "png" | "pdf";
  style?: "corporate" | "startup" | "oss" | "academic" | "minimal";
  web?: boolean;
  fullClone?: boolean;
  watch?: boolean;
  watchInterval?: number;
  watchForce?: boolean;
  noCache?: boolean;
  repoPrompts?: string;
  systemPrompt?: string;
  /** Extra glob patterns to drop from the file scan (in addition to the built-in ignores). */
  exclude?: string[];
  /** Restrict the scan to a sub-path of the repository (e.g. a single monorepo package). */
  subdir?: string;
  /** Opt-in to allow Git credentials, SSH keys, and provider tokens when cloning private repos. */
  auth?: boolean;
  /** Custom self-hosted Git host-to-provider mappings (e.g. git.corp.example -> github). */
  customHosts?: Record<string, RepoProvider>;
  /** Skip LLM analysis and emit a deterministic onboarding kit from static analyzers only. */
  noAi?: boolean;
  /** Generate evidence-backed coding-agent context files (AGENTS.md and/or .github/copilot-instructions.md). */
  agentInstructions?: "agents" | "copilot" | "claude" | "both" | "all";
  optionSource?: Partial<
    Record<"audience" | "focus" | "maxFiles" | "model" | "style", "cli" | "default">
  >;
}

/** Generic prompt payload used by LLM sessions. */
export interface LlmPrompt {
  prompt: string;
}

/** Generic session creation config used by injectable LLM clients. */
export interface LlmSessionConfig {
  streaming?: boolean;
  model?: string;
  systemMessage?: { content: string };
  tools?: unknown[];
}

/** Generic event shape emitted by LLM sessions. */
export interface LlmSessionEvent {
  type: string;
  data: {
    deltaContent?: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/** Injectable LLM session interface used by analysis code. */
export interface LlmSession {
  on(handler: (event: LlmSessionEvent) => void): unknown;
  sendAndWait(input: LlmPrompt, timeoutMs?: number): Promise<unknown>;
}

/** Injectable LLM client interface used by analysis code. */
export interface LlmClient {
  /** A native provider uses its own defaults, never Copilot model discovery or fallbacks. */
  nativeModelDefault?: string;
  /** false for prompt-only adapters. */
  supportsTools?: boolean;
  createSession(config: LlmSessionConfig): Promise<LlmSession>;
  stop(): Promise<unknown>;
  /** Optional: connect before listing models (the Copilot SDK client does this). */
  start?(): Promise<unknown>;
  /** Optional: the account's available models, used to select eligible general-purpose models. */
  listModels?(): Promise<
    readonly {
      id: string;
      policy?: { state?: string };
      capabilities?: { supports?: { toolCalls?: boolean } };
      utility?: boolean;
      modelPickerCategory?: string;
      modelPickerPriceCategory?: string;
    }[]
  >;
}

/** Optional dependency injection hooks for analyzeRepo. */
export interface AnalyzeRepoDependencies {
  client?: LlmClient;
  createClient?: () => LlmClient | Promise<LlmClient>;
}

export type RepoProvider = "github" | "gitlab" | "bitbucket" | "azure-devops";

// Template style pack
/** Available template style packs for output formatting. */
export type StylePack = "corporate" | "startup" | "oss" | "academic" | "minimal";

// Tech Radar signal
/** A single technology radar signal indicating adoption status. */
export interface RadarSignal {
  name: string;
  category: "modern" | "stable" | "legacy" | "risky";
  reason: string;
}

// Tech Radar result
/** Aggregated technology radar categorizing dependencies by adoption stage. */
export interface TechRadar {
  modern: RadarSignal[];
  stable: RadarSignal[];
  legacy: RadarSignal[];
  risky: RadarSignal[];
  onboardingRisk: {
    score: number; // 0-100, lower is better (less risky)
    grade: string; // A-F
    factors: string[];
  };
}

// Change impact result
/** Impact analysis result for a changed file, listing affected dependents. */
export interface ChangeImpact {
  file: string;
  affectedFiles: string[];
  affectedTests: string[];
  affectedDocs: string[];
  importedBy: string[];
  imports: string[];
}

// Diff summary
/** Summary of changes between two git refs with onboarding-relevant deltas. */
export interface DiffSummary {
  baseRef: string;
  headRef: string;
  filesChanged: number;
  filesAdded: string[];
  filesRemoved: string[];
  filesModified: string[];
  onboardingDeltas: {
    newDependencies: string[];
    removedDependencies: string[];
    newEnvVars: string[];
    newCommands: string[];
    breakingChanges: string[];
  };
  prNumber?: number;
  prTitle?: string;
  prUrl?: string;
}

// Interactive session message
/** A single message in an interactive Q&A session about the repository. */
export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  citations?: string[];
  timestamp: Date;
}

// Interactive session transcript
/** Full transcript of an interactive session including all messages. */
export interface Transcript {
  repoName: string;
  startedAt: Date;
  messages: ChatMessage[];
}

// Parsed repo URL
/** Parsed repository URL information including owner, name, and branch. */
export interface RepoInfo {
  owner: string;
  repo: string;
  url: string;
  /** Optional explicit clone URL (e.g. SSH) used only when CLI `--auth` is enabled. */
  cloneUrl?: string;
  branch: string;
  fullName: string;
  provider?: RepoProvider;
  host?: string;
  commitSha?: string;
  /** Selected repository-relative directory prefixed to remote source links. */
  sourcePathPrefix?: string;
}

export type MonorepoManager = "lerna" | "nx" | "turborepo" | "pnpm" | "npm-workspaces";

export interface MonorepoWorkspace {
  name: string;
  path: string;
}

export interface MonorepoInfo {
  isMonorepo: boolean;
  managers: MonorepoManager[];
  workspaceGlobs: string[];
  workspacePackages: MonorepoWorkspace[];
}

// Stack detection results
/** Detected technology stack information for a repository. */
export interface StackInfo {
  languages: string[];
  frameworks: string[];
  buildSystem: string;
  packageManager: string | null;
  hasDocker: boolean;
  hasCi: boolean;
}

// Entrypoint detection
/** A detected application entrypoint with its type classification. */
export interface Entrypoint {
  path: string;
  type: "main" | "binary" | "server" | "cli" | "web" | "library";
  description?: string;
}

// Command discovery
/** A literal excerpt offered as evidence for one piece of generated guidance. */
export interface EvidenceCitation {
  path: string;
  quote: string;
}

/** A discovered runnable command from package.json scripts, Makefile, etc. */
export interface Command {
  name: string;
  command: string;
  source: string; // e.g., "package.json", "Makefile"
  description?: string;
  evidence?: EvidenceCitation;
}

// CI workflow info
/** Parsed CI/CD workflow information from GitHub Actions or similar. */
export interface CIWorkflow {
  name: string;
  file: string;
  triggers: string[];
  mainSteps: string[];
}

// Directory info
/** Information about a key directory in the repository structure. */
export interface DirectoryInfo {
  path: string;
  purpose: string;
  keyFiles?: string[];
}

// First task suggestion
/** A suggested first task for new contributors with difficulty rating. */
export interface FirstTask {
  title: string;
  description: string;
  difficulty: "beginner" | "intermediate" | "advanced";
  category: "bug-fix" | "test" | "docs" | "refactor" | "feature";
  files: string[];
  why: string;
  evidence?: EvidenceCitation;
}

// The main repo facts structure (generated by LLM)
/** The main repository facts structure generated by LLM analysis. */
/** A repository path named in model facts that the checkout does not contain. */
export interface MissingFactPath {
  /** The value as the model wrote it. */
  path: string;
  /** Where it appeared, such as `firstTasks.files`. */
  field: string;
}

/** Result of checking the repository paths named in model facts. */
export interface FactPathCheck {
  /** Distinct plain relative paths checked, per field. */
  checked: number;
  /** Paths not found in the checkout; removed from the facts. */
  missing: MissingFactPath[];
  /** The model's own confidence, before any path-based lowering. */
  reportedConfidence?: "high" | "medium" | "low";
}

export interface RepoFacts {
  repoName: string;
  purpose: string;
  description: string;
  confidence?: "high" | "medium" | "low";
  /** Set after analysis: repository paths checked against the checkout. */
  pathCheck?: FactPathCheck;
  sources?: string[];
  stack: StackInfo;
  quickstart: {
    prerequisites: string[];
    steps: string[];
    commands: Command[];
    commonErrors?: { error: string; fix: string }[];
    sources?: string[];
  };
  structure: {
    keyDirs: DirectoryInfo[];
    entrypoints: Entrypoint[];
    testDirs: string[];
    docsDirs: string[];
    sources?: string[];
  };
  ci: {
    workflows: CIWorkflow[];
    mainChecks: string[];
    sources?: string[];
  };
  contrib: {
    howToAddFeature: string[];
    howToAddTest: string[];
    codeStyle?: string;
    sources?: string[];
  };
  architecture: {
    overview: string;
    components: { name: string; description: string; directory: string }[];
    dataFlow?: string;
    keyAbstractions?: { name: string; description: string }[];
    codeExamples?: { title: string; file: string; code: string; explanation: string }[];
    sources?: string[];
  };
  firstTasks: FirstTask[];
  runbook?: {
    applicable?: boolean;
    deploySteps?: string[];
    observability?: string[];
    incidents?: { name: string; check: string }[];
    sources?: string[];
  };
}

// File info collected during scanning
/** File metadata collected during repository scanning. */
export interface FileInfo {
  path: string;
  size: number;
  isDirectory: boolean;
}

// Scan results
/** Complete scan results including files, stack info, and key contents. */
export interface ScanResult {
  files: FileInfo[];
  /** True when the scan stopped at its limit with entries left over. */
  scanTruncated?: boolean;
  /** True when directory traversal skipped entries because a directory could not be read. */
  scanWalkIncomplete?: boolean;
  stack: StackInfo;
  monorepo?: MonorepoInfo | null;
  commands: Command[];
  /** Content identity of contained Taskfiles read during deterministic discovery. */
  taskfileFingerprint?: string;
  /** Relevant proven original-root pnpm manager context for a selected package. */
  packageManagerContextFingerprint?: string;
  /** Loaded Cargo manifest evidence used to qualify build/test conventions. */
  cargoFingerprint?: string;
  /** Bounded wildcard workspace topology and declared membership observations. */
  cargoWorkspaceFingerprint?: string;
  /** Content identity of contained selected-root Go module evidence. */
  goModFingerprint?: string;
  /** Content identity of bounded selected Go package source/boundary evidence. */
  goPackageFingerprint?: string;
  ciWorkflows: CIWorkflow[];
  readme: string | null;
  contributing: string | null;
  keySourceFiles: Map<string, string>;
}
