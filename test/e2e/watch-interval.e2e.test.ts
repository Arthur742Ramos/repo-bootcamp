import { describe, expect, it } from "vitest";

import { runCli } from "./helpers.js";

describe("watch interval validation", () => {
  it.each(["0", "-1", "1.5", "30s", "1e3", "2147484", "9007199254740993", ""])(
    "rejects %j before resolving the repository",
    async (value) => {
      const result = await runCli([
        "./missing-watch-interval-test-repository",
        "--no-clone",
        "--watch",
        `--watch-interval=${value}`,
      ]);
      expect(result.exitCode).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("--watch-interval");
      expect(result.stderr).toContain("Expected a whole number of seconds from 1 to 2147483.");
      expect(result.stderr).not.toContain("Failed to resolve repository");
    }
  );
});
