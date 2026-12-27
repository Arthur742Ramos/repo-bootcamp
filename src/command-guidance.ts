import type { Command } from "./types.js";

type CommandRole = "dev" | "test" | "build";

const ROLE_TOKENS: Record<CommandRole, readonly string[]> = {
  dev: ["dev", "start", "serve", "server", "watch"],
  test: ["test", "tests", "spec", "e2e", "unit", "integration", "coverage"],
  build: ["build", "compile", "bundle"],
};
const SETUP_TOKENS = new Set([
  "install",
  "setup",
  "bootstrap",
  "deps",
  "dependencies",
  "sync",
  "restore",
  "add",
  "update",
]);
const DOTTED_TASK_TOKENS = new Set([...Object.values(ROLE_TOKENS).flat(), ...SETUP_TOKENS, "prod"]);

// A name that leads with a static check says what the script does; what follows
// is only what it checks: `typecheck:tests` type-checks the tests, running none.
const STATIC_CHECK_TOKENS = new Set([
  "typecheck",
  "tsc",
  "lint",
  "eslint",
  "format",
  "fmt",
  "prettier",
]);

function isStaticCheckName(name: string): boolean {
  const tokens = name
    .toLowerCase()
    .replace(/type[\s:_-]check|check[\s:_-]types?/g, "typecheck")
    .split(/[\s:_-]+/);
  const first = tokens.find(
    (token) => STATIC_CHECK_TOKENS.has(token) || ROLE_TOKENS.test.includes(token)
  );
  return first !== undefined && STATIC_CHECK_TOKENS.has(first);
}

/** `npm init` writes a `test` script that only prints this and fails. */
function isPlaceholderTest(command: Command): boolean {
  return /^echo\b.*\bno test specified\b.*\bexit 1$/i.test(command.description?.trim() ?? "");
}

function roleFromName(name: string): CommandRole | null {
  const tokens = name
    .toLowerCase()
    .trim()
    .split(/[\s:_-]+/);
  if (tokens.some((token) => SETUP_TOKENS.has(token))) return null;
  if (isStaticCheckName(name) && tokens.some((token) => ROLE_TOKENS.test.includes(token)))
    return null;
  // Preserve a leading build action when its output is test fixtures.
  if (tokens.some((token) => ROLE_TOKENS.build.includes(token))) {
    for (const token of tokens) {
      for (const role of ["test", "build"] as const) {
        if (ROLE_TOKENS[role].includes(token)) return role;
      }
    }
  }
  for (const role of ["test", "build", "dev"] as const) {
    if (tokens.some((token) => ROLE_TOKENS[role].includes(token))) return role;
  }
  return null;
}

function isSetupName(name: string): boolean {
  return name
    .toLowerCase()
    .split(/[\s:_-]+/)
    .some((token) => SETUP_TOKENS.has(token));
}

