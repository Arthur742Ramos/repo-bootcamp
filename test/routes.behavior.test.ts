import request from "supertest";
import { DEFAULT_MAX_FILES } from "../src/scan-limits.js";
import { closeLoopbackServers, listenLoopback } from "./helpers/loopback-server.js";
import { makeRepoFacts } from "./helpers/fixtures.js";
import { afterEach, describe, expect, it, vi } from "vitest";

type SetupOverrides = {
  scanRepositoryFilesError?: Error;
  cleanupRepositoryError?: Error;
  reuseAskCheckout?: boolean;
  onAskRequest?: () => void;
};

async function setupRoutes(overrides: SetupOverrides = {}) {
  vi.resetModules();

  const parseGitHubUrl = vi.fn().mockReturnValue({
    owner: "owner",
    repo: "repo",
    url: "https://github.com/owner/repo",
    branch: "main",
    fullName: "owner/repo",
  });
  const resolveRunConfiguration = vi.fn().mockResolvedValue({
    config: null,
    styleConfig: { firstTasksCount: 3 },
    outputFormat: "markdown",
  });
  const cloneRepository = vi.fn().mockResolvedValue("/tmp/mock-routes-repo");
  const scanRepositoryFiles = overrides.scanRepositoryFilesError
    ? vi.fn().mockRejectedValue(overrides.scanRepositoryFilesError)
    : vi.fn().mockResolvedValue({
        files: [{ path: "src/index.ts", size: 10, isDirectory: false }],
        stack: {
          languages: ["TypeScript"],
          frameworks: [],
          buildSystem: "npm",
          packageManager: "npm",
          hasDocker: false,
          hasCi: true,
        },
        commands: [],
        ciWorkflows: [],
        readme: "# repo",
        contributing: null,
        keySourceFiles: new Map([["src/index.ts", "export const x = 1;"]]),
      });
  const cleanupRepository = overrides.cleanupRepositoryError
    ? vi.fn().mockRejectedValue(overrides.cleanupRepositoryError)
    : vi.fn().mockResolvedValue(undefined);

  const facts = makeRepoFacts();
  const orchestrateAnalysis = vi.fn().mockResolvedValue({
    facts,
    durationMs: 1,
    toolCalls: 2,
    model: "mock-model",
  });
  const prepareOutputDocuments = vi.fn().mockResolvedValue({
    documents: [
      { name: "BOOTCAMP.md", content: "# Bootcamp" },
      { name: "repo_facts.json", content: '{"ok":true}' },
    ],
    facts,
    security: { score: 82, findings: [], sourceFilesScanned: 1 },
    radar: { onboardingRisk: { score: 30, grade: "B", factors: [] } },
    deps: { totalCount: 5 },
    outputTargets: [],
  });
  const writeGeneratedOutputs = vi.fn().mockResolvedValue({ documentCount: 2 });
  const quickAsk = vi.fn().mockResolvedValue("Start with src/index.ts, then run the test task.");
  const applyOutputFormat = vi.fn().mockImplementation((docs) => docs);
  const readFile = vi.fn().mockResolvedValue("# Bootcamp");
  const writeFile = vi.fn().mockResolvedValue(undefined);
  const mkdir = vi.fn().mockResolvedValue(undefined);
  const rm = vi.fn().mockResolvedValue(undefined);

  vi.doMock("../src/ingest.js", () => ({
    parseGitHubUrl,
  }));
  vi.doMock("../src/interactive.js", () => ({ quickAsk }));
  vi.doMock("../src/services/config-resolution.js", async () => ({
    ...(await vi.importActual<typeof import("../src/services/config-resolution.js")>(
      "../src/services/config-resolution.js"
    )),
    resolveRunConfiguration,
  }));
  vi.doMock("../src/services/clone-service.js", () => ({
    cloneRepository,
    scanRepositoryFiles,
    cleanupRepository,
  }));
  vi.doMock("../src/services/analysis-orchestration.js", () => ({
    orchestrateAnalysis,
    prepareOutputDocuments,
  }));
  vi.doMock("../src/services/output-writer.js", () => ({
    writeGeneratedOutputs,
  }));
  vi.doMock("../src/formatter.js", async () => {
    const actual =
      await vi.importActual<typeof import("../src/formatter.js")>("../src/formatter.js");
    return {
      ...actual,
      applyOutputFormat,
    };
  });
  vi.doMock("fs/promises", async () => {
    const actual = await vi.importActual<typeof import("fs/promises")>("fs/promises");
    return {
      ...actual,
      readFile,
      writeFile,
      mkdir,
      rm,
    };
  });

  const { default: express } = await import("express");
  const { registerRoutes, pruneExpiredJobs, startJobPruner, stopJobPruner, cancelAllJobs } =
    await import("../src/web/routes.js");
  const app = express();
  app.use(express.json());
  if (overrides.onAskRequest) {
    const onAskRequest = overrides.onAskRequest;
    app.use((req, _res, next) => {
      if (req.method === "POST" && req.path.endsWith("/ask")) {
        onAskRequest();
      }
      next();
    });
  }
  registerRoutes(app, { reuseAskCheckout: overrides.reuseAskCheckout });

  return {
    app,
    mocks: {
      parseGitHubUrl,
      cloneRepository,
      scanRepositoryFiles,
      cleanupRepository,
      orchestrateAnalysis,
      prepareOutputDocuments,
      writeGeneratedOutputs,
      quickAsk,
      applyOutputFormat,
      readFile,
      writeFile,
      rm,
    },
    pruneExpiredJobs,
    startJobPruner,
    stopJobPruner,
    cancelAllJobs,
  };
}

