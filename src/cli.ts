#!/usr/bin/env node
/**
 * Repo Bootcamp Generator
 *
 * Turn any public repository into a "Day 1 onboarding kit"
 * using the Microsoft Copilot SDK for intelligent agentic analysis.
 *
 * Usage:
 *   bootcamp https://github.com/owner/repo
 *   bootcamp https://github.com/owner/repo --output ./my-bootcamp
 *   bootcamp https://github.com/owner/repo --interactive
 *   bootcamp https://github.com/owner/repo --compare v1.0.0
 *   bootcamp https://github.com/owner/repo --watch
 *   bootcamp diff owner/repo#123
 *   bootcamp ask https://github.com/owner/repo
 *   bootcamp --web
 */

import { Command, InvalidArgumentError } from "commander";
import { parseAgentProvider, validateAgentSelection } from "./agent-provider.js";
import chalk from "chalk";
import { realpathSync } from "fs";
import { resolve } from "path";
import { pathToFileURL } from "url";

import { clearCache, getCacheDir, pruneCache } from "./cache.js";
import { parseAgentInstructionsTarget } from "./agent-instructions.js";
import { parseHostProviderSpecs } from "./ingest.js";
import { runAskCommand } from "./commands/ask-command.js";
import { runCacheList } from "./commands/cache-list.js";
import { runCompletionCommand } from "./commands/completion-command.js";
import { runCouplingCommand } from "./commands/coupling-command.js";
import { runCyclesCommand } from "./commands/cycles-command.js";
import { runDepsCommand } from "./commands/deps-command.js";
import { runPullRequestDiff } from "./commands/diff-command.js";
import { runDocsCommand } from "./commands/docs-command.js";
import { runDoctor } from "./commands/doctor-command.js";
import { runHealthCommand } from "./commands/health-command.js";
import { runImpactCommand } from "./commands/impact-command.js";
import { runInitCommand } from "./commands/init-command.js";
import { runMainCommand } from "./commands/main-command.js";
import { runMetricsCommand } from "./commands/metrics-command.js";
import { runOwnersCommand } from "./commands/owners-command.js";
import { runPreflightCommand } from "./commands/preflight-command.js";
import { runPublishCommand } from "./commands/publish-command.js";
import { runRadarCommand } from "./commands/radar-command.js";
import { runScanCommand } from "./commands/scan-command.js";
import { runSecurityCommand } from "./commands/security-command.js";
import { runStylesCommand } from "./commands/styles-command.js";
import { runTasksCommand } from "./commands/tasks-command.js";
import { STYLE_PACK_NAMES } from "./plugins.js";
import { resolveOutputFormat } from "./services/config-resolution.js";
import type { OutputFormat } from "./formatter.js";
import type { BootcampOptions, StylePack } from "./types.js";
import { startServer } from "./web/server.js";
import { startMcpServer } from "./mcp.js";
import { expandCollidingShortOptions, getErrorMessage, getFlagValue, hasFlag } from "./utils.js";
import pkg from "../package.json" with { type: "json" };
import { DEFAULT_MAX_FILES } from "./scan-limits.js";
import "./program-lookup.js";

const VERSION = pkg.version;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

const program = new Command();
const accumulateHostProvider = (value: string, previous: string[] = []): string[] => [
  ...previous,
  value,
];

interface MainActionOptions {
  [key: string]: unknown;
  branch?: string;
  focus?: string;
  audience?: string;
  output?: string;
  format?: string;
  maxFiles?: number;
  clone?: boolean;
  noClone?: boolean;
  verbose?: boolean;
  quiet?: boolean;
  model?: string;
  agent?: BootcampOptions["agent"];
  agentCommand?: string;
  agentExecutable?: string;
  agentArg?: string[];
  keepTemp?: boolean;
  jsonOnly?: boolean;
  stats?: boolean;
  fast?: boolean;
  interactive?: boolean;
  transcript?: boolean;
  compare?: string;
  createIssues?: boolean;
  dryRun?: boolean;
  style?: string;
  renderDiagrams?: boolean | string;
  fullClone?: boolean;
  cache?: boolean;
  noCache?: boolean;
  watch?: boolean;
  watchInterval?: number;
  watchForce?: boolean;
  repoPrompts?: string;
  exclude?: string[];
  subdir?: string;
  auth?: boolean;
  hostProvider?: string[];
  noAi?: boolean;
  agentInstructions?: string | boolean;
}

interface AskActionOptions {
  [key: string]: unknown;
  branch?: string;
  clone?: boolean;
  noClone?: boolean;
  auth?: boolean;
  hostProvider?: string[];
  model?: string;
  agent?: BootcampOptions["agent"];
  agentCommand?: string;
  agentExecutable?: string;
  agentArg?: string[];
  verbose?: boolean;
  question?: string;
}

interface DiffActionOptions {
  [key: string]: unknown;
  output?: string;
  format?: string;
  fullClone?: boolean;
  keepTemp?: boolean;
  verbose?: boolean;
}

interface PublishActionOptions {
  [key: string]: unknown;
  apply?: boolean;
  createPr?: boolean;
  dest?: string;
  branch?: string;
  base?: string;
  title?: string;
  body?: string;
  verbose?: boolean;
}

interface DepsActionOptions {
  [key: string]: unknown;
  branch?: string;
  subdir?: string;
  exclude?: string[];
  auth?: boolean;
  hostProvider?: string[];
  json?: boolean;
  diagram?: boolean;
  keepTemp?: boolean;
  verbose?: boolean;
}

interface RadarActionOptions {
  [key: string]: unknown;
  branch?: string;
  subdir?: string;
  exclude?: string[];
  auth?: boolean;
  hostProvider?: string[];
  check?: boolean;
  maxRisk?: number;
  json?: boolean;
  maxFiles?: number;
  keepTemp?: boolean;
  verbose?: boolean;
}

interface ImpactActionOptions {
  [key: string]: unknown;
  branch?: string;
  subdir?: string;
  exclude?: string[];
  auth?: boolean;
  hostProvider?: string[];
  json?: boolean;
  top?: number;
  maxFiles?: number;
  keepTemp?: boolean;
  verbose?: boolean;
}

interface CouplingActionOptions {
  [key: string]: unknown;
  branch?: string;
  subdir?: string;
  exclude?: string[];
  auth?: boolean;
  hostProvider?: string[];
  json?: boolean;
  top?: number;
  maxFiles?: number;
  keepTemp?: boolean;
  verbose?: boolean;
}

interface CyclesActionOptions {
  [key: string]: unknown;
  branch?: string;
  subdir?: string;
  exclude?: string[];
  auth?: boolean;
  hostProvider?: string[];
  json?: boolean;
  check?: boolean;
  maxCycles?: number;
  maxFiles?: number;
  keepTemp?: boolean;
  verbose?: boolean;
}

interface PreflightActionOptions {
  [key: string]: unknown;
  branch?: string;
  subdir?: string;
  auth?: boolean;
  hostProvider?: string[];
  check?: boolean;
  json?: boolean;
  keepTemp?: boolean;
  verbose?: boolean;
}

