# CLI Reference

Complete usage guide, options, and subcommands for `bootcamp`. Return to the [README](../README.md) for quick start and overview.

## Usage

### Basic Generation

```bash
# Basic usage
bootcamp <repo-url>

# With options
bootcamp https://github.com/owner/repo \
  --branch main \
  --focus all \
  --audience backend \
  --output ./my-bootcamp \
  --verbose \
  --stats

# Analyze an existing local checkout (no clone)
bootcamp ./path/to/local/repo --no-clone
```

`<repo-url>` can be a GitHub, GitLab, or Bitbucket repository URL.

For local paths, Bootcamp analyzes the current working tree, not the branch
named by `--branch`. To inspect a different branch, pass a checkout of that
branch. Bootcamp does not switch branches in your local checkout.

### Select an agent

```bash
bootcamp <repo-url> --agent codex
bootcamp <repo-url> --agent claude-code
bootcamp ask ./repo "Where is the entrypoint?" --agent codex
bootcamp web --agent claude-code
bootcamp ./repo --agent command --agent-command node --agent-arg=/absolute/path/to/adapter.mjs
```

Copilot remains the default; it discovers eligible modern general-purpose models from the account catalog (Sol, Sonnet, Haiku, Luna), without automatically selecting premium reasoning models. Codex and
Claude Code use the installed CLI and bounded scan excerpts; pass an explicit
`--model` to override their native defaults. For Windows shim-only installs, use `--agent-executable <absolute-native-executable>` for the built-in CLI backends. The custom command receives a JSON
prompt on stdin and returns final output on stdout; it must be a trusted local
program. No provider falls back to another automatically. Web applies the
server operator's built-in provider choice, not request payloads. See
[agent selection and scope](../README.md#choose-your-ai-agent) for security,
authentication, and command-adapter details.

### Fast Mode

```bash
# Generate bootcamp quickly (~15-30s instead of ~60s)
bootcamp https://github.com/owner/repo --fast

# Fast mode skips tool-calling and inlines key files directly
# Inline file budget adapts to model context window (or use --model to override)
```

### Interactive Q&A Mode

```bash
# Start interactive mode after generation
bootcamp https://github.com/owner/repo --interactive

# Standalone Q&A without full generation
bootcamp ask https://github.com/owner/repo
```

Inside the session, type a question to ask the assistant, or use a slash command: `/help` (command reference), `/files` (list detected files), `/clear` (clear the screen), `/exit` (end the session).

### Version Comparison

```bash
# Compare current HEAD with a tag/branch/commit
bootcamp https://github.com/owner/repo --compare v1.0.0

# See what changed for onboarding (new deps, env vars, commands)
```

For a repository URL, `--compare` clones the full history, because a shallow clone
has neither the other ref nor the commits between them. If the comparison cannot be
made, the rest of the kit is still written and the command exits with an error.

### PR Diff Mode

Diff guidance compares the common ancestor of the requested refs with the head, so files,
dependencies, scripts, and version changes describe the same feature history. Public ref labels
remain in the report. PR mode starts with the usual shallow clone and deepens only its base/head
histories when needed, with three bounded increases (32, 128, then 512 ancestry levels).
A shallow candidate is accepted only when reachable cutoffs cannot hide a nearer ancestor.
This conservative check can require more history when an incomparable root is reachable.
If ancestry remains incomplete within that budget, retry with `--full-clone`; unrelated histories
fail with a clear error.
Local `--compare` uses available checkout history without fetching it.

```bash
# Analyze onboarding impact of a pull request
bootcamp diff owner/repo#123

# Or with a PR URL
bootcamp diff https://github.com/owner/repo/pull/123
```

Comparison reports inspect literal Git paths, including Unicode, glob characters and rename/copy destinations. Paths containing control characters use quoted JSON-escaped display labels (for example, `"folder\nname/index.ts"`); Markdown punctuation is protected in file labels and removed-export descriptions. Programmatic `DiffSummary` file arrays retain the original path characters.

### Watch Mode

```bash
# Re-run analysis when new commits land
bootcamp https://github.com/owner/repo --watch

# Custom polling interval (seconds)
bootcamp https://github.com/owner/repo --watch --watch-interval 60

# Allow destructive hard-reset fallback if fast-forward merge is not possible
bootcamp https://github.com/owner/repo --watch --watch-force
```

The polling interval must be a whole number of seconds from 1 to 2,147,483 (default: 30).

Each regenerated kit records the updated commit in `summary.json` and
`ANALYSIS_MANIFEST.json`, and cached phases use that commit identity. Local commits
are detected even when upstream is unchanged; working-tree edits keep phase
caching disabled.

### Environment Doctor

```bash
# Check Node, git, GitHub CLI/auth, mermaid-cli, and cache health
bootcamp doctor

# Machine-readable output (exits non-zero if a required check fails)
bootcamp doctor --json
```

### Project Configuration

```bash
# Scaffold a .bootcamprc.json in the current directory
bootcamp init

# Preview the config without writing a file
bootcamp init --print

# Preset a style pack (and/or pick a custom path)
bootcamp init --style corporate --path bootcamp.config.json
```

### Docs Drift Analyzer

```bash
# Detect stale or mismatched docs (versions, frameworks, CLI flags, badges)
bootcamp docs https://github.com/owner/repo

# Works on local paths too
bootcamp docs ./my-repo

# Auto-fix the stale sections it can repair
bootcamp docs ./my-repo --fix

# Apply available repairs and gate on the remaining issues
bootcamp docs ./my-repo --fix --check

# CI gate: exit non-zero when docs are stale
bootcamp docs ./my-repo --check
```

If no readable, nonempty README is available, drift cannot be checked and
`--check` exits nonzero. `--fix` does not create a README.

CLI flags are compared by running the project's own CLI with `--help`. That happens
only for a local path, so use one only for code you trust. A repository URL is
analyzed without running any of its code.

Flags version mismatches, undocumented frameworks/prerequisites, CLI drift, and
broken badges. Pair `--check` with `--fix` to apply available repairs, then fail
the gate only if issues remain. `--fix` requires a local checkout so repairs are
saved. Omit `--fix` to analyze a GitHub URL.

### Combined Scan

```bash
# Clone once, then report health + metrics + security + onboarding risk in one dashboard
bootcamp scan https://github.com/owner/repo

# Works on local paths too
bootcamp scan ./my-repo

# Machine-readable output (all reports plus a score summary)
bootcamp scan ./my-repo --json

# CI gate: exit non-zero when the lowest of the three scores is below the minimum
bootcamp scan ./my-repo --check --min-score 70
```

The dashboard also includes the tech-radar **onboarding-risk** score (0-100,
lower is better) alongside health/metrics/security. The absolute `--check` gate
uses the lowest of the three higher-is-better scores. With a baseline, it also
checks deterioration in all four scores, using the correct direction for risk.

### Scan Baselines and Regression Gates

Keep a scan snapshot to see whether a change makes onboarding harder, even when
scores still clear your absolute quality floor:

```bash
# Save UTF-8 JSON outside the scanned repository so the report does not affect its own scan
bootcamp scan ./my-repo --json > ./onboarding-baseline.json

# Inspect score deltas and changed readiness checks without failing on a regression
bootcamp scan ./my-repo --baseline ./onboarding-baseline.json

# Enforce both the absolute floor and no deterioration from the baseline
bootcamp scan ./my-repo --baseline ./onboarding-baseline.json --check --min-score 70

# Allow at most 3 points of deterioration per score; retain machine-readable output
bootcamp scan ./my-repo --baseline ./onboarding-baseline.json --check --max-regression 3 --json

# Also fail when any individual readiness check gets worse
bootcamp scan ./my-repo --baseline ./onboarding-baseline.json --check --check-readiness
```

The tolerance is inclusive: a 3-point decline passes at 3, but a larger decline
fails. Health, approachability and security regress when their scores decrease;
onboarding risk regresses when it increases. By default, readiness check changes
are informational. Add `--check-readiness` with both `--baseline` and `--check` to
fail if any individual check worsens (pass to warn/fail, or warn to fail), even
if its change is offset by other improvements or the numeric changes are within
tolerance. Without `--check`, comparison is informational. `--max-regression` requires both `--baseline` and `--check` and
accepts finite values from 0 to 100 (default 0). Use `--min-score 0` when only the
regression gate is wanted.

JSON reports include `metadata` (schema version, analyzer release version, scan
limit and scan scope: the normalized `--subdir` and the set of `--exclude`
patterns), `scanTruncated` and `scanWalkIncomplete`. If the scan omits files
because of `--max-files` (`scanTruncated`) or because a directory or file could
not be read (`scanWalkIncomplete`), scores are provisional, `--check` exits
nonzero, and a requested baseline comparison exits nonzero without reporting
deltas. Exactly reaching the limit does not count as truncation if no files were
omitted. Raise the limit or fix the permissions for both scans and regenerate the
baseline if necessary. Baselines marked truncated or incomplete are rejected, as
are legacy snapshots at the limit without `scanTruncated`, which cannot establish
completeness.

A completed baseline comparison adds `comparison`. Each compared score has
`before`, `after`, signed `delta`, nonnegative `regression` and
`exceedsTolerance`; `comparison.regressed` summarizes the regression gate, not the
absolute floor. `comparison.readinessRegressed` reports whether any readiness
check worsened, whether or not the readiness gate is enabled. Baselines must
be regular UTF-8 JSON files no larger than 8 MiB,
produced by the same analyzer release with the same `--max-files` setting, scan
scope and health check catalog. A baseline for `--subdir packages/a` or one set of
exclusions is rejected for a run with another subdirectory or exclusion set; the
order of `--exclude` patterns does not matter. Schema version 1 baselines did not
record a scope, so they are rejected even for an unscoped run. Old reports without metadata, malformed files and incompatible
baselines are rejected rather than silently compared. Regenerate baselines after
upgrading or modifying the analyzer, including unpublished changes that retain
the same package version.

Choose the baseline from the same repository and intended scope. Local worktrees
may have different directory names, so repository-name equality is not enforced.
Keep baseline files outside the scanned tree. These scores are deterministic
heuristics, not a security audit; changes in file-limit sampling can also change
scores. Use a suitable, identical scan budget for both snapshots.

### Continuous Onboarding Quality

This repository includes a ready-to-copy GitHub Actions workflow at
`.github/workflows/onboarding-quality.yml`. It builds Repo Bootcamp, runs the
deterministic `scan` dashboard on every push and pull request, fails when the
minimum score is missed, and uploads the machine-readable report as an artifact.
For pull requests it also summarizes base-to-PR score and readiness-check
changes in the Actions job summary, using the PR's analyzer for both revisions.
The summary skips the comparison, and says why, when either scan hit the file
limit, could not read part of the tree, or used a different file limit or scope.
The security heuristic's usual bounded sample of source files does not skip it;
the summary notes that sampling can affect the security change.
The bounded scores are heuristics, not an audit. It does not require a Copilot
token or make an AI call and needs no pull-request write permission.

### Quality benchmark

`npm run benchmark:quality -- --check` scans four pinned public repositories
covering Node, Python, Rust and a scoped Go module. It shallow-fetches each
revision into a temporary directory, compares discovered commands with the
annotated expectations in `scripts/quality-benchmark.json`, prints JSON, and
removes the checkouts. `--check` exits nonzero when an expected command is
missing. This measures exact command/source recall for a small curated sample,
not overall product quality or command precision.

Add `--live` to evaluate generated guidance with the configured Copilot model;
this sends the selected repositories' contents to Copilot and may consume model
quota. Alternatively, `--responses <directory>` uses saved JSON model responses
named after each case, without a model call. Generated results report exact
command matches and the number of literal excerpts found in scanned sources;
neither proves semantic correctness. `--manifest <file>` selects another version-1
corpus, including absolute local Git repository paths and pinned commit SHAs.

### Publishing a Generated Kit

Use the publish command to inspect or apply generated files to a clean checkout.
Apply requires a clean, full checkout. It refuses untracked changes and any index entry marked assume-unchanged or skip-worktree, including sparse checkouts with skipped entries.
Existing kit destinations must be regular, non-hard-linked files tracked under the exact output name. Destinations ignored by Git are refused unless already tracked. These checks run before creating a branch or copying files.
It previews the exact branch, files, and commit by default:

```bash
bootcamp publish ./my-repo ./.bootcamp-output/job/repo

# Explicitly create a branch, copy the kit, and commit it
bootcamp publish ./my-repo ./.bootcamp-output/job/repo --apply --branch bootcamp/onboarding-refresh

# Push the branch and open a GitHub pull request (requires gh auth)
bootcamp publish ./my-repo ./.bootcamp-output/job/repo --create-pr --base main
```

Publishing refuses to mutate a dirty checkout and only accepts known generated
artifact types. Review `ANALYSIS_MANIFEST.json` before opening the pull request.

### Repo Health Check

```bash
# Score a repo's onboarding-readiness (docs, community, quality, automation)
bootcamp health https://github.com/owner/repo

# Works on local paths too
bootcamp health ./my-repo

# Machine-readable output
bootcamp health ./my-repo --json

# CI gate: exit non-zero on a partial scan or below the minimum score (default 70)
bootcamp health ./my-repo --check --min-score 80
```

If the scan exceeds `--max-files`, the score is provisional and JSON sets
`scanTruncated` to `true`. Increase the cap before relying on that score.

### Codebase Metrics

```bash
# Report languages, size, hotspots, and an approachability score
bootcamp metrics https://github.com/owner/repo

# Works on local paths too
bootcamp metrics ./my-repo

# Machine-readable output
bootcamp metrics ./my-repo --json

# CI gate: exit non-zero on a partial scan or below the minimum score (default 70)
bootcamp metrics ./my-repo --check --min-score 75
```

If the scan exceeds `--max-files`, the score is provisional and JSON sets
`scanTruncated` to `true`. Increase the cap before relying on the score.

### Security Analysis

```bash
# Analyze security patterns, protections, and score a repo
bootcamp security https://github.com/owner/repo

# Works on local paths too
bootcamp security ./my-repo

# Machine-readable output (findings, protections, deps, score)
bootcamp security ./my-repo --json

# CI gate: fail on a partial scan or a score below the minimum (default 70)
bootcamp security ./my-repo --check --min-score 80
```

Header, rate-limiting and request-validation advice only appears for projects that
serve HTTP: a server framework among runtime dependencies, or first-party code that
starts a server. A server framework used only in tests does not count, and JSON
reports this as `servesHttp`.

When the scan exceeds `--max-files`, the score is provisional and JSON sets
`scanTruncated` to `true`. When a directory or file could not be read, the
report warns, the score is provisional and JSON sets `scanWalkIncomplete` to
`true`. Either way `--check` exits nonzero. Increase the file cap or fix the
permissions before relying on the report.

### Dependency Report

```bash
# Detect the package manager and report dependencies grouped by category
bootcamp deps https://github.com/owner/repo

# Works on local paths too
bootcamp deps ./my-repo

# Machine-readable output (counts, categories, full lists)
bootcamp deps ./my-repo --json

# Emit the Mermaid dependency graph (pipe into a renderer or a Markdown fence)
bootcamp deps ./my-repo --diagram

# Skip nested .NET projects (or other matched manifests) during discovery
bootcamp deps ./my-repo --exclude "samples/**"
```

Supports npm, Cargo, pip/Poetry, and Go module manifests at the selected repository
root. When multiple ecosystems have dependencies, reports combine their runtime,
development, optional, and peer records without merging equal names across
languages. Mixed JSON retains the primary `packageManager` and flat lists, adding
`packageManagers`, `ecosystem`, and `sourceFile` provenance; mixed documentation
and diagrams distinguish those records. Single-ecosystem JSON and tables retain
their existing records. Dependency diagrams arrange libraries vertically while
keeping full names and existing display limits. Categorized diagrams connect the
app to a Dependency Categories collection containing every displayed category;
invisible ordering links control layout without implying library dependencies.
For example, a Python app with a Node formatter reports both the Python runtime
packages and Node development tooling. No dependency installation is performed.

.NET projects (`.csproj`, `.fsproj`, `.vbproj`) and `packages.config` files are
discovered anywhere under the selected directory; each project takes central
versions from its nearest `Directory.Packages.props`, including one inherited
from a parent directory inside the repository. Inherited central files only
resolve versions for selected projects; they never add dependencies by
themselves. A package referenced by both a production and a test project is
reported as a runtime dependency. `--exclude` skips matching .NET project,
`packages.config`, and `Directory.Packages.props` files and Maven/Gradle build
files inside the selected directory. Discovery is bounded; when it stops early,
JSON sets `discoveryTruncated` to `true` and the report prints a warning.

### Tech Radar & Onboarding Risk

```bash
# Map the stack onto a modern/stable/legacy/risky radar and score onboarding risk
bootcamp radar https://github.com/owner/repo

# Works on local paths too
bootcamp radar ./my-repo

# Machine-readable output (signals + onboarding-risk score, grade, factors)
bootcamp radar ./my-repo --json

# CI gate: exit non-zero on a partial scan or above the maximum risk score
bootcamp radar ./my-repo --check --max-risk 40
```

Onboarding risk is scored 0-100 where **lower is better**, so its gate is
`--max-risk` (fail above the threshold) rather than `--min-score`. If the scan
exceeds `--max-files`, the score is provisional and JSON sets `scanTruncated` to
`true`.

### Change Impact ("Blast Radius")

```bash
# Summarize the impact of the repo's key entry-point files
bootcamp impact https://github.com/owner/repo

# Focus on one file: what does changing it affect?
bootcamp impact ./my-repo src/auth/session.ts

# Machine-readable output (imports, importedBy, affected files/tests/docs)
bootcamp impact ./my-repo src/auth/session.ts --json
```

For a specific file it lists what it imports, what imports it, and the
transitively affected files, tests, and docs. With no file it summarizes
the top key files (use `--top <n>` to widen).
If the scan exceeds `--max-files` (default 50,000, counting files and
directories), the report is partial. JSON reports expose this as
`scanTruncated`. Raise `--max-files` to include more of the repository.

### Module Coupling ("Where Do I Start Reading?")

```bash
# Rank modules by import coupling across the whole repo
bootcamp coupling https://github.com/owner/repo

# Works on local paths too
bootcamp coupling ./my-repo

# Machine-readable output (core, hubs, orphans with fan-in/fan-out)
bootcamp coupling ./my-repo --json
```

Surfaces the **load-bearing core** (modules with the highest fan-in — the
best place to start reading), the **orchestrator hubs** (highest fan-out),
and **possibly-orphaned** modules (isolated in the import graph — candidate
dead code). Use `--top <n>` to widen each section.
If the scan exceeds `--max-files` (default 50,000, counting files and directories),
the rankings cover only the scanned entries and orphan assessment is skipped.
In JSON, `scanTruncated: true` means `orphans: []` was not assessed. Raise
`--max-files` for a complete report.

### Circular Dependencies

```bash
# Detect circular import groups across the repo
bootcamp cycles https://github.com/owner/repo

# Works on local paths too
bootcamp cycles ./my-repo

# Machine-readable output (cycles with their member files)
bootcamp cycles ./my-repo --json

# CI gate: fail if a cycle exists or the scan exceeds its entry cap
bootcamp cycles ./my-repo --check

# Ratchet legacy cycles: allow up to N known groups
bootcamp cycles ./my-repo --check --max-cycles 3
```

Finds **strongly-connected import groups** (modules that mutually depend on
each other, directly or transitively) using Tarjan's algorithm on the same
import graph as `coupling` and `IMPACT.md`. Each cycle is shown as a ring
(`a.ts → b.ts → a.ts`). Test files are excluded. Circular imports are a
common source of fragile load order and hard-to-test modules, so `--check`
makes a useful CI guardrail. If the scan finds more entries than `--max-files`
(default 50,000, counting directories as well as files), the report is partial
and `--check` exits 1 even if no cycles were found. JSON reports expose this
as `scanTruncated`. Raise `--max-files` and rerun the check.

### Preflight ("Can My Machine Build This?")

```bash
# Check YOUR machine against the target repo's declared toolchain
bootcamp preflight https://github.com/owner/repo

# Works on local paths too
bootcamp preflight ./my-repo

# CI gate: exit non-zero if any required tool is missing or mismatched
bootcamp preflight ./my-repo --check

# Check one package in a monorepo, without unrelated root requirements
bootcamp preflight ./my-repo --subdir packages/api --json --check
```

Reads the repo's declared toolchain — Node (`engines.node`, `.nvmrc`,
`.node-version`), package manager (`packageManager` / Corepack), Python
(`requires-python`, `.python-version`), Go (`go.mod`), Rust
(`rust-toolchain` / `rust-toolchain.toml`), and .NET (`global.json`) — and checks each
against your local machine with a per-row remedy. Unlike `bootcamp doctor`
(which checks whether _your_ machine can run bootcamp itself), `preflight`
checks your machine against the _target_ repo's requirements. Version checks honor
all whitespace- or comma-separated bounds (for example, `>=20 <23`) and
`||` alternatives (for example, `^20.19.0 || ^22.12.0 || >=24.0.0`).
Rust checks look for the declared rustup toolchain without installing it;
components, targets, and active overrides are not checked. .NET checks consider
installed SDKs, roll-forward policies, and prerelease settings.
Custom Rust toolchain paths and .NET SDK search paths are reported as unknown
rather than executing repository-selected code. Unknown checks do not fail
`--check`; verify them manually.

