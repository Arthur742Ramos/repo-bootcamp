import { describe, expect, it } from "vitest";
import { buildDeterministicRepoFacts } from "../src/deterministic-facts.js";
import { generateAgentInstructions } from "../src/agent-instructions.js";
import type { RepoInfo, ScanResult } from "../src/types.js";

const repoInfo = {
  repo: "fixture",
  owner: "kit",
  fullName: "kit/fixture",
  url: "https://github.com/kit/fixture",
  branch: "main",
} as RepoInfo;

const scanResult: ScanResult = {
  files: [
    { path: "src/index.ts", size: 10, isDirectory: false },
    { path: "test/index.test.ts", size: 10, isDirectory: false },
  ],
  stack: {
    languages: ["TypeScript"],
    frameworks: [],
    buildSystem: "npm",
    packageManager: "npm",
    hasDocker: false,
    hasCi: false,
  },
  commands: [{ name: "test", command: "npm test", source: "package.json" }],
  ciWorkflows: [],
  readme: null,
  contributing: null,
  keySourceFiles: new Map(),
} as ScanResult;

describe("buildDeterministicRepoFacts first tasks", () => {
  it("starts from a real test, not an entrypoint, when no entrypoint exists", () => {
    const facts = buildDeterministicRepoFacts(repoInfo, {
      ...scanResult,
      files: [
        { path: "tests/.coveragerc", size: 10, isDirectory: false },
        { path: "tests/helpers.py", size: 10, isDirectory: false },
        { path: "tests/test_models.py", size: 10, isDirectory: false },
      ],
      stack: { ...scanResult.stack, languages: ["Python", "JavaScript"] },
    });
    expect(facts.structure.entrypoints).toEqual([]);
    expect(facts.firstTasks[0].files).toEqual(["tests/test_models.py"]);
    expect(facts.firstTasks[0].title).toBe("Run the test suite and trace one test");
    expect(facts.firstTasks[0].description).not.toContain("entrypoint");
    expect(facts.firstTasks[0].description).toContain("may not cover the Python code");
  });
});

describe("buildDeterministicRepoFacts components", () => {
  const componentsOf = (paths: string[]) =>
    buildDeterministicRepoFacts(repoInfo, {
      ...scanResult,
      monorepo: {
        isMonorepo: true,
        workspacePackages: paths.map((path) => ({ name: path, path })),
      },
    } as ScanResult).architecture.components.map((component) => component.directory);

  it("leaves out workspace packages that are test fixtures", () => {
    expect(componentsOf(["packages/app", "packages/app/__tests__/fixtures/dep"])).toEqual([
      "packages/app",
    ]);
  });

  it("keeps them when there is nothing else", () => {
    expect(componentsOf(["test/one", "test/two"])).toEqual(["test/one", "test/two"]);
  });
});

describe("buildDeterministicRepoFacts contribution guidance", () => {
  it("does not depend on generated kit documents that may be absent in the target repo", () => {
    const facts = buildDeterministicRepoFacts(repoInfo, scanResult);
    const guidance = [...facts.contrib.howToAddFeature, ...facts.contrib.howToAddTest].join("\n");

    expect(guidance).not.toMatch(/CODEMAP\.md|IMPACT\.md/);
    expect(facts.contrib.howToAddFeature[0]).toBe(
      "Locate the relevant module in the repository layout and review the files that import it before changing it."
    );
    expect(facts.contrib.howToAddFeature).toContain("Verify with `npm test`.");
  });

  it("keeps agent instruction files free of kit-only document references", () => {
    const facts = buildDeterministicRepoFacts(repoInfo, scanResult);
    for (const variant of ["agents", "copilot"] as const) {
      const working = generateAgentInstructions(facts, variant, scanResult, repoInfo).split(
        "## Working Conventions"
      )[1];
      expect(working).toBeDefined();
      expect(working).toContain("review the files that import it");
      expect(working).not.toMatch(/CODEMAP\.md|IMPACT\.md/);
    }
  });
});
