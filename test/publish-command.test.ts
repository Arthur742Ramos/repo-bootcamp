import { execFileSync } from "child_process";
import { link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { runPublishCommand } from "../src/commands/publish-command.js";

const temporaryDirectories: string[] = [];

async function createGitRepo(): Promise<{ repo: string; kit: string }> {
  const root = await mkdtemp(join(tmpdir(), "bootcamp-publish-"));
  temporaryDirectories.push(root);
  const repo = join(root, "repo");
  const kit = join(root, "kit");
  await mkdir(repo, { recursive: true });
  await mkdir(kit, { recursive: true });
  await writeFile(join(repo, "README.md"), "# Existing repository\n", "utf8");
  await writeFile(join(kit, "BOOTCAMP.md"), "# Generated onboarding\n", "utf8");
  await writeFile(join(kit, "ANALYSIS_MANIFEST.json"), '{"schemaVersion":1}\n', "utf8");
  await writeFile(join(kit, "notes.txt"), "This file is intentionally not publishable.\n", "utf8");

  execFileSync("git", ["init", "-b", "main"], { cwd: repo, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
  execFileSync("git", ["config", "user.name", "Repo Bootcamp Test"], { cwd: repo });
  execFileSync("git", ["add", "README.md"], { cwd: repo });
  execFileSync("git", ["commit", "-m", "init", "--no-gpg-sign"], { cwd: repo, stdio: "ignore" });
  return { repo, kit };
}

function gitState(repo: string): string[] {
  return [
    ["branch", "--show-current"],
    ["branch", "--format=%(refname:short)"],
    ["rev-parse", "HEAD"],
    ["ls-files", "--stage", "-v", "-z"],
    ["status", "--porcelain", "--untracked-files=all"],
  ].map((args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }));
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true }))
  );
});