interface OwnersActionOptions {
  [key: string]: unknown;
  branch?: string;
  subdir?: string;
  exclude?: string[];
  auth?: boolean;
  hostProvider?: string[];
  json?: boolean;
  maxFiles?: number;
  keepTemp?: boolean;
  verbose?: boolean;
}

interface TasksActionOptions {
  [key: string]: unknown;
  branch?: string;
  subdir?: string;
  auth?: boolean;
  hostProvider?: string[];
  json?: boolean;
  category?: string;
  session?: boolean;
  done?: string;
  restartSession?: boolean;
  keepTemp?: boolean;
  verbose?: boolean;
}

interface WebActionOptions {
  [key: string]: unknown;
  agentExecutable?: string;
  agentCommand?: string;
  agentArg?: string[];
  port?: number;
  host?: string;
  reuseCheckout?: boolean;
  agent?: BootcampOptions["agent"];
}

interface DocsActionOptions {
  [key: string]: unknown;
  check?: boolean;
  fix?: boolean;
  branch?: string;
  subdir?: string;
  auth?: boolean;
  hostProvider?: string[];
  verbose?: boolean;
}

interface DoctorActionOptions {
  [key: string]: unknown;
  json?: boolean;
}

interface StylesActionOptions {
  [key: string]: unknown;
  json?: boolean;
}

/**
 * Shared option shape for the deterministic, scan-based report commands
 * (`scan`, `health`, `metrics`, `security`), including scan-only baseline options.
 */
interface ScanActionOptions {
  baseline?: string;
  maxRegression?: string;
  checkReadiness?: boolean;
  [key: string]: unknown;
  branch?: string;
  subdir?: string;
  exclude?: string[];
  auth?: boolean;
  hostProvider?: string[];
  check?: boolean;
  minScore?: number;
  json?: boolean;
  format?: "text" | "json" | "sarif";
  maxFiles?: number;
  keepTemp?: boolean;
  verbose?: boolean;
}

interface InitActionOptions {
  [key: string]: unknown;
  force?: boolean;
  print?: boolean;
  path?: string;
  style?: string;
}

interface CachePruneActionOptions {
  [key: string]: unknown;
  maxAge?: number;
}

interface CacheListActionOptions {
  [key: string]: unknown;
  json?: boolean;
}

function getOptionSource(command: Command, name: string): "cli" | "default" {
  return command.getOptionValueSource(name) === "cli" ? "cli" : "default";
}

function getActionOptions<T extends Record<string, unknown>>(opts: Command | T): T {
  return (
    typeof (opts as Command).opts === "function" ? ((opts as Command).opts() as T) : opts
  ) as T;
}

function getCliFlagValue(flags: string[]): string | undefined {
  return getFlagValue(process.argv.slice(2), flags);
}

function parsePositiveCount(value: string): number {
  const limit = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(limit) || limit < 1) {
    throw new InvalidArgumentError("Expected a positive safe integer.");
  }
  return limit;
}

function parsePort(value: string): number {
  const port = Number(value);
  if (!/^\d+$/.test(value) || port > 65535) {
    throw new InvalidArgumentError("Expected a port number from 0 to 65535.");
  }
  return port;
}

function getReportMaxFiles(options: { maxFiles?: number }): number {
  // Commander may parse a report's shared option on the root command. Use
  // only its explicit value, not the root command's default.
  const rootLimit =
    program.getOptionValueSource("maxFiles") === "cli"
      ? program.opts<MainActionOptions>().maxFiles
      : undefined;
  return options.maxFiles ?? rootLimit ?? DEFAULT_MAX_FILES;
}

function getReportSubdir(options: { subdir?: string }): string | undefined {
  const rootSubdir =
    program.getOptionValueSource("subdir") === "cli"
      ? program.opts<MainActionOptions>().subdir
      : undefined;
  return options.subdir ?? rootSubdir;
}

function getReportExclude(options: { exclude?: string[] }): string[] | undefined {
  const rootExclude =
    program.getOptionValueSource("exclude") === "cli"
      ? program.opts<MainActionOptions>().exclude
      : undefined;
  return options.exclude ?? rootExclude;
}

function getReportFormat(options: { format?: string }): "text" | "json" | "sarif" | undefined {
  const rootFormat =
    program.getOptionValueSource("format") === "cli"
      ? program.opts<MainActionOptions>().format
      : undefined;
  return (options.format ?? rootFormat) as "text" | "json" | "sarif" | undefined;
}

function getReportAuth(options: { auth?: boolean }): boolean {
  const rootAuth =
    program.getOptionValueSource("auth") === "cli"
      ? program.opts<MainActionOptions>().auth
      : undefined;
  return Boolean(options.auth ?? rootAuth);
}

function getReportCustomHosts(options: {
  hostProvider?: string[];
}): Record<string, import("./types.js").RepoProvider> | undefined {
  const rootSpecs =
    program.getOptionValueSource("hostProvider") === "cli"
      ? program.opts<MainActionOptions>().hostProvider
      : undefined;
  const specs =
    rootSpecs && options.hostProvider && options.hostProvider !== rootSpecs
      ? [...rootSpecs, ...options.hostProvider]
      : (options.hostProvider ?? rootSpecs);
  if (!specs || specs.length === 0) return undefined;
  try {
    return parseHostProviderSpecs(specs);
  } catch (error: unknown) {
    console.error(chalk.red((error as Error).message));
    process.exit(1);
    return undefined;
  }
}

function hasCliFlag(flags: string[]): boolean {
  return hasFlag(process.argv.slice(2), flags);
}

function isNegativeOptionEnabled(
  opts: { [key: string]: unknown },
  negativeKey: string,
  positiveKey: string
): boolean {
  return opts[negativeKey] === true || opts[positiveKey] === false;
}

/** Resolved options passed to a scan-command runner. */
interface ScanRunnerOptions {
  baseline?: string;
  maxRegression?: number;
  checkReadiness?: boolean;
  branch: string;
  subdir?: string;
  exclude?: string[];
  auth?: boolean;
  customHosts?: Record<string, import("./types.js").RepoProvider>;
  check: boolean;
  minScore: number;
  json: boolean;
  format?: "text" | "json" | "sarif";
  maxFiles: number;
  keepTemp: boolean;
  verbose: boolean;
}

type ScanCommandRunner = (repoUrl: string, options: ScanRunnerOptions) => Promise<void>;

/**
 * Register one of the deterministic, scan-based report commands (`scan`,
 * `health`, `metrics`, `security`). They share the core flag surface and
 * option plumbing — including their options shared with the root command — so this
 * helper keeps the core registrations in lock-step. Baseline options belong only to `scan`.
 */
