import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { compareStableVersions, majorTag, parseStableVersion } from "./release-version.mjs";

const candidate = process.env.RELEASE_TAG;
if (
  !candidate ||
  !/^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/.test(candidate)
) {
  throw new Error(`Invalid release tag: ${candidate ?? "(missing)"}`);
}

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

function latestVersion() {
  const result = spawnSync("npm", ["view", pkg.name, "dist-tags.latest"], { encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const error = result.stderr.trim();
    if (/E404|404 Not Found/i.test(error)) return null;
    throw new Error(`Failed to query npm latest dist-tag: ${error || result.status}`);
  }
  return result.stdout.trim() || null;
}

let distTag = "next";
if (!candidate.includes("-")) {
  if (!parseStableVersion(candidate)) throw new Error(`Invalid stable release tag: ${candidate}`);
  const latest = latestVersion();
  // npm rejects tags that parse as semver ranges, such as v2.
  distTag =
    !latest || compareStableVersions(candidate, latest) > 0
      ? "latest"
      : `release-${majorTag(candidate)}`;
}

const publish = spawnSync(
  "npm",
  ["publish", "--provenance", "--access", "public", "--tag", distTag],
  {
    stdio: "inherit",
  }
);
if (publish.error) throw publish.error;
process.exitCode = publish.status ?? 1;