describe("publish command", () => {
  it("previews by default and applies a kit only with an explicit branch action", async () => {
    const { repo, kit } = await createGitRepo();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    await runPublishCommand(repo, kit);

    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("Dry run only"));
    expect(
      execFileSync("git", ["branch", "--show-current"], { cwd: repo, encoding: "utf8" }).trim()
    ).toBe("main");
    await expect(readFile(join(repo, "BOOTCAMP.md"), "utf8")).rejects.toThrow();

    await runPublishCommand(repo, kit, { apply: true, branch: "bootcamp/test-kit" });

    expect(
      execFileSync("git", ["branch", "--show-current"], { cwd: repo, encoding: "utf8" }).trim()
    ).toBe("bootcamp/test-kit");
    expect(await readFile(join(repo, "BOOTCAMP.md"), "utf8")).toContain("Generated onboarding");
    expect(await readFile(join(repo, "ANALYSIS_MANIFEST.json"), "utf8")).toContain("schemaVersion");
    expect(
      execFileSync("git", ["log", "-1", "--pretty=%s"], { cwd: repo, encoding: "utf8" }).trim()
    ).toBe("docs: refresh Repo Bootcamp onboarding kit");
    expect(await readFile(join(kit, "notes.txt"), "utf8")).toContain("not publishable");
  });

  it("refuses to apply into a dirty checkout", async () => {
    const { repo, kit } = await createGitRepo();
    await writeFile(join(repo, "README.md"), "# Local edits\n", "utf8");

    await expect(
      runPublishCommand(repo, kit, { apply: true, branch: "bootcamp/dirty" })
    ).rejects.toThrow("uncommitted changes");
    expect(
      execFileSync("git", ["branch", "--show-current"], { cwd: repo, encoding: "utf8" }).trim()
    ).toBe("main");
  });
  it.each([false, true])(
    "refuses an ignored destination before switching branches or copying (existing: %s)",
    async (existing) => {
      const { repo, kit } = await createGitRepo();
      await writeFile(join(repo, ".gitignore"), "BOOTCAMP.md\n", "utf8");
      execFileSync("git", ["add", ".gitignore"], { cwd: repo });
      execFileSync("git", ["commit", "-m", "ignore local onboarding", "--no-gpg-sign"], {
        cwd: repo,
        stdio: "ignore",
      });
      const target = join(repo, "BOOTCAMP.md");
      if (existing) await writeFile(target, "# Local notes\n", "utf8");
      const before = gitState(repo);

      await expect(
        runPublishCommand(repo, kit, { apply: true, branch: "bootcamp/ignored" })
      ).rejects.toThrow('Cannot publish "BOOTCAMP.md": the destination is ignored by Git.');
      expect(gitState(repo)).toEqual(before);
      if (existing) expect(await readFile(target, "utf8")).toBe("# Local notes\n");
      else await expect(readFile(target, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
      await expect(readFile(join(repo, "ANALYSIS_MANIFEST.json"), "utf8")).rejects.toMatchObject({
        code: "ENOENT",
      });
    }
  );

  it("refuses untracked local files even when the repository hides them from status", async () => {
    const { repo, kit } = await createGitRepo();
    execFileSync("git", ["config", "status.showUntrackedFiles", "no"], { cwd: repo });
    await writeFile(join(repo, "BOOTCAMP.md"), "# Local unpublished notes\n", "utf8");
    const before = gitState(repo);

    await expect(
      runPublishCommand(repo, kit, { apply: true, branch: "bootcamp/hidden" })
    ).rejects.toThrow("uncommitted changes");
    expect(await readFile(join(repo, "BOOTCAMP.md"), "utf8")).toBe("# Local unpublished notes\n");
    expect(gitState(repo)).toEqual(before);
  });

  it("refuses a directory destination before copying other kit files", async () => {
    const { repo, kit } = await createGitRepo();
    const target = join(repo, "BOOTCAMP.md");
    await mkdir(target);
    const notes = join(target, "notes.txt");
    await writeFile(notes, "Local notes\n", "utf8");
    execFileSync("git", ["add", "BOOTCAMP.md"], { cwd: repo });
    execFileSync("git", ["commit", "-m", "track notes", "--no-gpg-sign"], {
      cwd: repo,
      stdio: "ignore",
    });
    const before = gitState(repo);

    await expect(
      runPublishCommand(repo, kit, { apply: true, branch: "bootcamp/directory" })
    ).rejects.toThrow("destination is not a regular file");
    expect(gitState(repo)).toEqual(before);
    expect(await readFile(notes, "utf8")).toBe("Local notes\n");
    await expect(readFile(join(repo, "ANALYSIS_MANIFEST.json"), "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it.skipIf(process.platform === "win32")(
    "leaves an existing symlink destination alone",
    async () => {
      const { repo, kit } = await createGitRepo();
      await symlink("README.md", join(repo, "BOOTCAMP.md"));
      execFileSync("git", ["add", "BOOTCAMP.md"], { cwd: repo });
      execFileSync("git", ["commit", "-m", "track documentation link", "--no-gpg-sign"], {
        cwd: repo,
        stdio: "ignore",
      });
      const before = gitState(repo);

      await expect(
        runPublishCommand(repo, kit, { apply: true, branch: "bootcamp/symlink" })
      ).rejects.toThrow("destination is not a regular file");
      expect(gitState(repo)).toEqual(before);
      expect(await readFile(join(repo, "README.md"), "utf8")).toBe("# Existing repository\n");
    }
  );

  it.each(["--assume-unchanged", "--skip-worktree"])(
    "preserves local notes hidden by the %s index flag",
    async (flag) => {
      const { repo, kit } = await createGitRepo();
      const target = join(repo, "BOOTCAMP.md");
      await writeFile(target, "# Originally tracked\n", "utf8");
      execFileSync("git", ["add", "BOOTCAMP.md"], { cwd: repo });
      execFileSync("git", ["commit", "-m", "track kit", "--no-gpg-sign"], {
        cwd: repo,
        stdio: "ignore",
      });
      execFileSync("git", ["update-index", flag, "--", "BOOTCAMP.md"], { cwd: repo });
      await writeFile(target, "# Local notes outside index\n", "utf8");
      const before = gitState(repo);
      expect(before.at(-1)).toBe("");

      await expect(
        runPublishCommand(repo, kit, { apply: true, branch: "bootcamp/index-flag" })
      ).rejects.toThrow("is marked assume-unchanged or skip-worktree");
      expect(gitState(repo)).toEqual(before);
      expect(await readFile(target, "utf8")).toBe("# Local notes outside index\n");
      await expect(readFile(join(repo, "ANALYSIS_MANIFEST.json"), "utf8")).rejects.toMatchObject({
        code: "ENOENT",
      });
    }
  );

  it("rejects a hidden index entry even when the kit uses different filename casing", async () => {
    const { repo, kit } = await createGitRepo();
    const target = join(repo, "BOOTCAMP.md");
    await writeFile(target, "# Originally tracked\n", "utf8");
    execFileSync("git", ["add", "BOOTCAMP.md"], { cwd: repo });
    execFileSync("git", ["commit", "-m", "track kit", "--no-gpg-sign"], {
      cwd: repo,
      stdio: "ignore",
    });
    execFileSync("git", ["config", "core.ignorecase", "true"], { cwd: repo });
    execFileSync("git", ["update-index", "--skip-worktree", "--", "BOOTCAMP.md"], { cwd: repo });
    await writeFile(target, "# Hidden local notes\n", "utf8");
    await rm(join(kit, "BOOTCAMP.md"));
    await writeFile(join(kit, "bootcamp.md"), "# Generated\n", "utf8");
    const before = gitState(repo);
    expect(before.at(-1)).toBe("");

    // This tests the case-only Git spelling mismatch on all hosts. On a
    // case-insensitive volume these two spellings can also address one file.
    await expect(
      runPublishCommand(repo, kit, { apply: true, branch: "bootcamp/case-alias" })
    ).rejects.toThrow('Git index entry "BOOTCAMP.md" is marked assume-unchanged or skip-worktree');
    expect(gitState(repo)).toEqual(before);
    expect(await readFile(target, "utf8")).toBe("# Hidden local notes\n");
    await expect(readFile(join(repo, "ANALYSIS_MANIFEST.json"), "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("leaves an existing hard-linked destination and its other name unchanged", async () => {
    const { repo, kit } = await createGitRepo();
    const outside = join(kit, "notes.txt");
    const target = join(repo, "BOOTCAMP.md");
    await writeFile(outside, "# Local hard-linked notes\n", "utf8");
    await link(outside, target);
    execFileSync("git", ["add", "BOOTCAMP.md"], { cwd: repo });
    execFileSync("git", ["commit", "-m", "track local kit", "--no-gpg-sign"], {
      cwd: repo,
      stdio: "ignore",
    });
    const before = gitState(repo);

    await expect(
      runPublishCommand(repo, kit, { apply: true, branch: "bootcamp/hardlink" })
    ).rejects.toThrow("destination has multiple hard links");
    expect(gitState(repo)).toEqual(before);
    expect(await readFile(outside, "utf8")).toBe("# Local hard-linked notes\n");
    expect(await readFile(target, "utf8")).toBe("# Local hard-linked notes\n");
    await expect(readFile(join(repo, "ANALYSIS_MANIFEST.json"), "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it.skipIf(process.platform === "win32")(
    "checks and stages literal names with metacharacters",
    async () => {
      const { repo, kit } = await createGitRepo();
      const names = [":draft.md", "guide[1].md"];
      for (const name of names) await writeFile(join(kit, name), "Generated\n", "utf8");
      await runPublishCommand(repo, kit, { apply: true, branch: "bootcamp/literal" });
      const namesInCommit = execFileSync(
        "git",
        ["diff-tree", "--no-commit-id", "--name-only", "-r", "-z", "HEAD"],
        {
          cwd: repo,
          encoding: "utf8",
        }
      )
        .split("\0")
        .filter(Boolean)
        .sort();
      expect(namesInCommit).toEqual([...names, "ANALYSIS_MANIFEST.json", "BOOTCAMP.md"].sort());
      for (const name of names)
        expect(await readFile(join(repo, name), "utf8")).toBe("Generated\n");
    }
  );

  it.skipIf(process.platform === "win32")("matches a literal ignored destination", async () => {
    const { repo, kit } = await createGitRepo();
    const name = ":draft[1].md";
    await writeFile(join(repo, ".gitignore"), ":draft\\[1\\].md\n", "utf8");
    await writeFile(join(repo, name), "Local\n", "utf8");
    await writeFile(join(kit, name), "Generated\n", "utf8");
    execFileSync("git", ["add", ".gitignore"], { cwd: repo });
    execFileSync("git", ["commit", "-m", "ignore a literal draft", "--no-gpg-sign"], {
      cwd: repo,
      stdio: "ignore",
    });
    const before = gitState(repo);
    expect(before.at(-1)).toBe("");

    await expect(
      runPublishCommand(repo, kit, { apply: true, branch: "bootcamp/literal-ignored" })
    ).rejects.toThrow('Cannot publish ":draft[1].md": the destination is ignored by Git.');
    expect(gitState(repo)).toEqual(before);
    expect(await readFile(join(repo, name), "utf8")).toBe("Local\n");
  });

  it("refuses a physically distinct existing case variant that Git status hides", async ({
    skip,
  }) => {
    const { repo, kit } = await createGitRepo();
    const tracked = join(repo, "BOOTCAMP.md");
    const untracked = join(repo, "bootcamp.md");
    await writeFile(tracked, "Tracked\n", "utf8");
    execFileSync("git", ["add", "BOOTCAMP.md"], { cwd: repo });
    execFileSync("git", ["commit", "-m", "track uppercase kit", "--no-gpg-sign"], {
      cwd: repo,
      stdio: "ignore",
    });
    execFileSync("git", ["config", "core.ignorecase", "true"], { cwd: repo });
    try {
      await writeFile(untracked, "Local untracked notes\n", { encoding: "utf8", flag: "wx" });
    } catch (error: unknown) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "EEXIST"
      ) {
        skip("This volume aliases case-only names.");
        return;
      }
      throw error;
    }
    await rm(join(kit, "BOOTCAMP.md"));
    await writeFile(join(kit, "bootcamp.md"), "Generated\n", "utf8");
    const before = gitState(repo);
    expect(before.at(-1)).toBe("");

    await expect(
      runPublishCommand(repo, kit, { apply: true, branch: "bootcamp/case-distinct" })
    ).rejects.toThrow("existing destination is not tracked with that exact name");
    expect(gitState(repo)).toEqual(before);
    expect(await readFile(tracked, "utf8")).toBe("Tracked\n");
    expect(await readFile(untracked, "utf8")).toBe("Local untracked notes\n");
    await expect(readFile(join(repo, "ANALYSIS_MANIFEST.json"), "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("refuses an untracked case alias on a physically case-insensitive volume", async ({
    skip,
  }) => {
    const { repo, kit } = await createGitRepo();
    const original = join(repo, "BOOTCAMP.md");
    await writeFile(original, "# Local notes\n", "utf8");
    try {
      expect(await readFile(join(repo, "bootcamp.md"), "utf8")).toBe("# Local notes\n");
    } catch (error: unknown) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "ENOENT"
      ) {
        skip("This volume does not alias case-only names.");
        return;
      }
      throw error;
    }
    execFileSync("git", ["config", "core.ignorecase", "false"], { cwd: repo });
    await writeFile(join(repo, ".gitignore"), "BOOTCAMP.md\n", "utf8");
    execFileSync("git", ["add", ".gitignore"], { cwd: repo });
    execFileSync("git", ["commit", "-m", "ignore local notes", "--no-gpg-sign"], {
      cwd: repo,
      stdio: "ignore",
    });
    await rm(join(kit, "BOOTCAMP.md"));
    await writeFile(join(kit, "bootcamp.md"), "# Generated\n", "utf8");
    const before = gitState(repo);
    expect(before.at(-1)).toBe("");

    await expect(
      runPublishCommand(repo, kit, { apply: true, branch: "bootcamp/untracked-alias" })
    ).rejects.toThrow("existing destination is not tracked with that exact name");
    expect(gitState(repo)).toEqual(before);
    expect(await readFile(original, "utf8")).toBe("# Local notes\n");
  });

  it.skipIf(process.platform === "win32")(
    "refuses non-UTF-8 output names before apply",
    async ({ skip }) => {
      const { repo, kit } = await createGitRepo();
      const rawName = Buffer.concat([
        Buffer.from(join(kit, "draft-")),
        Buffer.from([255]),
        Buffer.from(".md"),
      ]);
      try {
        await writeFile(rawName, "Generated under raw filename\n", "utf8");
      } catch (error: unknown) {
        if (
          typeof error === "object" &&
          error !== null &&
          "code" in error &&
          error.code === "EILSEQ"
        ) {
          skip("This filesystem cannot create filenames with invalid UTF-8.");
          return;
        }
        throw error;
      }
      const before = gitState(repo);

      await expect(
        runPublishCommand(repo, kit, { apply: true, branch: "bootcamp/non-utf8" })
      ).rejects.toThrow("filenames that are not valid UTF-8");
      expect(gitState(repo)).toEqual(before);
      await expect(readFile(join(repo, "ANALYSIS_MANIFEST.json"), "utf8")).rejects.toMatchObject({
        code: "ENOENT",
      });
    }
  );

  it("updates an exact, valid UTF-8 tracked name", async () => {
    const { repo, kit } = await createGitRepo();
    const name = "λ-�.md";
    await writeFile(join(repo, name), "Tracked\n", "utf8");
    await writeFile(join(kit, name), "Generated\n", "utf8");
    execFileSync("git", ["add", "--", name], { cwd: repo });
    execFileSync("git", ["commit", "-m", "track original Unicode name", "--no-gpg-sign"], {
      cwd: repo,
      stdio: "ignore",
    });

    await runPublishCommand(repo, kit, { apply: true, branch: "bootcamp/utf8" });

    expect(await readFile(join(repo, name), "utf8")).toBe("Generated\n");
  });

  it("still updates a tracked destination that matches an ignore rule", async () => {
    const { repo, kit } = await createGitRepo();
    await writeFile(join(repo, ".gitignore"), "BOOTCAMP.md\n", "utf8");
    await writeFile(join(repo, "BOOTCAMP.md"), "# Old tracked kit\n", "utf8");
    execFileSync("git", ["add", "-f", ".gitignore", "BOOTCAMP.md"], { cwd: repo });
    execFileSync("git", ["commit", "-m", "track initial kit", "--no-gpg-sign"], {
      cwd: repo,
      stdio: "ignore",
    });

    await runPublishCommand(repo, kit, { apply: true, branch: "bootcamp/tracked" });

    expect(await readFile(join(repo, "BOOTCAMP.md"), "utf8")).toBe("# Generated onboarding\n");
    expect(
      execFileSync("git", ["branch", "--show-current"], { cwd: repo, encoding: "utf8" }).trim()
    ).toBe("bootcamp/tracked");
  });

  it("publishes into a nested --dest directory and rejects unsafe or symlinked destinations", async () => {
    const { repo, kit } = await createGitRepo();
    await runPublishCommand(repo, kit, {
      apply: true,
      dest: "./docs/onboarding/",
      branch: "bootcamp/dest-dir",
    });

    expect(await readFile(join(repo, "docs", "onboarding", "BOOTCAMP.md"), "utf8")).toContain(
      "Generated onboarding"
    );
    const committed = execFileSync(
      "git",
      ["diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"],
      { cwd: repo, encoding: "utf8" }
    )
      .trim()
      .split("\n")
      .sort();
    expect(committed).toEqual([
      "docs/onboarding/ANALYSIS_MANIFEST.json",
      "docs/onboarding/BOOTCAMP.md",
    ]);

    const beforeUnsafe = gitState(repo);
    for (const unsafe of [
      "../outside",
      "/abs/path",
      ".git/hooks",
      ".GIT/hooks",
      ".Git",
      "docs/.GiT/sub",
      "docs/../../escape",
    ]) {
      await expect(
        runPublishCommand(repo, kit, { apply: true, dest: unsafe, branch: "bootcamp/bad-dest" })
      ).rejects.toThrow("Invalid publish destination");
    }
    expect(gitState(repo)).toEqual(beforeUnsafe);

    const { repo: symlinkRepo, kit: symlinkKit } = await createGitRepo();
    const outside = await mkdtemp(join(tmpdir(), "bootcamp-publish-outside-"));
    temporaryDirectories.push(outside);
    await symlink(outside, join(symlinkRepo, "docs"));
    execFileSync("git", ["add", "docs"], { cwd: symlinkRepo });
    execFileSync("git", ["commit", "-m", "add symlink dir", "--no-gpg-sign"], {
      cwd: symlinkRepo,
      stdio: "ignore",
    });
    const before = gitState(symlinkRepo);

    await expect(
      runPublishCommand(symlinkRepo, symlinkKit, {
        apply: true,
        dest: "docs/onboarding",
        branch: "bootcamp/symlink-dest",
      })
    ).rejects.toThrow("not a regular directory");
    expect(gitState(symlinkRepo)).toEqual(before);
  });
});
