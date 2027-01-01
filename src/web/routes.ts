import type { Application, Request, Response } from "express";
import { EventEmitter } from "events";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "fs/promises";
import { basename, dirname, join, posix, resolve } from "path";

import { applyOutputFormat, markdownToHtml, type OutputFormat } from "../formatter.js";
import { parseGitHubUrl } from "../ingest.js";
import { quickAsk } from "../interactive.js";
import { generateIssuePreview } from "../issues.js";
import { getFirstTaskRecommendations } from "../generator.js";
import { ProgressTracker } from "../progress.js";
import { getSecurityGrade } from "../security.js";
import { orchestrateAnalysis, prepareOutputDocuments } from "../services/analysis-orchestration.js";
import {
  cloneRepository,
  scanRepositoryFiles,
  cleanupRepository,
} from "../services/clone-service.js";
import { updateSourcePathPrefix } from "../services/scan-scope.js";
import { normalizeScanScope, resolveRunConfiguration } from "../services/config-resolution.js";
import { writeGeneratedOutputs } from "../services/output-writer.js";
import type { BootcampOptions, RepoFacts, RepoInfo, ScanResult } from "../types.js";
import { createAnalysisManifest } from "../manifest.js";
import { verifyCitation } from "../evidence.js";
import { SKIP_DIRS, isPathInsideDir } from "../utils.js";
import { walkRepositoryFiles } from "../scan-walk.js";
import { searchKit } from "./kit-search.js";
import { createZipArchive } from "./zip.js";
import { describePartialScan } from "../partial-scan.js";
import { DEFAULT_MAX_FILES } from "../scan-limits.js";

/**
 * Progress event for SSE
 */
interface ProgressEvent {
  type: "phase" | "progress" | "complete" | "error" | "cancelled";
  phase?: string;
  message: string;
  data?: unknown;
}

interface AskCheckoutData {
  repoPath: string;
  repoInfo: RepoInfo;
  scanResult: ScanResult;
  analysisRepoPath: string;
}

interface AskCheckoutHandle {
  data?: AskCheckoutData;
  initPromise?: Promise<AskCheckoutData>;
  activeBorrowers: number;
  cleanupRequested: boolean;
  cleanedUp: boolean;
}

interface AskManifest {
  repository?: { branch?: string };
  options?: { maxFiles?: number; subdir?: string };
}

/**
 * Analysis job
 */
interface AnalysisJob {
  id: string;
  repoUrl: string;
  subdir?: string;
  options: Pick<BootcampOptions, "branch" | "focus" | "audience" | "maxFiles"> & {
    subdir: string;
  };
  status: "pending" | "running" | "complete" | "error" | "cancelled";
  progress: ProgressEvent[];
  result?: {
    outputDir: string;
    files: string[];
    stats: unknown;
    manifest?: unknown;
    recommendations?: unknown[];
    quickstartCommands?: unknown[];
    scoreDetails?: {
      security: { findings: number; scannedFiles: number };
      onboardingRisk: { factors: string[] };
    };
    issuePreview?: string;
  };
  error?: string;
  cancelRequested?: boolean;
  startedAt?: number;
  completedAt?: number;
  abortController: AbortController;
  emitter: EventEmitter;
  /** Cached answers for repeated follow-up questions on this job (trimmed question -> response). */
  askCache?: Map<string, { answer: string; html: string }>;
  /** Optional reusable shallow checkout for follow-up questions when --reuse-checkout is enabled. */
  askCheckout?: AskCheckoutHandle;
  /** Set once job cleanup starts so no new reusable checkout is retained. */
  askCheckoutClosed?: boolean;
}

/** Options controlling Express route behavior for the local web server. */
export interface RegisterRoutesOptions {
  /** Reuse one shallow checkout across follow-up /ask questions for the lifetime of a job. */
  reuseAskCheckout?: boolean;
  /** Trusted server operator choice; request bodies cannot select a process. */
  agent?: Exclude<BootcampOptions["agent"], "command">;
}

// In-memory job storage
const jobs = new Map<string, AnalysisJob>();

const JOB_TTL_MS = 30 * 60 * 1000; // 30 minutes
const MAX_JOBS = 100; // Prevent unbounded memory growth
const MAX_ASK_CACHE_ENTRIES = 20;

let pruneTimer: NodeJS.Timeout | null = null;

// Background analysis runs, tracked so shutdown can wait for their cleanup.
const runningAnalyses = new Set<Promise<void>>();

function trackAnalysis(run: Promise<void>): void {
  runningAnalyses.add(run);
  const untrack = (): void => {
    runningAnalyses.delete(run);
  };
  run.then(untrack, untrack);
}

function isJobActive(job: AnalysisJob): boolean {
  return job.status === "pending" || job.status === "running";
}

function requestJobCancellation(job: AnalysisJob): void {
  job.cancelRequested = true;
  job.abortController.abort();
  const cancellationEvent = {
    type: "progress",
    message: "Cancellation requested…",
  } satisfies ProgressEvent;
  job.progress.push(cancellationEvent);
  job.emitter.emit("progress", cancellationEvent);
}

