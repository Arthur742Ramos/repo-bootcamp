/**
 * Diff/Compare Mode Module
 * Compares two refs to generate onboarding deltas
 */

import { execFile } from "child_process";
import { promisify } from "util";
import type { DiffSummary, RepoInfo } from "./types.js";
import { packageScriptCommand } from "./package-script-command.js";
import { isMultilineCode, markdownCodeBlock, markdownCodeSpan } from "./markdown-code.js";
import "./program-lookup.js";

const execFileAsync = promisify(execFile);

/** Maximum buffer size for git diff operations (10 MB) */
const DIFF_MAX_BUFFER = 10 * 1024 * 1024;
/** Maximum buffer size for individual file diffs (5 MB) */
const FILE_DIFF_MAX_BUFFER = 5 * 1024 * 1024;
const DEFAULT_GITHUB_API_BASE_URL = "https://api.github.com";
const GITHUB_API_BASE_URL_ENV = "REPO_BOOTCAMP_GITHUB_API_BASE_URL";
/** Maximum number of code files to scan for environment variable changes */
const MAX_CODE_FILES_FOR_ENV_SCAN = 20;
/** Maximum index files to check for removed exports */
const MAX_INDEX_FILES_FOR_BREAKING_SCAN = 5;
/** Maximum removed export lines to report per file */
const MAX_REMOVED_EXPORTS_PER_FILE = 3;
/** Maximum files shown in diff docs listings */
const MAX_DIFF_DOC_FILES = 30;
const MAX_DIFF_DOC_MODIFIED = 50;
/** Three targeted history increases; never fetch every branch or unshallow the whole clone. */
const PR_HISTORY_DEEPEN_STEPS = [32, 128, 512] as const;

async function findMergeBase(
  repoPath: string,
  baseRef: string,
  headRef: string
): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("git", ["merge-base", baseRef, headRef], {
      cwd: repoPath,
      maxBuffer: FILE_DIFF_MAX_BUFFER,
    });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

/** A shallow cutoff above or alongside a candidate can hide a nearer ancestor. */
async function findCompleteMergeBase(
  repoPath: string,
  baseRef: string,
  headRef: string
): Promise<string | null> {
  const candidate = await findMergeBase(repoPath, baseRef, headRef);
  if (!candidate) return null;
  const { stdout: shallow } = await execFileAsync("git", ["rev-parse", "--is-shallow-repository"], {
    cwd: repoPath,
    maxBuffer: FILE_DIFF_MAX_BUFFER,
  });
  if (shallow.trim() === "false") return candidate;
  if (shallow.trim() !== "true") throw new Error("Could not verify Git history completeness.");
  // Shallow commits pretend to be roots. Excluding the candidate's known
  // ancestors leaves any cutoffs that could conceal another comparison base.
  // A genuine incomparable root is also conservative uncertainty while shallow.
  const { stdout: roots } = await execFileAsync(
    "git",
    ["rev-list", "--max-parents=0", "--max-count=1", baseRef, headRef, `^${candidate}`],
    { cwd: repoPath, maxBuffer: FILE_DIFF_MAX_BUFFER }
  );
  return roots.trim() ? null : candidate;
}

/** Recover only the two fetched PR histories, with a fixed depth budget. */
async function ensurePullRequestMergeBase(
  repoPath: string,
  baseRef: string,
  headRef: string,
  baseSource: string,
  headSource: string,
  env?: NodeJS.ProcessEnv
): Promise<void> {
  if (await findCompleteMergeBase(repoPath, baseRef, headRef)) return;
  for (const depth of PR_HISTORY_DEEPEN_STEPS) {
    const { stdout } = await execFileAsync("git", ["rev-parse", "--is-shallow-repository"], {
      cwd: repoPath,
      maxBuffer: FILE_DIFF_MAX_BUFFER,
    });
    if (stdout.trim() !== "true") {
      throw new Error(
        "Cannot compare PR refs: no common ancestor. Verify that the base and head share Git history."
      );
    }
    try {
      await execFileAsync(
        "git",
        [
          "fetch",
          "--quiet",
          `--deepen=${depth}`,
          "origin",
          `${baseSource}:${baseRef}`,
          `${headSource}:${headRef}`,
        ],
        { cwd: repoPath, maxBuffer: FILE_DIFF_MAX_BUFFER, env }
      );
    } catch (error: unknown) {
      throw new Error(
        `Could not recover PR history for comparison. Retry with --full-clone. ${error instanceof Error ? error.message : String(error)}`,
        { cause: error }
      );
    }
    if (await findCompleteMergeBase(repoPath, baseRef, headRef)) return;
  }
  throw new Error(
    "Cannot compare PR refs within the bounded history limit (672 additional ancestry levels). Retry with --full-clone; the refs may have unrelated histories."
  );
}

