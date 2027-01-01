# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [2.2.0] - 2027-01-01

### Added

- Generate onboarding kits and ask repository questions with Copilot (the default), Codex, Claude Code, or a trusted command adapter. The web server accepts built-in providers selected by the operator.
- Add optional `CLAUDE.md` generation and `--agent-instructions all`, while retaining the existing instruction selections.
- Support explicit native executable paths for Codex and Claude Code, including installations where Windows exposes only a batch shim on PATH.

### Changed

- Choose supported general-purpose Copilot models from the account catalog, favoring Sol, Sonnet, Haiku and Luna; retain explicit model overrides. External agents use their own native defaults.
- Keep prompt-only command agents separate from Copilot's repository tools. Limit evidence, conversation size, output and request duration; isolate provider working directories, and do not silently fall back to another provider.
- Separate facts-cache identities by provider and bypass facts caching for trusted custom commands and explicit mutable native launchers.

### Fixed

- Reject timed-out or canceled requests even when helper processes retain inherited output pipes; prevent cancellation during scratch preparation from launching the provider.

## [2.1.0] - 2026-12-22

### Security

- **Update from 2.0.0 or earlier.** Those versions can run code from a project they analyze. `docs` started the project's own CLI, also for a repository given by URL, `preflight` ran the program that a project named as its package manager, and on Windows a program such as `git` could be taken from the project's folder. Analyzing a repository by URL now runs none of its code. `docs` with a local path still starts that project's CLI, so use it only on code you trust.

### Added

- Add offline onboarding kits (`--no-ai`), coding-agent instruction generation, and a local stdio MCP server for deterministic repository tools.
- Add SARIF 2.1.0 security output and a composite GitHub Action for onboarding gates, security reports, and pull-request impact summaries.
- Support opt-in Git authentication and self-hosted GitHub, GitLab, Bitbucket, and Azure DevOps repositories.
- Extend dependency extraction to .NET/NuGet, Maven, and Gradle, and expose the typed web client.
- Add a security reporting policy, code of conduct, and default code ownership.

### Changed

- Migrate to `@microsoft/copilot-sdk` 2.x; keep a separate runtime process and expose only the bounded repository tools to the model.
- Move the major GitHub Action tag automatically after stable GitHub releases; use npm Trusted Publishing for package releases.
- Scan up to 50,000 files and directories by default everywhere: kits (previously 200), reports, MCP tools and the GitHub Action (500), `ask` (200), and the web demo (200, at most 1,000). Baselines saved with the old default must be regenerated.
- List a repository's main language first, and say when a suggested command comes from another ecosystem's manifest and so may not cover it.
- Replace the "CI/CD Pipeline" diagram in `diagrams.mmd` with "CI Workflows", which shows the repository's own workflows and what triggers them.

### Fixed

- Stop telling newcomers to run a type-check or lint script, such as `typecheck:tests`, as the test suite. A script named `test` now wins over variants declared before it, such as `test:watch`, and npm's "no test specified" placeholder is never suggested.
- Reject explicitly empty impact targets and keep unverified model-supplied paths out of generated facts.
- Fit security and onboarding health guidance to the repository type and select available Claude models from the account.
- Make Git, filesystem, and Zsh completion tests portable and add macOS unit CI.
- Mark a kit as partial, in its documents, its manifest, and on stderr, when the scan hit `--max-files` or could not read part of the repository.
- Apply `tasks -c` and `ask -q`, which the main command's own `-c` and `-q` silently took over.
- Stop `bootcamp web` from announcing a running server when its port is taken, and reject invalid ports.
- Report git's reason when a clone fails, and print failures such as `publish` errors as one line instead of a stack trace.
- Answer `bootcamp help`, suggest `--no-clone` for local paths, and stop `cycles` from reporting a clean result when it could read no imports.
- Ignore framework and build config files in tests, examples, playgrounds, and templates when detecting a repository's stack.
- Keep `docs --fix` to stated requirements: it no longer rewrites other sentences that mention a version, or lists test helpers and similarly named packages as the stack.
- List files in the same order on every filesystem, so a scan that stops at its limit gives the same result for the same commit.
- Fix offline kits: cite `readme.md` and `README.rst` under their own names, summarize a README without its quote marks, underlines, link brackets or half words, start with installing dependencies, and list source files ahead of `.github/` and images as the files to read first.
- Find the key files of Python and Go projects in `impact`.
- Draw component diagrams from the imports found between components, and leave them out when there are none, instead of chaining components in listing order.
- Make `--compare` work on repository URLs, name a ref that does not exist, and exit with an error when `DIFF.md` could not be written; stop comparisons from calling an export removed when only its signature changed.
- Stop kits naming paths, entry points, hot reload, and tooling that the repository does not have.
- Stop the config from `bootcamp init` replacing the built-in AI instructions and overriding the emoji and starter-task settings of the chosen style.

## [2.0.0] - 2026-11-10

### Added

- Add evidence-backed onboarding guidance that distinguishes recommendations matched in scanned repository sources from unverified guidance.
- Add resumable first-session task checklists and contained package-directory selection across the CLI and web workflow.
- Extend deterministic preflight checks to Rust toolchains and .NET SDK requirements.
- Add pull-request onboarding-impact summaries to the onboarding-quality workflow and add the deterministic, pinned `npm run benchmark:quality -- --check` quality benchmark.
- Expose the new onboarding guidance, package selection, checklist, preflight, PR impact, and benchmark workflows in the README.

### Changed

- Require Node.js `^22.18.0 || >=24.0.0`. This major release no longer supports Node.js 20, 21, 23, or Node.js 22 versions before 22.18.0.

### Fixed