function registerScanCommand(config: {
  name: string;
  description: string;
  checkHelp: string;
  minScoreHelp: string;
  jsonHelp: string;
  run: ScanCommandRunner;
}): void {
  const command = program
    .command(`${config.name} <repo-url>`)
    .description(config.description)
    .option("-b, --branch <branch>", "Branch to analyze", "")
    .option("--subdir <path>", "Restrict analysis to a sub-path of the repository")
    .option("--exclude <globs...>", "Extra glob patterns to skip during the file scan (repeatable)")
    .option("--auth", "Allow Git credentials, SSH keys, and provider tokens for private repos")
    .option(
      "--host-provider <spec>",
      "Map a self-hosted Git host to a provider, e.g. git.example.com=github (repeatable)",
      accumulateHostProvider,
      []
    )
    .option("--check", config.checkHelp)
    .option(
      "--min-score <score>",
      config.minScoreHelp,
      (value: string) => {
        const input = value.trim();
        const score = Number(input);
        if (
          !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(input) ||
          !Number.isFinite(score) ||
          score < 0 ||
          score > 100
        ) {
          throw new InvalidArgumentError("Expected a decimal number from 0 to 100.");
        }
        return score;
      },
      70
    )
    .option("--json", config.jsonHelp)
    .option("-m, --max-files <number>", "Maximum files and directories to scan", parsePositiveCount)
    .option("--keep-temp", "Keep temporary clone directory")
    .option("-v, --verbose", "Show detailed output")
    .action(async (repoUrl: string, rawOpts) => {
      const opts = getActionOptions<ScanActionOptions>(rawOpts as Command | ScanActionOptions);
      // `-b/--branch` can be captured by the root command; keep its existing fallback.
      const branch = opts.branch || getCliFlagValue(["--branch", "-b"]) || "";
      const subdir = getReportSubdir(opts);
      const exclude = getReportExclude(opts);
      const auth = getReportAuth(opts);
      const customHosts = getReportCustomHosts(opts);
      const format =
        config.name === "security" || config.name === "scan" ? getReportFormat(opts) : undefined;
      await config.run(repoUrl, {
        branch,
        ...(subdir ? { subdir } : {}),
        ...(exclude ? { exclude } : {}),
        ...(auth ? { auth: true } : {}),
        ...(customHosts ? { customHosts } : {}),
        check: opts.check || false,
        minScore: opts.minScore ?? 70,
        json: opts.json || false,
        ...(format ? { format } : {}),
        maxFiles: getReportMaxFiles(opts),
        keepTemp: opts.keepTemp || false,
        verbose: opts.verbose || false,
        ...(config.name === "scan" && {
          ...(opts.baseline !== undefined && { baseline: opts.baseline }),
          ...(opts.checkReadiness && { checkReadiness: true }),
          ...(opts.maxRegression !== undefined && {
            maxRegression: opts.maxRegression.trim() ? Number(opts.maxRegression) : NaN,
          }),
        }),
      });
    });
  if (config.name === "security" || config.name === "scan") {
    command.option(
      "--format <format>",
      "Output format: text, json, or sarif (SARIF 2.1.0 for GitHub Code Scanning)"
    );
  }
  if (config.name === "scan") {
    command
      .option(
        "--baseline <file>",
        "Compare with a scan JSON report from the same analyzer and scan limit"
      )
      .option(
        "--max-regression <points>",
        "Allowed score deterioration, 0-100 (requires --baseline and --check; default 0)"
      )
      .option(
        "--check-readiness",
        "Fail when any readiness check worsens (requires --baseline and --check)"
      );
  }
}

program
  .name("bootcamp")
  .description(
    "Turn any public GitHub/GitLab/Bitbucket repository into a Day 1 onboarding kit using your choice of AI agent"
  )
  .version(VERSION)
  // Commander drops its own help command once the root takes an argument.
  .helpCommand(true);

