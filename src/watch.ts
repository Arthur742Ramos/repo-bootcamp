/**
 * Watch Mode Module
 *
 * Polls a cloned repository's remote for new commits and
 * re-triggers analysis when changes are detected.
 * Also watches local .git/refs via fs.watch as a supplementary trigger.
 */

import { execFile } from "child_process";
import { promisify } from "util";
import { watch as fsWatch, type FSWatcher, type WatchOptions as FsWatchOptions } from "fs";
import { join } from "path";
import chalk from "chalk";
import "./program-lookup.js";

const execFileAsync = promisify(execFile);

export interface WatchOptions {
  /** Polling interval in seconds (default: 30) */
  intervalSeconds: number;
  /** Called after checkout updates, with the new SHA; resolves when re-analysis is done.
   * The argument is optional for compatibility with callbacks invoked by API callers. */
  onChangeDetected: (commitSha?: string) => Promise<void>;
  /** Optional verbose logging */
  verbose?: boolean;
  /** Allow destructive fallback to git reset --hard when ff merge fails */
  allowHardReset?: boolean;
  /** Transient Git config environment for authenticated remote Git operations
   * (fetch plus merge/reset, which may lazily fetch blobs in a partial clone). */
  env?: NodeJS.ProcessEnv;
}

export interface WatchHandle {
  /** Stop watching */
  stop: () => void;
}

export interface FetchUpdateOptions {
  /** Allow destructive fallback to git reset --hard when ff merge fails */
  allowHardReset?: boolean;
  /** Transient Git config environment passed to every Git command of the update. */
  env?: NodeJS.ProcessEnv;
}

/**
 * Get the current HEAD commit SHA of the cloned repo.
 * Returns empty string if the repo is in an invalid state.
 */
export async function getHeadCommit(repoPath: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: repoPath });
    return stdout.trim();
  } catch (err: unknown) {
    if (process.env.DEBUG) console.error("[debug]", (err as Error).message);
    return "";
  }
}

/**
 * Fetch the latest changes from the remote and check for updates.
 * Returns whether new commits were found and the new SHA.
 */
export async function fetchAndCheckUpdates(
  repoPath: string,
  lastSha: string,
  options: FetchUpdateOptions = {}
): Promise<{ updated: boolean; newSha: string }> {
  // Default clones are partial (`--filter=blob:none`), so merge/reset can lazily
  // fetch missing blobs from the promisor remote. Every Git command here gets the
  // same transient auth environment as the explicit fetch; the token stays in
  // the process environment and is never written to the checkout's config.
  const git = (args: string[]) =>
    execFileAsync("git", args, { cwd: repoPath, ...(options.env ? { env: options.env } : {}) });

  await git(["fetch", "origin"]);

  let remoteSha: string;
  try {
    const { stdout } = await git(["rev-parse", "@{u}"]);
    remoteSha = stdout.trim();
  } catch (err: unknown) {
    if (process.env.DEBUG)
      console.error("[debug] primary rev-parse failed:", (err as Error).message);
    const { stdout } = await git(["rev-parse", "FETCH_HEAD"]);
    remoteSha = stdout.trim();
  }

  if (remoteSha !== lastSha) {
    // Fast-forward to get the new commits locally
    try {
      await git(["merge", "--ff-only", "FETCH_HEAD"]);
    } catch (err: unknown) {
      if (process.env.DEBUG) console.error("[debug]", (err as Error).message);
      if (!options.allowHardReset) {
        throw new Error(
          "Remote update is not a fast-forward; refusing automatic 'git reset --hard'. Re-run with --watch-force to allow destructive reset fallback.",
          { cause: err }
        );
      }
      await git(["reset", "--hard", remoteSha]);
    }
  }

  // A fast-forward merge can succeed without moving an ahead local HEAD.
  // Also detect local commits when the upstream has not changed.
  const checkedOutSha = await getHeadCommit(repoPath);
  if (!checkedOutSha) throw new Error("Unable to determine checked-out HEAD after watch update");
  return { updated: checkedOutSha !== lastSha, newSha: checkedOutSha };
}

