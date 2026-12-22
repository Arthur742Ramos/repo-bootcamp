import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MAX_FILES } from "../src/scan-limits.js";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { PassThrough } from "node:stream";
import { promisify } from "node:util";

// Isolate the cache directory before importing modules that capture homedir at load time.
const ownedCacheHome = vi.hoisted(() => ({ path: "" }));
vi.mock("os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("os")>();
  const { mkdtemp: makeTempDir } = await import("node:fs/promises");
  const { join: joinPath } = await import("node:path");
  ownedCacheHome.path = await makeTempDir(joinPath(actual.tmpdir(), "bootcamp-mcp-cache-home-"));
  return { ...actual, homedir: () => ownedCacheHome.path };
});

import { writeCache } from "../src/cache.js";
import { createFactsCacheGenerationOptions } from "../src/services/analysis-orchestration.js";
import { resolveRunConfiguration } from "../src/services/config-resolution.js";
import { scanRepositoryFiles } from "../src/services/clone-service.js";
import { handleMcpMessage, MCP_TOOLS, startMcpServer } from "../src/mcp.js";
import type { BootcampOptions, RepoFacts } from "../src/types.js";

const execFileAsync = promisify(execFile);
const dirs: string[] = [];

async function createSampleRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "bootcamp-mcp-"));
  dirs.push(dir);
  await mkdir(join(dir, "src"), { recursive: true });
  await mkdir(join(dir, ".github"), { recursive: true });
  await writeFile(join(dir, "README.md"), "# MCP Fixture\n\nSample service for MCP testing.\n");
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({
      name: "mcp-fixture",
      scripts: { test: "vitest run", build: "tsc" },
      dependencies: { express: "^5.0.0" },
    })
  );
  await writeFile(join(dir, "src/util.ts"), "export const answer = 42;\n");
  await writeFile(
    join(dir, "src/index.ts"),
    'import { answer } from "./util.js";\nexport { answer };\n'
  );
  await writeFile(join(dir, ".github/CODEOWNERS"), "* @core-team\n/src/ @src-owner\n");
  return dir;
}

function makeCachedFacts(repoFullName: string): RepoFacts {
  return {
    repoName: repoFullName,
    purpose: "WHOLE_REPO_CACHED_PURPOSE",
    description: "Cached whole-repo description for the root repository.",
    stack: {
      languages: ["TypeScript"],
      frameworks: [],
      buildSystem: "npm",
      packageManager: "npm",
      hasDocker: false,
      hasCi: false,
    },
    quickstart: {
      prerequisites: ["Node.js"],
      steps: ["npm install"],
      commands: [{ name: "root-only", command: "npm run root-only", source: "package.json" }],
    },
    structure: {
      keyDirs: [{ path: "src/", purpose: "Root source" }],
      entrypoints: [],
      testDirs: [],
      docsDirs: [],
    },
    ci: { workflows: [], mainChecks: [] },
    contrib: { howToAddFeature: [], howToAddTest: [] },
    architecture: { overview: "Whole-repo cached overview", components: [] },
    firstTasks: [],
  };
}

afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

afterAll(async () => {
  if (ownedCacheHome.path) {
    await rm(ownedCacheHome.path, { recursive: true, force: true });
  }
});

