/**
 * Repo Ingestion Module
 * Handles cloning repos and scanning files
 */

import { execFile } from "child_process";
import { promisify } from "util";
import { createHash } from "crypto";
import { mkdir, readFile, rm, realpath, mkdtemp } from "fs/promises";
import { join, basename, resolve, relative, isAbsolute, dirname } from "path";
import type {
  RepoInfo,
  FileInfo,
  StackInfo,
  CIWorkflow,
  ScanResult,
  MonorepoInfo,
  MonorepoManager,
  RepoProvider,
} from "./types.js";
import { SKIP_DIRS, isPathInsideDir } from "./utils.js";
import { readContainedFile } from "./fs-safe.js";
import { discoverTasks, toCommands } from "./tasks.js";
import { resolveScopedPackageManager } from "./scoped-package-manager.js";
import { walkRepositoryFiles } from "./scan-walk.js";
import { resolveScanRoot } from "./services/scan-scope.js";
import frameworkMaps from "./data/framework-maps.json" with { type: "json" };
import "./program-lookup.js";

const execFileAsync = promisify(execFile);
const REPO_SEGMENT_PATTERN = /^[A-Za-z0-9._-]+$/;
const CUSTOM_HOST_PATTERN = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/;
const VALID_REPO_PROVIDERS: readonly RepoProvider[] = [
  "github",
  "gitlab",
  "bitbucket",
  "azure-devops",
];
const SUPPORTED_REPOSITORY_HOSTS: Record<string, RepoProvider> = {
  "github.com": "github",
  "gitlab.com": "gitlab",
  "bitbucket.org": "bitbucket",
  "dev.azure.com": "azure-devops",
};

/** Options for parsing repository URLs with optional self-hosted Git providers. */
export interface ParseRepoUrlOptions {
  customHosts?: Record<string, RepoProvider>;
}

/** Options controlling Git clone authentication behavior. */
export interface CloneRepoOptions {
  /**
   * Allow Git credential helpers, SSH URLs, and provider auth tokens from the
   * environment. Always kept false in the web demo; opt-in only via CLI `--auth`.
   */
  allowAuth?: boolean;
}

/** Parse a CLI `--host-provider <host=provider>` specification. */
export function parseHostProviderSpec(spec: string): [string, RepoProvider] {
  const eq = spec.indexOf("=");
  if (eq <= 0 || eq === spec.length - 1) {
    throw new Error(
      `Invalid --host-provider value: ${JSON.stringify(spec)}. Expected <hostname>=<provider> (e.g. git.example.com=github).`
    );
  }
  const host = spec.slice(0, eq).trim().toLowerCase();
  const provider = spec
    .slice(eq + 1)
    .trim()
    .toLowerCase() as RepoProvider;
  if (!CUSTOM_HOST_PATTERN.test(host) || host.includes("..")) {
    throw new Error(`Invalid repository hostname in --host-provider: ${JSON.stringify(host)}`);
  }
  if (!VALID_REPO_PROVIDERS.includes(provider)) {
    throw new Error(
      `Unsupported provider ${JSON.stringify(provider)} in --host-provider. Use: ${VALID_REPO_PROVIDERS.join(", ")}.`
    );
  }
  return [host, provider];
}

/** Parse repeatable `--host-provider` specs into a normalized host map. */
export function parseHostProviderSpecs(specs?: string[]): Record<string, RepoProvider> | undefined {
  if (!specs || specs.length === 0) return undefined;
  const result: Record<string, RepoProvider> = {};
  for (const spec of specs) {
    const [host, provider] = parseHostProviderSpec(spec);
    result[host] = provider;
  }
  return result;
}

function buildHostRegistry(
  customHosts?: Record<string, RepoProvider>
): Record<string, RepoProvider> {
  if (!customHosts) return SUPPORTED_REPOSITORY_HOSTS;
  const merged: Record<string, RepoProvider> = { ...SUPPORTED_REPOSITORY_HOSTS };
  for (const [rawHost, rawProvider] of Object.entries(customHosts)) {
    const host = rawHost.trim().toLowerCase();
    const provider = String(rawProvider).trim().toLowerCase() as RepoProvider;
    if (!CUSTOM_HOST_PATTERN.test(host) || host.includes("..")) {
      throw new Error(`Invalid custom repository host: ${JSON.stringify(rawHost)}`);
    }
    if (!VALID_REPO_PROVIDERS.includes(provider)) {
      throw new Error(`Unsupported provider for host ${JSON.stringify(host)}: ${rawProvider}`);
    }
    merged[host] = provider;
  }
  return merged;
}

