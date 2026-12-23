import { constants, copyFile, lstat, mkdir, readdir, realpath, stat } from "fs/promises";
import { isAbsolute, join, resolve } from "path";
import { execFile, spawn } from "child_process";
import { promisify } from "util";
import { isPathInsideDir } from "../utils.js";
import "../program-lookup.js";

const execFileAsync = promisify(execFile);

const PUBLISHABLE_FILE_PATTERN = /\.(?:md|json|mmd|html|pdf|svg|png)$/i;
const SAFE_BRANCH_PATTERN = /^[A-Za-z0-9._/-]+$/;

export interface PublishCommandOptions {
  apply?: boolean;
  createPr?: boolean;
  dest?: string;
  branch?: string;
  base?: string;
  title?: string;
  body?: string;
  verbose?: boolean;
}

interface PublishPlan {
  repoRoot: string;
  kitRoot: string;
  dest: string;
  files: string[];
  destFiles: string[];
  branch: string;
  title: string;
  body: string;
}

function normalizePublishDest(dest?: string): string {
  if (dest === undefined) return "";
  const trimmed = dest.trim();
  if (!trimmed) return "";
  if (/[\0\r\n\t]/.test(trimmed) || trimmed.includes("\\") || trimmed.includes(":")) {
    throw new Error(`Invalid publish destination: ${JSON.stringify(dest)}`);
  }
  const normalized = trimmed.replace(/^\.\/+/, "").replace(/\/+$/, "");
  if (isAbsolute(trimmed) || isAbsolute(normalized) || normalized.startsWith("-")) {
    throw new Error(
      `Invalid publish destination: ${JSON.stringify(dest)}. Use a relative directory inside the repository.`
    );
  }
  if (!normalized || normalized === ".") return "";
  const segments = normalized.split("/");
  for (const segment of segments) {
    if (!segment || segment === "." || segment === ".." || segment.toLowerCase() === ".git") {
      throw new Error(
        `Invalid publish destination: ${JSON.stringify(dest)}. Path segments cannot be ".", "..", or ".git".`
      );
    }
  }
  return segments.join("/");
}

async function checkDestinationAncestors(repoRoot: string, dest: string): Promise<void> {
  if (!dest) return;
  const realRoot = await realpath(repoRoot);
  const segments = dest.split("/");
  let current = repoRoot;
  for (const segment of segments) {
    current = join(current, segment);
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink() || !info.isDirectory()) {
        throw new Error(
          `Cannot publish to ${JSON.stringify(dest)}: existing path ${JSON.stringify(segment)} is not a regular directory.`
        );
      }
      const realCurrent = await realpath(current);
      if (!isPathInsideDir(realRoot, realCurrent)) {
        throw new Error(
          `Cannot publish to ${JSON.stringify(dest)}: destination escapes repository root.`
        );
      }
    } catch (error: unknown) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "ENOENT"
      ) {
        return;
      }
      throw error;
    }
  }
}

async function runGit(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync("git", args, { cwd });
  return stdout.trim();
}

async function resolveRepoRoot(repoPath: string): Promise<string> {
  const root = await runGit(["rev-parse", "--show-toplevel"], repoPath);
  if (!root) throw new Error("The target path is not a Git repository");
  return resolve(root);
}

async function collectKitFiles(kitRoot: string): Promise<string[]> {
  const entries = await readdir(kitRoot, { withFileTypes: true, encoding: "buffer" });
  const files = entries
    .filter((entry) => entry.isFile())
    .map((entry) => ({ raw: entry.name, name: entry.name.toString("utf8") }))
    .filter(({ name }) => PUBLISHABLE_FILE_PATTERN.test(name))
    .map(({ raw, name }) => {
      if (!Buffer.from(name, "utf8").equals(raw)) {
        throw new Error("Cannot publish generated filenames that are not valid UTF-8.");
      }
      return name;
    })
    .filter((name) => !name.includes("..") && !name.includes("/") && !name.includes("\\"))
    .sort();
  if (files.length === 0) {
    throw new Error("The kit directory contains no publishable generated files");
  }
  return files;
}

