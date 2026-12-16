import { describe, expect, it } from "vitest";
import {
  parseMermaidDiagram,
  parseMermaidFlowchart,
  parseMermaidPie,
  parseMermaidSequence,
  renderMermaidFigure,
} from "../src/web/client/mermaid-renderer.js";

/** Minimal DOM stand-in: the renderer only builds elements, attributes and text. */
class FakeElement {
  readonly attributes = new Map<string, string>();
  readonly children: FakeElement[] = [];
  textContent: string | null = null;
  className = "";
  tabIndex = -1;
  constructor(readonly tagName: string) {}
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  append(...nodes: FakeElement[]): void {
    this.children.push(...nodes);
  }
  findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
    return this.children.flatMap((child) => [
      ...(predicate(child) ? [child] : []),
      ...child.findAll(predicate),
    ]);
  }
}

const fakeDocument = {
  createElement: (tag: string) => new FakeElement(tag),
  createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
} as unknown as Document;

function renderFake(code: string): FakeElement | null {
  return renderMermaidFigure(code, fakeDocument) as unknown as FakeElement | null;
}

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

  it("keeps self-loop edges in parsed flowcharts", () => {
    const parsed = parseMermaidFlowchart([
      "flowchart TD",
      "A[Fetch] -->|retry| A",
      "A --> B[Done]",
    ]);
    expect(parsed?.edges.map(({ from, to, label }) => [from, to, label])).toEqual([
      ["A", "A", "retry"],
      ["A", "B", undefined],
    ]);
  });

  it("renders self-loops as visible loop paths with their labels", () => {
    for (const header of ["flowchart TD", "flowchart LR"]) {
      const figure = renderFake(`${header}\n  A[Fetch] -->|retry| A\n  A --> B[Done]\n`);
      expect(figure).not.toBeNull();
      const svg = figure!.findAll((el) => el.tagName === "svg")[0];
      const edges = svg.findAll(
        (el) => el.tagName === "path" && (el.getAttribute("class") ?? "").includes("mermaid-edge")
      );
      // One edge A -> B and one loop A -> A.
      expect(edges).toHaveLength(2);
      const nodeBoxes = svg.findAll(
        (el) => el.tagName === "rect" && el.getAttribute("class") === "mermaid-node-box"
      );
      expect(nodeBoxes).toHaveLength(2);
      const nodeBox = nodeBoxes[0]; // Node A is declared first.
      const right = Number(nodeBox.getAttribute("x")) + Number(nodeBox.getAttribute("width"));
      const loop = edges.find((edge) => edge.getAttribute("d")!.startsWith(`M ${right} `));
      expect(loop).toBeDefined();
      expect(loop!.getAttribute("marker-end")).toMatch(/^url\(#mermaid-arrow-/);
      const labels = svg
        .findAll((el) => el.getAttribute("class") === "mermaid-edge-label")
        .map((el) => el.textContent);
      expect(labels).toContain("retry");

      // The loop and its label must fit within the SVG viewBox.
      const viewWidth = Number(svg.getAttribute("viewBox")!.split(" ")[2]);
      const loopLabel = svg.findAll((el) => el.textContent === "retry")[0];
      expect(Number(loopLabel.getAttribute("x")) + "retry".length * 6.6).toBeLessThanOrEqual(
        viewWidth
      );
    }
  });

  it("falls back to source for sequence statements it cannot draw", () => {
    const base = ["sequenceDiagram", "participant U as User", "U->>API: request"];
    for (const statement of [
      "alt success",
      "else failure",
      "loop every minute",
      "opt cached",
      "par parallel",
      "end",
      "Note over U,API: handshake",
      "critical retry",
      "break on error",
      "rect rgb(0, 0, 0)",
      "box Aqua Group",
      "U-xAPI: lost",
      "U-)API: async",
    ]) {
      expect(parseMermaidSequence([...base, statement]), statement).toBeNull();
    }
    expect(
      renderFake("sequenceDiagram\n  U->>API: request\n  alt ok\n  API-->>U: 200\n  end\n")
    ).toBeNull();
  });

  it("tolerates presentation-only sequence statements", () => {
    const parsed = parseMermaidDiagram(`sequenceDiagram
  %% comment
  autonumber
  participant U as User
  actor Admin

  U->>+API: request
  activate API
  API-->>-U: response
  deactivate API
`);
    expect(parsed).toEqual({
      kind: "sequence",
      participants: [
        { id: "U", label: "User" },
        { id: "Admin", label: "Admin" },
        { id: "API", label: "API" },
      ],
      messages: [
        { from: "U", to: "API", label: "request", dashed: false },
        { from: "API", to: "U", label: "response", dashed: true },
      ],
    });
  });
});