/**
 * Request cancellation of every pending or running analysis job and resolve
 * once their background runs have settled (including temporary checkout
 * cleanup). Callers that must stay responsive should bound the wait, because
 * analysis only observes cancellation between phases.
 */
export async function cancelAllJobs(): Promise<void> {
  for (const job of jobs.values()) {
    if (isJobActive(job) && !job.cancelRequested) {
      requestJobCancellation(job);
    }
  }
  await Promise.allSettled([...runningAnalyses]);
}

async function finalizeAskCheckoutCleanup(handle: AskCheckoutHandle, jobId: string): Promise<void> {
  if (handle.cleanedUp || handle.activeBorrowers > 0 || !handle.data) {
    return;
  }
  handle.cleanedUp = true;
  try {
    await cleanupRepository(handle.data.repoPath);
  } catch (error: unknown) {
    console.error(
      `[web] Failed to remove follow-up checkout for job ${jobId}: ${getErrorMessage(error, "Unknown cleanup error")}`
    );
  }
}

async function releaseAskCheckout(handle: AskCheckoutHandle, jobId: string): Promise<void> {
  handle.activeBorrowers = Math.max(0, handle.activeBorrowers - 1);
  if (handle.activeBorrowers === 0 && handle.cleanupRequested) {
    await finalizeAskCheckoutCleanup(handle, jobId);
  }
}

async function prepareAskCheckout(
  job: AnalysisJob,
  manifest: AskManifest | undefined
): Promise<AskCheckoutData> {
  const repoInfo = parseGitHubUrl(job.repoUrl);
  const branch = manifest?.repository?.branch;
  const repoPath = await cloneRepository(repoInfo, branch, false);
  try {
    const maxFiles = clampMaxFiles(manifest?.options?.maxFiles);
    const scope = buildWebOptions({ subdir: job.subdir ?? manifest?.options?.subdir });
    normalizeScanScope(scope);
    const scanResult = scope.subdir
      ? await scanRepositoryFiles(repoPath, maxFiles, { subdir: scope.subdir })
      : await scanRepositoryFiles(repoPath, maxFiles);
    await updateSourcePathPrefix(repoPath, scope.subdir, repoInfo);
    const analysisRepoPath = scope.subdir ? resolve(repoPath, scope.subdir) : repoPath;
    return { repoPath, repoInfo, scanResult, analysisRepoPath };
  } catch (error: unknown) {
    await cleanupRepository(repoPath).catch((cleanupError: unknown) => {
      console.error(`[web] Failed to clean up question checkout for job ${job.id}:`, cleanupError);
    });
    throw error;
  }
}

function borrowSharedAskCheckout(
  job: AnalysisJob,
  manifest: AskManifest | undefined
): { handle: AskCheckoutHandle; dataPromise: Promise<AskCheckoutData> } | null {
  if (job.askCheckoutClosed || jobs.get(job.id) !== job) {
    return null;
  }
  const existing = job.askCheckout;
  if (existing && !existing.cleanupRequested) {
    existing.activeBorrowers++;
    const dataPromise = existing.data ? Promise.resolve(existing.data) : existing.initPromise!;
    return { handle: existing, dataPromise };
  }
  const handle: AskCheckoutHandle = {
    activeBorrowers: 1,
    cleanupRequested: false,
    cleanedUp: false,
  };
  job.askCheckout = handle;
  handle.initPromise = prepareAskCheckout(job, manifest)
    .then((data) => {
      handle.data = data;
      handle.initPromise = undefined;
      if (job.askCheckoutClosed || jobs.get(job.id) !== job) {
        handle.cleanupRequested = true;
        if (job.askCheckout === handle) {
          job.askCheckout = undefined;
        }
      }
      return data;
    })
    .catch((error: unknown) => {
      handle.initPromise = undefined;
      if (job.askCheckout === handle) {
        job.askCheckout = undefined;
      }
      throw error;
    });
  return { handle, dataPromise: handle.initPromise };
}

async function cleanupJobAskCheckout(job: AnalysisJob): Promise<void> {
  job.askCheckoutClosed = true;
  const handle = job.askCheckout;
  job.askCheckout = undefined;
  if (!handle) return;
  handle.cleanupRequested = true;
  if (handle.activeBorrowers === 0) {
    await finalizeAskCheckoutCleanup(handle, job.id);
  }
}

export async function cleanupAllAskCheckouts(): Promise<void> {
  const cleanups: Promise<void>[] = [];
  for (const job of jobs.values()) {
    cleanups.push(cleanupJobAskCheckout(job));
  }
  await Promise.all(cleanups);
}

async function removeJob(id: string, job: AnalysisJob): Promise<void> {
  jobs.delete(id);
  await cleanupJobAskCheckout(job);

  if (!job.result?.outputDir) {
    return;
  }

  const outputRoot = resolve(process.cwd(), ".bootcamp-output");
  const jobRoot = resolve(dirname(job.result.outputDir));
  if (
    jobRoot === outputRoot ||
    !isPathInsideDir(outputRoot, jobRoot) ||
    basename(jobRoot) !== job.id
  ) {
    console.error(`[web] Refusing to remove unexpected job output path for ${job.id}`);
    return;
  }

  try {
    await rm(jobRoot, { recursive: true, force: true });
  } catch (error: unknown) {
    console.error(
      `[web] Failed to remove output for expired job ${job.id}: ${getErrorMessage(error, "Unknown cleanup error")}`
    );
  }
}

