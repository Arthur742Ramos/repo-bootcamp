import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  checkFactPaths,
  describeFactPathCheck,
  normalizeFactPath,
  RepoPathIndex,
} from "../src/fact-paths.js";
import { generateArchitecture, generateBootcamp, generateFirstTasks } from "../src/generator.js";
import { createAnalysisManifest } from "../src/manifest.js";
import type { RepoFacts } from "../src/types.js";
import { makeOptions, makeRepoFacts, makeRepoInfo, makeScanResult } from "./helpers/fixtures.js";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "fact-paths-"));
  await mkdir(join(root, "src/core"), { recursive: true });
  await mkdir(join(root, "test"));
  await mkdir(join(root, ".github/workflows"), { recursive: true });
  await writeFile(join(root, "README.md"), "# Fixture\n");
  await writeFile(join(root, "package.json"), "{}\n");
  await writeFile(join(root, "src/index.ts"), "export {};\n");
  await writeFile(join(root, "src/core/engine.ts"), "export {};\n");
  await writeFile(join(root, ".github/workflows/ci.yml"), "on: push\n");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function factsNaming(overrides: Partial<RepoFacts> = {}): RepoFacts {
  const base = makeRepoFacts();
  return {
    ...base,
    confidence: "high",
    sources: ["README.md", "package.json"],
    quickstart: { ...base.quickstart, sources: ["README.md"] },
    structure: {
      keyDirs: [
        { path: "src/", purpose: "Source", keyFiles: ["src/index.ts", "src/missing.ts"] },
        { path: "lib/imaginary", purpose: "Invented" },
      ],
      entrypoints: [
        { path: "src/index.ts", type: "library" },
        { path: "src/server.ts", type: "server" },
      ],
      testDirs: ["test", "spec"],
      docsDirs: [],
      sources: ["src/index.ts"],
    },
    ci: {
      workflows: [
        { name: "CI", file: ".github/workflows/ci.yml", triggers: [], mainSteps: [] },
        { name: "Release", file: ".github/workflows/release.yml", triggers: [], mainSteps: [] },
      ],
      mainChecks: [],
      sources: [".github/workflows/ci.yml"],
    },
    architecture: {
      overview: "Overview",
      components: [
        { name: "Core", description: "Engine", directory: "src/core" },
        { name: "Plugins", description: "Extensions", directory: "src/plugins" },
        { name: "Ideas", description: "Concept only", directory: "N/A" },
      ],
      codeExamples: [
        { title: "Real", file: "src/index.ts", code: "export {};", explanation: "Entry" },
        { title: "Invented", file: "src/fake.ts", code: "fake()", explanation: "Made up" },
      ],
      sources: ["src/core/engine.ts"],
    },
    firstTasks: [
      {
        title: "Fix the engine",
        description: "Small fix",
        difficulty: "beginner",
        category: "bug-fix",
        files: ["src/core/engine.ts", "source/does-not-exist.ts", "src/**/*.ts"],
        why: "Practice",
      },
    ],
    ...overrides,
  };
}

describe("normalizeFactPath", () => {
  it("normalizes plain relative paths", () => {
    expect(normalizeFactPath("./src/")).toBe("src");
    expect(normalizeFactPath("src\\core")).toBe("src/core");
    expect(normalizeFactPath(".")).toBe(".");
    expect(normalizeFactPath("/")).toBe(".");
  });

  it("leaves prose, globs, URLs, anchors and placeholders unchecked", () => {
    for (const value of [
      "README.md (Install section)",
      "src/**/*.ts",
      "https://example.com/a.md",
      "README.md#install",
      "N/A",
      "none",
    ]) {
      expect(normalizeFactPath(value)).toBeNull();
    }
  });
});

