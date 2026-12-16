import { execFileSync } from "node:child_process";
import { compareStableVersions, majorTag, parseStableVersion } from "./release-version.mjs";

const candidate = process.env.RELEASE_TAG;
if (!candidate || !candidate.startsWith("v") || !parseStableVersion(candidate)) {
  console.log(`Skipping major action tag for ${candidate ?? "missing release tag"}.`);
  process.exit(0);
}

const major = majorTag(candidate);
const ref = `refs/tags/${major}`;

function git(args) {
  return execFileSync("git", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

for (let attempt = 1; attempt <= 3; attempt++) {
  git(["fetch", "--force", "--tags", "origin"]);
  // Use this fetched snapshot for both the version comparison and the push lease.
  const local = git(["for-each-ref", "--format=%(refname) %(objectname)", ref])
    .split("\n")
    .find((line) => line.startsWith(`${ref} `));
  const expected = local?.slice(ref.length + 1) ?? "";
  if (expected) {
    const currentCommit = git(["rev-parse", `${ref}^{}`]);
    const versions = git(["tag", "--points-at", currentCommit, "--list", `${major}.*`])
      .split("\n")
      .filter((tag) => tag.startsWith(`${major}.`) && parseStableVersion(tag))
      .sort(compareStableVersions);
    const current = versions.at(-1);
    if (!current) {
      throw new Error(
        `Cannot determine the stable release behind ${major}; refusing to overwrite it.`
      );
    }
    if (compareStableVersions(candidate, current) <= 0) {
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
    if (attempt === 3 || !/stale info|cannot lock ref|is at .* but expected/i.test(message)) {
      throw error;
    }
    console.error(`Major tag changed during update; retrying (${attempt}/3).`);
  }
}
