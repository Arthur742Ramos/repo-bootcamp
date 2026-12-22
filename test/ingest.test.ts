/**
 * Tests for URL parsing and repo ingestion
 */

import { describe, it, expect } from "vitest";
import { mkdtemp, mkdir, rm, writeFile, symlink } from "fs/promises";
import { execFile } from "child_process";
import { promisify } from "util";
import { join } from "path";
import { tmpdir } from "os";
import {
  parseGitHubUrl,
  detectFrameworksFromDeps,
  frameworkDependencyNames,
  mergeFrameworksFromDeps,
  scanRepo,
  readRepoFile,
  getHeadCommitSha,
  isWorkingTreeDirty,
} from "../src/ingest.js";
import type { StackInfo } from "../src/types.js";

describe("parseGitHubUrl", () => {
  it("parses standard GitHub URL", () => {
    const result = parseGitHubUrl("https://github.com/owner/repo");
    expect(result.owner).toBe("owner");
    expect(result.repo).toBe("repo");
    expect(result.fullName).toBe("owner/repo");
    expect(result.url).toBe("https://github.com/owner/repo");
    expect(result.provider).toBe("github");
  });

  it("parses URL with .git suffix", () => {
    const result = parseGitHubUrl("https://github.com/owner/repo.git");
    expect(result.owner).toBe("owner");
    expect(result.repo).toBe("repo");
    expect(result.fullName).toBe("owner/repo");
  });

  it("parses URL with trailing slash", () => {
    const result = parseGitHubUrl("https://github.com/owner/repo/");
    expect(result.owner).toBe("owner");
    expect(result.repo).toBe("repo");
  });

  it("parses SSH-style URL", () => {
    const result = parseGitHubUrl("git@github.com:owner/repo.git");
    expect(result.owner).toBe("owner");
    expect(result.repo).toBe("repo");
    expect(result.url).toBe("https://github.com/owner/repo");
  });

  it("parses GitLab URL", () => {
    const result = parseGitHubUrl("https://gitlab.com/owner/repo");
    expect(result.owner).toBe("owner");
    expect(result.repo).toBe("repo");
    expect(result.url).toBe("https://gitlab.com/owner/repo");
    expect(result.provider).toBe("gitlab");
  });

  it("parses GitLab URL with nested groups", () => {
    const result = parseGitHubUrl("https://gitlab.com/group/subgroup/repo");
    expect(result.owner).toBe("group/subgroup");
    expect(result.repo).toBe("repo");
    expect(result.fullName).toBe("group/subgroup/repo");
  });

  it("parses Bitbucket URL", () => {
    const result = parseGitHubUrl("https://bitbucket.org/owner/repo");
    expect(result.owner).toBe("owner");
    expect(result.repo).toBe("repo");
    expect(result.url).toBe("https://bitbucket.org/owner/repo");
    expect(result.provider).toBe("bitbucket");
  });

  it("parses SSH-style GitLab URL", () => {
    const result = parseGitHubUrl("git@gitlab.com:group/project.git");
    expect(result.owner).toBe("group");
    expect(result.repo).toBe("project");
    expect(result.url).toBe("https://gitlab.com/group/project");
  });

  it("parses SSH GitLab URL", () => {
    const result = parseGitHubUrl("git@gitlab.com:group/subgroup/repo.git");
    expect(result.owner).toBe("group/subgroup");
    expect(result.repo).toBe("repo");
    expect(result.provider).toBe("gitlab");
  });

  it("throws on invalid or unsupported URL", () => {
    expect(() => parseGitHubUrl("not-a-url")).toThrow("Invalid GitHub URL");
    expect(() => parseGitHubUrl("https://example.com/owner/repo")).toThrow("Invalid GitHub URL");
  });

  it("handles complex repo names", () => {
    const result = parseGitHubUrl("https://github.com/owner/my-awesome-repo");
    expect(result.repo).toBe("my-awesome-repo");
  });

  it("preserves dots in repo names like next.js", () => {
    // Repo names can contain dots (e.g., next.js, socket.io)
    // Only .git suffix should be stripped
    const result = parseGitHubUrl("https://github.com/owner/repo.js");
    expect(result.repo).toBe("repo.js");
  });

  it("handles repos with underscores", () => {
    const result = parseGitHubUrl("https://github.com/owner/my_repo_name");
    expect(result.repo).toBe("my_repo_name");
  });

  it("handles numeric owner names", () => {
    const result = parseGitHubUrl("https://github.com/123org/repo");
    expect(result.owner).toBe("123org");
    expect(result.repo).toBe("repo");
  });

  it("expands bare owner/repo shorthand to github.com", () => {
    const result = parseGitHubUrl("sindresorhus/ky");
    expect(result.owner).toBe("sindresorhus");
    expect(result.repo).toBe("ky");
    expect(result.host).toBe("github.com");
    expect(result.provider).toBe("github");
    expect(result.url).toBe("https://github.com/sindresorhus/ky");
    expect(result.fullName).toBe("sindresorhus/ky");
  });

  it("trims whitespace around owner/repo shorthand", () => {
    const result = parseGitHubUrl("  facebook/react  ");
    expect(result.url).toBe("https://github.com/facebook/react");
  });

  it("preserves dots and dashes in shorthand repo names", () => {
    const result = parseGitHubUrl("vercel/next.js");
    expect(result.repo).toBe("next.js");
    expect(result.url).toBe("https://github.com/vercel/next.js");
  });

  it("does not treat a three-segment slug as shorthand", () => {
    // Falls through to URL parsing (host `owner` is unsupported) and throws.
    expect(() => parseGitHubUrl("owner/repo/extra")).toThrow("Invalid GitHub URL");
  });

  it("does not treat a scheme-less host/owner as shorthand", () => {
    // `github.com/owner` is a scheme-less URL missing its repo, not an
    // owner/repo slug — it must keep throwing, never expand to
    // github.com/github.com/owner.
    expect(() => parseGitHubUrl("github.com/owner")).toThrow("Invalid GitHub URL");
    expect(() => parseGitHubUrl("gitlab.com/group")).toThrow("Invalid GitHub URL");
  });

  it("throws on empty URL", () => {
    expect(() => parseGitHubUrl("")).toThrow("Invalid GitHub URL");
  });

  it("rejects URL values containing control characters", () => {
    expect(() => parseGitHubUrl("https://github.com/owner/repo\nbad")).toThrow(
      "Invalid GitHub URL"
    );
  });

  it("rejects traversal-style URL segments", () => {
    expect(() => parseGitHubUrl("https://github.com/%2E%2E/repo")).toThrow("Invalid GitHub URL");
  });

  it("throws on URL with only owner", () => {
    expect(() => parseGitHubUrl("https://github.com/owner")).toThrow("Invalid GitHub URL");
  });

  it("handles URL with /tree/branch path", () => {
    const result = parseGitHubUrl("https://github.com/owner/repo/tree/main");
    expect(result.owner).toBe("owner");
    expect(result.repo).toBe("repo");
  });

  it("handles URL with /blob/file path", () => {
    const result = parseGitHubUrl("https://github.com/owner/repo/blob/main/file.js");
    expect(result.owner).toBe("owner");
    expect(result.repo).toBe("repo");
  });

  it("handles URL with query string", () => {
    const result = parseGitHubUrl("https://github.com/owner/repo?tab=readme");
    expect(result.owner).toBe("owner");
    expect(result.repo).toBe("repo");
  });

  it("handles URL with fragment", () => {
    const result = parseGitHubUrl("https://github.com/owner/repo#readme");
    expect(result.owner).toBe("owner");
    expect(result.repo).toBe("repo");
  });

  it("handles http (non-https) URL", () => {
    const result = parseGitHubUrl("http://github.com/owner/repo");
    expect(result.owner).toBe("owner");
    expect(result.repo).toBe("repo");
  });

  it.each([
    ["http://github.com/owner/repo", "https://github.com/owner/repo"],
    ["https://github.com:8443/owner/repo", "https://github.com/owner/repo"],
    ["http://gitlab.com:8080/group/repo", "https://gitlab.com/group/repo"],
    ["http://bitbucket.org/owner/repo", "https://bitbucket.org/owner/repo"],
    [
      "http://dev.azure.com:8080/org/project/_git/repo",
      "https://dev.azure.com/org/project/_git/repo",
    ],
  ])("canonicalizes built-in host %s to its HTTPS endpoint", (input, expected) => {
    expect(parseGitHubUrl(input).url).toBe(expected);
  });

  it("keeps canonical HTTPS for a built-in host even when it is also custom-mapped", () => {
    const result = parseGitHubUrl("http://github.com:8080/owner/repo", {
      customHosts: { "github.com": "github" },
    });
    expect(result.url).toBe("https://github.com/owner/repo");
  });

  it("preserves scheme and port for operator-configured custom hosts", () => {
    expect(
      parseGitHubUrl("http://git.corp.example:8080/owner/repo", {
        customHosts: { "git.corp.example": "github" },
      }).url
    ).toBe("http://git.corp.example:8080/owner/repo");
    expect(
      parseGitHubUrl("https://ado.corp.example:8443/Collection/Project/_git/repo", {
        customHosts: { "ado.corp.example": "azure-devops" },
      }).url
    ).toBe("https://ado.corp.example:8443/Collection/Project/_git/repo");
  });

  it("throws on non-supported host URL with similar structure", () => {
    expect(() => parseGitHubUrl("https://sourcehut.org/owner/repo")).toThrow("Invalid GitHub URL");
  });

  it("sets default branch to main", () => {
    const result = parseGitHubUrl("https://github.com/owner/repo");
    expect(result.branch).toBe("main");
  });

  it("constructs correct fullName", () => {
    const result = parseGitHubUrl("https://github.com/facebook/react");
    expect(result.fullName).toBe("facebook/react");
  });

  it("constructs correct URL format", () => {
    const result = parseGitHubUrl("git@github.com:owner/repo.git");
    expect(result.url).toBe("https://github.com/owner/repo");
  });

  it("parses Azure DevOps URLs with spaces in project and repository names", () => {
    const httpsRepo = parseGitHubUrl("https://dev.azure.com/org/My%20Project/_git/My%20Repo");
    expect(httpsRepo).toMatchObject({
      owner: "org/My Project",
      repo: "My Repo",
      fullName: "org/My Project/My Repo",
      url: "https://dev.azure.com/org/My%20Project/_git/My%20Repo",
      provider: "azure-devops",
      host: "dev.azure.com",
    });

    const shortForm = parseGitHubUrl("https://dev.azure.com/org/_git/My%20Project.git");
    expect(shortForm).toMatchObject({
      owner: "org/My Project",
      repo: "My Project",
      url: "https://dev.azure.com/org/My%20Project/_git/My%20Project",
    });

    const sshRepo = parseGitHubUrl("git@ssh.dev.azure.com:v3/org/My%20Project/My%20Repo");
    expect(sshRepo).toMatchObject({
      owner: "org/My Project",
      repo: "My Repo",
      url: "https://dev.azure.com/org/My%20Project/_git/My%20Repo",
      cloneUrl: "git@ssh.dev.azure.com:v3/org/My%20Project/My%20Repo",
      provider: "azure-devops",
      host: "dev.azure.com",
    });
  });

  it.each([
    "https://dev.azure.com/my%20org/Project/_git/repo",
    "https://dev.azure.com/org/%2E%2E/_git/repo",
    "https://dev.azure.com/org/a%2Fb/_git/repo",
    "https://dev.azure.com/org/a%5Cb/_git/repo",
    "https://dev.azure.com/org/a%3Fb/_git/repo",
    "https://dev.azure.com/org/a%23b/_git/repo",
    "https://dev.azure.com/org/%20Leading/_git/repo",
    "https://dev.azure.com/org/Trailing%20/_git/repo",
    "https://dev.azure.com/org/Bad%0AProj/_git/repo",
    "https://dev.azure.com/org/Bad%ZZProj/_git/repo",
  ])("rejects invalid Azure DevOps URL segment: %s", (badUrl) => {
    expect(() => parseGitHubUrl(badUrl)).toThrow("Invalid GitHub URL");
  });
});