function isValidAzureDevOpsName(segment: string): boolean {
  if (!segment || segment === "." || segment === ".." || segment !== segment.trim()) {
    return false;
  }
  for (let i = 0; i < segment.length; i++) {
    const code = segment.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) {
      return false;
    }
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = segment.charCodeAt(++i);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return !/[/\\?#]|[^\S ]/.test(segment);
}

function buildAzureDevOpsSegments(
  rawOrg: string,
  rawProject: string | undefined,
  rawRepo: string
): {
  owner: string;
  repo: string;
  urlPath: string;
} {
  const org = decodeURIComponent(rawOrg.trim());
  const repo = decodeURIComponent(rawRepo.trim()).replace(/\.git$/, "");
  const project = rawProject !== undefined ? decodeURIComponent(rawProject.trim()) : repo;

  if (!org || org === "." || org === ".." || !REPO_SEGMENT_PATTERN.test(org)) {
    throw new Error(`Invalid Azure DevOps repository segment: ${org || "(empty)"}`);
  }
  for (const seg of [project, repo]) {
    if (!isValidAzureDevOpsName(seg)) {
      throw new Error(`Invalid Azure DevOps repository segment: ${seg || "(empty)"}`);
    }
  }
  return {
    owner: `${org}/${project}`,
    repo,
    urlPath: `${encodeURIComponent(org)}/${encodeURIComponent(project)}/_git/${encodeURIComponent(repo)}`,
  };
}

function parseAzureDevOpsSegments(allSegments: string[]): {
  owner: string;
  repo: string;
  urlPath: string;
} {
  const gitIdx = allSegments.indexOf("_git");
  if (gitIdx >= 1 && allSegments.length > gitIdx + 1) {
    const prefix = allSegments.slice(0, gitIdx);
    if (prefix.length >= 3) {
      const decodedPrefix = prefix.map((segment) => decodeURIComponent(segment.trim()));
      const repo = decodeURIComponent(allSegments[gitIdx + 1].trim()).replace(/\.git$/, "");
      if (decodedPrefix.some((segment) => !isValidAzureDevOpsName(segment))) {
        throw new Error("Invalid Azure DevOps collection/project path.");
      }
      if (!isValidAzureDevOpsName(repo)) {
        throw new Error(`Invalid Azure DevOps repository segment: ${repo || "(empty)"}`);
      }
      return {
        owner: decodedPrefix.join("/"),
        repo,
        urlPath: `${decodedPrefix.map(encodeURIComponent).join("/")}/_git/${encodeURIComponent(repo)}`,
      };
    }
    return buildAzureDevOpsSegments(
      allSegments[0],
      gitIdx >= 2 ? allSegments[1] : undefined,
      allSegments[gitIdx + 1]
    );
  }
  // SSH v3 form: v3/{org}/{project}/{repo}
  if (allSegments[0] === "v3" && allSegments.length >= 4) {
    return buildAzureDevOpsSegments(allSegments[1], allSegments[2], allSegments[3]);
  }
  throw new Error(
    "Azure DevOps URL must include organization, project, and /_git/<repo> (or ssh v3/<org>/<project>/<repo>)"
  );
}

function isSafeBranchName(branch: string): boolean {
  return (
    /^[A-Za-z0-9._/-]+$/.test(branch) &&
    !branch.startsWith("-") &&
    !branch.includes("..") &&
    !branch.includes("@{") &&
    !branch.endsWith(".lock") &&
    !branch.includes("\\")
  );
}

function parseSegmentsForOwnerRepo(
  provider: RepoProvider,
  allSegments: string[]
): { owner: string; repo: string } {
  let segments = allSegments;

  if (provider === "gitlab") {
    const markerIndex = segments.findIndex(
      (segment, index) =>
        index >= 2 && (segment === "-" || segment === "tree" || segment === "blob")
    );
    if (markerIndex > 0) {
      segments = segments.slice(0, markerIndex);
    }
  } else {
    segments = segments.slice(0, 2);
  }

  if (segments.length < 2) {
    throw new Error("Repository URL must include owner and repository name");
  }

  const ownerSegments = segments.slice(0, -1).map((segment) => decodeURIComponent(segment.trim()));
  const repoSegment = decodeURIComponent(segments[segments.length - 1].trim()).replace(
    /\.git$/,
    ""
  );

  if (!repoSegment) {
    throw new Error("Repository name is missing");
  }

  for (const segment of [...ownerSegments, repoSegment]) {
    if (!segment || segment === "." || segment === ".." || !REPO_SEGMENT_PATTERN.test(segment)) {
      throw new Error(`Invalid repository segment: ${segment || "(empty)"}`);
    }
  }

  return {
    owner: ownerSegments.join("/"),
    repo: repoSegment,
  };
}

function parseSshRepositoryUrl(url: string): { host: string; pathSegments: string[] } | null {
  const sshMatch = url.match(/^(?:ssh:\/\/)?git@([^:/]+)[:/]([^?#]+?)(?:\.git)?\/?$/i);
  if (!sshMatch) {
    return null;
  }

  const host = sshMatch[1].toLowerCase();
  const pathSegments = sshMatch[2]
    .split("/")
    .map((segment) => segment.trim())
    .filter(Boolean);

  return { host, pathSegments };
}

/**
 * Parse a repository URL (GitHub, GitLab, Bitbucket, Azure DevOps, or a
 * configured self-hosted host) into owner/repo components.
 */
export function parseGitHubUrl(url: string, options?: ParseRepoUrlOptions): RepoInfo {
  const trimmedUrl = url?.trim();
  if (!trimmedUrl || /[\r\n\t]/.test(trimmedUrl)) {
    throw new Error(`Invalid GitHub URL: ${url}`);
  }

  const hostRegistry = buildHostRegistry(options?.customHosts);

  try {
    const sshParsed = parseSshRepositoryUrl(trimmedUrl);
    if (sshParsed) {
      const normalizedHost =
        sshParsed.host === "ssh.dev.azure.com" ? "dev.azure.com" : sshParsed.host;
      const provider = hostRegistry[normalizedHost];
      if (!provider) {
        throw new Error(`Unsupported repository host: ${sshParsed.host}`);
      }
      if (provider === "azure-devops") {
        const { owner, repo, urlPath } = parseAzureDevOpsSegments(sshParsed.pathSegments);
        return {
          owner,
          repo,
          url: `https://${normalizedHost}/${urlPath}`,
          cloneUrl: trimmedUrl,
          branch: "main",
          fullName: `${owner}/${repo}`,
          provider,
          host: normalizedHost,
        };
      }
      const { owner, repo } = parseSegmentsForOwnerRepo(provider, sshParsed.pathSegments);
      return {
        owner,
        repo,
        url: `https://${normalizedHost}/${owner}/${repo}`,
        cloneUrl: trimmedUrl,
        branch: "main",
        fullName: `${owner}/${repo}`,
        provider,
        host: normalizedHost,
      };
    }

    // Bare `owner/repo` shorthand (as accepted by `gh` and `npm`) → expand to
    // github.com. Only a plain two-segment slug with no scheme, `@`, or extra
    // path segments qualifies; anything richer falls through to URL parsing
    // below. A first segment that is itself a known host (e.g. `github.com/owner`)
    // is NOT shorthand — it is a scheme-less URL missing its repo, and must keep
    // throwing rather than expanding to `github.com/github.com/owner`. Local
    // relative paths (`./owner/repo`) never reach here — the caller routes those
    // through isLocalPath first.
    const shorthandSegments = trimmedUrl.split("/");
    if (
      !trimmedUrl.includes("://") &&
      !trimmedUrl.includes("@") &&
      /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(trimmedUrl) &&
      !hostRegistry[shorthandSegments[0].toLowerCase()]
    ) {
      const { owner, repo } = parseSegmentsForOwnerRepo("github", shorthandSegments);
      return {
        owner,
        repo,
        url: `https://github.com/${owner}/${repo}`,
        branch: "main",
        fullName: `${owner}/${repo}`,
        provider: "github",
        host: "github.com",
      };
    }

    const normalizedUrl = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmedUrl)
      ? trimmedUrl
      : `https://${trimmedUrl}`;
    const parsed = new URL(normalizedUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(`Unsupported URL protocol: ${parsed.protocol}`);
    }
    const host = parsed.hostname.toLowerCase();
    const provider = hostRegistry[host];
    if (!provider) {
      throw new Error(`Unsupported repository host: ${host}`);
    }

    const pathSegments = parsed.pathname
      .split("/")
      .map((segment) => segment.trim())
      .filter(Boolean);

    // Built-in public hosts always use their canonical HTTPS endpoint, so an
    // `http:` or custom-port URL cannot downgrade the clone to plaintext or
    // redirect it to another service on the same hostname. Only hosts the
    // operator mapped explicitly (`--host-provider` / config `hosts`) keep the
    // scheme and port they were given.
    const baseUrl = Object.hasOwn(SUPPORTED_REPOSITORY_HOSTS, host)
      ? `https://${host}`
      : parsed.origin;

    if (provider === "azure-devops") {
      const { owner, repo, urlPath } = parseAzureDevOpsSegments(pathSegments);
      return {
        owner,
        repo,
        url: `${baseUrl}/${urlPath}`,
        branch: "main",
        fullName: `${owner}/${repo}`,
        provider,
        host,
      };
    }

    const { owner, repo } = parseSegmentsForOwnerRepo(provider, pathSegments);

    return {
      owner,
      repo,
      url: `${baseUrl}/${owner}/${repo}`,
      branch: "main", // will be updated later
      fullName: `${owner}/${repo}`,
      provider,
      host,
    };
  } catch (error: unknown) {
    throw new Error(`Invalid GitHub URL: ${url}`, { cause: error });
  }
}

function normalizeEnvHost(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      return new URL(trimmed).hostname.toLowerCase() || undefined;
    } catch {
      return undefined;
    }
  }
  return trimmed.replace(/\/+$/, "").toLowerCase();
}

function resolveCloneHost(repoInfo: RepoInfo, cloneUrl: string): string | undefined {
  try {
    return new URL(cloneUrl).host.toLowerCase() || undefined;
  } catch {
    return repoInfo.host?.trim().toLowerCase() || undefined;
  }
}

function getProviderAuthHeader(provider?: RepoProvider, host?: string): string | null {
  const rawHost = host?.trim().toLowerCase();
  const normalizedHost = rawHost ? new URL(`https://${rawHost}`).hostname.toLowerCase() : undefined;
  if (!normalizedHost) return null;

  if (provider === "gitlab") {
    const configuredGitLabHost = normalizeEnvHost(process.env.GITLAB_HOST);
    if (normalizedHost !== "gitlab.com" && normalizedHost !== configuredGitLabHost) {
      return null;
    }

    const token = process.env.GITLAB_TOKEN?.trim();
    if (!token) return null;
    return `Authorization: Basic ${Buffer.from(`oauth2:${token}`, "utf8").toString("base64")}`;
  }
  if (provider === "azure-devops") {
    // Azure DevOps PATs and pipeline tokens are cloud credentials with no host
    // binding of their own, so they go only to the Azure DevOps Services
    // endpoint. Custom hosts mapped as `azure-devops` (Azure DevOps Server)
    // rely on the operator's Git credential helpers or SSH instead.
    if (normalizedHost !== "dev.azure.com") return null;
    const token =
      process.env.AZURE_DEVOPS_EXT_GIT_PAT?.trim() || process.env.SYSTEM_ACCESSTOKEN?.trim();
    if (!token) return null;
    return `Authorization: Basic ${Buffer.from(`:${token}`, "utf8").toString("base64")}`;
  }
  if (provider === "github") {
    let token: string | undefined;
    if (normalizedHost === "github.com") {
      token = process.env.GITHUB_TOKEN?.trim() || process.env.GH_TOKEN?.trim();
    } else {
      // Like GITLAB_TOKEN/GITLAB_HOST above, an enterprise token is sent only to
      // the host it is explicitly bound to (`GH_HOST`, as with the gh CLI), never
      // to every custom host that happens to be mapped as `github`.
      const configuredGitHubHost = normalizeEnvHost(process.env.GH_HOST);
      if (normalizedHost !== configuredGitHubHost) return null;
      token =
        process.env.GH_ENTERPRISE_TOKEN?.trim() || process.env.GITHUB_ENTERPRISE_TOKEN?.trim();
    }
    if (!token) return null;
    return `Authorization: Basic ${Buffer.from(`x-access-token:${token}`, "utf8").toString("base64")}`;
  }
  if (!provider && normalizedHost === "github.com") {
    const token = process.env.GITHUB_TOKEN?.trim() || process.env.GH_TOKEN?.trim();
    if (!token) return null;
    return `Authorization: Basic ${Buffer.from(`x-access-token:${token}`, "utf8").toString("base64")}`;
  }
  return null;
}

/** Build the same transient host-scoped token environment for clone and watch fetches. */
export function createGitAuthEnvironment(
  repoInfo: RepoInfo,
  cloneUrl: string,
  baseEnv: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv, GIT_TERMINAL_PROMPT: "0" };
  if (!/^https:\/\//i.test(cloneUrl)) return env;
  const cloneHost = resolveCloneHost(repoInfo, cloneUrl);
  const authHeader = getProviderAuthHeader(repoInfo.provider, cloneHost);
  if (!authHeader) return env;

  const rawCount = env.GIT_CONFIG_COUNT?.trim();
  const parsedCount = rawCount && /^\d+$/.test(rawCount) ? Number.parseInt(rawCount, 10) : NaN;
  const existingCount = Number.isSafeInteger(parsedCount) ? parsedCount : 0;
  env.GIT_CONFIG_COUNT = String(existingCount + 1);
  env[`GIT_CONFIG_KEY_${existingCount}`] = `http.${new URL(cloneUrl).origin}/.extraheader`;
  env[`GIT_CONFIG_VALUE_${existingCount}`] = authHeader;
  return env;
}

/**
 * Clone a repository to a temporary directory
 */
export async function cloneRepo(
  repoInfo: RepoInfo,
  targetDir: string,
  branch?: string,
  fullClone?: boolean,
  options?: CloneRepoOptions
): Promise<string> {
  const allowAuth = options?.allowAuth === true;
  if (!repoInfo?.url || typeof repoInfo.url !== "string") {
    throw new Error("Invalid repository URL");
  }
  if (repoInfo.url.startsWith("-") || /[\r\n\t]/.test(repoInfo.url)) {
    throw new Error("Unsafe repository URL");
  }
  if (!/^(https?:\/\/|file:\/\/)/i.test(repoInfo.url)) {
    throw new Error("Unsupported repository URL protocol");
  }
  if (branch && !isSafeBranchName(branch)) {
    throw new Error(`Invalid branch name: ${branch}`);
  }

  const tempRoot = resolve(targetDir, ".tmp");
  const safeOwner = repoInfo.owner.replace(/[^A-Za-z0-9._/-]/g, "_").replaceAll("/", "__");
  const safeRepo = repoInfo.repo.replace(/[^A-Za-z0-9._-]/g, "_");
  await mkdir(tempRoot, { recursive: true });
  const clonePrefix = `${safeOwner}__${safeRepo}-`;
  const clonePath = await mkdtemp(join(tempRoot, clonePrefix));
  if (!isPathInsideDir(tempRoot, clonePath)) {
    await rm(clonePath, { recursive: true, force: true });
    throw new Error("Unsafe clone path");
  }

  const useSshClone =
    allowAuth &&
    typeof repoInfo.cloneUrl === "string" &&
    /^(?:ssh:\/\/)?git@/i.test(repoInfo.cloneUrl) &&
    !repoInfo.cloneUrl.startsWith("-") &&
    !/[\r\n\t]/.test(repoInfo.cloneUrl);

  const cloneUrl = useSshClone
    ? repoInfo.cloneUrl!
    : /^https?:\/\//i.test(repoInfo.url) &&
        repoInfo.provider !== "azure-devops" &&
        !repoInfo.url.endsWith(".git")
      ? `${repoInfo.url}.git`
      : repoInfo.url;
  // `-c protocol.file.allow=user` is git's post-CVE-2022-39253 default: it permits
  // the top-level, user-initiated clone (https in production; also local file://
  // used by tests and legitimate local clones) while blocking file:// smuggled via
  // submodule / recursive fetches. We never pass --recurse-submodules, so this is
  // defense in depth. `never` additionally broke file:// clones for no production
  // gain (parseGitHubUrl only yields https). It is a global option, so it must
  // precede `clone`.
  const cloneArgs = ["-c", "protocol.file.allow=user", "clone"];
  if (!fullClone) {
    cloneArgs.push("--filter=blob:none", "--depth", "1");
  }
  if (branch) {
    cloneArgs.push("--branch", branch);
  }
  cloneArgs.push("--", cloneUrl, clonePath);

  /** Timeout for git clone operations (2 minutes) */
  const CLONE_TIMEOUT_MS = 120_000;

  const getErrorMessage = (error: unknown): string => {
    if (error instanceof Error) {
      return error.message;
    }
    return String(error);
  };

  const getCloneErrorMessage = (error: unknown): string => {
    if (!(error instanceof Error)) {
      return "Failed to clone repository: Unknown clone error";
    }
    const execError = error as Error & {
      code?: number | string;
      signal?: NodeJS.Signals | null;
      killed?: boolean;
      stderr?: string;
      name?: string;
    };
    const code = typeof execError.code === "string" ? execError.code.toUpperCase() : execError.code;
    const isTimeout =
      (execError.killed && /timed out/i.test(error.message)) ||
      (typeof code === "string" &&
        (code === "ETIMEDOUT" || code === "ESOCKETTIMEDOUT" || code === "ERR_TIMEOUT")) ||
      execError.name === "AbortError" ||
      /timeout|timed out/i.test(error.message);
    if (isTimeout) {
      return `Failed to clone repository: git clone timed out after ${CLONE_TIMEOUT_MS / 1000}s`;
    }
    // git prints "Cloning into '...'" first, so the reason is the line it marks.
    const stderrLines =
      typeof execError.stderr === "string"
        ? execError.stderr
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter((line) => line && !/^Cloning into /.test(line))
        : [];
    const stderr = stderrLines.find((line) => /^(?:fatal|error):/i.test(line)) ?? stderrLines[0];
    if (execError.code !== undefined) {
      const signalSuffix = execError.signal ? ` (signal: ${execError.signal})` : "";
      const stderrSuffix = stderr ? `: ${stderr}` : "";
      // A host answers the same way for a misspelled and a private repository.
      const accessHint =
        !allowAuth && /could not read Username|Authentication failed/i.test(stderr ?? "")
          ? ". Check the repository address; if it is private, add --auth"
          : "";
      return `Failed to clone repository: git clone exited with code ${String(execError.code)}${signalSuffix}${stderrSuffix}${accessHint}`;
    }
    return `Failed to clone repository: ${error.message}`;
  };

  try {
    // Default (and always in web demo): harden the clone environment so an
    // untrusted URL cannot reach private repositories via stored credential
    // helpers or gitconfig rewrites. CLI `--auth` explicitly opts in to the
    // operator's credential helpers/SSH/env tokens while keeping non-interactive.
    const cloneEnv: NodeJS.ProcessEnv = allowAuth
      ? createGitAuthEnvironment(repoInfo, cloneUrl)
      : {
          ...process.env,
          GIT_TERMINAL_PROMPT: "0",
          GIT_ASKPASS: "echo",
          // Git for Windows supports /dev/null, but rejects os.devNull's \\.\nul.
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_CONFIG_SYSTEM: "/dev/null",
        };
    await execFileAsync("git", cloneArgs, {
      timeout: CLONE_TIMEOUT_MS,
      env: cloneEnv,
    });
  } catch (error: unknown) {
    try {
      await rm(clonePath, { recursive: true, force: true });
    } catch {
      // Preserve the original git failure; cleanup is best effort here.
    }
    throw new Error(getCloneErrorMessage(error), { cause: error });
  }

  try {
    // Get the actual branch name
    const { stdout } = await execFileAsync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: clonePath,
    });
    repoInfo.branch = stdout.trim();

    // Get the commit SHA for caching
    const { stdout: sha } = await execFileAsync("git", ["rev-parse", "HEAD"], {
      cwd: clonePath,
    });
    repoInfo.commitSha = sha.trim();

    return clonePath;
  } catch (error: unknown) {
    try {
      await rm(clonePath, { recursive: true, force: true });
    } catch {
      // Preserve the metadata failure; cleanup is best effort here.
    }
    throw new Error(`Failed to read cloned repository metadata: ${getErrorMessage(error)}`, {
      cause: error,
    });
  }
}

