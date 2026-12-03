import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Check } from "typebox/value";
import { AccessDeniedError, resolveFeaturePrincipal } from "../src/access.js";
import { browserContract } from "../src/browser-contract.js";
import { contract } from "../src/contract.js";
import {
  EVIDENCE_TEXT_MAX_CHARS,
  evidenceSnippet,
  resolveEvidenceTerm,
  sharedExploreTerms,
} from "../src/explore/evidence.js";
import {
  buildExploreGraph,
  getExploreNeighbors,
  type ExploreNodeInput,
} from "../src/explore/graph.js";
import { openVerifiedDatabase } from "../src/host-compat/sqlite.js";
import { ensureLibrarySchema } from "../src/library/schema.js";
import { LibraryStorage } from "../src/library/storage.js";
import { createMemorySagService } from "../src/service.js";
import { StorageHost } from "../src/storage/host.js";

function node(
  id: string,
  weights: Record<string, number>,
  sourceKind: "vault" | "library" = "vault",
): ExploreNodeInput {
  return {
    id,
    sourceKind,
    title: `title-${id}`,
    terms: Object.entries(weights).map(([term, weight]) => ({ term, weight })),
  };
}

function edgeKey(from: string, to: string): string {
  return from < to ? `${from}|${to}` : `${to}|${from}`;
}

describe("Explore pure TF-IDF graph", () => {
  it("weights title terms, keeps Top-5 edges, and caps shared terms when computing cosine edges", () => {
    const nodes = [
      node("a", { alpha: 3, beta: 2, gamma: 1 }),
      node("b", { alpha: 3, beta: 2 }),
      node("c", { alpha: 1 }),
      node("d", { delta: 5 }),
      node("e", { epsilon: 4 }),
      node("f", { zeta: 3, alpha: 0.1 }),
    ];

    const graph = buildExploreGraph(nodes, { minScore: 0 });
    expect(graph.nodes).toHaveLength(6);

    const ab = graph.edges.find((edge) => edgeKey(edge.from, edge.to) === "a|b");
    expect(ab).toBeDefined();
    expect(ab!.score).toBeGreaterThan(0);
    expect(ab!.terms.length).toBeLessThanOrEqual(16);
    // beta idf dominates the near-zero idf of the corpus-wide "alpha".
    expect(ab!.terms[0]?.term).toBe("beta");
    for (let i = 1; i < ab!.terms.length; i += 1) {
      expect(ab!.terms[i - 1]!.score).toBeGreaterThanOrEqual(ab!.terms[i]!.score);
    }

    const degree = new Map(graph.nodes.map((n) => [n.id, n.degree]));
    expect(degree.get("a")).toBe(3);
    expect(degree.get("b")).toBe(3);
    expect(degree.get("c")).toBe(3);
    expect(degree.get("d")).toBe(0);
    expect(degree.get("e")).toBe(0);

    const hubTerms = {
      term0: 10,
      term1: 9,
      term2: 8,
      term3: 7,
      term4: 6,
      term5: 5,
      term6: 4,
      term7: 3,
      term8: 2,
    };
    const hub = node("hub", hubTerms);
    const leaves = Object.keys(hubTerms).map((term, index) =>
      node(`leaf${index}`, { [term]: 1, [`uniq${index}`]: 1 }),
    );
    const hubGraph = buildExploreGraph([hub, ...leaves], { minScore: 0 });
    // Every leaf keeps its only edge, so the hub retains 9 edges while asking for
    // its own Top-5 neighbours still returns exactly 5.
    expect(hubGraph.nodes.find((n) => n.id === "hub")!.degree).toBe(9);
    expect(getExploreNeighbors(hubGraph, "hub")).toHaveLength(5);
  });

  it("drops a lone short shared term but keeps the edge", () => {
    const graph = buildExploreGraph([node("x", { ab: 2 }), node("y", { ab: 1 })], {
      minScore: 0,
    });
    expect(graph.edges).toHaveLength(1);
    expect(graph.edges[0]!.terms).toEqual([]);
  });

  it("filters edges below minScore", () => {
    const nodes = [node("x", { weak: 1 }), node("y", { weak: 0.01, other: 1 })];
    expect(buildExploreGraph(nodes, { minScore: 0 }).edges).toHaveLength(1);
    expect(buildExploreGraph(nodes, { minScore: 0.05 }).edges).toHaveLength(0);
    expect(
      buildExploreGraph(nodes, { minScore: 0.05 }).nodes.every((n) => n.degree === 0),
    ).toBe(true);
  });

  it("truncates postings to the top 101 documents per term while still building edges", () => {
    const nodes: ExploreNodeInput[] = [];
    for (let i = 0; i < 105; i += 1) {
      nodes.push(
        node(`doc${String(i).padStart(3, "0")}`, {
          alpha: i === 0 ? 1000 : 1,
          [`uniq${i}`]: 1,
        }),
      );
    }

    const graph = buildExploreGraph(nodes, { minScore: 0 });
    expect(graph.edges.length).toBeGreaterThan(0);
    const touched = new Set<string>();
    for (const edge of graph.edges) {
      touched.add(edge.from);
      touched.add(edge.to);
    }
    // doc000 plus the next 100 postings are candidates; the remaining 4 never pair.
    expect(touched.has("doc000")).toBe(true);
    expect(touched.has("doc104")).toBe(false);
  });

  it("orders nodes by degree DESC then id ASC and exposes neighbours by score DESC", () => {
    const graph = buildExploreGraph(
      [
        node("c", { shared: 1 }),
        node("b", { shared: 1 }),
        node("a", { shared: 2 }),
        node("d", { lonely: 1 }),
        node("e", { lonely: 2 }),
      ],
      { minScore: 0 },
    );
    const ids = graph.nodes.map((n) => n.id);
    expect(ids.slice(0, 3)).toEqual(["a", "b", "c"]);
    expect(ids.slice(3)).toEqual(["d", "e"]);
    const neighbors = getExploreNeighbors(graph, "a");
    expect(neighbors.length).toBeGreaterThan(0);
    for (let i = 1; i < neighbors.length; i += 1) {
      expect(neighbors[i - 1]!.score).toBeGreaterThanOrEqual(neighbors[i]!.score);
    }
    expect(getExploreNeighbors(graph, "missing")).toEqual([]);
  });

  it("handles empty, single-node, and fully-disjoint graphs without throwing", () => {
    const empty = buildExploreGraph([]);
    expect(empty.nodes).toEqual([]);
    expect(empty.edges).toEqual([]);

    const single = buildExploreGraph([node("only", { alpha: 1 })]);
    expect(single.nodes).toEqual([
      { id: "only", sourceKind: "vault", title: "title-only", degree: 0 },
    ]);
    expect(single.edges).toEqual([]);

    const disjoint = buildExploreGraph([node("a", { alpha: 1 }), node("b", { beta: 1 })]);
    expect(disjoint.edges).toEqual([]);
  });
});

