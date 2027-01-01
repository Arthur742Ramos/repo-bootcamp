import { describe, it, expect, vi, beforeEach } from "vitest";
import { DEFAULT_MAX_FILES } from "../src/scan-limits.js";

const runPreflightCommand = vi.fn().mockResolvedValue(undefined);
const runAskCommand = vi.fn().mockResolvedValue(undefined);
const runDocsCommand = vi.fn().mockResolvedValue(undefined);
const runDepsCommand = vi.fn().mockResolvedValue(undefined);
const runRadarCommand = vi.fn().mockResolvedValue(undefined);
const runImpactCommand = vi.fn().mockResolvedValue(undefined);
const runCouplingCommand = vi.fn().mockResolvedValue(undefined);
const runCyclesCommand = vi.fn().mockResolvedValue(undefined);
const runOwnersCommand = vi.fn().mockResolvedValue(undefined);
const runTasksCommand = vi.fn().mockResolvedValue(undefined);
const runHealthCommand = vi.fn().mockResolvedValue(undefined);
const runMetricsCommand = vi.fn().mockResolvedValue(undefined);
const runPullRequestDiff = vi.fn().mockResolvedValue(undefined);
const runMainCommand = vi.fn().mockResolvedValue(undefined);
const runSecurityCommand = vi.fn().mockResolvedValue(undefined);
const runScanCommand = vi.fn().mockResolvedValue(undefined);
const startServer = vi.fn();

vi.mock("../src/commands/preflight-command.js", () => ({
  runPreflightCommand: (...args: any[]) => runPreflightCommand(...args),
}));
vi.mock("../src/commands/ask-command.js", () => ({
  runAskCommand: (...args: any[]) => runAskCommand(...args),
}));
vi.mock("../src/commands/docs-command.js", () => ({
  runDocsCommand: (...args: any[]) => runDocsCommand(...args),
}));
vi.mock("../src/commands/deps-command.js", () => ({
  runDepsCommand: (...args: any[]) => runDepsCommand(...args),
}));
vi.mock("../src/commands/radar-command.js", () => ({
  runRadarCommand: (...args: any[]) => runRadarCommand(...args),
}));
vi.mock("../src/commands/impact-command.js", () => ({
  runImpactCommand: (...args: any[]) => runImpactCommand(...args),
}));
vi.mock("../src/commands/coupling-command.js", () => ({
  runCouplingCommand: (...args: any[]) => runCouplingCommand(...args),
}));
vi.mock("../src/commands/cycles-command.js", () => ({
  runCyclesCommand: (...args: any[]) => runCyclesCommand(...args),
}));
vi.mock("../src/commands/owners-command.js", () => ({
  runOwnersCommand: (...args: any[]) => runOwnersCommand(...args),
}));
vi.mock("../src/commands/tasks-command.js", () => ({
  runTasksCommand: (...args: any[]) => runTasksCommand(...args),
}));
vi.mock("../src/commands/health-command.js", () => ({
  runHealthCommand: (...args: any[]) => runHealthCommand(...args),
}));
vi.mock("../src/commands/metrics-command.js", () => ({
  runMetricsCommand: (...args: any[]) => runMetricsCommand(...args),
}));
vi.mock("../src/commands/diff-command.js", () => ({
  runPullRequestDiff: (...args: any[]) => runPullRequestDiff(...args),
}));
vi.mock("../src/commands/main-command.js", () => ({
  runMainCommand: (...args: any[]) => runMainCommand(...args),
}));
vi.mock("../src/commands/security-command.js", () => ({
  runSecurityCommand: (...args: any[]) => runSecurityCommand(...args),
}));
vi.mock("../src/commands/scan-command.js", () => ({
  runScanCommand: (...args: any[]) => runScanCommand(...args),
}));
vi.mock("../src/web/server.js", () => ({
  startServer: (...args: any[]) => startServer(...args),
}));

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