describe("detectFrameworksFromDeps", () => {
  it("detects React from dependencies", () => {
    const frameworks = detectFrameworksFromDeps(["react", "react-dom"]);
    expect(frameworks).toContain("React");
  });

  it("detects Express from dependencies", () => {
    const frameworks = detectFrameworksFromDeps(["express", "cors"]);
    expect(frameworks).toContain("Express");
    expect(frameworks).not.toContain("cors"); // cors is not a framework
  });

  it("detects multiple frameworks", () => {
    const frameworks = detectFrameworksFromDeps(["react", "express", "next"]);
    expect(frameworks).toContain("React");
    expect(frameworks).toContain("Express");
    expect(frameworks).toContain("Next.js");
  });

  it("handles Python frameworks", () => {
    const frameworks = detectFrameworksFromDeps(["flask", "sqlalchemy"]);
    expect(frameworks).toContain("Flask");
  });

  it("handles Go frameworks from go.mod paths", () => {
    const frameworks = detectFrameworksFromDeps(["github.com/gin-gonic/gin"]);
    expect(frameworks).toContain("Gin");
  });

  it("returns empty array for non-framework dependencies", () => {
    const frameworks = detectFrameworksFromDeps(["lodash", "moment", "chalk"]);
    expect(frameworks).toHaveLength(0);
  });

  it("handles empty input", () => {
    const frameworks = detectFrameworksFromDeps([]);
    expect(frameworks).toHaveLength(0);
  });
});

