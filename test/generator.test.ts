/**
 * Tests for document generators
 */

import { describe, it, expect } from "vitest";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  generateBootcamp,
  generateOnboarding,
  generateArchitecture,
  generateCodemap,
  generateDiagrams,
  generateFirstTasks,
  getFirstTaskRecommendations,
  generateRunbook,
} from "../src/generator.js";
import { convertToHtml, convertToPdf, markdownToHtml } from "../src/formatter.js";
import { parsePackageJsonScripts } from "../src/tasks.js";
import { parseGitHubUrl } from "../src/ingest.js";
import { makeFile, makeOptions, makeScanResult } from "./helpers/fixtures.js";
import { createAnalysisManifest } from "../src/manifest.js";
import type { RepoFacts, BootcampOptions } from "../src/types.js";

const mockFacts: RepoFacts = {
  repoName: "test/repo",
  purpose: "A test repository",
  description: "This is a test repository for testing the generator.",
  confidence: "high",
  sources: ["README.md", "package.json"],
  stack: {
    languages: ["TypeScript", "JavaScript"],
    frameworks: ["Express"],
    buildSystem: "npm",
    packageManager: "npm",
    hasDocker: true,
    hasCi: true,
  },
  quickstart: {
    prerequisites: ["Node.js 18+", "npm"],
    steps: ["Clone the repo", "Install dependencies", "Run dev server"],
    commands: [
      { name: "install", command: "npm install", source: "package.json" },
      { name: "dev", command: "npm run dev", source: "package.json" },
      { name: "test", command: "npm test", source: "package.json" },
      { name: "build", command: "npm run build", source: "package.json" },
    ],
    commonErrors: [{ error: "Port already in use", fix: "Kill the process using port 3000" }],
    sources: ["README.md"],
  },
  structure: {
    keyDirs: [
      { path: "src/", purpose: "Main source code", keyFiles: ["src/index.ts"] },
      { path: "test/", purpose: "Test files" },
    ],
    entrypoints: [{ path: "src/index.ts", type: "main", description: "Main entry point" }],
    testDirs: ["test/", "__tests__/"],
    docsDirs: ["docs/"],
    sources: ["package.json"],
  },
  ci: {
    workflows: [
      {
        name: "CI",
        file: ".github/workflows/ci.yml",
        triggers: ["push", "pull_request"],
        mainSteps: ["test", "build"],
      },
    ],
    mainChecks: ["lint", "test", "build"],
    sources: [".github/workflows/ci.yml"],
  },
  contrib: {
    howToAddFeature: ["Create a branch", "Add code", "Write tests", "Submit PR"],
    howToAddTest: ["Add test file in test/", "Run npm test"],
    codeStyle: "ESLint + Prettier",
    sources: ["CONTRIBUTING.md"],
  },
  architecture: {
    overview: "A simple Express server with TypeScript",
    components: [
      { name: "API Layer", description: "REST endpoints", directory: "src/api/" },
      { name: "Core Logic", description: "Business logic", directory: "src/core/" },
    ],
    dataFlow: "Request -> Router -> Handler -> Service -> Response",
    keyAbstractions: [
      { name: "Handler", description: "Request handlers" },
      { name: "Service", description: "Business logic services" },
    ],
    sources: ["src/index.ts", "src/api/"],
  },
  firstTasks: [
    {
      title: "Add README badge",
      description: "Add a CI status badge to README",
      difficulty: "beginner",
      category: "docs",
      files: ["README.md"],
      why: "Easy first contribution",
    },
    {
      title: "Add unit test",
      description: "Add test for utility function",
      difficulty: "intermediate",
      category: "test",
      files: ["test/utils.test.ts", "src/utils.ts"],
      why: "Improves coverage",
    },
  ],
  runbook: {
    applicable: true,
    deploySteps: ["Build", "Push to registry", "Deploy to K8s"],
    observability: ["Prometheus metrics", "Grafana dashboards"],
    incidents: [{ name: "High latency", check: "Check database connections" }],
    sources: ["RUNBOOK.md"],
  },
};

const mockOptions: BootcampOptions = {
  branch: "main",
  focus: "all",
  audience: "backend",
  output: "./output",
  maxFiles: 200,
  noClone: false,
  verbose: false,
};