/**
 * Read package.json content at a specific git ref.
 * Shared helper to avoid duplicated git-show logic across functions.
 * @param repoPath - Path to the git repository
 * @param ref - Git ref (tag, branch, commit hash)
 * @returns Parsed package.json object, or empty object if unavailable
 */
async function getPackageJsonAtRef(
  repoPath: string,
  ref: string
): Promise<Record<string, unknown>> {
  try {
    const { stdout } = await execFileAsync("git", ["show", `${ref}:package.json`], {
      cwd: repoPath,
    });
    return JSON.parse(stdout);
  } catch (err: unknown) {
    console.debug?.(
      `package.json not available at ref ${ref}: ${err instanceof Error ? err.message : err}`
    );
    return {};
  }
}

/**
 * Get list of changed files between two refs
 */
export async function getChangedFiles(
  repoPath: string,
  baseRef: string,
  headRef: string
): Promise<{ added: string[]; removed: string[]; modified: string[] }> {
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["diff", "--name-status", "-z", `${baseRef}...${headRef}`],
      { cwd: repoPath, maxBuffer: DIFF_MAX_BUFFER }
    );

    const added: string[] = [];
    const removed: string[] = [];
    const modified: string[] = [];

    // NUL records preserve literal tabs, newlines and Git-quoted characters.
    const fields = stdout.split("\0");
    for (let index = 0; index < fields.length - 1;) {
      const status = fields[index++];
      let path = fields[index++];
      // Renames/copies have two path fields; keep the existing new-path API.
      if (status.startsWith("R") || status.startsWith("C")) path = fields[index++];

      switch (status[0]) {
        case "A":
          added.push(path);
          break;
        case "D":
          removed.push(path);
          break;
        case "M":
        case "T": // Git object type change at the same path.
        case "R":
        case "C":
          modified.push(path);
          break;
      }
    }

    return { added, removed, modified };
  } catch (error: unknown) {
    throw new Error(`Failed to get diff: ${(error as Error).message}`, { cause: error });
  }
}

/**
 * Get diff content for a specific file
 */
async function getFileDiff(
  repoPath: string,
  baseRef: string,
  headRef: string,
  filePath: string
): Promise<string> {
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["--literal-pathspecs", "diff", `${baseRef}...${headRef}`, "--", filePath],
      { cwd: repoPath, maxBuffer: FILE_DIFF_MAX_BUFFER }
    );
    return stdout;
  } catch (err: unknown) {
    console.debug?.(`git diff failed for ${filePath}: ${err instanceof Error ? err.message : err}`);
    return "";
  }
}

/**
 * Extract dependency changes from pre-read package.json objects.
 * Synchronous — no git calls needed when basePkg/headPkg are pre-read.
 * @param basePkg - Package.json at the base ref
 * @param headPkg - Package.json at the head ref
 * @returns Added and removed dependency names
 */
function extractDependencyChanges(
  basePkg: Record<string, unknown>,
  headPkg: Record<string, unknown>
): { added: string[]; removed: string[] } {
  const added: string[] = [];
  const removed: string[] = [];

  try {
    const baseDeps = new Set([
      ...Object.keys((basePkg.dependencies as Record<string, unknown>) || {}),
      ...Object.keys((basePkg.devDependencies as Record<string, unknown>) || {}),
    ]);

    const headDeps = new Set([
      ...Object.keys((headPkg.dependencies as Record<string, unknown>) || {}),
      ...Object.keys((headPkg.devDependencies as Record<string, unknown>) || {}),
    ]);

    for (const dep of headDeps) {
      if (!baseDeps.has(dep)) added.push(dep);
    }
    for (const dep of baseDeps) {
      if (!headDeps.has(dep)) removed.push(dep);
    }
  } catch (err: unknown) {
    console.debug?.(`Dependency comparison failed: ${err instanceof Error ? err.message : err}`);
  }

  return { added, removed };
}

