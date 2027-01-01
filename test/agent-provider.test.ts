import { describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createCommandLlmClient,
  getAgentInvocation,
  parseAgentProvider,
  validateAgentSelection,
} from "../src/agent-provider.js";
import {
  createSessionWithFallback,
  resolveAnalysisInputs,
  formatSnapshotExcerpts,
} from "../src/agent.js";
import type { AgentSelection, BootcampOptions, ScanResult } from "../src/types.js";

const echoScript = `
const fs = require("node:fs");
const request = JSON.parse(fs.readFileSync(0, "utf8"));
console.log(JSON.stringify({ request, cwd: process.cwd(), args: process.argv.slice(1), model: process.env.REPO_BOOTCAMP_AGENT_MODEL }));
`;

const options = (script: string, ...args: string[]): AgentSelection => ({
  agent: "command",
  agentCommand: process.execPath,
  agentArgs: ["-e", script, "--", ...args],
});

describe("agent provider selection", () => {
  it("uses explicit native CLI constraints and no Copilot model name", () => {
    expect(getAgentInvocation({ agent: "codex" })).toEqual(
      expect.objectContaining({
        executable: "codex",
        args: expect.arrayContaining([
          "exec",
          "--sandbox",
          "read-only",
          "--ephemeral",
          "--ignore-user-config",
          "-",
        ]),
      })
    );
    expect(getAgentInvocation({ agent: "claude-code" }, "sonnet").args).toEqual(
      expect.arrayContaining([
        "--print",
        "--tools",
        "",
        "--strict-mcp-config",
        "--no-session-persistence",
        "--model",
        "sonnet",
      ])
    );
    expect(getAgentInvocation({ agent: "codex" }).args).not.toContain("--model");
    expect(() =>
      getAgentInvocation({ agent: "codex" }, "--dangerously-bypass-approvals-and-sandbox")
    ).toThrow("Invalid agent model");
    expect(() => validateAgentSelection({ agent: "command" })).toThrow("requires --agent-command");
    expect(() => validateAgentSelection({ agent: "codex", agentCommand: "arbitrary" })).toThrow(
      "require --agent command"
    );
    expect(() => parseAgentProvider("not-real")).toThrow("Unknown agent");
  });

  it("allows an explicit native launcher without permitting a shell shim", () => {
    const native = getAgentInvocation(
      { agent: "codex", agentExecutable: process.execPath },
      "chosen"
    );
    expect(native.executable).toBe(process.execPath);
    expect(native.args).toContain("--sandbox");
    expect(() =>
      getAgentInvocation({ agent: "codex", agentExecutable: join(tmpdir(), "codex.cmd") })
    ).toThrow("not a shell or batch shim");
    expect(() =>
      validateAgentSelection({ agent: "copilot", agentExecutable: process.execPath })
    ).toThrow("requires --agent");
  });

  it("separates cache identities and keeps default Copilot unchanged", () => {
    const common = {
      focus: "all",
      audience: "all",
      maxFiles: 50,
      branch: "",
      output: "",
      noClone: true,
      verbose: false,
    } as BootcampOptions;
    const baseline = resolveAnalysisInputs(".", common);
    expect(resolveAnalysisInputs(".", { ...common, agent: "copilot" }).fingerprint).toBe(
      baseline.fingerprint
    );
    expect(resolveAnalysisInputs(".", { ...common, agent: "codex" }).fast).toBe(true);
    expect(resolveAnalysisInputs(".", { ...common, agent: "codex" }).fingerprint).not.toBe(
      resolveAnalysisInputs(".", { ...common, agent: "claude-code" }).fingerprint
    );
    expect(
      resolveAnalysisInputs(".", { ...common, agent: "codex", fast: true }).fingerprint
    ).not.toBe(resolveAnalysisInputs(".", { ...common, fast: true }).fingerprint);
  });

  it("only uses scanned excerpts, never a path excluded by the scan", () => {
    const scan = {
      files: [{ path: "visible.ts", isDirectory: false, size: 1 }],
      keySourceFiles: new Map([
        ["visible.ts", "safe"],
        ["excluded.ts", "secret"],
      ]),
    } as ScanResult;
    expect(formatSnapshotExcerpts(scan)).toContain("safe");
    expect(formatSnapshotExcerpts(scan)).not.toContain("secret");
  });
});