program
  .argument("<repo-url>", "Repository URL (GitHub/GitLab/Bitbucket) or local path with --no-clone")
  .option("-b, --branch <branch>", "Branch to analyze", "")
  .option("-f, --focus <focus>", "Focus area: onboarding, architecture, contributing, all", "all")
  .option("-a, --audience <audience>", "Target audience: all, backend, frontend, sre", "all")
  .option("-o, --output <dir>", "Output directory")
  .option("--format <format>", "Output format: markdown, html, pdf", "markdown")
  .option(
    "-m, --max-files <number>",
    "Maximum files and directories to scan",
    parsePositiveCount,
    DEFAULT_MAX_FILES
  )
  .option("--model <model>", "Override the selected agent's model")
  .option(
    "--agent <provider>",
    "Agent: copilot (default), codex, claude-code, command",
    parseAgentProvider
  )
  .option(
    "--agent-executable <path>",
    "Absolute native launcher for Codex or Claude Code (no shell shims)"
  )
  .option("--agent-command <executable>", "Trusted local executable for --agent command")
  .option(
    "--agent-arg <arg>",
    "Argument for --agent command (repeatable; use = for flags)",
    accumulateHostProvider,
    []
  )
  .option("--no-clone", "Use a local directory path instead of cloning")
  .option("--keep-temp", "Keep temporary clone directory")
  .option("--json-only", "Only generate repo_facts.json, skip markdown docs")
  .option("--stats", "Show detailed statistics after generation")
  .option("-v, --verbose", "Show detailed progress including tool calls")
  .option(
    "-q, --quiet",
    "Suppress banner, progress, and file tree; print only the output path (for scripting/CI)"
  )
  .option("-i, --interactive", "Start interactive Q&A mode after generation")
  .option("--transcript", "Save interactive session transcript to TRANSCRIPT.md")
  .option("-c, --compare <ref>", "Compare with another git ref (tag, branch, commit)")
  .option("--create-issues", "Create GitHub issues from FIRST_TASKS.md")
  .option("--dry-run", "Preview issues without creating (use with --create-issues)")
  .option("-s, --style <style>", "Output style: corporate, startup, oss, academic, minimal")
  .option(
    "--render-diagrams [format]",
    "Render diagrams.mmd to SVG/PNG (requires mermaid-cli)",
    "svg"
  )
  .option("--fast", "Fast mode: inline key files, skip tools, much faster (~15-30s)")
  .option("--no-ai", "Offline deterministic mode: build the onboarding kit without calling an LLM")
  .option(
    "--agent-instructions [target]",
    "Emit coding-agent context: agents (AGENTS.md), copilot, claude (CLAUDE.md), both, or all"
  )
  .option(
    "--repo-prompts <path>",
    "Path to custom prompts file (default: .bootcamp-prompts.md in target repo)"
  )
  .option(
    "--full-clone",
    "Perform a full clone instead of shallow clone (slower but includes full history)"
  )
  .option("--no-cache", "Skip reading/writing analysis cache")
  .option("--exclude <globs...>", "Extra glob patterns to skip during the file scan (repeatable)")
  .option(
    "--subdir <path>",
    "Restrict analysis to a sub-path of the repository (e.g. a monorepo package)"
  )
  .option("--auth", "Allow Git credentials, SSH keys, and provider tokens for private repos")
  .option(
    "--host-provider <spec>",
    "Map a self-hosted Git host to a provider, e.g. git.example.com=github (repeatable)",
    accumulateHostProvider,
    []
  )
  .option("-w, --watch", "Watch mode: re-run analysis when target repo gets new commits")
  .option(
    "--watch-interval <seconds>",
    "Polling interval for watch mode in whole seconds (1–2147483)",
    (value: string) => {
      // Node clamps delays above the signed 32-bit millisecond limit to 1 ms.
      const seconds = Number(value);
      if (!/^\d+$/.test(value) || seconds < 1 || seconds > 2_147_483) {
        throw new InvalidArgumentError("Expected a whole number of seconds from 1 to 2147483.");
      }
      return seconds;
    },
    30
  )
  .option("--watch-force", "Allow destructive git reset --hard fallback in watch mode")
  .action(async (repoUrl: string, rawOpts, command: Command) => {
    const opts = getActionOptions<MainActionOptions>(rawOpts as Command | MainActionOptions);
    const options: BootcampOptions = {
      branch: opts.branch || "",
      focus: opts.focus as BootcampOptions["focus"],
      audience: opts.audience as BootcampOptions["audience"],
      output: opts.output || "",
      format: (opts.format || "markdown") as OutputFormat,
      maxFiles: opts.maxFiles ?? DEFAULT_MAX_FILES,
      noClone: isNegativeOptionEnabled(opts, "noClone", "clone"),
      verbose: opts.verbose || false,
      quiet: opts.quiet || false,
      model: opts.model,
      ...(opts.agent ? { agent: opts.agent } : {}),
      ...(opts.agentCommand !== undefined ? { agentCommand: opts.agentCommand } : {}),
      ...(opts.agentExecutable !== undefined ? { agentExecutable: opts.agentExecutable } : {}),
      ...(opts.agentArg?.length ? { agentArgs: opts.agentArg } : {}),
      keepTemp: opts.keepTemp || false,
      jsonOnly: opts.jsonOnly || false,
      stats: opts.stats || false,
      fast: opts.fast || false,
      noAi: isNegativeOptionEnabled(opts, "noAi", "ai"),
      interactive: opts.interactive || false,
      transcript: opts.transcript || false,
      compare: opts.compare,
      createIssues: opts.createIssues || false,
      dryRun: opts.dryRun || false,
      style: opts.style as StylePack | undefined,
      renderDiagrams: getOptionSource(command, "renderDiagrams") === "cli",
      diagramFormat: (opts.renderDiagrams === true
        ? "svg"
        : opts.renderDiagrams) as BootcampOptions["diagramFormat"],
      fullClone: opts.fullClone || false,
      noCache: isNegativeOptionEnabled(opts, "noCache", "cache"),
      watch: opts.watch || false,
      watchInterval: opts.watchInterval ?? 30,
      watchForce: opts.watchForce || false,
      repoPrompts: opts.repoPrompts,
      exclude: opts.exclude,
      subdir: opts.subdir,
      ...(opts.auth ? { auth: true } : {}),
      ...(opts.hostProvider ? { customHosts: getReportCustomHosts(opts) } : {}),
      optionSource: {
        focus: getOptionSource(command, "focus"),
        audience: getOptionSource(command, "audience"),
        style: getOptionSource(command, "style"),
        model: getOptionSource(command, "model"),
        maxFiles: getOptionSource(command, "maxFiles"),
      },
    };

    if (options.quiet && options.verbose) {
      console.error(chalk.red("--quiet and --verbose are mutually exclusive."));
      process.exit(1);
    }

    if (options.noAi && options.interactive) {
      console.error(chalk.red("--no-ai cannot be used with --interactive."));
      process.exit(1);
    }

    if (!["onboarding", "architecture", "contributing", "all"].includes(options.focus)) {
      console.error(chalk.red(`Invalid focus: ${options.focus}`));
      process.exit(1);
    }

    if (!["all", "backend", "frontend", "sre"].includes(options.audience)) {
      console.error(chalk.red(`Invalid audience: ${options.audience}`));
      process.exit(1);
    }

    if (options.style && !STYLE_PACK_NAMES.includes(options.style)) {
      console.error(
        chalk.red(`Invalid style: ${options.style}. Use: ${STYLE_PACK_NAMES.join(", ")}`)
      );
      process.exit(1);
    }

    try {
      validateAgentSelection(options);
      options.format = resolveOutputFormat(options.format);
      if (getOptionSource(command, "agentInstructions") === "cli") {
        options.agentInstructions = parseAgentInstructionsTarget(opts.agentInstructions);
      }
    } catch (error: unknown) {
      console.error(chalk.red((error as Error).message));
      process.exit(1);
    }

    await runMainCommand(repoUrl, options);
  });

program
  .command("ask <repo-url> [question]")
  .description(
    "Ask one question and print the answer, or start interactive Q&A mode (supports local paths with --no-clone)"
  )
  .option("-b, --branch <branch>", "Branch to analyze")
  .option("--no-clone", "Use a local directory path instead of cloning")
  .option("--auth", "Allow Git credentials, SSH keys, and provider tokens for private repos")
  .option(
    "--host-provider <spec>",
    "Map a self-hosted Git host to a provider, e.g. git.example.com=github (repeatable)",
    accumulateHostProvider,
    []
  )
  .option("--model <model>", "Override the selected agent's model")
  .option(
    "--agent <provider>",
    "Agent: copilot (default), codex, claude-code, command",
    parseAgentProvider
  )
  .option(
    "--agent-executable <path>",
    "Absolute native launcher for Codex or Claude Code (no shell shims)"
  )
  .option("--agent-command <executable>", "Trusted local executable for --agent command")
  .option(
    "--agent-arg <arg>",
    "Argument for --agent command (repeatable; use = for flags)",
    accumulateHostProvider,
    []
  )
  .option(
    "-q, --question <text>",
    "Ask a single question non-interactively and print the answer to stdout"
  )
  .option("-v, --verbose", "Show detailed output")
  .action(async (repoUrl: string, question: string | undefined, _rawOpts, command: Command) => {
    const opts = command.optsWithGlobals() as AskActionOptions;
    const customHosts = getReportCustomHosts(opts);
    validateAgentSelection({
      agent: opts.agent,
      agentCommand: opts.agentCommand,
      agentExecutable: opts.agentExecutable,
      agentArgs: opts.agentArg,
    });
    await runAskCommand(repoUrl, {
      branch: opts.branch,
      model: opts.model,
      ...(opts.agent ? { agent: opts.agent } : {}),
      ...(opts.agentCommand !== undefined ? { agentCommand: opts.agentCommand } : {}),
      ...(opts.agentExecutable !== undefined ? { agentExecutable: opts.agentExecutable } : {}),
      ...(opts.agentArg?.length ? { agentArgs: opts.agentArg } : {}),
      noClone: isNegativeOptionEnabled(opts, "noClone", "clone"),
      ...(opts.auth ? { auth: true } : {}),
      ...(customHosts ? { customHosts } : {}),
      verbose: opts.verbose,
      // Positional wins over the -q/--question flag when both are given.
      question: question ?? opts.question,
    });
  });