/**
 * Extract new environment variables from .env files or code
 */
async function extractEnvVarChanges(
  repoPath: string,
  baseRef: string,
  headRef: string,
  changedFiles: string[]
): Promise<string[]> {
  const newEnvVars: Set<string> = new Set();

  // Check for .env.example changes
  const envFiles = changedFiles.filter((f) => f.includes(".env") || f.endsWith(".env.example"));

  // Fetch all env file diffs in parallel
  const envDiffResults = await Promise.all(
    envFiles.map(async (file) => {
      try {
        return await getFileDiff(repoPath, baseRef, headRef, file);
      } catch (err: unknown) {
        console.debug?.(
          `Env scan diff failed for ${file}: ${err instanceof Error ? err.message : err}`
        );
        return null;
      }
    })
  );

  for (const diff of envDiffResults) {
    if (!diff) continue;
    const addedLines = diff
      .split("\n")
      .filter((line) => line.startsWith("+") && !line.startsWith("+++"));

    for (const line of addedLines) {
      const match = line.match(/^\+([A-Z][A-Z0-9_]+)\s*=/);
      if (match) {
        newEnvVars.add(match[1]);
      }
    }
  }

  // Also scan code for new process.env references
  const codeFiles = changedFiles.filter((f) => /\.(ts|js|tsx|jsx)$/.test(f));

  // Fetch all code file diffs in parallel
  const codeDiffResults = await Promise.all(
    codeFiles.slice(0, MAX_CODE_FILES_FOR_ENV_SCAN).map(async (file) => {
      try {
        return await getFileDiff(repoPath, baseRef, headRef, file);
      } catch (err: unknown) {
        console.debug?.(
          `Code env scan failed for ${file}: ${err instanceof Error ? err.message : err}`
        );
        return null;
      }
    })
  );

  for (const diff of codeDiffResults) {
    if (!diff) continue;
    const addedLines = diff
      .split("\n")
      .filter((line) => line.startsWith("+") && !line.startsWith("+++"));

    for (const line of addedLines) {
      const matches = line.matchAll(/process\.env\.([A-Z][A-Z0-9_]+)/g);
      for (const match of matches) {
        newEnvVars.add(match[1]);
      }
    }
  }

  return Array.from(newEnvVars);
}

/**
 * Extract new npm scripts/commands from pre-read package.json objects.
 * Synchronous — no git calls needed when basePkg/headPkg are pre-read.
 * @param basePkg - Package.json at the base ref
 * @param headPkg - Package.json at the head ref
 * @returns Array of new command strings
 */
function extractCommandChanges(
  basePkg: Record<string, unknown>,
  headPkg: Record<string, unknown>
): string[] {
  const newCommands: string[] = [];

  try {
    const baseScripts = (basePkg.scripts as Record<string, string>) || {};
    const headScripts = (headPkg.scripts as Record<string, string>) || {};

    for (const name of Object.keys(headScripts)) {
      if (!baseScripts[name]) {
        newCommands.push(packageScriptCommand(name));
      }
    }
  } catch (err: unknown) {
    console.debug?.(`Command extraction failed: ${err instanceof Error ? err.message : err}`);
  }

  return newCommands;
}

/**
 * Detect potential breaking changes.
 * Uses pre-read package.json for version checks, git only for export removal scan.
 * @param basePkg - Package.json at the base ref
 * @param headPkg - Package.json at the head ref
 * @param repoPath - Path to the git repository
 * @param baseRef - Base git ref
 * @param headRef - Head git ref
 * @param changedFiles - List of changed file paths
 * @returns Array of breaking change descriptions
 */