async function buildPlan(
  repoPath: string,
  kitPath: string,
  options: PublishCommandOptions
): Promise<PublishPlan> {
  const repoRoot = await resolveRepoRoot(resolve(repoPath));
  const kitRoot = resolve(kitPath);
  const kitStats = await stat(kitRoot);
  if (!kitStats.isDirectory()) throw new Error("The kit path must be a directory");

  const branch = options.branch || `bootcamp/onboarding-${Date.now()}`;
  if (!SAFE_BRANCH_PATTERN.test(branch) || branch.startsWith("-") || branch.includes("..")) {
    throw new Error("Branch contains unsafe characters");
  }

  const dest = normalizePublishDest(options.dest);
  const files = await collectKitFiles(kitRoot);
  const destFiles = dest ? files.map((file) => `${dest}/${file}`) : [...files];
  return {
    repoRoot,
    kitRoot,
    dest,
    files,
    destFiles,
    branch,
    title: options.title || "docs: refresh Repo Bootcamp onboarding kit",
    body:
      options.body ||
      "This pull request refreshes the generated Repo Bootcamp onboarding kit.\n\nPlease review the evidence manifest and generated guidance before merging.",
  };
}

function printPlan(plan: PublishPlan): void {
  console.log("Repo Bootcamp publish plan");
  console.log(`  Repository:  ${plan.repoRoot}`);
  console.log(`  Kit:         ${plan.kitRoot}`);
  console.log(`  Destination: ${plan.dest || "(repository root)"}`);
  console.log(`  Branch:      ${plan.branch}`);
  console.log(`  Files:       ${plan.destFiles.join(", ")}`);
  console.log(`  Title:       ${plan.title}`);
}

async function isIgnoredDestination(repoRoot: string, file: string): Promise<boolean> {
  try {
    // check-ignore interprets pathspec magic differently from add/ls-files.
    // The explicit repo-relative prefix is not a magic pathspec.
    await runGit(["check-ignore", "--quiet", "--", `./${file}`], repoRoot);
    return true;
  } catch (error: unknown) {
    // Git uses exit 1 to report a non-ignored path (including tracked files).
    // Unexpected errors must stop publishing, not make the destination safe.
    if (typeof error === "object" && error !== null && "code" in error && error.code === 1) {
      return false;
    }
    throw error;
  }
}

async function checkWorktreeIndex(repoRoot: string, files: string[]): Promise<Set<string>> {
  // Audit all entries in case a different spelling aliases a destination.
  // Retain only exact tracked output names, never decoded approximations.
  const planned = new Map(files.map((file) => [Buffer.from(file, "utf8").toString("hex"), file]));
  const tracked = new Set<string>();
  await new Promise<void>((resolve, reject) => {
    const git = spawn("git", ["ls-files", "-v", "-z"], {
      cwd: repoRoot,
      stdio: ["ignore", "pipe", "ignore"],
    });
    let partial = Buffer.alloc(0);
    let failure: Error | undefined;
    git.stdout.on("data", (chunk: Buffer) => {
      if (failure) return;
      const records = Buffer.concat([partial, chunk]);
      let start = 0;
      for (let end = records.indexOf(0, start); end !== -1; end = records.indexOf(0, start)) {
        const entry = records.subarray(start, end);
        start = end + 1;
        if (entry.length < 3 || entry[1] !== 32) {
          failure = new Error("Cannot publish: malformed Git index output.");
          return;
        }
        const tag = String.fromCharCode(entry[0]);
        const path = entry.subarray(2);
        if (/^[a-zS]$/.test(tag)) {
          failure = new Error(
            `Cannot publish: Git index entry ${JSON.stringify(path.toString("utf8"))} is marked assume-unchanged or skip-worktree. Use a clean full checkout.`
          );
          return;
        }
        if (tag !== "H") {
          failure = new Error("Cannot publish: unexpected Git index entry status.");
          return;
        }
        // ls-files -z emits raw path bytes. Match against encoded plan
        // bytes, not a possibly lossy decoded string.
        const exactName = planned.get(path.toString("hex"));
        if (exactName !== undefined) tracked.add(exactName);
      }
      partial = records.subarray(start);
    });
    git.once("error", reject);
    git.once("close", (code, signal) => {
      if (code !== 0 || (!failure && partial.length !== 0)) {
        reject(
          new Error(`Cannot publish: could not verify Git index entries (${code ?? signal}).`)
        );
      } else if (failure) {
        reject(failure);
      } else {
        resolve();
      }
    });
  });
  return tracked;
}