async function waitForTerminalStatus(app: ReturnType<typeof request>, jobId: string) {
  for (let i = 0; i < 40; i++) {
    const statusResponse = await app.get(`/api/jobs/${jobId}`);
    const status = statusResponse.body.status as string;
    if (status === "complete" || status === "error") {
      return statusResponse;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for job to finish");
}

afterEach(async () => {
  await closeLoopbackServers();
  vi.restoreAllMocks();
});

describe("web routes analysis lifecycle", () => {
  it("completes an analysis job and serves generated files", async () => {
    const { app, mocks } = await setupRoutes();
    const http = request(await listenLoopback(app));

    const startResponse = await http
      .post("/api/analyze")
      .send({ repoUrl: "https://github.com/owner/repo" });

    expect(startResponse.status).toBe(200);
    expect(startResponse.body.jobId).toMatch(
      /^job_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    );

    const jobId = startResponse.body.jobId as string;
    const statusResponse = await waitForTerminalStatus(http, jobId);
    expect(statusResponse.body.status).toBe("complete");
    expect(statusResponse.body.result.files).toContain("BOOTCAMP.md");
    expect(statusResponse.body.result.files).toContain("ANALYSIS_MANIFEST.json");
    expect(statusResponse.body.result.quickstartCommands).toEqual([]);
    expect(statusResponse.body.result.scoreDetails).toEqual({
      security: { findings: 0, scannedFiles: 1 },
      onboardingRisk: { factors: [] },
    });

    const streamResponse = await http.get(`/api/jobs/${jobId}/stream`);
    expect(streamResponse.status).toBe(200);
    expect(streamResponse.text).toContain('"type":"complete"');
    expect(streamResponse.headers["cache-control"]).toContain("no-transform");
    expect(streamResponse.headers["x-accel-buffering"]).toBe("no");

    const fileResponse = await http.get(`/api/jobs/${jobId}/files/BOOTCAMP.md`);
    expect(fileResponse.status).toBe(200);
    expect(fileResponse.text).toContain("Bootcamp");
    // Generated files are served as inert text/plain (stored-XSS defense),
    // never as an active content type the dashboard origin would render.
    expect(fileResponse.headers["content-type"]).toContain("text/plain");

    const previewResponse = await http.get(`/api/jobs/${jobId}/files/BOOTCAMP.md?view=preview`);
    expect(previewResponse.status).toBe(200);
    expect(previewResponse.headers["content-type"]).toContain("application/json");
    expect(previewResponse.body.content).toBe(fileResponse.text);
    expect(previewResponse.body.html).toMatch(/<h1 id="[^"]+">/);
    const jsonPreview = await http.get(`/api/jobs/${jobId}/files/repo_facts.json?view=preview`);
    expect(jsonPreview.body.html).toBeNull();

    const jsonFileResponse = await http.get(`/api/jobs/${jobId}/files/repo_facts.json`);
    expect(jsonFileResponse.status).toBe(200);
    expect(jsonFileResponse.headers["content-type"]).toContain("text/plain");
    expect(jsonFileResponse.headers["content-type"]).not.toContain("application/json");

    const downloadResponse = await http.get(`/api/jobs/${jobId}/download`);
    expect(downloadResponse.status).toBe(200);
    expect(downloadResponse.headers["content-type"]).toContain("application/zip");
    expect(downloadResponse.headers["content-disposition"]).toContain("bootcamp.zip");

    const completedCancelResponse = await http.post(`/api/jobs/${jobId}/cancel`);
    expect(completedCancelResponse.status).toBe(409);

    mocks.quickAsk.mockResolvedValueOnce(
      "Start with src/index.ts. Read [kit](BOOTCAMP.md) or [missing](MISSING.md)."
    );
    const askResponse = await http.post(`/api/jobs/${jobId}/ask`).send({
      question: "Where should I start reading?",
    });
    expect(askResponse.status).toBe(200);
    expect(askResponse.body.answer).toContain("src/index.ts");
    expect(askResponse.body.html).toContain("src/index.ts");
    expect(askResponse.body.html).toContain('<a href="BOOTCAMP.md">kit</a>');
    expect(askResponse.body.html).not.toContain('href="MISSING.md"');
    expect(mocks.quickAsk).toHaveBeenCalledWith(
      "/tmp/mock-routes-repo",
      expect.objectContaining({ fullName: "owner/repo" }),
      expect.anything(),
      "Where should I start reading?",
      false,
      "mock-model"
    );

    expect(mocks.parseGitHubUrl).toHaveBeenCalled();
    expect(mocks.cloneRepository).toHaveBeenCalled();
    expect(mocks.orchestrateAnalysis).toHaveBeenCalled();
    expect(mocks.prepareOutputDocuments).toHaveBeenCalled();
    expect(mocks.writeGeneratedOutputs).toHaveBeenCalled();
  });

  it("marks jobs as error and reports cleanup failures", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { app } = await setupRoutes({
      scanRepositoryFilesError: new Error("scan failed"),
      cleanupRepositoryError: new Error("cleanup failed"),
    });
    const http = request(await listenLoopback(app));

    const startResponse = await http
      .post("/api/analyze")
      .send({ repoUrl: "https://github.com/owner/repo" });
    const jobId = startResponse.body.jobId as string;

    const statusResponse = await waitForTerminalStatus(http, jobId);
    expect(statusResponse.body.status).toBe("error");
    // Client sees a generic message; the raw "scan failed" detail (which for
    // real clone/scan failures embeds git stderr / FS paths) is logged instead.
    expect(statusResponse.body.error).toBe(
      "Analysis failed. Please check the repository URL and try again."
    );
    expect(statusResponse.body.error).not.toContain("scan failed");

    const streamResponse = await http.get(`/api/jobs/${jobId}/stream`);
    expect(streamResponse.status).toBe(200);
    expect(streamResponse.text).toContain('"type":"error"');

    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("[web] Failed to clean up temporary repository:")
    );
  });

  it("rejects unsafe filenames and returns file read errors", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { app, mocks } = await setupRoutes();
    const http = request(await listenLoopback(app));

    const startResponse = await http
      .post("/api/analyze")
      .send({ repoUrl: "https://github.com/owner/repo" });
    const jobId = startResponse.body.jobId as string;
    await waitForTerminalStatus(http, jobId);

    const invalidResponse = await http.get(`/api/jobs/${jobId}/files/sub%5Cfile.md`);
    expect(invalidResponse.status).toBe(400);

    mocks.readFile.mockRejectedValueOnce(new Error("disk failure"));
    const failedReadResponse = await http.get(`/api/jobs/${jobId}/files/BOOTCAMP.md`);
    expect(failedReadResponse.status).toBe(500);
    // Generic message only; the raw FS error (which can leak paths) is logged.
    expect(failedReadResponse.body.error).toBe("Failed to read generated file");
    expect(failedReadResponse.body.error).not.toContain("disk failure");
    expect(errorSpy).toHaveBeenCalled();
  });

  it("cancels every running job on shutdown and waits for checkout cleanup", async () => {
    const { app, mocks, cancelAllJobs } = await setupRoutes();
    const http = request(await listenLoopback(app));
    let finishModelRun: (() => void) | undefined;
    mocks.orchestrateAnalysis.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishModelRun = () =>
            resolve({ facts: makeRepoFacts(), durationMs: 1, toolCalls: 0, model: "mock-model" });
        })
    );

    const startResponse = await http
      .post("/api/analyze")
      .send({ repoUrl: "https://github.com/owner/repo" });
    const jobId = startResponse.body.jobId as string;
    await vi.waitFor(() => expect(finishModelRun).toBeDefined());

    let settled = false;
    const cancelled = cancelAllJobs().then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    // The run only observes cancellation at its next phase boundary.
    expect(settled).toBe(false);
    expect(mocks.cleanupRepository).not.toHaveBeenCalled();

    finishModelRun!();
    await cancelled;

    const status = await http.get(`/api/jobs/${jobId}`);
    expect(status.body.status).toBe("cancelled");
    expect(mocks.cleanupRepository).toHaveBeenCalledWith("/tmp/mock-routes-repo");
    expect(mocks.prepareOutputDocuments).not.toHaveBeenCalled();
    const stream = await http.get(`/api/jobs/${jobId}/stream`);
    expect(stream.text).toContain("Cancellation requested");
    expect(stream.text).toContain('"type":"cancelled"');

    // Nothing left to cancel: resolves immediately and leaves finished jobs alone.
    await cancelAllJobs();
    expect((await http.get(`/api/jobs/${jobId}`)).body.status).toBe("cancelled");
  });

  it("returns a clear error for cancelling an unknown job", async () => {
    const { app } = await setupRoutes();
    const response = await request(await listenLoopback(app)).post("/api/jobs/job_missing/cancel");
    expect(response.status).toBe(404);
    expect(response.body.error).toBe("Job not found");
  });

  it("returns a clear error for asking an unknown job", async () => {
    const { app } = await setupRoutes();
    const response = await request(await listenLoopback(app))
      .post("/api/jobs/job_missing/ask")
      .send({ question: "" });
    expect(response.status).toBe(404);
  });

  it("clamps and allowlists client-supplied options", async () => {
    const { app, mocks } = await setupRoutes();
    const http = request(await listenLoopback(app));

    const startResponse = await http.post("/api/analyze").send({
      repoUrl: "https://github.com/owner/repo",
      options: {
        maxFiles: 5_000_000,
        fullClone: true,
        focus: "not-a-real-focus",
        format: "exe",
      },
    });
    const jobId = startResponse.body.jobId as string;
    const statusResponse = await waitForTerminalStatus(http, jobId);

    // Invalid enum values are allowlisted back to safe defaults, so the job
    // still completes rather than erroring on the attacker-supplied payload.
    expect(statusResponse.body.status).toBe("complete");
    // maxFiles is clamped to the web ceiling, not the 5,000,000 requested.
    expect(mocks.scanRepositoryFiles).toHaveBeenCalledWith(
      "/tmp/mock-routes-repo",
      DEFAULT_MAX_FILES
    );
    // fullClone is forced off regardless of the request payload.
    expect(mocks.cloneRepository).toHaveBeenCalledWith(expect.anything(), undefined, false);
  });

  it("starts and stops the job pruner idempotently", async () => {
    const { startJobPruner, stopJobPruner } = await setupRoutes();

    expect(() => {
      startJobPruner();
      startJobPruner();
      stopJobPruner();
      stopJobPruner();
    }).not.toThrow();
  });

  it("removes expired jobs and their generated artifacts", async () => {
    const { app, mocks, pruneExpiredJobs } = await setupRoutes();
    const http = request(await listenLoopback(app));
    const startResponse = await http
      .post("/api/analyze")
      .send({ repoUrl: "https://github.com/owner/repo" });
    const jobId = startResponse.body.jobId as string;
    await waitForTerminalStatus(http, jobId);

    await pruneExpiredJobs(Date.now() + 31 * 60 * 1000);

    expect(mocks.rm).toHaveBeenCalledWith(expect.stringContaining(jobId), {
      recursive: true,
      force: true,
    });
    expect((await http.get(`/api/jobs/${jobId}`)).status).toBe(404);
  });

  it("caches exact trimmed follow-up questions while keeping case and internal whitespace distinct", async () => {
    const { app, mocks } = await setupRoutes();
    const http = request(await listenLoopback(app));
    const startResponse = await http
      .post("/api/analyze")
      .send({ repoUrl: "https://github.com/owner/repo" });
    const jobId = startResponse.body.jobId as string;
    await waitForTerminalStatus(http, jobId);

    mocks.cloneRepository.mockClear();
    mocks.quickAsk
      .mockResolvedValueOnce("Answer for src/Foo.ts.")
      .mockResolvedValueOnce("Answer for src/foo.ts.")
      .mockResolvedValueOnce("Answer with double space.");

    const first = await http
      .post(`/api/jobs/${jobId}/ask`)
      .send({ question: "Explain src/Foo.ts" });
    expect(first.status).toBe(200);
    expect(first.body.cached).toBeUndefined();
    expect(mocks.cloneRepository).toHaveBeenCalledTimes(1);
    expect(mocks.quickAsk).toHaveBeenCalledTimes(1);

    const exactRepeat = await http
      .post(`/api/jobs/${jobId}/ask`)
      .send({ question: "  Explain src/Foo.ts  " });
    expect(exactRepeat.status).toBe(200);
    expect(exactRepeat.body.cached).toBe(true);
    expect(exactRepeat.body.answer).toBe("Answer for src/Foo.ts.");
    expect(mocks.cloneRepository).toHaveBeenCalledTimes(1);
    expect(mocks.quickAsk).toHaveBeenCalledTimes(1);

    const differentCase = await http
      .post(`/api/jobs/${jobId}/ask`)
      .send({ question: "Explain src/foo.ts" });
    expect(differentCase.status).toBe(200);
    expect(differentCase.body.cached).toBeUndefined();
    expect(differentCase.body.answer).toBe("Answer for src/foo.ts.");
    expect(mocks.quickAsk).toHaveBeenCalledTimes(2);

    const differentSpacing = await http
      .post(`/api/jobs/${jobId}/ask`)
      .send({ question: "Explain  src/Foo.ts" });
    expect(differentSpacing.status).toBe(200);
    expect(differentSpacing.body.cached).toBeUndefined();
    expect(differentSpacing.body.answer).toBe("Answer with double space.");
    expect(mocks.quickAsk).toHaveBeenCalledTimes(3);
  });

  it("reuses one follow-up checkout across distinct questions when reuseAskCheckout is enabled and cleans it on expiry", async () => {
    const { app, mocks, pruneExpiredJobs } = await setupRoutes({ reuseAskCheckout: true });
    const http = request(await listenLoopback(app));
    const startResponse = await http
      .post("/api/analyze")
      .send({ repoUrl: "https://github.com/owner/repo" });
    const jobId = startResponse.body.jobId as string;
    await waitForTerminalStatus(http, jobId);

    mocks.cloneRepository.mockClear();
    mocks.cleanupRepository.mockClear();
    mocks.quickAsk.mockResolvedValueOnce("Answer one.").mockResolvedValueOnce("Answer two.");

    const q1 = await http.post(`/api/jobs/${jobId}/ask`).send({ question: "First question?" });
    const q2 = await http.post(`/api/jobs/${jobId}/ask`).send({ question: "Second question?" });
    expect(q1.status).toBe(200);
    expect(q2.status).toBe(200);
    expect(mocks.cloneRepository).toHaveBeenCalledTimes(1);
    expect(mocks.quickAsk).toHaveBeenCalledTimes(2);
    expect(mocks.cleanupRepository).not.toHaveBeenCalled();

    await pruneExpiredJobs(Date.now() + 31 * 60 * 1000);
    expect(mocks.cleanupRepository).toHaveBeenCalledWith("/tmp/mock-routes-repo");
  });

  it("shares one clone across concurrent first follow-up questions without leaking checkouts", async () => {
    let askHits = 0;
    let secondAskArrived!: () => void;
    const secondAskArrivedPromise = new Promise<void>((resolve) => {
      secondAskArrived = resolve;
    });
    const { app, mocks, pruneExpiredJobs } = await setupRoutes({
      reuseAskCheckout: true,
      onAskRequest: () => {
        askHits++;
        if (askHits === 2) secondAskArrived();
      },
    });
    const http = request(await listenLoopback(app));
    const startResponse = await http
      .post("/api/analyze")
      .send({ repoUrl: "https://github.com/owner/repo" });
    const jobId = startResponse.body.jobId as string;
    await waitForTerminalStatus(http, jobId);

    mocks.cloneRepository.mockClear();
    mocks.cleanupRepository.mockClear();

    let cloneStarted!: () => void;
    const cloneStartedPromise = new Promise<void>((resolve) => {
      cloneStarted = resolve;
    });
    let releaseClone!: (repoPath: string) => void;
    const cloneGate = new Promise<string>((resolve) => {
      releaseClone = resolve;
    });
    mocks.cloneRepository.mockImplementation(async () => {
      cloneStarted();
      return cloneGate;
    });
    mocks.quickAsk.mockImplementation(async (_path, _info, _scan, question: string) => {
      return `Answered: ${question}`;
    });

    const req1 = Promise.resolve(
      http.post(`/api/jobs/${jobId}/ask`).send({ question: "Concurrent one?" })
    );
    await cloneStartedPromise;
    const req2 = Promise.resolve(
      http.post(`/api/jobs/${jobId}/ask`).send({ question: "Concurrent two?" })
    );
    await secondAskArrivedPromise;
    // Allow Express rate-limit middleware to hand req2 into the /ask handler
    // while cloneGate is still pending so both requests overlap on init.
    await new Promise((resolve) => setImmediate(resolve));
    expect(mocks.cloneRepository).toHaveBeenCalledTimes(1);

    releaseClone("/tmp/mock-shared-checkout");

    const [res1, res2] = await Promise.all([req1, req2]);
    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);
    expect(res1.body.answer).toBe("Answered: Concurrent one?");
    expect(res2.body.answer).toBe("Answered: Concurrent two?");
    expect(mocks.cloneRepository).toHaveBeenCalledTimes(1);
    expect(mocks.cleanupRepository).not.toHaveBeenCalled();

    await pruneExpiredJobs(Date.now() + 31 * 60 * 1000);
    expect(mocks.cleanupRepository).toHaveBeenCalledTimes(1);
    expect(mocks.cleanupRepository).toHaveBeenCalledWith("/tmp/mock-shared-checkout");
  });

  it("defers shared checkout cleanup on job expiry until all active follow-up requests finish", async () => {
    const { app, mocks, pruneExpiredJobs } = await setupRoutes({ reuseAskCheckout: true });
    const http = request(await listenLoopback(app));
    const startResponse = await http
      .post("/api/analyze")
      .send({ repoUrl: "https://github.com/owner/repo" });
    const jobId = startResponse.body.jobId as string;
    await waitForTerminalStatus(http, jobId);

    mocks.cloneRepository.mockClear();
    mocks.cleanupRepository.mockClear();

    const resolvers: Array<(answer: string) => void> = [];
    let bothInQuickAsk!: () => void;
    const bothInQuickAskPromise = new Promise<void>((resolve) => {
      bothInQuickAsk = resolve;
    });
    mocks.quickAsk.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          resolvers.push(resolve);
          if (resolvers.length === 2) bothInQuickAsk();
        })
    );

    const req1 = Promise.resolve(
      http.post(`/api/jobs/${jobId}/ask`).send({ question: "In-flight one?" })
    );
    const req2 = Promise.resolve(
      http.post(`/api/jobs/${jobId}/ask`).send({ question: "In-flight two?" })
    );
    await bothInQuickAskPromise;

    await pruneExpiredJobs(Date.now() + 31 * 60 * 1000);
    expect((await http.get(`/api/jobs/${jobId}`)).status).toBe(404);
    expect(mocks.cleanupRepository).not.toHaveBeenCalled();

    resolvers[0]("First done.");
    const res1 = await req1;
    expect(res1.status).toBe(200);
    expect(res1.body.answer).toBe("First done.");
    expect(mocks.cleanupRepository).not.toHaveBeenCalled();

    resolvers[1]("Second done.");
    const res2 = await req2;
    expect(res2.status).toBe(200);
    expect(res2.body.answer).toBe("Second done.");
    expect(mocks.cleanupRepository).toHaveBeenCalledTimes(1);
    expect(mocks.cleanupRepository).toHaveBeenCalledWith("/tmp/mock-routes-repo");
  });
});
