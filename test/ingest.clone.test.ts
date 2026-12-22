import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";

const { mockExecFile, mockRm } = vi.hoisted(() => ({
  mockExecFile: vi.fn(),
  mockRm: vi.fn(),
}));

vi.mock("child_process", () => ({
  execFile: mockExecFile,
}));

vi.mock("fs/promises", async () => {
  const actual = await vi.importActual<typeof import("fs/promises")>("fs/promises");
  return {
    ...actual,
    rm: mockRm,
  };
});

import { cloneRepo, parseGitHubUrl, parseHostProviderSpecs } from "../src/ingest.js";
import type { RepoInfo } from "../src/types.js";

let targetDir: string;

beforeEach(async () => {
  targetDir = await mkdtemp(join(tmpdir(), "bootcamp-clone-test-"));
});

afterEach(async () => {
  const actual = await vi.importActual<typeof import("fs/promises")>("fs/promises");
  await actual.rm(targetDir, { recursive: true, force: true });
});

function makeRepoInfo(overrides: Partial<RepoInfo> = {}): RepoInfo {
  return {
    owner: "owner",
    repo: "repo",
    url: "https://github.com/owner/repo",
    branch: "main",
    fullName: "owner/repo",
    ...overrides,
  };
}

function invokeExecCallback(
  optsOrCb: unknown,
  maybeCb: unknown,
  error: Error | null,
  result: { stdout: string; stderr: string } = { stdout: "", stderr: "" }
): void {
  const callback =
    typeof maybeCb === "function" ? maybeCb : typeof optsOrCb === "function" ? optsOrCb : undefined;
  if (typeof callback === "function") {
    callback(error, result);
  }
}

describe("cloneRepo error boundaries", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRm.mockResolvedValue(undefined);
  });

  it("returns timeout-specific clone errors", async () => {
    const timeoutError = Object.assign(new Error("Command timed out"), {
      code: "ETIMEDOUT",
      killed: true,
    });
    mockExecFile.mockImplementation(
      (_cmd: unknown, _args: unknown, optsOrCb: unknown, maybeCb?: unknown) => {
        invokeExecCallback(optsOrCb, maybeCb, timeoutError);
        return {} as never;
      }
    );

    await expect(cloneRepo(makeRepoInfo(), targetDir)).rejects.toThrow(
      "Failed to clone repository: git clone timed out after 120s"
    );
  });

  it("includes stderr details for git clone command failures", async () => {
    const cloneError = Object.assign(new Error("clone failed"), {
      code: 128,
      stderr: "fatal: repository 'owner/repo.git' not found\n",
    });
    mockExecFile.mockImplementation(
      (_cmd: unknown, _args: unknown, optsOrCb: unknown, maybeCb?: unknown) => {
        invokeExecCallback(optsOrCb, maybeCb, cloneError);
        return {} as never;
      }
    );

    await expect(cloneRepo(makeRepoInfo(), targetDir)).rejects.toThrow(
      "Failed to clone repository: git clone exited with code 128: fatal: repository 'owner/repo.git' not found"
    );
  });

  it("reports git's reason instead of its progress line", async () => {
    const cloneError = Object.assign(new Error("clone failed"), {
      code: 128,
      stderr:
        "Cloning into '/tmp/owner__repo-abc'...\nwarning: Could not find remote branch nope to clone.\nfatal: Remote branch nope not found in upstream origin\n",
    });
    mockExecFile.mockImplementation(
      (_cmd: unknown, _args: unknown, optsOrCb: unknown, maybeCb?: unknown) => {
        invokeExecCallback(optsOrCb, maybeCb, cloneError);
        return {} as never;
      }
    );

    await expect(cloneRepo(makeRepoInfo(), targetDir)).rejects.toThrow(
      /^Failed to clone repository: git clone exited with code 128: fatal: Remote branch nope not found in upstream origin$/
    );
  });

  it("suggests --auth when the host asks for a sign-in, unless it was given", async () => {
    const cloneError = Object.assign(new Error("clone failed"), {
      code: 128,
      stderr:
        "Cloning into '/tmp/owner__repo-abc'...\nfatal: could not read Username for 'https://github.com': terminal prompts disabled\n",
    });
    mockExecFile.mockImplementation(
      (_cmd: unknown, _args: unknown, optsOrCb: unknown, maybeCb?: unknown) => {
        invokeExecCallback(optsOrCb, maybeCb, cloneError);
        return {} as never;
      }
    );

    await expect(cloneRepo(makeRepoInfo(), targetDir)).rejects.toThrow(
      "Check the repository address; if it is private, add --auth"
    );
    await expect(
      cloneRepo(makeRepoInfo(), targetDir, undefined, false, { allowAuth: true })
    ).rejects.not.toThrow("add --auth");
  });

  it("uses metadata-specific boundary when post-clone git reads fail", async () => {
    const metadataError = new Error("rev-parse failed");
    mockExecFile
      .mockImplementationOnce(
        (_cmd: unknown, _args: unknown, optsOrCb: unknown, maybeCb?: unknown) => {
          invokeExecCallback(optsOrCb, maybeCb, null, { stdout: "", stderr: "" });
          return {} as never;
        }
      )
      .mockImplementationOnce(
        (_cmd: unknown, _args: unknown, optsOrCb: unknown, maybeCb?: unknown) => {
          invokeExecCallback(optsOrCb, maybeCb, metadataError);
          return {} as never;
        }
      );

    await expect(cloneRepo(makeRepoInfo(), targetDir)).rejects.toThrow(
      "Failed to read cloned repository metadata: rev-parse failed"
    );
  });
});

