import type { MockInstance } from "vitest";
import { DEFAULT_MAX_FILES } from "../src/scan-limits.js";
import { describe, it, expect, vi, beforeEach } from "vitest";

import type { RepoHealth } from "../src/health.js";
import type { CodebaseMetrics } from "../src/metrics.js";
import type { SecurityAnalysis } from "../src/security.js";

vi.mock("chalk", () => {
  const makeChalk = (): any =>
    new Proxy((...args: any[]) => args.join(""), {
      get: () => makeChalk(),
      apply: (_t: any, _a: any, args: any[]) => args.join(""),
    });
  return { default: makeChalk() };
});

const mockCleanup = vi.fn().mockResolvedValue(undefined);
const resolveRepoMock = vi.fn();
vi.mock("../src/repo-resolver.js", () => ({
  resolveRepo: (...args: any[]) => resolveRepoMock(...args),
}));

const scanMock = vi.fn();
vi.mock("../src/services/clone-service.js", () => ({
  scanRepositoryFiles: (...args: any[]) => scanMock(...args),
}));

const computeRepoHealthMock = vi.fn();
vi.mock("../src/health.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/health.js")>();
  return { ...actual, computeRepoHealth: (...a: any[]) => computeRepoHealthMock(...a) };
});

const computeCodebaseMetricsMock = vi.fn();
vi.mock("../src/metrics.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/metrics.js")>();
  return { ...actual, computeCodebaseMetrics: (...a: any[]) => computeCodebaseMetricsMock(...a) };
});

const analyzeSecurityPatternsMock = vi.fn();
vi.mock("../src/security.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/security.js")>();
  return { ...actual, analyzeSecurityPatterns: (...a: any[]) => analyzeSecurityPatternsMock(...a) };
});

const extractDependenciesMock = vi.fn();
vi.mock("../src/deps.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/deps.js")>();
  return { ...actual, extractDependencies: (...a: any[]) => extractDependenciesMock(...a) };
});

const generateTechRadarMock = vi.fn();
vi.mock("../src/radar.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/radar.js")>();
  return { ...actual, generateTechRadar: (...a: any[]) => generateTechRadarMock(...a) };
});

const readScanBaselineMock = vi.fn();
vi.mock("../src/scan-baseline.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/scan-baseline.js")>();
  return { ...actual, readScanBaseline: (...a: any[]) => readScanBaselineMock(...a) };
});

vi.mock("fs/promises", () => ({
  readFile: vi.fn().mockRejectedValue(new Error("no package.json")),
}));

import { runScanCommand, combinedScores } from "../src/commands/scan-command.js";

function makeHealth(score: number): RepoHealth {
  return {
    score,
    grade: score >= 80 ? "B" : "F",
    earnedWeight: 8,
    totalWeight: 10,
    passCount: 10,
    warnCount: 1,
    failCount: 2,
    checks: [],
    recommendations: ["Add a CODE_OF_CONDUCT.md"],
  } as unknown as RepoHealth;
}

function makeMetrics(score: number): CodebaseMetrics {
  return {
    totalFiles: 50,
    totalBytes: 1000,
    sourceFiles: 20,
    sourceBytes: 800,
    testFiles: 12,
    docFiles: 4,
    configFiles: 5,
    otherFiles: 9,
    averageFileBytes: 20,
    medianFileBytes: 15,
    testToSourceRatio: 0.6,
    languages: [],
    hotspots: [],
    directories: [],
    sizeClass: "small",
    approachability: {
      score,
      grade: score >= 80 ? "B" : "F",
      factors: ["Above-average file size"],
    },
  };
}

function makeSecurity(score: number): SecurityAnalysis {
  return {
    score,
    authPatterns: [],
    securityDeps: [],
    findings: [
      {
        category: "x",
        title: "SQL injection risk",
        description: "",
        severity: "high",
        recommendation: "Parameterize",
      },
    ],
    secretsHandling: { envFiles: [], configFiles: [], gitignoreSecrets: true, hasEnvExample: true },
    headers: { hasHelmet: true, hasCors: true, hasCSP: true },
    hasRateLimiting: true,
    hasInputValidation: true,
    hasSqlInjectionPrevention: false,
  };
}

function remoteSource() {
  return {
    path: "/tmp/cloned-repo",
    isLocal: false,
    repoName: "repo",
    repoInfo: { owner: "test", repo: "repo", fullName: "test/repo" },
    cleanup: () => mockCleanup(),
  };
}

describe("combinedScores", () => {
  it("extracts the three headline scores and the lowest", () => {
    const scores = combinedScores(makeHealth(88), makeMetrics(82), makeSecurity(100));
    expect(scores).toEqual({ health: 88, metrics: 82, security: 100, lowest: 82 });
  });

  it("picks security as lowest when it is the worst", () => {
    const scores = combinedScores(makeHealth(90), makeMetrics(85), makeSecurity(40));
    expect(scores.lowest).toBe(40);
  });
});