describe("recommendation evidence", () => {
  it("reports only exact excerpts in the selected scan and pins their document links", () => {
    const facts = structuredClone(mockFacts);
    facts.quickstart.commands = [
      {
        name: "install",
        command: "npm ci",
        source: "README.md",
        evidence: { path: "README.md", quote: "npm ci" },
      },
      {
        name: "invented",
        command: "npm run missing",
        source: "README.md",
        evidence: { path: "README.md", quote: "npm run missing" },
      },
      {
        name: "outside",
        command: "echo outside",
        source: "../README.md",
        evidence: { path: "../README.md", quote: "npm ci" },
      },
      {
        name: "unloaded",
        command: "echo unknown",
        source: "other.md",
        evidence: { path: "other.md", quote: "unknown" },
      },
      { name: "unsourced", command: "echo review", source: "README.md" },
      {
        name: "malformed plugin citation",
        command: "echo review",
        source: "README.md",
        evidence: JSON.parse('{"path":"README.md","quote":42}'),
      },
    ];
    facts.firstTasks = [
      {
        ...facts.firstTasks[0],
        evidence: { path: "src/index.ts", quote: "export function start() {\n  return true;" },
      },
    ];
    const scan = makeScanResult({
      files: ["README.md", "other.md", "src/index.ts"].map((path) => makeFile(path)),
      keySourceFiles: new Map([
        ["README.md", "# Setup\r\nRun `npm ci`.\r\n"],
        ["src/index.ts", "// entry\nexport function start() {\n  return true;\n}\n"],
      ]),
    });
    const repoInfo = {
      ...parseGitHubUrl("owner/repo"),
      sourcePathPrefix: "packages/app",
      commitSha: "abc123",
    };
    const manifest = createAnalysisManifest({
      repoInfo,
      scanResult: scan,
      facts,
      options: mockOptions,
      format: "markdown",
      durationMs: 1,
      model: "test",
      toolCalls: 0,
    });
    expect(manifest.analysis.guidanceEvidence).toEqual({
      commands: [
        { status: "matched", path: "README.md", lineStart: 2, lineEnd: 2 },
        { status: "unverified", reason: "Excerpt was not found in loaded source." },
        { status: "unverified", reason: "Source is outside the selected scan." },
        { status: "unverified", reason: "Source was not loaded for this scan." },
        { status: "unverified", reason: "No source excerpt supplied." },
        { status: "unverified", reason: "No source excerpt supplied." },
      ],
      firstTasks: [{ status: "matched", path: "src/index.ts", lineStart: 2, lineEnd: 3 }],
    });
    const onboarding = generateOnboarding(facts, mockOptions, { repoInfo }, scan);
    const tasks = generateFirstTasks(facts, mockOptions, undefined, repoInfo, scan);
    expect(onboarding).toContain(
      "[`README.md:2`](https://github.com/owner/repo/blob/abc123/packages/app/README.md#L2)"
    );
    expect(onboarding.match(/\*\*Evidence:\*\* Unverified/g)).toHaveLength(5);
    expect(tasks).toContain(
      "[`src/index.ts:2-3`](https://github.com/owner/repo/blob/abc123/packages/app/src/index.ts#L2-L3)"
    );
    expect(tasks).toContain("do not prove the guidance is correct");
  });
});

describe("generateBootcamp", () => {
  it("includes repo name in title", () => {
    const result = generateBootcamp(mockFacts, mockOptions);
    expect(result).toContain("# test/repo Bootcamp");
  });

  it("includes purpose", () => {
    const result = generateBootcamp(mockFacts, mockOptions);
    expect(result).toContain("A test repository");
  });

  it("includes stack info", () => {
    const result = generateBootcamp(mockFacts, mockOptions);
    expect(result).toContain("TypeScript");
    expect(result).toContain("Express");
  });

  it("includes prerequisites", () => {
    const result = generateBootcamp(mockFacts, mockOptions);
    expect(result).toContain("Node.js 18+");
  });

  it("includes confidence badge when present", () => {
    const result = generateBootcamp(mockFacts, mockOptions);
    expect(result).toContain("confidence-high");
  });

  it("keeps the style intro in its own paragraph after the description", () => {
    const result = generateBootcamp(mockFacts, { ...mockOptions, style: "oss" });
    expect(result).toContain(`${mockFacts.description}\n\n`);
    expect(result).not.toMatch(/generator\.\n\S/);
  });

  it("links the footer to the Repo Bootcamp repository", () => {
    const result = generateBootcamp(mockFacts, mockOptions);
    expect(result).toContain(
      "*Generated by [Repo Bootcamp](https://github.com/Arthur742Ramos/repo-bootcamp)*"
    );
    expect(result).not.toContain("](https://github.com/repo-bootcamp)");
  });

  it("includes next steps links", () => {
    const result = generateBootcamp(mockFacts, mockOptions);
    expect(result).toContain("ONBOARDING.md");
    expect(result).toContain("ARCHITECTURE.md");
  });

  it("applies style-specific links and tone", () => {
    const startup = generateBootcamp(mockFacts, { ...mockOptions, style: "startup" });
    const minimal = generateBootcamp(mockFacts, { ...mockOptions, style: "minimal" });

    expect(startup).toContain("Let's get you up and running fast");
    expect(minimal).toContain("Concise onboarding essentials");
    expect(minimal).not.toContain("SECURITY.md");
    expect(minimal).not.toContain("RUNBOOK.md");
  });
});

