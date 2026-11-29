import { mkdtemp, mkdir, rm, writeFile, symlink } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";

import { afterEach, describe, expect, it } from "vitest";

import { buildImportGraph } from "../src/impact.js";
import type { FileInfo } from "../src/types.js";

const dirs: string[] = [];

async function makeRepo(
  files: Record<string, string>
): Promise<{ repoPath: string; fileInfos: FileInfo[] }> {
  const repoPath = await mkdtemp(join(tmpdir(), "bootcamp-graph-"));
  dirs.push(repoPath);
  const fileInfos: FileInfo[] = [];
  for (const [rel, content] of Object.entries(files)) {
    const full = join(repoPath, rel);
    await mkdir(join(full, ".."), { recursive: true });
    await writeFile(full, content, "utf-8");
    fileInfos.push({ path: rel, size: content.length, isDirectory: false });
  }
  return { repoPath, fileInfos };
}

describe("buildImportGraph import resolution", () => {
  afterEach(async () => {
    await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
    dirs.length = 0;
  });

  it.each([
    'module "example.invalid/m"',
    "module (\n  example.invalid/m\n)",
    String.raw`module (
  "example.invalid/\x6d" // comment
)`,
    String.raw`module "example.invalid/\x6d"`,
    "\tmodule\texample.invalid/m // comment\r\n",
  ])("resolves internal Go imports from a valid module directive: %s", async (manifest) => {
    const { repoPath, fileInfos } = await makeRepo({
      "go.mod": `${manifest}\ngo 1.23\n`,
      "a/a.go": 'package a\nimport "example.invalid/m/b"\n',
      "b/b.go": 'package b\nimport "example.invalid/m/a"\n',
    });
    const graph = await buildImportGraph(repoPath, fileInfos);
    expect(graph.get("a/a.go")?.imports).toEqual(["b/b.go"]);
    expect(graph.get("b/b.go")?.imports).toEqual(["a/a.go"]);
  });

  it.each([
    "module example.invalid/m extra",
    "module example.invalid/m\nmodule example.invalid/m",
    "module (\nexample.invalid/m\nexample.invalid/other\n)",
    "module (\nexample.invalid/m\n)\nmodule example.invalid/other",
    "module (\nexample.invalid/m",
    'module "example.invalid/m',
    "replace (\nmodule example.invalid/m\n)",
  ])("does not use malformed or nested directives as a Go module path: %s", async (manifest) => {
    const { repoPath, fileInfos } = await makeRepo({
      "go.mod": `${manifest}\ngo 1.23\n`,
      "a/a.go": 'package a\nimport "example.invalid/m/b"\n',
      "b/b.go": "package b\n",
    });
    const graph = await buildImportGraph(repoPath, fileInfos);
    expect(graph.get("a/a.go")?.imports).toEqual([]);
  });

  it("resolves ESM/TypeScript `.js` specifiers to their `.ts` source", async () => {
    const { repoPath, fileInfos } = await makeRepo({
      "src/util.ts": "export const add = (a: number, b: number): number => a + b;\n",
      "src/index.ts": 'import { add } from "./util.js";\n\nadd(1, 2);\n',
    });
    const graph = await buildImportGraph(repoPath, fileInfos);
    expect(graph.get("src/index.ts")?.imports).toContain("src/util.ts");
    expect(graph.get("src/util.ts")?.importedBy).toContain("src/index.ts");
  });

  it("resolves `.mjs` specifiers to their `.mts` source ahead of a `.ts` decoy", async () => {
    const { repoPath, fileInfos } = await makeRepo({
      "src/helper.ts": "export const noop = (): void => {};\n",
      "src/helper.mts": "export const noop = (): void => {};\n",
      "src/app.ts": 'import { noop } from "./helper.mjs";\n\nnoop();\n',
    });
    const graph = await buildImportGraph(repoPath, fileInfos);
    expect(graph.get("src/app.ts")?.imports).toEqual(["src/helper.mts"]);
    expect(graph.get("src/helper.ts")?.importedBy).toEqual([]);
  });

  it("still resolves extensionless and index imports", async () => {
    const { repoPath, fileInfos } = await makeRepo({
      "src/lib/index.ts": "export const x = 1;\n",
      "src/main.ts": 'import { x } from "./lib";\n\nexport const y = x;\n',
    });
    const graph = await buildImportGraph(repoPath, fileInfos);
    expect(graph.get("src/main.ts")?.imports).toContain("src/lib/index.ts");
  });

  it.each(["m", "c"])(
    "resolves .%sjs sources, declarations, and exact files by module kind",
    async (kind) => {
      const { repoPath, fileInfos } = await makeRepo({
        [`src/main.${kind}ts`]: `import "./source.${kind}js"; import "./types.${kind}js"; import "./actual.${kind}js";`,
        [`src/source.${kind}ts`]: `export * from "./main.${kind}js";`,
        "src/source.ts": "export {};",
        [`src/types.d.${kind}ts`]: "export declare const x: number;",
        "src/types.ts": "export {};",
        [`src/actual.${kind}js`]: "export const x = 1;",
        [`src/actual.${kind}ts`]: "export const x = 2;",
      });
      const graph = await buildImportGraph(repoPath, fileInfos);
      expect(graph.get(`src/main.${kind}ts`)?.imports).toEqual([
        `src/source.${kind}ts`,
        `src/types.d.${kind}ts`,
        `src/actual.${kind}js`,
      ]);
      expect(graph.get(`src/source.${kind}ts`)?.imports).toEqual([`src/main.${kind}ts`]);
      expect(graph.get("src/source.ts")?.importedBy).toEqual([]);
      expect(graph.get("src/types.ts")?.importedBy).toEqual([]);
      expect(graph.get(`src/actual.${kind}ts`)?.importedBy).toEqual([]);
    }
  );

  it("does not guess module-kind sources from extensionless imports or incompatible JS extensions", async () => {
    const { repoPath, fileInfos } = await makeRepo({
      "src/main.ts": 'import "./a"; import "./dir"; import "./a.cjs"; import "./b.mjs";',
      "src/a.mts": "export {};",
      "src/b.cts": "export {};",
      "src/dir/index.mts": "export {};",
      "src/dir/index.cts": "export {};",
      "src/a.ts": "export {};",
      "src/b.ts": "export {};",
    });
    const graph = await buildImportGraph(repoPath, fileInfos);
    expect(graph.get("src/main.ts")?.imports).toEqual(["src/a.ts"]);
    expect(graph.get("src/a.mts")?.importedBy).toEqual([]);
    expect(graph.get("src/b.cts")?.importedBy).toEqual([]);
  });

  it("prefers a real `.js` file over a same-named `.ts` source", async () => {
    const { repoPath, fileInfos } = await makeRepo({
      "src/legacy.js": "export default {};\n",
      "src/legacy.ts": "export const y = 2;\n",
      "src/consumer.ts": 'import legacy from "./legacy.js";\n\nexport const z = legacy;\n',
    });
    const graph = await buildImportGraph(repoPath, fileInfos);
    expect(graph.get("src/consumer.ts")?.imports).toContain("src/legacy.js");
    expect(graph.get("src/legacy.ts")?.importedBy ?? []).not.toContain("src/consumer.ts");
  });

  it("resolves Go internal imports via the go.mod module prefix", async () => {
    const { repoPath, fileInfos } = await makeRepo({
      "go.mod": "module example.com/m\n\ngo 1.21\n",
      "main.go": 'package main\n\nimport "example.com/m/internal/x"\n\nfunc main() { x.Run() }\n',
      "internal/x/x.go": "package x\n\nfunc Run() {}\n",
    });
    const graph = await buildImportGraph(repoPath, fileInfos);
    expect(graph.get("main.go")?.imports).toContain("internal/x/x.go");
    expect(graph.get("internal/x/x.go")?.importedBy).toContain("main.go");
  });

  it("resolves every path in a grouped Go import block and skips stdlib", async () => {
    const { repoPath, fileInfos } = await makeRepo({
      "go.mod": "module mymod\n",
      "main.go": [
        "package main",
        "",
        "import (",
        '\t"fmt"',
        '\t"mymod/internal/a"',
        '\t"mymod/pkg/b"',
        ")",
        "",
        "func main() { fmt.Println(a.X, b.Y) }",
      ].join("\n"),
      "internal/a/a.go": "package a\n\nvar X = 1\n",
      "pkg/b/b.go": "package b\n\nvar Y = 2\n",
    });
    const graph = await buildImportGraph(repoPath, fileInfos);
    const imports = graph.get("main.go")?.imports ?? [];
    // Both grouped internal imports resolve (not just the last one).
    expect(imports).toContain("internal/a/a.go");
    expect(imports).toContain("pkg/b/b.go");
    // The stdlib "fmt" import has no module prefix, so it forms no internal edge.
    expect(imports).not.toContain("fmt");
  });

  it("finds inline Go import groups and ignores imports after the header", async () => {
    const { repoPath, fileInfos } = await makeRepo({
      "go.mod": "module example.com/probe\n\ngo 1.22\n",
      "a/a.go": [
        "package a",
        '/* import "example.com/probe/decoy" */',
        'import (_ "example.com/probe/b"; . `example.com/probe/c`) // trailing comment',
        'import /* skip ) and "example.com/probe/decoy" */ _ "example.com/probe/d"',
        "const source = `",
        'import "example.com/probe/decoy"',
        "`",
      ].join("\n"),
      "b/b.go": 'package b\nimport _ "example.com/probe/a"\n',
      "c/c.go": "package c\n",
      "d/d.go": "package d\n",
      "decoy/decoy.go": "package decoy\n",
    });
    const graph = await buildImportGraph(repoPath, fileInfos);
    expect(graph.get("a/a.go")?.imports).toEqual(["b/b.go", "c/c.go", "d/d.go"]);
    expect(graph.get("b/b.go")?.imports).toEqual(["a/a.go"]);
    expect(graph.get("decoy/decoy.go")?.importedBy).toEqual([]);
  });

  it("resolves interpreted Go import paths containing byte and Unicode escapes", async () => {
    const { repoPath, fileInfos } = await makeRepo({
      "go.mod": "module example.com/probe\n",
      "a/a.go": [
        "package a",
        'import _ "\\x65xample.com/probe/b"',
        'import (_ "example.com/probe/\\143"; _ "example.com/probe/\\u0064")',
        'import _ "example.com/probe/\\U00000065"',
      ].join("\n"),
      "b/b.go": 'package b\nimport _ "example.com/probe/a"\n',
      "c/c.go": "package c\n",
      "d/d.go": "package d\n",
      "e/e.go": "package e\n",
    });
    const graph = await buildImportGraph(repoPath, fileInfos);
    expect(graph.get("a/a.go")?.imports).toEqual(["b/b.go", "c/c.go", "d/d.go", "e/e.go"]);
    expect(graph.get("b/b.go")?.imports).toEqual(["a/a.go"]);
  });

  it("resolves tsconfig `paths` aliases to their target files", async () => {
    const { repoPath, fileInfos } = await makeRepo({
      "tsconfig.json": '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["src/*"] } } }',
      "src/lib/db.ts": "export const db = 1;\n",
      "src/index.ts": 'import { db } from "@/lib/db";\n',
    });
    const graph = await buildImportGraph(repoPath, fileInfos);
    expect(graph.get("src/index.ts")?.imports).toContain("src/lib/db.ts");
    expect(graph.get("src/lib/db.ts")?.importedBy).toContain("src/index.ts");
  });

  it("selects exact and longest-prefix mappings regardless of broad alias order", async () => {
    const { repoPath, fileInfos } = await makeRepo({
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          paths: {
            "*": ["src/fallback.ts"],
            "@app/*": ["src/broad/*"],
            "@app/features/*": ["src/features/*"],
            "@app/core": ["src/core.ts"],
          },
        },
      }),
      "main.ts": 'import "@app/core"; import "@app/features/one";',
      "src/fallback.ts": "export {};",
      "src/core.ts": "export {};",
      "src/features/one.ts": "export {};",
      "src/broad/core.ts": "export {};",
      "src/broad/features/one.ts": "export {};",
    });
    const graph = await buildImportGraph(repoPath, fileInfos);
    expect(graph.get("main.ts")?.imports).toEqual(["src/core.ts", "src/features/one.ts"]);
    expect(graph.get("src/core.ts")?.importedBy).toEqual(["main.ts"]);
    expect(graph.get("src/fallback.ts")?.importedBy).toEqual([]);
  });

  it("captures only the wildcard between a matching prefix and suffix", async () => {
    const { repoPath, fileInfos } = await makeRepo({
      "tsconfig.json": JSON.stringify({
        compilerOptions: { paths: { "@/*/test": ["src/*.test.ts"] } },
      }),
      "main.ts": 'import "@/widgets/test"; import "@/widgets/dev"; import "@/test";',
      "src/widgets.test.ts": "export {};",
      "src/widgets/test.test.ts": "export {};",
      "src/widgets/dev.test.ts": "export {};",
      "src/test.test.ts": "export {};",
    });
    const graph = await buildImportGraph(repoPath, fileInfos);
    expect(graph.get("main.ts")?.imports).toEqual(["src/widgets.test.ts"]);
  });

  it("tries only the selected mapping's ordered targets without falling through to baseUrl", async () => {
    const { repoPath, fileInfos } = await makeRepo({
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          baseUrl: "src",
          paths: {
            "*": ["fallback.ts"],
            "@app/missing": ["missing.ts"],
            "@app/target": ["missing-first.ts", "target.ts", "fallback.ts"],
            "base-target": ["missing.ts"],
          },
        },
      }),
      "main.ts": 'import "@app/missing"; import "@app/target"; import "base-target";',
      "src/fallback.ts": "export {};",
      "src/target.ts": "export {};",
      "src/base-target.ts": "export {};",
    });
    const graph = await buildImportGraph(repoPath, fileInfos);
    expect(graph.get("main.ts")?.imports).toEqual(["src/target.ts"]);
  });

  it("normalizes parent segments in mapped targets relative to baseUrl", async () => {
    const { repoPath, fileInfos } = await makeRepo({
      "tsconfig.json": JSON.stringify({
        compilerOptions: { baseUrl: "src", paths: { "@/*": ["../shared/*"] } },
      }),
      "src/main.ts": 'import "@/value";',
      "shared/value.ts": "export {};",
    });
    const graph = await buildImportGraph(repoPath, fileInfos);
    expect(graph.get("src/main.ts")?.imports).toEqual(["shared/value.ts"]);
  });

  it("does not invent a baseUrl fallback when only paths are configured", async () => {
    const { repoPath, fileInfos } = await makeRepo({
      "tsconfig.json": JSON.stringify({
        compilerOptions: { paths: { "@app/missing": ["missing.ts"] } },
      }),
      "main.ts": 'import "root-util"; import "@app/missing";',
      "root-util.ts": "export {};",
      "@app/missing.ts": "export {};",
    });
    const graph = await buildImportGraph(repoPath, fileInfos);
    expect(graph.get("main.ts")?.imports).toEqual([]);
  });

  it.each(["// comment\n", "// comment\r", "/* comment */"])(
    "preserves wildcard suffixes in JSONC with %s",
    async (comment) => {
      const config = JSON.stringify({
        compilerOptions: { paths: { "@/*/test": ["src/*/foo"] } },
        note: 'Quoted \\"text\\" with // /* and ,}',
      });
      const { repoPath, fileInfos } = await makeRepo({
        "tsconfig.json": `${comment}\n${config}\n// end`,
        "main.ts": 'import "@/thing/test";',
        "src/thing/foo.ts": "export {};",
      });
      const graph = await buildImportGraph(repoPath, fileInfos);
      expect(graph.get("main.ts")?.imports).toEqual(["src/thing/foo.ts"]);
    }
  );

  it("keeps literal slash and comma/brace sequences in JSONC paths with trailing commas", async () => {
    const { repoPath, fileInfos } = await makeRepo({
      "tsconfig.json": `{
        // Paths contain characters that resemble comments and trailing commas.
        "compilerOptions": {
          "paths": { "@/*": ["src//lib/*",], "comma": ["src/comma,}.ts",], },
        },
      }`,
      "main.ts": 'import "@/value"; import "comma";',
      "src/lib/value.ts": "export {};",
      "src/comma,}.ts": "export {};",
    });
    const graph = await buildImportGraph(repoPath, fileInfos);
    expect(graph.get("main.ts")?.imports).toEqual(["src/lib/value.ts", "src/comma,}.ts"]);
  });

  it("resolves bare specifiers against tsconfig `baseUrl` (JSONC tolerated)", async () => {
    const { repoPath, fileInfos } = await makeRepo({
      // Includes a `//` comment and trailing comma to exercise JSONC parsing.
      "tsconfig.json":
        '{\n  // paths root\n  "compilerOptions": { "baseUrl": "src", "paths": { "@app/*": ["missing/*"] }, },\n}',
      "src/helpers.ts": "export const u = 2;\n",
      "src/app.ts": 'import { u } from "helpers";\n',
    });
    const graph = await buildImportGraph(repoPath, fileInfos);
    expect(graph.get("src/app.ts")?.imports).toContain("src/helpers.ts");
  });

  it("still forms no edge for genuine external packages without an alias", async () => {
    const { repoPath, fileInfos } = await makeRepo({
      "src/app.ts": 'import express from "express";\nimport { x } from "@scope/pkg";\n',
    });
    const graph = await buildImportGraph(repoPath, fileInfos);
    expect(graph.get("src/app.ts")?.imports).toEqual([]);
  });

  it("refuses a go.mod symlinked outside the repo (does not read it)", async () => {
    const { repoPath, fileInfos } = await makeRepo({
      "main.go":
        'package main\n\nimport "github.com/leaked/secret/internal/x"\n\nfunc main() { x.Run() }\n',
      "internal/x/x.go": "package x\n\nfunc Run() {}\n",
    });
    const outside = await mkdtemp(join(tmpdir(), "bootcamp-graph-outside-"));
    dirs.push(outside);
    await writeFile(join(outside, "go.mod"), "module github.com/leaked/secret\n", "utf-8");
    // A malicious repo commits go.mod as a symlink escaping the clone root; the
    // containment check must refuse it so the outside module prefix is never read
    // (else buildGraphContext would resolve the internal import as an edge).
    await symlink(join(outside, "go.mod"), join(repoPath, "go.mod"));

    const graph = await buildImportGraph(repoPath, fileInfos);
    expect(graph.get("main.go")?.imports ?? []).not.toContain("internal/x/x.go");
  });
});
