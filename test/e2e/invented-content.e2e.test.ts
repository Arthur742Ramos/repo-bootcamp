import { afterEach, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runCli } from "./helpers.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const GUIDES = [
  "BOOTCAMP.md",
  "ONBOARDING.md",
  "ARCHITECTURE.md",
  "CODEMAP.md",
  "FIRST_TASKS.md",
  "RUNBOOK.md",
  "AGENTS.md",
];

async function generateKit(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), "bootcamp-invented-"));
  roots.push(root);
  const repo = join(root, "project");
  const output = join(root, "kit");
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(repo, path)), { recursive: true });
    await writeFile(join(repo, path), content);
  }
  const result = await runCli([
    repo,
    "--no-clone",
    "--no-ai",
    "--no-cache",
    "--quiet",
    "--agent-instructions",
    "agents",
    "--output",
    output,
  ]);
  expect(result.exitCode, result.stderr).toBe(0);
  const documents = new Map<string, string>();
  for (const name of [...GUIDES, "diagrams.mmd"]) {
    // Some guides, like the runbook, are written only when they apply.
    if (existsSync(join(output, name))) {
      documents.set(name, await readFile(join(output, name), "utf8"));
    }
  }
  return { repo, output, documents };
}

/** Every inline-code path a guide names, outside fenced blocks. */
function namedPaths(content: string): string[] {
  const prose = content.replace(/```[\s\S]*?```/g, "");
  return [...prose.matchAll(/`([\w@.\-/]+)`/g)]
    .map((match) => match[1])
    .filter((path) => path.includes("/") || /\.(?:json|md|py|toml|ts|ya?ml)$/.test(path));
}

describe("kit content", () => {
  // Laid out like Django: a Python framework with a package.json for its few
  // JavaScript tests, no `src/`, and no detectable entry point.
  it("claims only what the repository contains", async () => {
    const { repo, output, documents } = await generateKit({
      "README.md": "# Project\n\nA web framework.\n",
      "package.json": JSON.stringify({ name: "project", scripts: { test: "grunt test" } }),
      "pyproject.toml": '[project]\nname = "project"\nversion = "1.0"\n',
      "framework/__init__.py": "",
      "framework/db.py": "from framework import http\n",
      "framework/http.py": "VALUE = 1\n",
      "scripts/release.py": "from framework import http\n",
      "tests/test_http.py": "from framework import http\n",
      "js_tests/core.js": "module.exports = 1;\n",
      ".github/workflows/lint.yml":
        "name: Lint\non: [pull_request]\njobs:\n  lint:\n    runs-on: ubuntu-latest\n    steps:\n      - run: ruff check\n",
    });

    for (const name of GUIDES) {
      const missing = namedPaths(documents.get(name) ?? "").filter(
        (path) => !existsSync(join(repo, path)) && !existsSync(join(output, path))
      );
      expect(missing, name).toEqual([]);
    }

    const architecture = documents.get("ARCHITECTURE.md")!;
    const labels = new Map(
      [...architecture.matchAll(/^ {4}(C\d+)\["(.+)"\]$/gm)].map((match) => [match[1], match[2]])
    );
    const arrows = [...architecture.matchAll(/^ {4}(C\d+) --> (C\d+)$/gm)].map(
      (match) => `${labels.get(match[1])} -> ${labels.get(match[2])}`
    );
    expect(arrows.sort()).toEqual(["scripts -> framework", "tests -> framework"]);

    expect(documents.get("CODEMAP.md")).toContain("No entry point was detected.");
    expect(documents.get("ONBOARDING.md")).toContain(
      "It comes from `package.json`, so it may not cover the Python code."
    );
    expect(documents.get("ONBOARDING.md")).not.toContain("hot-reload");
    expect(documents.get("diagrams.mmd")).toContain('T0["pull_request"]');
    expect(documents.get("diagrams.mmd")).toContain('W0["Lint"]');
    expect(documents.get("diagrams.mmd")).not.toContain("Deploy");
  });

  it("draws no diagram for a repository that gives nothing to draw", async () => {
    const { documents } = await generateKit({ "README.md": "# Notes\n\nPlain notes.\n" });
    expect(documents.get("ARCHITECTURE.md")).not.toContain("```mermaid");
    expect(documents.get("diagrams.mmd")).not.toContain("```mermaid");
    expect(documents.get("diagrams.mmd")).toContain("No diagram could be drawn");
  });
});