- Resolve lockfile tarballs from the public npm registry without changing package versions or integrity hashes, so fresh installers and Dependabot do not depend on private-feed metadata access.
- Make the local web workflow usable in Safari and retain focused same-origin package discovery.
- Bound implicit manifest and default repository-prompt reads to contained regular files; preserve explicit external prompt overrides and invalidate affected cached projections.
- Include effective system/repository prompt content, resolved prompt style and fast/full mode in facts-cache identity. Reject malformed facts and deterministic phase payloads, and preserve successful analysis when optional cache persistence fails.
- Keep repository text in LF on Windows and Unix and restore strict typing for test fixtures and mocks, with a separate CI test-contract gate.
- Refresh measured repository inventory and qualify generation-time claims without a live-model benchmark.

- Index Cargo declaration offsets in one occurrence pass, preserving exact inventory/source ordering while avoiding repeated scans for large manifests.

- Decode valid quoted Go require module/version tokens and isolate lexical comments, retaining first-occurrence declared inventory without quote characters or comment suffixes; refresh dependency-cache identity

- Cargo dependency extraction decodes complete quoted/dotted/detailed TOML declarations, preserving target grouping and declared versions without reading fake metadata headers or version text from paths; refreshes dependency-cache identity

- Project equivalent quoted, dotted and nested Poetry dependency declarations from typed complete values, retaining actual constraints and descriptive source/marker metadata without fabricated versions or packages.

- Honor spaced Python extras and canonical package identities in pyproject dependency projections, retaining first-accepted spelling/version per runtime/dev target and the existing pip duplicate/operator behavior.

- Preserve literal semicolons, query parameters and hashes in pyproject.toml direct-reference URLs while removing only whitespace-delimited environment markers.

- Decode complete Python TOML requirement literals before projecting dependencies, retaining escaped markers, quoted brackets, Unicode names and multiline continuations without phantom packages or stale cached counts.

- Ignore quoted package examples and delimiters in Python manifest comments when analyzing dependency arrays, while retaining literal URL fragments and requirement values.

- Preserve URL and Markdown source links for detected default branches containing reserved characters, without changing explicit clone-ref restrictions or recorded Git refs.

- Render generated fallback prose and informational notes with supported emphasis across guides, the web reader, and HTML/PDF-ready exports; preserve inline-code placeholders as literal text.

- Recognize declared dotted build/test tasks in npm-family and Task onboarding guidance while preserving setup, filename, provenance and simple-invocation boundaries.

- Use the same detected build role in library/tool runbooks and onboarding overviews, retaining build variants and compile/bundle aliases while omitting setup and inspection commands.

- Selected pnpm workspace packages now use their proven original repository manager for default install and script commands, while preserving child declarations/locks, selected evidence scope, exclusions and cache identity.

### Added

- Discover native Cargo build/test guidance for bounded contained single-level workspace members, with complete topology evidence and closed declared dependency membership.

- Discover native Cargo build/test conventions from qualifying selected-root packages and literal contained workspaces, preserving explicit guidance and honoring scanned evidence, exclusions, limits, and cache identity.
- Discover native Go module build/test conventions at the selected root, retaining declared-command precedence and respecting scanned/excluded manifest evidence without executing Go or expanding workspaces. Require ordinary package evidence, omitting known implicit GOOS/GOARCH filename constraints as well as explicit build constraints.

- Select a package directory in web Run options, with scoped commands, documentation, source links, follow-up questions, cache identity, restored jobs, and a shell-quoted `--subdir` in the copied CLI command.

### Fixed

- Keep PDF-ready HTML previews at normal mobile reading scale and contain wide tables in keyboard-scrollable regions, preserving their A4 print layout.

- Arrange single-ecosystem dependency diagrams vertically with full library names, retaining category and runtime/dev records, limits, and counters; connect categorized dependencies through one collection relationship so mobile labels remain readable.

- Retain dependencies from every recognized ecosystem at the selected root, including Python runtime packages alongside Node tooling; distinguish mixed records in reports and diagrams, preserve single-ecosystem output, and invalidate only the previous dependency cache projection.

- Preserve literal Git changed-file paths in comparison reports, including Unicode and rename/copy destinations, so environment and export changes are inspected correctly and control characters/backticks remain safe display labels.

- Keep web analysis admission within the 100-job limit while an evicted job's output cleanup is pending, preserving active jobs and existing cleanup behavior.
- Recover a PR's shared comparison ancestor with bounded targeted history fetches, and use that same baseline for file, dependency, command, environment and breaking-change guidance; retain public ref labels, local compare context and clone cleanup, with clear unrelated/history-limit failures.

- Honor standalone task discovery `--subdir` in either global option position, validate the selected contained directory, and forward advertised `--keep-temp` while preserving root output and outer-checkout cleanup.
- Preserve literal command spacing, tabs, and line breaks in web First commands, terminal handoff, and inline reader code; wrap full task labels and commands within their rows while retaining fenced-code wrapping and raw Copy/Download output.
- Keep clipboard feedback and retry controls owned by the displayed analysis or preview file; ignore obsolete copy completions and timers and suppress delayed fallback writes after context changes.
- Honor Commander-parsed final branch, model, output and format values in `ask`, `docs` and `diff`; flag-shaped required values no longer enable clone retention or full-clone behavior.

- Preserve literal task labels and command backticks, line breaks, and spacing in generated Markdown, HTML, and PDF-ready guides; match code fences only on complete closing lines and keep literal text out of formatting placeholders.
- Reset kit and issue-preview download controls for new analyses, cancel obsolete requests and feedback timers, and prevent late responses from affecting a replacement run while preserving active same-job downloads.

- Import local plugins through file URLs so Windows drive paths and literal spaces, `#`, and `%` filenames select the intended module while package and explicit URL imports retain their behavior.
- Reconnecting an active web analysis restores its requested branch or tag, package directory, focus, audience, and scan limit for the terminal handoff and next run. Editing a repository draft leaves the displayed and copied command tied to the analyzed repository.

