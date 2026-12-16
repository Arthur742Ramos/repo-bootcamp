import { build } from "esbuild";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const entry = resolve(root, "src/web/client/app.ts");
const outfile = resolve(root, "dist/web/client-bundle.js");

mkdirSync(dirname(outfile), { recursive: true });

await build({
  entryPoints: [entry],
  outfile,
  bundle: true,
  // Classic-script top-level output (no IIFE wrapper, no exports) preserves
  // global script bindings while bundling TS imports cleanly.
  format: "esm",
  treeShaking: false,
  platform: "browser",
  target: "es2022",
  minify: false,
  keepNames: true,
});
