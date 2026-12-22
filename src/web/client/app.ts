import { getHeadingAnchor } from "../../heading-anchors.js";
import { DEFAULT_MAX_FILES } from "../../scan-limits.js";
import { renderMermaidFigure } from "./mermaid-renderer.js";

type ValidationField = "subdir" | "repoUrl";
type PhaseRailFinalState = "complete" | "error" | "cancelled";

interface FieldError extends Error {
  field?: ValidationField;
}

interface RunOptions {
  branch?: string;
  subdir?: string;
  focus?: string;
  audience?: string;
  maxFiles?: number;
  format?: string;
}

interface ArtifactDownloadState {
  buttonId: string;
  route: "download" | "issues-preview";
  label: string;
  success: string;
  failure: string;
  request: AbortController | null;
  timer: number | null;
}

type ClipboardCopyState =
  | { buttonId: string; button?: undefined; request: object | null; timer: number | null }
  | {
      button: HTMLButtonElement;
      buttonId?: undefined;
      request: object | null;
      timer: number | null;
    };

interface PreviewFile {
  name: string;
  content: string;
}

interface PreviewContext {
  filename: string;
  fragment: string;
  rendered: boolean;
  section: string;
  openDetails: number[];
  scrollTop: number;
  contentScrollTop: number;
  contentScrollLeft: number;
  focusHeading: number;
  focusLink: number;
}

interface PreviewTarget {
  filename: string;
  fragment: string;
  restore: PreviewContext | null;
  taskHeadingHtml: string | null;
}

interface ViewFileOptions {
  restore?: PreviewContext | null;
  remember?: boolean;
  taskHeadingHtml?: string | null;
}

interface AnalysisStats {
  securityScore?: unknown;
  securityGrade?: unknown;
  riskScore?: unknown;
  riskGrade?: unknown;
  dependencies?: unknown;
  durationMs?: unknown;
  filesScanned?: unknown;
  evidenceSources?: unknown;
}

interface AnalysisResult {
  files: string[];
  stats: AnalysisStats;
  issuePreview?: unknown;
  scoreDetails?: unknown;
  manifest?: unknown;
  quickstartCommands?: unknown;
  recommendations?: unknown;
}

interface ValidQuickstartCommand {
  command: string;
  name?: unknown;
  verification?: unknown;
}

interface KitSearchMatch {
  filename: string;
  snippet: string;
  heading: string;
  fragment: string;
  line: number;
}

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) {
    throw new Error(`Missing required element #${id}`);
  }
  return element as T;
}

function inputById(id: string): HTMLInputElement {
  return byId<HTMLInputElement>(id);
}

function buttonById(id: string): HTMLButtonElement {
  return byId<HTMLButtonElement>(id);
}

function selectById(id: string): HTMLSelectElement {
  return byId<HTMLSelectElement>(id);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAbortError(error: unknown): boolean {
  return isRecord(error) && error.name === "AbortError";
}

function getErrorField(error: unknown): ValidationField | undefined {
  if (error instanceof Error) {
    const field = (error as FieldError).field;
    if (field === "subdir" || field === "repoUrl") return field;
  }
  return undefined;
}

function isElementNode(node: Node): node is Element {
  return node.nodeType === Node.ELEMENT_NODE;
}

function isDisabledElement(element: HTMLElement): boolean {
  return "disabled" in element && Boolean((element as HTMLButtonElement).disabled);
}

function isAnalysisResult(value: unknown): value is AnalysisResult {
  return (
    isRecord(value) &&
    isRecord(value.stats) &&
    Array.isArray(value.files) &&
    value.files.every((file): file is string => typeof file === "string")
  );
}

function isValidQuickstartCommand(value: unknown): value is ValidQuickstartCommand {
  return isRecord(value) && typeof value.command === "string" && value.command.trim().length > 0;
}

function isKitSearchMatch(
  value: unknown,
  allowedFiles: readonly string[]
): value is KitSearchMatch {
  return (
    isRecord(value) &&
    typeof value.filename === "string" &&
    allowedFiles.includes(value.filename) &&
    typeof value.snippet === "string" &&
    typeof value.heading === "string" &&
    typeof value.fragment === "string" &&
    typeof value.line === "number" &&
    Number.isSafeInteger(value.line) &&
    value.line >= 1
  );
}

let currentJobId: string | null = null;
let kitSearchRequest: AbortController | null = null;
let kitSearchRevision = 0;
let questionRequest: AbortController | null = null;
const artifactDownloads: Record<"kit" | "issues", ArtifactDownloadState> = {
  kit: {
    buttonId: "downloadAllBtn",
    route: "download",
    label: "Download kit",
    success: "Downloaded!",
    failure: "Download failed",
    request: null,
    timer: null,
  },
  issues: {
    buttonId: "issuesPreviewBtn",
    route: "issues-preview",
    label: "Download issue preview",
    success: "Preview downloaded!",
    failure: "Preview failed",
    request: null,
    timer: null,
  },
};
const clipboardCopies: Record<"cli" | "file", ClipboardCopyState> = {
  cli: { buttonId: "copyCommandBtn", request: null, timer: null },
  file: { buttonId: "copyBtn", request: null, timer: null },
};
let currentFile: PreviewFile | null = null;
let previewRequest: AbortController | null = null;
let previewToken = 0;
let previewTarget: PreviewTarget | null = null;
const previewHistory: PreviewContext[] = [];
const previewHistoryLimit = 20;
// Update a rule in the nonce-authorized stylesheet, never a style attribute.
const readerStyleElement = document.querySelector("style");
const readerStylesheet: CSSStyleSheet | null = readerStyleElement ? readerStyleElement.sheet : null;
const readerOffsetRuleIndex = readerStylesheet
  ? readerStylesheet.insertRule(
      ".modal { --reader-toolbar-height: 0px; }",
      readerStylesheet.cssRules.length
    )
  : -1;
let readerToolbarHeight = 0;
let lastFocused: Element | null = null;
let currentEventSource: EventSource | null = null;
let latestResult: AnalysisResult | null = null;
let currentRunRepoUrl = "";
let currentRunOptions: RunOptions = {};
let progressStartedAt: number | null = null;
let progressTimer: number | null = null;
let activeRunToken = 0;
let analysisInputRevision = 0;
let packageRequest: AbortController | null = null;
let packageRequestToken = 0;
let pickedPackage: string | null = null;
let pollTimer: number | null = null;
let renderedProgressCount = 0;

const phaseOrder: readonly string[] = ["parse", "clone", "scan", "analyze", "generate", "cleanup"];

const fileDescriptions: Record<string, string> = {
  BOOTCAMP: "One-page overview",
  ONBOARDING: "Setup guide",
  ARCHITECTURE: "System design",
  CODEMAP: "Directory tour",
  FIRST_TASKS: "Starter issues",
  RUNBOOK: "Operations guide",
  DEPENDENCIES: "Dependency graph",
  SECURITY: "Security analysis",
  RADAR: "Tech radar",
  IMPACT: "Change impact map",
  METRICS: "Codebase metrics",
  HEALTH: "Onboarding readiness",
  DIFF: "Branch comparison",
  ISSUES_PREVIEW: "Issue creation preview",
  diagrams: "Mermaid diagrams",
  "repo_facts.json": "Structured data",
  "ANALYSIS_MANIFEST.json": "Run metadata and evidence map",
};

function getFileKey(filename: string): string {
  if (filename === "repo_facts.json") return filename;
  if (filename.endsWith(".html")) return filename.slice(0, -".html".length);
  if (filename.endsWith(".md")) return filename.slice(0, -".md".length);
  if (filename.endsWith(".mmd")) return filename.slice(0, -".mmd".length);
  if (filename.endsWith(".pdf")) return filename.slice(0, -".pdf".length);
  return filename;
}

// Map a letter grade to a semantic tone token used on stat values.
function gradeTone(grade: unknown): string {
  const g = String(grade || "")
    .trim()
    .charAt(0)
    .toUpperCase();
  if (g === "A" || g === "B") return "success";
  if (g === "C") return "warning";
  if (g === "D" || g === "E" || g === "F") return "danger";
  return "";
}

function setUrlError(message: string): void {
  const input = inputById("repoUrl");
  const err = byId("repoUrlError");
  if (message) {
    err.textContent = message;
    err.hidden = false;
    input.setAttribute("aria-invalid", "true");
  } else {
    err.textContent = "";
    err.hidden = true;
    input.removeAttribute("aria-invalid");
  }
}

function setSubdirError(message: string): void {
  const input = inputById("subdir");
  const error = byId("subdirError");
  error.textContent = message;
  error.hidden = !message;
  if (message) input.setAttribute("aria-invalid", "true");
  else input.removeAttribute("aria-invalid");
}

function requestErrorMessage(status: number): string {
  if (status === 429) return "Too many requests. Wait a moment and try again.";
  if (status === 503) return "The server is at capacity. Try again shortly.";
  return "Request failed (" + status + "). Please try again.";
}

async function readJsonResponse(response: Response): Promise<Record<string, unknown>> {
  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error: unknown) {
    throw new Error(
      response.ok
        ? "The server returned an invalid response."
        : requestErrorMessage(response.status),
      { cause: error }
    );
  }
  if (!isRecord(payload)) {
    throw new Error("The server returned an invalid response.");
  }
  if (!response.ok) {
    const error: FieldError = new Error(
      typeof payload.error === "string" ? payload.error : requestErrorMessage(response.status)
    );
    if (payload.field === "subdir" || payload.field === "repoUrl") error.field = payload.field;
    throw error;
  }
  return payload;
}