async function checkDestinationType(
  target: string,
  file: string,
  isTracked: boolean
): Promise<void> {
  try {
    const info = await lstat(target);
    if (!info.isFile()) {
      throw new Error(`Cannot publish ${JSON.stringify(file)}: destination is not a regular file.`);
    }
    if (info.nlink > 1) {
      throw new Error(
        `Cannot publish ${JSON.stringify(file)}: destination has multiple hard links.`
      );
    }
    if (!isTracked) {
      throw new Error(
        `Cannot publish ${JSON.stringify(file)}: existing destination is not tracked with that exact name.`
      );
    }
  } catch (error: unknown) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
      return;
    }
    throw error;
  }
}

/** Preview or publish a generated kit into a local checkout. */
export async function runPublishCommand(
  repoPath: string,
  kitPath: string,
  options: PublishCommandOptions = {}
): Promise<void> {
  const plan = await buildPlan(repoPath, kitPath, options);
  printPlan(plan);

  if (!options.apply && !options.createPr) {
    console.log(
      "\nDry run only. Pass --apply to copy and commit, or --create-pr to push and open a PR."
    );
    return;
  }

  const worktree = await runGit(["status", "--porcelain", "--untracked-files=all"], plan.repoRoot);
  if (worktree) {
    throw new Error("The target repository has uncommitted changes; publish into a clean checkout");
  }

  await checkDestinationAncestors(plan.repoRoot, plan.dest);
  const tracked = await checkWorktreeIndex(plan.repoRoot, plan.destFiles);
  for (const destFile of plan.destFiles) {
    if (await isIgnoredDestination(plan.repoRoot, destFile)) {
      throw new Error(
        `Cannot publish ${JSON.stringify(destFile)}: the destination is ignored by Git. No files were copied.`
      );
    }
    await checkDestinationType(
      join(plan.repoRoot, ...destFile.split("/")),
      destFile,
      tracked.has(destFile)
    );
  }

  await runGit(["switch", "-c", plan.branch], plan.repoRoot);
  if (plan.dest) {
    await mkdir(join(plan.repoRoot, ...plan.dest.split("/")), { recursive: true });
  }
  for (let i = 0; i < plan.files.length; i++) {
    const file = plan.files[i];
    const destFile = plan.destFiles[i];
    await copyFile(
      join(plan.kitRoot, file),
      join(plan.repoRoot, ...destFile.split("/")),
      tracked.has(destFile) ? 0 : constants.COPYFILE_EXCL
    );
  }

  await runGit(["--literal-pathspecs", "add", "--", ...plan.destFiles], plan.repoRoot);
  const staged = await runGit(["diff", "--cached", "--name-only"], plan.repoRoot);
  if (!staged) {
    console.log("No generated files changed; nothing to commit.");
    return;
  }

  await runGit(["commit", "-m", plan.title], plan.repoRoot);
  console.log(`Committed ${plan.destFiles.length} generated file(s) on ${plan.branch}.`);

  if (!options.createPr) {
    console.log(`Push with: git -C ${plan.repoRoot} push -u origin ${plan.branch}`);
    return;
  }

  await runGit(["push", "--set-upstream", "origin", plan.branch], plan.repoRoot);
  const baseArgs = options.base ? ["--base", options.base] : [];
  const { stdout } = await execFileAsync(
    "gh",
    ["pr", "create", "--title", plan.title, "--body", plan.body, ...baseArgs],
    { cwd: plan.repoRoot }
  );
  console.log(stdout.trim() || "Pull request created.");
}
