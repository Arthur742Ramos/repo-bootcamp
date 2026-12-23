import { once } from "events";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { createServer } from "net";
import { tmpdir } from "os";
import { join } from "path";

import { afterEach, describe, expect, it } from "vitest";

import { runCli } from "./helpers.js";

const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "bootcamp-cli-errors-"));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** A raw Node crash prints the source line it threw from and a stack. */
function expectNoCrash(output: string): void {
  expect(output).not.toMatch(/^\s+at .+:\d+:\d+\)?$/m);
  expect(output).not.toContain("Node.js v");
}

describe("short options that the main command also defines", () => {
  it("filters tasks with -c instead of ignoring it", async () => {
    const dir = await tempDir();
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({ scripts: { build: "echo build", test: "echo test" } })
    );

    const short = await runCli(["tasks", dir, "-c", "test", "--json"]);
    expect(short.exitCode).toBe(0);
    const tasks = JSON.parse(short.stdout).tasks as Array<{ category: string }>;
    expect(tasks.map((task) => task.category)).toEqual(["test"]);

    const unknown = await runCli(["tasks", dir, "-c", "nonsense"]);
    expect(unknown.exitCode).toBe(1);
    expect(unknown.stderr).toContain('Unknown category "nonsense"');
  });

  it("accepts ask -q before the repository", async () => {
    const dir = await tempDir();
    const answer = join(dir, "answer.txt");
    await writeFile(answer, "The answer.");
    await mkdir(join(dir, "repo"));
    await writeFile(join(dir, "repo", "index.js"), "export {};\n");

    const result = await runCli(["ask", "-q", "What is this?", join(dir, "repo")], {
      NODE_ENV: "test",
      REPO_BOOTCAMP_TEST_LLM_RESPONSE_FILE: answer,
    });
    expect(result.stderr).not.toContain("Failed to resolve repository");
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe("The answer.");
  });
});

describe("failures a user can cause", () => {
  it("answers bootcamp help and help <command>", async () => {
    const help = await runCli(["help"]);
    expect(help.exitCode).toBe(0);
    expect(help.stdout).toContain("Usage: bootcamp [options] [command] <repo-url>");
    const scan = await runCli(["help", "scan"]);
    expect(scan.exitCode).toBe(0);
    expect(scan.stdout).toContain("Usage: bootcamp scan");
  });

  it("points to --no-clone when the main command gets a local path", async () => {
    const dir = await tempDir();
    const result = await runCli([dir, "--no-ai"], {}, 60_000, dir);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("is a local path. Add --no-clone to analyze it in place");
  });

  it("does not report a clean result when no imports could be read", async () => {
    const dir = await tempDir();
    await mkdir(join(dir, "src"));
    await writeFile(join(dir, "src", "main.rs"), "fn main() {}\n");
    const result = await runCli(["cycles", dir]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).not.toContain("No circular dependencies found");
    expect(result.stdout).toContain("none were checked");
  });

  it("explains a publish failure without a stack trace", async () => {
    const dir = await tempDir();
    await writeFile(join(dir, "BOOTCAMP.md"), "# Kit\n");

    const notARepo = await runCli(["publish", dir, dir], {
      GIT_CEILING_DIRECTORIES: tmpdir(),
    });
    expect(notARepo.exitCode).toBe(1);
    expect(notARepo.stderr).toContain("not a git repository");
    expectNoCrash(notARepo.stderr);
  });

  it.each(["abc", "99999", "80x"])("rejects web --port %s", async (port) => {
    const result = await runCli(["web", "--port", port]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("Expected a port number from 0 to 65535");
    expectNoCrash(result.stderr);
  });

  it("says so when the web port is already in use", async () => {
    const blocker = createServer().listen(0, "127.0.0.1");
    await once(blocker, "listening");
    const { port } = blocker.address() as { port: number };
    try {
      const result = await runCli(["web", "--port", String(port)]);
      expect(result.exitCode).toBe(1);
      expect(result.stdout).not.toContain("Server running");
      expect(result.stderr).toContain(`Port ${port} is already in use`);
      expectNoCrash(result.stderr);
    } finally {
      blocker.close();
    }
  });
});