`--subdir` reads declarations only in the selected directory, not its ancestors,
siblings, or descendants. Root/workspace toolchain pins and package-manager versions
are **not inherited**; run a separate root preflight when those also apply. This is
a declaration check, not a simulation of a shell or version manager's effective
environment. Paths must stay within the repository, including symlink targets.
Scoped JSON reports add `subdir` (the canonical repository-relative directory)
and `scope: "directory"`; each check's `source` identifies its repository-relative
declaration. Without `--subdir`, the existing root report shape is unchanged.

### Who Do I Ask? (Ownership Map)

```bash
# Parse CODEOWNERS and map owners to each area of the repo
bootcamp owners https://github.com/owner/repo

# Works on local paths too
bootcamp owners ./my-repo

# Machine-readable output (default owners, maintainers, per-area mapping)
bootcamp owners ./my-repo --json
```

Parses the repo's `CODEOWNERS` file, lists the **default owners** (the `*`
rule), maps owners to each **top-level area** (last-match-wins, the canonical
CODEOWNERS semantics), and lists all **maintainers** plus a best-effort
**top committers** list from whatever git history is available. Answers the
classic Day-1 question: _"who do I ask when I'm stuck?"_

Each area lists the union of owners assigned to its scanned files, including
extension rules and nested overrides. Ownerless rules clear earlier assignments;
when the scan is complete, an area is shown as unowned if none of its files has
an owner. If the scan exceeds `--max-files`, the report marks the area map as
partial and JSON sets `scanTruncated` to `true`. The CODEOWNERS rules themselves
are still reported independently of the file scan.