async function detectBreakingChanges(
  basePkg: Record<string, unknown>,
  headPkg: Record<string, unknown>,
  repoPath: string,
  baseRef: string,
  headRef: string,
  changedFiles: string[]
): Promise<string[]> {
  const breakingChanges: string[] = [];

  // Check for major version bumps (uses pre-read pkg data)
  try {
    const baseVersion = basePkg.version as string | undefined;
    const headVersion = headPkg.version as string | undefined;

    if (baseVersion && headVersion) {
      const [baseMajor] = baseVersion.split(".");
      const [headMajor] = headVersion.split(".");
      if (parseInt(headMajor) > parseInt(baseMajor)) {
        breakingChanges.push(`Major version bump: ${baseVersion} → ${headVersion}`);
      }
    }
  } catch (err: unknown) {
    console.debug?.(`Version comparison failed: ${err instanceof Error ? err.message : err}`);
  }

  // Check for removed exports in index files
  const indexFiles = changedFiles.filter(
    (f) => /index\.(ts|js)$/.test(f) || /^src\/[^/]+\.(ts|js)$/.test(f)
  );

  for (const file of indexFiles.slice(0, MAX_INDEX_FILES_FOR_BREAKING_SCAN)) {
    try {
      const diff = await getFileDiff(repoPath, baseRef, headRef, file);

      const lines = diff.split("\n");
      const exportName =
        /export\s+(?:const|(?:async\s+)?function|(?:abstract\s+)?class|type|interface)\s+(\w+)/;
      // A changed signature shows the old line as removed and the new one as
      // added, so a name that is still exported was not removed.
      const stillExported = new Set(
        lines
          .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
          .flatMap((line) => {
            const list = /export\s+(?:type\s+)?\{([^}]*)\}/.exec(line)?.[1];
            if (list === undefined) return exportName.exec(line)?.[1] ?? [];
            return list.split(",").map((item) => item.trim().split(/\s+/).at(-1) ?? "");
          })
      );
      const removedExports = lines
        .filter((line) => line.startsWith("-") && !line.startsWith("---"))
        .flatMap((line) => exportName.exec(line)?.[1] ?? [])
        .filter((name) => !stillExported.has(name));

      for (const name of removedExports.slice(0, MAX_REMOVED_EXPORTS_PER_FILE)) {
        breakingChanges.push(`Removed export: ${name} in ${diffPathDescription(file)}`);
      }
    } catch (err: unknown) {
      console.debug?.(
        `Export removal check failed for ${file}: ${err instanceof Error ? err.message : err}`
      );
    }
  }

  return breakingChanges;
}

/**
 * Parse a PR target string into repo URL and PR number.
 * Supports: owner/repo#123, owner/repo/pull/123, https://github.com/owner/repo/pull/123
 */
