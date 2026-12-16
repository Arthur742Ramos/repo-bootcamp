import { describe, expect, it } from "vitest";
import { generateAgentInstructions } from "../src/agent-instructions.js";
import type { RepoFacts } from "../src/types.js";

const facts: RepoFacts = {
  repoName: "owner/repo",
  purpose: "A test repository",
  description: "",
  stack: {
    languages: [],
    frameworks: [],
    buildSystem: "unknown",
    packageManager: null,
    hasDocker: false,
    hasCi: false,
  },
  quickstart: {
    prerequisites: [],
    steps: [],
    commands: [{ name: "invented", command: "npm run fake", source: "package.json" }],
  },
  structure: { keyDirs: [], entrypoints: [], testDirs: [], docsDirs: [] },
  ci: { workflows: [], mainChecks: [] },
  contrib: { howToAddFeature: [], howToAddTest: [] },
  architecture: { overview: "", components: [] },
  firstTasks: [],
};

describe("generateAgentInstructions", () => {
  it("uses discovered commands and preserves package scope and multiline commands", () => {
    const scan = {
      files: [],
      commands: [
        {
          name: "setup",
          command: "python3 -m venv .venv\npython3 -m pip install -r requirements.txt",
          source: "packages/api/Makefile",
        },
      ],
      keySourceFiles: new Map(),
    };
    const agents = generateAgentInstructions(facts, "agents", scan, undefined, "packages/api");
    const copilot = generateAgentInstructions(facts, "copilot", scan, undefined, "packages/api");

    expect(agents).toContain("Copy this file to `packages/api/AGENTS.md`");
    expect(agents).toContain(
      "```sh\npython3 -m venv .venv\npython3 -m pip install -r requirements.txt\n```"
    );
    expect(agents).not.toContain("npm run fake");
    expect(copilot).toContain(
      "These instructions cover `packages/api`; paths and commands are relative to that package."
    );
  });
});
