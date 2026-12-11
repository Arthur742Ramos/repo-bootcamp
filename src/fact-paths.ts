/**
 * Check the repository paths that model-generated facts name.
 *
 * The analysis model can name files and directories that do not exist. Left
 * unchecked, those paths appear in every generated document as if they were
 * real (and FIRST_TASKS.md links them to source pages that 404). This module
 * looks each plain relative path up in the checkout, removes the ones it cannot
 * find, and lowers the reported confidence when any were invented.
 */
import { readdir, realpath, stat } from "fs/promises";
import { join } from "path";

import type { FactPathCheck, MissingFactPath, RepoFacts } from "./types.js";
import { isPathInsideDir } from "./utils.js";

/** Share of named paths that, once missing, lowers confidence to "low". */
export const LOW_CONFIDENCE_MISSING_RATIO = 0.25;

const PLACEHOLDER_VALUES = new Set(["n/a", "na", "none", "-", "unknown", "tbd"]);
const ROOT_VALUES = new Set(["", ".", "./", "/"]);

type Confidence = NonNullable<RepoFacts["confidence"]>;
const CONFIDENCE_ORDER: Confidence[] = ["low", "medium", "high"];

/**
 * Normalize a value the model gave as a repository path. Returns null for
 * values that are not plain relative paths (prose, globs, URLs, anchors,
 * placeholders); those are left untouched and are not counted.
 */
export function normalizeFactPath(value: string): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (ROOT_VALUES.has(trimmed)) return ".";
  if (PLACEHOLDER_VALUES.has(trimmed.toLowerCase())) return null;
  if (/\s/.test(trimmed)) return null;
  if (/[*?[\]{}#<>|`"']/.test(trimmed)) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return null;
  let path = trimmed.replace(/\\/g, "/");
  while (path.startsWith("./")) path = path.slice(2);
  path = path.replace(/\/+$/, "");
  if (!path) return ".";
  return path;
}

/** Looks up repository-relative paths with exact letter case, inside the root. */
export class RepoPathIndex {
  private readonly listings = new Map<string, Promise<Set<string> | null>>();
  private realRoot: Promise<string | null> | null = null;

  constructor(
    private readonly root: string,
    private readonly knownPaths: ReadonlySet<string> = new Set()
  ) {}

  async exists(relPath: string): Promise<boolean> {
    if (relPath === ".") return true;
    if (relPath.startsWith("/") || /^[A-Za-z]:/.test(relPath)) return false;
    const segments = relPath.split("/");
    if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
      return false;
    }
    if (this.knownPaths.has(relPath)) return true;

    let parent = "";
    for (const segment of segments) {
      const names = await this.list(parent);
      if (!names || !names.has(segment)) return false;
      parent = parent ? `${parent}/${segment}` : segment;
    }
    return this.isContained(parent);
  }

  private list(relDir: string): Promise<Set<string> | null> {
    let listing = this.listings.get(relDir);
    if (!listing) {
      listing = readdir(join(this.root, relDir))
        .then((names) => new Set(names))
        .catch(() => null);
      this.listings.set(relDir, listing);
    }
    return listing;
  }

  private async isContained(relPath: string): Promise<boolean> {
    try {
      this.realRoot ??= realpath(this.root).catch(() => null);
      const root = await this.realRoot;
      if (!root) return false;
      const target = await realpath(join(this.root, relPath));
      if (!isPathInsideDir(root, target)) return false;
      const info = await stat(target);
      return info.isFile() || info.isDirectory();
    } catch {
      return false;
    }
  }
}

function lowerConfidence(
  reported: RepoFacts["confidence"],
  missing: number,
  checked: number
): RepoFacts["confidence"] {
  if (missing === 0 || checked === 0) return reported;
  const cap: Confidence = missing / checked >= LOW_CONFIDENCE_MISSING_RATIO ? "low" : "medium";
  if (!reported) return cap;
  return CONFIDENCE_ORDER.indexOf(reported) < CONFIDENCE_ORDER.indexOf(cap) ? reported : cap;
}

/**
 * Remove repository paths the checkout does not contain from model facts, and
 * lower `confidence` when any were missing. Values that are not plain relative
 * paths are kept as written. When anything was removed, the returned facts
 * carry a `pathCheck` summary; otherwise the input object is returned as is.
 */