/**
 * Scan directory tree with bounded native directory iteration
 */
async function scanDirectory(
  basePath: string,
  maxFiles: number,
  options: {
    exclude?: string[];
    subdir?: string;
    onWalkError?: (path: string, error: NodeJS.ErrnoException) => void;
  } = {}
): Promise<FileInfo[]> {
  const { exclude = [], subdir, onWalkError } = options;
  if (!Number.isInteger(maxFiles) || maxFiles <= 0) {
    throw new Error(`Invalid maxFiles: ${maxFiles}. Use a positive integer.`);
  }
  // `subdir` scopes the walk to a sub-path of the repo (e.g. a monorepo
  // package); `exclude` drops additional trees (generated/vendored fixtures).
  // Both default to a no-op for scans of the full repository.
  const scanRoot = await resolveScanRoot(basePath, subdir);
  const ignorePatterns = [
    ...Array.from(SKIP_DIRS).flatMap((dir) => [`**/${dir}`, `**/${dir}/**`]),
    ...exclude,
  ];

  return walkRepositoryFiles(scanRoot, maxFiles, ignorePatterns, onWalkError);
}

/**
 * Language detection patterns, compiled once at module load from the static
 * framework-maps JSON (mirrors the module-level regex tables in
 * impact.ts/deps.ts/security.ts instead of recompiling them on every scan).
 */