program
  .command("diff <repo-pr>")
  .description("Generate onboarding diff for a GitHub PR")
  .option("-o, --output <dir>", "Output directory")
  .option("--format <format>", "Output format: markdown, html, pdf")
  .option(
    "--full-clone",
    "Perform a full clone instead of shallow clone (slower but includes full history)"
  )
  .option("--keep-temp", "Keep temporary clone directory")
  .option("-v, --verbose", "Show detailed output")
  .action(async (repoPr: string, _rawOpts, command: Command) => {
    const opts = command.optsWithGlobals() as DiffActionOptions;
    await runPullRequestDiff(repoPr, {
      output: opts.output,
      format: command.getOptionValueSourceWithGlobals("format") === "cli" ? opts.format : undefined,
      fullClone: opts.fullClone ?? false,
      keepTemp: opts.keepTemp ?? false,
      verbose: opts.verbose ?? false,
    });
  });

program
  .command("publish <repo-path> <kit-dir>")
  .description("Preview or publish a generated onboarding kit into a local checkout")
  .option("--apply", "Copy generated files and commit them on a new branch")
  .option("--create-pr", "Push the branch and open a GitHub pull request (implies --apply)")
  .option("--dest <dir>", "Relative subdirectory in the repository to write files into")
  .option("--branch <branch>", "Branch name to create")
  .option("--base <branch>", "Base branch for the pull request")
  .option("--title <title>", "Commit and pull-request title")
  .option("--body <body>", "Pull-request body")
  .option("-v, --verbose", "Show detailed output")
  .action(async (repoPath: string, kitDir: string, rawOpts) => {
    const opts = getActionOptions<PublishActionOptions>(rawOpts as Command | PublishActionOptions);
    await runPublishCommand(repoPath, kitDir, {
      apply: opts.apply || false,
      createPr: opts.createPr || false,
      ...(opts.dest ? { dest: opts.dest } : {}),
      branch: opts.branch || getCliFlagValue(["--branch"]),
      base: opts.base,
      title: opts.title,
      body: opts.body,
      verbose: opts.verbose || false,
    });
  });

program
  .command("web")
  .alias("serve")
  .description("Start local web demo server")
  .option(
    "--agent <provider>",
    "Server-selected agent: copilot, codex, claude-code",
    parseAgentProvider
  )
  .option("-p, --port <port>", "Port to listen on", parsePort, 3000)
  .option(
    "--host <addr>",
    "Address to bind (default: 127.0.0.1; use 0.0.0.0 to expose on your network)"
  )
  .option(
    "--reuse-checkout",
    "Reuse one temporary checkout across follow-up questions per job instead of re-cloning on each question"
  )
  .action((_rawOpts, command: Command) => {
    const opts = command.optsWithGlobals() as WebActionOptions;
    const port = opts.port ?? 3000;
    if (
      opts.agent === "command" ||
      opts.agentCommand !== undefined ||
      opts.agentArg?.length ||
      opts.agentExecutable !== undefined
    ) {
      throw new Error(
        "The web server accepts only built-in agents on PATH, not custom executables or arguments"
      );
    }
    if (opts.reuseCheckout || opts.agent) {
      startServer(port, opts.host, {
        ...(opts.reuseCheckout ? { reuseAskCheckout: true } : {}),
        ...(opts.agent ? { agent: opts.agent } : {}),
      });
    } else {
      startServer(port, opts.host);
    }
  });

program
  .command("mcp")
  .description(
    "Start a local stdio MCP server exposing deterministic repository onboarding tools to coding agents"
  )
  .option(
    "--repo <dir>",
    "Default local repository root (also restricts tool path arguments to this directory)"
  )
  .action(async (rawOpts) => {
    const opts = getActionOptions<{ repo?: string }>(rawOpts as Command | { repo?: string });
    await startMcpServer({ ...(opts.repo ? { defaultRepo: opts.repo } : {}) });
  });

program
  .command("docs <repo-url>")
  .description("Analyze repo documentation for staleness and mismatches (supports local paths)")
  .option("--check", "Exit with code 1 if docs are stale (for CI)")
  .option("--fix", "Auto-fix stale documentation sections in a local checkout")
  .option("-b, --branch <branch>", "Branch to analyze", "")
  .option("--subdir <path>", "Inspect documentation only in this repository directory")
  .option("--auth", "Allow Git credentials, SSH keys, and provider tokens for private repos")
  .option(
    "--host-provider <spec>",
    "Map a self-hosted Git host to a provider, e.g. git.example.com=github (repeatable)",
    accumulateHostProvider,
    []
  )
  .option("-v, --verbose", "Show detailed output")
  .action(async (repoUrl: string, _rawOpts, command: Command) => {
    const opts = command.optsWithGlobals() as DocsActionOptions;
    const auth = getReportAuth(opts);
    const customHosts = getReportCustomHosts(opts);
    await runDocsCommand(repoUrl, {
      check: opts.check,
      fix: opts.fix,
      branch: opts.branch,
      ...(opts.subdir ? { subdir: opts.subdir } : {}),
      ...(auth ? { auth: true } : {}),
      ...(customHosts ? { customHosts } : {}),
      verbose: opts.verbose ?? false,
    });
  });

registerScanCommand({
  name: "scan",
  description:
    "Scan a repository once and report a combined health + metrics + security dashboard, gated on the lowest of the three scores (supports local paths)",
  checkHelp:
    "Fail on a partial scan, below --min-score, or beyond --max-regression with --baseline (for CI)",
  minScoreHelp:
    "Minimum passing score for --check, applied to the lowest of the three scores (0-100)",
  jsonHelp: "Output the combined report (all three analyses plus a score summary) as JSON",
  run: runScanCommand,
});

registerScanCommand({
  name: "health",
  description:
    "Score a repository's onboarding-readiness: docs, community, quality, and automation (supports local paths)",
  checkHelp:
    "Exit with code 1 if the scan is partial or the health score is below --min-score (for CI)",
  minScoreHelp: "Minimum passing score for --check (0-100)",
  jsonHelp: "Output the health report as JSON for machine consumption",
  run: runHealthCommand,
});

registerScanCommand({
  name: "metrics",
  description:
    "Report deterministic codebase metrics: languages, size, hotspots, and an approachability score (supports local paths)",
  checkHelp:
    "Exit with code 1 if the scan is partial or the approachability score is below --min-score (for CI)",
  minScoreHelp: "Minimum passing approachability score for --check (0-100)",
  jsonHelp: "Output the metrics report as JSON for machine consumption",
  run: runMetricsCommand,
});

registerScanCommand({
  name: "security",
  description:
    "Run deterministic security pattern analysis: findings, protections, and a 0-100 score (supports local paths)",
  checkHelp:
    "Exit with code 1 if the scan is partial or the security score is below --min-score (for CI)",
  minScoreHelp: "Minimum passing security score for --check (0-100)",
  jsonHelp: "Output the security report as JSON for machine consumption",
  run: runSecurityCommand,
});