describe("CLI option routing past root-command flag collisions", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.resetModules();
    ({ program } = await import("../src/cli.js"));
  });

  it("routes selected native and arbitrary trusted command agents without losing repeatable args", async () => {
    await runArgv([
      "./repo",
      "--agent",
      "command",
      "--agent-command",
      "node",
      "--agent-arg=--flag",
      "--agent-arg=value",
    ]);
    expect(runMainCommand).toHaveBeenCalledWith(
      "./repo",
      expect.objectContaining({
        agent: "command",
        agentCommand: "node",
        agentArgs: ["--flag", "value"],
      })
    );
    await runArgv(["ask", "./repo", "what?", "--agent", "codex"]);
    expect(runAskCommand).toHaveBeenCalledWith(
      "./repo",
      expect.objectContaining({ agent: "codex", question: "what?" })
    );
    await runArgv(["web", "--agent", "claude-code"]);
    expect(startServer).toHaveBeenCalledWith(3000, undefined, { agent: "claude-code" });
  });

  it.each([
    ["preflight", "./repo", "--subdir", "packages/api space"],
    ["--subdir", "packages/api space", "preflight", "./repo"],
    ["preflight", "./repo", "--subdir=packages/api space"],
    ["preflight", "./repo", "--subdir", "first", "--subdir", "packages/api space"],
    ["--subdir", "first", "preflight", "./repo", "--subdir", "packages/api space"],
    ["--subdir=first", "--subdir=packages/api space", "preflight", "./repo"],
  ])("routes package preflight flags: %s", async (...args) => {
    await runArgv(args);
    expect(runPreflightCommand).toHaveBeenCalledWith(
      "./repo",
      expect.objectContaining({ subdir: "packages/api space" })
    );
    expect(runMainCommand).not.toHaveBeenCalled();
  });

  it.each([
    ["preflight", "./repo", "--subdir", "first", "--subdir", ""],
    ["--subdir=first", "preflight", "./repo", "--subdir="],
  ])(
    "preserves an explicit empty final scope instead of recovering an obsolete value: %s",
    async (...args) => {
      await runArgv(args);
      expect(runPreflightCommand).toHaveBeenCalledWith(
        "./repo",
        expect.objectContaining({ subdir: "" })
      );
    }
  );

  it.each([
    [[], 30],
    [["--watch-interval", "1"], 1],
    [["--watch-interval=2147483"], 2147483],
  ] as const)("routes watch interval options %j as seconds", async (args, seconds) => {
    await runArgv(["./repo", "--watch", ...args]);
    expect(runMainCommand).toHaveBeenCalledWith(
      "./repo",
      expect.objectContaining({ watch: true, watchInterval: seconds })
    );
  });

  it.each([
    [[], DEFAULT_MAX_FILES, "default"],
    [["-m3"], 3, "cli"],
    [["--max-files=3", "-m4"], 4, "cli"],
  ] as const)(
    "routes generation scan limits %j without changing option provenance",
    async (args, maxFiles, source) => {
      await runArgv(["./repo", ...args]);
      expect(runMainCommand).toHaveBeenCalledWith(
        "./repo",
        expect.objectContaining({
          maxFiles,
          optionSource: expect.objectContaining({ maxFiles: source }),
        })
      );
    }
  );

  it("advertises scoped preflight in help and generated completion specs", async () => {
    const { collectCompletionSpec } = await import("../src/completion.js");
    const command = program.commands.find((command) => command.name() === "preflight")!;
    expect(command.helpInformation()).toContain("--subdir <path>");
    const spec = collectCompletionSpec(program).commands.find(
      (command) => command.name === "preflight"
    )!;
    expect(spec.optionSpecs).toContainEqual(
      expect.objectContaining({ flags: ["--subdir"], value: "required" })
    );
  });

  it("routes ask --branch and --model to the ask command", async () => {
    await runArgv(["ask", "./repo", "--branch", "dev", "--model", "m1"]);
    expect(runAskCommand).toHaveBeenCalledTimes(1);
    const [repo, opts] = runAskCommand.mock.calls[0];
    expect(repo).toBe("./repo");
    expect(opts.branch).toBe("dev");
    expect(opts.model).toBe("m1");
  });

  it("routes a positional question to the ask command (one-shot mode)", async () => {
    await runArgv(["ask", "./repo", "Where is the entrypoint?"]);
    expect(runAskCommand).toHaveBeenCalledTimes(1);
    const [repo, opts] = runAskCommand.mock.calls[0];
    expect(repo).toBe("./repo");
    expect(opts.question).toBe("Where is the entrypoint?");
  });

  it("routes the -q/--question flag to the ask command", async () => {
    await runArgv(["ask", "./repo", "--question", "flag question"]);
    const [, opts] = runAskCommand.mock.calls[0];
    expect(opts.question).toBe("flag question");
  });

  it("prefers the positional question over the --question flag", async () => {
    await runArgv(["ask", "./repo", "positional q", "--question", "flag q"]);
    const [, opts] = runAskCommand.mock.calls[0];
    expect(opts.question).toBe("positional q");
  });

  it("leaves ask question undefined in interactive mode", async () => {
    await runArgv(["ask", "./repo"]);
    const [, opts] = runAskCommand.mock.calls[0];
    expect(opts.question).toBeUndefined();
  });

  it("threads --exclude and --subdir into the main command options", async () => {
    await runArgv(["./repo", "--exclude", "dist", "vendor", "--subdir", "packages/app"]);
    expect(runMainCommand).toHaveBeenCalledTimes(1);
    const [repo, opts] = runMainCommand.mock.calls[0];
    expect(repo).toBe("./repo");
    expect(opts.exclude).toEqual(["dist", "vendor"]);
    expect(opts.subdir).toBe("packages/app");
  });

  it("leaves exclude/subdir undefined when the flags are absent", async () => {
    await runArgv(["./repo"]);
    const [, opts] = runMainCommand.mock.calls[0];
    expect(opts.exclude).toBeUndefined();
    expect(opts.subdir).toBeUndefined();
  });

  it("threads --host and --port into startServer for the web command", async () => {
    await runArgv(["web", "--host", "0.0.0.0", "--port", "0"]);
    expect(startServer).toHaveBeenCalledWith(0, "0.0.0.0");
  });

  it("defaults the web host to undefined (server binds loopback)", async () => {
    await runArgv(["web", "--port", "0"]);
    expect(startServer).toHaveBeenCalledWith(0, undefined);
  });

  it("routes docs --branch to the docs command", async () => {
    await runArgv(["docs", "./repo", "--branch", "release", "--check"]);
    expect(runDocsCommand).toHaveBeenCalledTimes(1);
    const [repo, opts] = runDocsCommand.mock.calls[0];
    expect(repo).toBe("./repo");
    expect(opts.branch).toBe("release");
    expect(opts.check).toBe(true);
  });

  it("routes diff --format, --full-clone, and --keep-temp to the diff command", async () => {
    await runArgv(["diff", "owner/repo#1", "--format", "html", "--full-clone", "--keep-temp"]);
    expect(runPullRequestDiff).toHaveBeenCalledTimes(1);
    const [target, opts] = runPullRequestDiff.mock.calls[0];
    expect(target).toBe("owner/repo#1");
    expect(opts.format).toBe("html");
    expect(opts.fullClone).toBe(true);
    expect(opts.keepTemp).toBe(true);
  });

  it("leaves options unset when not provided", async () => {
    await runArgv(["diff", "owner/repo#2"]);
    const [, opts] = runPullRequestDiff.mock.calls[0];
    expect(opts.format).toBeUndefined();
    expect(opts.fullClone).toBe(false);
    expect(opts.keepTemp).toBe(false);
  });

  it.each(["ask", "docs"])("uses the final repeated branch for %s", async (action) => {
    await runArgv(["--branch", "main", action, "./repo", "--branch", "release"]);
    const run = action === "ask" ? runAskCommand : runDocsCommand;
    expect(run.mock.calls[0][1].branch).toBe("release");
  });

  it.each(["ask", "docs"])("preserves an explicit blank branch reset for %s", async (action) => {
    await runArgv([action, "./repo", "--branch", "main", "--branch", ""]);
    const run = action === "ask" ? runAskCommand : runDocsCommand;
    expect(run.mock.calls[0][1].branch).toBe("");
  });

  it("preserves final Ask model and positional question precedence", async () => {
    await runArgv([
      "ask",
      "./repo",
      "positional",
      "--model",
      "first",
      "--model",
      "--verbose",
      "--question",
      "flag",
    ]);
    expect(runAskCommand.mock.calls[0][1]).toMatchObject({
      model: "--verbose",
      question: "positional",
    });
    expect(runAskCommand.mock.calls[0][1].verbose).not.toBe(true);
  });

  it("routes final Diff output and format, including blank resets", async () => {
    await runArgv([
      "diff",
      "owner/repo#1",
      "--output",
      "first",
      "--output",
      "",
      "--format",
      "html",
      "--format",
      "",
    ]);
    expect(runPullRequestDiff.mock.calls[0][1]).toMatchObject({
      output: "",
      format: "",
      keepTemp: false,
    });
  });

  it.each(["--keep-temp", "--full-clone", "--verbose"])(
    "keeps Diff output operand %s separate from booleans",
    async (operand) => {
      await runArgv(["diff", "owner/repo#1", "--output", operand]);
      expect(runPullRequestDiff.mock.calls[0][1]).toMatchObject({
        output: operand,
        keepTemp: false,
        fullClone: false,
        verbose: false,
      });
    }
  );
  it("preserves short branch/output aliases around the command boundary", async () => {
    await runArgv(["-o", "before", "diff", "owner/repo#1", "-o", "after"]);
    expect(runPullRequestDiff.mock.calls[0][1].output).toBe("after");
  });

  it("routes --format sarif on security and scan past the root --format collision", async () => {
    await runArgv(["security", ".", "--format", "sarif"]);
    expect(runSecurityCommand.mock.calls[0][1]).toMatchObject({ format: "sarif" });
    await runArgv(["scan", ".", "--format", "sarif"]);
    expect(runScanCommand.mock.calls[0][1]).toMatchObject({ format: "sarif" });
  });

  it.each([
    ["preflight", runPreflightCommand, 1],
    ["docs", runDocsCommand, 1],
    ["deps", runDepsCommand, 1],
    ["radar", runRadarCommand, 1],
    ["impact", runImpactCommand, 2],
    ["coupling", runCouplingCommand, 1],
    ["cycles", runCyclesCommand, 1],
    ["owners", runOwnersCommand, 1],
    ["tasks", runTasksCommand, 1],
    ["health", runHealthCommand, 1],
    ["metrics", runMetricsCommand, 1],
    ["scan", runScanCommand, 1],
    ["security", runSecurityCommand, 1],
  ] as const)(
    "routes --auth and --host-provider to %s from both subcommand and root positions",
    async (cmd, runner, optsIndex) => {
      const repoUrl = "https://git.corp.example/acme/private-repo";

      await runArgv([cmd, repoUrl, "--auth", "--host-provider", "git.corp.example=github"]);
      expect(runner).toHaveBeenCalledTimes(1);
      expect(runner.mock.calls[0][optsIndex]).toMatchObject({
        auth: true,
        customHosts: { "git.corp.example": "github" },
      });

      vi.clearAllMocks();
      vi.resetModules();
      ({ program } = await import("../src/cli.js"));

      await runArgv([
        "--auth",
        "--host-provider=git.corp.example=github",
        cmd,
        repoUrl,
        "--host-provider=gitlab.corp.example=gitlab",
      ]);
      expect(runner).toHaveBeenCalledTimes(1);
      expect(runner.mock.calls[0][optsIndex]).toMatchObject({
        auth: true,
        customHosts: {
          "git.corp.example": "github",
          "gitlab.corp.example": "gitlab",
        },
      });
    }
  );
});
