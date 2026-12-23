import { existsSync } from "fs";
import { mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";

import { afterEach, describe, expect, it } from "vitest";

import {
  analyzeBadges,
  analyzeCLIDrift,
  analyzeDocumentation,
  analyzeFrameworkDocs,
  analyzeVersionMismatches,
} from "../src/docs-analyzer.js";
import { fixDocumentation } from "../src/docs-fixer.js";

const dirs: string[] = [];

async function repoWith(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "bootcamp-docs-"));
  dirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    await writeFile(join(dir, rel), content, "utf-8");
  }
  return dir;
}

describe("docs-analyzer correctness", () => {
  afterEach(async () => {
    await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
    dirs.length = 0;
  });

  it("does not flag a Corepack packageManager integrity hash as a version mismatch", async () => {
    const dir = await repoWith({
      "package.json": JSON.stringify({ name: "x", packageManager: "pnpm@8.6.0+sha512.abcdef" }),
      "README.md": "# X\n\nRequires pnpm 8.6.0 to build.\n",
    });
    const mismatches = await analyzeVersionMismatches(dir);
    expect(mismatches.some((m) => (m.actual ?? "").includes("sha512"))).toBe(false);
  });

  it("does not run the project's code unless asked", async () => {
    const dir = await repoWith({
      "package.json": JSON.stringify({ name: "mytool", bin: "cli.js" }),
      "cli.js":
        "require('fs').writeFileSync(require('path').join(__dirname, 'ran'), ''); console.log('--verbose');\n",
      "README.md": "# mytool\n\n```\nmytool run\n```\n",
    });
    expect((await analyzeDocumentation(dir)).cliDrift).toEqual([]);
    expect(existsSync(join(dir, "ran"))).toBe(false);

    expect((await analyzeDocumentation(dir, { runProjectCli: true })).cliDrift).toHaveLength(1);
    expect(existsSync(join(dir, "ran"))).toBe(true);
  }, 30_000);

  it("flags undocumented TypeScript even when README contains 'scripts'/'tests' (no 'ts' substring false-negative)", async () => {
    const dir = await repoWith({
      "package.json": JSON.stringify({ name: "x", devDependencies: { typescript: "^5.0.0" } }),
      "README.md": "# X\n\nSee the scripts and tests folders for details.\n",
    });
    const issues = await analyzeFrameworkDocs(dir);
    expect(issues.some((i) => i.framework === "typescript")).toBe(true);
  });

  it("resolves the CLI command from pkg.name when bin is a string (never '0')", async () => {
    const dir = await repoWith({
      "package.json": JSON.stringify({ name: "mytool", bin: "cli.js" }),
      "cli.js": "console.log('Usage: mytool [--verbose] do things');\n",
      "README.md": "# mytool\n\n```\nmytool run\n```\n",
    });
    const drift = await analyzeCLIDrift(dir);
    expect(drift.length).toBeGreaterThan(0);
    expect(drift.every((d) => d.command === "mytool")).toBe(true);
    expect(drift.some((d) => d.command === "0")).toBe(false);
  }, 30_000);

  describe("version statements that are not requirements", () => {
    const engines = { engines: { node: ">=22" } };

    it.each([
      "Node.js 24.5+ supports automatic proxy configuration via environment variables.",
      "## Installation\n\nNode.js 24.5+ supports automatic proxy configuration.",
      "Since Node 18, `fetch` is global.",
    ])("neither flags nor rewrites %j", async (sentence) => {
      const readme = `# X\n\n${sentence}\n`;
      const dir = await repoWith({
        "package.json": JSON.stringify({ name: "x", ...engines }),
        "readme.md": readme,
      });
      const analysis = await analyzeDocumentation(dir);
      expect(analysis.versionMismatches).toEqual([]);
      await fixDocumentation(dir, analysis);
      expect(await readFile(join(dir, "readme.md"), "utf8")).toBe(readme);
    });

    it("repairs the requirement and leaves a fact about the same version alone", async () => {
      const dir = await repoWith({
        "package.json": JSON.stringify({ name: "x", ...engines }),
        "readme.md":
          "# X\n\n## Prerequisites\n\n- Node.js 18 or higher\n\n## Notes\n\nNode.js 18 added `fetch`.\n",
      });
      const analysis = await analyzeDocumentation(dir);
      expect(analysis.versionMismatches).toMatchObject([
        { type: "node", documented: "18", location: "readme.md" },
      ]);
      const summary = await fixDocumentation(dir, analysis);
      expect(summary).toMatchObject({ filesModified: 1, changesApplied: 1 });
      expect(summary.results[0].file).toBe("readme.md");
      const fixed = await readFile(join(dir, "readme.md"), "utf8");
      expect(fixed).toContain("- Node.js 22 or higher");
      expect(fixed).toContain("Node.js 18 added `fetch`.");
    });

    it("accepts every major in an engine range and writes one version, not the range", async () => {
      const pkg = JSON.stringify({ name: "x", engines: { node: "^22.18.0 || >=24.0.0" } });
      const both = await repoWith({
        "package.json": pkg,
        "README.md": "# X\n\nRequires Node.js 22.18+ or Node.js 24.\n",
      });
      expect(await analyzeVersionMismatches(both)).toEqual([]);

      const old = await repoWith({
        "package.json": pkg,
        "README.md": "# X\n\nRequires Node.js 16.\n",
      });
      await fixDocumentation(old, await analyzeDocumentation(old));
      expect(await readFile(join(old, "README.md"), "utf8")).toBe(
        "# X\n\nRequires Node.js 22.18.0.\n"
      );
    });
  });

  it("does not add a test helper or a similarly named package to the stack", async () => {
    const dir = await repoWith({
      "package.json": JSON.stringify({
        name: "x",
        devDependencies: { express: "^5.0.0", "jest-leak-detector": "^30.0.0" },
      }),
      "README.md": "# X\n\nAn HTTP client.\n",
    });
    expect(await analyzeFrameworkDocs(dir)).toEqual([]);
  });

  it("does not call subcommand options missing from the top-level help nonexistent", async () => {
    const dir = await repoWith({
      "package.json": JSON.stringify({ name: "mytool", bin: "cli.js" }),
      "cli.js":
        "console.log('Usage: mytool [command]\\n\\nOptions:\\n  --verbose\\n\\nCommands:\\n  scan');\n",
      "README.md": "# mytool\n\n```\nmytool --verbose scan --check\n```\n",
    });
    expect(await analyzeCLIDrift(dir)).toEqual([]);
  }, 30_000);

  it("accepts a badge address in angle brackets", async () => {
    const dir = await repoWith({
      "README.md": "[![Node](<https://img.shields.io/badge/node-22.x%20(LTS)-green>)](x)\n",
    });
    expect(await analyzeBadges(dir)).toEqual([]);
  });
});
