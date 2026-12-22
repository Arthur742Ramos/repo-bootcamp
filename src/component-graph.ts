import type { RepoFacts } from "./types.js";
import { isTestFile } from "./utils.js";

type Component = RepoFacts["architecture"]["components"][number];
type ImportGraph = ReadonlyMap<string, { imports: readonly string[] }>;

/** An import relationship between two components, by their index. */
export interface ComponentLink {
  from: number;
  to: number;
  /** Files in `from` that import something in `to`. */
  files: number;
}

/** Beyond this many arrows a diagram stops being readable. */
const MAX_LINKS = 20;

function normalizeDirectory(directory: string | undefined): string | null {
  const trimmed = directory?.trim().replace(/\\/g, "/");
  if (!trimmed) return null;
  const path = trimmed.replace(/^(?:\.\/)+/, "").replace(/\/+$/, "");
  return path === "." ? "" : path;
}

/**
 * Derive how components relate from the files' actual imports.
 *
 * A file belongs to the component with the closest enclosing directory. When
 * two components name the same directory, its files prove nothing about either
 * one, so they are ignored. Tests kept beside the code they test are ignored
 * too: what a test imports is not what its component depends on.
 */
export function linkComponents(
  components: readonly Component[],
  graph: ImportGraph
): ComponentLink[] {
  const owners = new Map<string, number | null>();
  components.forEach((component, index) => {
    const directory = normalizeDirectory(component.directory);
    if (directory !== null) owners.set(directory, owners.has(directory) ? null : index);
  });

  const ownerOf = (file: string): number | null => {
    let path = file;
    for (;;) {
      const owner = owners.get(path);
      if (owner !== undefined) return owner;
      if (!path) return null;
      path = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
    }
  };
  const isTestComponent = components.map((component) =>
    isTestFile(`${normalizeDirectory(component.directory) ?? ""}/file`)
  );

  const counts = new Map<string, ComponentLink>();
  for (const [file, node] of graph) {
    const from = ownerOf(file);
    if (from === null || (isTestFile(file) && !isTestComponent[from])) continue;
    const targets = new Set(node.imports.map(ownerOf));
    for (const to of targets) {
      if (to === null || to === from) continue;
      const key = `${from}:${to}`;
      const link = counts.get(key);
      if (link) link.files++;
      else counts.set(key, { from, to, files: 1 });
    }
  }
  return [...counts.values()]
    .sort((a, b) => b.files - a.files || a.from - b.from || a.to - b.to)
    .slice(0, MAX_LINKS);
}
