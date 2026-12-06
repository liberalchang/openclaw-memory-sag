import { describe, expect, it } from "vitest";
import { Check } from "typebox/value";
import { contract } from "../src/contract.js";
import {
  decodeExplorePayload,
  encodeCompactExplorePayload,
  fitCompactExploreToBudget,
  type CompactEdgeTuple,
  type CompactExplorePayload,
  type CompactNodeTuple,
  type FullExploreEdge,
  type FullExploreNode,
  type FullExplorePayload,
} from "../src/explore/codec.js";
import { countJsonNodes, expectHostBoundedOutput } from "./helpers/host-json-bound.js";

type NodeSpec = FullExploreNode & Record<string, unknown>;

function fullFixture(): FullExplorePayload {
  const nodes: NodeSpec[] = [
    {
      id: "cluster:v:a",
      sourceKind: "vault",
      title: "Cluster A",
      degree: 9,
      nodeKind: "cluster",
      memberCount: 12,
      communityId: "cluster:v:a",
      topTerms: ["急停", "调度"],
    },
    {
      id: "page-1",
      sourceKind: "vault",
      title: "AGV Safety Spec",
      degree: 4,
      recordKind: "page",
      recordType: "person",
      claimCount: 12,
    },
    {
      id: "claim-1",
      sourceKind: "vault",
      title: "Claim about e-stop",
      degree: 2,
      recordKind: "claim",
    },
    {
      id: "lib-1",
      sourceKind: "library",
      title: "forklift-manual.pdf",
      degree: 3,
    },
    {
      id: "cluster:l:a",
      sourceKind: "library",
      title: "Library Cluster",
      degree: 1,
      nodeKind: "cluster",
      memberCount: 5,
      communityId: "cluster:l:a",
    },
  ];
  const edges: FullExploreEdge[] = [
    {
      from: "cluster:v:a",
      to: "page-1",
      score: 0.7143,
      terms: [{ term: "急停", score: 0.4 }],
      edgeKind: "shared_claims",
      weight: 5,
    },
    { from: "page-1", to: "lib-1", score: 0.82, terms: [] },
    {
      from: "page-1",
      to: "cluster:l:a",
      score: 0.5,
      terms: [],
      edgeKind: "semantic",
      weight: 3,
    },
    {
      from: "claim-1",
      to: "page-1",
      score: 1,
      terms: [],
      edgeKind: "claim_entity",
      weight: 1,
    },
    {
      from: "claim-1",
      to: "cluster:v:a",
      score: 0.9,
      terms: [],
      edgeKind: "claim_relation",
      relation: "contradicts",
    },
    {
      from: "claim-1",
      to: "lib-1",
      score: 0.6667,
      terms: [],
      edgeKind: "shared_pages",
      weight: 2,
    },
  ];
  return {
    scope: "all",
    nodes,
    edges,
    total: nodes.length,
    offset: 0,
    nextOffset: null,
    level: "nodes",
    graphVersion: 7,
    totalRecords: 42,
    graphModel: "page",
    effectiveMinScore: 0.07,
    excludedClaimCount: 500,
  };
}