### What Can I Run? (Task Discovery)

```bash
# Discover build/test/run commands across every ecosystem in the repo
bootcamp tasks https://github.com/owner/repo

# Works on local paths too
bootcamp tasks ./my-repo

# Select a monorepo package (commands run from that directory)
bootcamp tasks ./my-repo --subdir packages/app

# Only show one category (install, build, test, lint, dev, run, release, other)
bootcamp tasks ./my-repo --category test

# Machine-readable output (grouped tasks + suggested getting-started sequence)
bootcamp tasks ./my-repo --json

# Opt in to a resumable checklist; mark a step only after completing it yourself
bootcamp tasks ./my-repo --session
bootcamp tasks ./my-repo --session --done 1
```

Deterministically parses the task-definition files a repo already ships —
`package.json` scripts (package-manager aware), `Makefile`, `justfile`,
go-task `Taskfile`, `docker-compose`, `pyproject.toml` (poetry / PEP 621), and
`composer.json`, plus qualifying `Cargo.toml` build/test conventions — then groups the results by category and suggests a
first-session sequence (install → build → test → dev/run). `--subdir` uses the same
contained directory selection as onboarding; invalid or missing selections fail.
A category-filtered report omits the getting-started sequence;
with `--json`, `gettingStarted` is an empty array.
Scoped JSON includes the selected `subdir`, while unscoped output retains its shape.
Standalone discovery reads supported task-definition files directly and retains its
own parser limits; onboarding `--exclude` and `--max-files` do not filter this report.
The optional session stores only confirmed step numbers in your user state
directory, separately by repository, branch and selected package. It never runs
commands. If task definitions change, progress is retained but paused; use
`--session --restart-session` to replace it with a fresh checklist. `--session
--json` emits the steps and next pending number.
Never invokes the
LLM, so non-npm repos (Rust, Go, Python, PHP) finally surface runnable
commands. Full onboarding scans use the same declared package manager and script
commands as task discovery; `package.json` declarations take precedence over
lockfiles, including Bun’s `bun.lock` and `bun.lockb`. Answers the most common Day-1 question: _"how do I build, test, and
run this?"_