describe("Explore co-occurrence evidence helpers", () => {
  it("selects the highest-contribution shared term and rejects non-shared terms", () => {
    const shared = sharedExploreTerms(
      [
        { term: "alpha", weight: 2 },
        { term: "beta", weight: 1 },
      ],
      [
        { term: "alpha", weight: 3 },
        { term: "gamma", weight: 9 },
      ],
    );
    expect(shared).toEqual([{ term: "alpha", score: 6 }]);
    expect(resolveEvidenceTerm(shared)).toBe("alpha");
    expect(resolveEvidenceTerm(shared, "alpha")).toBe("alpha");
    expect(() => resolveEvidenceTerm(shared, "gamma")).toThrow(/not shared/i);
    expect(() => resolveEvidenceTerm([], "alpha")).toThrow(/not shared/i);
    expect(resolveEvidenceTerm([])).toBeUndefined();
  });

  it("truncates snippet text to 1200 characters while preserving coordinates", () => {
    const long = "x".repeat(EVIDENCE_TEXT_MAX_CHARS + 50);
    const snippet = evidenceSnippet({
      chunkId: "chunk-1",
      path: "docs/page.md",
      startLine: 3,
      endLine: 9,
      text: long,
    });
    expect(snippet).toEqual({
      chunkId: "chunk-1",
      path: "docs/page.md",
      startLine: 3,
      endLine: 9,
      text: "x".repeat(EVIDENCE_TEXT_MAX_CHARS),
    });
  });
});

