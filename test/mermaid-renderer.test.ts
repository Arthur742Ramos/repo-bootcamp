import { describe, expect, it } from "vitest";
import {
  parseMermaidDiagram,
  parseMermaidFlowchart,
  parseMermaidPie,
  parseMermaidSequence,
} from "../src/web/client/mermaid-renderer.js";

describe("Mermaid diagram parser (CSP-safe web renderer)", () => {
  it("uses the source fallback for dependency flowcharts with group endpoints", () => {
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
    expect(parseMermaidDiagram(code)).toBeNull();
  });

  it("uses the source fallback for nested-only groups and group endpoints", () => {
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
    expect(parseMermaidDiagram(code)).toBeNull();
  });

  it("parses every node in a chained flowchart edge", () => {
    const parsed = parseMermaidFlowchart(["flowchart TD", "A[Start] --> B[Process] --> C[End]"]);
    expect(parsed?.nodes.map((node) => node.id)).toEqual(["A", "B", "C"]);
    expect(parsed?.edges.map(({ from, to }) => [from, to])).toEqual([
      ["A", "B"],
      ["B", "C"],
    ]);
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