export async function pruneExpiredJobs(now: number = Date.now()): Promise<void> {
  const removals: Promise<void>[] = [];
  for (const [id, job] of jobs) {
    if (job.completedAt && now - job.completedAt > JOB_TTL_MS) {
      removals.push(removeJob(id, job));
    }
  }
  await Promise.all(removals);
}

export function startJobPruner(): void {
  if (pruneTimer) {
    return;
  }
  pruneTimer = setInterval(() => {
    void pruneExpiredJobs().catch((error: unknown) => {
      console.error(
        `[web] Failed to prune expired jobs: ${getErrorMessage(error, "Unknown cleanup error")}`
      );
    });
  }, JOB_TTL_MS);
  pruneTimer.unref();
}

export function stopJobPruner(): void {
  if (!pruneTimer) {
    return;
  }
  clearInterval(pruneTimer);
  pruneTimer = null;
}

/**
 * Generate unique job ID
 */
function generateJobId(): string {
  return `job_${randomUUID()}`;
}

// Client-supplied analysis options are validated/allowlisted here rather than
// spread verbatim: only known fields are read, enums are checked against their
// allowlists, maxFiles is clamped to a sane range, and resource-amplifying
// levers (fullClone) are forced off. Unknown keys (e.g. model) are dropped.
const WEB_MIN_MAX_FILES = 1;

const VALID_WEB_FOCUS: readonly BootcampOptions["focus"][] = [
  "onboarding",
  "architecture",
  "contributing",
  "all",
];
const VALID_WEB_AUDIENCE: readonly BootcampOptions["audience"][] = [
  "all",
  "backend",
  "frontend",
  "sre",
];
const VALID_WEB_FORMAT: readonly OutputFormat[] = ["markdown", "html", "pdf"];

function pickAllowedValue<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

function clampMaxFiles(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_MAX_FILES;
  }
  return Math.min(Math.max(Math.floor(parsed), WEB_MIN_MAX_FILES), DEFAULT_MAX_FILES);
}

