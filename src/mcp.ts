/**
 * Local MCP (Model Context Protocol) Stdio Server
 *
 * Exposes Repo Bootcamp's deterministic onboarding analyzers and cached/synthesized
 * repo facts over newline-delimited JSON-RPC 2.0 on stdio so coding agents
 * (Copilot, VS Code, Claude Code, etc.) can query onboarding context directly.
 */

import { realpath, stat } from "fs/promises";
import { createInterface } from "readline";
import type { Readable, Writable } from "stream";
import pkg from "../package.json" with { type: "json" };

import { generateAgentInstructions } from "./agent-instructions.js";
import { readCache } from "./cache.js";
import {
  createFactsCacheGenerationOptions,
  withCheckedPaths,
} from "./services/analysis-orchestration.js";
import { resolveRunConfiguration } from "./services/config-resolution.js";
import { loadDataConfig } from "./plugins.js";
import { resolveScopedPackageManager } from "./scoped-package-manager.js";
import { ownersForPath, parseCodeowners } from "./commands/owners-command.js";
import { resolveCommandScanScope } from "./commands/_shared.js";
import { detectCyclesInImportGraph, isTestFile, SOURCE_EXT } from "./cycles.js";
import { extractDependencies } from "./deps.js";
import { buildDeterministicRepoFacts } from "./deterministic-facts.js";
import { readContainedFile } from "./fs-safe.js";
import { computeRepoHealth } from "./health.js";
import { analyzeChangeImpact, buildImportGraph, getKeyFilesForImpact } from "./impact.js";
import { getHeadCommitSha, isWorkingTreeDirty } from "./ingest.js";
import { computeCodebaseMetrics } from "./metrics.js";
import { generateTechRadar } from "./radar.js";
import { getRepoNameFromPath, isGitRepo, resolveLocalPath } from "./repo-resolver.js";
import { analyzeSecurityPatterns, getSecurityGrade } from "./security.js";
import { scanRepositoryFiles } from "./services/clone-service.js";
import { discoverTasks, suggestGettingStarted } from "./tasks.js";
import type { BootcampOptions, RepoFacts, RepoInfo } from "./types.js";
import { finiteOr, isPathInsideDir } from "./utils.js";
import { DEFAULT_MAX_FILES } from "./scan-limits.js";

/** MCP protocol revisions this server implements, newest first. */
export const SUPPORTED_PROTOCOL_VERSIONS = ["2025-03-26", "2024-11-05"] as const;
const DEFAULT_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];

/**
 * Pick the protocol version to answer `initialize` with: the client's requested
 * version when this server implements it, otherwise the newest one it does so
 * the client can decide whether to continue.
 */
