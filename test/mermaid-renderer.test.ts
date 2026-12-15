import { describe, expect, it } from "vitest";
import {
  parseMermaidDiagram,
  parseMermaidFlowchart,
  parseMermaidPie,
  parseMermaidSequence,
} from "../src/web/client/mermaid-renderer.js";

describe("Mermaid diagram parser (CSP-safe web renderer)", () => {
  it("parses frontmatter-prefixed dependency flowcharts with subgraphs, shapes, entities, and invisible links", () => {
    const code = `---
config:
  flowchart:
    padding: 5
---
graph TD
  subgraph "my-app"
    APP[("my-app")]
  end
  subgraph Runtime["Runtime Dependencies"]
    direction TB
    Runtime_0["express #amp; cors"]
    Runtime_1["zod"]
    Runtime_0 ~~~ Runtime_1
  end
  APP --> Runtime
  APP -.->|dev| DevNode(["vitest"])
`;
    const parsed = parseMermaidDiagram(code);
    expect(parsed?.kind).toBe("flowchart");
    if (parsed?.kind !== "flowchart") throw new Error("expected flowchart");
    expect(parsed.direction).toBe("TD");
    expect(parsed.subgraphs.map((s) => s.label)).toEqual(["my-app", "Runtime Dependencies"]);
    expect(parsed.nodes.map((n) => n.id)).toEqual(["APP", "Runtime_0", "Runtime_1", "DevNode"]);
    const expressNode = parsed.nodes.find((n) => n.id === "Runtime_0");
    expect(expressNode?.label).toBe("express & cors");
    expect(parsed.nodes.find((n) => n.id === "APP")?.shape).toBe("cylinder");
    expect(parsed.nodes.find((n) => n.id === "DevNode")?.shape).toBe("round");
    expect(parsed.edges.find((e) => e.from === "Runtime_0" && e.to === "Runtime_1")?.style).toBe(
      "invisible"
    );
    expect(parsed.edges.find((e) => e.to === "DevNode")).toMatchObject({
      style: "dashed",
      label: "dev",
      arrow: true,
    });
  });

  it("excludes subgraph placeholder nodes for nested and forward-referenced subgraphs", () => {
    const code = `graph TD
  APP[("my-app")] --> DependencyCategories
  subgraph DependencyCategories["Dependency Categories"]
    direction TB
    subgraph Framework["Framework"]
      direction TB
      express["express"]
    end
    subgraph Testing["Testing"]
      direction TB
      vitest["vitest"]
    end
    Framework ~~~ Testing
  end
`;
    const parsed = parseMermaidDiagram(code);
    expect(parsed?.kind).toBe("flowchart");
    if (parsed?.kind !== "flowchart") throw new Error("expected flowchart");
    expect(parsed.nodes.map((n) => n.id)).toEqual(["APP", "express", "vitest"]);
    expect(parsed.edges).toContainEqual({
      from: "APP",
      to: "DependencyCategories",
      style: "solid",
      arrow: true,
    });
    expect(parsed.edges).toContainEqual({
      from: "Framework",
      to: "Testing",
      style: "invisible",
      arrow: false,
    });
  });

  it("parses sequence and pie diagrams and returns null for unsupported syntax", () => {
    const seq = parseMermaidSequence([
      "sequenceDiagram",
      "participant U as User",
      "U->>API: POST /api/analyze",
      "API-->>U: 200 jobId",
    ]);
    expect(seq).toEqual({
      kind: "sequence",
      participants: [
        { id: "U", label: "User" },
        { id: "API", label: "API" },
      ],
      messages: [
        { from: "U", to: "API", label: "POST /api/analyze", dashed: false },
        { from: "API", to: "U", label: "200 jobId", dashed: true },
      ],
    });

    const pie = parseMermaidPie(["pie title Languages", '"TypeScript" : 85', '"JSON" : 15']);
    expect(pie).toEqual({
      kind: "pie",
      title: "Languages",
      slices: [
        { label: "TypeScript", value: 85 },
        { label: "JSON", value: 15 },
      ],
    });

    expect(parseMermaidDiagram("gantt\n  title Unsupported")).toBeNull();
    expect(parseMermaidFlowchart(["not a flowchart"])).toBeNull();
  });
});