- Discover public Just recipes with supported literal defaults and zero required arguments; omit private helpers and ambiguous default Justfile sources from runnable onboarding guidance.
- Recreate the analyzed branch or tag in remote onboarding clone instructions, including selected packages that exist only on that ref; detached tag source links use the known analyzed commit.
- Quote package script names as one literal POSIX shell argument in task discovery and npm diff guidance, preserving names with spaces, quotes, and punctuation and using `run --` for leading-hyphen names.
- Validate and explicitly qualify GitHub issue destinations before invoking `gh`, export offline manual previews for other repositories, skip successful duplicate titles within a batch, and fail the CLI when issue creation fails while preserving generated documents and clone cleanup.
- Report only successfully emitted local files in generation completion and `summary.json`, including formatter names, issue previews, rendered diagrams, and run metadata; count the same inventory on watch updates and suggest an emitted next-step file.
- Discover Python console scripts from quoted TOML tables and escaped names while keeping multiline examples, nested dotted keys, and non-script values out of runnable task guidance.
- Link BOOTCAMP's generated Next Steps only to emitted kit documents, retaining nonempty optional reports and honoring output exclusions and formatter removals in Markdown, HTML, and PDF-ready exports.
- Discover bounded, contained local Taskfile includes and `.dist` defaults with canonical namespaces and internal visibility; use detected commands in generated kits when analysis or cached facts provide an empty command list.

- Discover literal multi-target Make rules and dotted public goals; omit target-specific assignments and multiline variable bodies from runnable tasks while preserving empty and double-colon rules.
- Count `.mts`, `.cts`, `.mjs`, and `.cjs` modules in the large-codebase onboarding-risk factor so modern JS/TS repositories receive the same radar reports and CI gate outcomes as equivalent `.ts`/`.js` repositories.
- Keep document preview navigation and file actions visible while reading long documents, with linked headings below the controls and compact controls on short screens.
- Preserve explicit onboarding install commands and use setup-documentation guidance when a non-Node installation command is unknown; identify Poetry and uv from lockfiles in the selected scan root instead of treating every Python project as Poetry.
- Select development, test, and build guidance from command roles and known runner invocations instead of substrings in installation flags, file paths, or unrelated names; keep setup commands out of the build/verify step.

- Stop elapsed analysis progress on failed starts, malformed streams, and exhausted status recovery; clear the active step marker on terminal outcomes while keeping time running during reconnection.
- Clean up owned temporary clones after main-command interactive failures, including transcript write errors; preserve local checkouts, explicit `--keep-temp`, generated output, and the original failure.
- Honor ownerless CODEOWNERS overrides, root and globstar matching, and wildcard depth; report each area's owners from actual scanned-file assignments.
- Generate recursive shell completions with option-value awareness, nested command aliases, and working Zsh source/autoload registration; document complete shell setup.
- Discover commands from GNU Make and Docker Compose's preferred default files, preserve valid commented/quoted Compose services, and recognize trailing comments on Python script-section headers.

- Include `.mts` and `.cts` modules in TypeScript stack detection, impact reports, and cycle checks; resolve compiled `.mjs`/`.cjs` imports to matching module-kind sources instead of unrelated `.ts` files.
- Generate onboarding setup instructions from the actual repository provider, checkout, and selected package directory; use existing local paths instead of fabricating GitHub clone URLs.
- Bind owned HTTP test fixtures explicitly to loopback, await listener readiness and teardown, and reuse listeners across request loops to avoid host-dependent wildcard transport failures.

- Resolve TypeScript path aliases by exact match or longest matching prefix, preserve JSONC path strings and wildcard suffixes, normalize relative targets, and avoid misleading impact/cycle graphs from broader alias matches.
- Clean up owned temporary clones before Ask and PR-diff failure exits; preserve local repositories and explicit `--keep-temp`, reporting retained PR-diff clone paths even on failures.

- Recheck repaired documentation before the combined `docs --fix --check` gate, retain failures for unresolved issues, and clean up temporary clones before check/error exits.

- Compare every specified component of preflight tool-version pins, rejecting mismatched patches and minors while retaining minimum-version semantics for the Go module directive.

- Preserve dependency version alternatives and backslashes in Markdown/HTML tables; render escaped pipes within table cells instead of splitting extra columns.

- Keep wide HTML-export tables within the mobile page width and make table/code scroll regions accessible to keyboard users in exports and the web reader.

- Assign stable unique heading anchors in HTML exports and the web reader so section links reach their targets, including duplicate suffixes and Unicode titles.

- Rewrite links between generated kit documents to their exported HTML filenames, including PDF-ready HTML, while preserving links to repository files and code examples.
- Keep inline-code source links clickable and formatted in HTML exports, including bracketed route filenames; preserve escaping and prevent nested anchors.

- Prefix scoped source links in generated documentation and issue previews with the selected repository directory, preserving GitHub, GitLab, and Bitbucket links.
- Refresh watched generation and phase-cache commit identity after checkout updates so regenerated summaries and manifests describe actual HEAD; detect local commits and keep caching disabled for working-tree edits.

- Separate all analysis cache phases by scan directory, exclusions, file limit, and effective scan evidence; regenerate older unscoped entries rather than reuse results from a different scan.
- Resolve AI tools, extended analysis, plugins, interactive sessions, and watch regeneration from the validated selected scan directory while retaining the outer checkout for cleanup and Git watching.

- Preserve namespaced and quoted public Taskfile commands, omit internal helpers, and read YAML task metadata without inventing commands from nested or malformed definitions.

- Read scoped onboarding documentation, CI workflows, source files, and workspace metadata from the selected `--subdir` instead of the outer repository.

- Use the declared/detected npm, pnpm, Yarn, or Bun manager consistently in full-scan stack metadata and onboarding commands; recognize `bun.lock` and detect lockfiles without buffering their contents.

- Replace the vulnerable `fast-glob`/`micromatch`/`braces` production chain with bounded native directory iteration and maintained glob matching; preserve scan exclusions and stop filesystem work at the entry limit.

- Evaluate all whitespace/comma-separated preflight version constraints and supported `||` alternatives instead of silently checking only the first bound; report unsupported syntax as unknown.

- Reveal collapsed disclosures before focusing linked preview headings.

