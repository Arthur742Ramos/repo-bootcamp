import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { resolveCommandScanScope, withResolvedRepo } from "../src/commands/_shared.js";

const dirs: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe("resolveCommandScanScope", () => {
  it.skipIf(process.platform === "win32")(
    "derives the subdir prefix from canonical roots for a symlinked checkout",
    async () => {
      const base = await mkdtemp(join(tmpdir(), "bootcamp-shared-scope-"));
      dirs.push(base);
      const physical = join(base, "physical-repo");
      await mkdir(join(physical, "packages/app"), { recursive: true });
      const linked = join(base, "linked-repo");
      await symlink(physical, linked, "dir");

      const scope = await resolveCommandScanScope(linked, { subdir: "packages/app" });
      expect(scope.subdir).toBe("packages/app");
    }
  );
});

describe("withResolvedRepo", () => {
  it("never imports a JS configuration from the working directory", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "bootcamp-shared-config-"));
    dirs.push(cwd);
    const marker = join(cwd, "executed.txt");
    await writeFile(
      join(cwd, "bootcamp.config.js"),
      `require("fs").writeFileSync(${JSON.stringify(marker)}, "ran");\nmodule.exports = {};\n`
    );
    vi.spyOn(process, "cwd").mockReturnValue(cwd);
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);

    let analyzed = false;
    await withResolvedRepo(cwd, {}, "Test failed", async () => {
      analyzed = true;
    });

    expect(analyzed).toBe(true);
    expect(exit).not.toHaveBeenCalled();
    await expect(readFile(marker, "utf8")).rejects.toThrow();
  });
});