function invalidatePackages(clearPicked: boolean): void {
  packageRequestToken += 1;
  if (packageRequest) packageRequest.abort();
  packageRequest = null;
  const input = inputById("subdir");
  if (clearPicked && pickedPackage !== null && input.value === pickedPackage) input.value = "";
  if (clearPicked) pickedPackage = null;
  selectById("packageChoices").hidden = true;
  byId("packageChoicesLabel").hidden = true;
  byId("packageStatus").textContent = "";
  const button = buttonById("findPackagesBtn");
  button.textContent = "Find packages";
  button.disabled = buttonById("analyzeBtn").disabled;
}

async function findPackages(): Promise<void> {
  const repoUrl = inputById("repoUrl").value.trim();
  if (!repoUrl) {
    setUrlError("Please enter a repository URL");
    inputById("repoUrl").focus();
    return;
  }
  setUrlError("");
  invalidatePackages(false);
  const controller = new AbortController();
  const token = ++packageRequestToken;
  packageRequest = controller;
  const button = buttonById("findPackagesBtn");
  const status = byId("packageStatus");
  button.disabled = true;
  button.textContent = "Finding…";
  status.textContent = "Cloning the repository to find package directories…";
  try {
    const response = await fetch("/api/packages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repoUrl, branch: inputById("branch").value.trim() }),
      signal: controller.signal,
    });
    const payload = await readJsonResponse(response);
    if (token !== packageRequestToken) return;
    const rawPackages = payload.packages;
    if (
      !Array.isArray(rawPackages) ||
      !rawPackages.every((path): path is string => typeof path === "string")
    ) {
      throw new Error("The server returned an invalid package list.");
    }
    const select = selectById("packageChoices");
    select.replaceChildren();
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = "Choose a directory";
    select.appendChild(placeholder);
    for (const path of rawPackages) {
      const option = document.createElement("option");
      option.value = path;
      option.textContent = path;
      select.appendChild(option);
    }
    select.hidden = rawPackages.length === 0;
    byId("packageChoicesLabel").hidden = select.hidden;
    status.textContent = rawPackages.length
      ? "Found " +
        rawPackages.length +
        " directories." +
        (payload.truncated ? " The bounded search may be incomplete." : "")
      : "No package directories found. Enter a path manually or use the repository root.";
  } catch (error: unknown) {
    if (token !== packageRequestToken || isAbortError(error)) return;
    status.textContent = error instanceof Error ? error.message : String(error);
  } finally {
    if (token === packageRequestToken) {
      packageRequest = null;
      button.disabled = buttonById("analyzeBtn").disabled;
      button.textContent = "Find packages";
    }
  }
}

function getRunOptions(): Required<RunOptions> {
  const maxFiles = Number.parseInt(inputById("maxFiles").value, 10);
  return {
    branch: inputById("branch").value.trim(),
    subdir: inputById("subdir").value.trim(),
    focus: selectById("focus").value,
    audience: selectById("audience").value,
    maxFiles: Number.isFinite(maxFiles) && maxFiles > 0 ? maxFiles : DEFAULT_MAX_FILES,
    format: "markdown",
  };
}

function restoreRunOptions(job: Record<string, unknown>): void {
  // Keep the requested ref: a tag's checkout reports HEAD, not its tag name.
  // Older job responses only supply subdir; their other fields stay default.
  const options: Record<string, unknown> = isRecord(job.options) ? job.options : {};
  inputById("branch").value = typeof options.branch === "string" ? options.branch : "";
  inputById("subdir").value =
    typeof options.subdir === "string"
      ? options.subdir
      : typeof job.subdir === "string"
        ? job.subdir
        : "";
  const focus = typeof options.focus === "string" ? options.focus : "";
  selectById("focus").value = ["all", "onboarding", "architecture", "contributing"].includes(focus)
    ? focus
    : "all";
  const audience = typeof options.audience === "string" ? options.audience : "";
  selectById("audience").value = ["all", "backend", "frontend", "sre"].includes(audience)
    ? audience
    : "all";
  const maxFiles = Number(options.maxFiles);
  inputById("maxFiles").value = String(
    Number.isFinite(maxFiles) && maxFiles > 0
      ? Math.min(DEFAULT_MAX_FILES, Math.max(1, Math.floor(maxFiles)))
      : DEFAULT_MAX_FILES
  );
  currentRunOptions = getRunOptions();
}

function rememberJob(jobId: string): void {
  try {
    localStorage.setItem("repo-bootcamp-job-id", jobId);
  } catch {
    /* storage is optional */
  }
}

function forgetJob(expectedJobId?: string): void {
  try {
    if (
      expectedJobId !== undefined &&
      localStorage.getItem("repo-bootcamp-job-id") !== expectedJobId
    )
      return;
    localStorage.removeItem("repo-bootcamp-job-id");
  } catch {
    /* storage is optional */
  }
}

function cancelStatusRecovery(): void {
  if (pollTimer !== null) clearTimeout(pollTimer);
  pollTimer = null;
}

function beginRun(): number {
  activeRunToken += 1;
  resetKitSearch(true);
  resetQuestion();
  resetArtifactDownloads();
  resetCopyFeedback(clipboardCopies.cli);
  closeModal();
  cancelStatusRecovery();
  if (currentEventSource) {
    currentEventSource.close();
    currentEventSource = null;
  }
  currentJobId = null;
  renderedProgressCount = 0;
  return activeRunToken;
}

function isCurrentRun(jobId: string | null, runToken: number): boolean {
  return runToken === activeRunToken && currentJobId === jobId;
}

function resetPhaseRail(): void {
  document.querySelectorAll("#phaseRail .phase-step").forEach((step) => {
    step.classList.remove("active", "complete", "error", "cancelled");
    step.removeAttribute("aria-current");
  });
}

function updatePhaseRail(phase: string): void {
  const phaseIndex = phaseOrder.indexOf(String(phase || ""));
  if (phaseIndex < 0) return;
  document.querySelectorAll<HTMLElement>("#phaseRail .phase-step").forEach((step) => {
    const stepIndex = phaseOrder.indexOf(String(step.dataset.phase || ""));
    step.classList.remove("active", "complete", "error", "cancelled");
    step.removeAttribute("aria-current");
    if (stepIndex < phaseIndex) step.classList.add("complete");
    if (stepIndex === phaseIndex) {
      step.classList.add("active");
      step.setAttribute("aria-current", "step");
    }
  });
}

function finishPhaseRail(state: PhaseRailFinalState): void {
  const steps = document.querySelectorAll("#phaseRail .phase-step");
  if (state === "complete") {
    steps.forEach((step) => {
      step.classList.remove("active", "error", "cancelled");
      step.removeAttribute("aria-current");
      step.classList.add("complete");
    });
    return;
  }
  const active = document.querySelector("#phaseRail .phase-step.active");
  if (active) {
    active.classList.remove("active");
    active.removeAttribute("aria-current");
    active.classList.add(state === "cancelled" ? "cancelled" : "error");
  }
}

function startProgressClock(startAt?: number): void {
  const startedAt = startAt || Date.now();
  progressStartedAt = startedAt;
  if (progressTimer !== null) clearInterval(progressTimer);
  const update = (): void => {
    const elapsed = Math.max(0, Date.now() - (progressStartedAt ?? startedAt));
    byId("progressMeta").textContent = (elapsed / 1000).toFixed(1) + "s elapsed";
  };
  update();
  progressTimer = setInterval(update, 250);
}

function stopProgressClock(): void {
  if (progressTimer !== null) clearInterval(progressTimer);
  progressTimer = null;
}

function setAnalysisBusy(isBusy: boolean): void {
  const btn = buttonById("analyzeBtn");
  const cancelBtn = buttonById("cancelBtn");
  const form = byId<HTMLFormElement>("analyzeForm");
  btn.disabled = isBusy;
  if (isBusy && packageRequest) invalidatePackages(false);
  buttonById("findPackagesBtn").disabled = isBusy;
  btn.textContent = isBusy ? "Analyzing..." : "Analyze";
  cancelBtn.hidden = !isBusy;
  cancelBtn.disabled = isBusy && !currentJobId;
  cancelBtn.textContent = isBusy && !currentJobId ? "Starting…" : "Cancel analysis";
  if (isBusy) form.setAttribute("aria-busy", "true");
  else form.removeAttribute("aria-busy");
}