At a selected root with a literal `go.mod` module declaration and contained
non-test Go source with a leading package clause, discovery also
offers native Go conventions: `go build ./...` and `go test ./...`. Declared
commands stay first; existing nonempty analysis commands remain unchanged.
Onboarding `--subdir packages/app` uses that directory's module evidence, and
excluded or unscanned manifests do not qualify. For standalone discovery, pass
the module directory itself (`bootcamp tasks ./packages/app`).

Go discovery does not run Go, resolve dependencies, search parent modules or
expand `go.work`. Workspace-only, ancestor-only, empty and nested-module-only
roots contribute no Go conventions. Source behind nested module markers or in
`vendor`, `testdata`, dot/underscore directories or dot/underscore files is
omitted, even when the nested marker is excluded from the scan. Source reads use
the selected scan inventory; standalone discovery walks at most 200 entries.
Evidence is limited to 200 candidate files/ancestor checks, 64 path components,
256 KiB per source and 1 MiB total source bytes. Symlink sources, test-only
packages, files with explicit build constraints or known implicit GOOS/GOARCH
filename suffixes (such as `demo_windows.go`, `demo_amd64.go` or
`demo_linux_amd64.go`), and `ignore` module directives do not qualify this
conservative fallback. Filename constraints are omitted even when they match
the current host; mixed packages still qualify through ordinary source files.
Unknown suffixes and names without a suffix underscore, such as
`demo_custom.go` and `windows.go`, remain ordinary source evidence. The known
suffix set includes Go's historical and future filename constraint names.