describe("frameworkDependencyNames", () => {
  it("drops a server framework that is only a dev dependency", () => {
    const names = frameworkDependencyNames([], ["express", "ava", "xo"]);
    expect(names).toEqual(["ava", "xo"]);
    expect(detectFrameworksFromDeps(names)).toEqual([]);
  });

  it("keeps a server framework that is also a runtime dependency", () => {
    expect(frameworkDependencyNames(["express"], ["Express", "vitest"])).toEqual([
      "express",
      "Express",
      "vitest",
    ]);
  });

  it("keeps front-end frameworks and Electron listed as dev dependencies", () => {
    const names = frameworkDependencyNames(["lodash"], ["svelte", "electron", "fastify"]);
    expect(detectFrameworksFromDeps(names).sort()).toEqual(["Electron", "Svelte"]);
  });
});

describe("mergeFrameworksFromDeps", () => {
  it("merges new frameworks from dependencies", () => {
    const stack: StackInfo = {
      languages: ["TypeScript"],
      frameworks: ["Next.js"],
      buildSystem: "npm",
      packageManager: "npm",
      hasDocker: false,
      hasCi: true,
    };

    const result = mergeFrameworksFromDeps(stack, ["react", "express"]);
    expect(result.frameworks).toContain("Next.js"); // existing
    expect(result.frameworks).toContain("React");
    expect(result.frameworks).toContain("Express");
  });

  it("does not duplicate existing frameworks", () => {
    const stack: StackInfo = {
      languages: ["TypeScript"],
      frameworks: ["React"],
      buildSystem: "npm",
      packageManager: "npm",
      hasDocker: false,
      hasCi: true,
    };

    const result = mergeFrameworksFromDeps(stack, ["react", "react-dom"]);
    const reactCount = result.frameworks.filter((f) => f === "React").length;
    expect(reactCount).toBe(1);
  });

  it("handles case-insensitive matching for deduplication", () => {
    const stack: StackInfo = {
      languages: ["TypeScript"],
      frameworks: ["REACT"], // uppercase
      buildSystem: "npm",
      packageManager: "npm",
      hasDocker: false,
      hasCi: true,
    };

    const result = mergeFrameworksFromDeps(stack, ["react"]);
    // Should not add React again since REACT already exists
    expect(result.frameworks).toHaveLength(1);
  });
});