async function analyze(): Promise<void> {
  analysisInputRevision += 1;
  const submittedInputRevision = analysisInputRevision;
  const repoUrl = inputById("repoUrl").value.trim();
  // Loose non-empty check only: parseGitHubUrl accepts owner/repo, SSH, and
  // scheme-less forms server-side, so strict URL validation here would reject
  // inputs the backend supports. Surface the empty case inline (not via a
  // blocking alert) so it reads as normal form validation.
  if (!repoUrl) {
    setUrlError("Please enter a repository URL");
    inputById("repoUrl").focus();
    return;
  }
  setUrlError("");
  setSubdirError("");

  const status = byId("statusMsg");
  const runToken = beginRun();
  currentRunRepoUrl = repoUrl;
  currentRunOptions = getRunOptions();
  setAnalysisBusy(true);
  buttonById("retryBtn").hidden = true;
  resetPhaseRail();

  const progress = byId("progress");
  progress.hidden = false;
  byId("progressItems").textContent = "";
  startProgressClock(Date.now());
  addProgressItem("Starting analysis...");
  status.textContent = "Starting repository analysis";

  byId("emptyState").hidden = true;
  byId("results").classList.remove("show");

  try {
    const res = await fetch("/api/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repoUrl, options: currentRunOptions }),
    });

    const payload = await readJsonResponse(res);
    if (typeof payload.jobId !== "string" || !payload.jobId) {
      throw new Error("The server did not return a job ID.");
    }

    currentJobId = payload.jobId;
    rememberJob(payload.jobId);
    buttonById("cancelBtn").disabled = false;
    buttonById("cancelBtn").textContent = "Cancel analysis";
    streamProgress(payload.jobId, runToken);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    const field = getErrorField(err);
    addProgressItem(message, "error");
    status.textContent = "Analysis could not start: " + message;
    if (field === "subdir") {
      setSubdirError(message);
      byId<HTMLDetailsElement>("advancedOptions").open = true;
      inputById("subdir").focus();
    } else if (field === "repoUrl") {
      byId("progress").hidden = true;
      if (submittedInputRevision === analysisInputRevision) {
        setUrlError(message);
        inputById("repoUrl").focus();
      }
    }
    finishPhaseRail("error");
    stopProgressClock();
    resetButton();
    buttonById("retryBtn").hidden = field === "repoUrl";
  }
}

function streamProgress(jobId: string, runToken: number = activeRunToken): void {
  if (!isCurrentRun(jobId, runToken)) return;
  if (currentEventSource) currentEventSource.close();
  const evtSource = new EventSource("/api/jobs/" + jobId + "/stream");
  currentEventSource = evtSource;
  let settled = false;

  evtSource.onmessage = (event: MessageEvent<string>) => {
    if (!isCurrentRun(jobId, runToken)) {
      evtSource.close();
      return;
    }
    let data: unknown;
    try {
      data = JSON.parse(event.data);
    } catch {
      settled = true;
      evtSource.close();
      currentEventSource = null;
      addProgressItem("The server sent invalid progress data.", "error");
      finishPhaseRail("error");
      byId("statusMsg").textContent = "Analysis stopped because progress data was invalid";
      stopProgressClock();
      resetButton();
      return;
    }
    if (!isRecord(data) || typeof data.type !== "string" || typeof data.message !== "string") {
      settled = true;
      evtSource.close();
      currentEventSource = null;
      addProgressItem("The server sent an invalid progress event.", "error");
      finishPhaseRail("error");
      byId("statusMsg").textContent = "Analysis stopped because a progress event was invalid";
      stopProgressClock();
      resetButton();
      return;
    }

    renderedProgressCount += 1;
    if (data.type === "phase") {
      addProgressItem(data.message, "phase", typeof data.phase === "string" ? data.phase : "");
    } else if (data.type === "progress") {
      addProgressItem(data.message);
    } else if (data.type === "complete") {
      settled = true;
      addProgressItem(data.message, "success");
      finishPhaseRail("complete");
      showResults(data.data);
      evtSource.close();
      currentEventSource = null;
      forgetJob();
      stopProgressClock();
      cancelStatusRecovery();
      resetButton();
    } else if (data.type === "error") {
      settled = true;
      addProgressItem(data.message, "error");
      finishPhaseRail("error");
      byId("statusMsg").textContent = "Analysis failed: " + data.message;
      evtSource.close();
      currentEventSource = null;
      stopProgressClock();
      cancelStatusRecovery();
      buttonById("retryBtn").hidden = false;
      forgetJob();
      resetButton();
    } else if (data.type === "cancelled") {
      settled = true;
      addProgressItem(data.message, "warning");
      finishPhaseRail("cancelled");
      byId("statusMsg").textContent = "Analysis cancelled";
      evtSource.close();
      currentEventSource = null;
      stopProgressClock();
      cancelStatusRecovery();
      buttonById("retryBtn").hidden = false;
      forgetJob();
      resetButton();
    }
  };

  evtSource.onerror = () => {
    // A clean end-of-stream after 'complete'/'error' also surfaces as onerror;
    // once we've settled there is nothing to recover.
    if (settled || !isCurrentRun(jobId, runToken)) return;
    // The job keeps running server-side. Close this stream so the browser's
    // built-in auto-reconnect doesn't replay the entire buffered log, show a
    // visible retry notice, then poll the job status until it finishes.
    settled = true;
    evtSource.close();
    currentEventSource = null;
    addProgressItem("Connection lost — retrying…", "warning");
    byId("statusMsg").textContent = "Connection lost. Retrying analysis status.";
    pollJobStatus(jobId, runToken);
  };
}

function replayMissingProgress(events: unknown): void {
  if (!Array.isArray(events) || events.length <= renderedProgressCount) return;
  const pending = events.slice(renderedProgressCount);
  for (const data of pending) {
    renderedProgressCount += 1;
    if (!isRecord(data) || typeof data.type !== "string" || typeof data.message !== "string")
      continue;
    if (data.type === "phase")
      addProgressItem(data.message, "phase", typeof data.phase === "string" ? data.phase : "");
    else if (data.type === "progress") addProgressItem(data.message);
  }
}

function pollJobStatus(jobId: string, runToken: number = activeRunToken): void {
  if (!isCurrentRun(jobId, runToken)) return;
  let attempts = 0;
  const maxAttempts = 150; // ~5 minutes at a 2s interval

  const poll = async (): Promise<void> => {
    pollTimer = null;
    if (!isCurrentRun(jobId, runToken)) return;
    attempts++;
    try {
      const res = await fetch("/api/jobs/" + jobId);
      const job = await readJsonResponse(res);
      if (!isCurrentRun(jobId, runToken)) return;
      replayMissingProgress(job.progress);
      if (job.status === "complete" && job.result) {
        addProgressItem("Reconnected — analysis complete.", "success");
        finishPhaseRail("complete");
        showResults(job.result);
        forgetJob();
        stopProgressClock();
        cancelStatusRecovery();
        resetButton();
        return;
      }
      if (job.status === "error") {
        const message = typeof job.error === "string" ? job.error : "Analysis failed";
        addProgressItem(message, "error");
        finishPhaseRail("error");
        byId("statusMsg").textContent = "Analysis failed: " + message;
        buttonById("retryBtn").hidden = false;
        forgetJob();
        stopProgressClock();
        cancelStatusRecovery();
        resetButton();
        return;
      }
      if (job.status === "cancelled") {
        addProgressItem("Analysis cancelled.", "warning");
        finishPhaseRail("cancelled");
        byId("statusMsg").textContent = "Analysis cancelled";
        buttonById("retryBtn").hidden = false;
        forgetJob();
        stopProgressClock();
        cancelStatusRecovery();
        resetButton();
        return;
      }
    } catch {
      // Transient failure — keep polling until the attempt ceiling.
    }
    if (attempts >= maxAttempts) {
      addProgressItem("Gave up waiting for the server to respond.", "error");
      byId("statusMsg").textContent = "Analysis status could not be recovered";
      finishPhaseRail("error");
      stopProgressClock();
      resetButton();
      return;
    }
    pollTimer = setTimeout(() => {
      void poll();
    }, 2000);
  };

  pollTimer = setTimeout(() => {
    void poll();
  }, 2000);
}

function addProgressItem(message: string, type = "", phase = ""): void {
  if (type === "phase") updatePhaseRail(phase);
  const progress = byId("progressItems");
  const followLatest = progress.scrollHeight - progress.clientHeight - progress.scrollTop <= 4;
  const item = document.createElement("div");
  item.className = "progress-item " + type;
  item.textContent =
    (type === "phase"
      ? "▶ "
      : type === "success"
        ? "✓ "
        : type === "warning"
          ? "! "
          : type === "error"
            ? "✗ "
            : "  ") + message;
  progress.appendChild(item);
  if (followLatest) progress.scrollTop = progress.scrollHeight;
}

function addStatCard(
  statsContainer: HTMLElement,
  value: unknown,
  label: string,
  tone = "",
  kind = ""
): void {
  const stat = document.createElement("div");
  stat.className = "stat" + (kind ? " " + kind : "");

  const statValue = document.createElement("div");
  statValue.className = "stat-value" + (tone ? " " + tone : "");
  statValue.textContent = String(value);

  const statLabel = document.createElement("div");
  statLabel.className = "stat-label";
  statLabel.textContent = label;

  stat.appendChild(statValue);
  stat.appendChild(statLabel);
  statsContainer.appendChild(stat);
}

function renderResultMeta(
  repository: Record<string, unknown> | null,
  evidenceSources: unknown,
  subdir: string | undefined
): void {
  const resultMeta = byId("resultMeta");
  resultMeta.textContent = "";
  resultMeta.removeAttribute("title");
  const name = repository && typeof repository.fullName === "string" ? repository.fullName : "";
  const url = repository && typeof repository.url === "string" ? repository.url : "";
  if (name) {
    if (/^https?:\/\//i.test(url)) {
      const link = document.createElement("a");
      link.href = url;
      link.target = "_blank";
      link.rel = "noreferrer";
      link.textContent = name;
      link.title = "Open " + name + " in a new tab";
      resultMeta.appendChild(link);
    } else {
      resultMeta.appendChild(document.createTextNode(name));
    }
  }
  const parts: string[] = [];
  if (repository && repository.branch) parts.push("branch " + String(repository.branch));
  if (typeof subdir === "string" && subdir) parts.push("package " + subdir);
  if (repository && repository.commitSha) {
    const commit = String(repository.commitSha);
    parts.push("commit " + commit.slice(0, 8));
    resultMeta.title = "Full commit: " + commit;
  }
  if (evidenceSources !== undefined) parts.push(String(evidenceSources) + " evidence files");
  if (parts.length > 0) {
    if (resultMeta.textContent) resultMeta.appendChild(document.createTextNode(" · "));
    resultMeta.appendChild(document.createTextNode(parts.join(" · ")));
  }
}

