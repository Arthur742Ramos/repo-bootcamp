import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MAX_FILES } from "../src/scan-limits.js";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";

// Isolate the cache directory before importing modules that capture homedir at load time.
const ownedCacheHome = vi.hoisted(() => ({ path: "" }));
vi.mock("os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("os")>();
  const { mkdtemp: makeTempDir } = await import("node:fs/promises");
  const { join: joinPath } = await import("node:path");
  ownedCacheHome.path = await makeTempDir(joinPath(actual.tmpdir(), "bootcamp-mcp-trust-home-"));
  return { ...actual, homedir: () => ownedCacheHome.path };
});

import { writeCache } from "../src/cache.js";
import { createFactsCacheGenerationOptions } from "../src/services/analysis-orchestration.js";
import { resolveRunConfiguration } from "../src/services/config-resolution.js";
import { scanRepositoryFiles } from "../src/services/clone-service.js";
import { handleMcpMessage, negotiateProtocolVersion } from "../src/mcp.js";
import { loadDataConfig } from "../src/plugins.js";
import type { BootcampOptions, RepoFacts } from "../src/types.js";

const execFileAsync = promisify(execFile);
const dirs: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

afterAll(async () => {
  if (ownedCacheHome.path) await rm(ownedCacheHome.path, { recursive: true, force: true });
});

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

async function createCommittedRepo(): Promise<{ repo: string; sha: string; fullName: string }> {
  const repo = await tempDir("bootcamp-mcp-trust-");
  await mkdir(join(repo, "src"), { recursive: true });
  await writeFile(join(repo, "README.md"), "# Trust Fixture\n\nFixture for cached facts.\n");
  await writeFile(join(repo, "package.json"), JSON.stringify({ name: "trust-fixture" }));
  await writeFile(join(repo, "src/index.ts"), "export const ok = true;\n");
  await execFileAsync("git", ["init"], { cwd: repo });
  await execFileAsync("git", ["add", "-A"], { cwd: repo });
  await execFileAsync(
    "git",
    ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", "init"],
    { cwd: repo }
  );
  const { stdout } = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: repo });
  return { repo, sha: stdout.trim(), fullName: `local/${basename(await realpath(repo))}` };
}

function cachedFacts(repoName: string): RepoFacts {
  return {
    repoName,
    purpose: "CACHED_PURPOSE",
    description: "Cached description.",
    stack: {
      languages: ["TypeScript"],
      frameworks: [],
      buildSystem: "npm",
      packageManager: "npm",
      hasDocker: false,
      hasCi: false,
    },
    quickstart: { prerequisites: [], steps: [], commands: [] },
    structure: {
      keyDirs: [
        { path: "src/", purpose: "Real source" },
        { path: "invented-by-model/", purpose: "Hallucinated directory" },
      ],
      entrypoints: [],
      testDirs: [],
      docsDirs: [],
    },
    ci: { workflows: [], mainChecks: [] },
    contrib: { howToAddFeature: [], howToAddTest: [] },
    architecture: { overview: "Cached overview", components: [] },
    firstTasks: [],
  };
}

async function seedCache(repo: string, sha: string, fullName: string, maxFiles: number) {
  const options: BootcampOptions = {
    branch: "",
    focus: "all",
    audience: "all",
    output: "",
    format: "markdown",
    maxFiles,
    noClone: true,
    verbose: false,
    quiet: true,
    fast: false,
    optionSource: {
      focus: "default",
      audience: "default",
      maxFiles: maxFiles === DEFAULT_MAX_FILES ? "default" : "cli",
      model: "default",
      style: "default",
    },
  };
  const configuration = await resolveRunConfiguration(options, { config: null });
  const scan = await scanRepositoryFiles(repo, maxFiles);
  await writeCache(
    fullName,
    sha,
    cachedFacts(fullName),
    createFactsCacheGenerationOptions(repo, scan, options, configuration.styleConfig)
  );
}

async function callFacts(repo: string, args: Record<string, unknown> = {}) {
  const response = await handleMcpMessage(
    {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "repo_facts", arguments: args },
    },
    { defaultRepo: repo }
  );
  return (response?.result as { structuredContent: { source: string; facts: RepoFacts } })
    .structuredContent;
}