const LANG_PATTERNS: Record<string, RegExp> = Object.fromEntries(
  Object.entries(frameworkMaps.langPatterns).map(([lang, pat]) => [lang, new RegExp(pat)])
);

/** Whether a path has a file extension of the given detected language. */
export function isLanguageFile(path: string, language: string): boolean {
  return LANG_PATTERNS[language]?.test(path) ?? false;
}

/**
 * Config-file → framework/build/pm patterns, compiled once at module load.
 * Only entries flagged `isRegex` become RegExps; the rest stay literal filename
 * strings matched against the file-name set.
 */
const CONFIG_PATTERNS: Record<
  string,
  { file: RegExp | string; type: "framework" | "build" | "pm" }
> = Object.fromEntries(
  Object.entries(frameworkMaps.configPatterns).map(([name, entry]) => {
    const e = entry as { file: string; type: string; isRegex?: boolean };
    return [
      name,
      {
        file: e.isRegex ? new RegExp(e.file) : e.file,
        type: e.type as "framework" | "build" | "pm",
      },
    ];
  })
);

/**
 * Config files in tests, examples, playgrounds, and project templates describe
 * those samples, not the repository: `template-svelte/svelte.config.js` in
 * Vite's scaffolding tool does not make Vite a SvelteKit project.
 */
