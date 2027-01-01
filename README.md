# Repo Bootcamp

<div align="center">

```
╦═╗╔═╗╔═╗╔═╗  ╔╗ ╔═╗╔═╗╔╦╗╔═╗╔═╗╔╦╗╔═╗
╠╦╝║╣ ╠═╝║ ║  ╠╩╗║ ║║ ║ ║ ║  ╠═╣║║║╠═╝
╩╚═╚═╝╩  ╚═╝  ╚═╝╚═╝╚═╝ ╩ ╚═╝╩ ╩╩ ╩╩
```

**Turn any GitHub, GitLab, Bitbucket, Azure DevOps, or self-hosted Git repository into a Day 1 onboarding kit**

[![GitHub Copilot SDK Contest Award](https://img.shields.io/badge/GitHub%20Copilot%20SDK-Contest%20Award%20Winner%20🏆-gold?style=for-the-badge&logo=github&logoColor=white)](https://github.com/features/copilot)

### 🏆 One of the Winners of the GitHub Copilot SDK Contest

[![Built with Copilot SDK](https://img.shields.io/badge/Built%20with-Microsoft%20Copilot%20SDK-8957e5?logo=github&logoColor=white)](https://github.com/microsoft/copilot-sdk)
[![CI](https://github.com/Arthur742Ramos/repo-bootcamp/actions/workflows/ci.yml/badge.svg)](https://github.com/Arthur742Ramos/repo-bootcamp/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/repo-bootcamp)](https://www.npmjs.com/package/repo-bootcamp)
[![npm downloads](https://img.shields.io/npm/dm/repo-bootcamp)](https://www.npmjs.com/package/repo-bootcamp)
[![npm provenance](https://img.shields.io/badge/npm-provenance-enabled-2ea44f?logo=npm)](https://docs.npmjs.com/generating-provenance-statements)
[![codecov](https://codecov.io/gh/Arthur742Ramos/repo-bootcamp/branch/main/graph/badge.svg)](https://codecov.io/gh/Arthur742Ramos/repo-bootcamp)
[![Node.js](<https://img.shields.io/badge/node-22.x%20(%3E%3D22.18)%20%7C%20%3E%3D24-brightgreen>)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-6.0-blue)](https://www.typescriptlang.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

[Quick Start](#quick-start) • [Generated Docs](#generated-documentation) • [CLI Reference](./docs/cli-reference.md) • [GitHub Action](#github-action) • [MCP Server](#mcp-server) • [API](./docs/api-reference.md)

</div>

---

## What It Does

**Repo Bootcamp** combines deterministic static analyzers with your choice of AI agent (Copilot SDK, Codex, Claude Code, or a custom local command) to turn a repository into an interconnected, evidence-verified Day 1 onboarding kit — or run completely offline with `--no-ai`.

```bash
# Full AI-powered onboarding kit
bootcamp https://github.com/sindresorhus/ky

# Offline deterministic onboarding kit + coding-agent context docs
bootcamp ./my-repo --no-clone --no-ai --agent-instructions both

# Single-scan CI readiness dashboard (or SARIF 2.1.0 security report)
bootcamp scan . --check --min-score 70
bootcamp security . --format sarif > bootcamp.sarif
```

<div align="center">

https://github.com/Arthur742Ramos/repo-bootcamp/raw/main/media/demo-sonnet.mp4

_Generate comprehensive onboarding docs in under 60 seconds_

</div>

## Choose your AI agent

Copilot remains the default and continues to use its repository-tool integration. Model discovery prefers current Sol and Sonnet families from the account catalog, then Haiku/Luna; premium reasoning models are not automatic defaults.
Use an installed, authenticated CLI for other agents:

```bash
bootcamp https://github.com/owner/repo --agent codex
bootcamp https://github.com/owner/repo --agent claude-code
bootcamp ask ./my-repo "How do I run tests?" --agent codex
bootcamp web --agent claude-code
bootcamp ./my-repo --no-ai --agent-instructions all
```

Codex and Claude Code receive bounded evidence from Bootcamp's selected scan and
run in a fresh temporary directory. They use prompt-only mode (not Copilot's
live repository tools). Codex is launched with its read-only sandbox, shell tool and web search disabled, and user config ignored; Claude Code is asked to disable built-in tools and configured
MCP servers. The CLIs manage their own authentication, billing, and platform
policies. This is not an operating-system security boundary for arbitrary
external agents. The selected provider (Copilot by default) may consume your subscription allowance or incur API charges when an AI request starts. Use `--no-ai` with untrusted or sensitive repositories if
you cannot share repository excerpts with your chosen provider.

For another agent, provide a **trusted local executable** that reads the JSON
prompt envelope from stdin (fields `instructions`, `conversation`, `prompt`)
and returns its final answer on stdout. For generation, the answer must be
RepoFacts JSON; for Q&A, it should be text. For example:

```bash
bootcamp ./my-repo --agent command --agent-command node --agent-arg=/absolute/path/to/my-agent.mjs
```

The command is launched without a shell. Repeat `--agent-arg` for separate
arguments; use `--agent-arg=--flag` for flags. Optional `--model` is exposed to
the custom command as `REPO_BOOTCAMP_AGENT_MODEL`. The command must be explicitly
selected by the local operator; it is never chosen by repository content or
web request data. Use a native executable or Node wrapper on Windows (shell
scripts and batch-file shims are not automatically run through a shell). If an npm
installation provides only a `codex.cmd` or `claude.cmd` shim on PATH, pass the
installed native executable explicitly with `--agent-executable C:\path\to\agent.exe`
for generation and Q&A. The web server requires the native launcher on PATH.
Actual provider launches on Windows need a separate install-route smoke test.
The web server accepts the built-in providers only, selected at startup.
Failures do not silently fall back to another provider. Generated facts from
different providers have separate cache identities; custom commands and explicit
native launchers bypass the facts cache because executable behavior can change.
A timeout or cancellation stops waiting even if a provider helper holds an
inherited pipe; provider-specific cleanup remains best effort.

For direct agent integration, `bootcamp mcp` works independently of the model,
and library callers can supply their own `LlmClient` (or use the new exported
`createCommandLlmClient` adapter) through the existing analysis API.

## Key Capabilities

- **Agentic exploration + Zod validation** — Copilot SDK explores the repository with bounded file/search tools, verifies every named path against the real checkout, and attaches matched source excerpts.
- **Offline deterministic mode (`--no-ai`)** — Generate full onboarding kits and run all standalone analyzers (`scan`, `health`, `metrics`, `security`, `deps`, `radar`, `impact`, `coupling`, `cycles`, `owners`, `tasks`, `preflight`) without a Copilot token.
- **Coding-agent context generation (`--agent-instructions`)** — Emit evidence-backed `AGENTS.md`, `CLAUDE.md`, and `copilot-instructions.md` files with verified commands, entrypoints, architecture, and CI gates.
- **Local MCP server (`bootcamp mcp`)** — Expose deterministic onboarding tools over stdio JSON-RPC so Copilot, VS Code, and other coding agents can query blast radius, tasks, deps, and facts directly.
- **Multi-ecosystem & monorepo ready** — Extracts dependencies across npm, Cargo, pip/Poetry, Go, .NET/NuGet (`.csproj`/`Directory.Packages.props`), and Java (Maven/Gradle); supports `--subdir` and `--exclude` across commands, plus `publish --dest <dir>`.
- **Private & self-hosted Git support** — Opt-in CLI `--auth` (SSH, credential helpers, provider tokens) and `--host-provider` / config `hosts` for GitHub Enterprise, self-hosted GitLab, Bitbucket, and Azure DevOps (`dev.azure.com`).
- **CSP-safe Web Demo (`bootcamp web`)** — Streams real-time SSE progress, renders Mermaid diagrams inline as Primer-dark SVG without external CDNs, searches generated kits, and caches follow-up Q&A answers (with optional `--reuse-checkout`).

## Quick Start

Repo Bootcamp requires **Node.js 22.18+** on the 22.x line, or **Node.js 24+** (24 recommended).

```bash
# Run from the GitHub release archive
npx --package=https://github.com/Arthur742Ramos/repo-bootcamp/releases/download/v2.2.0/repo-bootcamp-2.2.0.tgz bootcamp https://github.com/sindresorhus/ky
```

Or build from source:

```bash
git clone https://github.com/Arthur742Ramos/repo-bootcamp.git
cd repo-bootcamp
npm install
npm run build
node dist/cli.js https://github.com/sindresorhus/ky
```

## Generated Documentation

`RUNBOOK.md`, `DEPENDENCIES.md`, `SECURITY.md`, `RADAR.md`, `IMPACT.md`, `METRICS.md` and `HEALTH.md` depend on the style; `bootcamp styles` shows which ones each style writes. `DIFF.md` and the coding-agent files are written only when you ask for them.

| File                                                                        | Description                                               |
| --------------------------------------------------------------------------- | --------------------------------------------------------- |
| `BOOTCAMP.md`                                                               | 1-page overview — start here                              |
| `ONBOARDING.md`                                                             | Setup guide with verified commands                        |
| `ARCHITECTURE.md`                                                           | System design & Mermaid diagrams                          |
| `CODEMAP.md`                                                                | Directory tour & entrypoints                              |
| `FIRST_TASKS.md`                                                            | Starter tasks by difficulty                               |
| `RUNBOOK.md`                                                                | Operations & deployment guide (for services)              |
| `DEPENDENCIES.md`                                                           | Multi-ecosystem dependency graph & categories             |
| `SECURITY.md`                                                               | Security patterns, protections & score                    |
| `RADAR.md`                                                                  | Tech radar & onboarding-risk score                        |
| `IMPACT.md`                                                                 | Import-graph blast radius & circular dependencies         |
| `METRICS.md`                                                                | Codebase metrics, hotspots & approachability              |
| `HEALTH.md`                                                                 | Onboarding-readiness checklist & recommendations          |
| `DIFF.md`                                                                   | Version/PR comparison (`--compare` / `bootcamp diff`)     |
| `AGENTS.md` / `copilot-instructions.md`                                     | Coding-agent context (`--agent-instructions`)             |
| `diagrams.mmd`, `repo_facts.json`, `summary.json`, `ANALYSIS_MANIFEST.json` | Diagrams, structured facts, inventory & evidence manifest |

Every path named by the model is checked against the actual checkout with exact case; missing paths are omitted and recorded in `ANALYSIS_MANIFEST.json`.

## Commands Overview

See the full **[CLI Reference](./docs/cli-reference.md)** for every flag, workflow, and example.

| Area                        | Commands                                                                                                                                                                                |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Generate & publish**      | `bootcamp <repo>`, `bootcamp ask <repo>`, `bootcamp diff <owner/repo#pr>`, `bootcamp publish <repo> <kit> [--dest dir]`, `bootcamp web [--reuse-checkout]`, `bootcamp mcp [--repo dir]` |
| **Analyze & gate (no LLM)** | `scan`, `health`, `metrics`, `security [--format sarif]`, `deps`, `radar`, `impact`, `coupling`, `cycles`, `owners`, `tasks`, `preflight`, `docs`                                       |
| **Configure & maintain**    | `init`, `styles`, `doctor`, `completion <shell>`, `cache list\|prune\|clear`                                                                                                            |

## GitHub Action

Drop the composite action ([action.yml](./action.yml)) into any workflow to gate onboarding readiness, export SARIF to GitHub Code Scanning, and post base-vs-head PR impact summaries (zero LLM token required):

```yaml
- uses: actions/checkout@v7
  with:
    fetch-depth: 0

- uses: Arthur742Ramos/repo-bootcamp@v2
  with:
    min-score: 70
    sarif-file: bootcamp-security.sarif
    pr-summary: true
```

`@v2` tracks the latest stable 2.x release; use `@v2.2.0` to pin a version.

## MCP Server

Register `bootcamp mcp` as a local stdio MCP server so coding agents can invoke `repo_scan`, `repo_deps`, `repo_tasks`, `repo_impact`, `repo_coupling`, `repo_cycles`, `repo_owners`, and `repo_facts`:

```json
{
  "mcpServers": {
    "repo-bootcamp": {
      "command": "bootcamp",
      "args": ["mcp", "--repo", "/path/to/your/repo"]
    }
  }
}
```

## Documentation

- **[CLI Reference](./docs/cli-reference.md)** — All 23 commands, flags, monorepo `--subdir`/`--exclude`, private/self-hosted Git `--auth`, and examples
- **[Programmatic API](./docs/api-reference.md)** — Pure-ESM exports (`repo-bootcamp`, `/api`, `/lib`, `/mcp`, `/sarif`, and module subpaths)
- **[Configuration & Plugins](./docs/configuration.md)** — `.bootcamprc`, `hosts`, `.bootcamp-prompts.md`, and 3-stage plugin API
- **[Architecture Decision Records](./docs/adr/)** — Copilot SDK, Express, commit-aware cache, and plugin design
- **[Design System](./DESIGN.md)** & **[Product Strategy](./PRODUCT.md)** — "The Terminal Readout" web UI specification
- **[Example Output](./examples/ky/)** — Full generated kit for `sindresorhus/ky`

## Development

```bash
npm ci
npm run build
npm run lint
npm run typecheck
npm run typecheck:tests
npm test
npm run test:e2e
npm run format:check
```

## Requirements & Model Selection

- **Runtime:** Node.js 22.18+ (22.x) or Node.js 24+ (recommended)
- **AI mode:** an authenticated agent of your choice. Copilot SDK is the default (discovers available current general-purpose models; uses documented fallbacks when discovery is unavailable); Codex and Claude Code use their installed CLI and native model default, unless you set `--model`.
- **Offline mode:** `--no-ai` and all standalone analyzers work with no Copilot token
- **Optional:** `gh` CLI for `--create-issues` and `publish --create-pr`

## Contributing & License

Contributions are welcome — see [CONTRIBUTING.md](./CONTRIBUTING.md). Released under the [MIT License](./LICENSE).