describe("O-9 compact codec round-trip", () => {
  it("encode ↔ decode preserves every node kind and edge kind", () => {
    const full = fullFixture();
    const compact = encodeCompactExplorePayload(full);

    expect(compact.format).toBe("compact");
    expect(Check(contract.operations.explore.output, compact)).toBe(true);
    expectHostBoundedOutput("compact-roundtrip", compact, { strictNoUndefinedKeys: true });

    const decoded = decodeExplorePayload(compact);
    expect(decoded.nodes).toHaveLength(full.nodes.length);
    expect(decoded.edges).toHaveLength(full.edges.length);

    const byId = new Map(decoded.nodes.map((node) => [node.id, node]));
    expect(byId.get("cluster:v:a")).toMatchObject({
      sourceKind: "vault",
      title: "Cluster A",
      degree: 9,
      nodeKind: "cluster",
      memberCount: 12,
    });
    expect(byId.get("page-1")).toMatchObject({
      sourceKind: "vault",
      recordKind: "page",
      recordType: "person",
      claimCount: 12,
    });
    expect(byId.get("claim-1")).toMatchObject({ recordKind: "claim" });
    expect(byId.get("lib-1")).toMatchObject({ sourceKind: "library" });
    expect(byId.get("cluster:l:a")).toMatchObject({
      sourceKind: "library",
      nodeKind: "cluster",
      memberCount: 5,
    });

    const edgeByKey = new Map(
      decoded.edges.map((edge) => [`${edge.from}|${edge.to}`, edge]),
    );
    expect(edgeByKey.get("cluster:v:a|page-1")).toMatchObject({
      edgeKind: "shared_claims",
      weight: 5,
      score: 0.7143,
    });
    expect(edgeByKey.get("page-1|lib-1")).toMatchObject({
      edgeKind: "semantic",
      score: 0.82,
    });
    expect(edgeByKey.get("page-1|lib-1")?.weight).toBeUndefined();
    expect(edgeByKey.get("page-1|cluster:l:a")).toMatchObject({
      edgeKind: "semantic",
      weight: 3,
    });
    expect(edgeByKey.get("claim-1|page-1")).toMatchObject({
      edgeKind: "claim_entity",
      weight: 1,
    });
    expect(edgeByKey.get("claim-1|cluster:v:a")).toMatchObject({
      edgeKind: "claim_relation",
      relation: "contradicts",
    });
    expect(edgeByKey.get("claim-1|lib-1")).toMatchObject({
      edgeKind: "shared_pages",
      weight: 2,
    });
  });

  it("never inlines terms: compact edges decode with an empty terms array", () => {
    const compact = encodeCompactExplorePayload(fullFixture());
    for (const edge of compact.edges) {
      expect(edge.length).toBeLessThanOrEqual(4);
    }
    for (const edge of decodeExplorePayload(compact).edges) {
      expect(edge.terms).toEqual([]);
    }
  });

  it("decodes a full object payload and a single-node neighbours payload", () => {
    const full = fullFixture();
    const decodedFull = decodeExplorePayload({
      scope: full.scope,
      nodes: full.nodes,
      edges: full.edges,
      total: full.total,
      offset: 0,
      nextOffset: null,
      level: "clusters",
      graphModel: "page",
      excludedClaimCount: 500,
    });
    expect(decodedFull.graph.level).toBe("clusters");
    expect(decodedFull.graph.excludedClaimCount).toBe(500);
    expect(decodedFull.nodes).toHaveLength(5);
    expect(decodedFull.edges[0]?.terms).toEqual([{ term: "急停", score: 0.4 }]);

    const decodedNeighbors = decodeExplorePayload({
      scope: "vault",
      node: { id: "page-1", sourceKind: "vault", title: "AGV Safety Spec" },
      neighbors: [
        {
          id: "lib-1",
          sourceKind: "library",
          title: "forklift-manual.pdf",
          score: 0.82,
          terms: [{ term: "急停", score: 0.4 }],
        },
      ],
    });
    expect(decodedNeighbors.nodes).toHaveLength(2);
    expect(decodedNeighbors.nodes[0]).toMatchObject({ id: "page-1", degree: 1 });
    expect(decodedNeighbors.edges).toEqual([
      {
        from: "page-1",
        to: "lib-1",
        score: 0.82,
        terms: [{ term: "急停", score: 0.4 }],
      },
    ]);
  });
});

function buildBudgetPayload(nodeCount = 200, edgeCount = 300): FullExplorePayload {
  const nodes: FullExploreNode[] = [];
  for (let index = 0; index < nodeCount; index += 1) {
    nodes.push({
      id: `page-${index}`,
      sourceKind: "vault",
      title: `Page ${index} AGV safety note`,
      degree: 3,
      recordKind: "page",
      recordType: index % 2 === 0 ? "person" : "project",
      claimCount: 10 + index,
    });
  }
  const edges: FullExploreEdge[] = [];
  for (let index = 0; index < edgeCount; index += 1) {
    const from = index % nodeCount;
    let to = (index * 7 + 13) % nodeCount;
    if (to === from) {
      to = (from + 1) % nodeCount;
    }
    const shared = index % 3 === 0;
    edges.push({
      from: `page-${from}`,
      to: `page-${to}`,
      score: 0.5 + (index % 50) / 100,
      terms: [
        { term: "急停", score: 0.4 },
        { term: "项目", score: 0.3 },
        { term: "系统", score: 0.2 },
        { term: "记录", score: 0.1 },
      ],
      ...(shared
        ? { edgeKind: "shared_claims" as const, weight: 3 }
        : { edgeKind: "semantic" as const }),
    });
  }
  return {
    scope: "vault",
    nodes,
    edges,
    total: nodeCount,
    offset: 0,
    nextOffset: null,
    level: "nodes",
    graphVersion: 3,
    totalRecords: nodeCount,
    graphModel: "page",
    effectiveMinScore: 0.07,
    excludedClaimCount: 2000,
  };
}