- Ignore late cancellation replies and errors after a newer analysis starts or the originating job becomes terminal.

- Preserve newer analysis results and form edits when saved-job restoration finishes late, and keep obsolete restoration failures from clearing the current saved job.

- Clear follow-up questions on a new analysis and ignore obsolete answers, errors, and loading-state updates from the previous repository.
- Follow cross-document preview links to the requested heading, including encoded fragments and duplicate heading anchors.
- Keep keyboard focus inside the preview dialog when tabbing from a linked heading.

### Added

- Jump directly to a section in a rendered document using an accessible heading picker, with the selection restored by Back.

- Open a recommended starter task at its numbered instructions with keyboard focus, preserving the selected task when retrying a failed preview.
- Return to a previous preview document with Back, restoring its reading position, focus, and rendered/source mode.
- Retry a failed file preview from the open dialog without restarting the analysis.

## [1.1.1] - 2026-09-09

### Fixed

- Isolate concurrent repository clones in unique temporary directories, preserve direct `file://` clone URLs, and keep Git configuration isolation compatible with Windows.
- Clean up temporary clones after cloning, scanning, analysis, output-directory creation, or document-generation failures while preserving local repositories and the main command's `--keep-temp` behavior.
- Reject invalid scan limits, missing or non-directory scan paths, and subdirectories that escape the repository root through traversal or symbolic links.
- Escape untrusted HTML and unsafe inline links/images in HTML/PDF exports while preserving literal text, inline code, and supported disclosure markup.
- Return an empty favicon response for the web demo instead of a browser-console error.

### Security

- Update the `js-yaml` override to patched version `4.3.2`.

## [1.1.0] - 2026-09-05

### Added

- Web previews offer a rendered Markdown view and an exact-source toggle, with safe links and unchanged Copy/Download output.
- Desktop and mobile browser checks cover preview request races, failed loads, hostile Markdown, and keyboard navigation.