export async function checkFactPaths(
  facts: RepoFacts,
  repoRoot: string,
  knownPaths: Iterable<string> = []
): Promise<RepoFacts> {
  // Without a readable checkout nothing can be judged; leave the facts as given.
  try {
    if (!(await stat(repoRoot)).isDirectory()) return facts;
  } catch {
    return facts;
  }
  const index = new RepoPathIndex(repoRoot, new Set(knownPaths));
  const results = new Map<string, Promise<boolean>>();
  const missing: MissingFactPath[] = [];
  const checkedKeys = new Set<string>();

  /** True when the value should be kept: it exists, or it is not a plain path. */
  const keep = async (value: string, field: string): Promise<boolean> => {
    const path = typeof value === "string" ? normalizeFactPath(value) : null;
    if (path === null) return true;
    const key = `${field}\u0000${value}`;
    checkedKeys.add(key);
    let result = results.get(path);
    if (!result) {
      result = index.exists(path);
      results.set(path, result);
    }
    if (await result) return true;
    if (!missing.some((entry) => entry.field === field && entry.path === value)) {
      missing.push({ path: value, field });
    }
    return false;
  };

  const keepPaths = async (
    values: string[] | undefined,
    field: string
  ): Promise<string[] | undefined> => {
    if (!values) return values;
    const kept: string[] = [];
    for (const value of values) if (await keep(value, field)) kept.push(value);
    return kept;
  };

  const keepItems = async <T>(
    items: T[] | undefined,
    field: string,
    pathOf: (item: T) => string
  ): Promise<T[] | undefined> => {
    if (!items) return items;
    const kept: T[] = [];
    for (const item of items) if (await keep(pathOf(item), field)) kept.push(item);
    return kept;
  };

  // Older cache entries and plugin patches can omit sections: check what exists.
  const checkedFacts: RepoFacts = { ...facts };
  if (Array.isArray(facts.sources)) {
    checkedFacts.sources = await keepPaths(facts.sources, "sources");
  }
  if (facts.quickstart && Array.isArray(facts.quickstart.sources)) {
    checkedFacts.quickstart = {
      ...facts.quickstart,
      sources: await keepPaths(facts.quickstart.sources, "quickstart.sources"),
    };
  }
  if (facts.structure) {
    const structure = { ...facts.structure };
    if (Array.isArray(structure.keyDirs)) {
      const keyDirs = (await keepItems(structure.keyDirs, "structure.keyDirs", (d) => d.path))!;
      const checkedKeyDirs = [];
      for (const dir of keyDirs) {
        checkedKeyDirs.push(
          Array.isArray(dir.keyFiles)
            ? { ...dir, keyFiles: await keepPaths(dir.keyFiles, "structure.keyDirs.keyFiles") }
            : dir
        );
      }
      structure.keyDirs = checkedKeyDirs;
    }
    if (Array.isArray(structure.entrypoints)) {
      structure.entrypoints = (await keepItems(
        structure.entrypoints,
        "structure.entrypoints",
        (entry) => entry.path
      ))!;
    }
    if (Array.isArray(structure.testDirs)) {
      structure.testDirs = (await keepPaths(structure.testDirs, "structure.testDirs"))!;
    }
    if (Array.isArray(structure.docsDirs)) {
      structure.docsDirs = (await keepPaths(structure.docsDirs, "structure.docsDirs"))!;
    }
    if (Array.isArray(structure.sources)) {
      structure.sources = await keepPaths(structure.sources, "structure.sources");
    }
    checkedFacts.structure = structure;
  }
  if (facts.ci) {
    const ci = { ...facts.ci };
    if (Array.isArray(ci.workflows)) {
      ci.workflows = (await keepItems(ci.workflows, "ci.workflows", (w) => w.file))!;
    }
    if (Array.isArray(ci.sources)) ci.sources = await keepPaths(ci.sources, "ci.sources");
    checkedFacts.ci = ci;
  }
  if (facts.contrib && Array.isArray(facts.contrib.sources)) {
    checkedFacts.contrib = {
      ...facts.contrib,
      sources: await keepPaths(facts.contrib.sources, "contrib.sources"),
    };
  }
  if (facts.architecture) {
    const architecture = { ...facts.architecture };
    if (Array.isArray(architecture.components)) {
      const components = [];
      for (const component of architecture.components) {
        components.push(
          (await keep(component.directory, "architecture.components.directory"))
            ? component
            : { ...component, directory: "" }
        );
      }
      architecture.components = components;
    }
    if (Array.isArray(architecture.codeExamples)) {
      architecture.codeExamples = await keepItems(
        architecture.codeExamples,
        "architecture.codeExamples",
        (example) => example.file
      );
    }
    if (Array.isArray(architecture.sources)) {
      architecture.sources = await keepPaths(architecture.sources, "architecture.sources");
    }
    checkedFacts.architecture = architecture;
  }
  if (Array.isArray(facts.firstTasks)) {
    const firstTasks = [];
    for (const task of facts.firstTasks) {
      firstTasks.push(
        Array.isArray(task.files)
          ? { ...task, files: (await keepPaths(task.files, "firstTasks.files"))! }
          : task
      );
    }
    checkedFacts.firstTasks = firstTasks;
  }
  if (facts.runbook && Array.isArray(facts.runbook.sources)) {
    checkedFacts.runbook = {
      ...facts.runbook,
      sources: await keepPaths(facts.runbook.sources, "runbook.sources"),
    };
  }

  // Nothing invented: keep the model's facts exactly as they were.
  if (missing.length === 0) return facts;
  const checked = checkedKeys.size;
  const confidence = lowerConfidence(facts.confidence, missing.length, checked);
  const pathCheck: FactPathCheck = {
    checked,
    missing,
    ...(facts.confidence ? { reportedConfidence: facts.confidence } : {}),
  };
  const result: RepoFacts = { ...checkedFacts, pathCheck };
  if (confidence) result.confidence = confidence;
  return result;
}

/** One line explaining a lowered confidence, or "" when nothing was missing. */
export function describeFactPathCheck(pathCheck: FactPathCheck | undefined): string {
  if (!pathCheck || pathCheck.missing.length === 0) return "";
  const count = pathCheck.missing.length;
  const noun = pathCheck.checked === 1 ? "path" : "paths";
  return `${count} of ${pathCheck.checked} ${noun} named during analysis ${
    count === 1 ? "was" : "were"
  } not found in the repository and ${count === 1 ? "was" : "were"} left out.`;
}