const SAMPLE_TREE =
  /(?:^|\/)(?:tests?|__tests__|e2e|fixtures?|__fixtures__|examples?|samples?|demos?|playgrounds?|templates?(?:-[^/]*)?|benchmarks?)\//i;

/**
 * Detect stack from file patterns
 */
function detectStack(files: FileInfo[]): StackInfo {
  const filePaths = files.map((f) => f.path);
  const filePathSet = new Set(files.filter((f) => !f.isDirectory).map((f) => f.path));
  const fileNames = filePaths.map((p) => basename(p));
  const fileNameSet = new Set(fileNames);

  const stack: StackInfo = {
    languages: [],
    frameworks: [],
    buildSystem: "",
    packageManager: null,
    hasDocker: false,
    hasCi: false,
  };

  // Language detection (patterns compiled once at module load). The main
  // language comes first: consumers use it to judge what a command covers.
  const projectPaths = filePaths.filter((p) => !SAMPLE_TREE.test(p));
  stack.languages = Object.entries(LANG_PATTERNS)
    .filter(([, pattern]) => filePaths.some((p) => pattern.test(p)))
    .map(([lang, pattern]) => ({ lang, files: projectPaths.filter((p) => pattern.test(p)).length }))
    .sort((a, b) => b.files - a.files)
    .map(({ lang }) => lang);

  // Framework/build system detection from config files
  // NOTE: Frameworks like React, Express, Flask are NOT detected by file path patterns
  // as that causes false positives. They should be detected via dependency analysis (deps.ts).
  // Only config files that definitively indicate framework usage are listed here.
  const projectNames = new Set(projectPaths.map((p) => basename(p)));
  // `docs/Makefile` builds the documentation, not the project.
  const buildNames = new Set(
    projectPaths.filter((p) => !/(?:^|\/)docs?\//i.test(p)).map((p) => basename(p))
  );
  for (const [name, { file, type }] of Object.entries(CONFIG_PATTERNS)) {
    const matches =
      typeof file === "string"
        ? (type === "pm" ? filePathSet : type === "build" ? buildNames : projectNames).has(file)
        : projectPaths.some((p) => file.test(p));

    if (matches) {
      // Normalize framework names by removing variant suffixes like (mjs), (ts), etc.
      const normalizedName = name.replace(/\s*\([^)]+\)$/, "");
      if (type === "framework" && !stack.frameworks.includes(normalizedName)) {
        stack.frameworks.push(normalizedName);
      } else if (type === "build" && !stack.buildSystem) {
        stack.buildSystem = normalizedName;
      } else if (type === "pm" && !stack.packageManager) {
        stack.packageManager = normalizedName;
      }
    }
  }

  // Docker detection
  stack.hasDocker =
    fileNameSet.has("Dockerfile") ||
    fileNameSet.has("docker-compose.yml") ||
    fileNameSet.has("docker-compose.yaml");

  // CI detection
  stack.hasCi = filePaths.some(
    (p) =>
      p.startsWith(".github/workflows/") || p === ".gitlab-ci.yml" || p.startsWith(".circleci/")
  );

  // Set build system based on package.json if not set
  if (!stack.buildSystem && fileNameSet.has("package.json")) {
    stack.buildSystem = "npm";
  }

  // Infer package manager from package.json if not detected from lock files
  if (!stack.packageManager && filePathSet.has("package.json")) {
    stack.packageManager = "npm";
  }
  // A generic Python manifest identifies an installer convention, not a Poetry/uv workflow.
  if (!stack.packageManager && filePathSet.has("pyproject.toml")) {
    stack.packageManager = "pip";
  }
  if (!stack.packageManager && filePathSet.has("Cargo.toml")) {
    stack.packageManager = "cargo";
  }

  return stack;
}

/**
 * Extract commands from package.json scripts
 */
/**
 * Best-effort HEAD commit SHA for a local git repo ("" if unavailable). Lets the
 * analysis cache key on the commit for --no-clone local repos (cloned repos get
 * their SHA from cloneRepo).
 */
export async function getHeadCommitSha(repoPath: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: repoPath });
    return stdout.trim();
  } catch {
    return "";
  }
}

/**
 * True if the local git working tree has uncommitted changes. Best-effort:
 * returns true on any error so callers fail safe (disable the analysis cache
 * rather than risk serving results from a stale HEAD).
 */
export async function isWorkingTreeDirty(repoPath: string): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync("git", ["status", "--porcelain"], { cwd: repoPath });
    return stdout.trim().length > 0;
  } catch {
    return true;
  }
}

/**
 * Parse the `on:` triggers of a GitHub Actions workflow, handling both the
 * inline list form (`on: [push, pull_request]`) and the block form (`on:` on
 * its own line followed by indented `push:`/`pull_request:` keys). Only the
 * top-level trigger keys are returned — nested keys such as `branches:` are
 * skipped.
 */
