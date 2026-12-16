import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { load } from "js-yaml";
import { afterEach, describe, expect, it } from "vitest";

interface WorkflowStep {
  name?: string;
  run?: string;
}

interface WorkflowJob {
  steps: WorkflowStep[];
  concurrency?: { group: string; "cancel-in-progress": boolean; queue?: string };
}

const workflow = load(readFileSync(".github/workflows/release.yml", "utf8")) as {
  jobs: Record<string, WorkflowJob>;
};
const roots: string[] = [];

function step(job: string, name: string): string {
  const run = workflow.jobs[job].steps.find((entry) => entry.name === name)?.run;
  if (!run) throw new Error(`Missing workflow step: ${job}/${name}`);
  return run;
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", ["-c", "maintenance.auto=false", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function fixture(): { root: string; work: string; remote: string } {
  const root = mkdtempSync(join(tmpdir(), "bootcamp-release-workflow-"));
  roots.push(root);
  const remote = join(root, "remote.git");
  const work = join(root, "work");
  mkdirSync(work);
  git(root, ["init", "--bare", remote]);
  git(work, ["init", "-b", "main"]);
  git(work, ["config", "user.email", "release@example.invalid"]);
  git(work, ["config", "user.name", "Release fixture"]);
  git(work, ["remote", "add", "origin", remote]);
  mkdirSync(join(work, "scripts"));
  for (const name of ["update-major-tag.mjs", "release-version.mjs"]) {
    const script = join(process.cwd(), "scripts", name);
    if (existsSync(script)) copyFileSync(script, join(work, "scripts", name));
  }
  return { root, work, remote };
}

function release(work: string, tag: string): void {
  git(work, ["commit", "--no-gpg-sign", "--allow-empty", "-m", tag]);
  git(work, ["tag", "--no-sign", "-a", tag, "-m", tag]);
  git(work, ["push", "origin", "HEAD:refs/heads/main", `refs/tags/${tag}`]);
}

function runAlias(work: string, tag: string, env: NodeJS.ProcessEnv = {}): void {
  const result = spawnSync(
    "bash",
    ["-c", step("update-major-tag", "Move the major action tag to this release")],
    {
      cwd: work,
      env: { ...process.env, ...env, RELEASE_TAG: tag },
      encoding: "utf8",
    }
  );
  expect(result.status, result.stderr).toBe(0);
}

function fakeNpm(): { bin: string; log: string } {
  const root = mkdtempSync(join(tmpdir(), "bootcamp-release-npm-"));
  roots.push(root);
  const bin = join(root, "bin");
  const log = join(root, "calls");
  mkdirSync(bin);
  const npm = join(bin, "npm");
  writeFileSync(
    npm,
    `#!/bin/sh
printf '%s\\n' "$*" >> "$TEST_NPM_LOG"
if [ "$1" = view ]; then
  if [ -n "\${TEST_NPM_VIEW_ERROR:-}" ]; then
    printf '%s\\n' "$TEST_NPM_VIEW_ERROR" >&2
    exit 1
  fi
  if [ -n "\${TEST_NPM_LATEST:-}" ]; then printf '%s\\n' "$TEST_NPM_LATEST"; fi
else
  printf '%s\\n' "$@"
fi
`
  );
  chmodSync(npm, 0o755);
  return { bin, log };
}