function renderScoreDetails(data: AnalysisResult): void {
  const scoreDetails = isRecord(data.scoreDetails) ? data.scoreDetails : {};
  const security = isRecord(scoreDetails.security) ? scoreDetails.security : {};
  const findings = Number.isFinite(Number(security.findings)) ? Number(security.findings) : null;
  const scannedFiles = Number.isFinite(Number(security.scannedFiles))
    ? Number(security.scannedFiles)
    : null;
  const securityExplain = byId("securityScoreExplain");
  if (scannedFiles === 0) {
    securityExplain.textContent =
      "No source files were scanned, so this result is a coverage gap rather than a clean bill of health.";
  } else if (findings === 0 && scannedFiles !== null) {
    securityExplain.textContent =
      "No security findings were detected across " + scannedFiles + " scanned source files.";
  } else if (findings !== null && scannedFiles !== null) {
    securityExplain.textContent =
      findings +
      " security finding" +
      (findings === 1 ? "" : "s") +
      " detected across " +
      scannedFiles +
      " scanned source files.";
  } else {
    securityExplain.textContent =
      "Based on detected security patterns and protections in the scanned source files.";
  }

  const risk = isRecord(scoreDetails.onboardingRisk) ? scoreDetails.onboardingRisk : {};
  const factors = Array.isArray(risk.factors)
    ? risk.factors
        .filter(
          (factor): factor is string => typeof factor === "string" && factor.trim().length > 0
        )
        .slice(0, 4)
    : [];
  const riskExplain = byId("riskScoreExplain");
  riskExplain.textContent = factors.length
    ? "The highest-impact signals behind this score are listed below."
    : "No significant onboarding risks were detected by the available signals.";
  const riskFactors = byId("riskFactors");
  riskFactors.textContent = "";
  for (const factor of factors) {
    const item = document.createElement("li");
    item.textContent = factor;
    riskFactors.appendChild(item);
  }
}

async function copyText(text: string, ownsCopy: () => boolean = () => true): Promise<boolean> {
  let timeout: number | null = null;
  try {
    if (!ownsCopy()) return false;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      // Submitted native clipboard writes cannot be aborted. Only current
      // owners may report their result or start a delayed legacy fallback.
      await Promise.race([
        navigator.clipboard.writeText(text),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error("clipboard timeout")), 1000);
        }),
      ]);
      return ownsCopy();
    }
  } catch {
    // Fall through to the legacy path for denied or unavailable clipboard APIs.
  } finally {
    if (timeout !== null) clearTimeout(timeout);
  }
  return ownsCopy() ? legacyCopy(text) : false;
}

function copyButton(state: ClipboardCopyState): HTMLButtonElement {
  return state.button ?? buttonById(state.buttonId);
}

function resetCopyFeedback(state: ClipboardCopyState, disabled = false): void {
  state.request = null;
  if (state.timer !== null) clearTimeout(state.timer);
  state.timer = null;
  const button = copyButton(state);
  button.textContent = "Copy";
  button.classList.remove("copied");
  button.disabled = disabled;
}

async function copyWithFeedback(
  state: ClipboardCopyState,
  text: string,
  ownsContext: () => boolean
): Promise<void> {
  if (state.request || !ownsContext()) return;
  const request = {};
  state.request = request;
  const button = copyButton(state);
  const ownsCopy = (): boolean => state.request === request && ownsContext();
  button.disabled = true;
  button.textContent = "Copying…";
  const copied = await copyText(text, ownsCopy);
  if (!ownsCopy()) return;
  button.textContent = copied ? "Copied!" : "Copy failed";
  if (state.buttonId) button.classList.toggle("copied", copied);
  state.timer = setTimeout(() => {
    if (!ownsCopy()) return;
    resetCopyFeedback(state);
  }, 1500);
}

function renderQuickstartCommands(commands: unknown): number {
  const panel = byId("quickstartPanel");
  const list = byId("quickstartCommands");
  list.textContent = "";
  const validCommands = Array.isArray(commands)
    ? commands.filter(isValidQuickstartCommand).slice(0, 6)
    : [];
  for (const command of validCommands) {
    const commandText = command.command.trim();
    const item = document.createElement("div");
    item.className = "quickstart-item";
    const copy = document.createElement("div");
    copy.className = "quickstart-copy";
    const name = document.createElement("span");
    name.className = "quickstart-name";
    name.textContent =
      typeof command.name === "string" && command.name.trim() ? command.name : "run";
    const code = document.createElement("code");
    code.textContent = commandText;
    copy.appendChild(name);
    copy.appendChild(code);
    const source = document.createElement("span");
    source.className = "quickstart-source";
    source.textContent = evidenceLabel(command.verification);
    copy.appendChild(source);
    const button = document.createElement("button");
    button.className = "icon-btn";
    button.type = "button";
    button.textContent = "Copy";
    button.setAttribute("aria-label", "Copy " + name.textContent + " command");
    const state: ClipboardCopyState = { button, request: null, timer: null };
    const result = latestResult;
    const jobId = currentJobId;
    const runToken = activeRunToken;
    button.addEventListener("click", () => {
      void copyWithFeedback(
        state,
        commandText,
        () => button.isConnected && latestResult === result && isCurrentRun(jobId, runToken)
      );
    });
    item.appendChild(copy);
    item.appendChild(button);
    list.appendChild(item);
  }
  panel.hidden = validCommands.length === 0;
  return validCommands.length;
}

function evidenceLabel(verification: unknown): string {
  if (!isRecord(verification) || verification.status !== "matched") return "Evidence unverified";
  const end =
    verification.lineEnd === verification.lineStart ? "" : "-" + String(verification.lineEnd);
  return (
    "Source text: " +
    String(verification.path) +
    ":" +
    String(verification.lineStart) +
    end +
    " (match, not proof)"
  );
}

function addGeneratedFile(filesContainer: HTMLElement, filename: string): void {
  const file = document.createElement("button");
  file.type = "button";
  file.className = "file";
  file.dataset.file = filename;
  file.setAttribute("aria-label", "Preview " + filename);
  file.addEventListener("click", () => {
    void viewFile(filename);
  });

  const name = document.createElement("div");
  name.className = "file-name";
  name.textContent = filename;

  const desc = document.createElement("div");
  desc.className = "file-desc";
  desc.textContent = fileDescriptions[getFileKey(filename)] || "Generated document";

  file.appendChild(name);
  file.appendChild(desc);
  filesContainer.appendChild(file);
}

