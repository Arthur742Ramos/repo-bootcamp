import { describe, expect, it } from "vitest";
import { linkComponents } from "../src/component-graph.js";

const component = (directory: string) => ({ name: directory, description: "", directory });
const graph = (edges: Record<string, string[]>) =>
  new Map(Object.entries(edges).map(([file, imports]) => [file, { imports }]));

describe("linkComponents", () => {
  it("links components in the direction of their imports, counting files", () => {
    const links = linkComponents(
      [component("scripts/"), component("./src/web"), component("src/core/")],
      graph({
        "src/web/a.ts": ["src/core/x.ts", "src/core/y.ts", "src/web/b.ts"],
        "src/web/b.ts": ["src/core/x.ts"],
        "src/core/x.ts": [],
        "scripts/build.ts": [],
      })
    );
    expect(links).toEqual([{ from: 1, to: 2, files: 2 }]);
  });

  it("gives a file to the closest enclosing component", () => {
    const links = linkComponents(
      [component("src"), component("src/db"), component("srcset")],
      graph({ "src/app.ts": ["src/db/client.ts"], "srcset/a.ts": ["src/app.ts"] })
    );
    expect(links).toEqual([
      { from: 0, to: 1, files: 1 },
      { from: 2, to: 0, files: 1 },
    ]);
  });

  it("claims nothing for components without a directory of their own", () => {
    const links = linkComponents(
      [
        { name: "A", description: "", directory: "src" },
        { name: "B", description: "", directory: "src/" },
        { name: "C", description: "", directory: "" },
        { name: "D", description: "", directory: "lib" },
      ],
      graph({ "src/a.ts": ["lib/b.ts"], "lib/b.ts": ["src/a.ts"] })
    );
    expect(links).toEqual([]);
  });

  it("ignores tests kept beside the code, but not a component of tests", () => {
    const links = linkComponents(
      [component("core"), component("web"), component("test")],
      graph({
        "core/x.test.ts": ["web/page.ts"],
        "test/page.test.ts": ["web/page.ts"],
      })
    );
    expect(links).toEqual([{ from: 2, to: 1, files: 1 }]);
  });

  it("keeps the strongest links when there are too many to read", () => {
    const names = Array.from({ length: 8 }, (_, index) => `pkg${index}`);
    const edges: Record<string, string[]> = {};
    for (const name of names) {
      edges[`${name}/a.ts`] = names.filter((other) => other !== name).map((o) => `${o}/a.ts`);
    }
    edges["pkg7/b.ts"] = ["pkg0/a.ts"];
    const links = linkComponents(names.map(component), graph(edges));
    expect(links).toHaveLength(20);
    expect(links[0]).toEqual({ from: 7, to: 0, files: 2 });
  });
});