program
  .command("deps <repo-url>")
  .description(
    "Report a repository's dependencies grouped by category and ecosystem (npm, Cargo, pip/Poetry, Go, .NET, Maven/Gradle) without invoking the LLM (supports local paths)"
  )
  .option("-b, --branch <branch>", "Branch to analyze", "")
  .option("--subdir <path>", "Inspect dependencies only in this repository directory")
  .option(
    "--exclude <globs...>",
    "Extra glob patterns to skip when discovering nested dependency manifests (repeatable)"
  )
  .option("--auth", "Allow Git credentials, SSH keys, and provider tokens for private repos")
  .option(
    "--host-provider <spec>",
    "Map a self-hosted Git host to a provider, e.g. git.example.com=github (repeatable)",
    accumulateHostProvider,
    []
  )
  .option("--json", "Output the dependency analysis as JSON for machine consumption")
  .option("--diagram", "Print the Mermaid dependency graph instead of the human-readable report")
  .option("--keep-temp", "Keep temporary clone directory")
  .option("-v, --verbose", "Show detailed output")
  .action(async (repoUrl: string, rawOpts) => {
    const opts = getActionOptions<DepsActionOptions>(rawOpts as Command | DepsActionOptions);
    const subdir = getReportSubdir(opts);
    const exclude = getReportExclude(opts);
    const auth = getReportAuth(opts);
    const customHosts = getReportCustomHosts(opts);
    // `-b/--branch` collides with the root command's option, which can capture
    // it before the subcommand does — fall back to the raw argv (same approach
    // as the scan-based report commands).
    await runDepsCommand(repoUrl, {
      branch: opts.branch || getCliFlagValue(["--branch", "-b"]) || "",
      ...(subdir ? { subdir } : {}),
      ...(exclude ? { exclude } : {}),
      ...(auth ? { auth: true } : {}),
      ...(customHosts ? { customHosts } : {}),
      json: opts.json || false,
      diagram: opts.diagram || false,
      keepTemp: opts.keepTemp || hasCliFlag(["--keep-temp"]),
      verbose: opts.verbose || hasCliFlag(["--verbose", "-v"]),
    });
  });

program
  .command("radar <repo-url>")
  .description(
    "Map a repository's tech stack onto a modern/stable/legacy/risky radar and score its onboarding risk (supports local paths)"
  )
  .option("-b, --branch <branch>", "Branch to analyze", "")
  .option("--subdir <path>", "Restrict analysis to a sub-path of the repository")
  .option("--exclude <globs...>", "Extra glob patterns to skip during the file scan (repeatable)")
  .option("--auth", "Allow Git credentials, SSH keys, and provider tokens for private repos")
  .option(
    "--host-provider <spec>",
    "Map a self-hosted Git host to a provider, e.g. git.example.com=github (repeatable)",
    accumulateHostProvider,
    []
  )
  .option(
    "--check",
    "Exit with code 1 if the scan is partial or the onboarding-risk score exceeds --max-risk (for CI)"
  )
  .option(
    "--max-risk <score>",
    "Maximum acceptable onboarding-risk score for --check (integer 0-100)",
    (value: string) => {
      const score = Number(value);
      if (!/^\d+$/.test(value) || score > 100) {
        throw new InvalidArgumentError("Expected a whole number from 0 to 100.");
      }
      return score;
    },
    50
  )
  .option("--json", "Output the radar report as JSON for machine consumption")
  .option("-m, --max-files <number>", "Maximum files and directories to scan", parsePositiveCount)
  .option("--keep-temp", "Keep temporary clone directory")
  .option("-v, --verbose", "Show detailed output")
  .action(async (repoUrl: string, rawOpts) => {
    const opts = getActionOptions<RadarActionOptions>(rawOpts as Command | RadarActionOptions);
    // `-b/--branch` can be captured by the root command; keep its existing fallback.
    const branch = opts.branch || getCliFlagValue(["--branch", "-b"]) || "";
    const subdir = getReportSubdir(opts);
    const exclude = getReportExclude(opts);
    const auth = getReportAuth(opts);
    const customHosts = getReportCustomHosts(opts);
    await runRadarCommand(repoUrl, {
      branch,
      ...(subdir ? { subdir } : {}),
      ...(exclude ? { exclude } : {}),
      ...(auth ? { auth: true } : {}),
      ...(customHosts ? { customHosts } : {}),
      check: opts.check || false,
      maxRisk: opts.maxRisk,
      json: opts.json || false,
      maxFiles: getReportMaxFiles(opts),
      keepTemp: opts.keepTemp || false,
      verbose: opts.verbose || false,
    });
  });

program
  .command("impact <repo-url> [file]")
  .description(
    'Map change impact ("blast radius") from the import graph: the files, tests, and docs a change would affect (supports local paths)'
  )
  .option("-b, --branch <branch>", "Branch to analyze", "")
  .option("--subdir <path>", "Restrict analysis to a sub-path of the repository")
  .option("--exclude <globs...>", "Extra glob patterns to skip during the file scan (repeatable)")
  .option("--auth", "Allow Git credentials, SSH keys, and provider tokens for private repos")
  .option(
    "--host-provider <spec>",
    "Map a self-hosted Git host to a provider, e.g. git.example.com=github (repeatable)",
    accumulateHostProvider,
    []
  )
  .option("--json", "Output the impact analysis as JSON for machine consumption")
  .option(
    "--top <number>",
    "How many key files to analyze when no <file> is given",
    parsePositiveCount,
    10
  )
  .option("-m, --max-files <number>", "Maximum files and directories to scan", parsePositiveCount)
  .option("--keep-temp", "Keep temporary clone directory")
  .option("-v, --verbose", "Show detailed output")
  .action(async (repoUrl: string, file: string | undefined, rawOpts) => {
    const opts = getActionOptions<ImpactActionOptions>(rawOpts as Command | ImpactActionOptions);
    // `-b/--branch` can be captured by the root command; keep its existing fallback.
    const branch = opts.branch || getCliFlagValue(["--branch", "-b"]) || "";
    const subdir = getReportSubdir(opts);
    const exclude = getReportExclude(opts);
    const auth = getReportAuth(opts);
    const customHosts = getReportCustomHosts(opts);
    await runImpactCommand(repoUrl, file, {
      branch,
      ...(subdir ? { subdir } : {}),
      ...(exclude ? { exclude } : {}),
      ...(auth ? { auth: true } : {}),
      ...(customHosts ? { customHosts } : {}),
      json: opts.json || false,
      top: opts.top,
      maxFiles: getReportMaxFiles(opts),
      keepTemp: opts.keepTemp || false,
      verbose: opts.verbose || false,
    });
  });