describe("scanRepo", () => {
  it("lists the main language first, ignoring sample projects", async () => {
    const repoPath = await mkdtemp(join(tmpdir(), "bootcamp-ingest-languages-"));
    try {
      await mkdir(join(repoPath, "examples"));
      await mkdir(join(repoPath, "app"));
      for (const name of ["a.js", "b.js", "c.js"]) {
        await writeFile(join(repoPath, "examples", name), "export {};\n");
      }
      await writeFile(join(repoPath, "app", "one.py"), "");
      await writeFile(join(repoPath, "app", "two.py"), "");
      await writeFile(join(repoPath, "tool.js"), "");
      const scan = await scanRepo(repoPath, 200);
      expect(scan.stack.languages).toEqual(["Python", "JavaScript"]);
    } finally {
      await rm(repoPath, { recursive: true, force: true });
    }
  });

  it.each(["mts", "cts"])("detects TypeScript from a .%s-only repository", async (ext) => {
    const repoPath = await mkdtemp(join(tmpdir(), "bootcamp-ingest-modules-"));
    try {
      await writeFile(join(repoPath, `index.${ext}`), "export const x = 1;\n");
      const scan = await scanRepo(repoPath, 200);
      expect(scan.stack.languages).toEqual(["TypeScript"]);
      expect(scan.files.map((file) => file.path)).toEqual([`index.${ext}`]);
    } finally {
      await rm(repoPath, { recursive: true, force: true });
    }
  });
  it("skips ignored directories while scanning", async () => {
    const repoPath = await mkdtemp(join(tmpdir(), "bootcamp-ingest-"));
    try {
      await mkdir(join(repoPath, "src"), { recursive: true });
      await mkdir(join(repoPath, "node_modules", "pkg"), { recursive: true });
      await writeFile(join(repoPath, "src", "index.ts"), "export const x = 1;\n", "utf-8");
      await writeFile(
        join(repoPath, "node_modules", "pkg", "index.js"),
        "module.exports = 1;\n",
        "utf-8"
      );

      const scan = await scanRepo(repoPath, 200);
      expect(scan.files.some((f) => f.path.startsWith("node_modules/"))).toBe(false);
      expect(scan.files.some((f) => f.path === "src/index.ts")).toBe(true);
    } finally {
      await rm(repoPath, { recursive: true, force: true });
    }
  });

  it("respects maxFiles when scanning", async () => {
    const repoPath = await mkdtemp(join(tmpdir(), "bootcamp-ingest-limit-"));
    try {
      await mkdir(join(repoPath, "src"), { recursive: true });
      for (let i = 0; i < 6; i++) {
        await writeFile(
          join(repoPath, "src", `file-${i}.ts`),
          `export const value${i} = ${i};\n`,
          "utf-8"
        );
      }

      const scan = await scanRepo(repoPath, 2);
      expect(scan.files.length).toBeLessThanOrEqual(2);
    } finally {
      await rm(repoPath, { recursive: true, force: true });
    }
  });

  it("probes the cap without letting the extra entry affect scan evidence", async () => {
    const root = await mkdtemp(join(tmpdir(), "bootcamp-ingest-truncation-"));
    try {
      await writeFile(join(root, "index.py"), "print(1)\n");
      await writeFile(join(root, "package.json"), JSON.stringify({ name: "sentinel" }));
      const original = await scanRepo(root, 1);
      expect(original.files).toHaveLength(1);
      expect(original.scanTruncated).toBe(true);
      const complete = await scanRepo(root, 2);
      expect(complete.scanTruncated).toBe(false);
      expect(complete.files).toHaveLength(2);
      expect(complete.stack).not.toEqual(original.stack);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("does not take the stack from samples, templates, or fixtures", async () => {
    const root = await mkdtemp(join(tmpdir(), "bootcamp-ingest-samples-"));
    try {
      const write = async (path: string) => {
        await mkdir(join(root, path, ".."), { recursive: true });
        await writeFile(join(root, path), "");
      };
      await writeFile(join(root, "package.json"), JSON.stringify({ name: "tooling" }));
      await write("packages/create-app/template-svelte/svelte.config.js");
      await write("playground/html/vite.config.js");
      await write("test/fixtures/site/next.config.js");
      const samplesOnly = await scanRepo(root, 100);
      expect(samplesOnly.stack.frameworks).toEqual([]);
      expect(samplesOnly.stack.buildSystem).toBe("npm");

      await write("packages/site/svelte.config.js");
      await write("packages/site/vite.config.js");
      const withProject = await scanRepo(root, 100);
      expect(withProject.stack.frameworks).toEqual(["SvelteKit"]);
      expect(withProject.stack.buildSystem).toBe("Vite");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("detects npm workspace monorepos", async () => {
    const repoPath = await mkdtemp(join(tmpdir(), "bootcamp-ingest-monorepo-"));
    try {
      await mkdir(join(repoPath, "packages", "core"), { recursive: true });
      await mkdir(join(repoPath, "apps", "web"), { recursive: true });
      await writeFile(
        join(repoPath, "package.json"),
        JSON.stringify({
          name: "root",
          private: true,
          workspaces: ["packages/*", "apps/*"],
        }),
        "utf-8"
      );
      await writeFile(
        join(repoPath, "packages", "core", "package.json"),
        JSON.stringify({ name: "@acme/core" }),
        "utf-8"
      );
      await writeFile(
        join(repoPath, "apps", "web", "package.json"),
        JSON.stringify({ name: "@acme/web" }),
        "utf-8"
      );

      const scan = await scanRepo(repoPath, 500);
      expect(scan.monorepo?.isMonorepo).toBe(true);
      expect(scan.monorepo?.managers).toContain("npm-workspaces");
      expect(scan.monorepo?.workspacePackages.map((pkg) => pkg.name)).toEqual(
        expect.arrayContaining(["@acme/core", "@acme/web"])
      );
    } finally {
      await rm(repoPath, { recursive: true, force: true });
    }
  });

  it("detects monorepo manager signals", async () => {
    const repoPath = await mkdtemp(join(tmpdir(), "bootcamp-ingest-monorepo-signals-"));
    try {
      await mkdir(join(repoPath, "packages", "shared"), { recursive: true });
      await writeFile(
        join(repoPath, "pnpm-workspace.yaml"),
        "packages:\n  - 'packages/*'\n",
        "utf-8"
      );
      await writeFile(join(repoPath, "lerna.json"), '{ "version": "0.0.0" }\n', "utf-8");
      await writeFile(join(repoPath, "nx.json"), '{ "extends": "nx/presets/npm.json" }\n', "utf-8");
      await writeFile(join(repoPath, "turbo.json"), '{ "pipeline": {} }\n', "utf-8");
      await writeFile(
        join(repoPath, "packages", "shared", "package.json"),
        JSON.stringify({ name: "@acme/shared" }),
        "utf-8"
      );

      const scan = await scanRepo(repoPath, 500);
      expect(scan.monorepo?.managers).toEqual(
        expect.arrayContaining(["pnpm", "lerna", "nx", "turborepo"])
      );
      expect(scan.monorepo?.workspacePackages.some((pkg) => pkg.path === "packages/shared")).toBe(
        true
      );
    } finally {
      await rm(repoPath, { recursive: true, force: true });
    }
  });

  it("skips symlinked entries so they never enter the file set", async () => {
    const repoPath = await mkdtemp(join(tmpdir(), "bootcamp-ingest-symlink-"));
    const outside = await mkdtemp(join(tmpdir(), "bootcamp-outside-"));
    try {
      await mkdir(join(repoPath, "src"), { recursive: true });
      await writeFile(join(repoPath, "src", "index.ts"), "export const x = 1;\n", "utf-8");
      await writeFile(join(outside, "secret.txt"), "TOP SECRET\n", "utf-8");
      // A malicious repo can commit a symlink that points outside the clone.
      // fast-glob still reports it as a file; scanDirectory must drop it.
      await symlink(join(outside, "secret.txt"), join(repoPath, "src", "leak.ts"));

      const scan = await scanRepo(repoPath, 200);
      expect(scan.files.some((f) => f.path === "src/index.ts")).toBe(true);
      expect(scan.files.some((f) => f.path === "src/leak.ts")).toBe(false);
      // And the symlink target's contents never reach the key-source-file map.
      expect([...scan.keySourceFiles.keys()]).not.toContain("src/leak.ts");
    } finally {
      await rm(repoPath, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("drops trees matched by the exclude option", async () => {
    const repoPath = await mkdtemp(join(tmpdir(), "bootcamp-ingest-exclude-"));
    try {
      await mkdir(join(repoPath, "src"), { recursive: true });
      await mkdir(join(repoPath, "generated"), { recursive: true });
      await writeFile(join(repoPath, "src", "index.ts"), "export const x = 1;\n", "utf-8");
      await writeFile(join(repoPath, "generated", "output.ts"), "export const y = 2;\n", "utf-8");

      const scan = await scanRepo(repoPath, 500, { exclude: ["**/generated/**"] });
      expect(scan.files.some((f) => f.path === "src/index.ts")).toBe(true);
      expect(scan.files.some((f) => f.path.startsWith("generated/"))).toBe(false);
    } finally {
      await rm(repoPath, { recursive: true, force: true });
    }
  });

  it("roots the scan at the subdir option", async () => {
    const repoPath = await mkdtemp(join(tmpdir(), "bootcamp-ingest-subdir-"));
    try {
      await mkdir(join(repoPath, "packages", "app"), { recursive: true });
      await mkdir(join(repoPath, "packages", "lib"), { recursive: true });
      await writeFile(
        join(repoPath, "packages", "app", "index.ts"),
        "export const app = 1;\n",
        "utf-8"
      );
      await writeFile(
        join(repoPath, "packages", "lib", "index.ts"),
        "export const lib = 1;\n",
        "utf-8"
      );
      await writeFile(join(repoPath, "README.md"), "# root\n", "utf-8");

      const scan = await scanRepo(repoPath, 500, { subdir: "packages/app" });
      // Paths are relative to the subdir; the sibling package and root files
      // are outside the scan root and never appear.
      expect(scan.files.some((f) => f.path === "index.ts")).toBe(true);
      expect(scan.files.some((f) => f.path.includes("lib"))).toBe(false);
      expect(scan.files.some((f) => f.path === "README.md")).toBe(false);
    } finally {
      await rm(repoPath, { recursive: true, force: true });
    }
  });

  it("rejects a missing scan subdir instead of silently returning an empty scan", async () => {
    const repoPath = await mkdtemp(join(tmpdir(), "bootcamp-ingest-missing-subdir-"));
    try {
      await expect(scanRepo(repoPath, 500, { subdir: "packages/missing" })).rejects.toThrow(
        "Scan subdir does not exist"
      );
    } finally {
      await rm(repoPath, { recursive: true, force: true });
    }
  });

  it("rejects scan scopes that escape the repository root", async () => {
    const repoPath = await mkdtemp(join(tmpdir(), "bootcamp-ingest-unsafe-subdir-"));
    const outside = await mkdtemp(join(tmpdir(), "bootcamp-ingest-unsafe-outside-"));
    try {
      await expect(scanRepo(repoPath, 500, { subdir: "../" })).rejects.toThrow(
        "Scan subdir escapes repository root"
      );
      await expect(scanRepo(repoPath, 500, { subdir: outside })).rejects.toThrow(
        "Scan subdir escapes repository root"
      );
    } finally {
      await rm(repoPath, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("rejects non-positive or non-integer scan limits", async () => {
    const repoPath = await mkdtemp(join(tmpdir(), "bootcamp-ingest-invalid-limit-"));
    try {
      await expect(scanRepo(repoPath, 0)).rejects.toThrow("Invalid maxFiles");
      await expect(scanRepo(repoPath, Number.NaN)).rejects.toThrow("Invalid maxFiles");
      await expect(scanRepo(repoPath, 1.5)).rejects.toThrow("Invalid maxFiles");
    } finally {
      await rm(repoPath, { recursive: true, force: true });
    }
  });

  it("caps key source files at the byte budget while keeping the top-priority file", async () => {
    const repoPath = await mkdtemp(join(tmpdir(), "bootcamp-ingest-budget-"));
    try {
      await mkdir(join(repoPath, "src"), { recursive: true });
      // ~6 KB per file, so the ~100 KB assembly budget spans ~16 files (well
      // past one 8-file read batch). Total (~245 KB) exceeds the 2x read budget,
      // so the early-stop path also triggers.
      const chunk = "const filler = 1;\n".repeat(340); // ~6.1 KB
      await writeFile(
        join(repoPath, "src", "index.ts"),
        `export const entry = 0;\n${chunk}`,
        "utf-8"
      );
      for (let i = 0; i < 40; i++) {
        await writeFile(
          join(repoPath, "src", `mod-${i}.ts`),
          `export const m${i} = ${i};\n${chunk}`,
          "utf-8"
        );
      }

      const scan = await scanRepo(repoPath, 500);
      const totalBytes = [...scan.keySourceFiles.values()].reduce((sum, c) => sum + c.length, 0);
      // The budget is actually filled (guards against the early-stop reading too
      // few files) but not wildly exceeded (assembly stops near ~100 KB).
      expect(totalBytes).toBeGreaterThanOrEqual(90_000);
      expect(totalBytes).toBeLessThanOrEqual(110_000);
      // Enough files to span multiple read batches, but not the whole tree.
      expect(scan.keySourceFiles.size).toBeGreaterThanOrEqual(10);
      expect(scan.keySourceFiles.size).toBeLessThan(41);
      // The highest-priority entry file is retained despite the early-stop.
      expect(scan.keySourceFiles.has("src/index.ts")).toBe(true);
    } finally {
      await rm(repoPath, { recursive: true, force: true });
    }
  });
});

describe("readRepoFile symlink hardening", () => {
  it("reads a normal file inside the repo", async () => {
    const repoPath = await mkdtemp(join(tmpdir(), "bootcamp-readrepo-"));
    try {
      await writeFile(join(repoPath, "hello.txt"), "hi\n", "utf-8");
      expect(await readRepoFile(repoPath, "hello.txt")).toBe("hi\n");
    } finally {
      await rm(repoPath, { recursive: true, force: true });
    }
  });

  it("refuses to follow a symlink whose real target escapes the repo", async () => {
    const repoPath = await mkdtemp(join(tmpdir(), "bootcamp-readrepo-symlink-"));
    const outside = await mkdtemp(join(tmpdir(), "bootcamp-readrepo-outside-"));
    try {
      await writeFile(join(outside, "secret.txt"), "TOP SECRET\n", "utf-8");
      // Lexically "secret.txt" is inside repoPath, but its real target is not:
      // the lexical traversal guard passes, so only the realpath check catches it.
      await symlink(join(outside, "secret.txt"), join(repoPath, "secret.txt"));
      await expect(readRepoFile(repoPath, "secret.txt")).rejects.toThrow(
        "Path escapes repository root"
      );
    } finally {
      await rm(repoPath, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("still allows a symlink that resolves to a file inside the repo", async () => {
    const repoPath = await mkdtemp(join(tmpdir(), "bootcamp-readrepo-inlink-"));
    try {
      await mkdir(join(repoPath, "docs"), { recursive: true });
      await writeFile(join(repoPath, "docs", "real.txt"), "inside\n", "utf-8");
      await symlink(join(repoPath, "docs", "real.txt"), join(repoPath, "link.txt"));
      expect(await readRepoFile(repoPath, "link.txt")).toBe("inside\n");
    } finally {
      await rm(repoPath, { recursive: true, force: true });
    }
  });
});

describe("local git cache-key helpers", () => {
  const execFileAsync = promisify(execFile);

  it("reports clean vs dirty working tree and yields a HEAD sha", async () => {
    const repo = await mkdtemp(join(tmpdir(), "bootcamp-gitkey-"));
    try {
      const git = (args: string[]) => execFileAsync("git", args, { cwd: repo });
      await git(["init", "-q"]);
      await git(["config", "user.email", "t@e.st"]);
      await git(["config", "user.name", "Test"]);
      await writeFile(join(repo, "a.txt"), "1\n", "utf-8");
      await git(["add", "."]);
      await git(["commit", "-q", "-m", "init"]);
      // Clean right after commit -> cache may key on the SHA.
      expect(await isWorkingTreeDirty(repo)).toBe(false);
      expect(await getHeadCommitSha(repo)).toMatch(/^[0-9a-f]{40}$/);
      // An uncommitted edit must read as dirty so the analysis cache is disabled
      // (HEAD no longer reflects the working-tree content that gets analyzed).
      await writeFile(join(repo, "a.txt"), "2\n", "utf-8");
      expect(await isWorkingTreeDirty(repo)).toBe(true);
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });

  it("treats a non-git directory as dirty (fail-safe) with no sha", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bootcamp-nogit-"));
    try {
      expect(await isWorkingTreeDirty(dir)).toBe(true);
      expect(await getHeadCommitSha(dir)).toBe("");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
