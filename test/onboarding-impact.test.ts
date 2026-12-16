import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const script = resolve("scripts/onboarding-impact.mjs");
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true }))
  );
});

function report(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    metadata: { schemaVersion: 2, analyzerVersion: "2.0.0", maxFiles: 500, scope: { exclude: [] } },
    repo: "owner/repo",
    filesScanned: 120,
    scanTruncated: false,
    scanWalkIncomplete: false,
    scores: {
      health: { score: 80 },
      metrics: { score: 70 },
      security: { score: 90 },
      onboardingRisk: { score: 30 },
    },
    health: { checks: [{ id: "readme", label: "README", status: "pass" }] },
    security: { sourceFilesScanned: 50, sourceFilesTruncated: false },
    ...overrides,
  };
}

async function run(base: unknown, head: unknown) {
  const directory = await mkdtemp(join(tmpdir(), "bootcamp-impact-"));
  directories.push(directory);
  const basePath = join(directory, "base.json");
  const headPath = join(directory, "head.json");
  await writeFile(basePath, JSON.stringify(base));
  await writeFile(headPath, JSON.stringify(head));
  return spawnSync(process.execPath, [script, basePath, headPath], { encoding: "utf8" });
}

describe("onboarding impact summary", () => {
  it("compares complete reports even when the security heuristic sampled source files", async () => {
    const sampled = { sourceFilesScanned: 50, sourceFilesTruncated: true };
    const result = await run(
      report({ security: sampled }),
      report({
        security: sampled,
        scores: { ...(report().scores as object), health: { score: 85 } },
      })
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("| Health | 80 | 85 | +5 | higher is better |");
    expect(result.stdout).toContain("bounded sample of source files");
    expect(result.stdout).not.toContain("Comparison skipped");
  });

  it("omits the sampling note when every source file was read", async () => {
    const result = await run(report(), report());
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("up to 500 entries each");
    expect(result.stdout).not.toContain("bounded sample");
  });

  it.each([
    [{ scanTruncated: true }, {}, "the base scan hit the file limit"],
    [{}, { scanWalkIncomplete: true }, "the pull-request scan could not read some directories"],
    [
      { scanTruncated: true, scanWalkIncomplete: true },
      { scanTruncated: true },
      "the base scan hit the file limit and could not read some directories or files; the pull-request scan hit the file limit",
    ],
  ])("skips the comparison when a file walk is partial: %j %j", async (base, head, reason) => {
    const result = await run(report(base), report(head));
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Comparison skipped: " + reason);
    expect(result.stdout).not.toContain("| Measure |");
  });

  it("skips the comparison when the reports cover different scopes or limits", async () => {
    const scoped = report({
      metadata: {
        schemaVersion: 2,
        analyzerVersion: "2.0.0",
        maxFiles: 500,
        scope: { subdir: "packages/a", exclude: [] },
      },
    });
    const result = await run(report(), scoped);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("different file limits or scopes");

    const reordered = (exclude: string[]) =>
      report({
        metadata: { schemaVersion: 2, analyzerVersion: "2.0.0", maxFiles: 500, scope: { exclude } },
      });
    const same = await run(reordered(["a/**", "b/**"]), reordered(["b/**", "a/**"]));
    expect(same.stdout).toContain("| Measure |");
  });

  it("rejects malformed completeness metadata", async () => {
    const result = await run(report({ scanWalkIncomplete: "yes" }), report());
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Invalid scan completeness metadata");
    const security = await run(report({ security: { sourceFilesTruncated: 1 } }), report());
    expect(security.status).toBe(1);
  });
});