describe("cloneRepo hardening", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRm.mockResolvedValue(undefined);
  });

  it("hardens the clone env with Git-compatible null config paths", async () => {
    const calls: { args: string[]; opts: Record<string, unknown> | undefined }[] = [];
    mockExecFile.mockImplementation(
      (_cmd: unknown, args: unknown, optsOrCb: unknown, maybeCb?: unknown) => {
        const opts =
          typeof optsOrCb === "object" && optsOrCb !== null
            ? (optsOrCb as Record<string, unknown>)
            : undefined;
        calls.push({ args: args as string[], opts });
        invokeExecCallback(optsOrCb, maybeCb, null, { stdout: "main\n", stderr: "" });
        return {} as never;
      }
    );

    await cloneRepo(makeRepoInfo(), targetDir);

    const cloneCall = calls[0];
    // `-c protocol.file.allow=user` is a global option, so it must precede the
    // `clone` subcommand.
    expect(cloneCall.args).toContain("-c");
    expect(cloneCall.args).toContain("protocol.file.allow=user");
    expect(cloneCall.args.indexOf("-c")).toBeLessThan(cloneCall.args.indexOf("clone"));

    const env = (cloneCall.opts?.env ?? {}) as Record<string, string | undefined>;
    expect(env.GIT_TERMINAL_PROMPT).toBe("0");
    expect(env.GIT_ASKPASS).toBe("echo");
    expect(env.GIT_CONFIG_GLOBAL).toBe("/dev/null");
    expect(env.GIT_CONFIG_SYSTEM).toBe("/dev/null");
    // The ambient environment is preserved (env is spread from process.env).
    expect(env.PATH).toBe(process.env.PATH);
  });

  it("threads the requested branch into the clone and records the resulting branch", async () => {
    const calls: string[][] = [];
    mockExecFile.mockImplementation(
      (_cmd: unknown, args: unknown, optsOrCb: unknown, maybeCb?: unknown) => {
        calls.push(args as string[]);
        // The clone is call[0]; the follow-up `git rev-parse` reads feed
        // repoInfo.branch / repoInfo.commitSha. Report "feature" as HEAD.
        invokeExecCallback(optsOrCb, maybeCb, null, { stdout: "feature\n", stderr: "" });
        return {} as never;
      }
    );

    const repoInfo = makeRepoInfo();
    await cloneRepo(repoInfo, targetDir, "feature", true);

    const cloneArgs = calls[0];
    expect(cloneArgs).toContain("--branch");
    expect(cloneArgs[cloneArgs.indexOf("--branch") + 1]).toBe("feature");
    // fullClone=true keeps full history — no shallow --depth / blob filter.
    expect(cloneArgs).not.toContain("--depth");
    expect(cloneArgs).not.toContain("--filter=blob:none");
    // repoInfo.branch is updated from `git rev-parse --abbrev-ref HEAD`.
    expect(repoInfo.branch).toBe("feature");
  });

  it("uses an isolated clone destination for concurrent clones of the same repository", async () => {
    const cloneDestinations: string[] = [];
    mockExecFile.mockImplementation(
      (_cmd: unknown, args: unknown, optsOrCb: unknown, maybeCb?: unknown) => {
        const cloneArgs = args as string[];
        if (cloneArgs.includes("clone")) {
          cloneDestinations.push(cloneArgs[cloneArgs.length - 1]);
        }
        invokeExecCallback(optsOrCb, maybeCb, null, { stdout: "main\n", stderr: "" });
        return {} as never;
      }
    );

    const [first, second] = await Promise.all([
      cloneRepo(makeRepoInfo(), targetDir),
      cloneRepo(makeRepoInfo(), targetDir),
    ]);

    expect(first).not.toBe(second);
    expect(new Set(cloneDestinations).size).toBe(2);
  });

  it("does not append .git to local file URLs", async () => {
    const cloneCalls: string[][] = [];
    mockExecFile.mockImplementation(
      (_cmd: unknown, args: unknown, optsOrCb: unknown, maybeCb?: unknown) => {
        const argsList = args as string[];
        if (argsList.includes("clone")) cloneCalls.push(argsList);
        invokeExecCallback(optsOrCb, maybeCb, null, { stdout: "main\n", stderr: "" });
        return {} as never;
      }
    );

    const repoInfo = makeRepoInfo({
      url: "file:///tmp/source-repo",
    });
    await cloneRepo(repoInfo, targetDir);
    expect(cloneCalls[0]).toContain("file:///tmp/source-repo");
    expect(cloneCalls[0]).not.toContain("file:///tmp/source-repo.git");
  });

  it("clones built-in hosts over canonical HTTPS even when given an http: URL with a port", async () => {
    const capturedCalls: Array<{ args: string[]; env: Record<string, string | undefined> }> = [];
    mockExecFile.mockImplementation(
      (_cmd: unknown, args: unknown, optsOrCb: unknown, maybeCb?: unknown) => {
        const argsList = args as string[];
        if (argsList.includes("clone")) {
          const env = (optsOrCb as { env?: Record<string, string | undefined> })?.env ?? {};
          capturedCalls.push({ args: argsList, env });
        }
        invokeExecCallback(optsOrCb, maybeCb, null, { stdout: "main\n", stderr: "" });
        return {} as never;
      }
    );
    vi.stubEnv("GITHUB_TOKEN", "ghp_secret_test_token");
    vi.stubEnv("GIT_CONFIG_COUNT", "0");
    try {
      const info = parseGitHubUrl("http://github.com:8080/acme/private-repo");
      await cloneRepo(info, targetDir, undefined, false, { allowAuth: true });
      expect(capturedCalls[0].args).toContain("https://github.com/acme/private-repo.git");
      expect(capturedCalls[0].args.join(" ")).not.toContain("http://");
      expect(capturedCalls[0].args.join(" ")).not.toContain(":8080");
      expect(capturedCalls[0].env.GIT_CONFIG_KEY_0).toBe("http.https://github.com/.extraheader");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("supports opt-in allowAuth via host-scoped env config without leaking credentials to argv or foreign hosts", async () => {
    const capturedCalls: Array<{ args: string[]; env: Record<string, string | undefined> }> = [];
    mockExecFile.mockImplementation(
      (_cmd: unknown, args: unknown, optsOrCb: unknown, maybeCb?: unknown) => {
        const argsList = args as string[];
        if (argsList.includes("clone")) {
          const env = (optsOrCb as { env?: Record<string, string | undefined> })?.env ?? {};
          capturedCalls.push({ args: argsList, env });
        }
        invokeExecCallback(optsOrCb, maybeCb, null, { stdout: "main\n", stderr: "" });
        return {} as never;
      }
    );

    const fixedEnvKeys = [
      "GITHUB_TOKEN",
      "GH_TOKEN",
      "GH_ENTERPRISE_TOKEN",
      "GITHUB_ENTERPRISE_TOKEN",
      "GITLAB_TOKEN",
      "GITLAB_HOST",
      "GH_HOST",
      "AZURE_DEVOPS_EXT_GIT_PAT",
      "SYSTEM_ACCESSTOKEN",
      "GIT_CONFIG_COUNT",
      "GIT_CONFIG_KEY_0",
      "GIT_CONFIG_VALUE_0",
      "GIT_CONFIG_KEY_1",
      "GIT_CONFIG_VALUE_1",
    ];
    const ambientGitConfigKeys = Object.keys(process.env).filter((key) =>
      key.startsWith("GIT_CONFIG_")
    );
    const envKeys = Array.from(new Set([...fixedEnvKeys, ...ambientGitConfigKeys]));
    const savedEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
    for (const key of envKeys) delete process.env[key];

    try {
      process.env.GITHUB_TOKEN = "ghp_secret_test_token";
      process.env.GITLAB_TOKEN = "glpat_secret_test_token";
      process.env.AZURE_DEVOPS_EXT_GIT_PAT = "ado_secret_test_pat";
      process.env.GIT_CONFIG_COUNT = "1";
      process.env.GIT_CONFIG_KEY_0 = "core.longpaths";
      process.env.GIT_CONFIG_VALUE_0 = "true";

      // 0: SSH clone preserves SSH URL, uses operator config, and does not inject HTTP headers.
      const sshInfo = parseGitHubUrl("git@git.corp.example:acme/private-repo.git", {
        customHosts: parseHostProviderSpecs(["git.corp.example=github"]),
      });
      await cloneRepo(sshInfo, targetDir, undefined, false, { allowAuth: true });
      expect(capturedCalls[0].args).toContain("git@git.corp.example:acme/private-repo.git");
      expect(capturedCalls[0].env.GIT_CONFIG_GLOBAL).toBeUndefined();
      expect(capturedCalls[0].env.GIT_CONFIG_COUNT).toBe("1");
      expect(capturedCalls[0].env.GIT_TERMINAL_PROMPT).toBe("0");

      // 1: Canonical github.com injects GITHUB_TOKEN via GIT_CONFIG_* env, preserving existing entries, never in argv.
      const githubInfo = parseGitHubUrl("https://github.com/acme/private-repo");
      await cloneRepo(githubInfo, targetDir, undefined, false, { allowAuth: true });
      const ghExpected = `Authorization: Basic ${Buffer.from("x-access-token:ghp_secret_test_token", "utf8").toString("base64")}`;
      expect(capturedCalls[1].args.join(" ")).not.toContain("extraheader");
      expect(capturedCalls[1].args.join(" ")).not.toContain("ghp_secret_test_token");
      expect(capturedCalls[1].args.join(" ")).not.toContain(
        Buffer.from("x-access-token:ghp_secret_test_token", "utf8").toString("base64")
      );
      expect(capturedCalls[1].env.GIT_CONFIG_COUNT).toBe("2");
      expect(capturedCalls[1].env.GIT_CONFIG_KEY_0).toBe("core.longpaths");
      expect(capturedCalls[1].env.GIT_CONFIG_VALUE_0).toBe("true");
      expect(capturedCalls[1].env.GIT_CONFIG_KEY_1).toBe("http.https://github.com/.extraheader");
      expect(capturedCalls[1].env.GIT_CONFIG_VALUE_1).toBe(ghExpected);
      expect(capturedCalls[1].env.GIT_CONFIG_GLOBAL).toBeUndefined();

      // 2: Custom GitHub host does NOT receive github.com GITHUB_TOKEN when no enterprise token is set.
      const ghesInfo = parseGitHubUrl("https://git.corp.example/acme/private-repo", {
        customHosts: { "git.corp.example": "github" },
      });
      await cloneRepo(ghesInfo, targetDir, undefined, false, { allowAuth: true });
      expect(capturedCalls[2].args.join(" ")).not.toContain("extraheader");
      expect(capturedCalls[2].env.GIT_CONFIG_COUNT).toBe("1");
      expect(capturedCalls[2].env.GIT_CONFIG_KEY_1).toBeUndefined();

      // 3: GH_ENTERPRISE_TOKEN alone is not bound to a host, so custom GitHub hosts get nothing.
      process.env.GH_ENTERPRISE_TOKEN = "ghe_enterprise_token";
      await cloneRepo(ghesInfo, targetDir, undefined, false, { allowAuth: true });
      expect(capturedCalls[3].env.GIT_CONFIG_COUNT).toBe("1");
      expect(capturedCalls[3].env.GIT_CONFIG_KEY_1).toBeUndefined();

      // 4: With GH_HOST naming the custom host, the enterprise token is sent there, scoped to its origin.
      process.env.GH_HOST = "https://git.corp.example/";
      await cloneRepo(ghesInfo, targetDir, undefined, false, { allowAuth: true });
      expect(capturedCalls[4].env.GIT_CONFIG_COUNT).toBe("2");
      expect(capturedCalls[4].env.GIT_CONFIG_KEY_1).toBe(
        "http.https://git.corp.example/.extraheader"
      );
      expect(capturedCalls[4].env.GIT_CONFIG_VALUE_1).toBe(
        `Authorization: Basic ${Buffer.from("x-access-token:ghe_enterprise_token", "utf8").toString("base64")}`
      );

      // 5: A different custom GitHub host never receives the token bound to GH_HOST.
      const otherGhes = parseGitHubUrl("https://other.corp.example/acme/private-repo", {
        customHosts: { "git.corp.example": "github", "other.corp.example": "github" },
      });
      await cloneRepo(otherGhes, targetDir, undefined, false, { allowAuth: true });
      expect(capturedCalls[5].env.GIT_CONFIG_COUNT).toBe("1");
      expect(capturedCalls[5].env.GIT_CONFIG_KEY_1).toBeUndefined();

      // 6 & 7: Custom GitLab host only receives GITLAB_TOKEN when matching GITLAB_HOST.
      const customGitLab = parseGitHubUrl("https://gitlab.corp.example/team/repo", {
        customHosts: { "gitlab.corp.example": "gitlab" },
      });
      await cloneRepo(customGitLab, targetDir, undefined, false, { allowAuth: true });
      expect(capturedCalls[6].env.GIT_CONFIG_COUNT).toBe("1");
      expect(capturedCalls[6].env.GIT_CONFIG_KEY_1).toBeUndefined();

      process.env.GITLAB_HOST = "https://gitlab.corp.example/";
      await cloneRepo(customGitLab, targetDir, undefined, false, { allowAuth: true });
      expect(capturedCalls[7].env.GIT_CONFIG_COUNT).toBe("2");
      expect(capturedCalls[7].env.GIT_CONFIG_KEY_1).toBe(
        "http.https://gitlab.corp.example/.extraheader"
      );
      expect(capturedCalls[7].env.GIT_CONFIG_VALUE_1).toBe(
        `Authorization: Basic ${Buffer.from("oauth2:glpat_secret_test_token", "utf8").toString("base64")}`
      );

      // 8 & 9: Azure DevOps token is scoped to dev.azure.com, and spaced project/repo names keep encoded URLs.
      const adoInfo = parseGitHubUrl(
        "https://dev.azure.com/fabrikam/My%20Project/_git/My%20Inventory"
      );
      expect(adoInfo).toMatchObject({
        owner: "fabrikam/My Project",
        repo: "My Inventory",
        fullName: "fabrikam/My Project/My Inventory",
        url: "https://dev.azure.com/fabrikam/My%20Project/_git/My%20Inventory",
        provider: "azure-devops",
        host: "dev.azure.com",
      });
      await cloneRepo(adoInfo, targetDir);
      expect(capturedCalls[8].args).toContain(
        "https://dev.azure.com/fabrikam/My%20Project/_git/My%20Inventory"
      );
      expect(capturedCalls[8].env.GIT_CONFIG_GLOBAL).toBe("/dev/null");
      expect(capturedCalls[8].env.GIT_CONFIG_KEY_1).toBeUndefined();

      await cloneRepo(adoInfo, targetDir, undefined, false, { allowAuth: true });
      expect(capturedCalls[9].env.GIT_CONFIG_KEY_1).toBe("http.https://dev.azure.com/.extraheader");
      expect(capturedCalls[9].env.GIT_CONFIG_VALUE_1).toBe(
        `Authorization: Basic ${Buffer.from(":ado_secret_test_pat", "utf8").toString("base64")}`
      );

      // 10 & 11: Custom hosts mapped as Azure DevOps never receive the cloud PAT or the
      // pipeline SYSTEM_ACCESSTOKEN; they rely on the operator's credential helpers/SSH.
      const customAdo = parseGitHubUrl("https://ado.corp.example/fabrikam/Northwind/_git/app", {
        customHosts: { "ado.corp.example": "azure-devops" },
      });
      await cloneRepo(customAdo, targetDir, undefined, false, { allowAuth: true });
      expect(capturedCalls[10].env.GIT_CONFIG_COUNT).toBe("1");
      expect(capturedCalls[10].env.GIT_CONFIG_KEY_1).toBeUndefined();
      expect(capturedCalls[10].env.GIT_CONFIG_GLOBAL).toBeUndefined();

      delete process.env.AZURE_DEVOPS_EXT_GIT_PAT;
      process.env.SYSTEM_ACCESSTOKEN = "pipeline_secret_token";
      await cloneRepo(customAdo, targetDir, undefined, false, { allowAuth: true });
      expect(capturedCalls[11].env.GIT_CONFIG_COUNT).toBe("1");
      expect(capturedCalls[11].env.GIT_CONFIG_KEY_1).toBeUndefined();
      expect(JSON.stringify(capturedCalls[11].env)).not.toContain(
        Buffer.from(":pipeline_secret_token", "utf8").toString("base64")
      );

      // 12: The pipeline token still authenticates the canonical dev.azure.com endpoint.
      await cloneRepo(adoInfo, targetDir, undefined, false, { allowAuth: true });
      expect(capturedCalls[12].env.GIT_CONFIG_VALUE_1).toBe(
        `Authorization: Basic ${Buffer.from(":pipeline_secret_token", "utf8").toString("base64")}`
      );
    } finally {
      for (const key of envKeys) {
        if (savedEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[key];
      }
    }
  });
});
