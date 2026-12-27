import { describe, expect, it } from "vitest";
import { findGuidanceCommand } from "../src/command-guidance.js";
import { buildDeterministicRepoFacts } from "../src/deterministic-facts.js";
import { generateBootcamp, generateFirstTasks, generateOnboarding } from "../src/generator.js";
import { parseMakefile, parsePackageJsonScripts, suggestGettingStarted } from "../src/tasks.js";
import type { BootcampOptions, Command, RepoInfo, ScanResult } from "../src/types.js";

const scripts = (entries: Record<string, string>) =>
  parsePackageJsonScripts(JSON.stringify({ scripts: entries }));
const testAdvice = (commands: Command[], languages?: string[]) =>
  findGuidanceCommand(commands, "test", languages)?.command;

describe("test command advice", () => {
  it.each([
    "typecheck:tests",
    "type-check:tests",
    "type_check:tests",
    "typeCheck:test",
    "check-types:tests",
    "tsc:tests",
    "lint:tests",
    "eslint:tests",
    "format:tests",
    "fmt:tests",
    "prettier:tests",
  ])("never offers the static check %s as the test suite", (name) => {
    expect(testAdvice(scripts({ [name]: "echo NEVER_RUN" }))).toBeUndefined();
    expect(testAdvice(parseMakefile(`${name.replace(/:/g, "-")}:\n\techo NEVER_RUN\n`))).toBe(
      undefined
    );
  });

  it("does not let a label promote a static check run target", () => {
    const command = { name: "test", command: "npm run typecheck:tests", source: "README.md" };
    expect(testAdvice([command])).toBeUndefined();
  });

  it.each(["test:format", "test:lint", "tests:typecheck"])(
    "still reads %s as tests, because the leading word names the action",
    (name) => {
      expect(testAdvice(scripts({ [name]: "vitest run" }))).toBe(`npm run ${name}`);
    }
  );

  it("leaves a compile script named for its tool as the build", () => {
    const commands = scripts({ "tsc:build": "tsc -p tsconfig.build.json" });
    expect(findGuidanceCommand(commands, "build")?.command).toBe("npm run tsc:build");
  });

  it.each(["test:watch", "test:e2e", "test:coverage", "coverage"])(
    "prefers the script named test over an earlier %s",
    (name) => {
      expect(testAdvice(scripts({ [name]: "vitest", test: "vitest run" }))).toBe("npm run test");
    }
  );

  it("keeps main-language coverage ahead of the script name", () => {
    const commands = [
      ...scripts({ test: "vitest run" }),
      ...parseMakefile("test-python:\n\tpytest\n"),
    ];
    expect(testAdvice(commands, ["Python", "JavaScript"])).toBe("make test-python");
  });

  it("skips the npm init placeholder, which only fails", () => {
    const placeholder = 'echo "Error: no test specified" && exit 1';
    expect(testAdvice(scripts({ test: placeholder }))).toBeUndefined();
    expect(testAdvice(scripts({ "test:unit": "vitest run", test: placeholder }))).toBe(
      "npm run test:unit"
    );
  });

  it("keeps an earlier real test in getting started over the placeholder", () => {
    const tasks = scripts({
      "test:unit": "vitest run",
      test: 'echo "Error: no test specified" && exit 1',
    });
    expect(suggestGettingStarted(tasks).map((task) => task.name)).toEqual(["test:unit"]);
  });

  it("tells newcomers to run the test script in every generated guide", () => {
    const tasks = scripts({
      build: "tsc",
      "verify:cli": "node check.mjs",
      typecheck: "tsc --noEmit",
      "typecheck:tests": "tsc -p tsconfig.json --noEmit",
      "test:watch": "vitest",
      test: "vitest run",
    });
    const facts = buildDeterministicRepoFacts(
      { repo: "fixture", owner: "kit", fullName: "kit/fixture", branch: "main" } as RepoInfo,
      {
        files: [{ path: "src/index.ts", size: 10, isDirectory: false }],
        stack: {
          languages: ["TypeScript"],
          frameworks: [],
          buildSystem: "npm",
          packageManager: "npm",
          hasDocker: false,
          hasCi: false,
        },
        commands: tasks,
        ciWorkflows: [],
        readme: null,
        contributing: null,
        keySourceFiles: new Map(),
      } as ScanResult
    );

    expect(facts.quickstart.steps).toContain("Run the test suite: `npm run test`");
    expect(facts.contrib.howToAddFeature).toContain("Verify with `npm run test`.");
    const options = { audience: "all", focus: "all" } as BootcampOptions;
    expect(generateBootcamp(facts, options)).toContain("Run the test suite: `npm run test`");
    expect(generateFirstTasks(facts)).toContain("Execute `npm run test` locally");
    expect(generateOnboarding(facts)).toContain("## Running Tests\n\n```bash\nnpm run test\n```");
    expect(suggestGettingStarted(tasks).map((task) => task.name)).toEqual(["build", "test"]);
  });
});