describe("runScanCommand", () => {
  const mockExit = vi.spyOn(process, "exit").mockImplementation((() => {
    throw new Error("process.exit");
  }) as any);
  let logSpy: MockInstance<typeof console.log>;
  let errorSpy: MockInstance<typeof console.error>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockExit.mockClear();
    logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    scanMock.mockResolvedValue({
      files: [],
      readme: null,
      contributing: null,
      stack: { languages: [] },
    });
    computeRepoHealthMock.mockReturnValue(makeHealth(88));
    computeCodebaseMetricsMock.mockReturnValue(makeMetrics(82));
    analyzeSecurityPatternsMock.mockResolvedValue(makeSecurity(100));
    extractDependenciesMock.mockResolvedValue(null);
    generateTechRadarMock.mockReturnValue({
      modern: [],
      stable: [],
      legacy: [],
      risky: [],
      onboardingRisk: { score: 20, grade: "A", factors: ["Missing CONTRIBUTING guide"] },
    });
    resolveRepoMock.mockResolvedValue(remoteSource());
  });

  it("runs all three analyses from one scan and prints a combined report", async () => {
    await runScanCommand("https://github.com/test/repo", {});
    expect(scanMock).toHaveBeenCalledTimes(1);
    expect(computeRepoHealthMock).toHaveBeenCalled();
    expect(computeCodebaseMetricsMock).toHaveBeenCalled();
    expect(analyzeSecurityPatternsMock).toHaveBeenCalled();
    expect(mockCleanup).toHaveBeenCalled();
  });

  it("emits combined JSON with all three reports and a score summary", async () => {
    await runScanCommand("https://github.com/test/repo", { json: true });
    const printed = logSpy.mock.calls.map((c) => String(c[0])).join("\n");
    const parsed = JSON.parse(printed);
    expect(parsed.repo).toBe("test/repo");
    expect(parsed.scanTruncated).toBe(false);
    expect(parsed.scores.health.score).toBe(88);
    expect(parsed.scores.metrics.score).toBe(82);
    expect(parsed.scores.security.score).toBe(100);
    expect(parsed.scores.onboardingRisk.score).toBe(20);
    expect(parsed.scores.lowest).toBe(82);
    expect(parsed.health).toBeDefined();
    expect(parsed.metrics).toBeDefined();
    expect(parsed.security).toBeDefined();
    expect(parsed.onboardingRisk).toBeDefined();
  });

  it("exits non-zero with --check when the lowest score is below the minimum", async () => {
    computeCodebaseMetricsMock.mockReturnValue(makeMetrics(50));
    await expect(
      runScanCommand("https://github.com/test/repo", { check: true, minScore: 70 })
    ).rejects.toThrow("process.exit");
    expect(mockExit).toHaveBeenCalledWith(1);
    expect(mockCleanup).toHaveBeenCalled();
  });

  it("does not exit with --check when all three meet the minimum", async () => {
    await runScanCommand("https://github.com/test/repo", { check: true, minScore: 70 });
    expect(mockExit).not.toHaveBeenCalled();
  });

  it.each([false, true])("reports a partial scan and only fails with --check=%s", async (check) => {
    scanMock.mockResolvedValueOnce({ files: [{}], stack: { languages: [] }, scanTruncated: true });
    const run = runScanCommand("https://github.com/test/repo", {
      json: true,
      check,
      minScore: 0,
      maxFiles: 1,
    });
    if (check) {
      await expect(run).rejects.toThrow("process.exit");
      expect(mockExit).toHaveBeenCalledWith(1);
    } else {
      await run;
      expect(mockExit).not.toHaveBeenCalled();
    }
    expect(scanMock).toHaveBeenCalledWith("/tmp/cloned-repo", 1, undefined);
    expect(JSON.parse(String(logSpy.mock.calls[0]?.[0])).scanTruncated).toBe(true);
    expect(mockCleanup).toHaveBeenCalled();
  });

  it("warns in the human report when scores are provisional", async () => {
    scanMock.mockResolvedValueOnce({ files: [{}], stack: { languages: [] }, scanTruncated: true });
    await runScanCommand("https://github.com/test/repo", { maxFiles: 1 });
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("Scores are provisional"));
  });

  it.each([false, true])(
    "treats an incomplete file walk as partial and only fails with --check=%s",
    async (check) => {
      scanMock.mockResolvedValueOnce({
        files: [{}],
        stack: { languages: [] },
        scanTruncated: false,
        scanWalkIncomplete: true,
      });
      const run = runScanCommand("https://github.com/test/repo", {
        json: true,
        check,
        minScore: 0,
      });
      if (check) {
        await expect(run).rejects.toThrow("process.exit");
        expect(mockExit).toHaveBeenCalledWith(1);
      } else {
        await run;
        expect(mockExit).not.toHaveBeenCalled();
      }
      const parsed = JSON.parse(String(logSpy.mock.calls[0]?.[0]));
      expect(parsed).toMatchObject({ scanTruncated: false, scanWalkIncomplete: true });
    }
  );

  it("warns in the human report when the file walk was incomplete", async () => {
    scanMock.mockResolvedValueOnce({
      files: [{}],
      stack: { languages: [] },
      scanWalkIncomplete: true,
    });
    await runScanCommand("https://github.com/test/repo", {});
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("could not be read"));
    expect(mockExit).not.toHaveBeenCalled();
  });

  it.each([{ scanTruncated: true }, { scanWalkIncomplete: true }])(
    "refuses a baseline comparison for a partial scan: %j",
    async (partial) => {
      readScanBaselineMock.mockImplementationOnce(async (_path: string, metadata: unknown) => ({
        metadata,
        repo: "test/repo",
        filesScanned: 0,
        scores: {
          health: { score: 88 },
          metrics: { score: 82 },
          security: { score: 100 },
          onboardingRisk: { score: 20 },
        },
        health: { checks: [] },
      }));
      scanMock.mockResolvedValueOnce({ files: [{}], stack: { languages: [] }, ...partial });
      await expect(
        runScanCommand("https://github.com/test/repo", { baseline: "/tmp/base.json" })
      ).rejects.toThrow("process.exit");
      expect(mockExit).toHaveBeenCalledWith(1);
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining("Baseline comparison was not performed")
      );
      const printed = logSpy.mock.calls.map((c) => String(c[0])).join("\n");
      expect(printed).not.toContain("Baseline: ");
    }
  );

  it("records a normalized, order-insensitive scope for baseline validation", async () => {
    readScanBaselineMock.mockRejectedValueOnce(new Error("stop"));
    await expect(
      runScanCommand("https://github.com/test/repo", {
        baseline: "/tmp/base.json",
        subdir: "./packages//a/./",
        exclude: ["z/**", "a/**", "z/**"],
      })
    ).rejects.toThrow("process.exit");
    expect(readScanBaselineMock).toHaveBeenCalledWith(
      "/tmp/base.json",
      expect.objectContaining({ scope: { subdir: "packages/a", exclude: ["a/**", "z/**"] } })
    );
    readScanBaselineMock.mockRejectedValueOnce(new Error("stop"));
    await expect(
      runScanCommand("https://github.com/test/repo", { baseline: "/tmp/base.json", subdir: "." })
    ).rejects.toThrow("process.exit");
    expect(readScanBaselineMock).toHaveBeenLastCalledWith(
      "/tmp/base.json",
      expect.objectContaining({ scope: { exclude: [] } })
    );
  });

  it("keeps the temporary clone with --keep-temp for remote repos", async () => {
    await runScanCommand("https://github.com/test/repo", { keepTemp: true });
    expect(mockCleanup).not.toHaveBeenCalled();
  });

  it("exits non-zero and cleans up when scanning fails", async () => {
    scanMock.mockRejectedValueOnce(new Error("scan boom"));
    await expect(runScanCommand("https://github.com/test/repo", {})).rejects.toThrow(
      "process.exit"
    );
    expect(errorSpy).toHaveBeenCalled();
    expect(mockCleanup).toHaveBeenCalled();
  });

  it("exits 1 when the repository cannot be resolved", async () => {
    resolveRepoMock.mockRejectedValueOnce(new Error("nope"));
    await expect(runScanCommand("https://github.com/test/repo", {})).rejects.toThrow(
      "process.exit"
    );
    expect(mockExit).toHaveBeenCalledWith(1);
  });

  it("forwards --exclude and rejects escaping --subdir", async () => {
    await runScanCommand("https://github.com/test/repo", {
      json: true,
      exclude: ["dist/**", "fixtures/**"],
    });
    expect(scanMock).toHaveBeenCalledWith("/tmp/cloned-repo", DEFAULT_MAX_FILES, {
      exclude: ["dist/**", "fixtures/**"],
    });

    await expect(
      runScanCommand("https://github.com/test/repo", { subdir: "../outside" })
    ).rejects.toThrow("process.exit");
    expect(mockExit).toHaveBeenCalledWith(1);
  });

  it("emits exhaustive SARIF and exits non-zero on truncated scans even without --check", async () => {
    await runScanCommand("https://github.com/test/repo", { format: "sarif" });
    expect(analyzeSecurityPatternsMock).toHaveBeenCalledWith("/tmp/cloned-repo", [], undefined, {
      maxSourceFiles: Infinity,
    });
    const completeSarif = JSON.parse(String(logSpy.mock.calls[0]?.[0]));
    expect(completeSarif.version).toBe("2.1.0");
    expect(completeSarif.runs[0].invocations).toEqual([{ executionSuccessful: true }]);
    expect(mockExit).not.toHaveBeenCalled();

    logSpy.mockClear();
    scanMock.mockResolvedValueOnce({ files: [{}], stack: { languages: [] }, scanTruncated: true });
    await expect(
      runScanCommand("https://github.com/test/repo", { format: "sarif", maxFiles: 1 })
    ).rejects.toThrow("process.exit");
    expect(mockExit).toHaveBeenCalledWith(1);
    const truncatedSarif = JSON.parse(String(logSpy.mock.calls[0]?.[0]));
    expect(truncatedSarif.runs[0].invocations[0].executionSuccessful).toBe(false);
    expect(truncatedSarif.runs[0].invocations[0].toolExecutionNotifications).toHaveLength(1);
  });
});
