import { describe, expect, it } from "vitest";
import {
  graphLabelFontSize,
  graphLabelPriority,
  graphNodeRadius,
  layoutGraphLabels,
  neighborHighlight,
  pickGraphNode,
  type GraphEdge,
  type GraphLabelEntry,
} from "../src/control-ui/graph-render.js";

function edge(from: string, to: string): GraphEdge {
  return { from, to, score: 0.5, terms: [] };
}

function entry(id: string, overrides: Partial<Omit<GraphLabelEntry, "id">> = {}): GraphLabelEntry {
  return {
    id,
    title: id,
    x: 100,
    y: 100,
    radius: 5,
    degree: 0,
    priority: graphLabelPriority(false, false),
    fontSize: 10,
    ...overrides,
  };
}

describe("explore graph label font sizing", () => {
  it("clamps the zoom-derived font size to 8..14px around a 10px baseline", () => {
    expect(graphLabelFontSize(0.5)).toBe(8);
    expect(graphLabelFontSize(0.7)).toBe(8);
    expect(graphLabelFontSize(1)).toBe(10);
    expect(graphLabelFontSize(1.4)).toBe(14);
    expect(graphLabelFontSize(2)).toBe(14);
  });

  it("falls back to the 10px baseline for invalid scales", () => {
    expect(graphLabelFontSize(0)).toBe(10);
    expect(graphLabelFontSize(-1)).toBe(10);
    expect(graphLabelFontSize(Number.NaN)).toBe(10);
  });
});

describe("explore graph hover hit testing", () => {
  it("uses the larger of 1.8 node radii and an 8 screen-pixel floor in world units", () => {
    const small = { id: "small", degree: 0, x: 0, y: 0 };
    expect(graphNodeRadius(0)).toBe(3);

    // scale 1: the 8px floor is 8 world units, larger than radius*1.8 = 5.4.
    expect(pickGraphNode(7.9, 0, [small], 1)).toBe("small");
    expect(pickGraphNode(8.1, 0, [small], 1)).toBeNull();

    // scale 2: the same floor is 4 world units, so radius*1.8 = 5.4 wins.
    expect(pickGraphNode(5.3, 0, [small], 2)).toBe("small");
    expect(pickGraphNode(5.5, 0, [small], 2)).toBeNull();
  });

  it("widens the radius threshold for high-degree hubs", () => {
    const hub = { id: "hub", degree: 25, x: 100, y: 0 };
    expect(graphNodeRadius(25)).toBe(7);
    // radius*1.8 = 12.6 world units at scale 1.
    expect(pickGraphNode(112.5, 0, [hub], 1)).toBe("hub");
    expect(pickGraphNode(112.7, 0, [hub], 1)).toBeNull();
  });

  it("returns the nearest matching node and null when nothing is close", () => {
    const nodes = [
      { id: "a", degree: 0, x: 50, y: 0 },
      { id: "b", degree: 0, x: 54, y: 0 },
    ];
    expect(pickGraphNode(50, 0, nodes, 1)).toBe("a");
    expect(pickGraphNode(53, 0, nodes, 1)).toBe("b");
    expect(pickGraphNode(100, 0, nodes, 1)).toBeNull();
    expect(pickGraphNode(0, 0, [], 1)).toBeNull();
  });
});

describe("explore graph hover neighbourhood", () => {
  it("includes the hovered node and every direct neighbour in both directions", () => {
    const edges = [edge("a", "b"), edge("c", "b"), edge("d", "e")];
    expect([...neighborHighlight("b", edges)].sort()).toEqual(["a", "b", "c"]);
    expect([...neighborHighlight("a", edges)].sort()).toEqual(["a", "b"]);
    expect([...neighborHighlight("e", edges)].sort()).toEqual(["d", "e"]);
  });

  it("returns just the node itself when it has no edges", () => {
    expect([...neighborHighlight("isolated", [])]).toEqual(["isolated"]);
    expect([...neighborHighlight("a", [edge("b", "c")])]).toEqual(["a"]);
  });
});

