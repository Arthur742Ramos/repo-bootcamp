import { describe, expect, it } from "vitest";
import { buildDeterministicRepoFacts } from "../src/deterministic-facts.js";
import { generateBootcamp, generateOnboarding } from "../src/generator.js";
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

describe("buildDeterministicRepoFacts README", () => {
  const file = (path: string) => ({ path, size: 10, isDirectory: false });
  const factsFor = (readme: string, files = ["README.md"]) =>
    buildDeterministicRepoFacts(repoInfo, { ...scanResult, readme, files: files.map(file) });

  it.each(["readme.md", "README.rst", "Readme.txt", "README"])(
    "cites %s by its own name",
    (name) => {
      const facts = factsFor("A fixture that does one thing.", [name, "docs/README.md"]);
      expect(facts.sources).toContain(name);
      expect(facts.sources?.filter((source) => /readme/i.test(source))).toEqual([name]);
    }
  );

  it("does not quote a summary that the README already quotes", () => {
    const facts = factsFor("> A tiny client based on Fetch\n\nIt targets browsers and Node.js.");
    expect(facts.purpose).toBe("A tiny client based on Fetch");
    expect(facts.description).toBe(
      "A tiny client based on Fetch. It targets browsers and Node.js."
    );
    expect(generateBootcamp(facts, { audience: "backend" } as never)).not.toContain("> >");
  });

  it.each([
    "tool (tl)\n---------\nA tool that searches files.",
    "===========\nTool\n===========\n\nA tool that searches files.",
  ])("leaves an underlined heading out of the summary", (readme) => {
    expect(factsFor(readme).purpose).toBe("A tool that searches files.");
  });

  it("unwraps reference links and keeps other brackets", () => {
    const facts = factsFor(
      "A small [WSGI] server with [plugins][p] and [optional] parts.\n\n[WSGI]: https://wsgi.example\n[p]: https://p.example"
    );
    expect(facts.description).toBe("A small WSGI server with plugins and [optional] parts.");
  });

  it("cuts a long description between words", () => {
    const { description } = factsFor(`${"wonderful ".repeat(80)}end.`);
    expect(description.length).toBeLessThanOrEqual(421);
    expect(description).toMatch(/ wonderful…$/);
  });
});

describe("offline onboarding", () => {
  const file = (path: string) => ({ path, size: 10, isDirectory: false });

  it("starts with installing the dependencies of a Node.js project", () => {
    expect(buildDeterministicRepoFacts(repoInfo, scanResult).quickstart.steps[0]).toBe(
      "Install dependencies: `npm install`"
    );
    const python = buildDeterministicRepoFacts(repoInfo, {
      ...scanResult,
      stack: { ...scanResult.stack, languages: ["Python"], packageManager: "uv" },
    });
    expect(python.quickstart.steps.join()).not.toContain("Install dependencies");
  });

  it("lists the README and source ahead of repository settings and images", () => {
    const facts = buildDeterministicRepoFacts(repoInfo, {
      ...scanResult,
      readme: "A fixture that does one thing.",
      files: [
        ".github/funding.yml",
        "media/logo.ai",
        "readme.md",
        "source/index.ts",
        "source/core/client.ts",
        "test/client.test.ts",
      ].map(file),
    });
    const guide = generateOnboarding(facts, { audience: "backend" });
    const list = guide.split("**Files to read first**")[1].split("**Suggested")[0];
    expect(list.match(/`[^`]+`/g)?.slice(0, 4)).toEqual([
      "`readme.md`",
      "`source/index.ts`",
      "`source/core/client.ts`",
      "`test/client.test.ts`",
    ]);
  });
});
