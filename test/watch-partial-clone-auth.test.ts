/**
 * Hermetic check that watch updates of a partial (`--filter=blob:none`) clone
 * pass the transient auth environment to every Git command that can reach the
 * remote, including the lazy blob fetch triggered by the fast-forward merge.
 *
 * The clone's stored remote URL points at a repository that does not exist; only
 * a transient GIT_CONFIG_* `insteadOf` rewrite (standing in for the host-scoped
 * auth header) makes it reachable, mirroring a token-only private repository.
 */
import { execFile } from "child_process";
import { promisify } from "util";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { pathToFileURL } from "url";
import { afterEach, describe, expect, it } from "vitest";
import { fetchAndCheckUpdates } from "../src/watch.js";

const exec = promisify(execFile);
const roots: string[] = [];

function baseEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  for (const key of Object.keys(env)) {
    if (key.startsWith("GIT_CONFIG_")) delete env[key];
  }
  return env;
}

async function git(cwd: string, args: string[], env: NodeJS.ProcessEnv = baseEnv()) {
  return (await exec("git", args, { cwd, env })).stdout.trim();
}

async function commit(cwd: string, text: string) {
  await writeFile(join(cwd, "file.txt"), text);
  await git(cwd, ["add", "file.txt"]);
  await git(cwd, [
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "commit",
    "-m",
    text,
    "--no-gpg-sign",
  ]);
  return git(cwd, ["rev-parse", "HEAD"]);
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "bootcamp-watch-partial-"));
  roots.push(root);
  const remote = join(root, "remote.git");
  const seed = join(root, "seed");
  const working = join(root, "working");
  await git(root, ["init", "--bare", "-b", "main", remote]);
  await git(remote, ["config", "uploadpack.allowFilter", "true"]);
  await mkdir(seed);
  await git(seed, ["init", "-b", "main"]);
  const initial = await commit(seed, "initial");
  await git(seed, ["remote", "add", "origin", remote]);
  await git(seed, ["push", "--set-upstream", "origin", "main"]);

  const unreachableUrl = pathToFileURL(join(root, "missing.git")).href;
  const transientEnv: NodeJS.ProcessEnv = {
    ...baseEnv(),
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `url.${pathToFileURL(remote).href}.insteadOf`,
    GIT_CONFIG_VALUE_0: unreachableUrl,
  };
  await git(
    root,
    ["clone", "--filter=blob:none", "--depth", "1", "--", unreachableUrl, working],
    transientEnv
  );
  return { seed, working, initial, transientEnv, unreachableUrl };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("watch updates of a partial clone with transient auth", () => {
  it("fetches and lazily checks out new blobs using only the transient environment", async () => {
    const { seed, working, initial, transientEnv, unreachableUrl } = await fixture();
    // The checkout never persists the transient rewrite.
    expect(await git(working, ["config", "--get", "remote.origin.url"])).toBe(unreachableUrl);
    expect(await git(working, ["config", "--get-regexp", "^url\\."]).catch(() => "")).toBe("");

    const updated = await commit(seed, "upstream update with a new blob");
    await git(seed, ["push"]);

    expect(await fetchAndCheckUpdates(working, initial, { env: transientEnv })).toEqual({
      updated: true,
      newSha: updated,
    });
    expect(await git(working, ["rev-parse", "HEAD"])).toBe(updated);
    expect(await git(working, ["status", "--porcelain"])).toBe("");
  });

  it("uses the transient environment for a forced hard reset as well", async () => {
    const { seed, working, initial, transientEnv } = await fixture();
    // Diverge locally so the fast-forward fails and the reset path must fetch blobs.
    await commit(working, "local divergence");
    const updated = await commit(seed, "upstream divergence");
    await git(seed, ["push"]);

    expect(
      await fetchAndCheckUpdates(working, initial, { env: transientEnv, allowHardReset: true })
    ).toEqual({ updated: true, newSha: updated });
    expect(await git(working, ["rev-parse", "HEAD"])).toBe(updated);
  });
});