function parseWorkflowTriggers(content: string): string[] {
  const inline = content.match(/^on:[ \t]*(\S.*)$/m);
  if (inline && !inline[1].trim().startsWith("#")) {
    const list = inline[1].trim().replace(/^\[|\]$/g, "");
    return list
      .split(",")
      .map((t) => t.trim().replace(/:$/, ""))
      .filter(Boolean);
  }

  const lines = content.split("\n");
  const onIdx = lines.findIndex((l) => /^on:[ \t]*(#.*)?$/.test(l));
  if (onIdx === -1) return [];

  const triggers: string[] = [];
  let baseIndent: number | null = null;
  for (let i = onIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (/^\S/.test(line)) break; // dedented back to a top-level key → end of `on:`
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const indent = line.length - line.trimStart().length;
    if (baseIndent === null) baseIndent = indent;
    if (indent !== baseIndent) continue; // skip deeper-nested keys (branches:, etc.)
    const keyMatch = line.trim().match(/^([A-Za-z_][\w-]*):/);
    if (keyMatch) triggers.push(keyMatch[1]);
  }
  return triggers;
}

/**
 * Parse GitHub Actions workflows
 */
async function parseWorkflows(repoPath: string, files: FileInfo[]): Promise<CIWorkflow[]> {
  const workflows: CIWorkflow[] = [];
  const workflowFiles = files.filter(
    (f) =>
      f.path.startsWith(".github/workflows/") &&
      (f.path.endsWith(".yml") || f.path.endsWith(".yaml"))
  );

  for (const wf of workflowFiles) {
    try {
      const content = await readFile(join(repoPath, wf.path), "utf-8");

      // Simple YAML parsing for workflow name and triggers
      const nameMatch = content.match(/^name:\s*['"]?([^'"\n]+)/m);

      workflows.push({
        name: nameMatch ? nameMatch[1].trim() : basename(wf.path, ".yml"),
        file: wf.path,
        triggers: parseWorkflowTriggers(content),
        mainSteps: [],
      });
    } catch (err: unknown) {
      // Skip unparseable workflow
      if (process.env.DEBUG) console.error("[debug]", (err as Error).message);
    }
  }

  return workflows;
}

/**
 * Read important documentation files
 */
async function readDocFile(repoPath: string, filename: string): Promise<string | null> {
  const capitalized = filename.charAt(0).toUpperCase() + filename.slice(1).toLowerCase();
  const possibleNames = [
    filename,
    filename.toLowerCase(),
    filename.toUpperCase(),
    `${filename}.md`,
    `${filename.toLowerCase()}.md`,
    `${capitalized}.md`,
    `${filename.toUpperCase()}.MD`,
    `${filename}.rst`,
    `${filename.toLowerCase()}.rst`,
    `${filename}.txt`,
    `${filename.toLowerCase()}.txt`,
  ];

  for (const name of possibleNames) {
    try {
      return await readContainedFile(repoPath, name);
    } catch (err: unknown) {
      // Try next
      if (process.env.DEBUG) console.error("[debug]", (err as Error).message);
    }
  }

  return null;
}

function extractWorkspaceGlobsFromPackageJson(pkg: unknown): string[] {
  if (!pkg || typeof pkg !== "object") {
    return [];
  }
  const candidate = (pkg as Record<string, unknown>).workspaces;
  if (!candidate) {
    return [];
  }
  if (Array.isArray(candidate)) {
    return candidate.filter(
      (entry): entry is string => typeof entry === "string" && entry.trim().length > 0
    );
  }
  if (typeof candidate === "object" && candidate !== null) {
    const packages = (candidate as { packages?: unknown }).packages;
    if (Array.isArray(packages)) {
      return packages.filter(
        (entry): entry is string => typeof entry === "string" && entry.trim().length > 0
      );
    }
  }
  return [];
}

function extractWorkspaceGlobsFromPnpmWorkspaceYaml(content: string): string[] {
  const patterns: string[] = [];
  const lines = content.split("\n");
  let inPackagesSection = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    if (trimmed === "packages:") {
      inPackagesSection = true;
      continue;
    }
    if (!inPackagesSection) {
      continue;
    }
    const match = trimmed.match(/^-\s*['"]?([^'"]+)['"]?$/);
    if (!match) {
      if (/^[a-zA-Z]/.test(trimmed)) {
        break;
      }
      continue;
    }
    if (match[1].trim().length > 0) {
      patterns.push(match[1].trim());
    }
  }

  return patterns;
}

function normalizeWorkspacePattern(pattern: string): string {
  return pattern.trim().replace(/^\.\//, "").replace(/\/+$/, "");
}

async function detectMonorepo(repoPath: string, files: FileInfo[]): Promise<MonorepoInfo | null> {
  const filePaths = new Set(files.filter((file) => !file.isDirectory).map((file) => file.path));
  const managers = new Set<MonorepoManager>();
  const workspaceGlobSet = new Set<string>();

  if (filePaths.has("lerna.json")) managers.add("lerna");
  if (filePaths.has("nx.json")) managers.add("nx");
  if (filePaths.has("turbo.json")) managers.add("turborepo");
  if (filePaths.has("pnpm-workspace.yaml") || filePaths.has("pnpm-workspace.yml"))
    managers.add("pnpm");

  if (filePaths.has("package.json")) {
    try {
      const rootPackageJson = JSON.parse(await readContainedFile(repoPath, "package.json"));
      for (const workspacePattern of extractWorkspaceGlobsFromPackageJson(rootPackageJson)) {
        workspaceGlobSet.add(normalizeWorkspacePattern(workspacePattern));
      }
      if (workspaceGlobSet.size > 0) {
        managers.add("npm-workspaces");
      }
    } catch (err: unknown) {
      if (process.env.DEBUG) console.error("[debug]", (err as Error).message);
    }
  }

  for (const pnpmFile of ["pnpm-workspace.yaml", "pnpm-workspace.yml"]) {
    if (!filePaths.has(pnpmFile)) {
      continue;
    }
    try {
      const pnpmWorkspace = await readContainedFile(repoPath, pnpmFile);
      for (const workspacePattern of extractWorkspaceGlobsFromPnpmWorkspaceYaml(pnpmWorkspace)) {
        workspaceGlobSet.add(normalizeWorkspacePattern(workspacePattern));
      }
    } catch (err: unknown) {
      if (process.env.DEBUG) console.error("[debug]", (err as Error).message);
    }
  }

  if (managers.size === 0 && workspaceGlobSet.size === 0) {
    return null;
  }

  const workspaceGlobs = Array.from(workspaceGlobSet);
  const effectiveWorkspaceGlobs =
    workspaceGlobs.length > 0 ? workspaceGlobs : ["packages/*", "apps/*"];

  const workspacePackagePaths = new Set<string>();
  for (const workspaceGlob of effectiveWorkspaceGlobs) {
    const packagePattern = `${workspaceGlob}/package.json`;
    for (const matchedPath of listFilesByPattern(files, packagePattern)) {
      workspacePackagePaths.add(matchedPath);
    }
  }

  const workspacePackages: MonorepoInfo["workspacePackages"] = [];
  for (const packagePath of Array.from(workspacePackagePaths).sort()) {
    try {
      const pkg = JSON.parse(await readContainedFile(repoPath, packagePath)) as {
        name?: string;
      };
      workspacePackages.push({
        name:
          typeof pkg.name === "string" && pkg.name.trim()
            ? pkg.name
            : basename(dirname(packagePath)),
        path: dirname(packagePath),
      });
    } catch {
      workspacePackages.push({
        name: basename(dirname(packagePath)),
        path: dirname(packagePath),
      });
    }
  }

  return {
    isMonorepo: true,
    managers: Array.from(managers),
    workspaceGlobs: effectiveWorkspaceGlobs,
    workspacePackages,
  };
}

/**
 * File priority scoring for intelligent sampling
 */
interface FilePriority {
  path: string;
  score: number;
  category: "config" | "entry" | "source" | "test" | "docs" | "other";
}

/**
 * Score a file for priority-based sampling
 * Higher score = more important to read
 */
function scoreFile(filePath: string, size: number): FilePriority {
  const fileName = basename(filePath);
  let score = 0;
  let category: FilePriority["category"] = "other";

  // Config files (highest priority - small and information-dense)
  const configFiles = [
    "package.json",
    "tsconfig.json",
    "pyproject.toml",
    "Cargo.toml",
    "go.mod",
    "build.gradle",
    "pom.xml",
    "Gemfile",
    "composer.json",
    ".eslintrc",
    ".prettierrc",
    "jest.config.js",
    "vitest.config.ts",
  ];
  if (configFiles.some((c) => fileName === c || fileName.startsWith(c))) {
    score = 100;
    category = "config";
  }

  // Entry points (very high priority)
  const entryPatterns = [
    /^(src\/)?index\.(ts|js|tsx|jsx|mjs|cjs|mts|cts|py|go|rs)$/,
    /^(src\/)?main\.(ts|js|mjs|cjs|mts|cts|py|go|rs)$/,
    /^(src\/)?app\.(ts|js|tsx|jsx|mjs|cjs|py)$/,
    /^(src\/)?server\.(ts|js|mjs|cjs)$/,
    /^(src\/)?cli\.(ts|js|mjs|cjs)$/,
    /^(lib\/)?[^/]+\.(ts|js|mjs|cjs|mts|cts|py|go|rs)$/, // top-level lib files
    /^(source\/)?index\.(ts|js|mjs|cjs|mts|cts)$/,
  ];
  if (entryPatterns.some((p) => p.test(filePath))) {
    score = Math.max(score, 90);
    category = "entry";
  }

  // Core source files (high priority)
  const corePatterns = [
    /^(src|lib|source)\/[^/]+\.(ts|js|mjs|cjs|mts|cts|py|go|rs)$/, // Top-level src
    /^(src|lib|source)\/core\/[^/]+\.(ts|js|mjs|cjs|mts|cts|py|go|rs)$/, // Core modules
    /^(src|lib|source)\/utils?\/[^/]+\.(ts|js|mjs|cjs|mts|cts|py|go|rs)$/, // Utils
  ];
  if (corePatterns.some((p) => p.test(filePath)) && score < 80) {
    score = 80;
    category = "source";
  }

  // Type definitions (useful for understanding API)
  if (/types?\.(ts|d\.ts)$/.test(filePath) || filePath.includes("/types/")) {
    score = Math.max(score, 75);
    category = "source";
  }

  // Test files (medium priority - good for understanding behavior)
  if (/\.(test|spec)\.(ts|js|py)$/.test(filePath) || filePath.includes("__tests__")) {
    score = Math.max(score, 50);
    category = "test";
  }

  // CI/CD files
  if (filePath.startsWith(".github/workflows/") || filePath === ".gitlab-ci.yml") {
    score = Math.max(score, 60);
    category = "config";
  }

  // Docs
  if (/\.(md|rst|txt)$/.test(filePath) && !filePath.includes("node_modules")) {
    score = Math.max(score, 40);
    category = "docs";
  }

  // Regular source files
  if (score === 0 && /\.(ts|js|tsx|jsx|mjs|cjs|mts|cts|py|go|rs|java|cs|rb|php)$/.test(filePath)) {
    score = 30;
    category = "source";
  }

  // Penalize deeply nested files
  const depth = filePath.split("/").length;
  score -= Math.max(0, (depth - 3) * 5);

  // Penalize very large files (less likely to be useful for quick understanding)
  if (size > 20000) score -= 10;
  if (size > 50000) score -= 20;

  return { path: filePath, score: Math.max(0, score), category };
}

/**
 * Read key source files for context with intelligent byte budget
 */
async function readKeySourceFiles(
  repoPath: string,
  files: FileInfo[],
  maxBytes: number = 100_000 // 100KB default budget
): Promise<Map<string, string>> {
  /** Maximum bytes from a single file to prevent one large file from dominating */
  const MAX_BYTES_PER_FILE = 15_000;
  const sourceFiles = new Map<string, string>();
  let totalBytes = 0;

  // Score and sort all files
  const scoredFiles = files
    .filter((f) => !f.isDirectory && f.size < 100000 && f.size > 0)
    .map((f) => ({ ...f, ...scoreFile(f.path, f.size) }))
    .filter((f) => f.score > 0)
    .sort((a, b) => b.score - a.score);

  // Read files in parallel with concurrency limiter, then assemble in priority
  // order. scoredFiles is sorted by score descending, so stop launching reads
  // once we have gathered enough bytes to satisfy the assembly budget. Read a
  // little past `maxBytes` (2x) so the skip-large-file heuristic below still has
  // smaller, lower-priority files to fall back on.
  const CONCURRENCY = 8;
  const READ_BUDGET = maxBytes * 2;
  const readResults: { path: string; content: string | null; size: number }[] = [];
  let readBytes = 0;

  for (let i = 0; i < scoredFiles.length; i += CONCURRENCY) {
    const batch = scoredFiles.slice(i, i + CONCURRENCY);
    const batchResults = await Promise.all(
      batch.map(async (file) => {
        try {
          const raw = await readFile(join(repoPath, file.path), "utf-8");
          const maxFileBytes = Math.min(file.size, MAX_BYTES_PER_FILE);
          const truncated = raw.substring(0, maxFileBytes);
          return { path: file.path, content: truncated, size: truncated.length };
        } catch (err: unknown) {
          if (process.env.DEBUG) console.error("[debug]", (err as Error).message);
          return { path: file.path, content: null, size: 0 };
        }
      })
    );
    readResults.push(...batchResults);
    for (const result of batchResults) readBytes += result.size;
    if (readBytes >= READ_BUDGET) break;
  }

  // Assemble in priority order until budget exhausted
  for (const result of readResults) {
    if (totalBytes >= maxBytes) break;
    if (!result.content) continue;

    const remainingBudget = maxBytes - totalBytes;
    if (result.size > remainingBudget * 2 && totalBytes > maxBytes * 0.5) {
      continue;
    }

    sourceFiles.set(result.path, result.content);
    totalBytes += result.size;
  }

  return sourceFiles;
}

/**
 * Full scan of a cloned repository
 */
export async function scanRepo(
  repoPath: string,
  maxFiles: number,
  options: {
    exclude?: string[];
    subdir?: string;
    onWalkError?: (path: string, error: NodeJS.ErrnoException) => void;
  } = {}
): Promise<ScanResult> {
  // Always look one entry past the limit, so every caller can tell an exact fit
  // from a partial scan. Strip that entry before deriving any evidence.
  const scanLimit = Number.isInteger(maxFiles) && maxFiles > 0 ? maxFiles + 1 : maxFiles;
  let scanWalkIncomplete = false;
  const scanned = await scanDirectory(repoPath, scanLimit, {
    ...options,
    onWalkError: (path, error) => {
      scanWalkIncomplete = true;
      options.onWalkError?.(path, error);
    },
  });
  const scanTruncated = scanned.length > maxFiles;
  const files = scanTruncated ? scanned.slice(0, maxFiles) : scanned;
  // File paths from the validated walk are relative to the selected directory.
  // Read onboarding evidence there; only proven manager context may use the
  // explicitly supplied outer repository metadata.
  const scanRoot = options.subdir ? resolve(repoPath, options.subdir) : repoPath;

  // Detect stack
  const stack = detectStack(files);
  const monorepo = await detectMonorepo(scanRoot, files);

  // Resolve the manager once so onboarding evidence and runnable commands use
  // the same manifest/lockfile selection as the standalone tasks command.
  const selectedFiles = new Set(files.filter((file) => !file.isDirectory).map((file) => file.path));
  const { packageManager, packageManagerContextFingerprint } = await resolveScopedPackageManager({
    repositoryRoot: repoPath,
    selectedRoot: scanRoot,
    selectedFiles,
    exclude: options.exclude,
  });
  if (files.some((file) => file.path === "package.json")) {
    stack.packageManager = packageManager;
  }
  const taskfileHash = createHash("sha256");
  let hasTaskfiles = false;
  const cargoHash = createHash("sha256");
  let hasCargoEvidence = false;
  let cargoWorkspaceFingerprint: string | undefined;
  let goModFingerprint: string | undefined;
  const goPackageHash = createHash("sha256");
  let hasGoPackageEvidence = false;
  const commands = toCommands(
    await discoverTasks(scanRoot, {
      packageManager,
      taskfileFiles: selectedFiles,
      onTaskfileRead: (path, content) => {
        hasTaskfiles = true;
        taskfileHash.update(JSON.stringify([path, content]));
      },
      cargoFiles: selectedFiles,
      onCargoRead: (path, content) => {
        hasCargoEvidence = true;
        cargoHash.update(JSON.stringify([path, content]));
      },
      onCargoWorkspaceEvidence: (path, evidence) => {
        cargoWorkspaceFingerprint = createHash("sha256")
          .update(JSON.stringify([path, evidence]))
          .digest("hex");
      },
      onGoModRead: (path, content) => {
        goModFingerprint = createHash("sha256")
          .update(JSON.stringify([path, content]))
          .digest("hex");
      },
      onGoPackageEvidence: (path, evidence) => {
        hasGoPackageEvidence = true;
        goPackageHash.update(JSON.stringify([path, evidence]));
      },
    })
  );

  // Parse CI workflows
  const ciWorkflows = await parseWorkflows(scanRoot, files);

  // Read docs in parallel
  const [readme, contributing] = await Promise.all([
    readDocFile(scanRoot, "README"),
    readDocFile(scanRoot, "CONTRIBUTING"),
  ]);

  // Read key source files
  const keySourceFiles = await readKeySourceFiles(scanRoot, files);

  return {
    files,
    scanTruncated,
    ...(scanWalkIncomplete ? { scanWalkIncomplete: true } : {}),
    stack,
    monorepo,
    commands,
    ...(packageManagerContextFingerprint ? { packageManagerContextFingerprint } : {}),
    ...(hasTaskfiles ? { taskfileFingerprint: taskfileHash.digest("hex") } : {}),
    ...(hasCargoEvidence ? { cargoFingerprint: cargoHash.digest("hex") } : {}),
    ...(cargoWorkspaceFingerprint ? { cargoWorkspaceFingerprint } : {}),
    ...(goModFingerprint ? { goModFingerprint } : {}),
    ...(hasGoPackageEvidence ? { goPackageFingerprint: goPackageHash.digest("hex") } : {}),
    ciWorkflows,
    readme,
    contributing,
    keySourceFiles,
  };
}

/**
 * Read a file from the cloned repo (for agent use)
 */
export async function readRepoFile(repoPath: string, filePath: string): Promise<string> {
  // Prevent path traversal attacks
  const resolvedRepo = resolve(repoPath);
  const fullPath = resolve(resolvedRepo, filePath);
  const rel = relative(resolvedRepo, fullPath);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error("Path escapes repository root");
  }
  // Defense against a committed symlink whose lexical path is inside the repo but
  // whose real target is not: resolve both and re-check containment before read.
  const [realRoot, realTarget] = await Promise.all([realpath(resolvedRepo), realpath(fullPath)]);
  if (!isPathInsideDir(realRoot, realTarget)) {
    throw new Error("Path escapes repository root");
  }
  return await readFile(realTarget, "utf-8");
}

/**
 * List files matching a glob pattern (simplified)
 */
export function listFilesByPattern(files: FileInfo[], pattern: string): string[] {
  // Escape regex special chars, then convert glob syntax
  const DOUBLE_STAR_TOKEN = "__DOUBLE_STAR__";
  const regexPattern = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, DOUBLE_STAR_TOKEN)
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]")
    .replace(new RegExp(DOUBLE_STAR_TOKEN, "g"), ".*");

  const regex = new RegExp(`^${regexPattern}$`);
  return files.filter((f) => !f.isDirectory && regex.test(f.path)).map((f) => f.path);
}

/**
 * Known frameworks that can be detected from dependencies
 * Maps dependency name to display name
 */
const DEPENDENCY_FRAMEWORKS: Record<string, string> = frameworkMaps.dependencyFrameworks;

/**
 * Detect frameworks from dependency list
 * This is more accurate than file path matching
 */
export function detectFrameworksFromDeps(depNames: string[]): string[] {
  const frameworks = new Set<string>();

  for (const dep of depNames) {
    const normalized = dep.toLowerCase();
    if (DEPENDENCY_FRAMEWORKS[normalized]) {
      frameworks.add(DEPENDENCY_FRAMEWORKS[normalized]);
    }
    // Also check the full dep name (for Go modules, etc.)
    if (DEPENDENCY_FRAMEWORKS[dep]) {
      frameworks.add(DEPENDENCY_FRAMEWORKS[dep]);
    }
  }

  return Array.from(frameworks);
}

/**
 * Display names of frameworks that serve HTTP (from data/framework-maps.json). When one of these is only a
 * dev dependency it is almost always a test fixture (an HTTP client library that
 * spins up Express in its tests, say), not the project's own stack.
 */
export const SERVER_FRAMEWORKS: ReadonlySet<string> = new Set(frameworkMaps.serverFrameworks);

/**
 * Pick the dependency names that should drive framework detection: every runtime
 * dependency, plus dev dependencies except server frameworks that appear only there.
 * Front-end frameworks and Electron stay, since projects often list them as dev
 * dependencies of their build.
 */
export function frameworkDependencyNames(runtime: string[], dev: string[]): string[] {
  const runtimeSet = new Set(runtime.map((name) => name.toLowerCase()));
  const devNames = dev.filter((name) => {
    if (runtimeSet.has(name.toLowerCase())) return true;
    const framework = DEPENDENCY_FRAMEWORKS[name.toLowerCase()] ?? DEPENDENCY_FRAMEWORKS[name];
    return !framework || !SERVER_FRAMEWORKS.has(framework);
  });
  return [...runtime, ...devNames];
}

/**
 * Merge frameworks detected from dependencies into stack info
 * Should be called after extractDependencies() in the main flow
 */
export function mergeFrameworksFromDeps(stack: StackInfo, depNames: string[]): StackInfo {
  const depFrameworks = detectFrameworksFromDeps(depNames);
  const existingNormalized = new Set(stack.frameworks.map((f) => f.toLowerCase()));

  for (const framework of depFrameworks) {
    if (!existingNormalized.has(framework.toLowerCase())) {
      stack.frameworks.push(framework);
    }
  }

  return stack;
}