function showResults(rawData: unknown): void {
  if (!isAnalysisResult(rawData)) {
    addProgressItem("Analysis finished, but the result payload was invalid.", "error");
    byId("statusMsg").textContent = "Analysis returned invalid results";
    finishPhaseRail("error");
    buttonById("retryBtn").hidden = false;
    return;
  }
  const data = rawData;
  resetCopyFeedback(clipboardCopies.cli);
  latestResult = data;
  resetKitSearch(true);
  byId("emptyState").hidden = true;
  const issuePreviewButton = buttonById("issuesPreviewBtn");
  issuePreviewButton.hidden = !(typeof data.issuePreview === "string" && data.issuePreview.trim());
  const stats = byId("stats");
  stats.textContent = "";
  addStatCard(
    stats,
    data.stats.securityScore,
    "Security Score (" + String(data.stats.securityGrade) + ")",
    gradeTone(data.stats.securityGrade),
    "primary"
  );
  addStatCard(
    stats,
    data.stats.riskScore,
    "Onboarding Risk (" + String(data.stats.riskGrade) + ")",
    gradeTone(data.stats.riskGrade),
    "primary"
  );
  addStatCard(stats, data.stats.dependencies, "Dependencies", "", "detail");
  // Surface a metric the reader of a repo cares about (documents produced)
  // rather than internal agent telemetry; the tool-call count stays in the
  // progress log for anyone debugging the run.
  addStatCard(stats, data.files.length, "Files Generated", "", "detail");
  if (data.stats.durationMs !== undefined) {
    addStatCard(
      stats,
      (Number(data.stats.durationMs) / 1000).toFixed(1) + "s",
      "Run time",
      "",
      "detail"
    );
  }
  if (data.stats.filesScanned !== undefined) {
    addStatCard(stats, data.stats.filesScanned, "Files Scanned", "", "detail");
  }
  renderScoreDetails(data);

  const manifest = isRecord(data.manifest) ? data.manifest : null;
  if (manifest && isRecord(manifest.options)) {
    const manifestOptions: RunOptions = {};
    if (typeof manifest.options.branch === "string")
      manifestOptions.branch = manifest.options.branch;
    if (typeof manifest.options.subdir === "string")
      manifestOptions.subdir = manifest.options.subdir;
    if (typeof manifest.options.focus === "string") manifestOptions.focus = manifest.options.focus;
    if (typeof manifest.options.audience === "string")
      manifestOptions.audience = manifest.options.audience;
    if (typeof manifest.options.maxFiles === "number")
      manifestOptions.maxFiles = manifest.options.maxFiles;
    if (typeof manifest.options.format === "string")
      manifestOptions.format = manifest.options.format;
    currentRunOptions = { ...currentRunOptions, ...manifestOptions };
  }
  const repository = manifest && isRecord(manifest.repository) ? manifest.repository : null;
  renderResultMeta(repository, data.stats.evidenceSources, currentRunOptions.subdir);
  byId("cliCommand").textContent = buildCliCommand();
  const quickstartCount = renderQuickstartCommands(data.quickstartCommands);
  byId("summaryDescription").textContent = quickstartCount
    ? "The analysis is complete. Set up the repository, run a first command, then take the recommended task."
    : "The analysis is complete. Set up the repository, then explore the recommended task and generated files below.";
  const hasSetupGuide = data.files.includes("ONBOARDING.md");
  buttonById("setupGuideBtn").hidden = !hasSetupGuide;
  byId("setupFallback").hidden = hasSetupGuide;
  const checkoutName =
    repository && typeof repository.fullName === "string"
      ? repository.fullName.split("/").pop()
      : "";
  const workingDirectory = [checkoutName, currentRunOptions.subdir].filter(Boolean).join("/");
  byId("setupContext").textContent = workingDirectory
    ? "After checking prerequisites and installing dependencies, run repository commands from " +
      workingDirectory +
      "."
    : "Check prerequisites and install dependencies in your repository checkout before running commands.";

  const nextSteps = byId("nextSteps");
  nextSteps.textContent = "";
  const recommendations: unknown[] = Array.isArray(data.recommendations)
    ? data.recommendations
    : [];
  for (const rawTask of recommendations.slice(0, 3)) {
    const task = isRecord(rawTask) ? rawTask : null;
    const item = document.createElement("li");
    item.className = "next-step";
    const marker = document.createElement("span");
    marker.className = "next-step-marker";
    marker.textContent = "→";
    const copy = document.createElement("div");
    const title = document.createElement("div");
    title.className = "next-step-title";
    title.textContent = task && task.title ? String(task.title) : "Review a starter task";
    const detail = document.createElement("div");
    detail.className = "next-step-detail";
    const taskFiles = task && Array.isArray(task.files) ? task.files : null;
    detail.textContent =
      taskFiles && taskFiles.length
        ? "Touches " + taskFiles.slice(0, 2).join(", ")
        : task && task.why
          ? String(task.why)
          : "Open FIRST_TASKS.md for the details.";
    copy.appendChild(title);
    copy.appendChild(detail);
    const evidence = document.createElement("div");
    evidence.className = "next-step-detail";
    evidence.textContent = evidenceLabel(task ? task.verification : null);
    copy.appendChild(evidence);
    if (data.files.includes("FIRST_TASKS.md")) {
      const action = document.createElement("button");
      action.className = "next-step-action";
      action.type = "button";
      const taskNumber =
        task &&
        typeof task.taskNumber === "number" &&
        Number.isSafeInteger(task.taskNumber) &&
        task.taskNumber > 0 &&
        typeof task.taskHeadingHtml === "string"
          ? task.taskNumber
          : null;
      const taskHeadingHtml =
        taskNumber && task && typeof task.taskHeadingHtml === "string"
          ? task.taskHeadingHtml
          : null;
      action.textContent = taskNumber ? "Read instructions" : "Open FIRST_TASKS.md";
      if (taskNumber)
        action.setAttribute(
          "aria-label",
          "Read instructions for task " + taskNumber + ": " + title.textContent
        );
      action.addEventListener("click", () => {
        void viewFile("FIRST_TASKS.md", "", { taskHeadingHtml });
      });
      copy.appendChild(action);
    }
    item.appendChild(marker);
    item.appendChild(copy);
    nextSteps.appendChild(item);
  }
  if (recommendations.length === 0) {
    const item = document.createElement("li");
    item.className = "next-step-detail";
    item.textContent = "Open BOOTCAMP.md for the overview, then ONBOARDING.md.";
    nextSteps.appendChild(item);
  }

  const files = byId("files");
  files.textContent = "";
  for (const filename of data.files) {
    addGeneratedFile(files, filename);
  }
  filterFiles();

  byId("results").classList.add("show");

  // Announce completion once, concisely, via a dedicated status region, then
  // move focus to the results heading so keyboard and screen-reader users land
  // on the fresh output instead of being stranded at the end of a long log.
  const status = document.getElementById("statusMsg");
  if (status) {
    status.textContent = "Analysis complete — " + data.files.length + " files generated";
  }
  const heading = document.getElementById("resultsHeading");
  if (heading) {
    heading.focus();
    heading.scrollIntoView({ block: "start" });
  }
}

function resetKitSearch(clearQuery = false): void {
  kitSearchRevision++;
  if (kitSearchRequest) kitSearchRequest.abort();
  kitSearchRequest = null;
  byId("kitSearchResults").replaceChildren();
  byId("kitSearchStatus").textContent = "";
  buttonById("retryKitSearch").hidden = true;
  byId("kitSearchResults").removeAttribute("aria-busy");
  if (clearQuery) inputById("kitSearchQuery").value = "";
}

async function searchKitContents(): Promise<void> {
  resetKitSearch();
  const query = inputById("kitSearchQuery").value.trim();
  if (!query || !currentJobId || !latestResult) return;
  const revision = kitSearchRevision;
  const jobId = currentJobId;
  const runToken = activeRunToken;
  const result = latestResult;
  const controller = new AbortController();
  kitSearchRequest = controller;
  const ownsSearch = (): boolean =>
    revision === kitSearchRevision && isCurrentRun(jobId, runToken) && latestResult === result;
  const status = byId("kitSearchStatus");
  const list = byId("kitSearchResults");
  status.textContent = "Searching kit…";
  list.setAttribute("aria-busy", "true");
  try {
    const response = await fetch(
      "/api/jobs/" + encodeURIComponent(jobId) + "/search?q=" + encodeURIComponent(query),
      { signal: controller.signal }
    );
    if (!ownsSearch()) return;
    const data = await readJsonResponse(response);
    if (!ownsSearch()) return;
    const searchedFiles = data.searchedFiles;
    const skippedFiles = data.skippedFiles;
    if (
      !Array.isArray(data.matches) ||
      typeof searchedFiles !== "number" ||
      !Number.isSafeInteger(searchedFiles) ||
      searchedFiles < 0 ||
      typeof skippedFiles !== "number" ||
      !Number.isSafeInteger(skippedFiles) ||
      skippedFiles < 0
    ) {
      throw new Error("The server returned invalid search results.");
    }
    const matches: KitSearchMatch[] = [];
    for (const rawMatch of data.matches.slice(0, 50)) {
      if (!isKitSearchMatch(rawMatch, result.files)) {
        throw new Error("The server returned invalid search results.");
      }
      matches.push(rawMatch);
    }
    for (const match of matches) {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "next-step-action";
      button.textContent =
        match.filename + " · line " + match.line + (match.heading ? " · " + match.heading : "");
      button.addEventListener("click", () => {
        if (ownsSearch()) void viewFile(match.filename, match.fragment);
      });
      const snippet = document.createElement("p");
      snippet.className = "kit-search-snippet";
      snippet.textContent = match.snippet;
      item.append(button, snippet);
      list.append(item);
    }
    status.textContent =
      (data.matches.length
        ? Math.min(50, data.matches.length) +
          (data.matches.length === 1 ? " matching line" : " matching lines")
        : "No matches") +
      " in " +
      searchedFiles +
      (searchedFiles === 1 ? " searched file." : " searched files.") +
      (data.truncated ? " Showing the first 50 matches; narrow your search." : "") +
      (skippedFiles
        ? " " + skippedFiles + " files skipped (unsupported, unavailable, or search limits)."
        : "");
  } catch (error: unknown) {
    if (!ownsSearch()) return;
    list.replaceChildren();
    status.textContent =
      error instanceof Error ? error.message : "Search failed. Please try again.";
    buttonById("retryKitSearch").hidden = false;
  } finally {
    if (ownsSearch()) {
      kitSearchRequest = null;
      list.removeAttribute("aria-busy");
    }
  }
}

byId<HTMLFormElement>("kitSearchForm").addEventListener("submit", (event) => {
  event.preventDefault();
  void searchKitContents();
});
inputById("kitSearchQuery").addEventListener("input", () => resetKitSearch());
buttonById("clearKitSearch").addEventListener("click", () => {
  resetKitSearch(true);
  inputById("kitSearchQuery").focus();
});
buttonById("retryKitSearch").addEventListener("click", () => {
  void searchKitContents();
});

function filterFiles(): void {
  const query = inputById("fileSearch").value.trim().toLowerCase();
  const fileButtons = document.querySelectorAll<HTMLElement>("#files .file");
  let visible = 0;
  fileButtons.forEach((file) => {
    const matches =
      !query ||
      String(file.dataset.file || "")
        .toLowerCase()
        .includes(query);
    file.hidden = !matches;
    if (matches) visible++;
  });
  byId("fileCount").textContent =
    fileButtons.length === 0
      ? ""
      : query
        ? visible + " of " + fileButtons.length + " files"
        : fileButtons.length + " files";
  byId("emptyFilter").hidden = visible !== 0 || fileButtons.length === 0;
}

function previewHeadings(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>("#renderedContent [data-anchor]"));
}

function updatePreviewToolbarHeight(): void {
  const height = Math.ceil(byId("previewToolbar").getBoundingClientRect().height);
  if (height === readerToolbarHeight) return;
  readerToolbarHeight = height;
  if (readerStylesheet && readerOffsetRuleIndex >= 0) {
    readerStylesheet.deleteRule(readerOffsetRuleIndex);
    readerStylesheet.insertRule(
      ".modal { --reader-toolbar-height: " + height + "px; }",
      readerOffsetRuleIndex
    );
  }
}

