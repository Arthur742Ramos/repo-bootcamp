import { execFileSync } from "node:child_process";

const candidate = process.env.RELEASE_TAG;
const stableTag = /^v(\d+)\.(\d+)\.(\d+)$/;
if (!candidate || !stableTag.test(candidate)) {
  console.log(`Skipping major action tag for ${candidate ?? "missing release tag"}.`);
  process.exit(0);
}

const major = candidate.split(".")[0];
const ref = `refs/tags/${major}`;

function git(args) {
  return execFileSync("git", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function compare(left, right) {
  const leftParts = stableTag.exec(left).slice(1).map(Number);
  const rightParts = stableTag.exec(right).slice(1).map(Number);
  for (let index = 0; index < leftParts.length; index++) {
    if (leftParts[index] !== rightParts[index]) return leftParts[index] - rightParts[index];
  }
  return 0;
}

for (let attempt = 1; attempt <= 3; attempt++) {
  git(["fetch", "--force", "--tags", "origin"]);
  const remote = git(["ls-remote", "--refs", "origin", ref]);
  const expected = remote ? remote.split(/\s+/)[0] : "";
  if (expected) {
    const currentCommit = git(["rev-parse", `${ref}^{}`]);
    const versions = git(["tag", "--points-at", currentCommit, "--list", `${major}.*`])
      .split("\n")
      .filter((tag) => stableTag.test(tag) && tag.startsWith(`${major}.`))
      .sort(compare);
    const current = versions.at(-1);
    if (!current) {
      throw new Error(
        `Cannot determine the stable release behind ${major}; refusing to overwrite it.`
      );
    }
    if (compare(candidate, current) <= 0) {
      console.log(`Keeping ${major} at ${current}; ${candidate} is not newer.`);
      process.exit(0);
    }
  }

  const candidateCommit = git(["rev-parse", `refs/tags/${candidate}^{}`]);
  try {
    git(["push", `--force-with-lease=${ref}:${expected}`, "origin", `${candidateCommit}:${ref}`]);
    console.log(`Moved ${major} to ${candidate}.`);
    process.exit(0);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (attempt === 3 || !message.includes("stale info")) throw error;
    console.error(`Major tag changed during update; retrying (${attempt}/3).`);
  }
}