The module reader accepts literal unquoted or double-quoted module paths,
comments and supported directive blocks; raw quotes and escaped module-path
spellings are omitted. Package evidence uses a literal ASCII package clause,
not full source/manifest, platform or toolchain validation. Building/testing can
still require dependencies, platform tools or a newer Go version. No install,
tidy, generate, formatting or application entrypoint is inferred.

Taskfile discovery preserves shell-safe namespaced and quoted task names, omits internal helpers, and reads descriptions from YAML without executing task commands or templates.

Package script commands retain each declared name as one POSIX shell argument,
including spaces, quotes, and shell punctuation. Ordinary names such as `test:e2e`
remain unchanged; leading-hyphen names use the manager's `run --` option terminator.
Script bodies are never executed during discovery. These command strings target
POSIX shells such as Bash and Zsh; other shells may require different quoting.

Make discovery preserves literal multi-target rules and dotted public names in file order, including continued rule headers and trailing comments. Variable assignments, continued values/recipes, and multiline variable bodies do not declare tasks; empty and double-colon rules remain runnable tasks. It does not evaluate includes, expressions, or recipes.

Just discovery advertises public recipes that can be invoked without arguments.
It preserves single-line quoted literal defaults, exported parameters, optional
`*` variadics and defaulted variadics, plus `no-cd` attributes. Required
arguments, `_`/`private` helpers, expression or multiline defaults, and unsupported
attributes contribute no runnable guidance. Imports, modules and aliases are not
expanded. Default Justfile lookup is case-insensitive within the selected root;
multiple candidates contribute no Just commands because native Just rejects an
ambiguous lookup. Discovery never evaluates expressions or executes recipes.

Local Task includes contribute canonical names such as `task app:test`, including
namespaced `default` tasks. The root `default` remains omitted. Literal file and
directory includes resolve relative to the including Taskfile, with the same
default-file order at the root and in included directories: `Taskfile.yml`,
`taskfile.yml`, `Taskfile.yaml`, `taskfile.yaml`, followed by their `.dist.yml` and
`.dist.yaml` variants in that order. Shared files can contribute multiple namespaces;
internal include visibility propagates to descendants. Alias alternatives are not
listed. Remote or templated paths, flattening, exclusions, variables, duplicate YAML
keys, and unknown include options are unsupported; discovery skips unsupported include
branches rather than evaluating them. It does not validate every Task runtime option.

Included files must remain within the selected scan root after symlink resolution.
Full onboarding scans also require each included file to be present in the effective
walk, respecting exclusions and `--max-files`; excluded primary files never select a
lower-priority fallback. Existing root metadata discovery stays unchanged. A missing
required local include, malformed included document, duplicate canonical task, cycle,
or exceeded budget contributes no Task commands; `optional: true` permits missing
files. Reading is bounded to 64 physical files, 1 MiB per file and 8 MiB in total,
16 include levels, 128 include/namespace traversal steps, 2,000 expanded task names
(including internal tasks), 1 MiB of expanded names and 1 MiB of emitted task data.
The pure `parseTaskfile` API continues to parse one document. Generated kits use
detected commands only when analysis supplies an empty command list, including
cached responses; existing nonempty command lists and other setup fields are preserved.
Contained Taskfile content participates in scan cache identity, including recipe
edits that leave command names unchanged; ignored includes and files outside the
selected scan root do not contribute to that identity.

Python task discovery reads literal console-script declarations, including quoted
table components and escaped quoted names. Multiline TOML examples stay data;
bare dotted keys remain nested metadata. PEP 621 values must be strings, while
Poetry's string, reference/type and legacy callable tables retain literal extras arrays. This
bounded discovery does not validate or execute the full project configuration.