describe("sag_explore and sag_explore_evidence contract parity", () => {
  it("registers 36 sag_* tools in contract, manifest, and browser contract", () => {
    const sagTools = Object.values(contract.operations)
      .map((op) => op.tool?.name)
      .filter((name): name is string => Boolean(name));
    expect(sagTools).toHaveLength(36);
    expect(sagTools).toContain("sag_explore");
    expect(sagTools).toContain("sag_explore_evidence");

    expect(contract.operations.explore.kind).toBe("query");
    expect(contract.operations.explore_evidence.kind).toBe("query");
    expect(contract.operations.explore.tool?.sideEffecting).toBe(false);
    expect(contract.operations.explore_evidence.tool?.sideEffecting).toBe(false);
    expect(browserContract.operations.explore).toEqual({ kind: "query" });
    expect(browserContract.operations.explore_evidence).toEqual({ kind: "query" });

    const rootDir = path.resolve(import.meta.dirname, "..");
    const manifest = JSON.parse(
      readFileSync(path.join(rootDir, "openclaw.plugin.json"), "utf8"),
    ) as {
      contracts?: { tools?: string[] };
      toolMetadata?: Record<string, { profiles?: string[]; sideEffecting?: boolean }>;
    };
    expect([...(manifest.contracts?.tools ?? [])].sort()).toEqual([...sagTools].sort());
    for (const name of ["sag_explore", "sag_explore_evidence"]) {
      expect(manifest.toolMetadata?.[name]).toEqual({
        profiles: ["coding"],
        sideEffecting: false,
      });
    }
  });

  it("validates graph, neighbour, and evidence input/output schemas", () => {
    const exploreInput = contract.operations.explore.input;
    expect(Check(exploreInput, {})).toBe(true);
    expect(Check(exploreInput, { scope: "vault", limit: 500, minScore: 0, offset: 0 })).toBe(true);
    expect(Check(exploreInput, { scope: "nope" })).toBe(false);
    expect(Check(exploreInput, { limit: 501 })).toBe(false);
    expect(Check(exploreInput, { minScore: 2 })).toBe(false);
    expect(Check(exploreInput, { offset: -1 })).toBe(false);

    const graphOutput = {
      scope: "all",
      nodes: [{ id: "a", sourceKind: "vault", title: "A", degree: 1 }],
      edges: [
        {
          from: "a",
          to: "b",
          score: 0.5,
          terms: [{ term: "alpha", score: 0.4 }],
        },
      ],
      total: 1,
      offset: 0,
      nextOffset: null,
    };
    expect(Check(contract.operations.explore.output, graphOutput)).toBe(true);
    expect(
      Check(contract.operations.explore.output, {
        scope: "vault",
        node: { id: "a", sourceKind: "vault", title: "A" },
        neighbors: [
          {
            id: "b",
            sourceKind: "library",
            title: "B",
            score: 0.5,
            terms: [{ term: "alpha", score: 0.4 }],
          },
        ],
      }),
    ).toBe(true);

    const evidenceInput = contract.operations.explore_evidence.input;
    expect(Check(evidenceInput, { fromId: "a", toId: "b" })).toBe(true);
    expect(Check(evidenceInput, { fromId: "a", toId: "b", term: "alpha", limit: 10 })).toBe(true);
    expect(Check(evidenceInput, { fromId: "a", toId: "b", limit: 11 })).toBe(false);
    expect(Check(evidenceInput, { fromId: "a" })).toBe(false);
    expect(
      Check(contract.operations.explore_evidence.output, {
        term: "alpha",
        from: [{ chunkId: "c1", path: "a.md", startLine: 1, endLine: 2, text: "alpha" }],
        to: [],
      }),
    ).toBe(true);
  });
});