describe("generateOnboarding", () => {
  it.each([
    ["install", "uv sync --frozen --group dev"],
    ["prepare", "poetry install --with dev"],
    ["setup", "npm install --save-dev server-tools"],
    ["dependencies", "pip install pytest"],
    ["latest", "echo latest"],
    ["restart", "echo restart"],
    ["observe", "echo observe"],
    ["inspect", "node ./scripts/server-test.js"],
    ["prepare", "cp ./dev/server ./test/fixtures"],
    ["prepare", "npm run build -- --output ./dev/server"],
    ["prepare", "echo dev && npm install"],
    ["dev", "vite --help"],
    ["dev", "npm run install:dev"],
    ["prepare", "npm run build:test-fixtures"],
    ["prepare", "make build-test-fixtures"],
    ["prepare", "npm run dev:build"],
    ["prepare", "npm run watch:test-build"],
    ["unit tests", "task watch:unit:build"],
    ["inspect", "uv run dev-tools.py --self-test"],
    ["inspect", "poetry run build-tools.py"],
    ["inspect", "uv run ./dev-tools --self-test"],
  ])("does not label %s / %s as a development server", (name, command) => {
    const facts = structuredClone(mockFacts);
    facts.quickstart.commands = [{ name, command, source: "README.md" }];
    expect(generateOnboarding(facts)).not.toContain("Start the dev server/watch mode");
    expect(generateBootcamp(facts, mockOptions)).not.toContain("Run the dev server:");
  });

  it.each([
    ["dev:web", "node app.js"],
    ["launch", "npm run dev -- --port 4000"],
    ["launch", "pnpm run app:dev"],
    ["launch", "yarn start"],
    ["launch", "bun run 'dev:web'"],
    ["launch", "make serve"],
    ["launch", "just watch"],
    ["launch", "task app:dev"],
    ["launch", "poetry run serve"],
    ["launch", "uv run --frozen --group dev uvicorn app:app"],
    ["launch", "npx vite"],
    ["launch", "python manage.py runserver"],
    ["Preview docs", "python3 -m http.server 8000"],
    ["server", "node app.js"],
    ["launch", "npm run server"],
    ["dev", "uv run dev-tools.py"],
    ["launch", "uv run ./node_modules/.bin/vite"],
    ["launch", "dotnet watch"],
  ])("recognizes the development role of %s / %s", (name, command) => {
    const facts = structuredClone(mockFacts);
    facts.quickstart.commands = [{ name, command, source: "README.md" }];
    expect(generateOnboarding(facts)).toContain(`Start the dev server/watch mode (\`${command}\`)`);
    expect(generateBootcamp(facts, mockOptions)).toContain(`Run the dev server: \`${command}\``);
  });

  it.each([
    ["unit tests", "python -m unittest"],
    ["verify", "npm run test:unit"],
    ["verify", "uv run --group dev pytest"],
    ["verify", "poetry run pytest"],
    ["verify", "cargo test"],
    ["verify", "go test ./..."],
    ["verify", "npx playwright test"],
    ["verify", "npm run test:watch"],
    ["verify", "npm run 'test:unit'"],
    ["verify", "npm run watch:test-build"],
    ["unit tests", "task watch:unit:build"],
  ])("selects real test commands %s / %s", (name, command) => {
    const facts = structuredClone(mockFacts);
    facts.quickstart.commands = [{ name, command, source: "README.md" }];
    const result = generateOnboarding(facts);
    expect(result).toContain(`## Running Tests\n\n\`\`\`bash\n${command}\n\`\`\``);
    expect(result).not.toContain("Start the dev server/watch mode");
  });

  it.each([
    ["latest", "echo latest"],
    ["contest", "node contest.js"],
    ["install", "pip install pytest"],
    ["prepare", "cp ./test/fixtures ./output"],
    ["test", "vitest --version"],
    ["prepare", "npm run build:test-fixtures"],
    ["prepare", "make build-test-fixtures"],
  ])("does not invent a test role from %s / %s", (name, command) => {
    const facts = structuredClone(mockFacts);
    facts.quickstart.commands = [{ name, command, source: "README.md" }];
    expect(generateOnboarding(facts)).toContain("*No test command detected*");
  });

  it("uses a real build/test command for verification instead of the first setup command", () => {
    const facts = structuredClone(mockFacts);
    facts.quickstart.commands = [
      { name: "install", command: "uv sync --group dev", source: "README.md" },
      { name: "compile", command: "cargo build", source: "README.md" },
    ];
    const result = generateBootcamp(facts, mockOptions);
    expect(result).toContain("Build/verify: `cargo build`");
    expect(result).not.toContain("Build/verify: `uv sync");
  });

  it("keeps development build variants in build verification", () => {
    const facts = structuredClone(mockFacts);
    facts.quickstart.commands = [
      { name: "compile", command: "npm run dev:build", source: "package.json" },
    ];
    expect(generateBootcamp(facts, mockOptions)).toContain("Build/verify: `npm run dev:build`");
    expect(generateOnboarding(facts)).toContain("*No test command detected*");
  });

  it("does not infer build verification from a Poetry filename", () => {
    const facts = structuredClone(mockFacts);
    facts.quickstart.commands = [
      { name: "inspect", command: "poetry run build-tools.py", source: "README.md" },
    ];
    expect(generateBootcamp(facts, mockOptions)).not.toContain("Build/verify: `poetry run");
    facts.quickstart.commands[0].name = "build";
    expect(generateBootcamp(facts, mockOptions)).toContain(
      "Build/verify: `poetry run build-tools.py`"
    );
  });
  it("includes clone instructions", () => {
    const result = generateOnboarding(mockFacts);
    expect(result).toContain("git clone");
    expect(result).toContain("test/repo");
    expect(result).toContain("git clone https://github.com/test/repo.git\ncd repo");
  });

  it.each([
    "https://github.com/owner/project",
    "https://gitlab.com/group/team/project",
    "https://bitbucket.org/team/project",
  ])("uses the actual remote and scoped checkout for %s", (url) => {
    const repoInfo = { ...parseGitHubUrl(url), sourcePathPrefix: "packages/my app" };
    const result = generateOnboarding(mockFacts, undefined, { repoInfo });
    expect(result).toContain(
      `git clone --branch 'main' -- '${url}.git'\ncd -- 'project/packages/my app'`
    );
    expect(result).not.toContain("git clone https://github.com/test/repo");
    expect(result).not.toContain("cd team");
    expect(result).toContain("Check existing repository issues");
    expect(result).not.toContain("Check existing issues on GitHub");
  });

  it.each(["main", "master", "local", "release/v2", "feature's $branch"])(
    "preserves the analyzed remote branch %s without changing documented commands",
    (branch) => {
      const facts = structuredClone(mockFacts);
      facts.quickstart.commands = facts.quickstart.commands.filter(
        (command) => command.name !== "install"
      );
      facts.quickstart.commands.push({
        name: "install",
        command: "npm ci --ignore-scripts",
        source: "README.md",
      });
      const repoInfo = { ...parseGitHubUrl("owner/project"), branch };
      const result = generateOnboarding(facts, undefined, { repoInfo });
      const quoted = "'" + branch.replace(/'/g, `'"'"'`) + "'";
      expect(result).toContain(
        `git clone --branch ${quoted} -- 'https://github.com/owner/project.git'`
      );
      expect(result).toContain("# Install dependencies\nnpm ci --ignore-scripts");
    }
  );

  it("uses an explicit analyzed tag when Git reports detached HEAD and retains .git URLs", () => {
    const repoInfo = {
      ...parseGitHubUrl("owner/project"),
      url: "https://github.com/owner/project.git",
      branch: "HEAD",
    };
    const result = generateOnboarding(mockFacts, undefined, { repoInfo, ref: "v2.0" });
    expect(result).toContain("git clone --branch 'v2.0' -- 'https://github.com/owner/project.git'");
    expect(result).not.toContain(".git.git");
  });

  it.each(["", "HEAD"])("does not invent a clone ref from %j", (branch) => {
    const repoInfo = { ...parseGitHubUrl("owner/project"), branch };
    expect(generateOnboarding(mockFacts, undefined, { repoInfo })).toContain(
      "git clone -- 'https://github.com/owner/project.git'"
    );
  });

  it("keeps explicit ref metadata out of local checkout instructions", () => {
    const repoInfo = {
      ...parseGitHubUrl("owner/project"),
      url: "file:///checkout",
      branch: "release/v2",
    };
    const result = generateOnboarding(mockFacts, undefined, {
      repoInfo,
      ref: "v2.0",
      localPath: "/checkout",
    });
    expect(result).toContain("cd -- '/checkout'");
    expect(result).not.toContain("git clone");
    expect(result).not.toContain("--branch");
  });

  it("uses an existing local scope and quotes shell metacharacters", () => {
    const result = generateOnboarding(mockFacts, undefined, {
      repoInfo: {
        ...parseGitHubUrl("owner/project"),
        url: "file:///checkout",
        sourcePathPrefix: "packages/app",
      },
      localPath: "/checkout/My app's $data;folder",
    });
    expect(result).toContain("## Checkout & Install");
    expect(result).toContain(`cd -- '/checkout/My app'"'"'s $data;folder'`);
    expect(result).not.toContain("git clone");
    expect(result).not.toContain("github.com/local/");
  });

  it("retains literal POSIX backslashes and formats Windows paths for the Bash instructions", () => {
    const repoInfo = { ...parseGitHubUrl("owner/project"), url: "file:///checkout" };
    expect(
      generateOnboarding(mockFacts, undefined, { repoInfo, localPath: "/checkout/back\\slash" })
    ).toContain("cd -- '/checkout/back\\slash'");
    expect(
      generateOnboarding(mockFacts, undefined, { repoInfo, localPath: "C:\\Users\\Arthur\\My app" })
    ).toContain("cd -- 'C:/Users/Arthur/My app'");
  });

  it("uses the local URL and selected prefix when no explicit checkout path is supplied", () => {
    const root = join(tmpdir(), "My app#notes");
    const result = generateOnboarding(mockFacts, undefined, {
      repoInfo: {
        ...parseGitHubUrl("owner/project"),
        url: pathToFileURL(root).href,
        sourcePathPrefix: "packages/my app",
      },
    });
    const selectedPath = join(root, "packages/my app");
    const bashPath = /^[A-Za-z]:\\/.test(selectedPath)
      ? selectedPath.replace(/\\/g, "/")
      : selectedPath;
    expect(result).toContain(`cd -- '${bashPath}'`);
    expect(result).not.toContain("My%20app%23notes");
    expect(result).not.toContain("git clone");
  });

  it("includes commands", () => {
    const result = generateOnboarding(mockFacts);
    expect(result).toContain("npm install");
    expect(result).toContain("npm run dev");
  });

  it.each(["npm", "pnpm", "yarn", "bun"])(
    "retains the known %s installation convention without a documented install command",
    (packageManager) => {
      const facts = structuredClone(mockFacts);
      facts.stack.packageManager = packageManager;
      facts.quickstart.commands = facts.quickstart.commands.filter((c) => c.name !== "install");
      expect(generateOnboarding(facts)).toContain(
        `# Install dependencies\n${packageManager} install`
      );
    }
  );

  it.each(["pip", "cargo", "poetry", "uv", "custom-tool", null])(
    "uses setup documentation instead of inventing an install command for %s",
    (packageManager) => {
      const facts = structuredClone(mockFacts);
      facts.stack.packageManager = packageManager;
      facts.quickstart.commands = [{ name: "test", command: "make test", source: "README.md" }];
      const result = generateOnboarding(facts);
      expect(result).toContain(
        "cd repo\n```\n\nFollow the repository's README or contribution guide"
      );
      expect(result).not.toContain("# Install dependencies");
      expect(result).not.toContain(`${packageManager || "npm"} install`);
      expect(result).toContain("make test");
      const html = markdownToHtml(result);
      expect(html).toContain("<p>Follow the repository's README or contribution guide");
    }
  );

  it.each(["pip", "cargo", "poetry", "uv", null])(
    "preserves documented installation commands verbatim for %s",
    (packageManager) => {
      const facts = structuredClone(mockFacts);
      facts.stack.packageManager = packageManager;
      const command = "python3 -m venv '.venv'\npython3 -m pip install -r 'requirements dev.txt'";
      facts.quickstart.commands = [{ name: "install", command, source: "README.md" }];
      expect(generateOnboarding(facts)).toContain(`# Install dependencies\n${command}\n\`\`\``);
    }
  );

  it("includes common errors", () => {
    const result = generateOnboarding(mockFacts);
    expect(result).toContain("Port already in use");
  });

  it("includes test command", () => {
    const result = generateOnboarding(mockFacts);
    expect(result).toContain("npm test");
  });

  it("includes audience-specific onboarding journey", () => {
    const result = generateOnboarding(mockFacts, { audience: "frontend" });
    expect(result).toContain("Frontend Start Here");
    expect(result).toContain("Suggested first tasks");
  });
});

describe("generateArchitecture", () => {
  it("includes overview", () => {
    const result = generateArchitecture(mockFacts);
    expect(result).toContain("Express server with TypeScript");
  });

  it("includes components", () => {
    const result = generateArchitecture(mockFacts);
    expect(result).toContain("API Layer");
    expect(result).toContain("Core Logic");
  });

  it("draws only the imports found between components", () => {
    const result = generateArchitecture(mockFacts, undefined, undefined, [
      { from: 0, to: 1, files: 3 },
    ]);
    expect(result).toContain("## System Diagram");
    expect(result).toContain('C0["API Layer"]');
    expect(result).toContain('C1["Core Logic"]');
    expect(result.match(/^ {4}C\d+ --> C\d+$/gm)).toEqual(["    C0 --> C1"]);
  });

  it("draws no diagram when no import between components is known", () => {
    const result = generateArchitecture(mockFacts);
    expect(result).toContain("## Components");
    expect(result).not.toContain("System Diagram");
    expect(result).not.toContain("```mermaid");
  });

  it("escapes quotes in component names for Mermaid", () => {
    const facts = structuredClone(mockFacts);
    facts.architecture.components[0].name = 'The "fast"\npath';
    const result = generateArchitecture(facts, undefined, undefined, [
      { from: 0, to: 1, files: 1 },
    ]);
    expect(result).toContain('C0["The #quot;fast#quot; path"]');
  });

  it("says where to change only what the repository has", () => {
    const facts = structuredClone(mockFacts);
    facts.structure.keyDirs = [{ path: "docs/", purpose: "Project documentation" }];
    facts.structure.testDirs = [];
    facts.ci.workflows = [];
    facts.stack.buildSystem = "make";
    expect(generateArchitecture(facts)).not.toContain("Where to Change What");
    expect(generateArchitecture(mockFacts)).toContain("Where to Change What");
  });

  it("includes data flow", () => {
    const result = generateArchitecture(mockFacts);
    expect(result).toContain("Request -> Router");
  });

  it("includes audience-specific architecture focus", () => {
    const result = generateArchitecture(mockFacts, { audience: "sre" });
    expect(result).toContain("Operations & Reliability Focus");
    expect(result).toContain(".github/workflows/ci.yml");
  });
});

describe("generateCodemap", () => {
  it("includes entrypoints", () => {
    const result = generateCodemap(mockFacts);
    expect(result).toContain("src/index.ts");
  });

  it("includes key directories", () => {
    const result = generateCodemap(mockFacts);
    expect(result).toContain("src/");
    expect(result).toContain("test/");
  });

  it("includes reading order", () => {
    const result = generateCodemap(mockFacts);
    expect(result).toContain("Reading Order");
  });

  it("names no entry point when none was detected", () => {
    const facts = structuredClone(mockFacts);
    facts.structure.entrypoints = [];
    const result = generateCodemap(facts);
    expect(result).toContain("No entry point was detected.");
    expect(result).not.toContain("main entry point");
    expect(result).toContain("1. Start with the README\n2. Trace through one user flow");
  });
});

describe("generateDiagrams", () => {
  it("draws the workflows and triggers that exist, not a generic pipeline", () => {
    const facts = structuredClone(mockFacts);
    facts.ci.workflows = [
      { name: "Tests", file: "tests.yml", triggers: ["push", "pull_request"], mainSteps: [] },
      { name: "Release", file: "release.yml", triggers: ["push"], mainSteps: [] },
      { name: "Unknown", file: "unknown.yml", triggers: [], mainSteps: [] },
    ];
    const result = generateDiagrams(facts);
    expect(result).toContain("## CI Workflows");
    expect(result.match(/T\d+ --> W\d+/g)).toEqual(["T0 --> W0", "T1 --> W0", "T0 --> W1"]);
    expect(result).not.toMatch(/Deploy|Tests Pass|Unknown/);
  });

  it("says so when nothing is known to draw from", () => {
    const facts = structuredClone(mockFacts);
    facts.ci.workflows = [];
    facts.structure.keyDirs = [];
    const result = generateDiagrams(facts);
    expect(result).toContain("No diagram could be drawn");
    expect(result).not.toContain("```mermaid");
  });
});

describe("commands of another ecosystem than the main language", () => {
  const djangoLike = () => {
    const facts = structuredClone(mockFacts);
    facts.stack.languages = ["Python", "JavaScript"];
    facts.quickstart.commands = [{ name: "test", command: "npm run test", source: "package.json" }];
    return facts;
  };
  const note = "It comes from `package.json`, so it may not cover the Python code.";

  it("says the command may not cover the main language", () => {
    expect(generateOnboarding(djangoLike())).toContain(note);
    expect(generateBootcamp(djangoLike(), mockOptions)).toContain(note);
  });

  it("prefers a command that covers the main language", () => {
    const facts = djangoLike();
    facts.quickstart.commands.push({ name: "test", command: "make test", source: "Makefile" });
    const result = generateOnboarding(facts);
    expect(result).toMatch(/Running Tests\s+```bash\nmake test\n```/);
    expect(result).not.toContain("may not cover");
  });

  it("does not suggest web tooling or hot reload for a repository without them", () => {
    const facts = djangoLike();
    facts.stack.languages = ["Python"];
    facts.contrib.codeStyle = "";
    const result = generateOnboarding(facts);
    expect(result).not.toContain("ESLint");
    expect(result).not.toContain("hot-reload");
  });
});

describe("generateFirstTasks", () => {
  it("numbers sections in display order while recommending by audience priority", () => {
    const firstTasks = [
      {
        ...mockFacts.firstTasks[0],
        title: "Server feature",
        difficulty: "advanced" as const,
        category: "feature" as const,
        files: ["src/server.ts"],
      },
      {
        ...mockFacts.firstTasks[0],
        title: "Setup notes",
        difficulty: "beginner" as const,
        category: "docs" as const,
        files: ["README.md"],
      },
      {
        ...mockFacts.firstTasks[0],
        title: "Request test",
        difficulty: "beginner" as const,
        category: "test" as const,
        files: ["test/request.ts"],
      },
    ];
    const input = { ...mockFacts, firstTasks };
    const picks = getFirstTaskRecommendations(input, { audience: "backend" });
    expect(picks.map(({ title, taskNumber }) => [title, taskNumber])).toEqual([
      ["Server feature", 3],
      ["Request test", 1],
      ["Setup notes", 2],
    ]);
    const doc = generateFirstTasks(input, { audience: "backend" });
    expect(doc.indexOf("### 1. Request test")).toBeLessThan(doc.indexOf("### 2. Setup notes"));
    expect(doc.indexOf("### 2. Setup notes")).toBeLessThan(doc.indexOf("### 3. Server feature"));
    expect(input.firstTasks.map((task) => task.title)).toEqual([
      "Server feature",
      "Setup notes",
      "Request test",
    ]);
  });

  it("gives repeated task objects separate section numbers and respects minimal style limits", () => {
    const task = { ...mockFacts.firstTasks[0], title: "Repeated task" };
    const input = { ...mockFacts, firstTasks: [task, task, task, task] };
    const picks = getFirstTaskRecommendations(input, { style: "minimal", audience: "all" });
    expect(picks.map((task) => task.taskNumber)).toEqual([1, 2, 3]);
    const doc = generateFirstTasks(input, { style: "minimal", audience: "all" });
    expect(doc).toContain("### 3. Repeated task");
    expect(doc).not.toContain("### 4.");
  });

  it("does not recommend tasks when no task sections are generated", () => {
    expect(getFirstTaskRecommendations({ ...mockFacts, firstTasks: [] })).toEqual([]);
  });

  it("retains the complete formatted task heading identity", () => {
    const input = {
      ...mockFacts,
      firstTasks: [{ ...mockFacts.firstTasks[0], title: "Fix **retry** & `timeout` behavior" }],
    };
    const [pick] = getFirstTaskRecommendations(input);
    expect(pick.taskHeadingHtml).toBe(
      '<h3 id="1-fix-retry-timeout-behavior">1. Fix <strong>retry</strong> &amp; <code>timeout</code> behavior</h3>'
    );
  });
  it("groups by difficulty", () => {
    const result = generateFirstTasks(mockFacts);
    expect(result).toContain("Beginner Tasks");
    expect(result).toContain("Intermediate Tasks");
  });

  it("includes task details", () => {
    const result = generateFirstTasks(mockFacts);
    expect(result).toContain("Add README badge");
    expect(result).toContain("Easy first contribution");
  });

  it("includes files to look at", () => {
    const result = generateFirstTasks(mockFacts);
    expect(result).toContain("README.md");
  });

  it("includes audience-specific first-task picks", () => {
    const result = generateFirstTasks(mockFacts, { audience: "backend" });
    expect(result).toContain("Backend-first task picks");
    expect(result).toContain("Add unit test");
  });

  it("limits and simplifies tasks for minimal style", () => {
    const expandedFacts = {
      ...mockFacts,
      firstTasks: Array.from({ length: 6 }, (_, i) => ({
        title: `Task ${i + 1}`,
        description: `Description ${i + 1}`,
        difficulty: (i % 3 === 0 ? "beginner" : i % 3 === 1 ? "intermediate" : "advanced") as
          "beginner" | "intermediate" | "advanced",
        category: "docs" as const,
        files: [`file-${i + 1}.ts`],
        why: `Why ${i + 1}`,
      })),
    };

    const minimal = generateFirstTasks(expandedFacts, { audience: "backend", style: "minimal" });
    const corporate = generateFirstTasks(expandedFacts, {
      audience: "backend",
      style: "corporate",
    });

    expect((minimal.match(/^### /gm) || []).length).toBe(3);
    expect(minimal).not.toContain("Why this matters");
    expect(corporate).toContain("Why this matters");
  });
});

describe("generateRunbook", () => {
  it("includes deployment steps for services", () => {
    const result = generateRunbook(mockFacts);
    expect(result).toContain("Deployment");
    expect(result).toContain("Build");
    expect(result).toContain("Deploy to K8s");
  });

  it("includes observability info", () => {
    const result = generateRunbook(mockFacts);
    expect(result).toContain("Prometheus");
  });

  it("shows library message when not applicable", () => {
    const libraryFacts = {
      ...mockFacts,
      runbook: { applicable: false },
    };
    const result = generateRunbook(libraryFacts);
    expect(result).toContain("library/tool");
    expect(result).not.toContain("Deploy to K8s");
  });

  it("shows library message when runbook is empty", () => {
    const noRunbookFacts = {
      ...mockFacts,
      runbook: undefined,
    };
    const result = generateRunbook(noRunbookFacts);
    expect(result).toContain("library/tool");
  });
});

describe("edge cases", () => {
  it("handles empty languages array", () => {
    const emptyLanguages = {
      ...mockFacts,
      stack: { ...mockFacts.stack, languages: [] },
    };
    const result = generateBootcamp(emptyLanguages, mockOptions);
    expect(result).toContain("Bootcamp");
  });

  it("handles empty frameworks array", () => {
    const noFrameworks = {
      ...mockFacts,
      stack: { ...mockFacts.stack, frameworks: [] },
    };
    const result = generateBootcamp(noFrameworks, mockOptions);
    expect(result).toContain("Bootcamp");
  });

  it("handles empty commands array", () => {
    const noCommands = {
      ...mockFacts,
      quickstart: { ...mockFacts.quickstart, commands: [] },
    };
    const result = generateOnboarding(noCommands);
    expect(result).toContain("Onboarding");
  });

  it("handles empty firstTasks array", () => {
    const noTasks = {
      ...mockFacts,
      firstTasks: [],
    };
    const result = generateFirstTasks(noTasks);
    expect(result).toContain("First Tasks");
  });

  it("handles empty components array", () => {
    const noComponents = {
      ...mockFacts,
      architecture: { ...mockFacts.architecture, components: [] },
    };
    const result = generateArchitecture(noComponents);
    expect(result).toContain("Architecture");
  });

  it("handles empty keyDirs array", () => {
    const noDirs = {
      ...mockFacts,
      structure: { ...mockFacts.structure, keyDirs: [] },
    };
    const result = generateCodemap(noDirs);
    expect(result).toContain("Code Map");
  });

  it("handles special characters in repo name", () => {
    const specialName = {
      ...mockFacts,
      repoName: "@org/my-package",
    };
    const result = generateBootcamp(specialName, mockOptions);
    expect(result).toContain("@org/my-package");
  });

  it("handles very long description", () => {
    const longDesc = {
      ...mockFacts,
      description: "A".repeat(1000),
    };
    const result = generateBootcamp(longDesc, mockOptions);
    expect(result.length).toBeGreaterThan(1000);
  });

  it("handles different audience options", () => {
    const audiences: Array<"backend" | "frontend" | "sre"> = ["backend", "frontend", "sre"];
    for (const audience of audiences) {
      const opts = { ...mockOptions, audience };
      const result = generateBootcamp(mockFacts, opts);
      expect(result).toContain("Bootcamp");
    }
  });

  it("handles different focus options", () => {
    const focusTypes: Array<"onboarding" | "architecture" | "contributing" | "all"> = [
      "onboarding",
      "architecture",
      "contributing",
      "all",
    ];
    for (const focus of focusTypes) {
      const opts = { ...mockOptions, focus };
      const result = generateBootcamp(mockFacts, opts);
      expect(result).toContain("Bootcamp");
    }
  });

  it("handles missing confidence field", () => {
    const noConfidence = {
      ...mockFacts,
      confidence: undefined,
    };
    const result = generateBootcamp(noConfidence, mockOptions);
    expect(result).toContain("Bootcamp");
  });

  it("handles all difficulty levels in tasks", () => {
    const allDifficulties = {
      ...mockFacts,
      firstTasks: [
        {
          title: "Easy",
          description: "d",
          difficulty: "beginner" as const,
          category: "docs" as const,
          files: [],
          why: "w",
        },
        {
          title: "Medium",
          description: "d",
          difficulty: "intermediate" as const,
          category: "test" as const,
          files: [],
          why: "w",
        },
        {
          title: "Hard",
          description: "d",
          difficulty: "advanced" as const,
          category: "feature" as const,
          files: [],
          why: "w",
        },
      ],
    };
    const result = generateFirstTasks(allDifficulties);
    expect(result).toContain("Beginner");
    expect(result).toContain("Intermediate");
    expect(result).toContain("Advanced");
  });

  it("handles incidents in runbook", () => {
    const result = generateRunbook(mockFacts);
    expect(result).toContain("High latency");
    expect(result).toContain("database connections");
  });
});

describe("scoped remote documentation links", () => {
  it("links architecture, codemap and first tasks to the package while keeping displayed paths relative", () => {
    const repoInfo = {
      owner: "owner",
      repo: "project",
      fullName: "owner/project",
      url: "https://github.com/owner/project",
      branch: "main",
      host: "github.com",
      sourcePathPrefix: "packages/app",
    };
    const facts = {
      ...mockFacts,
      firstTasks: [
        {
          title: "Fix entry",
          description: "Fix entry",
          why: "Learn",
          difficulty: "beginner" as const,
          category: "bug-fix" as const,
          files: ["src/index.ts"],
        },
      ],
    };
    const expected =
      "[`src/index.ts`](https://github.com/owner/project/blob/main/packages/app/src/index.ts)";
    expect(generateArchitecture(facts, undefined, repoInfo)).toContain(expected);
    expect(generateCodemap(facts, repoInfo)).toContain(expected);
    expect(generateFirstTasks(facts, undefined, undefined, repoInfo)).toContain(expected);
  });
});

describe("generated HTML source links", () => {
  it("keeps bracketed route sources clickable with code formatting", () => {
    const path = "src/routes/[id]/page.ts";
    const facts: RepoFacts = {
      ...mockFacts,
      structure: {
        ...mockFacts.structure,
        entrypoints: [{ path, type: "web", description: "Dynamic route" }],
      },
    };
    const repoInfo = {
      owner: "owner",
      repo: "project",
      fullName: "owner/project",
      url: "https://github.com/owner/project",
      branch: "main",
      host: "github.com",
      sourcePathPrefix: "packages/app",
    };
    const html = markdownToHtml(generateCodemap(facts, repoInfo));
    expect(html).toContain(
      '<a href="https://github.com/owner/project/blob/main/packages/app/src/routes/%5Bid%5D/page.ts"><code>src/routes/[id]/page.ts</code></a>'
    );
  });
});

describe("literal generated command presentation", () => {
  const commands = [
    "npm run test",
    "npm run 'test`literal`'",
    "npm run 'dev```literal```'",
    "npm run 'test  unit'",
    "printf '%s\\n' 'first\n```\nlast'",
    "printf '%s' '<img src=x onerror=alert(1)>&'",
    "echo '[source](./ONBOARDING.md)'",
    "echo 'left|right'",
    "  npm run test  ",
    "printf 'literal'  ",
    "`literal`",
    "printf 'first\r\nsecond'",
    "printf 'first\rsecond'",
    "npm run 'test\tunit'",
  ];
  const codePayloads = (html: string) =>
    [...html.matchAll(/<code(?: [^>]*)?>([\s\S]*?)<\/code>/g)].map((match) =>
      match[1]
        .replaceAll("&#13;", "\r")
        .replaceAll("&quot;", '"')
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&amp;", "&")
    );

  it.each(["npm", "pnpm", "yarn", "bun"] as const)(
    "keeps detected %s script labels from swallowing their own and following commands",
    (manager) => {
      const names = [
        "test\n```\nunit",
        "test`literal`",
        "dev```literal```",
        "test\r\nunit",
        "test\runit",
        "test\tunit",
        "test  unit",
        "--test",
        "test",
      ];
      const detected = parsePackageJsonScripts(
        JSON.stringify({ scripts: Object.fromEntries(names.map((name) => [name, "echo marker"])) }),
        manager
      );
      const facts: RepoFacts = {
        ...mockFacts,
        quickstart: { ...mockFacts.quickstart, commands: detected },
      };
      const original = JSON.stringify(facts.quickstart.commands);
      const markdown = generateOnboarding(facts);
      for (const html of [
        markdownToHtml(markdown),
        convertToHtml(markdown, "Guide"),
        convertToPdf(markdown, "Guide"),
      ]) {
        for (const task of detected) expect(codePayloads(html)).toContain(task.command);
        for (const name of names.filter((name) => /[\r\n]/.test(name))) {
          expect(codePayloads(html)).toContain(JSON.stringify(name));
        }
        expect(codePayloads(html)).toContain("test`literal`");
        expect(codePayloads(html)).toContain("dev```literal```");
        expect(html).toContain('id="development-loop"');
        expect(html).toContain('id="running-tests"');
        expect(html).toContain('id="getting-help"');
      }
      expect(JSON.stringify(facts.quickstart.commands)).toBe(original);
      expect(detected.map((task) => task.name)).toEqual(names);
      expect(markdown).toContain("### test\n");
    }
  );

  it.each(commands)("preserves original command %j in every affected guide format", (command) => {
    const facts: RepoFacts = {
      ...mockFacts,
      quickstart: {
        ...mockFacts.quickstart,
        commands: ["build", "test", "dev"].map((name) => ({ name, command, source: "README.md" })),
      },
      runbook: { ...mockFacts.runbook!, applicable: false },
    };
    const before = JSON.stringify(facts);
    // A build-only runbook must use a build invocation rather than a test invocation
    // mislabeled "build". Keep the original literal cases in the other guides.
    const runbookCommand =
      new Map([
        ["npm run test", "npm run build"],
        ["npm run 'test  unit'", "npm run 'build  unit'"],
        ["  npm run test  ", "  npm run build  "],
        ["npm run 'test\tunit'", "npm run 'build\tunit'"],
      ]).get(command) ?? command;
    const runbookFacts: RepoFacts = {
      ...facts,
      quickstart: {
        ...facts.quickstart,
        commands: [{ name: "build", command: runbookCommand, source: "README.md" }],
      },
    };
    const runbookBefore = JSON.stringify(runbookFacts);
    for (const { markdown, expectedCommand } of [
      { markdown: generateBootcamp(facts, makeOptions()), expectedCommand: command },
      { markdown: generateOnboarding(facts), expectedCommand: command },
      { markdown: generateRunbook(runbookFacts), expectedCommand: runbookCommand },
    ]) {
      for (const html of [
        markdownToHtml(markdown),
        convertToHtml(markdown, "Guide"),
        convertToPdf(markdown, "Guide"),
      ]) {
        expect(codePayloads(html)).toContain(expectedCommand);
        expect(html).not.toContain("<img src=x");
        expect(html).not.toContain('<a href="./ONBOARDING.md">source</a>');
      }
    }
    expect(JSON.stringify(facts)).toBe(before);
    expect(JSON.stringify(runbookFacts)).toBe(runbookBefore);
  });

  it("retains a multiline verification command outside the limited summary", () => {
    const command = "printf 'first\n```\nlast'";
    const facts: RepoFacts = {
      ...mockFacts,
      quickstart: {
        ...mockFacts.quickstart,
        commands: [
          ...Array.from({ length: 5 }, (_, i) => ({
            name: "unrelated" + i,
            command: "echo literal" + i,
            source: "README.md",
          })),
          { name: "dev", command, source: "README.md" },
        ],
      },
    };
    const markdown = generateBootcamp(facts, makeOptions());
    expect(markdown).toContain("Run the dev server using the command below");
    expect(markdown).toContain("**Command for step 2:**");
    expect(codePayloads(markdownToHtml(markdown))).toContain(command);
  });
});
