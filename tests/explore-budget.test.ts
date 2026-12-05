import { describe, expect, it } from "vitest";
import { fitExploreToBudget } from "../src/explore/budget.js";
import { isPluginJsonValue } from "../src/feature-budget.js";

function nodes(count: number, padding = 0) {
  return Array.from({ length: count }, (_, index) => ({
    id: `node-${index}`,
    title: `Node ${index}`,
    degree: 1,
    ...(padding > 0 ? { padding: Array.from({ length: padding }, () => "p") } : {}),
  }));
}

function termEdges(count: number, terms: number) {
  return Array.from({ length: count }, (_, index) => ({
    from: `node-${index % 200}`,
    to: `node-${(index + 1) % 200}`,
    score: 1 - index / count,
    terms: Array.from({ length: terms }, (_, term) => ({
      term: `term-${index}-${term}`,
      score: 0.5,
    })),
  }));
}

describe("fitExploreToBudget", () => {
  it("level 0 returns a small payload unchanged", () => {
    const payload = { scope: "all", nodes: nodes(5), edges: termEdges(5, 2), total: 5, offset: 0, nextOffset: null };
    const fitted = fitExploreToBudget(payload);
    expect(fitted.nodes).toHaveLength(5);
    expect(fitted.edges).toHaveLength(5);
    expect(fitted.degraded).toBeUndefined();
    expect(isPluginJsonValue(fitted)).toBe(true);
  });

  it("level 1 shrinks edge terms until the payload fits", () => {
    const payload = {
      scope: "all",
      nodes: nodes(200),
      edges: termEdges(300, 16),
      total: 200,
      offset: 0,
      nextOffset: null,
    };
    expect(isPluginJsonValue(payload)).toBe(false);
    const fitted = fitExploreToBudget(payload);
    expect(isPluginJsonValue(fitted)).toBe(true);
    expect(fitted.degraded).toBeUndefined();
    expect(fitted.nodes).toHaveLength(200);
    expect(fitted.edges).toHaveLength(300);
    expect(fitted.edges[0]!.terms!.length).toBeLessThanOrEqual(2);
  });

  it("level 2 halves edges when term shrinking is not enough", () => {
    const paddedEdges = termEdges(300, 0).map((edge, index) => ({
      ...edge,
      padding: Array.from({ length: 10 }, () => `edge-${index}`),
    }));
    const payload = {
      scope: "all",
      nodes: nodes(200),
      edges: paddedEdges,
      total: 200,
      offset: 0,
      nextOffset: null,
    };
    expect(isPluginJsonValue(payload)).toBe(false);
    const fitted = fitExploreToBudget(payload);
    expect(isPluginJsonValue(fitted)).toBe(true);
    expect(fitted.degraded).toBe(true);
    expect(fitted.degradedReason).toBe("budget_capped");
    expect(fitted.hint).toBeTruthy();
    expect(fitted.edges.length).toBeLessThan(300);
    expect(fitted.nodes).toHaveLength(200);
  });

  it("level 3 falls back to a Top-50 node overview with degraded metadata", () => {
    const payload = {
      scope: "all",
      nodes: nodes(200, 40),
      edges: termEdges(0, 0),
      total: 200,
      offset: 0,
      nextOffset: null,
    };
    expect(isPluginJsonValue(payload)).toBe(false);
    const fitted = fitExploreToBudget(payload);
    expect(isPluginJsonValue(fitted)).toBe(true);
    expect(fitted.degraded).toBe(true);
    expect(fitted.degradedReason).toBe("budget_capped");
    expect(fitted.hint).toBeTruthy();
    expect(fitted.nodes.length).toBeLessThanOrEqual(50);
    expect(fitted.edges).toHaveLength(0);
    expect((fitted.nodes[0] as { padding?: string[] }).padding).toHaveLength(40);
  });
});