function focusPreviewHeading(heading: HTMLElement | null | undefined): void {
  if (!heading) return;
  // A heading inside a closed disclosure cannot receive focus. Reveal all
  // ancestor disclosures before scrolling, including nested details.
  for (
    let parent = heading.parentElement;
    parent && parent.id !== "renderedContent";
    parent = parent.parentElement
  ) {
    if (parent instanceof HTMLDetailsElement) parent.open = true;
  }
  updatePreviewToolbarHeight();
  heading.focus({ preventScroll: true });
  heading.scrollIntoView({ block: "start" });
  if (previewTarget) previewTarget.fragment = heading.dataset.anchor ?? "";
  selectById("previewSection").value = String(previewHeadings().indexOf(heading));
}

function resetPreviewOutline(): void {
  byId("previewOutline").hidden = true;
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = "Choose a section…";
  selectById("previewSection").replaceChildren(placeholder);
}

function buildPreviewOutline(): void {
  resetPreviewOutline();
  const select = selectById("previewSection");
  // Read titles only from the sanitized document and use numeric values.
  // Duplicate labels and punctuation never become selectors or HTML.
  previewHeadings().forEach((heading, index) => {
    const option = document.createElement("option");
    option.value = String(index);
    option.textContent = (heading.textContent ?? "").trim() || "Untitled section";
    select.append(option);
  });
}

function focusPreviewAnchor(fragment: string): void {
  let anchor: string;
  try {
    anchor = decodeURIComponent(fragment);
  } catch {
    return;
  }
  const heading = previewHeadings().find((item) => item.dataset.anchor === anchor);
  focusPreviewHeading(heading);
}

function focusPreviewTask(headingHtml: string): void {
  // Read formatted title text from an inert template; never attach it. Match
  // the full task identity, and fall back when custom content is ambiguous.
  const template = document.createElement("template");
  template.innerHTML = headingHtml;
  const expected = template.content.querySelector("h3");
  if (!expected) return;
  const matches = Array.from(document.querySelectorAll<HTMLElement>("#renderedContent h3")).filter(
    (item) => item.textContent === expected.textContent
  );
  if (matches.length !== 1) return;
  const heading = matches[0];
  focusPreviewHeading(heading);
}