export function parsePullRequestTarget(target: string): { repoUrl: string; prNumber: number } {
  const urlMatch = target.match(/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/i);
  if (urlMatch) {
    return {
      repoUrl: `https://github.com/${urlMatch[1]}/${urlMatch[2].replace(/\.git$/, "")}`,
      prNumber: parseInt(urlMatch[3], 10),
    };
  }

  const shortMatch = target.match(/^([^/\s#]+)\/([^/\s#]+)#(\d+)$/);
  if (shortMatch) {
    return {
      repoUrl: `https://github.com/${shortMatch[1]}/${shortMatch[2].replace(/\.git$/, "")}`,
      prNumber: parseInt(shortMatch[3], 10),
    };
  }

  const pathMatch = target.match(/^([^/\s#]+)\/([^/\s#]+)\/pull\/(\d+)$/);
  if (pathMatch) {
    return {
      repoUrl: `https://github.com/${pathMatch[1]}/${pathMatch[2].replace(/\.git$/, "")}`,
      prNumber: parseInt(pathMatch[3], 10),
    };
  }

  throw new Error(
    "Invalid PR reference. Use owner/repo#123 or https://github.com/owner/repo/pull/123"
  );
}

interface PullRequestApiResponse {
  base?: { ref?: string; sha?: string };
  head?: { ref?: string; sha?: string };
  title?: string;
  html_url?: string;
}

function getGitHubApiBaseUrl(): string {
  const rawValue = process.env[GITHUB_API_BASE_URL_ENV];
  if (!rawValue) {
    return DEFAULT_GITHUB_API_BASE_URL;
  }

  try {
    // Allow tests and self-hosted GitHub-compatible setups to override the REST API host.
    const url = new URL(rawValue);
    return url.toString().replace(/\/$/, "");
  } catch (error: unknown) {
    throw new Error(`Invalid ${GITHUB_API_BASE_URL_ENV}: ${(error as Error).message}`, {
      cause: error,
    });
  }
}

export interface PullRequestRefs {
  baseRef: string;
  headRef: string;
  baseName: string;
  headName: string;
  title?: string;
  url?: string;
}

async function fetchPullRequestInfo(
  repoInfo: RepoInfo,
  prNumber: number
): Promise<PullRequestApiResponse> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "repo-bootcamp",
  };

  const token = process.env.GITHUB_TOKEN;
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const apiBaseUrl = getGitHubApiBaseUrl();
  const response = await fetch(`${apiBaseUrl}/repos/${repoInfo.fullName}/pulls/${prNumber}`, {
    headers,
  });

  if (!response.ok) {
    throw new Error(`GitHub API error (${response.status}): ${response.statusText}`);
  }

  return (await response.json()) as PullRequestApiResponse;
}

async function fetchGitRef(
  repoPath: string,
  sourceRef: string,
  targetRef: string,
  env?: NodeJS.ProcessEnv
): Promise<void> {
  await execFileAsync("git", ["fetch", "--quiet", "origin", `${sourceRef}:${targetRef}`], {
    cwd: repoPath,
    maxBuffer: FILE_DIFF_MAX_BUFFER,
    env,
  });
}

/**
 * Fetch GitHub PR base/head refs into the local repo.
 */
export async function fetchPullRequestRefs(
  repoPath: string,
  repoInfo: RepoInfo,
  prNumber: number
): Promise<PullRequestRefs> {
  const prInfo = await fetchPullRequestInfo(repoInfo, prNumber);
  const baseRefName = prInfo.base?.ref;
  const headRefName = prInfo.head?.ref;
  const baseSha = prInfo.base?.sha;

  if (!baseRefName || !headRefName || !baseSha) {
    throw new Error("GitHub API response missing pull request refs.");
  }

  if (!/^[0-9a-f]{40}$/.test(baseSha)) {
    throw new Error("Invalid base SHA format.");
  }

  const baseRef = `pr-${prNumber}-base`;
  const headRef = `pr-${prNumber}-head`;

  const token = process.env.GITHUB_TOKEN;
  const fetchEnv = token
    ? {
        ...process.env,
        GIT_ASKPASS: "echo",
        GIT_TERMINAL_PROMPT: "0",
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
        GIT_CONFIG_VALUE_0: `Authorization: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`,
      }
    : undefined;

  let baseSource = baseSha;
  let headSource = `pull/${prNumber}/head`;
  try {
    await fetchGitRef(repoPath, baseSource, baseRef, fetchEnv);
  } catch {
    try {
      baseSource = baseRefName;
      await fetchGitRef(repoPath, baseSource, baseRef, fetchEnv);
    } catch (fallbackError: unknown) {
      throw new Error(`Failed to fetch PR base ref: ${(fallbackError as Error).message}`, {
        cause: fallbackError,
      });
    }
  }

  try {
    await fetchGitRef(repoPath, headSource, headRef, fetchEnv);
  } catch {
    try {
      headSource = `refs/pull/${prNumber}/head`;
      await fetchGitRef(repoPath, headSource, headRef, fetchEnv);
    } catch (fallbackError: unknown) {
      throw new Error(`Failed to fetch PR head ref: ${(fallbackError as Error).message}`, {
        cause: fallbackError,
      });
    }
  }

  await ensurePullRequestMergeBase(repoPath, baseRef, headRef, baseSource, headSource, fetchEnv);

  return {
    baseRef,
    headRef,
    baseName: baseRefName,
    headName: headRefName,
    title: prInfo.title,
    url: prInfo.html_url,
  };
}

/**
 * Find a public ref in a checkout. A clone keeps other branches only as
 * `origin/<name>`, so fall back to that. Returns null when neither exists.
 */
async function resolveComparisonRef(repoPath: string, ref: string): Promise<string | null> {
  for (const candidate of [ref, `origin/${ref}`]) {
    try {
      await execFileAsync(
        "git",
        ["rev-parse", "--verify", "--quiet", "--end-of-options", `${candidate}^{commit}`],
        { cwd: repoPath }
      );
      return candidate;
    } catch {
      // Not this spelling.
    }
  }
  return null;
}

/**
 * Analyze diff between two refs.
 * Reads package.json once at each ref and shares with all consumers.
 * @param repoPath - Path to the git repository
 * @param baseRef - Base git ref to compare from
 * @param headRef - Head git ref to compare to (default: "HEAD")
 * @returns Full diff summary with onboarding-relevant changes
 */
export async function analyzeDiff(
  repoPath: string,
  baseRef: string,
  headRef: string = "HEAD"
): Promise<DiffSummary> {
  // Use the same merge-base snapshot for files, manifests, environment and exports.
  // Keep public ref labels in the returned summary instead of exposing the internal SHA.
  const resolvedBase = await resolveComparisonRef(repoPath, baseRef);
  if (!resolvedBase) {
    throw new Error(
      `Cannot compare with ${JSON.stringify(baseRef)}: no branch, tag or commit with that name was found in this checkout. Verify the refs and fetch their history.`
    );
  }
  const comparisonBase = await findCompleteMergeBase(repoPath, resolvedBase, headRef);
  if (!comparisonBase) {
    throw new Error(
      "Cannot compare refs: no common ancestor available with sufficiently complete history. Verify the refs and fetch their history (or retry with --full-clone)."
    );
  }
  const { added, removed, modified } = await getChangedFiles(repoPath, comparisonBase, headRef);
  const allChanged = [...added, ...modified];

  // Read package.json at both refs ONCE (shared by dep, command, and breaking change analysis)
  const [basePkg, headPkg] = await Promise.all([
    getPackageJsonAtRef(repoPath, comparisonBase),
    getPackageJsonAtRef(repoPath, headRef),
  ]);

  // Extract onboarding-relevant changes (using pre-read package.json)
  const depChanges = extractDependencyChanges(basePkg, headPkg);
  const newCommands = extractCommandChanges(basePkg, headPkg);
  const [newEnvVars, breakingChanges] = await Promise.all([
    extractEnvVarChanges(repoPath, comparisonBase, headRef, allChanged),
    detectBreakingChanges(basePkg, headPkg, repoPath, comparisonBase, headRef, allChanged),
  ]);

  return {
    baseRef,
    headRef,
    filesChanged: added.length + removed.length + modified.length,
    filesAdded: added,
    filesRemoved: removed,
    filesModified: modified,
    onboardingDeltas: {
      newDependencies: depChanges.added,
      removedDependencies: depChanges.removed,
      newEnvVars,
      newCommands,
      breakingChanges,
    },
  };
}

/** Escape control characters only in display labels, retaining exact API paths. */
function diffPathLabel(path: string): string {
  const isControl = (code: number) =>
    code < 32 || (code >= 127 && code <= 159) || code === 0x2028 || code === 0x2029;
  if (![...path].some((character) => isControl(character.codePointAt(0)!))) return path;
  // JSON handles ASCII controls; explicitly escape the remaining line/control marks.
  const parts: string[] = [];
  for (const character of JSON.stringify(path)) {
    const code = character.codePointAt(0)!;
    parts.push(isControl(code) ? `\\u${code.toString(16).padStart(4, "0")}` : character);
  }
  return parts.join("");
}

/** Keep ordinary descriptions unchanged; delimit names with Markdown punctuation. */
function diffPathDescription(path: string): string {
  const label = diffPathLabel(path);
  return /[`*_[\]]/.test(label) ? markdownCodeSpan(label) : label;
}

/**
 * Generate DIFF.md documentation
 */
export function generateDiffDocs(diff: DiffSummary, projectName: string): string {
  const lines: string[] = [];

  lines.push("# Change Summary");
  lines.push("");

  if (diff.prNumber) {
    const titlePart = diff.prTitle ? ` — ${diff.prTitle}` : "";
    const linkPart = diff.prUrl ? `[PR #${diff.prNumber}](${diff.prUrl})` : `PR #${diff.prNumber}`;
    lines.push(`${linkPart}${titlePart}`);
    lines.push("");
  }

  lines.push(`Comparison for **${projectName}**: \`${diff.baseRef}\` → \`${diff.headRef}\``);
  lines.push("");

  // Overview
  lines.push("## Overview");
  lines.push("");
  lines.push(`| Metric | Count |`);
  lines.push(`|--------|-------|`);
  lines.push(`| Files Changed | ${diff.filesChanged} |`);
  lines.push(`| Files Added | ${diff.filesAdded.length} |`);
  lines.push(`| Files Modified | ${diff.filesModified.length} |`);
  lines.push(`| Files Removed | ${diff.filesRemoved.length} |`);
  lines.push("");

  // Onboarding Impact
  lines.push("## Onboarding Impact");
  lines.push("");
  lines.push("Changes that affect new developer setup:");
  lines.push("");

  const deltas = diff.onboardingDeltas;
  let hasImpact = false;

  if (deltas.newDependencies.length > 0) {
    hasImpact = true;
    lines.push("### New Dependencies");
    lines.push("");
    lines.push("Run `npm install` to get these new packages:");
    lines.push("");
    for (const dep of deltas.newDependencies) {
      lines.push(`- \`${dep}\``);
    }
    lines.push("");
  }

  if (deltas.removedDependencies.length > 0) {
    hasImpact = true;
    lines.push("### Removed Dependencies");
    lines.push("");
    for (const dep of deltas.removedDependencies) {
      lines.push(`- \`${dep}\``);
    }
    lines.push("");
  }

  if (deltas.newEnvVars.length > 0) {
    hasImpact = true;
    lines.push("### New Environment Variables");
    lines.push("");
    lines.push("Add these to your `.env` file:");
    lines.push("");
    for (const envVar of deltas.newEnvVars) {
      lines.push(`- \`${envVar}\``);
    }
    lines.push("");
  }

  if (deltas.newCommands.length > 0) {
    hasImpact = true;
    lines.push("### New Commands");
    lines.push("");
    for (const cmd of deltas.newCommands) {
      if (isMultilineCode(cmd)) lines.push("", markdownCodeBlock(cmd, "bash"), "");
      else lines.push(`- ${markdownCodeSpan(cmd)}`);
    }
    lines.push("");
  }

  if (deltas.breakingChanges.length > 0) {
    hasImpact = true;
    lines.push("### ⚠️ Breaking Changes");
    lines.push("");
    for (const change of deltas.breakingChanges) {
      lines.push(`- ${change}`);
    }
    lines.push("");
  }

  if (!hasImpact) {
    lines.push("No significant onboarding changes detected.");
    lines.push("");
  }

  // File changes
  if (diff.filesAdded.length > 0) {
    lines.push("## Files Added");
    lines.push("");
    for (const file of diff.filesAdded.slice(0, MAX_DIFF_DOC_FILES)) {
      lines.push(`- ${markdownCodeSpan(diffPathLabel(file))}`);
    }
    if (diff.filesAdded.length > MAX_DIFF_DOC_FILES) {
      lines.push(`- ... and ${diff.filesAdded.length - MAX_DIFF_DOC_FILES} more`);
    }
    lines.push("");
  }

  if (diff.filesRemoved.length > 0) {
    lines.push("## Files Removed");
    lines.push("");
    for (const file of diff.filesRemoved.slice(0, MAX_DIFF_DOC_FILES)) {
      lines.push(`- ${markdownCodeSpan(diffPathLabel(file))}`);
    }
    if (diff.filesRemoved.length > MAX_DIFF_DOC_FILES) {
      lines.push(`- ... and ${diff.filesRemoved.length - MAX_DIFF_DOC_FILES} more`);
    }
    lines.push("");
  }

  if (diff.filesModified.length > 0) {
    lines.push("## Files Modified");
    lines.push("");
    for (const file of diff.filesModified.slice(0, MAX_DIFF_DOC_MODIFIED)) {
      lines.push(`- ${markdownCodeSpan(diffPathLabel(file))}`);
    }
    if (diff.filesModified.length > MAX_DIFF_DOC_MODIFIED) {
      lines.push(`- ... and ${diff.filesModified.length - MAX_DIFF_DOC_MODIFIED} more`);
    }
    lines.push("");
  }

  return lines.join("\n");
}