- `bootcamp tasks <repo-url>` command: a deterministic, cross-ecosystem **task discovery** report answering the #1 Day-1 question — "how do I build, test, and run this?" — without invoking the LLM. Parses the task-definition files a repo already ships: `package.json` scripts (package-manager aware — npm/pnpm/yarn/bun detected from `packageManager` and lockfiles), `Makefile`, `justfile`, go-task `Taskfile`, `docker-compose`, `pyproject.toml` (Poetry scripts and PEP 621 `project.scripts`), and `composer.json`. Categorizes each task (install/build/test/lint/dev/run/release/other), groups the report by category, and suggests a first-session getting-started sequence (install → build → test → dev/run). Supports `--json` and `--category <name>` filtering, with a non-zero exit on an unknown category. Also extends `COMMANDS`/`GETTING_STARTED` generation in the standard kit so **non-npm repos** (Rust, Go, Python, PHP) finally surface runnable commands; existing npm `npm run <name>` command strings are preserved byte-for-byte. Exposed via the `./tasks` package subpath and public re-exports from `src/api.ts` (`discoverTasks`, `categorizeTask`, `suggestGettingStarted`, `toCommands`, `CATEGORY_ORDER`, and related types).
- `bootcamp owners <repo-url>` command: a deterministic **ownership map** answering "who do I ask?" for any repository. Parses `CODEOWNERS` (from `.github/`, the repo root, or `docs/`), lists the **default owners** (the `*` rule), maps owners to each **top-level area** with the canonical last-match-wins semantics, lists all **maintainers**, and adds a best-effort **top-committers** list from whatever git history is available. Supports `--json`. Never invokes the LLM.
- `bootcamp preflight <repo-url>` command: a deterministic **toolchain preflight** that checks _your_ machine against the _target_ repo's declared requirements (the #1 silent first-run friction). Reads the repo's declared toolchain — Node (`engines.node`, `.nvmrc`, `.node-version`), package manager (`packageManager` / Corepack, or `engines.<pm>`), Python (`requires-python` / `pyproject` Poetry / `.python-version`), and Go (`go.mod`) — probes the locally installed versions, and reports a per-tool status (ok / mismatch / missing) with a remedy line. Supports `--json` and a CI gate via `--check` (exit non-zero when any declared tool is missing or mismatched). Distinct from `bootcamp doctor`, which checks whether your machine can run bootcamp itself.
- `bootcamp coupling <repo-url>` command: a standalone, deterministic **module coupling map** for any repository (local path or remote URL) without invoking the LLM. Builds the internal import graph and ranks every source module by fan-in (how many modules depend on it) and fan-out (how many it depends on), surfacing the **load-bearing core** (most depended-upon — the best place to start reading), the **orchestrator hubs** (highest fan-out), and **possibly-orphaned** modules (isolated in the import graph — candidate dead code). Prints a human-readable report by default and supports `--json` (with per-module fan-in/fan-out) and `--top <n>`. Reuses the same hardened `buildImportGraph` engine as `IMPACT.md`; distinct from `bootcamp impact` (which traces one file's blast radius) in that it ranks the whole codebase by centrality.
- `bootcamp impact <repo-url> [file]` command: a standalone, deterministic **change-impact ("blast radius")** report for any repository (local path or remote URL) without invoking the LLM. Builds an import graph and, for a given file, reports what it imports, what imports it, and the transitively affected files, tests, and docs; with no file argument it summarizes the repository's key entry-point files (bounded by `--top`). Prints a human-readable report by default and supports `--json` for scripting. Reuses the same `buildImportGraph`/`analyzeChangeImpact` engine that powers `IMPACT.md`, completing the standalone deterministic command set (`scan`/`health`/`metrics`/`security`/`deps`/`radar`/`impact`).
- `bootcamp radar <repo-url>` command: a standalone, deterministic **tech radar + onboarding-risk** report for any repository (local path or remote URL) without invoking the LLM. Scans once, gathers the dependency and security analyses, and maps the tech stack onto modern/stable/legacy/risky rings while scoring onboarding risk (0-100, **lower is better**) with a grade and human-readable risk factors. Prints a human-readable report by default, supports `--json` for scripting, and offers a CI gate via `--check`/`--max-risk` (exits non-zero when the risk score exceeds the threshold). Reuses the same `generateTechRadar` engine that powers `RADAR.md`.
- `bootcamp deps <repo-url>` command: a standalone, deterministic dependency report for any repository (local path or remote URL) without invoking the LLM. Detects the package manager (npm, Cargo, pip/Poetry, or Go), groups dependencies into smart categories, and lists runtime/dev/peer counts and versions. Prints a human-readable report by default, supports `--json` for scripting, and `--diagram` to emit the Mermaid dependency graph. Reuses the same `extractDependencies` engine that powers `DEPENDENCIES.md` — extending the standalone deterministic command set (`scan`/`health`/`metrics`/`security`/`deps`).
- `bootcamp scan <repo-url>` command: clone or resolve a repository **once** and run all three deterministic analyses — health, metrics, and security — from that single scan, then print a combined dashboard (or `--json`). Surfaces the three headline scores side-by-side with the top cross-report suggestions, and offers a CI gate via `--check`/`--min-score` that fails on the **lowest** of the three scores. Avoids cloning the same repository three times when you want the full picture — an umbrella over the standalone `health`/`metrics`/`security` commands.
- `bootcamp doctor` now reports the running `repo-bootcamp` version as the first diagnostic line (and `environment.toolVersion` in `--json` output), so it's easy to include in bug reports.
- `bootcamp security <repo-url>` command: a standalone, deterministic security pattern analysis for any repository (local path or remote URL) without invoking the LLM. Reports detected security findings (with severity, file/line, and remediation), protection coverage (security headers, CORS, CSP, rate limiting, input validation, SQL-injection prevention, secret handling), security-relevant dependencies, and a **0-100 score + A–F grade**. Prints a human-readable report by default, supports `--json` for scripting, and offers a CI gate via `--check`/`--min-score`. Reuses the same `analyzeSecurityPatterns` engine that powers `SECURITY.md` — completing the deterministic `health`/`metrics`/`security` trio.
- Interactive Q&A mode (`bootcamp ask` and `--interactive`) now supports **slash commands**: `/help` (alias `/?`) shows the command reference, `/files` lists the detected repository files, `/clear` clears the screen, and `/exit` (aliases `/quit`, `exit`, `quit`) ends the session. Unknown slash commands are reported instead of being sent to the assistant. The input classifier and renderers are pure and unit-tested.
- `bootcamp metrics <repo-url>` command: a standalone, deterministic codebase-metrics report for any repository (local path or remote URL) without invoking the LLM. Surfaces language breakdown, source/test/doc/config composition, average/median file size, test-to-source ratio, size classification, top-level directory distribution, largest-file hotspots, and an **approachability score (0-100 + A–F grade)** with human-readable drivers. Prints a human-readable report by default, supports `--json` for scripting, and offers a CI gate via `--check`/`--min-score` (exits non-zero when approachability is below the threshold). Reuses the same `computeCodebaseMetrics` engine that powers `METRICS.md` — mirroring the existing `bootcamp health` command.
- Web demo file viewer now has **Copy** and **Download** buttons: copy a generated doc's contents to the clipboard (async Clipboard API with a `document.execCommand` fallback and a timeout guard) or download it as a file, directly from the preview modal.
- `bootcamp completion <bash|zsh|fish>` command to print a shell completion script for tab-completing subcommands, their aliases, and option flags. The completion data is derived from the live CLI definition, so it can never drift from the actual command surface; pipe it to your shell's completion directory (or `source <(bootcamp completion bash)`).
- `--quiet`/`-q` flag for the main `bootcamp <repo-url>` command: suppresses the banner, run header, detected-stack table, progress spinners, score summary, and file-tree listing, printing only the output directory path on stdout so the command composes cleanly in scripts and CI (`OUT=$(bootcamp <url> --quiet)`). Failures and warnings are still written to stderr. Mutually exclusive with `--verbose`.
- `bootcamp styles` command (alias `style`) to list the built-in style packs and the documentation sections each one enables, so users can choose a `--style` without reading the source. Prints a per-pack summary (tone, depth, emoji, first-task count, enabled sections) plus a section-coverage matrix, flags the default pack (`oss`), and supports `--json` for scripting.
- `bootcamp init` command to scaffold a `.bootcamprc.json` configuration file in the current directory. Refuses to overwrite an existing config unless `--force`, supports `--print` to preview the config on stdout without writing, `--path` for a custom output location, and `--style` to preset a built-in style pack.
- `bootcamp health <repo-url>` command: a standalone, deterministic onboarding-readiness score for any repository (local path or remote URL) without invoking the LLM. Prints a human-readable report by default, supports `--json` for scripting, and offers a CI gate via `--check`/`--min-score` (exits non-zero when the score falls below the threshold). Reuses the same `computeRepoHealth` engine that powers `HEALTH.md`.
- `HEALTH.md` repo-health & onboarding-readiness report (flagship): a deterministic, AI-free evaluation of the signals that make a project approachable to new contributors — documentation (README, license, contributing, changelog), community files (code of conduct, security policy, issue/PR templates, CODEOWNERS), quality tooling (tests, linter, formatter, EditorConfig, .gitignore), and automation (CI, dependency bots, git hooks). Produces a weighted **0-100 score + A–F grade** with prioritized, actionable recommendations. Gated by the new `showHealth` style-pack section (on for all packs except `minimal`) and surfaced in the run summary.
- `./health` package subpath export, plus public re-exports from `src/api.ts` (`computeRepoHealth`, `generateHealthDocs`, `getHealthGrade`, and related types).
- `METRICS.md` codebase metrics & hotspots report (flagship): a deterministic, AI-free analysis of language breakdown, source/test/doc/config counts, largest-file hotspots, top-level directory distribution, test-to-source ratio, size classification, and an **Approachability score (0-100 + A–F grade)** with human-readable drivers. Gated by the new `showMetrics` style-pack section (on for all packs except `minimal`) and surfaced in the run summary.
- `bootcamp doctor` command to diagnose the local environment before a run: checks Node.js (>= 20, required), git (required), GitHub CLI + authentication, a Copilot/GitHub token env var, optional `mermaid-cli`, and analysis-cache health. Supports `--json` for scripting and exits non-zero when a required check fails (CI-friendly).
- `./metrics` and `./doctor` package subpath exports, plus public re-exports from `src/api.ts` (`computeCodebaseMetrics`, `generateMetricsDocs`, `evaluateDoctor`, `gatherEnvironment`, and related types).
- `bootcamp cache list` (alias `ls`) subcommand to inspect cached analysis entries, with a human-readable table and `--json` output for scripting. Surfaces repository, phase, SHA, age, size, model, and style, and reports `(legacy)`/`(malformed)` files so users can see disk usage from stray cache files instead of silently hiding them.
- `bootcamp diff <owner/repo#pr>` command for onboarding-focused PR diffing
- Developer workflow scripts: `format`, `format:check`, `typecheck`, and `dev:web`
- `lint-staged` configuration for husky pre-commit usage
- Formatter snapshot tests for markdown/HTML/PDF output stability in `test/formatter.test.ts`
- Supertest HTTP-level web server tests for routes, error paths, rate limiting, and security headers
- Vitest global coverage thresholds (`lines: 80`, `branches: 70`)
- CI test matrix support for Node.js 24
- PR dependency scanning with `actions/dependency-review-action`
- SBOM generation/upload in CI via `npm sbom --sbom-format spdx`
- Separate CI jobs for linting and type-checking
- Programmatic API entry modules (`src/api.ts`, `src/lib.ts`) with package root re-export from `src/index.ts`
- CLI/core split with `src/cli.ts` as bin entrypoint (`dist/cli.js`) and library-safe `src/index.ts`
- Project config file discovery via cosmiconfig (`.bootcamprc`, `bootcamp.config.ts`, and related variants)
- Config `defaults` support for audience/focus/style/model/maxFiles with CLI-over-config precedence
- Agent dependency injection interfaces (`LlmClient`, `LlmSession`, `AnalyzeRepoDependencies`) for testable client wiring
- npm `exports` map with subpath exports (`./api`, `./lib`, and focused modules) for ESM/CJS consumers
- CJS build output generation (`dist/cjs`) for `require(...)` compatibility alongside ESM output
- Multi-host repository URL support (GitHub, GitLab, Bitbucket) with normalized parsing metadata
- Monorepo detection for npm workspaces, pnpm workspaces, Lerna, Nx, and Turborepo
- Typed plugin API (`src/plugin-api.ts`) supporting analyzer, formatter, and output-target plugin stages
- Architecture Decision Records in `docs/adr/` for Copilot SDK, Express, cache strategy, and plugin architecture
- Structured GitHub issue forms (`bug.yml`, `feature.yml`) and pull request template
- npm provenance badge and related documentation updates in `README.md`

### Changed

- `bootcamp scan` now also reports the tech-radar **onboarding-risk** score (0-100, lower is better) in its single-clone dashboard alongside health, metrics, and security — a near-free addition since `scan` already computes the file scan, security analysis, and `package.json` that the radar needs. The top onboarding-risk factor joins the cross-report "Top suggestions", and `onboardingRisk` is included in `--json`. The `--check` gate is unchanged (still the lowest of the three higher-is-better scores; onboarding risk is shown but not gated).
- Refactored the three deterministic scan commands (`health`, `metrics`, `security`) in `src/cli.ts` to register through a single shared `registerScanCommand` helper. They expose an identical flag surface (`--branch`, `--check`, `--min-score`, `--json`, `--max-files`, `--keep-temp`, `--verbose`) and identical option plumbing (including the raw-argv fallback for the `-b`/`-m` root-collision), so a 4th scan command is now a small config object rather than a ~28-line copy-paste. No behavior change — verified by the existing unit and E2E suites.

### Fixed

- Fixed silent CLI exits through npm executable symlinks and added compiled-entry smoke checks to CI and release gates.

- Updated qs and humanfs transitive dependencies to address the current dependency advisories.
- GitHub release archives and SHA-256 checksums are published independently of npm credentials after CI gates pass.
- Closing or replacing a file preview cancels its request and ignores late responses, preventing stale contents from appearing under another filename.

- Several smaller correctness fixes from the audit: **PR diffs** (`src/diff.ts`) now record the _new_ path for a renamed/copied file — `git diff --name-status` emits `R<score>\toldpath\tnewpath`, and the old code joined the fields into a single `oldpath\tnewpath` string that corrupted the "Files Modified" listing and silently dropped renamed files from later per-file scans. **Markdown→HTML** (`src/formatter.ts`) now escapes the contents of inline code spans, so common type signatures like `` `Promise<void>` `` no longer emit raw `<void>` markup that browsers swallow (fenced blocks were already escaped — this restores the symmetry). The main command's **`--render-diagrams`** flag no longer renders on _every_ run: because the option carries a default value, the old `!== undefined` presence check was always true; it now detects real CLI presence via the option source. And **watch mode** (`src/watch.ts`) advances its commit cursor only after a successful re-analysis, so a transient failure during regeneration is retried on the next poll instead of leaving the generated docs permanently stale.
- Documentation-drift analysis (`src/docs-analyzer.ts`) no longer mis-reports three cases an audit found: a string `bin` in `package.json` (the common single-binary form, e.g. `"bin": "dist/cli.js"`) now resolves the CLI command from the package **`name`** instead of `Object.keys(<string>)[0]`, which yielded the literal `"0"` for every CLI-drift entry; a Corepack `packageManager` field with an integrity hash (`pnpm@8.6.0+sha512.<hash>`) no longer triggers a spurious version mismatch (the hash suffix is stripped before comparison); and the framework-doc coverage check matches short, ambiguous terms like `ts` as **whole words**, so a README containing `scripts`/`tests` no longer makes undocumented TypeScript register as documented.
- Repository ingest parsing (`src/ingest.ts`): GitHub Actions **workflow triggers** are now parsed correctly for the common block form (`on:` on its own line followed by indented `push:`/`pull_request:` keys) — previously the regex captured only the first key _with_ its trailing colon (e.g. `["push:"]`); nested keys like `branches:` are skipped and the inline `on: [push, pull_request]` form still works. **Makefile** target extraction no longer emits phantom targets from `:=` variable assignments (e.g. `CC := gcc`). **Key-file selection** now recognizes modern ESM/TypeScript extensions (`.mjs`, `.cjs`, `.mts`, `.cts`), so repos authored in those are no longer handed an empty "key source files" context. And **README/CONTRIBUTING discovery** covers more real filename variants (`Readme.md`, `README.MD`, and the non-Markdown `README.rst`/`README.txt`).
- Tech-radar accuracy (`src/radar.ts` + `radar-signals.json`, behind `bootcamp radar` and `RADAR.md`): dependency-signal lookup is now scope-aware, so scoped packages match their signal (e.g. `@remix-run/react` and `@trpc/server`, whose stub keys `@remix-run`/`trpc` previously never matched the real package names and were dropped from the radar entirely). Onboarding-risk **test detection** now matches on path segments and covers non-JS conventions — so the very common plural `tests/` directory and Go (`*_test.go`) / Python (`test_*.py`, `*_test.py`) tests are recognized, while unrelated directories like `latest/` no longer count as tests. And **TypeScript** is no longer emitted in two contradictory rings at once (the language-derived "modern" signal is skipped when a `typescript` dependency was already categorized).
- Codebase-metrics scoring (`src/metrics.ts`, behind `bootcamp metrics` and `METRICS.md`) no longer mis-scores three cases an audit surfaced: a large, sparsely-tested repo whose test-to-source ratio rounds to `0.00` is no longer reported as having **no tests** (the zero-test decision now uses the raw test-file count, and the `<0.2`/`<0.5` thresholds use the unrounded ratio, so a repo with 1 test across 250 source files reads "low ratio", not "no tests"); a repo written entirely in a language the analyzer doesn't recognize (e.g. Terraform/HCL) is no longer given a perfect **100/A "Tiny"** approachability score (the size penalty falls back to total file count and a factor flags the unrecognized language); and **generated/vendored** code (e.g. a committed `*.min.js` bundle) is now excluded from source counts, the language breakdown, and the average/largest-file penalties consistently — previously it was excluded only from the hotspot list while still inflating those metrics.
- Security pattern accuracy (`src/security.ts` + `security-patterns.json`, behind `bootcamp security` and `SECURITY.md`) was sharpened after an audit found inverted and over/under-broad matchers: the **SQL-injection** detector now matches the canonical `SELECT … ${id}` order (it previously required the interpolation _before_ the keyword, missing virtually every real case); **`eval(`** is anchored with a word boundary so identifiers like `retrieval(` no longer trip a "Use of eval()" finding; the **SSL/TLS** matcher requires real TLS context (`rejectUnauthorized: false`, `strictSSL: false`, `ssl*: false`, `disable…ssl/tls`) instead of the over-broad `verify.*false` that fired on `verifyEmail: false`; the **hardcoded API-key** value class accepts the non-alphanumeric separators real tokens use (`ghp_…`, `sk-…`, `xoxb-…`); **`innerHTML`** matches a real assignment or `+=` append but not an `===`/`==` comparison; and **`.env.sample`** is treated as a template (like `.env.example`) rather than being double-counted as a real, secret-bearing env file.
- Change-impact import graph (`src/impact.ts`) now captures the import forms it previously dropped: `import type { … }` / `export type { … }` (ubiquitous under `isolatedModules`/`verbatimModuleSyntax`), combined default-plus-named imports (`import D, { N } from …`), and dynamic `import("…")`. Python imports are now resolved too — relative (`from .mod import …`, `from ..pkg import …`) and package-absolute (`from pkg.mod import …`), probing `<module>.py` and `<module>/__init__.py` — where previously the leading dot was kept and bare module names were discarded as external. `findRelatedTests` now matches co-located tests for repo-root files (`dirname` is `.`, which no longer becomes a literal `./` prefix the forward-slash scan keys can't match), and `findRelatedDocs` no longer ties _every_ file under a `docs/` directory to _every_ target (that blanket match made the "related docs" list identical and misleading across unrelated files).
- Dependency manifest parsing (`src/deps.ts`, behind `bootcamp deps` and `DEPENDENCIES.md`) was substantially hardened after an audit found systematic mis-parsing of real-world files: **Cargo** no longer leaks state across sections (so `[features]`/`[profile.*]`/`[[bin]]` keys are no longer counted as dependencies), reads `{ version = "…" }` inline tables and `[dependencies.<crate>]` detailed tables correctly (previously recorded the version as `"{"` and invented a `version` dependency); **Poetry** sections now terminate at the next table header instead of the first `[` in a value, so dependencies after an inline-table line (`extras = [...]`) are no longer dropped; **requirements.txt** skips pip option/include lines (`-r`, `-e`, `-c`, `--hash`, `--index-url`) and strips extras/markers instead of recording them as packages; **go.mod** reads every `require ( … )` block (gofmt emits separate direct and `// indirect` blocks) rather than only the first; **npm** now includes `optionalDependencies`. The npm/Cargo extractors are also silent on the "not this manifest" path, so `--json` output on non-npm repos is no longer corrupted by a stray debug line.
- Change-impact import resolution (`src/impact.ts`) now resolves ESM/TypeScript module specifiers that reference the compiled `.js`/`.mjs`/`.cjs` extension (e.g. `import "./util.js"` → `util.ts`). Previously the resolver only appended extensions to the literal path, so these specifiers never matched — leaving `imports`/`importedBy` (and therefore `IMPACT.md`'s "affected files") silently empty for virtually every modern TypeScript project. Also normalizes index-file lookups (`import "./lib"` → `lib/index.ts`) to forward slashes so they resolve on Windows, where `path.join` produced back-slashed paths that never matched the scan's forward-slash file set.
- Web demo modal controls (close button, click-outside-to-dismiss) were wired with inline `onclick` handlers that the server's Content-Security-Policy (`script-src-attr 'none'`) silently blocked, so they did nothing. All modal controls now use `addEventListener`, restoring close/dismiss behavior and enabling the new Copy/Download buttons under the same CSP.
- Raised the Vitest unit-test timeout from the 5s default to 30s (`testTimeout`/`hookTimeout` in `vitest.config.ts`). Several unit tests perform real git operations (init/clone/commit) and filesystem fixture setup that can exceed 5s on busy CI runners, Windows, or under parallel load, causing intermittent "Test timed out in 5000ms" failures unrelated to the code under test. Fast tests are unaffected.
- `bootcamp ask`, `docs`, and `diff` now honor options whose flag names collide with the root command. `ask --branch/--model`, `docs --branch`, and `diff --format/--full-clone/--keep-temp` were captured by the root command and silently ignored; they are now read from raw argv (via shared, tested `getFlagValue`/`hasFlag` helpers in `src/utils.ts`).
- `bootcamp health` now honors `--branch` and `--max-files`. These short flags (`-b`/`-m`) collide with the root command's options, which captured them before the subcommand could; the command now falls back to reading raw argv (matching the `diff --output` approach). The `--json` output also gained a `filesScanned` field.
- Reused shared prompt helper builders in `src/agent.ts` for standard/fast prompt construction.
- Preserved caught error causes in `src/watch.ts` non-fast-forward rethrows.
- Added missing web middleware dependencies/types (`helmet`, `express-rate-limit`, `@types/helmet`) for type-checking.
- Streamed Copilot assistant output incrementally in analysis flows (verbose stdout and non-verbose progress updates).
- Added model-aware fast-mode inline file budgets based on selected model context window.
- Switched repository walking to concurrent `fast-glob` traversal while preserving skip/max-file behavior.
- Added phase-level analyzer cache entries for dependency, security, and impact analysis.
- Hardened async error boundaries for Copilot timeouts (`src/agent.ts`), clone failures (`src/ingest.ts`), and web request handling (`src/web/routes.ts`).
- Hardened repository URL/branch sanitization before clone execution and added safer clone path construction.
- Replaced coarse API throttling with endpoint-level limits (`/api/analyze`: 5/15m, other API routes: 100/15m).

## [1.0.0] - 2026-01-25

### Added

- **Core Features**
  - Agentic repository analysis using GitHub Copilot SDK
  - Generate 12+ interconnected markdown documentation files
  - Support for TypeScript, Python, Go, Rust, Java, and more languages
  - Schema validation with Zod and auto-retry on failures
  - Smart file prioritization and byte budget management

- **CLI Commands**
  - `bootcamp <url>` - Generate full bootcamp documentation
  - `bootcamp ask <url>` - Interactive Q&A mode without full generation
  - `bootcamp web` - Start local web demo server

- **CLI Options**
  - `--branch` - Analyze specific branch
  - `--focus` - Focus on onboarding, architecture, contributing, or all
  - `--audience` - Target backend, frontend, or sre
  - `--output` - Custom output directory
  - `--style` - Output styles: corporate, startup, oss, academic, minimal
  - `--interactive` - Start Q&A mode after generation
  - `--compare` - Compare with git ref for version diffing
  - `--create-issues` - Create GitHub issues from starter tasks
  - `--render-diagrams` - Render Mermaid to SVG/PNG
  - `--fast` - Fast mode with inlined files (~15-30s)
  - `--json-only` - Only generate repo_facts.json
  - `--no-clone` - Use GitHub API instead of cloning

- **Generated Documentation**
  - BOOTCAMP.md - 1-page overview
  - ONBOARDING.md - Complete setup guide
  - ARCHITECTURE.md - System design with Mermaid diagrams
  - CODEMAP.md - Directory tour
  - FIRST_TASKS.md - 8-10 starter issues by difficulty
  - RUNBOOK.md - Operations guide
  - DEPENDENCIES.md - Dependency graph and analysis
  - SECURITY.md - Security patterns and findings
  - RADAR.md - Tech radar and onboarding risk score
  - IMPACT.md - Change impact analysis
  - diagrams.mmd - Mermaid diagram sources
  - repo_facts.json - Structured data for automation

- **Analysis Features**
  - Tech radar for identifying modern, stable, legacy, and risky technologies
  - Security analysis with scoring
  - Change impact analysis for key files
  - Dependency graph generation
  - Version comparison (DIFF.md)

- **Integrations**
  - GitHub issue creation from starter tasks
  - Web demo server with Express
  - Plugin system for custom analyzers
  - Template packs for output customization

- **Developer Experience**
  - 205 passing tests with Vitest
  - Full TypeScript support
  - Beautiful CLI output with progress indicators
  - Streaming responses during analysis

[Unreleased]: https://github.com/Arthur742Ramos/repo-bootcamp/compare/v2.2.0...HEAD
[2.2.0]: https://github.com/Arthur742Ramos/repo-bootcamp/compare/v2.1.0...v2.2.0
[2.1.0]: https://github.com/Arthur742Ramos/repo-bootcamp/compare/v2.0.0...v2.1.0
[2.0.0]: https://github.com/Arthur742Ramos/repo-bootcamp/releases/tag/v2.0.0
[1.1.1]: https://github.com/Arthur742Ramos/repo-bootcamp/releases/tag/v1.1.1
[1.1.0]: https://github.com/Arthur742Ramos/repo-bootcamp/releases/tag/v1.1.0
[1.0.0]: https://github.com/Arthur742Ramos/repo-bootcamp/releases/tag/v1.0.0