Cargo discovery emits only `cargo build` and `cargo test`, leaving package and
workspace selection to Cargo's native defaults. It recognizes selected-root
literal `[package]`/`[workspace]` tables, ASCII package names, implicit
`src/lib.rs`, `src/main.rs`, and simple `src/bin/<name>.rs` or
`src/bin/<name>/main.rs` targets, including literal `autolib`/`autobins` flags.
Workspaces may contain up to 64 distinct relative member paths with
qualifying contained package manifests/targets and literal `default-members`
subsets. In addition to literal members, contained terminal single-level patterns
like `crates/*` are supported when every matching directory is known and selected.
Immediate topology observation is bounded to 64 prefixes and 512 entries in total,
including regular files and hidden directories. A manifestless, excluded, truncated,
linked or otherwise ambiguous member leaves the convention unknown. Literal/glob
overlap and other glob syntax remain unsupported. All qualifying evidence must be included in the selected scan;
exclusions and file limits can therefore leave Cargo commands unknown.

This is conservative static qualification, not full TOML/Cargo validation.
Explicit target tables, recursive/other member globs, workspace excludes, `package.workspace` indirection,
empty virtual workspaces, and unknown discovery fields contribute no Cargo
commands. Unrelated manifest metadata is not interpreted. Manifest evidence is
capped at 2 MiB in total; standalone implicit-bin enumeration is capped at 512
entries. Wildcard workspaces also require a closed declared member set: supported
ordinary/dev/build and target-specific dependency tables may use `{path="../core"}`
or a detailed dependency subtable containing only a literal `path`. Each path must
resolve to an expanded declared member or the root package, with its own selected
manifest and target. Literal numeric registry versions (one to three components,
optionally caret/tilde-prefixed, or `*`) are recognized as non-path references.
At most 512 dependency declarations are observed. Automatic members outside the
declared set, cycles, renamed packages, package/workspace inheritance, legacy
`[project]` or underscore dependency aliases, extra inline/detail fields,
whole inline/dotted dependency tables, patch/replace and unknown forms leave
wildcard commands unknown; ordinary literal-member behavior is unchanged.

Successfully loaded manifests retain their separate content fingerprint. Complete
wildcard directory/membership observations add a workspace fingerprint, including
known excluded entries; incomplete enumeration never fingerprints a partial list.
The manifest-read callback remains manifest-only, with a separate optional workspace
evidence callback. Discovery never invokes Cargo, expands aliases/config, or guesses
run/install/watch commands, features, binaries, or package-selection flags.

### Auto-Create GitHub Issues

```bash
# Preview issues that would be created
bootcamp https://github.com/owner/repo --create-issues --dry-run

# Actually create issues (requires gh CLI authenticated)
bootcamp https://github.com/owner/repo --create-issues
```

Live creation supports matching GitHub repository metadata and explicitly targets `github.com/owner/repo`, independently of `GH_HOST`. GitLab, Bitbucket, and local repositories can use `--create-issues --dry-run` to export task titles and bodies for manual issue creation. Existing titles and titles successfully created in the same batch are skipped. Any creation failure makes the CLI exit unsuccessfully while preserving generated documents and honoring normal temporary-clone cleanup and `--keep-temp`.

### Web Demo Server

```bash
# Start the web UI
bootcamp web

# Or with custom port
bootcamp web --port 8080

# Then open http://localhost:3000 in your browser
```

For a monorepo, open **Run options** and enter a **Package directory**, such as `packages/app`. Commands, documentation, source links, and follow-up questions use that package. The directory must stay within the checkout; leave it blank to analyze the repository root. Reconnecting to an active run preserves the requested branch or tag, package directory, focus, audience, and scan limit in the form and copied CLI command. Editing the next repository draft keeps the terminal handoff tied to the analyzed repository.

The browser UI streams live progress, then lets you read generated Markdown with a **Rendered / Source** toggle and links between generated documents. **Copy** and **Download** always preserve the original source. JSON and other files open as source. The reader supports keyboard navigation and mobile screens.

Generated command snippets use delimiters that preserve literal backticks. Multiline task names use a quoted label with visible line-break escapes. Multiline commands appear in fenced blocks, and HTML/PDF-ready exports preserve command spacing. The formatter supports bounded inline code and fenced blocks; it is not a complete CommonMark implementation.

PDF-ready exports are HTML files intended for browser printing. They open at the device's normal reading scale; wide tables scroll inside a focusable, labeled region, including with the arrow keys. Printing retains A4 pages, 2 cm margins, 11 pt body text, and automatic table column widths.

Library/tool runbooks select their Build & Release command using the same build role as the onboarding overview, including variants such as `build:prod` and aliases such as `compile` or `bundle`.

![Web Dashboard](media/screenshot-web-dashboard.png)

The web interface allows you to analyze repositories interactively through your browser.

### Searching a generated kit

After analysis, use **Find answers in this kit** to search document contents rather than filenames. Search is case-insensitive and literal (not regex), with one result per matching source line. Select a result to open the existing reader near its Markdown heading; Close returns to the results. The separate file filter still filters names only.

Search does not call a model or search the original repository. It checks at most 64 unique generated text files, each no larger than 512 KiB, and returns the first 50 matching lines in generated-file order. Unsupported formats (including HTML/PDF), unavailable files, and files outside those limits are reported as skipped. Narrow the phrase when results are limited. Search terms and results remain in this page, not browser storage.

### Template Packs

```bash
# Use different output styles
bootcamp https://github.com/owner/repo --style corporate  # Formal, comprehensive
bootcamp https://github.com/owner/repo --style startup    # Fast, casual, emoji
bootcamp https://github.com/owner/repo --style oss        # Community-friendly (default)
bootcamp https://github.com/owner/repo --style academic   # Technical, research-oriented
bootcamp https://github.com/owner/repo --style minimal    # Lean and concise
```

### Inspect Style Packs

```bash
# List the built-in style packs and the doc sections each one enables
bootcamp styles

# Machine-readable output (sections, tone, depth, first-tasks count)
bootcamp styles --json
```

Review every `--style` option and its section coverage before you pick one.
`bootcamp style` is an accepted alias.

### Diagram Rendering

