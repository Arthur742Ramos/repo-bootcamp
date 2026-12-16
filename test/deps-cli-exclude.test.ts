import { beforeEach, describe, expect, it, vi } from "vitest";

const runDepsCommand = vi.fn().mockResolvedValue(undefined);

vi.mock("../src/commands/deps-command.js", () => ({
  runDepsCommand: (...args: any[]) => runDepsCommand(...args),
}));
vi.mock("../src/web/server.js", () => ({ startServer: vi.fn() }));

let program: import("commander").Command;

async function runArgv(argv: string[]): Promise<void> {
  const saved = process.argv;
  process.argv = ["node", "cli", ...argv];
  try {
    await program.parseAsync(process.argv);
  } finally {
    process.argv = saved;
  }
}

describe("deps --exclude routing", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.resetModules();
    ({ program } = await import("../src/cli.js"));
  });

  it("forwards subcommand --exclude globs to the deps command", async () => {
    await runArgv(["deps", "./repo", "--exclude", "samples/**", "--exclude", "legacy/**"]);
    expect(runDepsCommand).toHaveBeenCalledTimes(1);
    expect(runDepsCommand.mock.calls[0][1]).toMatchObject({
      exclude: ["samples/**", "legacy/**"],
    });
  });

  it("forwards a root-position --exclude to the deps command", async () => {
    await runArgv(["--exclude=samples/**", "deps", "./repo"]);
    expect(runDepsCommand.mock.calls[0][1]).toMatchObject({ exclude: ["samples/**"] });
  });

  it("omits exclusions when none are given", async () => {
    await runArgv(["deps", "./repo"]);
    expect(runDepsCommand.mock.calls[0][1]).not.toHaveProperty("exclude");
  });
});