describe("explore graph label priority", () => {
  it("orders selected above hovered above ordinary labels", () => {
    expect(graphLabelPriority(true, false)).toBe(3);
    expect(graphLabelPriority(false, true)).toBe(2);
    expect(graphLabelPriority(true, true)).toBe(3);
    expect(graphLabelPriority(false, false)).toBe(1);
  });
});

describe("explore graph label collision layout", () => {
  it("places labels below the node and reports the measured rectangle", () => {
    const placements = layoutGraphLabels(
      [entry("a", { x: 100, y: 100, radius: 5, fontSize: 12, title: "abcdef" })],
      () => 36,
    );
    expect(placements).toEqual([
      {
        id: "a",
        title: "abcdef",
        x: 100,
        y: 115,
        left: 82,
        top: 103,
        width: 36,
        height: 14,
        fontSize: 12,
        priority: 1,
      },
    ]);
  });

  it("accepts higher priority first and skips colliding lower-priority labels", () => {
    const selected = entry("selected", { priority: 3, degree: 0 });
    const hovered = entry("hovered", { priority: 2, degree: 99 });
    const hub = entry("hub", { priority: 1, degree: 50 });
    const leaf = entry("leaf", { priority: 1, degree: 1 });

    expect(layoutGraphLabels([hovered, hub, selected, leaf], () => 20).map((p) => p.id)).toEqual([
      "selected",
    ]);
    expect(layoutGraphLabels([hub, hovered], () => 20).map((p) => p.id)).toEqual(["hovered"]);
  });

  it("breaks ties within a priority tier by degree, then id", () => {
    const lowDegree = entry("low-degree", { degree: 1 });
    const highDegree = entry("high-degree", { degree: 9 });
    expect(
      layoutGraphLabels([lowDegree, highDegree], () => 20).map((placement) => placement.id),
    ).toEqual(["high-degree"]);

    const alpha = entry("alpha", { degree: 4 });
    const beta = entry("beta", { degree: 4 });
    expect(layoutGraphLabels([beta, alpha], () => 20).map((placement) => placement.id)).toEqual([
      "alpha",
    ]);
  });

  it("keeps every label when the colliding rectangles are separated", () => {
    const entries = [
      entry("a", { x: 100, degree: 5 }),
      entry("b", { x: 200, degree: 3 }),
      entry("c", { x: 300, degree: 1 }),
    ];
    expect(layoutGraphLabels(entries, () => 40).map((p) => p.id)).toEqual(["a", "b", "c"]);
  });

  it("uses the injected measure to decide collisions", () => {
    const entries = [entry("a", { x: 100 }), entry("b", { x: 130 })];
    expect(layoutGraphLabels(entries, () => 80)).toHaveLength(1);
    expect(layoutGraphLabels(entries, () => 10)).toHaveLength(2);
  });

  it("never returns zero labels for overlapping candidates", () => {
    const entries = Array.from({ length: 50 }, (_, index) =>
      entry(`n${String(index).padStart(2, "0")}`, { degree: index }),
    );
    const placements = layoutGraphLabels(entries, () => 40);
    expect(placements).toHaveLength(1);
    expect(placements[0]!.id).toBe("n49");
  });

  it("truncates the rendered title while the caller keeps the full title for tooltips", () => {
    const long = "长".repeat(40);
    const focused = layoutGraphLabels([entry("a", { title: long, maxChars: 30 })], () => 40);
    expect(focused[0]!.title).toHaveLength(30);
    expect(focused[0]!.title.endsWith("…")).toBe(true);

    const ordinary = layoutGraphLabels([entry("b", { title: long })], () => 40);
    expect(ordinary[0]!.title).toHaveLength(18);
    expect(ordinary[0]!.title.endsWith("…")).toBe(true);
  });
});