// Build a fresh allowlisted DOM from an inert template. Never attach repository
// HTML directly: discard active elements, attributes, images and unsafe URLs.
function renderDocument(html: string, target: HTMLElement = byId("renderedContent")): void {
  const inReader = target.id === "renderedContent";
  const template = document.createElement("template");
  template.innerHTML = html;
  const allowed = new Set([
    "P",
    "H1",
    "H2",
    "H3",
    "H4",
    "H5",
    "H6",
    "UL",
    "OL",
    "LI",
    "PRE",
    "CODE",
    "STRONG",
    "EM",
    "DEL",
    "BLOCKQUOTE",
    "TABLE",
    "THEAD",
    "TBODY",
    "TR",
    "TH",
    "TD",
    "HR",
    "BR",
    "DETAILS",
    "SUMMARY",
    "A",
  ]);
  const headingCounts = new Map<string, number>();
  const headingAnchors = new Set<string>();
  const blocked = new Set([
    "SCRIPT",
    "STYLE",
    "IFRAME",
    "OBJECT",
    "EMBED",
    "SVG",
    "MATH",
    "FORM",
    "TEMPLATE",
  ]);
  function copy(node: Node): Node {
    if (node.nodeType === Node.TEXT_NODE) return document.createTextNode(node.textContent ?? "");
    if (!isElementNode(node) || blocked.has(node.tagName)) return document.createDocumentFragment();
    if (node.tagName === "DIV" && node.classList.contains("mermaid")) {
      const rendered = renderMermaidFigure(node.textContent || "", document);
      if (rendered) return rendered;
    }
    const element: HTMLElement | null =
      node.tagName === "DIV" && node.classList.contains("mermaid")
        ? document.createElement("pre")
        : node.tagName === "DIV" && node.classList.contains("table-scroll")
          ? document.createElement("div")
          : allowed.has(node.tagName)
            ? document.createElement(node.tagName.toLowerCase())
            : null;
    const container: HTMLElement | DocumentFragment = element ?? document.createDocumentFragment();
    if (element && node.tagName === "A") {
      const href = node.getAttribute("href") || "";
      if (/^https?:\/\//i.test(href)) {
        element.setAttribute("href", href);
        element.setAttribute("target", "_blank");
        element.setAttribute("rel", "noopener noreferrer");
      } else if (inReader && href.startsWith("#")) {
        element.setAttribute("href", href);
        element.addEventListener("click", (event) => {
          event.preventDefault();
          focusPreviewAnchor(href.slice(1));
        });
      } else {
        const separator = href.indexOf("#");
        const filename = (separator < 0 ? href : href.slice(0, separator)).replace(/^\.\//, "");
        const fragment = separator < 0 ? "" : href.slice(separator + 1);
        const file = Array.from(document.querySelectorAll<HTMLElement>("#files [data-file]")).find(
          (button) => button.dataset.file === filename
        );
        if (file) {
          element.setAttribute("href", "#");
          element.addEventListener("click", (event) => {
            event.preventDefault();
            void viewFile(filename, fragment);
          });
        }
      }
    }
    for (const child of node.childNodes) container.append(copy(child));
    if (element) {
      if (node.tagName === "DIV" && node.classList.contains("table-scroll")) {
        element.className = "table-scroll";
        element.tabIndex = 0;
        element.setAttribute("role", "region");
        element.setAttribute("aria-label", "Scrollable table");
      } else if (element.tagName === "PRE") {
        element.tabIndex = 0;
        element.setAttribute("role", "region");
        element.setAttribute("aria-label", "Code block");
      }
      if (inReader && /^H[1-6]$/.test(node.tagName)) {
        element.dataset.anchor = getHeadingAnchor(
          element.textContent ?? "",
          headingCounts,
          headingAnchors
        );
        element.tabIndex = -1;
      }
    }
    return container;
  }
  target.replaceChildren(...Array.from(template.content.childNodes, copy));
  if (inReader) buildPreviewOutline();
}

function setPreviewMode(rendered: boolean): void {
  const source = byId("modalContent");
  const documentView = byId("renderedContent");
  // Capture focus before hiding its surface. Preserve a visible control the
  // user chose while loading; only transfer focus that would be displaced.
  const transferFocus = (rendered ? source : documentView).contains(document.activeElement);
  source.hidden = rendered;
  documentView.hidden = !rendered;
  buttonById("renderedBtn").setAttribute("aria-pressed", String(rendered));
  buttonById("sourceBtn").setAttribute("aria-pressed", String(!rendered));
  byId("previewOutline").hidden = !rendered || previewHeadings().length < 2;
  updatePreviewToolbarHeight();
  if (transferFocus) (rendered ? documentView : source).focus({ preventScroll: true });
}

function updatePreviewBack(): void {
  const previous = previewHistory[previewHistory.length - 1];
  const button = buttonById("previewBackBtn");
  button.hidden = !previous;
  button.setAttribute("aria-label", previous ? "Back to " + previous.filename : "Back");
}

function capturePreviewContext(): PreviewContext {
  const rendered = !byId("renderedContent").hidden;
  const reader = byId(rendered ? "renderedContent" : "modalContent");
  const active = document.activeElement;
  return {
    filename: currentFile ? currentFile.name : "",
    fragment: previewTarget ? previewTarget.fragment : "",
    rendered,
    section: selectById("previewSection").value,
    openDetails: Array.from(
      document.querySelectorAll<HTMLDetailsElement>("#renderedContent details")
    ).flatMap((detail, index) => (detail.open ? [index] : [])),
    scrollTop: byId("modal").scrollTop,
    contentScrollTop: reader.scrollTop,
    contentScrollLeft: reader.scrollLeft,
    focusHeading:
      rendered && active instanceof HTMLElement && reader.contains(active)
        ? previewHeadings().indexOf(active)
        : -1,
    focusLink:
      rendered && active instanceof HTMLAnchorElement
        ? Array.from(reader.querySelectorAll<HTMLAnchorElement>("a[href]")).indexOf(active)
        : -1,
  };
}

function restorePreviewContext(context: PreviewContext): void {
  const rendered = context.rendered && !byId("previewControls").hidden;
  setPreviewMode(rendered);
  selectById("previewSection").value = context.section;
  document
    .querySelectorAll<HTMLDetailsElement>("#renderedContent details")
    .forEach((detail, index) => {
      detail.open = context.openDetails.includes(index);
    });
  const reader = byId(rendered ? "renderedContent" : "modalContent");
  const heading =
    rendered && context.focusHeading >= 0
      ? (previewHeadings()[context.focusHeading] ?? null)
      : null;
  const link =
    rendered && context.focusLink >= 0
      ? (reader.querySelectorAll<HTMLAnchorElement>("a[href]")[context.focusLink] ?? null)
      : null;
  (heading || link || reader).focus({ preventScroll: true });
  reader.scrollTop = context.contentScrollTop;
  reader.scrollLeft = context.contentScrollLeft;
  byId("modal").scrollTop = context.scrollTop;
}

function goBackPreview(): void {
  const previous = previewHistory.pop();
  if (previous)
    void viewFile(previous.filename, previous.fragment, { restore: previous, remember: false });
}

async function viewFile(
  filename: string,
  fragment = "",
  { restore = null, remember = true, taskHeadingHtml = null }: ViewFileOptions = {}
): Promise<void> {
  // Retain only reading metadata, never document contents or DOM nodes. A
  // pending/failed destination does not become a second history entry.
  if (remember && currentFile && previewTarget && currentFile.name !== filename) {
    previewHistory.push(capturePreviewContext());
    if (previewHistory.length > previewHistoryLimit) previewHistory.shift();
  }
  updatePreviewBack();
  if (previewRequest) previewRequest.abort();
  const controller = new AbortController();
  previewRequest = controller;
  const token = ++previewToken;
  previewTarget = { filename, fragment, restore, taskHeadingHtml };
  currentFile = null;
  resetCopyFeedback(clipboardCopies.file, true);
  const modalContent = byId("modalContent");
  const copyBtn = buttonById("copyBtn");
  const downloadBtn = buttonById("downloadBtn");
  byId("previewControls").hidden = true;
  buttonById("retryPreviewBtn").hidden = true;
  byId("renderedContent").replaceChildren();
  resetPreviewOutline();
  setPreviewMode(false);
  byId("modalTitle").textContent = filename;
  modalContent.classList.remove("load-error");
  modalContent.textContent = "Loading…";
  downloadBtn.disabled = true;
  openModal();
  byId("modal").scrollTop = 0;
  try {
    const res = await fetch(
      "/api/jobs/" + currentJobId + "/files/" + encodeURIComponent(filename) + "?view=preview",
      { signal: controller.signal }
    );
    if (token !== previewToken) return;
    if (!res.ok) throw new Error(res.status + " " + res.statusText);
    const data: unknown = await res.json();
    if (token !== previewToken) return;
    if (!isRecord(data) || typeof data.content !== "string") {
      throw new Error("The server returned an invalid file preview.");
    }
    currentFile = { name: filename, content: data.content };
    modalContent.textContent = data.content;
    if (typeof data.html === "string") {
      renderDocument(data.html);
      byId("previewControls").hidden = false;
      setPreviewMode(true);
      if (!restore) {
        if (taskHeadingHtml) focusPreviewTask(taskHeadingHtml);
        else if (fragment) focusPreviewAnchor(fragment);
      }
    }
    if (restore) restorePreviewContext(restore);
    copyBtn.disabled = false;
    downloadBtn.disabled = false;
  } catch (err: unknown) {
    if (token !== previewToken || controller.signal.aborted) return;
    modalContent.classList.add("load-error");
    modalContent.textContent =
      "Couldn't load " + filename + ": " + (err instanceof Error ? err.message : String(err));
    buttonById("retryPreviewBtn").hidden = false;
  } finally {
    if (token === previewToken) previewRequest = null;
  }
}

function legacyCopy(text: string): boolean {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.className = "clipboard-fallback";
  document.body.appendChild(ta);
  ta.select();
  let ok: boolean;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  document.body.removeChild(ta);
  return ok;
}

async function copyFile(): Promise<void> {
  const file = currentFile;
  if (!file) return;
  const token = previewToken;
  await copyWithFeedback(
    clipboardCopies.file,
    file.content,
    () => currentFile === file && previewToken === token
  );
}

function downloadFile(): void {
  if (!currentFile) return;
  const blob = new Blob([currentFile.content], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = currentFile.name;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function getDownloadFilename(response: Response, fallback: string): string {
  const disposition = response.headers.get("content-disposition") || "";
  const match = disposition.match(/filename="?([^";]+)"?/i);
  if (!match || !match[1]) return fallback;
  const filename = match[1].trim().replace(/[/:*?"<>|]/g, "-");
  return filename || fallback;
}

function resetArtifactDownloads(): void {
  for (const state of Object.values(artifactDownloads)) {
    if (state.request) state.request.abort();
    if (state.timer !== null) clearTimeout(state.timer);
    state.request = null;
    state.timer = null;
    const btn = buttonById(state.buttonId);
    btn.textContent = state.label;
    btn.disabled = false;
  }
}

async function downloadArtifact(state: ArtifactDownloadState): Promise<void> {
  if (!currentJobId || state.request) return;
  const jobId = currentJobId;
  const runToken = activeRunToken;
  const controller = new AbortController();
  state.request = controller;
  const ownsDownload = (): boolean => state.request === controller && isCurrentRun(jobId, runToken);
  const btn = buttonById(state.buttonId);
  btn.disabled = true;
  btn.textContent = "Preparing…";
  try {
    const response = await fetch("/api/jobs/" + jobId + "/" + state.route, {
      signal: controller.signal,
    });
    if (!ownsDownload()) return;
    if (!response.ok)
      throw new Error(
        (state.route === "download" ? "Download failed" : "Issue preview unavailable") +
          " (" +
          response.status +
          ")"
      );
    const blob = await response.blob();
    if (!ownsDownload()) return;
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    try {
      anchor.href = url;
      anchor.download =
        state.route === "download"
          ? getDownloadFilename(response, "repo-bootcamp-kit.zip")
          : "ISSUES_PREVIEW.md";
      document.body.appendChild(anchor);
      anchor.click();
    } finally {
      anchor.remove();
      URL.revokeObjectURL(url);
    }
    btn.textContent = state.success;
  } catch (error: unknown) {
    if (!ownsDownload()) return;
    btn.textContent = state.failure;
    addProgressItem(error instanceof Error ? error.message : String(error), "error");
  } finally {
    if (ownsDownload()) {
      state.timer = setTimeout(() => {
        if (!ownsDownload()) return;
        state.timer = null;
        state.request = null;
        btn.textContent = state.label;
        btn.disabled = false;
      }, 1500);
    }
  }
}

async function downloadAll(): Promise<void> {
  await downloadArtifact(artifactDownloads.kit);
}

async function downloadIssuePreview(): Promise<void> {
  await downloadArtifact(artifactDownloads.issues);
}

function quoteCliArgument(value: string): string {
  return "'" + String(value).replace(/'/g, "'\"'\"'") + "'";
}

function buildCliCommand(): string {
  const parts = ["bootcamp", currentRunRepoUrl];
  if (currentRunOptions.branch) parts.push("--branch", currentRunOptions.branch);
  if (currentRunOptions.subdir) parts.push("--subdir", quoteCliArgument(currentRunOptions.subdir));
  if (currentRunOptions.focus && currentRunOptions.focus !== "all")
    parts.push("--focus", currentRunOptions.focus);
  if (currentRunOptions.audience && currentRunOptions.audience !== "all")
    parts.push("--audience", currentRunOptions.audience);
  if (currentRunOptions.maxFiles && currentRunOptions.maxFiles !== DEFAULT_MAX_FILES)
    parts.push("--max-files", String(currentRunOptions.maxFiles));
  return parts.join(" ");
}

async function copyCliCommand(): Promise<void> {
  const result = latestResult;
  const runToken = activeRunToken;
  const jobId = currentJobId;
  // Copy the shown result, even when the form is an edited future draft.
  const command = byId("cliCommand").textContent;
  if (!result || !command) return;
  await copyWithFeedback(
    clipboardCopies.cli,
    command,
    () => latestResult === result && isCurrentRun(jobId, runToken)
  );
}

function resetQuestion(): void {
  if (questionRequest) questionRequest.abort();
  questionRequest = null;
  inputById("askQuestion").value = "";
  const answer = byId("askAnswer");
  answer.textContent = "";
  answer.hidden = true;
  answer.classList.remove("error");
  answer.classList.remove("markdown-preview");
  const btn = buttonById("askBtn");
  btn.disabled = false;
  btn.textContent = "Ask";
}

async function askQuestion(): Promise<void> {
  if (!currentJobId || questionRequest) return;
  const input = inputById("askQuestion");
  const btn = buttonById("askBtn");
  const answer = byId("askAnswer");
  const question = input.value.trim();
  if (!question) {
    input.focus();
    return;
  }
  const jobId = currentJobId;
  const runToken = activeRunToken;
  const controller = new AbortController();
  questionRequest = controller;
  const isCurrentQuestion = (): boolean =>
    questionRequest === controller && isCurrentRun(jobId, runToken);
  btn.disabled = true;
  btn.textContent = "Thinking…";
  answer.classList.remove("error");
  answer.classList.remove("markdown-preview");
  answer.hidden = false;
  answer.textContent = "Reading the repository…";
  try {
    const response = await fetch("/api/jobs/" + jobId + "/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question }),
      signal: controller.signal,
    });
    if (!isCurrentQuestion()) return;
    const payload = await readJsonResponse(response);
    if (!isCurrentQuestion()) return;
    if (typeof payload.answer === "string" && typeof payload.html === "string") {
      renderDocument(payload.html, answer);
      answer.classList.add("markdown-preview");
    } else {
      answer.textContent =
        typeof payload.answer === "string" ? payload.answer : "No answer was returned.";
    }
  } catch (error: unknown) {
    if (!isCurrentQuestion()) return;
    answer.classList.add("error");
    answer.textContent = error instanceof Error ? error.message : String(error);
  } finally {
    if (isCurrentQuestion()) {
      questionRequest = null;
      btn.disabled = false;
      btn.textContent = "Ask";
    }
  }
}

async function cancelAnalysis(): Promise<void> {
  if (!currentJobId) return;
  const btn = buttonById("cancelBtn");
  const jobId = currentJobId;
  const runToken = activeRunToken;
  const ownsCancellation = (): boolean => isCurrentRun(jobId, runToken) && !btn.hidden;
  btn.disabled = true;
  btn.textContent = "Cancelling…";
  try {
    const response = await fetch("/api/jobs/" + jobId + "/cancel", { method: "POST" });
    if (!ownsCancellation()) return;
    await readJsonResponse(response);
    if (!ownsCancellation()) return;
    addProgressItem("Cancellation requested…", "warning");
    byId("statusMsg").textContent = "Cancellation requested";
  } catch (error: unknown) {
    if (!ownsCancellation()) return;
    btn.disabled = false;
    btn.textContent = "Cancel analysis";
    addProgressItem(error instanceof Error ? error.message : String(error), "error");
  }
}

async function restoreJob(): Promise<void> {
  let jobId: string | null;
  try {
    jobId = localStorage.getItem("repo-bootcamp-job-id");
  } catch {
    return;
  }
  if (!jobId) return;
  const initialRunToken = activeRunToken;
  const initialInputRevision = analysisInputRevision;
  const ownsRestore = (): boolean =>
    initialRunToken === activeRunToken && initialInputRevision === analysisInputRevision;
  try {
    const response = await fetch("/api/jobs/" + encodeURIComponent(jobId));
    if (!ownsRestore()) return;
    if (!response.ok) {
      forgetJob(jobId);
      return;
    }
    const job = await readJsonResponse(response);
    if (!ownsRestore()) return;
    if (typeof job.id !== "string" || !job.id) {
      forgetJob(jobId);
      return;
    }
    const runToken = beginRun();
    currentJobId = job.id;
    if (typeof job.repoUrl === "string" && job.repoUrl) inputById("repoUrl").value = job.repoUrl;
    currentRunRepoUrl = inputById("repoUrl").value.trim();
    restoreRunOptions(job);
    byId("emptyState").hidden = true;
    byId("results").classList.remove("show");
    resetPhaseRail();
    byId("progress").hidden = false;
    byId("progressItems").textContent = "";
    startProgressClock(
      typeof job.startedAt === "number" && job.startedAt ? job.startedAt : Date.now()
    );
    setAnalysisBusy(job.status === "pending" || job.status === "running");
    addProgressItem("Reconnected to the previous analysis.", "warning");
    streamProgress(job.id, runToken);
  } catch {
    if (ownsRestore()) forgetJob(jobId);
  }
}

// Open the file-preview dialog and isolate the background: the underlying
// .container is made inert (with an aria-hidden fallback for engines lacking
// inert support) and body scrolling is locked while the modal is up. .modal is
// a sibling of .container, so inerting .container never traps the dialog.
function openModal(): void {
  if (!byId("modal").classList.contains("show")) lastFocused = document.activeElement;
  for (const container of document.querySelectorAll<HTMLElement>(".container, .skip-link")) {
    container.inert = true;
    container.setAttribute("aria-hidden", "true");
  }
  document.body.classList.add("modal-open");
  const modal = byId("modal");
  modal.classList.add("show");
  modal.setAttribute("aria-hidden", "false");
  updatePreviewToolbarHeight();
  buttonById("closeBtn").focus();
}

function closeModal(): void {
  resetCopyFeedback(clipboardCopies.file, true);
  ++previewToken;
  if (previewRequest) previewRequest.abort();
  previewRequest = null;
  previewTarget = null;
  previewHistory.length = 0;
  resetPreviewOutline();
  updatePreviewBack();
  buttonById("retryPreviewBtn").hidden = true;
  currentFile = null;
  const modal = byId("modal");
  if (!modal.classList.contains("show")) return;
  modal.classList.remove("show");
  modal.setAttribute("aria-hidden", "true");
  for (const container of document.querySelectorAll<HTMLElement>(".container, .skip-link")) {
    // Un-inert before restoring focus, since lastFocused lives inside .container.
    container.inert = false;
    container.removeAttribute("aria-hidden");
  }
  document.body.classList.remove("modal-open");
  if (lastFocused instanceof HTMLElement || lastFocused instanceof SVGElement) {
    lastFocused.focus();
  }
  lastFocused = null;
}

function resetButton(): void {
  setAnalysisBusy(false);
  const cancelBtn = buttonById("cancelBtn");
  cancelBtn.disabled = false;
  cancelBtn.textContent = "Cancel analysis";
}

byId<HTMLFormElement>("analyzeForm").addEventListener("submit", (event) => {
  event.preventDefault();
  void analyze();
});

// Clear the inline validation message as soon as the user edits the field.
inputById("repoUrl").addEventListener("input", () => setUrlError(""));
inputById("repoUrl").addEventListener("input", () => invalidatePackages(true));
inputById("branch").addEventListener("input", () => invalidatePackages(true));
buttonById("findPackagesBtn").addEventListener("click", () => {
  void findPackages();
});
const packageChoicesSelect = selectById("packageChoices");
packageChoicesSelect.addEventListener("change", () => {
  const path = packageChoicesSelect.value;
  if (!path) return;
  inputById("subdir").value = path;
  pickedPackage = path;
  setSubdirError("");
  analysisInputRevision += 1;
});
buttonById("setupGuideBtn").addEventListener("click", () => {
  if (latestResult && latestResult.files.includes("ONBOARDING.md"))
    void viewFile("ONBOARDING.md", "prerequisites-checklist");
});
inputById("subdir").addEventListener("input", () => {
  setSubdirError("");
  if (packageRequest) invalidatePackages(false);
  const choices = selectById("packageChoices");
  if (choices.value && choices.value !== inputById("subdir").value) choices.value = "";
  pickedPackage = null;
});
// User edits supersede pending initial-page restoration, even when reverted.
const recordAnalysisInput = (): void => {
  analysisInputRevision += 1;
};
byId<HTMLFormElement>("analyzeForm").addEventListener("input", recordAnalysisInput);
byId<HTMLFormElement>("analyzeForm").addEventListener("change", recordAnalysisInput);
inputById("fileSearch").addEventListener("input", filterFiles);
buttonById("cancelBtn").addEventListener("click", () => {
  void cancelAnalysis();
});
buttonById("retryBtn").addEventListener("click", () => {
  void analyze();
});
buttonById("downloadAllBtn").addEventListener("click", () => {
  void downloadAll();
});
buttonById("issuesPreviewBtn").addEventListener("click", () => {
  void downloadIssuePreview();
});
buttonById("copyCommandBtn").addEventListener("click", () => {
  void copyCliCommand();
});
byId<HTMLFormElement>("askForm").addEventListener("submit", (event) => {
  event.preventDefault();
  void askQuestion();
});

// Modal controls are wired here (not via inline onclick) to comply with the
// server's Content-Security-Policy, which blocks inline event handlers.
buttonById("copyBtn").addEventListener("click", () => {
  void copyFile();
});
buttonById("previewBackBtn").addEventListener("click", goBackPreview);
buttonById("retryPreviewBtn").addEventListener("click", () => {
  if (previewTarget)
    void viewFile(previewTarget.filename, previewTarget.fragment, {
      restore: previewTarget.restore,
      remember: false,
      taskHeadingHtml: previewTarget.taskHeadingHtml,
    });
});
const previewSectionSelect = selectById("previewSection");
previewSectionSelect.addEventListener("change", () => {
  if (previewSectionSelect.value === "") return;
  focusPreviewHeading(previewHeadings()[Number(previewSectionSelect.value)]);
});
buttonById("renderedBtn").addEventListener("click", () => setPreviewMode(true));
buttonById("sourceBtn").addEventListener("click", () => setPreviewMode(false));
buttonById("downloadBtn").addEventListener("click", downloadFile);
buttonById("closeBtn").addEventListener("click", closeModal);
new ResizeObserver(updatePreviewToolbarHeight).observe(byId("previewToolbar"));
window.addEventListener("resize", updatePreviewToolbarHeight);
byId("modal").addEventListener("click", (event) => {
  if (event.target === byId("modal")) closeModal();
});

// Keep keyboard focus inside the dialog while it is open. The focusable set is
// queried from the live DOM at Tab time rather than hard-coded, so the trap
// stays correct if controls are added, removed, hidden, or reordered.
byId("modal").addEventListener("keydown", (event) => {
  if (event.key !== "Tab") return;
  const content = document.querySelector(".modal-content");
  if (!content) return;
  const selector =
    'a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"])';
  const focusables = Array.from(content.querySelectorAll<HTMLElement>(selector)).filter((el) => {
    if (isDisabledElement(el) || el.offsetParent === null) return false;
    const closedDetails = el.closest("details:not([open])");
    if (closedDetails && !(el.tagName === "SUMMARY" && el.parentElement === closedDetails)) {
      return false;
    }
    return true;
  });
  if (focusables.length === 0) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement;
  if (!active) return;
  // Fragment links focus headings outside the tab order. Wrap at the DOM
  // boundaries too, so Tab from the final heading stays in the dialog.
  const outsideTabOrder = !(active instanceof HTMLElement) || !focusables.includes(active);
  const beforeFirst =
    outsideTabOrder &&
    (first.compareDocumentPosition(active) & Node.DOCUMENT_POSITION_PRECEDING) !== 0;
  const afterLast =
    outsideTabOrder &&
    (last.compareDocumentPosition(active) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  if (event.shiftKey && (active === first || beforeFirst)) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (active === last || afterLast)) {
    event.preventDefault();
    first.focus();
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && byId("modal").classList.contains("show")) {
    closeModal();
  }
});

void restoreJob();
