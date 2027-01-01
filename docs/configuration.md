# Configuration & Plugins

## Config Files (`.bootcamprc` / `bootcamp.config.*`)

Scaffold a starter config in your project root with `bootcamp init`. Supported filenames:

- `.bootcamprc`, `.bootcamprc.json`, `.bootcamprc.yaml`, `.bootcamprc.yml`, `.bootcamprc.js`, `.bootcamprc.ts`
- `bootcamp.config.json`, `bootcamp.config.js`, `bootcamp.config.ts`
- `.bootcamp.json`, or a `"bootcamp"` key in `package.json`

Option precedence: **explicit CLI flag > config `defaults` > built-in defaults**.

JS/TS config files run code, so only the full generate command (`bootcamp <url>`) imports them. Standalone report commands (`scan`, `security`, `deps`, and the rest), `bootcamp ask`, and the read-only `bootcamp mcp` tools often run on untrusted checkouts, such as CI on pull requests, so they read only data config (JSON, YAML, `.bootcamprc`, or the `package.json` key) and never import `.js`/`.ts` config. Put `hosts` in a data config file, or pass `--host-provider`, when those commands need it. When a JS/TS config is present, `repo_facts` in `bootcamp mcp` skips cached model facts instead of guessing the config that produced them.

```ts
export default {
  defaults: {
    audience: "all",
    focus: "all",
    style: "oss",
    model: "gpt-6.2-sol", // Optional; omit for catalog-based selection
    maxFiles: 50000,
  },
  // Overrides parts of the style chosen above
  customStyle: {
    emoji: true,
    firstTasksCount: 10,
  },
  hosts: {
    // Map self-hosted Git Enterprise hosts to a provider ("github" | "gitlab" | "bitbucket" | "azure-devops")
    "git.corp.example": "github",
    "gitlab.internal.example": "gitlab",
  },
  plugins: [],
  prompts: {
    // Replaces the built-in instructions for the AI. To add to them instead,
    // use .bootcamp-prompts.md (below).
    // system: "You are a helpful assistant for onboarding developers.",
  },
  output: {
    excludeDocs: ["RUNBOOK.md"],
  },
};
```

## Repository Prompts (`.bootcamp-prompts.md`)

Add a `.bootcamp-prompts.md` file to the target repository to guide the analysis and interactive agents with repo-specific focus areas, terminology, and onboarding notes (appended to the system prompt, max 8 KB). Override the path with `--repo-prompts <path>`:

```bash
bootcamp https://github.com/owner/repo --repo-prompts ./my-prompts.md
```

Example `.bootcamp-prompts.md`:

```markdown
## Focus Areas

- Pay special attention to the plugin architecture in src/plugins/
- The event bus in src/events/ is central to the system

## Terminology

- "Widget" refers to UI components in our domain
- "Pipeline" is our term for the data processing chain

## Onboarding Notes

- New developers should start with the src/core/ module
- Ignore the legacy/ directory — it is scheduled for removal
```

## Plugin System

Plugins hook into three typed stages (see [ADR 0004](./adr/0004-evolve-plugin-system.md)):

- **Analyzer plugins** via `analyze(...)` — enrich `RepoFacts` and add documents
- **Formatter plugins** via `formatDocuments(...)` — transform generated documents
- **Output target plugins** via `writeOutput(...)` — publish or store outputs elsewhere

List plugins in `plugins` in your Bootcamp config. Dot-prefixed paths resolve from the working directory, native absolute paths are literal filesystem paths (including spaces, `#`, and `%`), bare specifiers use Node module resolution, and explicit `file:` URLs preserve URL semantics.

```ts
export default {
  name: "my-plugin",
  version: "1.0.0",
  analyze: async (repoPath, scanResult, facts, options) => ({
    docs: [{ name: "CUSTOM.md", content: "..." }],
    extraData: { customMetric: 42 },
  }),
};
```