```bash
# Render Mermaid diagrams to SVG (requires @mermaid-js/mermaid-cli)
bootcamp https://github.com/owner/repo --render-diagrams

# Render to PNG format
bootcamp https://github.com/owner/repo --render-diagrams png

# Install mermaid-cli globally
npm install -g @mermaid-js/mermaid-cli
```

### Shell Completion

```bash
# Print a completion script for your shell (bash, zsh, or fish)
bootcamp completion zsh

# Install the Zsh autoload file
mkdir -p ~/.zsh/completions
bootcamp completion zsh > ~/.zsh/completions/_bootcamp
```

Add these lines to `~/.zshrc`, placing the `fpath` line before your existing
`compinit` call (or use the call below if you do not have one), then start a new
shell:

```zsh
fpath=(~/.zsh/completions $fpath)
autoload -Uz compinit
compinit
```

For the current Zsh session, you can instead run
`source <(bootcamp completion zsh)`; the script initializes completion if needed
and registers itself. In Bash, use `source <(bootcamp completion bash)` in your
current session or `~/.bashrc`. For Fish:

```fish
mkdir -p ~/.config/fish/completions
bootcamp completion fish > ~/.config/fish/completions/bootcamp.fish
```

Regenerate installed files after upgrading Bootcamp. Scripts derive nested
commands, aliases, and option values from the installed command tree, so
`bootcamp cache list --j` offers `--json` and `bootcamp --branch main scan`
uses the scan options. Paths and arbitrary option values use shell file
completion rather than command suggestions.

### Cache Management

```bash
# List cache entries (repo, phase, age, size)
bootcamp cache list

# Machine-readable listing for scripts
bootcamp cache list --json

# Remove entries older than N days (default 7)
bootcamp cache prune --max-age 14

# Clear the entire analysis cache
bootcamp cache clear
```

`--max-age` accepts finite, nonnegative days, including fractions such as `0.5`.
Invalid values fail without removing any files.

Bootcamp reuses the deps/security/impact analysis phases between runs; manage
that cache here, or bypass it for a single run with `--no-cache`. `bootcamp
cache ls` is an alias for `list`. Changing `--subdir`, `--exclude`, or `--max-files`
uses separate cached analysis. The effective file selection and loaded evidence
are fingerprinted too, including when absolute exclusions differ between
checkouts. Older entries without scan identity are listed
as legacy and regenerated on the next run.

## CLI Options

Repository scanning lists each directory in name order on every filesystem and stops directory traversal and file metadata reads when `--max-files` is reached. Excluded dependency trees are pruned, and symbolic links and special filesystem entries are skipped. Exclude patterns support glob, extglob, and brace syntax. Expansion has a 10,000-alternative ceiling and a pattern-dependent memory budget; exceeding either produces an error instead of silently dropping exclusions.

Use `--subdir packages/app` to analyze a package within a repository. Documentation, workflows, source evidence, dependencies, and runnable task definitions are read from that selected directory; reported file paths remain relative to it. AI file tools, extended analysis, plugins, interactive sessions, and watch regeneration use that directory too. The path must stay inside the repository.

In the web demo, **Run options → Find packages** clones the selected repository
and branch and lists directories containing supported package manifests. The
search skips generated/dependency directories, examines at most 2,000 entries,
and shows at most 100 directories; it may be incomplete. You can always enter
a package path manually. The temporary checkout is removed after discovery.

A manager-only exception applies when the explicitly supplied outer repository declares pnpm and its `pnpm-workspace.yaml` proves that the selected package is a member: default install and script commands use pnpm unless the child declares its own manager or lockfile (including npm locks). Only bounded root manager/membership metadata is considered; no parent sources or dependencies are imported. Empty, malformed, dynamic or unsupported declarations, excluded evidence, and nearer workspace boundaries leave selected detection unchanged. Qualification conservatively honors root-relative and absolute `--exclude` patterns; it never searches beyond the supplied repository. Literal paths and ordinary `*`/`**` workspace patterns, with exclusions, are supported. Packages under `node_modules` or `bower_components` remain excluded from inherited workspace context, as in native pnpm discovery, including contained aliases. Remote source links include the selected directory prefix.

| Option                         | Description                                                                                                   | Default             |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------- | ------------------- |
| `-b, --branch <branch>`        | Branch or tag to analyze (also used by remote onboarding clone instructions)                                  | default branch      |
| `-f, --focus <focus>`          | Focus: onboarding, architecture, contributing, all                                                            | `all`               |
| `-a, --audience <type>`        | Target: all, backend, frontend, sre                                                                           | `all`               |
| `-o, --output <dir>`           | Output directory                                                                                              | `./bootcamp-{repo}` |
| `--format <format>`            | Output format: markdown, html, pdf                                                                            | `markdown`          |
| `-m, --max-files <n>`          | Maximum files and directories to scan; a kit that hits the limit is marked partial                            | `50000`             |
| `--subdir <path>`              | Scope file scanning and onboarding evidence to a repository directory                                         | repository root     |
| `--model <model>`              | Override model selection for the selected agent                                                               | auto                |
| `--agent <provider>`           | AI backend: copilot, codex, claude-code, command                                                              | copilot             |
| `--agent-executable <path>`    | Absolute native launcher (built-in CLI only)                                                                  | -                   |
| `--agent-command <executable>` | Trusted local executable (command backend only)                                                               | -                   |
| `--agent-arg <arg>`            | Repeatable executable argument, use = for flags                                                               | -                   |
| `-s, --style <style>`          | Output style: corporate, startup, oss, academic, minimal                                                      | `oss`               |
| `-i, --interactive`            | Start Q&A mode after generation                                                                               | false               |
| `--transcript`                 | Save Q&A session to TRANSCRIPT.md                                                                             | false               |
| `-c, --compare <ref>`          | Compare with git ref, generate DIFF.md                                                                        | -                   |
| `--create-issues`              | Create GitHub issues from FIRST_TASKS                                                                         | false               |
| `--dry-run`                    | Preview issues without creating                                                                               | false               |
| `--render-diagrams [format]`   | Render Mermaid to SVG/PNG (requires mermaid-cli)                                                              | `svg`               |
| `--json-only`                  | Only generate repo_facts.json                                                                                 | false               |
| `--no-clone`                   | Use a local directory path instead of cloning                                                                 | false               |
| `--full-clone`                 | Full clone instead of shallow (slower, full history)                                                          | false               |
| `--repo-prompts <path>`        | Path to custom prompts file (default: `.bootcamp-prompts.md` in target repo)                                  | -                   |
| `--no-cache`                   | Skip reading/writing the analysis cache                                                                       | false               |
| `--fast`                       | Fast mode: inline key files, skip tools, much faster (~15-30s)                                                | false               |
| `--no-ai`                      | Offline deterministic kit generation without calling an LLM                                                   | false               |
| `--agent-instructions [kind]`  | Generate `AGENTS.md` (`agents`), Copilot instructions, `CLAUDE.md` (`claude`), `both` (legacy pair), or `all` | -                   |
| `--auth`                       | Opt-in CLI Git credentials, SSH keys, and provider tokens for private repos                                   | false               |
| `--host-provider <spec...>`    | Map a self-hosted Git host to a provider (e.g. `git.example.com=github`)                                      | -                   |
| `--exclude <globs...>`         | Extra glob patterns to skip during scanning (repeatable)                                                      | -                   |
| `--keep-temp`                  | Keep temporary clone                                                                                          | false               |
| `-w, --watch`                  | Watch mode: re-run analysis on new commits                                                                    | false               |
| `--watch-interval <seconds>`   | Polling interval for watch mode in seconds                                                                    | `30`                |
| `--watch-force`                | Allow destructive `git reset --hard` fallback in watch mode                                                   | false               |
| `--stats`                      | Show detailed statistics                                                                                      | false               |
| `-v, --verbose`                | Show tool calls and reasoning                                                                                 | false               |
| `-q, --quiet`                  | Suppress banner/progress; print only the output path (scripting/CI)                                           | false               |