describe("RepoPathIndex", () => {
  it("matches files and directories with exact letter case", async () => {
    const index = new RepoPathIndex(root);
    expect(await index.exists("src/index.ts")).toBe(true);
    expect(await index.exists("src/core")).toBe(true);
    expect(await index.exists("readme.md")).toBe(false);
    expect(await index.exists("src/nope.ts")).toBe(false);
  });

  it("rejects absolute and escaping paths", async () => {
    const index = new RepoPathIndex(root);
    expect(await index.exists("/etc/passwd")).toBe(false);
    expect(await index.exists("../outside")).toBe(false);
    expect(await index.exists("src/../README.md")).toBe(false);
  });

  it("rejects symlinks that leave the repository", async () => {
    const outside = await mkdtemp(join(tmpdir(), "fact-paths-outside-"));
    try {
      await writeFile(join(outside, "secret.txt"), "x\n");
      await symlink(join(outside, "secret.txt"), join(root, "escape.txt"));
      expect(await new RepoPathIndex(root).exists("escape.txt")).toBe(false);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});

describe("checkFactPaths", () => {
  it("removes paths the checkout lacks from every field", async () => {
    const checked = await checkFactPaths(factsNaming(), root);

    expect(checked.structure.keyDirs.map((dir) => dir.path)).toEqual(["src/"]);
    expect(checked.structure.keyDirs[0].keyFiles).toEqual(["src/index.ts"]);
    expect(checked.structure.entrypoints.map((entry) => entry.path)).toEqual(["src/index.ts"]);
    expect(checked.structure.testDirs).toEqual(["test"]);
    expect(checked.ci.workflows.map((workflow) => workflow.file)).toEqual([
      ".github/workflows/ci.yml",
    ]);
    expect(checked.architecture.components.map((c) => c.directory)).toEqual([
      "src/core",
      "",
      "N/A",
    ]);
    expect(checked.architecture.codeExamples?.map((example) => example.file)).toEqual([
      "src/index.ts",
    ]);
    expect(checked.firstTasks[0].files).toEqual(["src/core/engine.ts", "src/**/*.ts"]);
    expect(checked.pathCheck?.missing).toEqual(
      expect.arrayContaining([
        { path: "lib/imaginary", field: "structure.keyDirs" },
        { path: "source/does-not-exist.ts", field: "firstTasks.files" },
        { path: "src/plugins", field: "architecture.components.directory" },
      ])
    );
    expect(checked.pathCheck?.missing).toHaveLength(8);
  });

  it("lowers confidence to low when a quarter or more of the paths are missing", async () => {
    const checked = await checkFactPaths(factsNaming(), root);
    expect(checked.pathCheck!.missing.length / checked.pathCheck!.checked).toBeGreaterThanOrEqual(
      0.25
    );
    expect(checked.confidence).toBe("low");
    expect(checked.pathCheck?.reportedConfidence).toBe("high");
  });

  it("caps confidence at medium when few paths are missing", async () => {
    const facts = makeRepoFacts();
    const sources = Array.from({ length: 9 }, () => "README.md");
    const checked = await checkFactPaths(
      {
        ...facts,
        confidence: "high",
        sources: ["README.md", "package.json", "src/index.ts", "missing.md"],
        quickstart: { ...facts.quickstart, sources: ["README.md"] },
        structure: { ...facts.structure, keyDirs: [], entrypoints: [], sources },
        architecture: { ...facts.architecture, components: [], sources: ["src/core"] },
        firstTasks: [],
        ci: { ...facts.ci, workflows: [], sources: [".github/workflows/ci.yml"] },
        contrib: { ...facts.contrib, sources: ["src/core/engine.ts"] },
        runbook: undefined,
      },
      root
    );
    expect(checked.pathCheck?.missing).toEqual([{ path: "missing.md", field: "sources" }]);
    expect(checked.confidence).toBe("medium");
  });

  it("never raises a confidence the model already rated lower", async () => {
    const checked = await checkFactPaths(factsNaming({ confidence: "low" }), root);
    expect(checked.confidence).toBe("low");
  });

  it("returns the same object when every path exists", async () => {
    const facts = factsNaming({
      structure: {
        keyDirs: [{ path: "src", purpose: "Source" }],
        entrypoints: [],
        testDirs: [],
        docsDirs: [],
      },
      ci: { workflows: [], mainChecks: [] },
      architecture: { overview: "", components: [] },
      firstTasks: [],
      runbook: undefined,
    });
    expect(await checkFactPaths(facts, root)).toBe(facts);
  });

  it("leaves facts alone when the checkout cannot be read", async () => {
    const facts = factsNaming();
    expect(await checkFactPaths(facts, join(root, "absent"))).toBe(facts);
  });

  it("tolerates facts with missing sections", async () => {
    const partial = { quickstart: { commands: [] } } as unknown as RepoFacts;
    expect(await checkFactPaths(partial, root)).toBe(partial);
  });
});

describe("path check in generated output", () => {
  it("explains a lowered confidence under the badge", async () => {
    const checked = await checkFactPaths(factsNaming(), root);
    const bootcamp = generateBootcamp(checked, makeOptions());
    expect(bootcamp).toContain("confidence-low");
    expect(bootcamp).toContain(`*Confidence lowered: ${describeFactPathCheck(checked.pathCheck)}*`);
    expect(bootcamp).not.toContain("lib/imaginary");
  });

  it("does not link invented task files", async () => {
    const checked = await checkFactPaths(factsNaming(), root);
    const firstTasks = generateFirstTasks(checked, makeOptions(), undefined, makeRepoInfo());
    expect(firstTasks).not.toContain("does-not-exist");
  });

  it("omits the directory of a component whose directory was removed", async () => {
    const checked = await checkFactPaths(factsNaming(), root);
    const architecture = generateArchitecture(checked, makeOptions());
    expect(architecture).toContain("### Plugins\n\nExtensions");
    expect(architecture).not.toContain("src/plugins");
  });

  it("records the check in the analysis manifest", async () => {
    const checked = await checkFactPaths(factsNaming(), root);
    const manifest = createAnalysisManifest({
      repoInfo: makeRepoInfo(),
      scanResult: makeScanResult(),
      facts: checked,
      options: makeOptions(),
      format: "markdown",
      durationMs: 1,
      model: "fixture",
      toolCalls: 0,
    });
    expect(manifest.analysis.confidence).toBe("low");
    expect(manifest.analysis.reportedConfidence).toBe("high");
    expect(manifest.analysis.pathCheck?.missing).toHaveLength(8);
  });

  it("describes the check in one sentence", () => {
    expect(describeFactPathCheck(undefined)).toBe("");
    expect(describeFactPathCheck({ checked: 4, missing: [] })).toBe("");
    expect(describeFactPathCheck({ checked: 4, missing: [{ path: "a", field: "sources" }] })).toBe(
      "1 of 4 paths named during analysis was not found in the repository and was left out."
    );
  });
});