/**
 * Start watching a cloned repo for new remote commits.
 *
 * Uses two strategies:
 * 1. Periodic polling via `git fetch` (primary)
 * 2. `fs.watch` on git refs/HEAD files for local ref changes (supplementary)
 */
export function startWatch(repoPath: string, opts: WatchOptions): WatchHandle {
  let lastSha = "";
  let running = false;
  let stopped = false;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  const fsWatchers: FSWatcher[] = [];

  const log = (msg: string) => {
    if (opts.verbose) {
      console.log(chalk.dim(`  [watch] ${msg}`));
    }
  };

  const check = async () => {
    if (running || stopped) return;
    running = true;

    try {
      if (!lastSha) {
        lastSha = await getHeadCommit(repoPath);
        log(`Initial commit: ${lastSha.slice(0, 8)}`);
      }

      log("Checking for new commits...");
      const result = await fetchAndCheckUpdates(repoPath, lastSha, {
        allowHardReset: opts.allowHardReset,
        env: opts.env,
      });

      if (result.updated) {
        console.log(
          chalk.cyan("\n  🔄 New commits detected ") +
            chalk.dim(`(${lastSha.slice(0, 8)} → ${result.newSha.slice(0, 8)})`)
        );

        console.log(chalk.cyan("  Re-running analysis...\n"));
        await opts.onChangeDetected(result.newSha);
        // Advance the cursor only AFTER a successful re-analysis. The working
        // tree is already at newSha, so if onChangeDetected() throws (a transient
        // failure), the next poll re-detects the still-unprocessed commit and
        // retries instead of silently leaving the docs stale.
        lastSha = result.newSha;
        console.log(chalk.green("\n  ✓ Watch: analysis updated. Waiting for next change...\n"));
      } else {
        log("No new commits.");
      }
    } catch (err: unknown) {
      console.log(chalk.yellow(`  ⚠ Watch poll error: ${(err as Error).message}`));
    } finally {
      running = false;
    }
  };

  // Schedule periodic polling
  const schedulePoll = () => {
    if (stopped) return;
    pollTimer = setTimeout(async () => {
      await check();
      schedulePoll();
    }, opts.intervalSeconds * 1000);
  };

  const triggerCheck = () => {
    if (!running && !stopped) {
      log("Local git ref change detected, checking...");
      void check();
    }
  };

  const addFsWatch = (watchPath: string, options?: FsWatchOptions) => {
    try {
      const watcher = fsWatch(watchPath, options ?? {}, triggerCheck);
      watcher.on("error", () => {
        // Ignore fs.watch errors (not critical)
      });
      fsWatchers.push(watcher);
    } catch (err: unknown) {
      // fs.watch not available or path doesn't exist
      if (process.env.DEBUG) console.error("[debug]", (err as Error).message);
    }
  };

  // Start fs.watch on git refs and metadata as supplementary triggers
  addFsWatch(join(repoPath, ".git", "refs"), { recursive: true });
  addFsWatch(join(repoPath, ".git", "HEAD"));
  addFsWatch(join(repoPath, ".git", "packed-refs"));
  addFsWatch(join(repoPath, ".git", "FETCH_HEAD"));

  // Print initial watch message
  console.log(
    chalk.cyan(`\n  👀 Watch mode active `) + chalk.dim(`(polling every ${opts.intervalSeconds}s)`)
  );
  if (opts.allowHardReset) {
    console.log(
      chalk.yellow(
        "  ⚠ --watch-force enabled: watch mode may run destructive 'git reset --hard' fallback."
      )
    );
  }
  console.log(chalk.dim("  Press Ctrl+C to stop.\n"));

  // Kick off first poll
  schedulePoll();

  return {
    stop: () => {
      stopped = true;
      if (pollTimer) clearTimeout(pollTimer);
      for (const watcher of fsWatchers) {
        watcher.close();
      }
      fsWatchers.length = 0;
    },
  };
}