describe("Explore storage evidence and partition visibility", () => {
  it("reads Vault co-occurrence snippets only from the caller's partition", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-explore-vault-"));
    const storeDir = path.join(dir, "store");
    const vaultDir = path.join(storeDir, "vault");
    mkdirSync(vaultDir, { recursive: true });
    const host = new StorageHost({
      storeKey: "default",
      vaultId: "default-1",
      storeDir,
      stateDbPath: path.join(storeDir, "state.sqlite"),
      vaultDir,
    });

    const privateAccess = resolveFeaturePrincipal({
      source: "tool",
      agentId: "main",
      audience: { kind: "owner-private" },
      write: true,
    });
    const conversationAccess = resolveFeaturePrincipal({
      source: "tool",
      agentId: "main",
      audience: { kind: "conversation", sessionId: "conv-explore" },
      write: false,
    });

    try {
      const first = await host.savePage(privateAccess, {
        requestId: "req-explore-a",
        type: "concept",
        title: "sharedconcept calibration handbook",
        body: "sharedconcept calibration alpha details.",
      });
      await host.savePage(privateAccess, {
        requestId: "req-explore-b",
        type: "concept",
        title: "sharedconcept calibration log",
        body: "sharedconcept calibration beta notes.",
      });

      const summaries = await host.getExploreSummaries(privateAccess);
      expect(summaries).toHaveLength(2);
      expect(summaries.every((s) => s.terms.some((t) => t.term === "sharedconcept"))).toBe(true);

      const snippets = await host.exploreSnippets(
        privateAccess,
        first.id!,
        "sharedconcept",
        5,
      );
      expect(snippets.length).toBeGreaterThan(0);
      expect(snippets[0]!.sourceId).toBe(first.id);
      expect(snippets[0]!.path.length).toBeGreaterThan(0);
      expect(snippets[0]!.text).toContain("sharedconcept");

      expect(await host.getExploreSummaries(conversationAccess)).toEqual([]);
      expect(
        await host.exploreSnippets(conversationAccess, first.id!, "sharedconcept", 5),
      ).toEqual([]);
    } finally {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);

  it("reads Library co-occurrence snippets only for ACL-visible files", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-explore-lib-"));
    const stateDir = path.join(dir, "state");
    mkdirSync(stateDir, { recursive: true });
    const db = openVerifiedDatabase(path.join(stateDir, "library.sqlite"));
    ensureLibrarySchema(db);
    const lib = new LibraryStorage({
      libraryRoot: path.join(stateDir, "library"),
      db,
      stateDir,
    });

    try {
      const first = await lib.uploadBuffer({
        filename: "shared-manual.md",
        buffer: Buffer.from("sharedconcept calibration alpha details.", "utf8"),
        stores: ["default"],
        canReadLibrary: true,
      });
      await lib.uploadBuffer({
        filename: "shared-guide.md",
        buffer: Buffer.from("sharedconcept calibration beta details.", "utf8"),
        stores: ["default"],
        canReadLibrary: true,
      });

      const summaries = lib.getExploreSummaries({ storeKey: "default", canReadLibrary: true });
      expect(summaries).toHaveLength(2);
      expect(summaries.every((s) => s.terms.some((t) => t.term === "sharedconcept"))).toBe(true);

      const snippets = await lib.exploreSnippets({
        fileId: first.fileId,
        term: "sharedconcept",
        storeKey: "default",
        canReadLibrary: true,
      });
      expect(snippets.length).toBeGreaterThan(0);
      expect(snippets[0]!.sourceId).toBe(first.fileId);
      expect(snippets[0]!.path).toMatch(/\.md$/);
      expect(snippets[0]!.text).toContain("sharedconcept");

      expect(
        await lib.exploreSnippets({
          fileId: first.fileId,
          term: "sharedconcept",
          storeKey: "other",
          canReadLibrary: true,
        }),
      ).toEqual([]);
      await expect(
        lib.exploreSnippets({ fileId: first.fileId, term: "sharedconcept" }),
      ).rejects.toThrow(/denied|canReadLibrary/i);
    } finally {
      await lib.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);
});

describe("sag_explore ACL and storeless behaviour", () => {
  it("returns an empty graph without creating a Store and hides Library from conversation scope", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-explore-acl-"));
    const stateDir = path.join(dir, "state");
    const service = createMemorySagService({
      id: "memory-sag",
      pluginConfig: { operatorRead: true, writesEnabled: true, scoring: { provider: "bm25-only" } },
      runtime: { stateDir },
    } as never);

    const privToolCtx = {
      source: "tool" as const,
      toolCallId: "tc-explore-priv",
      tool: {
        agentId: "main",
        sessionKey: "priv:main",
        sandboxed: false,
        memoryAudience: { kind: "owner-private", sessionKey: "priv:main" },
      },
    };
    const convToolCtx = {
      source: "tool" as const,
      toolCallId: "tc-explore-conv",
      tool: {
        agentId: "main",
        sessionKey: "tg:group:7",
        sandboxed: false,
        memoryAudience: { kind: "conversation", sessionId: "conv-7", sessionKey: "tg:group:7" },
      },
    };

    try {
      const empty = await service.handlers.explore({ scope: "all" }, privToolCtx);
      expect(empty).toEqual({
        scope: "all",
        nodes: [],
        edges: [],
        total: 0,
        offset: 0,
        nextOffset: null,
      });
      expect((await service.handlers.explore({ scope: "vault" }, privToolCtx)).nodes).toEqual([]);

      const conv = await service.handlers.explore({ scope: "all" }, convToolCtx);
      expect(conv.nodes).toEqual([]);
      await expect(service.handlers.explore({ scope: "library" }, convToolCtx)).rejects.toThrow(
        AccessDeniedError,
      );
    } finally {
      await service.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);
});
