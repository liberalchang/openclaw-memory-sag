/* @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  computeForceLayout,
  mountForceGraph,
  type ForceGraphController,
  type GraphEdge,
  type GraphNode,
} from "../src/control-ui/graph-render.js";

const NODES: GraphNode[] = [
  { id: "a", sourceKind: "vault", title: "Alpha Node", degree: 1 },
  { id: "b", sourceKind: "library", title: "Beta Manual", degree: 1 },
  { id: "c", sourceKind: "vault", title: "Isolated Node", degree: 0 },
];

const EDGES: GraphEdge[] = [{ from: "a", to: "b", score: 0.8, terms: [] }];

function fakeContext(): CanvasRenderingContext2D {
  return {
    globalAlpha: 1,
    strokeStyle: "",
    fillStyle: "",
    lineWidth: 1,
    font: "",
    textAlign: "start",
    textBaseline: "alphabetic",
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    fillText: vi.fn(),
    measureText: vi.fn((text: string) => ({ width: text.length * 6 })),
  } as unknown as CanvasRenderingContext2D;
}

function fire(target: HTMLCanvasElement, type: string, x: number, y: number): void {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y }));
}

describe("explore graph hover integration", () => {
  let host: HTMLDivElement;
  let canvas: HTMLCanvasElement;
  let controller: ForceGraphController | null;
  let positions: Map<string, { x: number; y: number }>;

  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      () => fakeContext() as unknown as CanvasRenderingContext2D,
    );
    host = document.createElement("div");
    host.className = "sag-explore-graph-pane";
    canvas = document.createElement("canvas");
    host.append(canvas);
    document.body.append(host);
    positions = computeForceLayout(NODES, EDGES, 600, 400);
    controller = null;
  });

  afterEach(() => {
    controller?.destroy();
    controller = null;
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  function mount(onSelectNode = vi.fn()): void {
    controller = mountForceGraph(canvas, {
      nodes: NODES,
      edges: EDGES,
      ariaLabel: "test graph",
      kindLabel: (kind) => (kind === "vault" ? "Vault" : "Library"),
      onSelectNode,
      onSelectEdge: vi.fn(),
    });
  }

  it("shows a tooltip with the full title and kind on hover, then clears on pointerleave", () => {
    mount();
    const alpha = positions.get("a")!;

    fire(canvas, "pointermove", alpha.x, alpha.y);

    const tooltip = host.querySelector<HTMLElement>(".sag-explore-tooltip");
    expect(tooltip).not.toBeNull();
    expect(tooltip!.hidden).toBe(false);
    expect(tooltip!.querySelector(".sag-explore-tooltip-title")?.textContent).toBe("Alpha Node");
    expect(tooltip!.querySelector(".sag-explore-tooltip-kind")?.textContent).toBe("Vault");
    expect(canvas.style.cursor).toBe("pointer");

    fire(canvas, "pointerleave", 0, 0);
    expect(tooltip!.hidden).toBe(true);
    expect(canvas.style.cursor).toBe("grab");
  });

  it("keeps click selection working while hovering", () => {
    const onSelectNode = vi.fn();
    mount(onSelectNode);
    const beta = positions.get("b")!;

    fire(canvas, "pointermove", beta.x, beta.y);
    fire(canvas, "pointerdown", beta.x, beta.y);
    fire(canvas, "pointerup", beta.x, beta.y);

    expect(onSelectNode).toHaveBeenCalledWith("b");
    const tooltip = host.querySelector<HTMLElement>(".sag-explore-tooltip");
    expect(tooltip!.hidden).toBe(false);
    expect(tooltip!.querySelector(".sag-explore-tooltip-title")?.textContent).toBe("Beta Manual");
    expect(tooltip!.querySelector(".sag-explore-tooltip-kind")?.textContent).toBe("Library");
  });
});
