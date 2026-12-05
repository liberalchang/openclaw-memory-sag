import { describe, expect, it } from "vitest";
import {
  buildCommunityEdges,
  buildCrossSourceCommunityEdges,
  detectExploreCommunities,
  type CommunityNodeInput,
} from "../src/explore/community.js";
import { FEATURE_BUDGET } from "../src/feature-budget.js";

function node(index: number, cluster: number): CommunityNodeInput {
  return {
    id: `rec-${String(index).padStart(4, "0")}`,
    title: `Synthetic node ${index}`,
    terms: [
      { term: `cluster${cluster}core`, weight: 1 },
      { term: `cluster${cluster}extra`, weight: 0.6 },
      { term: "shared", weight: 0.3 },
    ],
  };
}

function pairEdges(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    from: `rec-${String(index * 2).padStart(4, "0")}`,
    to: `rec-${String(index * 2 + 1).padStart(4, "0")}`,
    score: 0.5,
  }));
}

describe("detectExploreCommunities", () => {
  it("is deterministic for the same input", () => {
    const nodes = Array.from({ length: 60 }, (_, index) => node(index, index % 6));
    const edges = pairEdges(30);
    const first = detectExploreCommunities(nodes, edges);
    const second = detectExploreCommunities(nodes, edges);
    expect(second).toEqual(first);
    expect(first.length).toBeGreaterThan(0);
  });

  it("merges every connected node instead of keeping self labels", () => {
    const nodes = Array.from({ length: 10 }, (_, index) => node(index, 0));
    const edges = Array.from({ length: 9 }, (_, index) => ({
      from: `rec-${String(index).padStart(4, "0")}`,
      to: `rec-${String(index + 1).padStart(4, "0")}`,
      score: 0.9,
    }));
    const communities = detectExploreCommunities(nodes, edges);
    expect(communities.some((community) => community.id.endsWith(":isolated"))).toBe(false);
    expect(communities).toHaveLength(1);
    expect(communities[0]!.memberCount).toBe(10);
    expect(communities[0]!.internalEdges).toBe(9);
  });

  it("caps the community count at 200 and folds the tail into other", () => {
    const nodes = Array.from({ length: 420 }, (_, index) => node(index, index));
    const edges = pairEdges(210);
    const communities = detectExploreCommunities(nodes, edges);
    expect(communities.length).toBeLessThanOrEqual(200);
    const other = communities.find((community) => community.id === "cluster:v:other");
    expect(other).toBeDefined();
    expect(other!.internalEdges).toBe(11);
    expect(communities.reduce((total, community) => total + community.memberCount, 0)).toBe(420);
    expect(new Set(communities.map((community) => community.id)).size).toBe(communities.length);
    for (const community of communities) {
      expect(community.degree).toBeGreaterThanOrEqual(0);
    }
  });

  it("buckets isolated nodes", () => {
    const nodes = [node(0, 0), node(1, 0), node(2, 1), node(3, 1)];
    const communities = detectExploreCommunities(nodes, [
      { from: "rec-0000", to: "rec-0001", score: 0.5 },
    ]);
    const isolated = communities.find((community) => community.id === "cluster:v:isolated");
    expect(isolated).toBeDefined();
    expect(isolated!.memberIds.sort()).toEqual(["rec-0002", "rec-0003"]);
    expect(isolated!.internalEdges).toBe(0);
  });

  it("keeps labels, top terms, representative ids, and prefixes within budget", () => {
    const nodes = Array.from({ length: 30 }, (_, index) => node(index, index % 3));
    const communities = detectExploreCommunities(nodes, pairEdges(15));
    for (const community of communities) {
      expect(community.id.startsWith("cluster:v:")).toBe(true);
      expect(community.label.length).toBeLessThanOrEqual(FEATURE_BUDGET.titleMaxChars);
      expect(community.topTerms.length).toBeLessThanOrEqual(8);
      expect(community.memberCount).toBe(community.memberIds.length);
      expect(community.memberIds).toContain(community.representativeId);
      expect(community.internalEdges).toBeGreaterThanOrEqual(0);
      expect(community.degree).toBeGreaterThanOrEqual(0);
    }
  });

  it("caps cross-source community edges at 300", () => {
    const vault = Array.from({ length: 150 }, (_, index) => ({
      id: `cluster:v:${index}`,
      topTerms: [
        { term: `topic${index % 20}`, weight: 1 },
        { term: "shared", weight: 0.5 },
      ],
    }));
    const library = Array.from({ length: 150 }, (_, index) => ({
      id: `cluster:l:${index}`,
      topTerms: [
        { term: `topic${index % 20}`, weight: 1 },
        { term: "shared", weight: 0.5 },
      ],
    }));
    const edges = buildCrossSourceCommunityEdges(vault, library);
    expect(edges.length).toBeLessThanOrEqual(300);
    expect(edges.length).toBeGreaterThan(0);
    for (const edge of edges) {
      expect(edge.from.startsWith("cluster:v:")).toBe(true);
      expect(edge.to.startsWith("cluster:l:")).toBe(true);
      expect(edge.score).toBeGreaterThan(0);
      expect(edge.score).toBeLessThanOrEqual(1);
      expect(edge.terms.length).toBeLessThanOrEqual(4);
    }
  });

  it("aggregates intra-source community edges", () => {
    const nodes = Array.from({ length: 12 }, (_, index) => node(index, index % 2));
    const edges = pairEdges(6).map((edge, index) => ({
      ...edge,
      terms: [{ term: `term${index}`, score: 0.5 }],
    }));
    const communities = detectExploreCommunities(nodes, edges);
    const communityEdges = buildCommunityEdges(communities, edges);
    for (const edge of communityEdges) {
      expect(edge.weight).toBeGreaterThanOrEqual(1);
      expect(edge.terms.length).toBeLessThanOrEqual(4);
      expect(edge.from < edge.to).toBe(true);
    }
  });
});