program
  .command("coupling <repo-url>")
  .description(
    "Rank modules by import coupling: the load-bearing core (most depended-upon), orchestrator hubs, and possibly-orphaned modules (supports local paths)"
  )
  .option("-b, --branch <branch>", "Branch to analyze", "")
  .option("--subdir <path>", "Restrict analysis to a sub-path of the repository")
  .option("--exclude <globs...>", "Extra glob patterns to skip during the file scan (repeatable)")
  .option("--auth", "Allow Git credentials, SSH keys, and provider tokens for private repos")
  .option(
    "--host-provider <spec>",
    "Map a self-hosted Git host to a provider, e.g. git.example.com=github (repeatable)",
    accumulateHostProvider,
    []
  )
  .option("--json", "Output the coupling map as JSON for machine consumption")
  .option("--top <number>", "How many entries to show per section", parsePositiveCount, 12)
  .option("-m, --max-files <number>", "Maximum files and directories to scan", parsePositiveCount)
  .option("--keep-temp", "Keep temporary clone directory")
  .option("-v, --verbose", "Show detailed output")
  .action(async (repoUrl: string, rawOpts) => {
    const opts = getActionOptions<CouplingActionOptions>(
      rawOpts as Command | CouplingActionOptions
    );
    // `-b/--branch` can be captured by the root command; keep its existing fallback.
    const branch = opts.branch || getCliFlagValue(["--branch", "-b"]) || "";
    const subdir = getReportSubdir(opts);
    const exclude = getReportExclude(opts);
    const auth = getReportAuth(opts);
    const customHosts = getReportCustomHosts(opts);
    await runCouplingCommand(repoUrl, {
      branch,
      ...(subdir ? { subdir } : {}),
      ...(exclude ? { exclude } : {}),
      ...(auth ? { auth: true } : {}),
      ...(customHosts ? { customHosts } : {}),
      json: opts.json || false,
      top: opts.top,
      maxFiles: getReportMaxFiles(opts),
      keepTemp: opts.keepTemp || false,
      verbose: opts.verbose || false,
    });
  });

program
  .command("cycles <repo-url>")
  .description(
    "Detect circular import dependencies (strongly-connected import groups) in the codebase (supports local paths)"
  )
  .option("-b, --branch <branch>", "Branch to analyze", "")
  .option("--subdir <path>", "Restrict analysis to a sub-path of the repository")
  .option("--exclude <globs...>", "Extra glob patterns to skip during the file scan (repeatable)")
  .option("--auth", "Allow Git credentials, SSH keys, and provider tokens for private repos")
  .option(
    "--host-provider <spec>",
    "Map a self-hosted Git host to a provider, e.g. git.example.com=github (repeatable)",
    accumulateHostProvider,
    []
  )
  .option("--json", "Output the cycle report as JSON for machine consumption")
  .option(
    "--check",
    "Exit 1 if cycles exceed --max-cycles or the scan exceeds --max-files (for CI)"
  )
  .option(
    "--max-cycles <number>",
    "Maximum acceptable number of cycles for --check",
    (value: string) => {
      const limit = Number(value);
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(limit)) {
        throw new InvalidArgumentError("Expected a nonnegative safe integer.");
      }
      return limit;
    },
    0
  )
  .option("-m, --max-files <number>", "Maximum files and directories to scan", parsePositiveCount)
  .option("--keep-temp", "Keep temporary clone directory")
  .option("-v, --verbose", "Show detailed output")
  .action(async (repoUrl: string, rawOpts) => {
    const opts = getActionOptions<CyclesActionOptions>(rawOpts as Command | CyclesActionOptions);
    // `-b/--branch` can be captured by the root command; keep its existing fallback.
    const branch = opts.branch || getCliFlagValue(["--branch", "-b"]) || "";
    const subdir = getReportSubdir(opts);
    const exclude = getReportExclude(opts);
    const auth = getReportAuth(opts);
    const customHosts = getReportCustomHosts(opts);
    await runCyclesCommand(repoUrl, {
      branch,
      ...(subdir ? { subdir } : {}),
      ...(exclude ? { exclude } : {}),
      ...(auth ? { auth: true } : {}),
      ...(customHosts ? { customHosts } : {}),
      json: opts.json || false,
      check: opts.check || false,
      maxCycles: opts.maxCycles,
      maxFiles: getReportMaxFiles(opts),
      keepTemp: opts.keepTemp || false,
      verbose: opts.verbose || false,
    });
  });

program
  .command("owners <repo-url>")
  .description(
    'Answer "who do I ask?": parse CODEOWNERS, map owners to each top-level area, and list maintainers + top committers (supports local paths)'
  )
  .option("-b, --branch <branch>", "Branch to analyze", "")
  .option("--subdir <path>", "Restrict analysis to a sub-path of the repository")
  .option("--exclude <globs...>", "Extra glob patterns to skip during the file scan (repeatable)")
  .option("--auth", "Allow Git credentials, SSH keys, and provider tokens for private repos")
  .option(
    "--host-provider <spec>",
    "Map a self-hosted Git host to a provider, e.g. git.example.com=github (repeatable)",
    accumulateHostProvider,
    []
  )
  .option("--json", "Output the ownership map as JSON for machine consumption")
  .option("-m, --max-files <number>", "Maximum files and directories to scan", parsePositiveCount)
  .option("--keep-temp", "Keep temporary clone directory")
  .option("-v, --verbose", "Show detailed output")
  .action(async (repoUrl: string, rawOpts) => {
    const opts = getActionOptions<OwnersActionOptions>(rawOpts as Command | OwnersActionOptions);
    const branch = opts.branch || getCliFlagValue(["--branch", "-b"]) || "";
    const subdir = getReportSubdir(opts);
    const exclude = getReportExclude(opts);
    const auth = getReportAuth(opts);
    const customHosts = getReportCustomHosts(opts);
    await runOwnersCommand(repoUrl, {
      branch,
      ...(subdir ? { subdir } : {}),
      ...(exclude ? { exclude } : {}),
      ...(auth ? { auth: true } : {}),
      ...(customHosts ? { customHosts } : {}),
      json: opts.json || false,
      maxFiles: getReportMaxFiles(opts),
      keepTemp: opts.keepTemp || false,
      verbose: opts.verbose || false,
    });
  });

program
  .command("tasks <repo-url>")
  .description(
    'Answer "what can I run?": discover commands from package.json, Makefile, justfile, Taskfile, docker-compose, pyproject, composer, qualifying Cargo manifests & Go modules (supports local paths)'
  )
  .option("-b, --branch <branch>", "Branch to analyze", "")
  .option("--subdir <path>", "Discover tasks in a repository directory")
  .option("--auth", "Allow Git credentials, SSH keys, and provider tokens for private repos")
  .option(
    "--host-provider <spec>",
    "Map a self-hosted Git host to a provider, e.g. git.example.com=github (repeatable)",
    accumulateHostProvider,
    []
  )
  .option("--json", "Output the discovered tasks as JSON for machine consumption")
  .option(
    "-c, --category <category>",
    "Only show tasks in this category (install, build, test, lint, dev, run, release, other)"
  )
  .option("--session", "Save and resume an opt-in first-session checklist")
  .option("--done <step>", "Mark a numbered session step complete")
  .option("--restart-session", "Replace saved session progress after task definitions change")
  .option("--keep-temp", "Keep temporary clone directory")
  .option("-v, --verbose", "Show detailed output")
  .action(async (repoUrl: string, _rawOpts, command: Command) => {
    // Commander owns repeated-option precedence and distinguishes required
    // values from flags, including options captured by the parent command.
    const opts = command.optsWithGlobals() as TasksActionOptions;
    const auth = getReportAuth(opts);
    const customHosts = getReportCustomHosts(opts);
    await runTasksCommand(repoUrl, {
      branch: opts.branch ?? "",
      subdir: opts.subdir,
      ...(auth ? { auth: true } : {}),
      ...(customHosts ? { customHosts } : {}),
      json: opts.json ?? false,
      category: opts.category,
      session: opts.session ?? false,
      done: opts.done,
      restartSession: opts.restartSession ?? false,
      keepTemp: opts.keepTemp ?? false,
      verbose: opts.verbose ?? false,
    });
  });