describe("command-backed sessions", () => {
  it("passes structured stdin, literal argument values, a bounded conversation, and native default", async () => {
    const client = createCommandLlmClient(options(echoScript, "literal ; echo untouched"));
    const { session, model } = await createSessionWithFallback(client, {
      systemMessage: { content: "test instructions" },
    });
    expect(model).toBe("command:default");
    let response = "";
    session.on((event) => {
      response += event.data.deltaContent ?? "";
    });
    await session.sendAndWait({ prompt: "first" }, 5000);
    const first = JSON.parse(response);
    expect(first.cwd).not.toBe(process.cwd());
    expect(first.cwd).toContain("repo-bootcamp-agent-");
    expect(first.request.instructions).toContain("test instructions");
    expect(first.request.prompt).toBe("first");
    expect(first.args).toEqual(["literal ; echo untouched"]);
    response = "";
    await session.sendAndWait({ prompt: "second" }, 5000);
    const second = JSON.parse(response);
    expect(second.request.conversation[0].prompt).toBe("first");
    expect(second.request.prompt).toBe("second");
    await client.stop();
  });

  it("passes an explicit model through the generic environment and refuses tools", async () => {
    const c = createCommandLlmClient(options(echoScript));
    await expect(c.createSession({ tools: [{}] })).rejects.toThrow("prompt-only");
    const { session, model } = await createSessionWithFallback(c, {}, false, "chosen");
    expect(model).toBe("chosen");
    let response = "";
    session.on((event) => {
      response += event.data.deltaContent ?? "";
    });
    await session.sendAndWait({ prompt: "hello" }, 5000);
    expect(JSON.parse(response).model).toBe("chosen");
    await c.stop();
  });

  it("fails closed on nonzero status, empty response, timeout and oversized output", async () => {
    for (const [script, timeout, error] of [
      ["process.stdin.resume();process.exitCode=7", 5000, "exited unsuccessfully"],
      ["process.stdin.resume()", 5000, "empty response"],
      ["process.stdin.resume();setInterval(()=>{},1000)", 100, "timed out"],
      ["process.stdin.resume();console.log('x'.repeat(2100000))", 5000, "output limit"],
    ] as const) {
      const c = createCommandLlmClient(options(script));
      const session = await c.createSession({});
      await expect(session.sendAndWait({ prompt: "hello" }, timeout)).rejects.toThrow(error);
      await c.stop();
    }
  });

  it("rejects at the deadline even if a detached helper holds inherited pipes", async () => {
    const script = `
      const { spawn } = require("node:child_process");
      const helper = spawn(process.execPath, ["-e", "setTimeout(()=>{},4000)"], {
        cwd: require("node:os").tmpdir(), detached: true, stdio: ["ignore", 1, 2], windowsHide: true
      });
      helper.unref();
      process.stdin.resume();
    `;
    const c = createCommandLlmClient(options(script));
    const session = await c.createSession({});
    const start = Date.now();
    await expect(session.sendAndWait({ prompt: "hello" }, 750)).rejects.toThrow("timed out");
    expect(Date.now() - start).toBeLessThan(3000);
    await c.stop();
  });

  it("cancels an active request without waiting for a provider close", async () => {
    const c = createCommandLlmClient(options("process.stdin.resume();setInterval(()=>{},1000)"));
    const session = await c.createSession({});
    const request = session.sendAndWait({ prompt: "hello" }, 10000);
    const rejection = expect(request).rejects.toThrow("request stopped");
    await new Promise((resolve) => setTimeout(resolve, 250));
    await c.stop();
    await rejection;
  });

  it("cancels a request before scratch setup can launch the provider", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bootcamp-cancel-check-"));
    try {
      const marker = join(dir, "launched");
      const c = createCommandLlmClient(
        options(
          "require('node:fs').writeFileSync(process.argv[1], 'started');process.stdin.resume();console.log('ran')",
          marker
        )
      );
      const session = await c.createSession({});
      const rejection = expect(session.sendAndWait({ prompt: "hello" }, 5000)).rejects.toThrow(
        "request stopped"
      );
      await c.stop();
      await rejection;
      const { access } = await import("node:fs/promises");
      await expect(access(marker)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("does not launch a repo-relative executable from the agent scratch directory", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bootcamp-provider-check-"));
    try {
      const file = join(dir, "marker.txt");
      await writeFile(file, "untouched");
      const c = createCommandLlmClient(
        options("process.stdin.resume();console.log(require('node:fs').existsSync('marker.txt'))")
      );
      const session = await c.createSession({});
      let response = "";
      session.on((event) => {
        response += event.data.deltaContent ?? "";
      });
      await session.sendAndWait({ prompt: "check" }, 5000);
      expect(response).toBe("false");
      await c.stop();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
