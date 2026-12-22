import { afterEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "./helpers.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/**
 * More than the old 200-entry kit limit at the root alone, so anything below
 * it (the package itself, its tests, its workflow) used to be left out.
 */
async function wideRepository(): Promise<{ root: string; repo: string }> {
  const root = await mkdtemp(join(tmpdir(), "bootcamp-scan-limit-"));
  roots.push(root);
  const repo = join(root, "wide");
  for (const dir of ["framework", "tests", ".github/workflows"]) {
    await mkdir(join(repo, dir), { recursive: true });
  }
  await Promise.all(
    Array.from({ length: 220 }, (_, index) => writeFile(join(repo, `note-${index}.txt`), "x"))
  );
  await writeFile(join(repo, "README.md"), "# Wide\n\nA framework with many root files.\n");
  await writeFile(join(repo, "framework", "core.py"), "VALUE = 1\n");
  await writeFile(join(repo, "tests", "test_core.py"), "def test_core():\n    assert True\n");
  await writeFile(
    join(repo, ".github", "workflows", "ci.yml"),
    "name: CI\non: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: pytest\n"
  );
  return { root, repo };
}

const kitArgs = (repo: string, output: string): string[] => [
  repo,
  "--no-clone",
  "--no-ai",
  "--no-cache",
  "--quiet",
  "--agent-instructions",
  "agents",
  "--output",
  output,
];

describe("kit scan limit", () => {
  it("covers a repository with more entries than the old limit by default", async () => {
    const { root, repo } = await wideRepository();
    const output = join(root, "kit");
    const result = await runCli(kitArgs(repo, output));
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).not.toContain("partial");

    const read = (name: string) => readFile(join(output, name), "utf8");
    expect(await read("BOOTCAMP.md")).toContain("`framework/`");
    expect(await read("HEALTH.md")).not.toContain("CI configuration not found");
    expect(await read("AGENTS.md")).toContain("`framework/`");
    for (const name of await readdir(output)) {
      expect(await read(name), name).not.toContain("Partial kit");
    }
    expect(JSON.parse(await read("ANALYSIS_MANIFEST.json")).scan.scanTruncated).toBe(false);
  });

  it("says so everywhere when the limit cuts the kit short", async () => {
    const { root, repo } = await wideRepository();
    const output = join(root, "kit");
    const result = await runCli([...kitArgs(repo, output), "--max-files", "50"]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toContain("This kit will be partial.");
    expect(result.stderr).toContain("limit of 50 files and directories");

    const documents = (await readdir(output)).filter((name) => name.endsWith(".md"));
    expect(documents).toEqual(expect.arrayContaining(["BOOTCAMP.md", "HEALTH.md", "AGENTS.md"]));
    for (const name of documents) {
      const content = await readFile(join(output, name), "utf8");
      expect(content.match(/> \*\*Partial kit:\*\*/g), name).toHaveLength(1);
    }
    const manifest = JSON.parse(await readFile(join(output, "ANALYSIS_MANIFEST.json"), "utf8"));
    expect(manifest.scan).toMatchObject({ filesScanned: 50, scanTruncated: true });
  });
});