export function negotiateProtocolVersion(requested: string | undefined): string {
  return requested && (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
    ? requested
    : DEFAULT_PROTOCOL_VERSION;
}
const CODEOWNERS_LOCATIONS = [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"] as const;

export interface McpServerOptions {
  /** Optional default (and allowed root) repository directory. */
  defaultRepo?: string;
  input?: Readable;
  output?: Writable;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
  };
  annotations: {
    readOnlyHint: true;
  };
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

const COMMON_REPO_PROPERTIES = {
  path: {
    type: "string",
    description:
      "Local filesystem path to the repository (defaults to --repo or the current working directory).",
  },
  subdir: {
    type: "string",
    description: "Optional repository-relative package directory to scope the analysis.",
  },
  exclude: {
    type: "array",
    items: { type: "string" },
    description: "Optional extra glob patterns to exclude from scanning.",
  },
  maxFiles: {
    type: "integer",
    minimum: 1,
    maximum: DEFAULT_MAX_FILES,
    description: `Maximum number of files and directories to scan (default ${DEFAULT_MAX_FILES}).`,
  },
};

/** Registered read-only MCP tools exposed by `bootcamp mcp`. */
export const MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "repo_scan",
    description:
      "Run a combined deterministic onboarding scan returning health, codebase metrics, security score, and onboarding risk.",
    inputSchema: { type: "object", properties: { ...COMMON_REPO_PROPERTIES } },
    annotations: { readOnlyHint: true },
  },
  {
    name: "repo_deps",
    description:
      "Extract declared dependencies grouped by category and ecosystem (npm, Cargo, pip/Poetry, Go, .NET/NuGet, Maven/Gradle).",
    inputSchema: {
      type: "object",
      properties: {
        path: COMMON_REPO_PROPERTIES.path,
        subdir: COMMON_REPO_PROPERTIES.subdir,
        exclude: COMMON_REPO_PROPERTIES.exclude,
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "repo_tasks",
    description:
      "Discover runnable repository tasks (install, build, test, lint, dev, run, release) and recommended getting-started commands.",
    inputSchema: {
      type: "object",
      properties: {
        path: COMMON_REPO_PROPERTIES.path,
        subdir: COMMON_REPO_PROPERTIES.subdir,
        category: {
          type: "string",
          description:
            "Optional category filter (install, build, test, lint, dev, run, release, other).",
        },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "repo_impact",
    description:
      "Compute change-impact blast radius (affected files, tests, docs, imports, and importers) for one file or the top key files.",
    inputSchema: {
      type: "object",
      properties: {
        ...COMMON_REPO_PROPERTIES,
        file: {
          type: "string",
          description: "Optional repository-relative path to a source file.",
        },
        top: {
          type: "integer",
          minimum: 1,
          maximum: 50,
          description: "Number of key files to analyze when file is omitted (default 10).",
        },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "repo_coupling",
    description:
      "Rank modules by import coupling (load-bearing core by fan-in, orchestrator hubs by fan-out, and candidate orphan modules).",
    inputSchema: {
      type: "object",
      properties: {
        ...COMMON_REPO_PROPERTIES,
        top: {
          type: "integer",
          minimum: 1,
          maximum: 50,
          description: "Entries to return per section (default 12).",
        },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "repo_cycles",
    description: "Detect circular import dependency groups in the repository.",
    inputSchema: { type: "object", properties: { ...COMMON_REPO_PROPERTIES } },
    annotations: { readOnlyHint: true },
  },
  {
    name: "repo_owners",
    description: "Parse CODEOWNERS and map owners to each top-level directory area.",
    inputSchema: { type: "object", properties: { ...COMMON_REPO_PROPERTIES } },
    annotations: { readOnlyHint: true },
  },
  {
    name: "repo_facts",
    description:
      "Return cached RepoFacts (when available for a clean commit) or synthesize deterministic onboarding facts, optionally with AGENTS.md context.",
    inputSchema: {
      type: "object",
      properties: {
        ...COMMON_REPO_PROPERTIES,
        includeAgentInstructions: {
          type: "boolean",
          description: "When true, also return a generated AGENTS.md string.",
        },
      },
    },
    annotations: { readOnlyHint: true },
  },
];

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value.filter(
    (item): item is string => typeof item === "string" && item.trim() !== ""
  );
  return items.length > 0 ? items : undefined;
}

async function resolveTargetRepo(
  args: Record<string, unknown>,
  defaultRepo?: string
): Promise<{ repoRoot: string; repoInfo: RepoInfo }> {
  const rawPath = asString(args.path) ?? defaultRepo ?? process.cwd();
  const requestedRoot = resolveLocalPath(rawPath);
  const allowedRoot = defaultRepo ? resolveLocalPath(defaultRepo) : undefined;
  const realAllowedRoot = allowedRoot ? await realpath(allowedRoot) : undefined;
  let repoRoot: string;
  try {
    repoRoot =
      requestedRoot === allowedRoot && realAllowedRoot
        ? realAllowedRoot
        : await realpath(requestedRoot);
  } catch (error: unknown) {
    if (
      allowedRoot &&
      realAllowedRoot &&
      !isPathInsideDir(allowedRoot, requestedRoot) &&
      !isPathInsideDir(realAllowedRoot, requestedRoot)
    ) {
      throw new Error(`Path ${JSON.stringify(rawPath)} is outside the configured --repo root.`, {
        cause: error,
      });
    }
    throw error;
  }
  if (
    realAllowedRoot &&
    repoRoot !== realAllowedRoot &&
    !isPathInsideDir(realAllowedRoot, repoRoot)
  ) {
    throw new Error(`Path ${JSON.stringify(rawPath)} is outside the configured --repo root.`);
  }
  const info = await stat(repoRoot);
  if (!info.isDirectory()) {
    throw new Error(`Path is not a directory: ${repoRoot}`);
  }
  const repoName = getRepoNameFromPath(repoRoot);
  const git = await isGitRepo(repoRoot);
  const commitSha =
    git && !(await isWorkingTreeDirty(repoRoot)) ? await getHeadCommitSha(repoRoot) : "";
  const repoInfo: RepoInfo = {
    owner: "local",
    repo: repoName,
    url: `file://${repoRoot}`,
    branch: "local",
    fullName: `local/${repoName}`,
    ...(commitSha ? { commitSha } : {}),
  };
  return { repoRoot, repoInfo };
}

/**
 * Look up facts a previous `bootcamp` generate run cached for this commit.
 *
 * The cache key depends on run configuration, but this read-only tool never
 * executes repository-controlled JS/TS configuration: only data configuration
 * is read, and when an executable config would apply the cache is skipped
 * rather than guessing its identity. Cached facts are the model's answer, so
 * their paths are re-verified against the checkout before they are returned.
 */
async function readCachedFactsForMcp(params: {
  repoRoot: string;
  scanRoot: string;
  repoInfo: RepoInfo;
  scanOpts: { subdir?: string; exclude?: string[] } | undefined;
  subdir: string | undefined;
  exclude: string[] | undefined;
  explicitMaxFiles: number | undefined;
}): Promise<RepoFacts | null> {
  const { repoRoot, scanRoot, repoInfo, scanOpts, explicitMaxFiles } = params;
  if (!repoInfo.commitSha) return null;
  const dataConfig = await loadDataConfig();
  if (dataConfig.skippedExecutable) return null;
  const cacheOptions: BootcampOptions = {
    branch: "",
    focus: "all",
    audience: "all",
    output: "",
    format: "markdown",
    maxFiles: explicitMaxFiles ?? DEFAULT_MAX_FILES,
    noClone: true,
    verbose: false,
    quiet: true,
    fast: false,
    subdir: params.subdir,
    exclude: params.exclude,
    optionSource: {
      focus: "default",
      audience: "default",
      maxFiles: explicitMaxFiles === undefined ? "default" : "cli",
      model: "default",
      style: "default",
    },
  };
  const configuration = await resolveRunConfiguration(cacheOptions, {
    config: dataConfig.config,
  });
  // Scan after configuration so a configured maxFiles default shapes both the
  // inventory and the cache key, exactly as a generate run would.
  const cacheScan = await scanRepositoryFiles(repoRoot, cacheOptions.maxFiles, scanOpts);
  const generationOptions = createFactsCacheGenerationOptions(
    scanRoot,
    cacheScan,
    cacheOptions,
    configuration.styleConfig
  );
  const cached = await readCache(repoInfo.fullName, repoInfo.commitSha, generationOptions);
  return cached ? withCheckedPaths(cached, scanRoot, cacheScan) : null;
}

async function executeMcpTool(
  name: string,
  rawArgs: Record<string, unknown>,
  options: McpServerOptions
): Promise<Record<string, unknown>> {
  const { repoRoot, repoInfo } = await resolveTargetRepo(rawArgs, options.defaultRepo);
  const subdir = asString(rawArgs.subdir);
  const exclude = asStringArray(rawArgs.exclude);
  const maxFiles = Math.min(
    finiteOr(Number(rawArgs.maxFiles), DEFAULT_MAX_FILES, { min: 1 }),
    DEFAULT_MAX_FILES
  );
  const {
    scanRoot,
    subdir: normalizedSubdir,
    exclude: normalizedExclude,
    scanOpts,
  } = await resolveCommandScanScope(repoRoot, {
    subdir,
    exclude,
  });

  switch (name) {
    case "repo_scan": {
      const scan = await scanRepositoryFiles(repoRoot, maxFiles, scanOpts);
      const packageJson = await readContainedFile(scanRoot, "package.json")
        .then((c) => JSON.parse(c) as Record<string, unknown>)
        .catch(() => undefined);
      const health = computeRepoHealth(scan);
      const metrics = computeCodebaseMetrics(scan);
      const security = await analyzeSecurityPatterns(scanRoot, scan.files, packageJson);
      const deps = await extractDependencies(scanRoot, {
        repositoryRoot: repoRoot,
        files: scan.files,
      });
      const radar = generateTechRadar(
        scan.stack,
        scan.files,
        deps,
        security,
        !!scan.readme,
        !!scan.contributing
      );
      return {
        repo: repoInfo.fullName,
        filesScanned: scan.files.length,
        scanTruncated: scan.scanTruncated === true,
        scores: {
          health: { score: health.score, grade: health.grade },
          metrics: { score: metrics.approachability.score, grade: metrics.approachability.grade },
          security: {
            score: security.score,
            grade: getSecurityGrade(security.score, security.sourceFilesScanned),
          },
          onboardingRisk: radar.onboardingRisk,
          lowest: Math.min(health.score, metrics.approachability.score, security.score),
        },
        health,
        metrics,
        security,
        onboardingRisk: radar.onboardingRisk,
      };
    }

    case "repo_deps": {
      const deps = await extractDependencies(scanRoot, {
        repositoryRoot: repoRoot,
        ...(normalizedExclude ? { exclude: normalizedExclude } : {}),
      });
      return { repo: repoInfo.fullName, dependencies: deps };
    }

    case "repo_tasks": {
      const category = asString(rawArgs.category);
      const manager = await resolveScopedPackageManager({
        repositoryRoot: repoRoot,
        selectedRoot: scanRoot,
      });
      const allTasks = await discoverTasks(scanRoot, {
        packageManager: manager.packageManager,
      });
      const tasks = category ? allTasks.filter((t) => t.category === category) : allTasks;
      return {
        repo: repoInfo.fullName,
        count: tasks.length,
        tasks,
        gettingStarted: suggestGettingStarted(tasks),
      };
    }

    case "repo_impact": {
      const top = Math.min(finiteOr(Number(rawArgs.top), 10, { min: 1 }), 50);
      const scan = scanOpts
        ? await scanRepositoryFiles(repoRoot, maxFiles + 1, scanOpts)
        : await scanRepositoryFiles(repoRoot, maxFiles + 1);
      const scanTruncated = scan.files.length > maxFiles;
      const files = scanTruncated ? scan.files.slice(0, maxFiles) : scan.files;
      const graph = await buildImportGraph(scanRoot, files);
      const requested = asString(rawArgs.file)
        ?.replace(/\\/g, "/")
        .replace(/\/+/g, "/")
        .replace(/(^|\/)\.(?=\/)/g, "")
        .replace(/^\/+/, "");
      if (requested && !graph.has(requested)) {
        throw new Error(`File not found in scanned sources: ${requested}`);
      }
      const targets = requested ? [requested] : getKeyFilesForImpact(files).slice(0, top);
      const impacts = [];
      for (const target of targets) {
        impacts.push(await analyzeChangeImpact(scanRoot, files, target, graph));
      }
      return { repo: repoInfo.fullName, scanTruncated, impacts };
    }

    case "repo_coupling": {
      const top = Math.min(finiteOr(Number(rawArgs.top), 12, { min: 1 }), 50);
      const scan = scanOpts
        ? await scanRepositoryFiles(repoRoot, maxFiles + 1, scanOpts)
        : await scanRepositoryFiles(repoRoot, maxFiles + 1);
      const scanTruncated = scan.files.length > maxFiles;
      const files = scanTruncated ? scan.files.slice(0, maxFiles) : scan.files;
      const graph = await buildImportGraph(scanRoot, files);
      const modules = [...graph.entries()]
        .filter(([file]) => SOURCE_EXT.test(file))
        .map(([file, node]) => ({
          file,
          fanIn: node.importedBy.length,
          fanOut: node.imports.length,
        }));
      const byFanIn = (a: (typeof modules)[number], b: (typeof modules)[number]) =>
        b.fanIn - a.fanIn || a.file.localeCompare(b.file);
      const byFanOut = (a: (typeof modules)[number], b: (typeof modules)[number]) =>
        b.fanOut - a.fanOut || a.file.localeCompare(b.file);
      const orphans = scanTruncated
        ? []
        : modules
            .filter((m) => m.fanIn === 0 && m.fanOut === 0 && !isTestFile(m.file))
            .map((m) => m.file)
            .sort((a, b) => a.localeCompare(b));
      return {
        repo: repoInfo.fullName,
        scanTruncated,
        moduleCount: modules.length,
        core: [...modules]
          .filter((m) => m.fanIn > 0)
          .sort(byFanIn)
          .slice(0, top),
        hubs: [...modules]
          .filter((m) => m.fanOut > 0)
          .sort(byFanOut)
          .slice(0, top),
        orphans,
      };
    }

    case "repo_cycles": {
      const scan = scanOpts
        ? await scanRepositoryFiles(repoRoot, maxFiles + 1, scanOpts)
        : await scanRepositoryFiles(repoRoot, maxFiles + 1);
      const scanTruncated = scan.files.length > maxFiles;
      const files = scanTruncated ? scan.files.slice(0, maxFiles) : scan.files;
      const graph = await buildImportGraph(scanRoot, files);
      const result = detectCyclesInImportGraph(graph);
      return {
        repo: repoInfo.fullName,
        scanTruncated,
        moduleCount: result.moduleCount,
        cycleCount: result.cycles.length,
        cycles: result.cycles,
        rings: result.rings,
      };
    }

    case "repo_owners": {
      const scan = await scanRepositoryFiles(repoRoot, maxFiles, scanOpts);
      let content: string | null = null;
      let codeownersPath: string | null = null;
      for (const loc of CODEOWNERS_LOCATIONS) {
        try {
          content = await readContainedFile(repoRoot, loc);
          codeownersPath = loc;
          break;
        } catch {
          // try next
        }
      }
      const rules = content ? parseCodeowners(content) : [];
      const defaultOwners = [...rules].reverse().find((r) => r.pattern === "*")?.owners ?? [];
      const areaOwners = new Map<string, Set<string>>();
      for (const file of scan.files) {
        if (file.isDirectory || !file.path.includes("/")) continue;
        const dir = file.path.split("/")[0];
        const set = areaOwners.get(dir) ?? new Set<string>();
        const repoPath = normalizedSubdir ? `${normalizedSubdir}/${file.path}` : file.path;
        for (const o of ownersForPath(repoPath, rules, false)) set.add(o);
        areaOwners.set(dir, set);
      }
      const areas = [...areaOwners.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([dir, set]) => ({ dir, owners: [...set].sort((a, b) => a.localeCompare(b)) }));
      return {
        repo: repoInfo.fullName,
        codeownersPath,
        defaultOwners,
        scanTruncated: scan.scanTruncated === true,
        areas,
        rules,
      };
    }

    case "repo_facts": {
      const scan = await scanRepositoryFiles(repoRoot, maxFiles, scanOpts);
      const cached = await readCachedFactsForMcp({
        repoRoot,
        scanRoot,
        repoInfo,
        scanOpts,
        subdir: scanOpts?.subdir,
        exclude: normalizedExclude,
        // Only an explicit request overrides the generate default (or a
        // configured one) that the cache key was written with.
        explicitMaxFiles: rawArgs.maxFiles === undefined ? undefined : maxFiles,
      });
      const facts = cached ?? buildDeterministicRepoFacts(repoInfo, scan);
      const includeAgents = rawArgs.includeAgentInstructions === true;
      return {
        repo: repoInfo.fullName,
        source: cached ? "cache" : "deterministic",
        facts,
        ...(includeAgents
          ? {
              agentInstructions: generateAgentInstructions(
                facts,
                "agents",
                scan,
                repoInfo,
                normalizedSubdir
              ),
            }
          : {}),
      };
    }

    default:
      throw new Error(`Unknown MCP tool: ${name}`);
  }
}

function parseRequestId(
  value: unknown
): { valid: true; id: string | number | null; isNotification: boolean } | { valid: false } {
  if (value === undefined) {
    return { valid: true, id: null, isNotification: true };
  }
  if (
    value === null ||
    typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value))
  ) {
    return { valid: true, id: value, isNotification: false };
  }
  return { valid: false };
}

/**
 * Handle one parsed JSON-RPC 2.0 MCP message and return a response, or null for notifications.
 */
export async function handleMcpMessage(
  request: unknown,
  options: McpServerOptions = {}
): Promise<JsonRpcResponse | null> {
  if (typeof request !== "object" || request === null || Array.isArray(request)) {
    return {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600, message: "Invalid JSON-RPC 2.0 request" },
    };
  }

  const req = request as Record<string, unknown>;
  const parsedId = parseRequestId(req.id);
  if (!parsedId.valid) {
    return {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600, message: "Invalid JSON-RPC 2.0 request" },
    };
  }

  const { id, isNotification } = parsedId;

  if (req.jsonrpc !== "2.0" || typeof req.method !== "string") {
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32600, message: "Invalid JSON-RPC 2.0 request" },
    };
  }

  const params = asRecord(req.params);

  switch (req.method) {
    case "initialize": {
      const protocolVersion = negotiateProtocolVersion(asString(params.protocolVersion));
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "repo-bootcamp", version: pkg.version },
        },
      };
    }

    case "notifications/initialized":
    case "notifications/cancelled":
      return null;

    case "ping":
      return { jsonrpc: "2.0", id, result: {} };

    case "tools/list":
      return {
        jsonrpc: "2.0",
        id,
        result: { tools: MCP_TOOLS },
      };

    case "tools/call": {
      const toolName = asString(params.name);
      if (!toolName) {
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: "tools/call requires a tool name" },
        };
      }
      if (!MCP_TOOLS.some((t) => t.name === toolName)) {
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: `Unknown tool: ${toolName}` },
        };
      }
      try {
        const result = await executeMcpTool(toolName, asRecord(params.arguments), options);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
            structuredContent: result,
          },
        };
      } catch (error: unknown) {
        return {
          jsonrpc: "2.0",
          id,
          result: {
            isError: true,
            content: [
              {
                type: "text",
                text: error instanceof Error ? error.message : String(error),
              },
            ],
          },
        };
      }
    }

    default:
      if (isNotification) return null;
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not found: ${req.method}` },
      };
  }
}

/**
 * Start the local stdio MCP server. Reads newline-delimited JSON-RPC messages
 * from `input` (default `process.stdin`) and writes responses to `output`
 * (default `process.stdout`).
 */
export async function startMcpServer(options: McpServerOptions = {}): Promise<void> {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const rl = createInterface({ input, crlfDelay: Infinity });

  const writeResponse = (response: JsonRpcResponse): void => {
    output.write(`${JSON.stringify(response)}\n`);
  };

  for await (const rawLine of rl) {
    const line = rawLine.trim();
    if (!line) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      writeResponse({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error: invalid JSON" },
      });
      continue;
    }
    const response = await handleMcpMessage(parsed, options);
    if (response) {
      writeResponse(response);
    }
  }
}
