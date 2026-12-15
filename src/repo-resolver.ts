/**
 * Repo Resolver Module
 * Handles resolving repository sources - both local paths and GitHub URLs
 */

import { resolve, basename } from "path";
import { stat, rm, access } from "fs/promises";
import { homedir } from "os";
import {
  parseGitHubUrl,
  cloneRepo,
  getHeadCommitSha,
  isWorkingTreeDirty,
  type CloneRepoOptions,
  type ParseRepoUrlOptions,
} from "./ingest.js";
import type { RepoInfo } from "./types.js";

/** Options for resolving a remote repository with optional auth or custom hosts. */
export type ResolveRepoOptions = ParseRepoUrlOptions & CloneRepoOptions;

/**
 * Represents a resolved repository source
 */
export interface RepoSource {
  path: string;
  isLocal: boolean;
  repoName: string;
  repoInfo: RepoInfo;
  cleanup: () => Promise<void>;
}

/**
 * Check if the input looks like a local filesystem path
 */
export function isLocalPath(input: string): boolean {
  if (!input || typeof input !== "string") {
    return false;
  }

  const trimmed = input.trim();

  // Explicit local path patterns
  if (trimmed === ".") return true;
  if (trimmed === "..") return true;
  if (trimmed.startsWith("/")) return true;
  if (trimmed.startsWith("./")) return true;
  if (trimmed.startsWith("../")) return true;
  if (trimmed.startsWith("~/")) return true;
  if (trimmed === "~") return true;

  // Windows-style paths (C:\, D:\, etc.)
  if (/^[A-Za-z]:[\\/]/.test(trimmed)) return true;

  // Not a URL pattern (no protocol)
  if (trimmed.includes("://")) return false;
  if (trimmed.includes("github.com")) return false;
  if (trimmed.includes("@")) return false; // git@github.com style

  return false;
}

/**
 * Resolve a local path to an absolute path
 * Expands ~ to home directory and resolves relative paths
 */
export function resolveLocalPath(input: string): string {
  let resolved = input.trim();

  // Expand home directory
  if (resolved === "~") {
    resolved = homedir();
  } else if (resolved.startsWith("~/")) {
    resolved = resolve(homedir(), resolved.slice(2));
  } else {
    resolved = resolve(process.cwd(), resolved);
  }

  return resolved;
}

/**
 * Get repository name from a local path
 */
export function getRepoNameFromPath(localPath: string): string {
  const absolutePath = resolve(localPath);
  const name = basename(absolutePath);
  return name || "local-repo";
}

/**
 * Check if a path is a git repository
 */
export async function isGitRepo(path: string): Promise<boolean> {
  try {
    await access(resolve(path, ".git"));
    return true;
  } catch {
    return false;
  }
}

/**
 * Create RepoInfo for a local path
 */
function createLocalRepoInfo(localPath: string, repoName: string, commitSha?: string): RepoInfo {
  const info: RepoInfo = {
    owner: "local",
    repo: repoName,
    url: `file://${localPath}`,
    branch: "local",
    fullName: `local/${repoName}`,
  };
  // Best-effort commit SHA so the analysis cache can key on it for local repos
  // (cloned repos get this from ingest; --no-clone local git repos did not).
  if (commitSha) info.commitSha = commitSha;
  return info;
}

/**
 * Resolve a repository source from either a local path or GitHub URL
 *
 * @param input - Either a local filesystem path or a GitHub URL
 * @param outputDir - Output directory (used for cloning GitHub repos)
 * @param branch - Optional branch to clone for GitHub URLs
 * @returns A RepoSource with path, metadata, and cleanup function
 */
export async function resolveRepo(
  input: string,
  outputDir: string = process.cwd(),
  branch?: string,
  options?: ResolveRepoOptions
): Promise<RepoSource> {
  if (isLocalPath(input)) {
    // Handle local path
    const absolutePath = resolveLocalPath(input);

    // Verify the path exists
    try {
      const stats = await stat(absolutePath);
      if (!stats.isDirectory()) {
        throw new Error(`Path is not a directory: ${absolutePath}`);
      }
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new Error(`Path does not exist: ${absolutePath}`, { cause: error });
      }
      throw error;
    }

    if (branch) {
      console.warn(
        "Warning: --branch does not select a branch for local paths. Analyzing the current working tree; use a checkout of the desired branch."
      );
    }

    // Check if it's a git repo and warn if not
    const isGit = await isGitRepo(absolutePath);
    if (!isGit) {
      console.warn(`⚠️  Warning: ${absolutePath} is not a git repository`);
    }

    const repoName = getRepoNameFromPath(absolutePath);
    // Only key the analysis cache on local HEAD when the tree is CLEAN. A dirty
    // working tree (the common --no-clone dev case) holds content HEAD doesn't
    // capture, so caching on the SHA alone would serve stale results; leaving
    // commitSha empty disables the cache and forces a fresh run.
    const commitSha =
      isGit && !(await isWorkingTreeDirty(absolutePath))
        ? await getHeadCommitSha(absolutePath)
        : "";
    const repoInfo = createLocalRepoInfo(absolutePath, repoName, commitSha);

    return {
      path: absolutePath,
      isLocal: true,
      repoName,
      repoInfo,
      cleanup: async () => {
        // No cleanup needed for local paths - we don't delete user's code!
      },
    };
  } else {
    // Handle remote repository URL
    const repoInfo = options?.customHosts
      ? parseGitHubUrl(input, { customHosts: options.customHosts })
      : parseGitHubUrl(input);
    const clonePath = options?.allowAuth
      ? await cloneRepo(repoInfo, outputDir, branch, undefined, { allowAuth: true })
      : await cloneRepo(repoInfo, outputDir, branch);

    return {
      path: clonePath,
      isLocal: false,
      repoName: repoInfo.repo,
      repoInfo,
      cleanup: async () => {
        // Clean up cloned repository
        try {
          await rm(clonePath, { recursive: true, force: true });
        } catch {
          // Ignore cleanup errors
        }
      },
    };
  }
}