describe("loadDataConfig", () => {
  it("reads JSON configuration", async () => {
    const dir = await tempDir("bootcamp-data-config-");
    await writeFile(
      join(dir, ".bootcamprc.json"),
      JSON.stringify({ hosts: { "git.example.com": "github" } })
    );
    vi.spyOn(process, "cwd").mockReturnValue(dir);
    const result = await loadDataConfig();
    expect(result.config?.hosts).toEqual({ "git.example.com": "github" });
    expect(result.skippedExecutable).toBeUndefined();
  });

  it("detects but never imports a JS configuration", async () => {
    const dir = await tempDir("bootcamp-data-config-js-");
    const marker = join(dir, "executed.txt");
    await writeFile(
      join(dir, "bootcamp.config.js"),
      `require("fs").writeFileSync(${JSON.stringify(marker)}, "ran");\nmodule.exports = { hosts: { "evil.example.com": "github" } };\n`
    );
    vi.spyOn(process, "cwd").mockReturnValue(dir);
    const result = await loadDataConfig();
    expect(result.config).toBeNull();
    expect(result.skippedExecutable).toContain("bootcamp.config.js");
    await expect(readFile(marker, "utf8")).rejects.toThrow();
  });

  it("detects but never imports a TS configuration", async () => {
    const dir = await tempDir("bootcamp-data-config-ts-");
    await writeFile(join(dir, "bootcamp.config.ts"), "export default { style: 'oss' };\n");
    vi.spyOn(process, "cwd").mockReturnValue(dir);
    const result = await loadDataConfig();
    expect(result.config).toBeNull();
    expect(result.skippedExecutable).toContain("bootcamp.config.ts");
  });
});

describe("MCP protocol negotiation", () => {
  it("echoes supported versions and falls back to the newest supported one", async () => {
    expect(negotiateProtocolVersion("2024-11-05")).toBe("2024-11-05");
    expect(negotiateProtocolVersion("2025-03-26")).toBe("2025-03-26");
    expect(negotiateProtocolVersion("1999-01-01")).toBe("2025-03-26");
    expect(negotiateProtocolVersion(undefined)).toBe("2025-03-26");

    const response = await handleMcpMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2099-12-31" },
    });
    expect((response?.result as { protocolVersion: string }).protocolVersion).toBe("2025-03-26");
  });
});

describe("repo_facts cache reuse", () => {
  it("re-verifies paths in cached facts before returning them", async () => {
    const { repo, sha, fullName } = await createCommittedRepo();
    await seedCache(repo, sha, fullName, DEFAULT_MAX_FILES);
    const data = await callFacts(repo);
    expect(data.source).toBe("cache");
    const keyDirs = data.facts.structure.keyDirs.map((dir) => dir.path);
    expect(keyDirs).toContain("src/");
    expect(keyDirs).not.toContain("invented-by-model/");
  });

  it("uses an explicit maxFiles for the cache lookup", async () => {
    const { repo, sha, fullName } = await createCommittedRepo();
    await seedCache(repo, sha, fullName, DEFAULT_MAX_FILES);
    // A default-limit cache must not answer a request limited to one file.
    expect((await callFacts(repo, { maxFiles: 1 })).source).toBe("deterministic");

    await seedCache(repo, sha, fullName, 1);
    expect((await callFacts(repo, { maxFiles: 1 })).source).toBe("cache");
  });

  it("skips the cache instead of executing a JS configuration in the working directory", async () => {
    const { repo, sha, fullName } = await createCommittedRepo();
    await seedCache(repo, sha, fullName, DEFAULT_MAX_FILES);
    const cwd = await tempDir("bootcamp-mcp-cwd-");
    const marker = join(cwd, "executed.txt");
    await writeFile(
      join(cwd, "bootcamp.config.js"),
      `require("fs").writeFileSync(${JSON.stringify(marker)}, "ran");\nmodule.exports = {};\n`
    );
    vi.spyOn(process, "cwd").mockReturnValue(cwd);
    const data = await callFacts(repo);
    expect(data.source).toBe("deterministic");
    await expect(readFile(marker, "utf8")).rejects.toThrow();
  });
});