## Commands

### Generate & explore

| Command                         | Description                                                                                         |
| ------------------------------- | --------------------------------------------------------------------------------------------------- |
| `bootcamp <url>`                | Generate full bootcamp documentation                                                                |
| `bootcamp ask <url>`            | Interactive Q&A without full generation                                                             |
| `bootcamp diff <owner/repo#pr>` | Generate onboarding diff for a PR                                                                   |
| `bootcamp publish <repo> <kit>` | Preview or publish a generated kit into a clean checkout (`--apply`, `--create-pr`, `--dest <dir>`) |
| `bootcamp web`                  | Start local web demo server (alias: `serve`, optional `--reuse-checkout`)                           |
| `bootcamp mcp`                  | Start a local stdio MCP server exposing deterministic onboarding tools (`--repo <dir>`)             |

### Analyze & score

All standalone analysis commands accept `--subdir <path>`, `--exclude <globs...>` (where applicable), `--auth`, and `--host-provider <host=provider>`.

With `--auth`, provider tokens from the environment are sent only to the host they belong to: `GITHUB_TOKEN`/`GH_TOKEN` to `github.com`, `GH_ENTERPRISE_TOKEN`/`GITHUB_ENTERPRISE_TOKEN` to the host named in `GH_HOST`, `GITLAB_TOKEN` to `gitlab.com` or `GITLAB_HOST`, and `AZURE_DEVOPS_EXT_GIT_PAT`/`SYSTEM_ACCESSTOKEN` to `dev.azure.com`. Other self-hosted servers use your Git credential helpers or SSH keys. Built-in hosts are always cloned over `https://`.

| Command                        | Description                                                                                                                        |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `bootcamp docs <repo>`         | Analyze documentation drift (`--check`, local `--fix`, `--subdir`)                                                                 |
| `bootcamp scan <url>`          | Combined health + metrics + security dashboard (`--json`, `--format sarif`, `--check`, `--min-score`, `--baseline`)                |
| `bootcamp health <url>`        | Score onboarding-readiness (`--json`, `--check`, `--min-score`, `--subdir`, `--exclude`)                                           |
| `bootcamp metrics <url>`       | Report codebase metrics & approachability (`--json`, `--check`, `--min-score`, `--subdir`, `--exclude`)                            |
| `bootcamp security <url>`      | Analyze security patterns & score (`--json`, `--format sarif`, `--check`, `--min-score`, `--subdir`, `--exclude`)                  |
| `bootcamp deps <url>`          | Report dependencies across npm, Cargo, pip/Poetry, Go, .NET/NuGet, Maven & Gradle (`--json`, `--diagram`, `--subdir`, `--exclude`) |
| `bootcamp radar <url>`         | Tech radar + onboarding-risk score (`--json`, `--check`, `--max-risk`, `--subdir`, `--exclude`)                                    |
| `bootcamp impact <url> [file]` | Change impact / blast radius from the import graph (`--json`, `--top`, `--subdir`, `--exclude`)                                    |
| `bootcamp coupling <url>`      | Rank modules by import coupling: load-bearing core, hubs, orphans (`--json`, `--top`, `--subdir`, `--exclude`)                     |
| `bootcamp cycles <url>`        | Detect circular import dependencies (`--json`, `--check`, `--max-cycles`, `--subdir`, `--exclude`)                                 |
| `bootcamp preflight <url>`     | Check your machine against the repo's declared toolchain (`--json`, `--check`, `--subdir`)                                         |
| `bootcamp owners <url>`        | "Who do I ask?" — CODEOWNERS map + maintainers + top committers (`--json`, `--subdir`, `--exclude`)                                |
| `bootcamp tasks <url>`         | "How do I build/test/run this?" — cross-ecosystem task discovery grouped by category (`--json`, `--category`, `--subdir`)          |

### Configure & maintain

| Command                             | Description                                                                            |
| ----------------------------------- | -------------------------------------------------------------------------------------- |
| `bootcamp init`                     | Scaffold a `.bootcamprc.json` config (`--force`, `--print`, `--path`, `--style`)       |
| `bootcamp styles`                   | List the built-in style packs and the sections each enables (`--json`, alias: `style`) |
| `bootcamp doctor`                   | Diagnose your environment (`--json`)                                                   |
| `bootcamp completion <shell>`       | Print a shell completion script (bash, zsh, fish)                                      |
| `bootcamp cache list\|prune\|clear` | Manage the analysis cache                                                              |
