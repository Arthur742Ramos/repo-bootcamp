# Copex Project Memory

## Entries

- [2026-03-02T20:27:31+00:00] [preference] [cli] Always include a 'lead' role with phase 1
- [2026-03-02T20:27:31+00:00] [decision] [cli] You understand the full architecture: CLI commands (commander), Copilot SDK agent with tool-calling, repository ingestion/analysis pipeline, web dashboard (Express), security analysis, dependency graphing, and the plugin/schema system.
- [2026-03-02T20:27:31+00:00] [decision] [cli] Keep code modular and consistent with the existing architecture.",
- [2026-03-02T20:46:04+00:00] [pattern] [sdk] Follow existing project pattern for causal error wrapping (`new Error(msg, { cause: error })`) seen in `src/diff.ts`, `src/ingest.ts`, `src/repo-resolver.ts`
- [2026-03-02T20:46:04+00:00] [pattern] [sdk] Error-handling convention prefers preserving original exceptions via `cause`
- [2026-03-02T20:48:33+00:00] [preference] [sdk] Keep message text unchanged to avoid test expectation drift
- [2026-03-02T20:48:33+00:00] [preference] [sdk] Prefer minimal source edits + dependency additions over broader refactors to keep CI fix low-risk and surgical
- [2026-03-02T20:48:56+00:00] [pattern] [sdk] Error-handling convention prefers preserving original exceptions via `new Error(message, { cause })`.
- [2026-03-02T20:49:24+00:00] [pattern] [sdk] The project prefers causal error wrapping (`new Error(message, { cause })`) for rethrows in async flows.
- [2026-03-02T21:45:39+00:00] [preference] [sdk] STREAMING LLM OUTPUT (2a) — Update src/agent.ts to stream agent responses to terminal instead of waiting for full completion.
- [2026-03-02T21:45:39+00:00] [decision] [sdk] Replace fixed `MAX_KEY_FILE_CHARS` usage with model-adjusted value; keep fast-mode schema block text intact (per squad decision).
- [2026-03-02T21:45:39+00:00] [pattern] [sdk] `format`: `prettier --write .`
- [2026-03-02T21:45:39+00:00] [pattern] [sdk] `format:check`: `prettier --check .`
- [2026-03-02T21:45:40+00:00] [preference] [sdk] Analysis endpoints should be 5/15min, other API endpoints 100/15min.
- [2026-03-02T21:47:38+00:00] [pattern] [sdk] ERROR HANDLING STRATEGY (5d) — Audit all async paths across source files.
- [2026-03-02T21:47:38+00:00] [pattern] [sdk] ensure async request paths return controlled JSON errors instead of uncaught exceptions.
- [2026-03-02T21:47:38+00:00] [pattern] [sdk] **Error convention:** existing code frequently wraps failures with `new Error(message, { cause })`; continue this pattern (do not swallow errors).
- [2026-03-02T21:51:12+00:00] [preference] [sdk] This repo has many behavior/assertion tests (especially `test/agent.test.ts` + `test/index.test.ts`), so we should preserve externally visible behavior while refactoring structure.
- [2026-03-02T21:51:12+00:00] [preference] [sdk] Keep API intentional/curated (avoid exporting internal command orchestration unless needed).
- [2026-03-02T21:51:12+00:00] [preference] [sdk] `createSessionWithFallback` should depend on interface, not `CopilotClient` concrete type.
- [2026-03-02T21:51:12+00:00] [preference] [sdk] `analyzeRepo` should accept optional injected client/deps, defaulting to `new CopilotClient()` when not provided.
- [2026-03-02T21:51:12+00:00] [preference] [sdk] **Config precedence edge case:** if user explicitly passes CLI value equal to built-in default, we still must treat it as explicit CLI input; avoid hidden overrides.
- [2026-03-02T21:58:13+00:00] [preference] [sdk] ensure async request paths return controlled JSON errors instead of uncaught exceptions.
- [2026-03-02T21:58:13+00:00] [preference] [sdk] split lint and typecheck into clearly distinct checks/jobs (typecheck should be explicit, not hidden in build semantics).
- [2026-03-02T22:00:26+00:00] [preference] [sdk] Error conventions: wrap with `cause` when rethrowing; avoid broad silent fallbacks.
- [2026-03-02T22:02:01+00:00] [preference] [sdk] **Prompt/test sensitivity:** `src/agent.ts` is heavily test-coupled; many tests assert prompt substrings and schema wording, so error-boundary edits must stay out of prompt composition blocks.
- [2026-03-02T22:03:31+00:00] [pattern] [sdk] **Error handling pattern:** preserve wrapped errors with `cause` where context is added (`new Error(msg, { cause })`).
- [2026-03-02T22:03:57+00:00] [preference] [sdk] Prompt-generation text is test-sensitive, so docs should describe behavior-level changes without renaming prompt section concepts.
- [2026-03-02T22:09:56+00:00] [preference] [sdk] Prefer **surgical edits** to preserve current behavior and avoid prompt-test regressions.
- [2026-03-02T22:09:56+00:00] [preference] [sdk] Prefer helper-based extensions in `agent.ts` over prompt refactors to minimize regression risk.
- [2026-03-02T22:09:56+00:00] [preference] [sdk] Fast mode is intentionally stricter and schema-explicit, and should stay separate from shared schema helpers.
- [2026-03-02T22:11:26+00:00] [preference] [sdk] `agent.ts` is highly test-sensitive and prompt/event behavior is heavily asserted, so DI changes must preserve flow and output shape.
- [2026-03-02T22:13:27+00:00] [preference] [sdk] Prompt-related changes in `src/agent.ts` are highly test-sensitive, so error-boundary logic should stay isolated from prompt text blocks.
- [2026-03-02T22:13:27+00:00] [preference] [sdk] Prompt and session behavior in `src/agent.ts` is highly test-coupled, so DI changes must preserve flow exactly.
- [2026-03-02T22:14:31+00:00] [pattern] [sdk] Keep-a-Changelog format is actively used and best for release-facing QA/CI notes.
- [2026-03-02T22:14:31+00:00] [pattern] [sdk] CI quality gates now include matrix testing, dependency scanning, SBOM artifacts, and explicit lint/typecheck separation.
