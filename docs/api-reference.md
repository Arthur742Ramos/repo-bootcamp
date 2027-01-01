# Programmatic API Reference

`repo-bootcamp` is a pure-ESM package targeting Node.js `^22.18.0 || >=24.0.0`.

## Entry Points

```ts
// Curated core API (recommended)
import {
  analyzeRepo,
  buildDeterministicRepoFacts,
  generateAgentInstructions,
  generateBootcamp,
  buildSecuritySarifLog,
  startMcpServer,
  handleMcpMessage,
  MCP_TOOLS,
} from "repo-bootcamp";

// Equivalent curated subpath
import { runParallelAnalysis, computeRepoHealth, computeCodebaseMetrics } from "repo-bootcamp/api";

// Broader module surface
import { extractDependencies, analyzeSecurityPatterns } from "repo-bootcamp/lib";
```

## Select a backend

The default `analyzeRepo` path retains Copilot's model discovery and tools.
Set `BootcampOptions.agent` to `"codex"`, `"claude-code"`, or `"command"`
to use the prompt-only adapters. For a custom local command, set
`agentCommand` and optionally `agentArgs`. Alternatively, inject a custom
`LlmClient` via `AnalyzeRepoDependencies.client` or `createClient`. A client
with `supportsTools: false` receives bounded scan excerpts; a client that sets
`nativeModelDefault` skips Copilot-specific model fallbacks. The curated API
exports `createCommandLlmClient`, `getAgentInvocation`, `AGENT_PROVIDERS`, and
`parseAgentProvider` as well as the associated selection types.

The command adapter is for trusted local programs, not arbitrary executable
paths provided by a repository or remote request. See
[the adapter protocol](../README.md#choose-your-ai-agent).

## Subpath Exports

| Subpath                                                    | Contents                                                                                                     |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `repo-bootcamp` / `repo-bootcamp/api`                      | Curated high-level analysis, generation, deterministic facts, agent instructions, SARIF, and MCP server APIs |
| `repo-bootcamp/lib`                                        | Broad internal module barrel                                                                                 |
| `repo-bootcamp/agent`                                      | Agentic analysis session & model fallback                                                                    |
| `repo-bootcamp/analysis`                                   | Parallel deterministic analyzers (`runParallelAnalysis`)                                                     |
| `repo-bootcamp/generator`                                  | Markdown kit document generators                                                                             |
| `repo-bootcamp/deps`                                       | Multi-ecosystem dependency extraction (npm, Cargo, pip/Poetry, Go, .NET/NuGet, Maven/Gradle)                 |
| `repo-bootcamp/security`                                   | Security pattern & protection scoring                                                                        |
| `repo-bootcamp/sarif`                                      | OASIS SARIF 2.1.0 report builder (`buildSecuritySarifLog`)                                                   |
| `repo-bootcamp/mcp`                                        | Local stdio MCP server (`startMcpServer`, `handleMcpMessage`, `MCP_TOOLS`)                                   |
| `repo-bootcamp/health`                                     | Onboarding-readiness health checks                                                                           |
| `repo-bootcamp/metrics`                                    | Codebase composition, hotspots, and approachability score                                                    |
| `repo-bootcamp/tasks`                                      | Cross-ecosystem runnable task discovery                                                                      |
| `repo-bootcamp/plugins`                                    | Config loading, style packs, and multi-stage plugin API                                                      |
| `repo-bootcamp/repo-resolver`                              | Local path & remote URL resolution (with opt-in auth and custom hosts)                                       |
| `repo-bootcamp/cache`                                      | Commit- and scan-scoped local phase cache                                                                    |
| `repo-bootcamp/diff`                                       | Git ref & PR onboarding diff analysis                                                                        |
| `repo-bootcamp/docs-analyzer` / `repo-bootcamp/docs-fixer` | Documentation drift detection and auto-repair                                                                |
| `repo-bootcamp/doctor`                                     | Environment diagnostics                                                                                      |
| `repo-bootcamp/diagrams`                                   | Mermaid diagram extraction and `mmdc` rendering                                                              |
| `repo-bootcamp/watch`                                      | Polling watch mode                                                                                           |
| `repo-bootcamp/types`                                      | Shared TypeScript interfaces                                                                                 |
