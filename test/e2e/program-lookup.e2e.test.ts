import { execFileSync } from "child_process";
import { copyFile, mkdtemp, readdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";

import { afterEach, describe, expect, it } from "vitest";

import { runCli } from "./helpers.js";

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe.skipIf(process.platform !== "win32")("program lookup on Windows", () => {
  it("runs the installed git, not a git.exe in the project", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bootcamp-lookup-e2e-"));
    dirs.push(dir);
    const repo = join(dir, "repo");
    const output = join(dir, "output");
    const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args]);
    execFileSync("git", ["init", "--quiet", repo]);
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test User");
    await writeFile(join(repo, "README.md"), "# Fixture\n");
    git("add", "README.md");
    git("commit", "--quiet", "--no-gpg-sign", "-m", "init");
    // Any program that is not git will do.
    await copyFile(
      join(process.env.SystemRoot ?? "C:\\Windows", "System32", "whoami.exe"),
      join(repo, "git.exe")
    );
    // Without the guard, Windows does pick the project's file.
    expect(() =>
      execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, stdio: "pipe" })
    ).toThrow();

    const result = await runCli([repo, "--no-clone", "--no-ai", "--compare", "HEAD", "-o", output]);
    expect(result.stderr).not.toContain("Cannot compare");
    expect(result.exitCode).toBe(0);
    expect(await readdir(output)).toContain("DIFF.md");
  }, 90_000);
});