function buildWebOptions(options: Record<string, unknown>): BootcampOptions {
  return {
    branch: typeof options.branch === "string" ? options.branch : "",
    ...(typeof options.subdir === "string" ? { subdir: options.subdir } : {}),
    focus: pickAllowedValue(options.focus, VALID_WEB_FOCUS, "all"),
    audience: pickAllowedValue(options.audience, VALID_WEB_AUDIENCE, "all"),
    output: "",
    maxFiles: clampMaxFiles(options.maxFiles),
    noClone: false,
    verbose: options.verbose === true,
    jsonOnly: options.jsonOnly === true,
    // Never let the web client trigger a full-history clone (disk/CPU/time
    // amplification); the demo always does a shallow clone.
    fullClone: false,
    format: pickAllowedValue(options.format, VALID_WEB_FORMAT, "markdown"),
  };
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

class JobCancelledError extends Error {
  constructor() {
    super("Analysis cancelled");
    this.name = "JobCancelledError";
  }
}

function assertJobActive(job: AnalysisJob): void {
  if (job.cancelRequested || job.abortController.signal.aborted) {
    throw new JobCancelledError();
  }
}

function buildRateLimitKey(prefix: string, scope: string, req: Request): string {
  const ip = req.ip || req.socket.remoteAddress || "127.0.0.1";
  return `${prefix}:${scope}:${ipKeyGenerator(ip)}`;
}

/**
 * Run analysis in background
 */
async function runAnalysis(job: AnalysisJob, options: BootcampOptions): Promise<void> {
  const emit = (event: ProgressEvent) => {
    job.progress.push(event);
    job.emitter.emit("progress", event);
  };
  const progress = new ProgressTracker(false);
  let repoPath: string | null = null;
  let outputDir: string | null = null;

  try {
    job.status = "running";
    job.startedAt = Date.now();
    const fullOptions = options;
    const { config, styleConfig, outputFormat } = await resolveRunConfiguration(fullOptions);
    assertJobActive(job);

    // Parse URL
    emit({ type: "phase", phase: "parse", message: "Parsing repository URL..." });
    const repoInfo = parseGitHubUrl(job.repoUrl);
    assertJobActive(job);
    emit({ type: "progress", message: `Repository: ${repoInfo.fullName}` });

    // Clone
    emit({ type: "phase", phase: "clone", message: `Cloning ${repoInfo.fullName}...` });
    repoPath = await cloneRepository(
      repoInfo,
      fullOptions.branch || undefined,
      fullOptions.fullClone
    );
    assertJobActive(job);
    emit({ type: "progress", message: `Cloned (branch: ${repoInfo.branch})` });

    // Scan
    emit({ type: "phase", phase: "scan", message: "Scanning files..." });
    const scanResult = fullOptions.subdir
      ? await scanRepositoryFiles(repoPath, fullOptions.maxFiles, { subdir: fullOptions.subdir })
      : await scanRepositoryFiles(repoPath, fullOptions.maxFiles);
    await updateSourcePathPrefix(repoPath, fullOptions.subdir, repoInfo);
    const analysisRepoPath = fullOptions.subdir ? resolve(repoPath, fullOptions.subdir) : repoPath;
    assertJobActive(job);
    emit({ type: "progress", message: `Scanned ${scanResult.files.length} files` });
    const partialReason = describePartialScan(scanResult, fullOptions.maxFiles);
    if (partialReason) {
      emit({ type: "progress", message: `This kit will be partial. ${partialReason}` });
    }
    emit({ type: "progress", message: `Stack: ${scanResult.stack.languages.join(", ")}` });

    // Analyze with Copilot
    emit({ type: "phase", phase: "analyze", message: "Analyzing with AI..." });
    progress.startPhase("analyze");
    const analysisStart = Date.now();
    const analysis = await orchestrateAnalysis({
      repoPath: analysisRepoPath,
      repoInfo,
      scanResult,
      options: fullOptions,
      styleConfig,
      progress,
      analysisStart,
    });
    assertJobActive(job);
    progress.stop();

    const facts: RepoFacts = {
      ...analysis.facts,
      firstTasks: analysis.facts.firstTasks.slice(0, styleConfig.firstTasksCount),
    };
    if (!facts.stack.packageManager && scanResult.stack.packageManager) {
      facts.stack.packageManager = scanResult.stack.packageManager;
    }
    emit({
      type: "progress",
      message: `Analysis complete (${analysis.toolCalls} tool calls)`,
    });

    // Generate docs
    emit({ type: "phase", phase: "generate", message: "Generating documentation..." });
    progress.startPhase("generate");
    outputDir = join(process.cwd(), `.bootcamp-output`, job.id, repoInfo.repo);
    await mkdir(outputDir, { recursive: true });

    const {
      documents,
      facts: preparedFacts,
      security,
      radar,
      deps,
      outputTargets,
    } = await prepareOutputDocuments({
      repoPath: analysisRepoPath,
      repoInfo,
      scanResult,
      facts,
      options: fullOptions,
      config,
      styleConfig,
      progress,
    });
    assertJobActive(job);

    const outputOptions: BootcampOptions = {
      ...fullOptions,
      createIssues: false,
      renderDiagrams: false,
    };
    const { documentCount } = await writeGeneratedOutputs({
      documents,
      repoInfo,
      facts: preparedFacts,
      options: outputOptions,
      outputDir,
      outputFormat,
      progress,
      allowIssueCreation: false,
      outputTargets,
    });
    assertJobActive(job);
    progress.stop();

    const generatedFiles = outputOptions.jsonOnly
      ? ["repo_facts.json"]
      : applyOutputFormat(documents, outputFormat).map((doc) => doc.name);
    const runDurationMs = Date.now() - (job.startedAt ?? Date.now());
    const manifest = createAnalysisManifest({
      repoInfo,
      scanResult,
      facts: preparedFacts,
      options: fullOptions,
      format: outputFormat,
      durationMs: runDurationMs,
      model: analysis.model,
      toolCalls: analysis.toolCalls,
    });
    await writeFile(
      join(outputDir, "ANALYSIS_MANIFEST.json"),
      JSON.stringify(manifest, null, 2),
      "utf8"
    );
    const files = [...generatedFiles, "ANALYSIS_MANIFEST.json"];
    emit({
      type: "progress",
      message: `Generated ${documentCount + 1} files (including manifest)`,
    });

    // Cleanup
    emit({ type: "phase", phase: "cleanup", message: "Cleaning up..." });
    await cleanupRepository(repoPath);
    repoPath = null;
    assertJobActive(job);

    // Complete
    job.status = "complete";
    job.completedAt = Date.now();
    job.result = {
      outputDir,
      files,
      stats: {
        toolCalls: analysis.toolCalls,
        model: analysis.model,
        securityScore: security.score,
        securityGrade: getSecurityGrade(security.score, security.sourceFilesScanned),
        riskScore: radar.onboardingRisk.score,
        riskGrade: radar.onboardingRisk.grade,
        dependencies: deps?.totalCount || 0,
        durationMs: runDurationMs,
        commitSha: repoInfo.commitSha ?? null,
        branch: repoInfo.branch,
        repository: repoInfo.fullName,
        filesScanned: scanResult.files.length,
        evidenceSources: manifest.analysis.evidenceSources.length,
      },
      manifest,
      recommendations: getFirstTaskRecommendations(preparedFacts, fullOptions, styleConfig)
        .slice(0, 3)
        .map((task) => ({ ...task, verification: verifyCitation(task.evidence, scanResult) })),
      quickstartCommands: (preparedFacts.quickstart?.commands ?? []).slice(0, 6).map((command) => ({
        ...command,
        verification: verifyCitation(command.evidence, scanResult),
      })),
      scoreDetails: {
        security: {
          findings: security.findings.length,
          scannedFiles: security.sourceFilesScanned ?? 0,
        },
        onboardingRisk: {
          factors: radar.onboardingRisk.factors.slice(0, 4),
        },
      },
      issuePreview: preparedFacts.firstTasks?.length
        ? generateIssuePreview(preparedFacts.firstTasks, repoInfo)
        : undefined,
    };

    emit({
      type: "complete",
      message: "Bootcamp generated successfully!",
      data: job.result,
    });
  } catch (error: unknown) {
    if (error instanceof JobCancelledError || job.cancelRequested) {
      job.status = "cancelled";
      job.completedAt = Date.now();
      job.error = "Analysis cancelled.";
      emit({ type: "cancelled", message: "Analysis cancelled." });
      return;
    }
    job.status = "error";
    job.completedAt = Date.now();
    // Log the detailed cause server-side; never expose git stderr / FS paths
    // (which clone/scan errors embed) to the anonymous web client.
    console.error(`[web] Analysis job ${job.id} failed:`, error);
    const message = job.subdir
      ? "Analysis failed. Please check the repository URL and package directory, then try again."
      : "Analysis failed. Please check the repository URL and try again.";
    job.error = message;
    emit({ type: "error", message });
  } finally {
    progress.stop();
    if (repoPath) {
      try {
        await cleanupRepository(repoPath);
      } catch (cleanupError: unknown) {
        const message = getErrorMessage(cleanupError, "Unknown cleanup error");
        console.error(`[web] Failed to clean up temporary repository: ${message}`);
      }
    }
    if (job.status !== "complete" && outputDir) {
      const outputRoot = resolve(process.cwd(), ".bootcamp-output");
      const jobRoot = resolve(dirname(outputDir));
      if (
        jobRoot !== outputRoot &&
        isPathInsideDir(outputRoot, jobRoot) &&
        basename(jobRoot) === job.id
      ) {
        try {
          await rm(jobRoot, { recursive: true, force: true });
        } catch (cleanupError: unknown) {
          console.error(
            `[web] Failed to remove incomplete output for ${job.id}: ${getErrorMessage(cleanupError, "Unknown cleanup error")}`
          );
        }
      }
    }
  }
}

export function registerRoutes(app: Application, routeOptions: RegisterRoutesOptions = {}): void {
  const limiterKeyPrefix = `web-${randomUUID()}`;
  let activePackageDiscoveries = 0;
  const analysisEndpointRateLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => buildRateLimitKey(limiterKeyPrefix, "analyze", req),
  });
  const defaultApiRateLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 100,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => buildRateLimitKey(limiterKeyPrefix, "api", req),
  });

  const packageEndpointRateLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => buildRateLimitKey(limiterKeyPrefix, "packages", req),
  });

  app.post(
    "/api/packages",
    packageEndpointRateLimit,
    async (req: Request, res: Response): Promise<void> => {
      if (
        !isObjectRecord(req.body) ||
        typeof req.body.repoUrl !== "string" ||
        !req.body.repoUrl.trim() ||
        req.body.repoUrl.length > 500 ||
        (req.body.branch !== undefined &&
          (typeof req.body.branch !== "string" || req.body.branch.length > 256))
      ) {
        res.status(400).json({ error: "Enter a valid repository URL and branch." });
        return;
      }

      let repoInfo;
      try {
        repoInfo = parseGitHubUrl(req.body.repoUrl);
      } catch {
        res.status(400).json({ error: "Enter a public GitHub, GitLab, or Bitbucket repository." });
        return;
      }
      if (activePackageDiscoveries >= 2) {
        res.status(503).json({ error: "Package discovery is busy. Try again shortly." });
        return;
      }

      activePackageDiscoveries++;
      try {
        const branch = typeof req.body.branch === "string" ? req.body.branch.trim() : "";
        const repoPath = await cloneRepository(repoInfo, branch || undefined, false);
        let result: { packages: string[]; truncated: boolean };
        try {
          const entryLimit = 2000;
          const packageLimit = 100;
          const ignored = [...SKIP_DIRS].flatMap((dir) => [`**/${dir}`, `**/${dir}/**`]);
          const files = await walkRepositoryFiles(repoPath, entryLimit, ignored);
          const packages = new Set<string>();
          for (const file of files) {
            if (file.isDirectory) continue;
            const name = posix.basename(file.path);
            if (
              !/^(package\.json|Cargo\.toml|go\.mod|pyproject\.toml|composer\.json|pom\.xml|build\.gradle(?:\.kts)?)$/.test(
                name
              ) &&
              !/\.(?:csproj|fsproj|vbproj)$/.test(name)
            ) {
              continue;
            }
            const directory = posix.dirname(file.path);
            const hasUnsupportedCharacters = [...directory].some(
              (character) =>
                character === "\\" ||
                character.charCodeAt(0) < 32 ||
                character.charCodeAt(0) === 127
            );
            if (directory !== "." && directory.length <= 500 && !hasUnsupportedCharacters) {
              packages.add(directory);
            }
          }
          result = {
            packages: [...packages].sort().slice(0, packageLimit),
            truncated: files.length >= entryLimit || packages.size > packageLimit,
          };
        } finally {
          await cleanupRepository(repoPath);
        }
        if (!res.destroyed) res.json(result);
      } catch (error: unknown) {
        console.error("[web] Package discovery failed:", error);
        if (!res.destroyed) {
          res.status(500).json({
            error: "Could not discover packages. Check the repository and branch, then try again.",
          });
        }
      } finally {
        activePackageDiscoveries--;
      }
    }
  );

  // Start analysis
  app.post(
    "/api/analyze",
    analysisEndpointRateLimit,
    async (req: Request, res: Response): Promise<void> => {
      try {
        if (!isObjectRecord(req.body)) {
          res.status(400).json({ error: "Request body must be a JSON object" });
          return;
        }

        const repoUrl = req.body.repoUrl;
        const requestOptions = req.body.options;

        if (!repoUrl || typeof repoUrl !== "string") {
          res
            .status(400)
            .json({ error: "repoUrl is required and must be a string", field: "repoUrl" });
          return;
        }
        if (requestOptions !== undefined && !isObjectRecord(requestOptions)) {
          res.status(400).json({ error: "options must be an object when provided" });
          return;
        }

        // Limit URL length to prevent abuse
        if (repoUrl.length > 500) {
          res.status(400).json({ error: "repoUrl too long", field: "repoUrl" });
          return;
        }

        try {
          parseGitHubUrl(repoUrl); // Validate URL
        } catch {
          res.status(400).json({
            error: "Enter a public GitHub, GitLab, or Bitbucket repository.",
            field: "repoUrl",
          });
          return;
        }

        const suppliedOptions = isObjectRecord(requestOptions) ? requestOptions : {};
        if (
          suppliedOptions.subdir !== undefined &&
          (typeof suppliedOptions.subdir !== "string" ||
            suppliedOptions.subdir.length > 500 ||
            Array.from(suppliedOptions.subdir).some(
              (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127
            ))
        ) {
          res.status(400).json({
            error: "Package directory must be a relative path of at most 500 characters.",
            field: "subdir",
          });
          return;
        }
        const options = buildWebOptions(suppliedOptions);
        if (routeOptions.agent) options.agent = routeOptions.agent;
        try {
          normalizeScanScope(options);
        } catch {
          res.status(400).json({
            error:
              "Use a package directory within the repository, without a leading slash or .. segments.",
            field: "subdir",
          });
          return;
        }

        const job: AnalysisJob = {
          id: generateJobId(),
          repoUrl,
          subdir: options.subdir,
          options: {
            branch: options.branch,
            subdir: options.subdir ?? "",
            focus: options.focus,
            audience: options.audience,
            maxFiles: options.maxFiles,
          },
          status: "pending",
          progress: [],
          abortController: new AbortController(),
          emitter: new EventEmitter(),
        };

        // Reserve admission synchronously; filesystem cleanup must not expose
        // the evicted slot to another request before this job is inserted.
        let evictionCleanup: Promise<void> | undefined;
        // Enforce max jobs cap — evict oldest completed jobs first
        if (jobs.size >= MAX_JOBS) {
          let oldestCompletedId: string | null = null;
          let oldestTime = Infinity;
          for (const [id, j] of jobs) {
            if (j.completedAt && j.completedAt < oldestTime) {
              oldestTime = j.completedAt;
              oldestCompletedId = id;
            }
          }
          if (oldestCompletedId) {
            const oldestCompletedJob = jobs.get(oldestCompletedId);
            if (oldestCompletedJob) {
              evictionCleanup = removeJob(oldestCompletedId, oldestCompletedJob);
            }
          } else {
            // All jobs are still running — reject to prevent OOM
            res.status(503).json({ error: "Server at capacity, try again later" });
            return;
          }
        }

        jobs.set(job.id, job);

        if (evictionCleanup) {
          try {
            await evictionCleanup;
          } catch (error: unknown) {
            // Preserve failed-start behavior if cleanup fails before its
            // normal filesystem-error handling: no unstarted job is retained.
            jobs.delete(job.id);
            throw error;
          }
        }

        // Start analysis in background
        trackAnalysis(runAnalysis(job, options));

        res.json({ jobId: job.id });
      } catch (error: unknown) {
        console.error("[web] Failed to start analysis:", error);
        res.status(500).json({ error: "Failed to start analysis" });
      }
    }
  );

  // SSE endpoint for progress
  app.get("/api/jobs/:jobId/stream", defaultApiRateLimit, (req: Request, res: Response): void => {
    const jobId = req.params.jobId as string;
    const job = jobs.get(jobId);
    if (!job) {
      res.status(404).json({ error: "Job not found" });
      return;
    }

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();

    // Send existing progress
    for (const event of job.progress) {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    }

    if (job.status === "complete" || job.status === "error" || job.status === "cancelled") {
      res.end();
      return;
    }

    // Stream new events. Remove the listener on every close path so a browser
    // disconnect cannot retain a response or keep receiving writes after the
    // socket has gone away.
    let streamClosed = false;
    const onProgress = (event: ProgressEvent) => {
      if (streamClosed || res.writableEnded) {
        return;
      }
      res.write(`data: ${JSON.stringify(event)}\n\n`);
      if (event.type === "complete" || event.type === "error" || event.type === "cancelled") {
        streamClosed = true;
        job.emitter.off("progress", onProgress);
        if (!res.writableEnded) {
          res.end();
        }
      }
    };

    const cleanupStream = () => {
      if (streamClosed) {
        return;
      }
      streamClosed = true;
      job.emitter.off("progress", onProgress);
    };

    job.emitter.on("progress", onProgress);

    req.once("close", cleanupStream);
    res.once("close", cleanupStream);
  });

  // Get job status
  app.get("/api/jobs/:jobId", defaultApiRateLimit, (req: Request, res: Response): void => {
    const jobId = req.params.jobId as string;
    const job = jobs.get(jobId);
    if (!job) {
      res.status(404).json({ error: "Job not found" });
      return;
    }

    res.json({
      id: job.id,
      repoUrl: job.repoUrl,
      subdir: job.subdir ?? "",
      options: job.options,
      status: job.status,
      result: job.result,
      error: job.error,
      progress: job.progress,
      startedAt: job.startedAt,
      completedAt: job.completedAt,
    });
  });

  // Answer one grounded follow-up question against a fresh shallow checkout.
  // The completed job keeps generated outputs, not a live repository checkout,
  // so the source is re-cloned only when the user explicitly asks a question.
  app.post(
    "/api/jobs/:jobId/ask",
    defaultApiRateLimit,
    async (req: Request, res: Response): Promise<void> => {
      const jobId = req.params.jobId as string;
      const job = jobs.get(jobId);
      if (!job || !job.result) {
        res.status(404).json({ error: "Job or analysis not found" });
        return;
      }
      if (!isObjectRecord(req.body) || typeof req.body.question !== "string") {
        res.status(400).json({ error: "question is required and must be a string" });
        return;
      }
      const question = req.body.question.trim();
      if (!question) {
        res.status(400).json({ error: "Question cannot be empty" });
        return;
      }
      if (question.length > 1000) {
        res.status(400).json({ error: "Question is too long" });
        return;
      }

      const cached = job.askCache?.get(question);
      if (cached) {
        res.json({ ...cached, cached: true });
        return;
      }

      const reuseCheckout = routeOptions.reuseAskCheckout === true;
      let sharedHandle: AskCheckoutHandle | null = null;
      let perRequestRepoPath: string | null = null;
      try {
        const manifest = job.result.manifest as AskManifest | undefined;
        let checkout: AskCheckoutData;

        if (reuseCheckout) {
          const borrowed = borrowSharedAskCheckout(job, manifest);
          if (borrowed) {
            sharedHandle = borrowed.handle;
            checkout = await borrowed.dataPromise;
          } else {
            checkout = await prepareAskCheckout(job, manifest);
            perRequestRepoPath = checkout.repoPath;
          }
        } else {
          checkout = await prepareAskCheckout(job, manifest);
          perRequestRepoPath = checkout.repoPath;
        }

        const stats = job.result.stats as { model?: unknown };
        const answer = await quickAsk(
          checkout.analysisRepoPath,
          checkout.repoInfo,
          checkout.scanResult,
          question,
          false,
          typeof stats.model === "string" &&
            stats.model !== "cache" &&
            !stats.model.endsWith(":default")
            ? stats.model
            : undefined,
          ...(routeOptions.agent ? [{ agent: routeOptions.agent }] : [])
        );
        const payload = { answer, html: markdownToHtml(answer, { linkedFiles: job.result.files }) };
        if (!job.askCache) job.askCache = new Map();
        if (job.askCache.size >= MAX_ASK_CACHE_ENTRIES) {
          const oldest = job.askCache.keys().next().value;
          if (oldest !== undefined) job.askCache.delete(oldest);
        }
        job.askCache.set(question, payload);
        res.json(payload);
      } catch (error: unknown) {
        console.error(`[web] Follow-up question failed for job ${jobId}:`, error);
        res.status(500).json({ error: "Could not answer that question. Try again shortly." });
      } finally {
        if (sharedHandle) {
          await releaseAskCheckout(sharedHandle, jobId);
        } else if (perRequestRepoPath) {
          await cleanupRepository(perRequestRepoPath).catch((error: unknown) => {
            console.error(`[web] Failed to clean up question checkout for job ${jobId}:`, error);
          });
        }
      }
    }
  );

  // Request cancellation. The current analysis stack checks this boundary
  // between expensive phases and always cleans up the temporary checkout.
  app.post("/api/jobs/:jobId/cancel", defaultApiRateLimit, (req: Request, res: Response): void => {
    const jobId = req.params.jobId as string;
    const job = jobs.get(jobId);
    if (!job) {
      res.status(404).json({ error: "Job not found" });
      return;
    }
    if (!isJobActive(job)) {
      res.status(409).json({ error: `Job is already ${job.status}`, status: job.status });
      return;
    }

    requestJobCancellation(job);
    res.status(202).json({ id: job.id, status: "cancelling" });
  });

  // Export the starter-task issue payload without granting an anonymous web
  // session permission to create issues in a repository.
  app.get(
    "/api/jobs/:jobId/issues-preview",
    defaultApiRateLimit,
    (req: Request, res: Response): void => {
      const jobId = req.params.jobId as string;
      const job = jobs.get(jobId);
      if (!job || !job.result || !job.result.issuePreview) {
        res.status(404).json({ error: "Issue preview not found" });
        return;
      }
      res.setHeader("Content-Type", "text/markdown; charset=utf-8");
      res.setHeader("Content-Disposition", 'attachment; filename="ISSUES_PREVIEW.md"');
      res.send(job.result.issuePreview);
    }
  );

  // Search a completed kit using bounded, inventory-only text reads.
  app.get(
    "/api/jobs/:jobId/search",
    defaultApiRateLimit,
    async (req: Request, res: Response): Promise<void> => {
      const query = req.query.q;
      if (typeof query !== "string" || !query.trim() || query.trim().length > 200) {
        res.status(400).json({ error: "Enter a search phrase of 1 to 200 characters." });
        return;
      }
      const job = jobs.get(req.params.jobId as string);
      if (!job || job.status !== "complete" || !job.result) {
        res.status(404).json({ error: "Completed kit not found. Analyze the repository again." });
        return;
      }
      try {
        res.json(await searchKit(job.result.outputDir, job.result.files, query.trim()));
      } catch {
        res.status(500).json({ error: "Could not search this kit. Please try again." });
      }
    }
  );

  // Get generated file content
  app.get(
    "/api/jobs/:jobId/files/:filename",
    defaultApiRateLimit,
    async (req: Request, res: Response): Promise<void> => {
      const jobId = req.params.jobId as string;
      const filename = req.params.filename as string;

      // Sanitize filename first — reject path traversal attempts before any lookups
      if (filename.includes("..") || filename.includes("/") || filename.includes("\\")) {
        res.status(400).json({ error: "Invalid filename" });
        return;
      }

      const job = jobs.get(jobId);
      if (!job || !job.result) {
        res.status(404).json({ error: "Job or file not found" });
        return;
      }

      if (!job.result.files.includes(filename)) {
        res.status(404).json({ error: "File not found" });
        return;
      }

      try {
        const filePath = resolve(join(job.result.outputDir, filename));
        const outputDirResolved = resolve(job.result.outputDir);
        if (!isPathInsideDir(outputDirResolved, filePath)) {
          res.status(400).json({ error: "Invalid filename" });
          return;
        }
        const content = await readFile(filePath, "utf-8");
        if (req.query.view === "preview") {
          res.json({ content, html: /\.md$/i.test(filename) ? markdownToHtml(content) : null });
          return;
        }
        // Serve every generated file as inert text so repo/LLM-derived content
        // (e.g. a generated .html) can never execute in the dashboard origin.
        // The default endpoint remains text-only; combined
        // with the global X-Content-Type-Options: nosniff header this removes
        // the stored-XSS sink without changing what the UI displays.
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        res.send(content);
      } catch (error: unknown) {
        console.error(`[web] Failed to read generated file "${filename}" for job ${jobId}:`, error);
        res.status(500).json({ error: "Failed to read generated file" });
      }
    }
  );

  // Download every generated output as one portable archive.
  app.get(
    "/api/jobs/:jobId/download",
    defaultApiRateLimit,
    async (req: Request, res: Response): Promise<void> => {
      const jobId = req.params.jobId as string;
      const job = jobs.get(jobId);
      if (!job || !job.result) {
        res.status(404).json({ error: "Job or files not found" });
        return;
      }

      try {
        if (
          job.result.files.some(
            (filename) =>
              filename.includes("..") || filename.includes("/") || filename.includes("\\")
          )
        ) {
          res.status(500).json({ error: "Generated file list is invalid" });
          return;
        }
        const entries = await Promise.all(
          job.result.files.map(async (filename) => {
            const fileContent: unknown = await readFile(
              resolve(join(job.result!.outputDir, filename))
            );
            return {
              name: filename,
              content: Buffer.isBuffer(fileContent)
                ? fileContent
                : Buffer.from(
                    typeof fileContent === "string" ? fileContent : String(fileContent),
                    "utf8"
                  ),
            };
          })
        );
        const archive = createZipArchive(entries);
        const repoName =
          String((job.result.stats as { repository?: unknown })?.repository ?? "bootcamp")
            .replace(/[^A-Za-z0-9._-]+/g, "-")
            .replace(/^-+|-+$/g, "") || "bootcamp";
        res.setHeader("Content-Type", "application/zip");
        res.setHeader("Content-Disposition", `attachment; filename="${repoName}-bootcamp.zip"`);
        res.send(archive);
      } catch (error: unknown) {
        console.error(`[web] Failed to archive generated files for job ${jobId}:`, error);
        res.status(500).json({ error: "Failed to create download archive" });
      }
    }
  );
}
