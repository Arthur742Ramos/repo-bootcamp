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