program
  .command("init")
  .description("Scaffold a .bootcamprc.json config file in the current directory")
  .option("--force", "Overwrite an existing config file")
  .option("--print", "Print the config to stdout instead of writing a file")
  .option("--path <file>", "Path to write the config file", ".bootcamprc.json")
  .option("-s, --style <style>", "Preset a style pack: corporate, startup, oss, academic, minimal")
  .action(async (rawOpts) => {
    const opts = getActionOptions<InitActionOptions>(rawOpts as Command | InitActionOptions);
    await runInitCommand({
      force: opts.force || false,
      print: opts.print || false,
      path: opts.path,
      style: opts.style || getCliFlagValue(["--style", "-s"]),
    });
  });

program
  .command("preflight <repo-url>")
  .description(
    "Check your machine against the target repo's declared toolchain — Node, package manager, Python, Go (supports local paths)"
  )
  .option("-b, --branch <branch>", "Branch to analyze", "")
  .option("--check", "Exit with code 1 if any declared tool is missing or mismatched (for CI)")
  .option("--subdir <path>", "Inspect toolchain declarations only in this repository directory")
  .option("--auth", "Allow Git credentials, SSH keys, and provider tokens for private repos")
  .option(
    "--host-provider <spec>",
    "Map a self-hosted Git host to a provider, e.g. git.example.com=github (repeatable)",
    accumulateHostProvider,
    []
  )
  .option("--json", "Output the preflight report as JSON for machine consumption")
  .option("--keep-temp", "Keep temporary clone directory")
  .option("-v, --verbose", "Show detailed output")
  .action(async (repoUrl: string, rawOpts) => {
    const opts = getActionOptions<PreflightActionOptions>(
      rawOpts as Command | PreflightActionOptions
    );
    const auth = getReportAuth(opts);
    const customHosts = getReportCustomHosts(opts);
    await runPreflightCommand(repoUrl, {
      subdir: opts.subdir ?? program.opts<MainActionOptions>().subdir,
      branch: opts.branch || getCliFlagValue(["--branch", "-b"]) || "",
      ...(auth ? { auth: true } : {}),
      ...(customHosts ? { customHosts } : {}),
      check: opts.check || false,
      json: opts.json || false,
      keepTemp: opts.keepTemp || hasCliFlag(["--keep-temp"]),
      verbose: opts.verbose || hasCliFlag(["--verbose", "-v"]),
    });
  });

program
  .command("doctor")
  .description("Diagnose your environment for running bootcamp (Node, git, gh, auth, cache)")
  .option("--json", "Output diagnostics as JSON for machine consumption")
  .action(async (rawOpts) => {
    const opts = getActionOptions<DoctorActionOptions>(rawOpts as Command | DoctorActionOptions);
    await runDoctor({ json: opts.json });
  });

program
  .command("styles")
  .alias("style")
  .description("List the built-in style packs and the doc sections each one enables")
  .option("--json", "Output the style packs as JSON for machine consumption")
  .action((rawOpts) => {
    const opts = getActionOptions<StylesActionOptions>(rawOpts as Command | StylesActionOptions);
    runStylesCommand({ json: opts.json });
  });

program
  .command("completion <shell>")
  .description("Print a shell completion script (bash, zsh, or fish)")
  .action((shell: string) => {
    runCompletionCommand(program, { shell });
  });

const cacheCommand = program.command("cache").description("Manage the analysis cache");

cacheCommand
  .command("prune")
  .description("Remove cache entries older than a given age")
  .option(
    "--max-age <days>",
    "Maximum age in days (nonnegative; fractions allowed)",
    (value) => {
      const input = value.trim();
      const decimal = /^\+?(\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.exec(input);
      const days = Number(input);
      if (
        !decimal ||
        !Number.isFinite(days * MS_PER_DAY) ||
        // A positive age that underflows to zero must not become a full prune.
        (days === 0 && /[1-9]/.test(decimal[1]))
      ) {
        throw new InvalidArgumentError("Expected a finite, nonnegative number of days.");
      }
      return days;
    },
    7
  )
  .action(async (rawOpts) => {
    const opts = getActionOptions<CachePruneActionOptions>(
      rawOpts as Command | CachePruneActionOptions
    );
    const days = opts.maxAge ?? 7;
    const maxAgeMs = days * MS_PER_DAY;
    console.log(chalk.dim(`Pruning cache entries older than ${days} day(s)...`));
    const pruned = await pruneCache(maxAgeMs);
    console.log(chalk.green(`Pruned ${pruned} cache file(s) from ${getCacheDir()}`));
  });

cacheCommand
  .command("clear")
  .description("Remove all cache entries")
  .action(async () => {
    const cleared = await clearCache();
    console.log(chalk.green(`Cleared ${cleared} cache file(s) from ${getCacheDir()}`));
  });

cacheCommand
  .command("list")
  .alias("ls")
  .description("List cache entries with repo, phase, age, and size")
  .option("--json", "Output as JSON for machine consumption")
  .action(async (rawOpts) => {
    const opts = getActionOptions<CacheListActionOptions>(
      rawOpts as Command | CacheListActionOptions
    );
    await runCacheList({ json: opts.json });
  });

const isCliEntry = (() => {
  if (!process.argv[1]) return false;
  try {
    // npm installs the executable as a symlink. Node resolves import.meta.url
    // to the real file, so compare it against the canonical entry path too.
    return import.meta.url === pathToFileURL(realpathSync(resolve(process.argv[1]))).href;
  } catch {
    // Importing the program from a runner with a synthetic argv must stay inert.
    return false;
  }
})();

if (isCliEntry) {
  program
    .parseAsync(expandCollidingShortOptions(process.argv.slice(2), program), { from: "user" })
    .catch((error: unknown) => {
      // Commands report the failures they expect. Anything else still gets one
      // readable line; the stack is only useful when debugging bootcamp itself.
      console.error(chalk.red(getErrorMessage(error)));
      if (process.env.DEBUG) console.error(error);
      process.exit(1);
    });
}

export { program };
