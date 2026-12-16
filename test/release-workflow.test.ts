import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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
  concurrency?: { group: string; "cancel-in-progress": boolean };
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
  const script = join(process.cwd(), "scripts", "update-major-tag.mjs");
  if (existsSync(script)) {
    mkdirSync(join(work, "scripts"));
    copyFileSync(script, join(work, "scripts", "update-major-tag.mjs"));
  }
  return { root, work, remote };
}

function release(work: string, tag: string): void {
  git(work, ["commit", "--allow-empty", "-m", tag]);
  git(work, ["tag", "-a", tag, "-m", tag]);
  git(work, ["push", "origin", "HEAD:refs/heads/main", `refs/tags/${tag}`]);
}

function runAlias(work: string, tag: string): void {
  const result = spawnSync(
    "bash",
    ["-c", step("update-major-tag", "Move the major action tag to this release")],
    {
      cwd: work,
      env: { ...process.env, RELEASE_TAG: tag },
      encoding: "utf8",
    }
  );
  expect(result.status, result.stderr).toBe(0);
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe.skipIf(process.platform === "win32")("release workflow", () => {
  it("publishes prereleases to next and stable releases to latest", () => {
    const script = step("publish", "Publish to npm");
    for (const [tag, distTag] of [
      ["v2.2.0-rc.1", "next"],
      ["v2.2.0", "latest"],
    ]) {
      const result = spawnSync("bash", ["-c", `npm() { printf '%s\\n' "$@"; }\n${script}`], {
        env: { ...process.env, RELEASE_TAG: tag },
        encoding: "utf8",
      });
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

  it("serializes major alias updates without canceling a running update", () => {
    expect(workflow.jobs["update-major-tag"].concurrency).toEqual({
      group: "repo-bootcamp-major-action-tag",
      "cancel-in-progress": false,
    });
  });
});