// Recognize one simple invocation, including whole quoted literal tokens. Shell
// pipelines, substitutions, escapes, and compound commands need repository guidance.
function invocation(command: string): string[] | null {
  const pattern = /(?:[^\s'"`$;&|<>\\]+|'[^'\n]*'|"[^"\n`$\\]*")/g;
  const matches = [...command.matchAll(pattern)];
  let end = 0;
  const tokens: string[] = [];
  for (const match of matches) {
    if (command.slice(end, match.index).trim()) return null;
    if (tokens.length && match.index === end) return null;
    const token = match[0];
    tokens.push(/^["']/.test(token) ? token.slice(1, -1) : token);
    end = match.index + token.length;
  }
  return command.slice(end).trim() || command.includes("\n") ? null : tokens;
}

function executable(token: string): string {
  return token
    .split("/")
    .at(-1)!
    .replace(/\.(?:exe|cmd)$/i, "")
    .toLowerCase();
}

function roleFromInvocation(tokens: string[]): CommandRole | null {
  const [first, action, target] = tokens;
  if (!first) return null;
  if (tokens.some((token) => ["--help", "--version", "-h"].includes(token))) return null;
  const tool = executable(first);
  if (["npm", "pnpm", "yarn", "bun", "composer"].includes(tool)) {
    if (["run", "run-script"].includes(action)) return target ? roleFromName(target) : null;
    if (["start", "test"].includes(action)) return roleFromName(action);
    if (["pnpm", "yarn", "bun"].includes(tool) && action && !action.startsWith("-")) {
      if (["exec", "x", "dlx"].includes(action)) {
        return roleFromInvocation(tokens.slice(2));
      }
      return roleFromName(action);
    }
  }
  if (["make", "just", "task"].includes(tool)) {
    return action && !action.startsWith("-") ? roleFromName(action) : null;
  }
  if (["uv", "poetry"].includes(tool) && action === "run") {
    // Options whose values can themselves be "dev" are not runnable task names.
    let index = 2;
    const valueOptions = new Set(["--group", "--extra", "--project", "--directory", "--package"]);
    const flagOptions = new Set(["--frozen", "--locked", "--no-sync", "--offline", "--no-dev"]);
    while (tokens[index]?.startsWith("-")) {
      const option = tokens[index++];
      if (valueOptions.has(option)) index++;
      else if (!flagOptions.has(option) && !option.includes("=")) return null;
    }
    const target = tokens[index] ?? "";
    const isFileTarget = /[/\\]/.test(target) || /\.[a-z0-9]+$/i.test(target);
    return roleFromInvocation(tokens.slice(index)) ?? (isFileTarget ? null : roleFromName(target));
  }
  if (tool === "npx") return roleFromInvocation(tokens.slice(1));
  if (["pytest", "vitest", "jest", "mocha", "ava"].includes(tool)) return "test";
  if (tool === "playwright" && action === "test") return "test";
  if (/^python(?:\d+(?:\.\d+)?)?$/.test(tool)) {
    if (action === "-m" && ["pytest", "unittest"].includes(target)) return "test";
    if (action === "-m" && target === "build") return "build";
    if (action === "-m" && target === "http.server") return "dev";
    if (action === "-m" && target === "flask" && tokens[3] === "run") return "dev";
    if (action && /(?:^|\/)manage\.py$/.test(action) && target === "runserver") return "dev";
  }
  if (["cargo", "go", "dotnet"].includes(tool)) {
    if (action === "test") return "test";
    if (action === "build") return "build";
    if (tool !== "go" && action === "watch") return "dev";
  }
  if (tool === "vite") {
    if (action === "build") return "build";
    return !action || action.startsWith("-") || ["dev", "serve", "preview"].includes(action)
      ? "dev"
      : null;
  }
  if (tool === "uvicorn") return action && !action.startsWith("-") ? "dev" : null;
  if (tool === "http-server") return "dev";
  if (["next", "nuxt", "astro", "webpack", "vue-cli-service"].includes(tool)) {
    return action ? roleFromName(action) : null;
  }
  if (tool === "flask" && action === "run") return "dev";
  return null;
}

// Dots carry role meaning only in proven named-task runners, never in general
// labels or filename invocations. Unknown leaf qualifiers remain conservative.
function declaredDottedTarget(
  command: Command,
  tokens: string[]
): { target: string; segments: string[] } | null {
  const tool = executable(tokens[0] ?? "");
  const target =
    command.source === "package.json" &&
    ["npm", "pnpm", "yarn", "bun"].includes(tool) &&
    (tokens[1] === "run" || (tool === "npm" && tokens[1] === "run-script")) &&
    tokens.length === 3
      ? tokens[2]
      : command.source === "Taskfile" && tool === "task" && tokens.length === 2
        ? tokens[1]
        : undefined;
  if (!target || target.startsWith("-") || /[/\\]/.test(target)) return null;
  const qualified = target.split(":");
  const leaf = qualified.pop()!;
  if (qualified.some((namespace) => !/^[A-Za-z0-9_-]+$/.test(namespace))) return null;
  const segments = leaf.toLowerCase().split(".");
  if (segments.length < 2 || segments.some((segment) => !DOTTED_TASK_TOKENS.has(segment)))
    return null;
  return { target, segments };
}

/** Languages a manifest's commands normally cover; task runners cover any. */
const MANIFEST_LANGUAGES: Record<string, readonly string[]> = {
  "package.json": ["TypeScript", "JavaScript"],
  "pyproject.toml": ["Python"],
  "Cargo.toml": ["Rust"],
  "go.mod": ["Go"],
  "composer.json": ["PHP"],
};

function coversLanguage(command: Command, language: string | undefined): boolean {
  const covered = MANIFEST_LANGUAGES[command.source];
  return !language || !covered || covered.includes(language);
}

/**
 * Say when a command comes from a manifest of another ecosystem than the main
 * language, which is listed first: Django's `npm run test` runs only its
 * JavaScript tests. Returns "" when there is nothing to qualify.
 */
export function commandCoverageNote(
  command: Command | undefined,
  languages: readonly string[]
): string {
  if (!command || coversLanguage(command, languages[0])) return "";
  return ` It comes from \`${command.source}\`, so it may not cover the ${languages[0]} code.`;
}

/**
 * Select a command using semantic labels or a bounded known invocation grammar.
 * Given the repository's languages, main one first, a command that covers the
 * main language wins over an earlier one that does not. For tests, a command
 * named `test` then wins over an earlier variant such as `test:watch`.
 */
export function findGuidanceCommand<T extends Command>(
  commands: T[],
  role: CommandRole,
  languages: readonly string[] = []
): T | undefined {
  const candidates = commands.filter((command) => {
    if (isSetupName(command.name)) return false;
    if (role === "test" && isPlaceholderTest(command)) return false;
    const tokens = invocation(command.command);
    if (tokens?.some((token) => ["--help", "--version", "-h"].includes(token))) return false;
    // Known setup operations remain setup even when their arguments mention dev/test.
    if (tokens && SETUP_TOKENS.has(tokens[1]?.toLowerCase())) return false;
    if (
      tokens &&
      ["make", "just", "task"].includes(executable(tokens[0] ?? "")) &&
      isSetupName(tokens[1] ?? "")
    )
      return false;
    if (tokens && ["run", "run-script"].includes(tokens[1]) && isSetupName(tokens[2] ?? ""))
      return false;
    // Nor can a label promote a run target that is only a static check.
    if (role === "test" && tokens?.[1] === "run" && isStaticCheckName(tokens[2] ?? ""))
      return false;
    const dotted = tokens ? declaredDottedTarget(command, tokens) : null;
    // A supplied dev/test label cannot promote a declared dotted setup target.
    if (dotted?.segments.some((segment) => SETUP_TOKENS.has(segment))) return false;
    const dottedRole =
      dotted?.target === command.name ? roleFromName(dotted.segments.join(" ")) : null;
    const namedRole = roleFromName(command.name);
    return ((tokens ? roleFromInvocation(tokens) : null) ?? dottedRole ?? namedRole) === role;
  });
  const covering = candidates.filter((command) => coversLanguage(command, languages[0]));
  const pool = covering.length ? covering : candidates;
  return (role === "test" ? pool.find((command) => command.name === "test") : undefined) ?? pool[0];
}