describe("MCP stdio server", () => {
  it("handles initialize, tools/list, tools/call, and JSON parse errors over stdio", async () => {
    const repo = await createSampleRepo();
    const input = new PassThrough();
    const output = new PassThrough();
    let stdout = "";
    output.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });

    const serverDone = startMcpServer({ defaultRepo: repo, input, output });
    input.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-03-26" },
      }) + "\n"
    );
    input.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    input.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) + "\n");
    input.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "repo_deps", arguments: {} },
      }) + "\n"
    );
    input.write("{bad json\n");
    input.end();

    await serverDone;

    const responses = stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(responses).toHaveLength(4);
    expect(responses[0].result.serverInfo.name).toBe("repo-bootcamp");
    expect(responses[1].result.tools).toHaveLength(MCP_TOOLS.length);
    expect(responses[2].result.structuredContent.dependencies.runtime[0].name).toBe("express");
    expect(responses[3].error.code).toBe(-32700);
  });

  it("executes scan, impact, owners, and facts tools and enforces --repo boundary", async () => {
    const repo = await createSampleRepo();
    const outside = await mkdtemp(join(tmpdir(), "bootcamp-mcp-outside-"));
    dirs.push(outside);

    const scanResp = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: { name: "repo_scan", arguments: { path: repo } },
      },
      { defaultRepo: repo }
    );
    const scanData = (scanResp?.result as { structuredContent: { scores: { lowest: number } } })
      .structuredContent;
    expect(scanData.scores.lowest).toBeGreaterThanOrEqual(0);

    const impactResp = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 11,
        method: "tools/call",
        params: { name: "repo_impact", arguments: { file: "src/util.ts" } },
      },
      { defaultRepo: repo }
    );
    const impactData = (
      impactResp?.result as { structuredContent: { impacts: Array<{ importedBy: string[] }> } }
    ).structuredContent;
    expect(impactData.impacts[0].importedBy).toContain("src/index.ts");

    const factsResp = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 12,
        method: "tools/call",
        params: { name: "repo_facts", arguments: { includeAgentInstructions: true } },
      },
      { defaultRepo: repo }
    );
    const factsData = (factsResp?.result as { structuredContent: { agentInstructions: string } })
      .structuredContent;
    expect(factsData.agentInstructions).toContain("# AGENTS.md");
    expect(factsData.agentInstructions).toContain("npm run test");

    const blockedResp = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 13,
        method: "tools/call",
        params: { name: "repo_deps", arguments: { path: outside } },
      },
      { defaultRepo: repo }
    );
    expect((blockedResp?.result as { isError: boolean }).isError).toBe(true);
  });

  it("rejects directory symlinks inside --repo that resolve outside the allowed root", async () => {
    const repo = await createSampleRepo();
    const outside = await mkdtemp(join(tmpdir(), "bootcamp-mcp-outside-"));
    dirs.push(outside);
    await writeFile(
      join(outside, "package.json"),
      JSON.stringify({ name: "outside-pkg", dependencies: { lodash: "^4.17.21" } })
    );

    const symlinkType = process.platform === "win32" ? "junction" : "dir";
    const escapeAlias = join(repo, "escape-alias");
    await symlink(outside, escapeAlias, symlinkType);

    const escapedResp = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 20,
        method: "tools/call",
        params: { name: "repo_deps", arguments: { path: escapeAlias } },
      },
      { defaultRepo: repo }
    );
    const escapedResult = escapedResp?.result as {
      isError?: boolean;
      content?: Array<{ text: string }>;
    };
    expect(escapedResult.isError).toBe(true);
    expect(escapedResult.content?.[0]?.text).toContain("outside the configured --repo root");

    const insideAlias = join(repo, "src-alias");
    await symlink(join(repo, "src"), insideAlias, symlinkType);
    const containedResp = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 21,
        method: "tools/call",
        params: { name: "repo_deps", arguments: { path: insideAlias } },
      },
      { defaultRepo: repo }
    );
    expect((containedResp?.result as { isError?: boolean }).isError).not.toBe(true);
  });

  it("ignores whole-repo facts cache when repo_facts is scoped with subdir or exclude", async () => {
    const repo = await createSampleRepo();
    await mkdir(join(repo, "packages/sub/src"), { recursive: true });
    await writeFile(
      join(repo, "packages/sub/README.md"),
      "# Sub Package\n\nDedicated scoped package for billing workflows.\n"
    );
    await writeFile(
      join(repo, "packages/sub/package.json"),
      JSON.stringify({ name: "sub-pkg", scripts: { "sub-test": "vitest run sub" } })
    );
    await writeFile(join(repo, "packages/sub/src/billing.ts"), "export const billed = true;\n");

    await execFileAsync("git", ["init"], { cwd: repo });
    await execFileAsync("git", ["add", "-A"], { cwd: repo });
    await execFileAsync(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", "init"],
      { cwd: repo }
    );
    const { stdout: shaOut } = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: repo });
    const commitSha = shaOut.trim();
    const repoFullName = `local/${basename(await realpath(repo))}`;
    const scan = await scanRepositoryFiles(repo, DEFAULT_MAX_FILES);
    const cacheOptions: BootcampOptions = {
      branch: "",
      focus: "all",
      audience: "all",
      output: "",
      format: "markdown",
      maxFiles: DEFAULT_MAX_FILES,
      noClone: true,
      verbose: false,
      quiet: true,
      fast: false,
      optionSource: {
        focus: "default",
        audience: "default",
        maxFiles: "default",
        model: "default",
        style: "default",
      },
    };
    const config = await resolveRunConfiguration(cacheOptions);
    const generationOptions = createFactsCacheGenerationOptions(
      repo,
      scan,
      cacheOptions,
      config.styleConfig
    );
    await writeCache(repoFullName, commitSha, makeCachedFacts(repoFullName), generationOptions);

    // Unscoped request still hits the whole-repo cache.
    const unscopedResp = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 30,
        method: "tools/call",
        params: { name: "repo_facts", arguments: {} },
      },
      { defaultRepo: repo }
    );
    const unscopedData = (
      unscopedResp?.result as { structuredContent: { source: string; facts: RepoFacts } }
    ).structuredContent;
    expect(unscopedData.source).toBe("cache");
    expect(unscopedData.facts.purpose).toBe("WHOLE_REPO_CACHED_PURPOSE");

    // Scoped by subdir skips the whole-repo cache and generates scoped facts + AGENTS.md.
    const subdirResp = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 31,
        method: "tools/call",
        params: {
          name: "repo_facts",
          arguments: { subdir: "packages/sub", includeAgentInstructions: true },
        },
      },
      { defaultRepo: repo }
    );
    const subdirData = (
      subdirResp?.result as {
        structuredContent: { source: string; facts: RepoFacts; agentInstructions: string };
      }
    ).structuredContent;
    expect(subdirData.source).toBe("deterministic");
    expect(subdirData.facts.purpose).toContain("Dedicated scoped package for billing workflows");
    expect(subdirData.agentInstructions).toContain(
      "Dedicated scoped package for billing workflows"
    );
    expect(subdirData.agentInstructions).toContain("sub-test");
    expect(subdirData.agentInstructions).not.toContain("WHOLE_REPO_CACHED_PURPOSE");

    // Scoped by exclude also skips the whole-repo cache and excludes matched files.
    const excludeResp = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 32,
        method: "tools/call",
        params: { name: "repo_facts", arguments: { exclude: ["packages/**"] } },
      },
      { defaultRepo: repo }
    );
    const excludeData = (
      excludeResp?.result as { structuredContent: { source: string; facts: RepoFacts } }
    ).structuredContent;
    expect(excludeData.source).toBe("deterministic");
    expect(excludeData.facts.purpose).not.toBe("WHOLE_REPO_CACHED_PURPOSE");
    expect(excludeData.facts.structure.keyDirs.map((d) => d.path)).not.toContain("packages/");
  });

  it("returns -32600 for null, non-object, and invalid-id requests without crashing stdio loop", async () => {
    const repo = await createSampleRepo();
    const input = new PassThrough();
    const output = new PassThrough();
    let stdout = "";
    output.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });

    const serverDone = startMcpServer({ defaultRepo: repo, input, output });
    input.write("null\n");
    input.write('"hello"\n');
    input.write("[]\n");
    input.write(JSON.stringify({ jsonrpc: "2.0", id: { bad: true }, method: "ping" }) + "\n");
    input.write(JSON.stringify({ jsonrpc: "2.0", id: 42, method: "ping" }) + "\n");
    input.end();

    await serverDone;

    const responses = stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(responses).toHaveLength(5);
    for (const invalidResp of responses.slice(0, 4)) {
      expect(invalidResp.id).toBeNull();
      expect(invalidResp.error.code).toBe(-32600);
    }
    expect(responses[4]).toEqual({ jsonrpc: "2.0", id: 42, result: {} });
  });
});