function runPublish(tag: string, latest = "", viewError = "") {
  const { bin, log } = fakeNpm();
  const result = spawnSync("bash", ["-c", step("publish", "Publish to npm")], {
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      RELEASE_TAG: tag,
      TEST_NPM_LATEST: latest,
      TEST_NPM_VIEW_ERROR: viewError,
      TEST_NPM_LOG: log,
    },
    encoding: "utf8",
  });
  return { ...result, log };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe.skipIf(process.platform === "win32")("release workflow", () => {
  it("publishes prereleases and older stable releases without moving latest backward", () => {
    for (const [tag, latest, distTag] of [
      ["v2.2.0-rc.1", "3.0.0", "next"],
      ["v2.2.0", "", "latest"],
      ["v3.1.0", "3.0.0", "latest"],
      ["v2.5.0", "3.0.0", "release-v2"],
      ["v2.9.0", "2.10.0", "release-v2"],
    ]) {
      const result = runPublish(tag, latest);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout.trim().split("\n")).toEqual([
        "publish",
        "--provenance",
        "--access",
        "public",
        "--tag",
        distTag,
      ]);
    }
  });

  it("does not publish when latest lookup fails for a reason other than a missing package", () => {
    const result = runPublish("v2.2.0", "", "npm error code ENETUNREACH");
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("ENETUNREACH");
    expect(readFileSync(result.log, "utf8")).not.toContain("publish");
  });

  it("publishes the first stable release to latest when the package is absent", () => {
    const result = runPublish("v2.1.0", "", "npm error code E404");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim().split("\n")).toEqual([
      "publish",
      "--provenance",
      "--access",
      "public",
      "--tag",
      "latest",
    ]);
  });

  it("creates the alias and does not rewind it when an older release is rerun", () => {
    const { work } = fixture();
    release(work, "v2.9.0");
    runAlias(work, "v2.9.0");
    expect(git(work, ["ls-remote", "origin", "refs/tags/v2"]).split("\t")[0]).toBe(
      git(work, ["rev-parse", "v2.9.0^{}"])
    );

    release(work, "v2.10.0");
    runAlias(work, "v2.10.0");
    const latest = git(work, ["rev-parse", "v2.10.0^{}"]);
    git(work, ["checkout", "--detach", "v2.9.0"]);
    runAlias(work, "v2.9.0");
    expect(git(work, ["ls-remote", "origin", "refs/tags/v2"]).split("\t")[0]).toBe(latest);
  });

  it("queues overlapping major alias updates without canceling them", () => {
    expect(workflow.jobs["update-major-tag"].concurrency).toEqual({
      group: "repo-bootcamp-major-action-tag",
      "cancel-in-progress": false,
      queue: "max",
    });
  });

  it("serializes npm publishing across release versions without canceling pending jobs", () => {
    expect(workflow.jobs.publish.concurrency).toEqual({
      group: "repo-bootcamp-npm-publish",
      "cancel-in-progress": false,
      queue: "max",
    });
  });

  it("retries when another writer advances the alias between fetch and push", () => {
    const { root, work, remote } = fixture();
    release(work, "v2.0.0");
    release(work, "v2.5.0");
    release(work, "v2.10.0");
    const first = git(work, ["rev-parse", "v2.0.0^{}"]);
    const latest = git(work, ["rev-parse", "v2.10.0^{}"]);
    git(work, ["push", "origin", `${first}:refs/tags/v2`]);
    git(work, ["checkout", "--detach", "v2.5.0"]);
    const bin = join(root, "bin");
    const marker = join(root, "advanced");
    mkdirSync(bin);
    const wrapper = join(bin, "git");
    writeFileSync(
      wrapper,
      `#!/bin/sh
"$REAL_GIT" "$@"
status=$?
if [ "$status" -eq 0 ] && [ "$1" = fetch ] && [ "$2" = --force ] && [ "$3" = --tags ] && [ ! -f "$TEST_MARKER" ]; then
  touch "$TEST_MARKER"
  "$REAL_GIT" --git-dir "$TEST_REMOTE" update-ref refs/tags/v2 "$TEST_NEW_SHA"
fi
exit "$status"
`
    );
    chmodSync(wrapper, 0o755);
    runAlias(work, "v2.5.0", {
      PATH: `${bin}:${process.env.PATH}`,
      REAL_GIT: execFileSync("which", ["git"], { encoding: "utf8" }).trim(),
      TEST_REMOTE: remote,
      TEST_NEW_SHA: latest,
      TEST_MARKER: marker,
    });
    expect(existsSync(marker)).toBe(true);
    expect(git(work, ["ls-remote", "origin", "refs/tags/v2"]).split("\t")[0]).toBe(latest);
  });

  it("creates fixture commits and tags without contributor signing configuration", () => {
    const { work } = fixture();
    git(work, ["config", "commit.gpgSign", "true"]);
    git(work, ["config", "tag.gpgSign", "true"]);
    git(work, ["config", "gpg.program", "false"]);
    expect(() => release(work, "v2.1.0")).not.toThrow();
  });
});