describe("O-9 compact budget", () => {
  it("keeps 200 nodes + 300 edges under 3,200 JSON nodes with zero degradation", () => {
    const full = buildBudgetPayload();
    const fullNodes = countJsonNodes(full);
    expect(fullNodes).toBeGreaterThan(6000);

    const compact = fitCompactExploreToBudget(encodeCompactExplorePayload(full));
    const compactNodes = countJsonNodes(compact);
    expect(compactNodes).toBeLessThan(3200);
    expect(compact.degraded).not.toBe(true);

    const inspection = expectHostBoundedOutput("compact-200x300", compact, {
      strictNoUndefinedKeys: true,
    });
    expect(inspection.nodes).toBe(compactNodes);
    expect(Check(contract.operations.explore.output, compact)).toBe(true);
  });

  it("mutation self-proof: inlining four terms per edge breaks the zero-degradation bound", () => {
    const compact = fitCompactExploreToBudget(
      encodeCompactExplorePayload(buildBudgetPayload()),
    );
    const mutated = structuredClone(compact) as unknown as {
      edges: unknown[];
    };
    mutated.edges = mutated.edges.map((edge) => [
      ...(edge as unknown[]),
      [
        { term: "急停", score: 0.4 },
        { term: "项目", score: 0.3 },
        { term: "系统", score: 0.2 },
        { term: "记录", score: 0.1 },
      ],
    ]);

    expect(countJsonNodes(mutated)).toBeGreaterThan(3200);
    expect(() =>
      expectHostBoundedOutput("compact-mutation", mutated, {
        strictNoUndefinedKeys: true,
      }),
    ).toThrow();
  });
});

function compactPayload(
  nodes: CompactNodeTuple[],
  edges: CompactEdgeTuple[],
): CompactExplorePayload {
  return {
    format: "compact",
    scope: "vault",
    nodes,
    edges,
    total: nodes.length,
    offset: 0,
    nextOffset: null,
    level: "nodes",
  };
}

describe("O-9 compact fit degradation", () => {
  it("halves edges by score and marks budget_capped while keeping every node", () => {
    const nodes: CompactNodeTuple[] = Array.from({ length: 200 }, (_, index) => [
      `page-${index}`,
      "vp",
      `Page ${index}`,
      3,
    ]);
    const edges: CompactEdgeTuple[] = [];
    for (let index = 0; index < 900; index += 1) {
      const from = index % 200;
      let to = (index * 7 + 13) % 200;
      if (to === from) to = (from + 1) % 200;
      edges.push([from, to, 0.2 + (index % 40) / 100]);
    }
    expect(countJsonNodes(compactPayload(nodes, edges))).toBeGreaterThan(3800);

    const fitted = fitCompactExploreToBudget(compactPayload(nodes, edges));

    expect(fitted.nodes).toHaveLength(200);
    expect(fitted.edges).toHaveLength(450);
    expect(fitted.degraded).toBe(true);
    expect(fitted.degradedReason).toBe("budget_capped");
    expect(typeof fitted.hint).toBe("string");
    expect(fitted.hint!.length).toBeGreaterThan(0);
    // A direct codec input may exceed the service's 300-edge page cap, so this
    // checks the host JSON budget rather than the Explore contract's maxItems.
    expectHostBoundedOutput("compact-halved", fitted, { strictNoUndefinedKeys: true });
  });

  it("trims nodes, drops edges touching removed nodes, and keeps remapped indices valid", () => {
    const longTitle = "x".repeat(1900);
    const nodes: CompactNodeTuple[] = Array.from({ length: 200 }, (_, index) => [
      `page-${index}`,
      "vp",
      longTitle,
      3,
    ]);
    const edges: CompactEdgeTuple[] = [];
    for (let index = 0; index < 150; index += 1) {
      const from = index % 100;
      const to = (from + 1 + Math.floor(index / 100)) % 100;
      edges.push([from, to, 0.9]);
    }
    for (let index = 0; index < 150; index += 1) {
      edges.push([index % 100, 150 + (index % 50), 0.95]);
    }

    const fitted = fitCompactExploreToBudget(compactPayload(nodes, edges));

    expect(fitted.degraded).toBe(true);
    expect(fitted.degradedReason).toBe("budget_capped");
    expect(typeof fitted.hint).toBe("string");
    expect(fitted.nodes).toHaveLength(100);
    // The 150 high-score edges that touched a removed node are gone; the
    // surviving edges among nodes 0-99 keep their original indices.
    expect(fitted.edges).toHaveLength(150);
    for (const [from, to] of fitted.edges) {
      expect(from).toBeGreaterThanOrEqual(0);
      expect(to).toBeGreaterThanOrEqual(0);
      expect(from).toBeLessThan(100);
      expect(to).toBeLessThan(100);
    }

    const decoded = decodeExplorePayload(fitted);
    const nodeIds = new Set(decoded.nodes.map((node) => node.id));
    expect(nodeIds.size).toBe(100);
    expect(nodeIds.has("page-150")).toBe(false);
    expect(decoded.edges).toHaveLength(150);
    for (const edge of decoded.edges) {
      expect(nodeIds.has(edge.from)).toBe(true);
      expect(nodeIds.has(edge.to)).toBe(true);
    }
    expect(Check(contract.operations.explore.output, fitted)).toBe(true);
  });
});
