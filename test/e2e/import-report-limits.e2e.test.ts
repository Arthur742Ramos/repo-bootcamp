import { execFileSync } from "child_process";
import { mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";

import { describe, expect, it } from "vitest";

import { runCli } from "./helpers.js";

describe("import report count limits", () => {
  it.each([
    ["cycles", "--max-cycles", "1junk", "nonnegative"],
    ["cycles", "--max-cycles", "", "nonnegative"],
    ["cycles", "--max-cycles", "-1", "nonnegative"],
    ["cycles", "--max-cycles", "1.5", "nonnegative"],
    ["cycles", "--max-cycles", "9007199254740992", "nonnegative"],
    ["impact", "--top", "1junk", "positive"],
    ["impact", "--top", "0", "positive"],
    ["coupling", "--top", "1e2", "positive"],
    ["coupling", "--top", "-2", "positive"],
  ])("rejects %s %s=%j before resolving a repository", async (cmd, flag, value, range) => {
    const result = await runCli([cmd, "./must-not-resolve", `${flag}=${value}`, "--json"]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(`Expected a ${range} safe integer.`);
    expect(result.stderr).not.toContain("Failed to resolve repository");
  });

  it("preserves the zero default and exact numeric cutoffs for the cycle gate", async () => {
    const fixture = await mkdtemp(join(tmpdir(), "bootcamp-cycle-gate-"));
    try {
      await writeFile(join(fixture, "a.ts"), 'import "./b";\nexport const a = 1;\n');
      await writeFile(join(fixture, "b.ts"), 'import "./a";\nexport const b = 2;\n');
      execFileSync("git", ["init", "-b", "main"], { cwd: fixture, stdio: "ignore" });
      execFileSync("git", ["add", "--", "a.ts", "b.ts"], { cwd: fixture, stdio: "ignore" });
      execFileSync(
        "git",
        [
          "-c",
          "user.name=Fixture",
          "-c",
          "user.email=fixture@example.test",
          "commit",
          "--no-gpg-sign",
          "-m",
          "fixture",
        ],
        { cwd: fixture, stdio: "ignore" }
      );
      const args = ["cycles", fixture, "--check", "--json"];
      for (const [threshold, code] of [
        [undefined, 1],
        ["0", 1],
        ["01", 0],
      ] as const) {
        const result = await runCli(
          threshold === undefined ? args : [...args, "--max-cycles", threshold]
        );
        expect(result.exitCode, result.stderr).toBe(code);
        expect(JSON.parse(result.stdout).cycleCount).toBe(1);
      }
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  }, 60_000);
});
