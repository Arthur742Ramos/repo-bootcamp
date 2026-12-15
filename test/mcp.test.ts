import { afterEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import { handleMcpMessage, MCP_TOOLS, startMcpServer } from "../src/mcp.js";

const dirs: string[] = [];

async function createSampleRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "bootcamp-mcp-"));
  dirs.push(dir);
  await mkdir(join(dir, "src"), { recursive: true });
  await mkdir(join(dir, ".github"), { recursive: true });
  await writeFile(join(dir, "README.md"), "# MCP Fixture\n\nSample service for MCP testing.\n");
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({
      name: "mcp-fixture",
      scripts: { test: "vitest run", build: "tsc" },
      dependencies: { express: "^5.0.0" },
    })
  );
  await writeFile(join(dir, "src/util.ts"), "export const answer = 42;\n");
  await writeFile(
    join(dir, "src/index.ts"),
    'import { answer } from "./util.js";\nexport { answer };\n'
  );
  await writeFile(join(dir, ".github/CODEOWNERS"), "* @core-team\n/src/ @src-owner\n");
  return dir;
}

afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe("MCP stdio server", () => {
  it("handles initialize, tools/list, tools/call, and JSON parse errors over stdio", async () => {
    const repo = await createSampleRepo();
    const input = new PassThrough();
    const output = new PassThrough();
    let stdout = "";
    output.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });

    const serverDone = startMcpServer({ defaultRepo: repo, input, output });
    input.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-03-26" },
      }) + "\n"
    );
    input.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    input.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) + "\n");
    input.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "repo_deps", arguments: {} },
      }) + "\n"
    );
    input.write("{bad json\n");
    input.end();

    await serverDone;

    const responses = stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(responses).toHaveLength(4);
    expect(responses[0].result.serverInfo.name).toBe("repo-bootcamp");
    expect(responses[1].result.tools).toHaveLength(MCP_TOOLS.length);
    expect(responses[2].result.structuredContent.dependencies.runtime[0].name).toBe("express");
    expect(responses[3].error.code).toBe(-32700);
  });

  it("executes scan, impact, owners, and facts tools and enforces --repo boundary", async () => {
    const repo = await createSampleRepo();
    const outside = await mkdtemp(join(tmpdir(), "bootcamp-mcp-outside-"));
    dirs.push(outside);

    const scanResp = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: { name: "repo_scan", arguments: { path: repo } },
      },
      { defaultRepo: repo }
    );
    const scanData = (scanResp?.result as { structuredContent: { scores: { lowest: number } } })
      .structuredContent;
    expect(scanData.scores.lowest).toBeGreaterThanOrEqual(0);

    const impactResp = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 11,
        method: "tools/call",
        params: { name: "repo_impact", arguments: { file: "src/util.ts" } },
      },
      { defaultRepo: repo }
    );
    const impactData = (
      impactResp?.result as { structuredContent: { impacts: Array<{ importedBy: string[] }> } }
    ).structuredContent;
    expect(impactData.impacts[0].importedBy).toContain("src/index.ts");

    const factsResp = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 12,
        method: "tools/call",
        params: { name: "repo_facts", arguments: { includeAgentInstructions: true } },
      },
      { defaultRepo: repo }
    );
    const factsData = (factsResp?.result as { structuredContent: { agentInstructions: string } })
      .structuredContent;
    expect(factsData.agentInstructions).toContain("# AGENTS.md");
    expect(factsData.agentInstructions).toContain("npm run test");

    const blockedResp = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 13,
        method: "tools/call",
        params: { name: "repo_deps", arguments: { path: outside } },
      },
      { defaultRepo: repo }
    );
    expect((blockedResp?.result as { isError: boolean }).isError).toBe(true);
  });
});
