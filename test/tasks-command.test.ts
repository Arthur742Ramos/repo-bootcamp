import type { MockInstance } from "vitest";
import { execFileSync } from "child_process";
import { access, mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";

import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";

vi.mock("chalk", () => {
  const makeChalk = (): any =>
    new Proxy((...args: any[]) => args.join(""), {
      get: () => makeChalk(),
      apply: (_t: any, _a: any, args: any[]) => args.join(""),
    });
  return { default: makeChalk() };
});

const mockCleanup = vi.fn().mockResolvedValue(undefined);
const resolveRepoMock = vi.fn();
vi.mock("../src/repo-resolver.js", () => ({
  resolveRepo: (...args: any[]) => resolveRepoMock(...args),
}));

import { runTasksCommand } from "../src/commands/tasks-command.js";

const dirs: string[] = [];

async function repoWith(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "bootcamp-tasks-cmd-"));
  dirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    await mkdir(join(full, ".."), { recursive: true });
    await writeFile(full, content, "utf-8");
  }
  return dir;
}

function localSource(path: string) {
  return {
    path,
    isLocal: true,
    repoName: "repo",
    repoInfo: { owner: "local", repo: "repo", fullName: "local/repo" },
    cleanup: () => mockCleanup(),
  };
}

describe("runTasksCommand", () => {
  const mockExit = vi.spyOn(process, "exit").mockImplementation((() => {
    throw new Error("process.exit");
  }) as any);
  let logSpy: MockInstance<typeof console.log>;
  let errorSpy: MockInstance<typeof console.error>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockExit.mockClear();
    logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
    dirs.length = 0;
  });

  it("prints a grouped human report with a getting-started sequence", async () => {
    const dir = await repoWith({
      "package.json": JSON.stringify({
        scripts: { install: "npm ci", build: "tsc", test: "vitest run" },
      }),
    });
    resolveRepoMock.mockResolvedValue(localSource(dir));

    await runTasksCommand(dir, {});

    const out = logSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(out).toContain("What Can I Run?");
    expect(out).toContain("Getting started");
    expect(out).toContain("npm run build");
    expect(mockCleanup).toHaveBeenCalled();
  });

  it("emits JSON when --json is set", async () => {
    const dir = await repoWith({
      "package.json": JSON.stringify({ scripts: { build: "tsc", test: "vitest run" } }),
    });
    resolveRepoMock.mockResolvedValue(localSource(dir));

    await runTasksCommand(dir, { json: true });

    const printed = logSpy.mock.calls.map((c) => String(c[0])).join("\n");
    const parsed = JSON.parse(printed);
    expect(parsed.repo).toBe("local/repo");
    expect(parsed.category).toBeNull();
    expect(parsed.gettingStarted).toContain("npm run build");
    expect(parsed.tasks.map((t: { name: string }) => t.name)).toEqual(["build", "test"]);
  });

  it("filters by --category without including the full getting-started sequence", async () => {
    const dir = await repoWith({
      "package.json": JSON.stringify({ scripts: { build: "tsc", test: "vitest run" } }),
    });
    resolveRepoMock.mockResolvedValue(localSource(dir));

    await runTasksCommand(dir, { json: true, category: "test" });

    const parsed = JSON.parse(logSpy.mock.calls.map((c) => String(c[0])).join("\n"));
    expect(parsed.category).toBe("test");
    expect(parsed.gettingStarted).toEqual([]);
    expect(parsed.tasks.map((t: { name: string }) => t.name)).toEqual(["test"]);
  });

  it("accepts a case-insensitive category", async () => {
    const dir = await repoWith({ "package.json": JSON.stringify({ scripts: { build: "tsc" } }) });
    resolveRepoMock.mockResolvedValue(localSource(dir));

    await runTasksCommand(dir, { json: true, category: "BUILD" });

    const parsed = JSON.parse(logSpy.mock.calls.map((c) => String(c[0])).join("\n"));
    expect(parsed.tasks.map((t: { name: string }) => t.name)).toEqual(["build"]);
  });

  it("exits non-zero for an unknown category before resolving the repo", async () => {
    const dir = await repoWith({ "package.json": JSON.stringify({ scripts: { build: "tsc" } }) });
    resolveRepoMock.mockResolvedValue(localSource(dir));

    await expect(runTasksCommand(dir, { category: "bogus" })).rejects.toThrow("process.exit");
    expect(errorSpy).toHaveBeenCalled();
    expect(mockExit).toHaveBeenCalledWith(1);
    // Category is repo-independent, so validation fails fast without cloning.
    expect(resolveRepoMock).not.toHaveBeenCalled();
    expect(mockCleanup).not.toHaveBeenCalled();
  });

  it("reports an empty state when no tasks are discovered", async () => {
    const dir = await repoWith({ "README.md": "nothing runnable" });
    resolveRepoMock.mockResolvedValue(localSource(dir));

    await runTasksCommand(dir, {});

    const out = logSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(out).toContain("No runnable tasks discovered");
  });

  it("reports an empty state for a category with no matches", async () => {
    const dir = await repoWith({ "package.json": JSON.stringify({ scripts: { build: "tsc" } }) });
    resolveRepoMock.mockResolvedValue(localSource(dir));

    await runTasksCommand(dir, { category: "release" });

    const out = logSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(out).toContain("No release tasks found");
  });

  it("discovers only selected package tasks across Node, Make, and local Task includes", async () => {
    const dir = await repoWith({
      "package.json": JSON.stringify({ scripts: { "root-test": "echo root" } }),
      Makefile: "root-build:\n\t@echo root\n",
      "Taskfile.yml": "version: '3'\ntasks:\n  root-task:\n    cmds: []\n",
      "packages/app/package.json": JSON.stringify({ scripts: { "child-test": "echo child" } }),
      "packages/app/Makefile": "child-build:\n\t@echo child\n",
      "packages/app/Taskfile.yml": "version: '3'\nincludes:\n  tools: ./taskfiles/tools.yml\n",
      "packages/app/taskfiles/tools.yml": "version: '3'\ntasks:\n  verify:\n    cmds: []\n",
    });
    resolveRepoMock.mockResolvedValue(localSource(dir));
    await runTasksCommand(dir, { json: true, subdir: " ./packages/app/ " });
    const parsed = JSON.parse(logSpy.mock.calls.map((c) => String(c[0])).join("\n"));
    expect(parsed.repo).toBe("local/repo");
    expect(parsed.subdir).toBe("packages/app");
    expect(parsed.tasks.map((t: { command: string }) => t.command)).toEqual([
      "npm run child-test",
      "make child-build",
      "task tools:verify",
    ]);
    expect(parsed.gettingStarted).toContain("make child-build");
    expect(mockCleanup).toHaveBeenCalledTimes(1);
  });

  it("shows the selected working directory in human output", async () => {
    const dir = await repoWith({ "packages/app/Makefile": "child-build:\n\t@echo child\n" });
    resolveRepoMock.mockResolvedValue(localSource(dir));
    await runTasksCommand(dir, { subdir: "packages/app" });
    const out = logSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(out).toContain("Run these commands from: packages/app");
    expect(out).toContain("make child-build");
  });

  it.each(["../outside", "/outside"])(
    "rejects invalid scope %s before repository resolution",
    async (subdir) => {
      await expect(
        runTasksCommand("https://github.com/test/repo", { subdir, json: true })
      ).rejects.toThrow("process.exit");
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("Invalid subdir"));
      expect(resolveRepoMock).not.toHaveBeenCalled();
      expect(mockCleanup).not.toHaveBeenCalled();
      expect(logSpy).not.toHaveBeenCalled();
    }
  );

  it.each(["missing", "file.txt"])(
    "cleans the outer checkout after rejecting selected %s",
    async (subdir) => {
      const dir = await repoWith({ "file.txt": "owned" });
      resolveRepoMock.mockResolvedValue({ ...localSource(dir), isLocal: false });
      await expect(
        runTasksCommand("https://github.com/test/repo", { subdir, json: true })
      ).rejects.toThrow("process.exit");
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining(subdir));
      expect(mockCleanup).toHaveBeenCalledTimes(1);
      expect(logSpy).not.toHaveBeenCalled();
    }
  );

  it("honors keep-temp on a scoped failure and keeps JSON stdout empty", async () => {
    const dir = await repoWith({ "README.md": "owned" });
    resolveRepoMock.mockResolvedValue({ ...localSource(dir), isLocal: false });
    await expect(
      runTasksCommand("https://github.com/test/repo", {
        subdir: "missing",
        json: true,
        keepTemp: true,
      })
    ).rejects.toThrow("process.exit");
    expect(mockCleanup).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("Temporary clone kept at:"));
    expect(logSpy).not.toHaveBeenCalled();
  });

  it("accepts a contained alias and rejects an alias outside the selected repository", async () => {
    const dir = await repoWith({ "packages/app/Makefile": "child-build:\n\t@echo child\n" });
    const outside = await repoWith({ Makefile: "outside-build:\n\t@echo outside\n" });
    await symlink(
      join(dir, "packages/app"),
      join(dir, "alias"),
      process.platform === "win32" ? "junction" : "dir"
    );
    await symlink(
      outside,
      join(dir, "outside-alias"),
      process.platform === "win32" ? "junction" : "dir"
    );
    resolveRepoMock.mockResolvedValue(localSource(dir));
    await runTasksCommand(dir, { subdir: "alias", json: true });
    expect(JSON.parse(String(logSpy.mock.calls[0][0])).tasks[0].command).toBe("make child-build");
    logSpy.mockClear();
    await expect(runTasksCommand(dir, { subdir: "outside-alias", json: true })).rejects.toThrow(
      "process.exit"
    );
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("escapes repository root"));
    expect(logSpy).not.toHaveBeenCalled();
    expect(mockCleanup).toHaveBeenCalledTimes(2);
  });

  it("keeps the temporary clone with --keep-temp for remote repos", async () => {
    const dir = await repoWith({ "package.json": JSON.stringify({ scripts: { build: "tsc" } }) });
    resolveRepoMock.mockResolvedValue({
      path: dir,
      isLocal: false,
      repoName: "repo",
      repoInfo: { owner: "test", repo: "repo", fullName: "test/repo" },
      cleanup: () => mockCleanup(),
    });

    await runTasksCommand("https://github.com/test/repo", { keepTemp: true });
    expect(mockCleanup).not.toHaveBeenCalled();
  });

  it("persists only opted-in, user-confirmed progress and pauses when definitions change", async () => {
    const dir = await repoWith({
      "package.json": JSON.stringify({
        scripts: { build: "touch must-not-run", test: "echo test" },
      }),
    });
    const stateRoot = await repoWith({});
    vi.stubEnv("XDG_STATE_HOME", stateRoot);
    resolveRepoMock.mockResolvedValue(localSource(dir));

    await runTasksCommand(dir, { json: true });
    expect(await readdir(stateRoot)).toEqual([]);
    logSpy.mockClear();

    await runTasksCommand(dir, { session: true, json: true });
    let result = JSON.parse(String(logSpy.mock.calls.at(-1)?.[0]));
    expect(result.session).toEqual({
      steps: [
        { number: 1, command: "npm run build", source: "package.json", completed: false },
        { number: 2, command: "npm run test", source: "package.json", completed: false },
      ],
      next: 1,
    });
    await runTasksCommand(dir, { session: true, done: "1", json: true });
    await runTasksCommand(dir, { session: true, json: true });
    result = JSON.parse(String(logSpy.mock.calls.at(-1)?.[0]));
    expect(result.session.steps.map((step: { completed: boolean }) => step.completed)).toEqual([
      true,
      false,
    ]);
    expect(result.session.next).toBe(2);
    await expect(access(join(dir, "must-not-run"))).rejects.toMatchObject({ code: "ENOENT" });

    const sessionDir = join(stateRoot, "repo-bootcamp", "sessions");
    const [stateFile] = await readdir(sessionDir);
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({ scripts: { build: "echo changed", test: "echo test" } })
    );
    await expect(runTasksCommand(dir, { session: true, json: true })).rejects.toThrow(
      "process.exit"
    );
    expect(errorSpy).toHaveBeenLastCalledWith(expect.stringContaining("Task definitions changed"));
    expect(JSON.parse(await readFile(join(sessionDir, stateFile), "utf8")).completed).toEqual([1]);

    await runTasksCommand(dir, { session: true, restartSession: true, json: true });
    result = JSON.parse(String(logSpy.mock.calls.at(-1)?.[0]));
    expect(result.session.next).toBe(1);
    expect(result.session.steps.every((step: { completed: boolean }) => !step.completed)).toBe(
      true
    );
  });

  it("keeps progress separate for branches and selected packages", async () => {
    const dir = await repoWith({
      "package.json": JSON.stringify({ scripts: { test: "echo root" } }),
      "packages/app/package.json": JSON.stringify({ scripts: { test: "echo child" } }),
    });
    const stateRoot = await repoWith({});
    vi.stubEnv("XDG_STATE_HOME", stateRoot);
    execFileSync("git", ["init", "-q", dir]);
    const originalRef = execFileSync("git", ["symbolic-ref", "HEAD"], {
      cwd: dir,
      encoding: "utf8",
    }).trim();
    resolveRepoMock.mockResolvedValue(localSource(dir));

    await runTasksCommand(dir, { session: true, done: "1", json: true });
    await runTasksCommand(dir, { session: true, subdir: "packages/app", json: true });
    expect(JSON.parse(String(logSpy.mock.calls.at(-1)?.[0])).session.next).toBe(1);

    execFileSync("git", ["symbolic-ref", "HEAD", "refs/heads/other-session-branch"], { cwd: dir });
    await runTasksCommand(dir, { session: true, json: true });
    expect(JSON.parse(String(logSpy.mock.calls.at(-1)?.[0])).session.next).toBe(1);
    execFileSync("git", ["symbolic-ref", "HEAD", originalRef], { cwd: dir });
    await runTasksCommand(dir, { session: true, json: true });
    expect(JSON.parse(String(logSpy.mock.calls.at(-1)?.[0])).session.next).toBeNull();
  });

  it("keeps progress separate for detached remote revisions", async () => {
    const dir = await repoWith({
      "package.json": JSON.stringify({ scripts: { test: "echo test" } }),
    });
    const stateRoot = await repoWith({});
    const url = "https://github.com/example/repo";
    const sourceAt = (commitSha: string) => ({
      ...localSource(dir),
      isLocal: false,
      repoInfo: {
        owner: "example",
        repo: "repo",
        fullName: "example/repo",
        url,
        branch: "HEAD",
        commitSha,
      },
    });
    vi.stubEnv("XDG_STATE_HOME", stateRoot);
    resolveRepoMock.mockResolvedValue(sourceAt("a".repeat(40)));
    await runTasksCommand(url, { session: true, done: "1", json: true });

    resolveRepoMock.mockResolvedValue(sourceAt("b".repeat(40)));
    await runTasksCommand(url, { session: true, json: true });
    expect(JSON.parse(String(logSpy.mock.calls.at(-1)?.[0])).session.next).toBe(1);

    resolveRepoMock.mockResolvedValue(sourceAt("a".repeat(40)));
    await runTasksCommand(url, { session: true, json: true });
    expect(JSON.parse(String(logSpy.mock.calls.at(-1)?.[0])).session.next).toBeNull();
  });

  it("fails safely for invalid progress flags and corrupt state", async () => {
    const dir = await repoWith({
      "package.json": JSON.stringify({ scripts: { test: "echo test" } }),
    });
    const stateRoot = await repoWith({});
    vi.stubEnv("XDG_STATE_HOME", stateRoot);
    resolveRepoMock.mockResolvedValue(localSource(dir));
    await expect(runTasksCommand(dir, { done: "1" })).rejects.toThrow("process.exit");
    await expect(runTasksCommand(dir, { session: true, done: "1x" })).rejects.toThrow(
      "process.exit"
    );
    expect(resolveRepoMock).not.toHaveBeenCalled();
    await runTasksCommand(dir, { session: true, json: true });
    const sessionDir = join(stateRoot, "repo-bootcamp", "sessions");
    const [stateFile] = await readdir(sessionDir);
    await writeFile(join(sessionDir, stateFile), "{broken");
    await expect(runTasksCommand(dir, { session: true, json: true })).rejects.toThrow(
      "process.exit"
    );
    expect(await readFile(join(sessionDir, stateFile), "utf8")).toBe("{broken");
    await runTasksCommand(dir, { session: true, restartSession: true, json: true });
    expect(JSON.parse(String(logSpy.mock.calls.at(-1)?.[0])).session.next).toBe(1);
  });
});
