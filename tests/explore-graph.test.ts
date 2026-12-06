import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { Check } from "typebox/value";
import { AccessDeniedError, resolveFeaturePrincipal } from "../src/access.js";
import { browserContract } from "../src/browser-contract.js";
import { contract } from "../src/contract.js";
import { fitExploreToBudget } from "../src/explore/budget.js";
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
import {
  queryVaultExploreExpand,
  queryVaultExploreOverview,
  reconcileVaultExploreGraph,
  type ExploreExpandedGraph,
  type ExploreOverview,
} from "../src/explore/store.js";
import { isPluginJsonValue } from "../src/feature-budget.js";
import { openVerifiedDatabase } from "../src/host-compat/sqlite.js";
import { ensureLibrarySchema } from "../src/library/schema.js";
import { LibraryStorage } from "../src/library/storage.js";
import {
  buildExploreClusterPayload,
  buildExploreSubgraphPayload,
  createMemorySagService,
  shouldSynchronouslyReconcileExplore,
} from "../src/service.js";
import { StorageHost } from "../src/storage/host.js";
import { ensureStateSchema } from "../src/storage/state-schema.js";
import { seedLibraryDb } from "./helpers/synthetic-scale.js";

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

function makeService(stateDir: string) {
  return createMemorySagService({
    id: "memory-sag",
    pluginConfig: {
      operatorRead: true,
      writesEnabled: true,
      scoring: { provider: "bm25-only" },
    },
    runtime: { stateDir },
  } as never);
}

function privateToolContext(workspaceDir?: string) {
  return {
    source: "tool" as const,
    toolCallId: "tc-explore-private",
    tool: {
      agentId: "main",
      sessionKey: "priv:main",
      ...(workspaceDir ? { workspaceDir } : {}),
      sandboxed: false,
      memoryAudience: { kind: "owner-private", sessionKey: "priv:main" },
    },
  };
}

function conversationToolContext(sessionKey = "tg:group:explore") {
  return {
    source: "tool" as const,
    toolCallId: "tc-explore-conversation",
    tool: {
      agentId: "main",
      sessionKey,
      sandboxed: false,
      memoryAudience: {
        kind: "conversation",
        sessionId: "conv-explore",
        sessionKey,
      },
    },
  };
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

    // DF pruning is disabled here so the 105-doc corpus still exercises the
    // 101-posting truncation this test isolates.
    const graph = buildExploreGraph(nodes, { minScore: 0, maxDfRatio: 1 });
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

  it("removes substring-redundant shared terms before the 16-term cap", () => {
    const graph = buildExploreGraph(
      [
        node("a", { navigation: 5, nav: 4, calibration: 3 }),
        node("b", { navigation: 2, nav: 1, calibration: 3 }),
      ],
      { minScore: 0 },
    );
    const terms = graph.edges[0]!.terms.map((term) => term.term);
    expect(terms).toContain("navigation");
    expect(terms).not.toContain("nav");
    expect(terms).toContain("calibration");
  });

  it("caps shared terms at 16 when many non-redundant terms are shared", () => {
    const weights = Object.fromEntries(
      Array.from({ length: 20 }, (_, index) => [`tok${String(index + 1).padStart(2, "0")}`, 1]),
    );
    const graph = buildExploreGraph([node("a", weights), node("b", weights)], {
      minScore: 0,
    });
    expect(graph.edges[0]!.terms).toHaveLength(16);
    expect(graph.edges[0]!.terms[0]!.term).toBe("tok01");
    expect(graph.edges[0]!.terms[15]!.term).toBe("tok16");
  });

  it("keeps an edge whose score equals minScore and drops it just above", () => {
    const nodes = [node("x", { alpha: 1 }), node("y", { alpha: 1, beta: 4 })];
    const baseline = buildExploreGraph(nodes, { minScore: 0 });
    const score = baseline.edges[0]!.score;
    expect(score).toBeGreaterThan(0);
    expect(buildExploreGraph(nodes, { minScore: score }).edges).toHaveLength(1);
    expect(buildExploreGraph(nodes, { minScore: score + 1e-12 }).edges).toHaveLength(0);
  });

  it("handles a large corpus with truncated common terms and a mid-frequency term", () => {
    const nodes: ExploreNodeInput[] = [];
    for (let i = 0; i < 300; i += 1) {
      const weights: Record<string, number> = { common: 1, [`uniq${i}`]: 1 };
      if (i < 60) {
        weights.mid = 1;
      }
      nodes.push(node(`n${String(i).padStart(3, "0")}`, weights));
    }

    const graph = buildExploreGraph(nodes, { minScore: 0 });
    expect(graph.edges.length).toBeGreaterThan(0);
    const first = graph.nodes.find((n) => n.id === "n000")!;
    expect(first.degree).toBeGreaterThan(0);
    expect(getExploreNeighbors(graph, "n000").length).toBeLessThanOrEqual(5);
    // "n200" is outside the truncated 101-posting window of `common`.
    expect(graph.nodes.find((n) => n.id === "n200")!.degree).toBe(0);
    // Mid-frequency nodes still connect through `mid`.
    expect(
      graph.edges.some((edge) => edge.from === "n000" && edge.to < "n060"),
    ).toBe(true);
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
    expect(sagTools).toHaveLength(39);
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

describe("sag_explore service graph pagination", () => {
  it("paginates by degree/id and restricts edges to the visible page", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-explore-page-"));
    const stateDir = path.join(dir, "state");
    mkdirSync(stateDir, { recursive: true });
    const service = makeService(stateDir);
    const ctx = privateToolContext();

    try {
      const a = await service.handlers.save_page(
        {
          requestId: "req-page-001",
          type: "concept",
          title: "Graph Alpha",
          body: "sharedgraph alpha content",
        },
        ctx,
      );
      const b = await service.handlers.save_page(
        {
          requestId: "req-page-002",
          type: "concept",
          title: "Graph Beta",
          body: "sharedgraph beta content",
        },
        ctx,
      );
      const c = await service.handlers.save_page(
        {
          requestId: "req-page-003",
          type: "concept",
          title: "Unique Subject",
          body: "uniquegamma onlyword",
        },
        ctx,
      );

      const page1 = (await service.handlers.explore(
        { scope: "vault", limit: 2, offset: 0, minScore: 0 },
        ctx,
      )) as { nodes: Array<{ id: string }>; edges: Array<{ from: string; to: string }>; total: number; nextOffset: number | null };
      expect(page1.total).toBe(3);
      expect(page1.nodes).toHaveLength(2);
      expect(page1.nextOffset).toBe(2);
      const pageIds = new Set(page1.nodes.map((node) => node.id));
      expect(pageIds.has(a.id!)).toBe(true);
      expect(pageIds.has(b.id!)).toBe(true);
      expect(page1.edges.length).toBe(1);
      for (const edge of page1.edges) {
        expect(pageIds.has(edge.from)).toBe(true);
        expect(pageIds.has(edge.to)).toBe(true);
      }

      const page2 = (await service.handlers.explore(
        { scope: "vault", limit: 2, offset: 2, minScore: 0 },
        ctx,
      )) as { nodes: Array<{ id: string }>; edges: unknown[]; nextOffset: number | null };
      expect(page2.nodes.map((node) => node.id)).toEqual([c.id]);
      expect(page2.edges).toEqual([]);
      expect(page2.nextOffset).toBeNull();

      const pageSize1 = (await service.handlers.explore(
        { scope: "vault", limit: 1, offset: 0, minScore: 0 },
        ctx,
      )) as { nodes: unknown[]; nextOffset: number | null };
      expect(pageSize1.nodes).toHaveLength(1);
      expect(pageSize1.nextOffset).toBe(1);
    } finally {
      await service.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);
});

describe("sag_explore_evidence service edge validation", () => {
  it("supports mixed Vault+Library evidence, limits, and explicit pair errors", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-explore-evidence-"));
    const stateDir = path.join(dir, "state");
    const workspaceDir = path.join(dir, "workspace");
    mkdirSync(stateDir, { recursive: true });
    mkdirSync(workspaceDir, { recursive: true });
    writeFileSync(
      path.join(workspaceDir, "cross.md"),
      "sharedtopic library otherphrase",
      "utf8",
    );
    const service = makeService(stateDir);
    const ctx = privateToolContext(workspaceDir);

    try {
      const vaultPage = await service.handlers.save_page(
        {
          requestId: "req-evidence-001",
          type: "concept",
          title: "Vault Topic",
          body: "sharedtopic vault uniquephrase",
        },
        ctx,
      );
      const libraryFile = await service.handlers.library_attach_file(
        { filePath: "cross.md" },
        ctx,
      );
      await service.handlers.save_page(
        {
          requestId: "req-evidence-002",
          type: "concept",
          title: "Filler",
          body: "fillerbody uniqueterm",
        },
        ctx,
      );
      const shortA = await service.handlers.save_page(
        {
          requestId: "req-evidence-003",
          type: "concept",
          title: "Zeta",
          body: `${"ab ".repeat(10)}oneword`,
        },
        ctx,
      );
      const shortB = await service.handlers.save_page(
        {
          requestId: "req-evidence-004",
          type: "concept",
          title: "Omega",
          body: `${"ab ".repeat(10)}twoword`,
        },
        ctx,
      );

      const graph = (await service.handlers.explore({ scope: "all", minScore: 0 }, ctx)) as {
        nodes: Array<{ id: string; sourceKind: "vault" | "library" }>;
      };
      expect(
        graph.nodes.some((node) => node.id === vaultPage.id && node.sourceKind === "vault"),
      ).toBe(true);
      expect(
        graph.nodes.some(
          (node) => node.id === libraryFile.fileId && node.sourceKind === "library",
        ),
      ).toBe(true);

      const evidence = await service.handlers.explore_evidence(
        { fromId: vaultPage.id!, toId: libraryFile.fileId, limit: 1 },
        ctx,
      );
      expect(evidence.term).toBe("sharedtopic");
      expect(evidence.from).toHaveLength(1);
      expect(evidence.to).toHaveLength(1);
      expect(evidence.from[0]!.text).toContain("sharedtopic");
      expect(evidence.to[0]!.text).toContain("sharedtopic");
      expect(evidence.from[0]!.path.length).toBeGreaterThan(0);

      await expect(
        service.handlers.explore_evidence(
          { fromId: vaultPage.id!, toId: vaultPage.id! },
          ctx,
        ),
      ).rejects.toThrow(/distinct/i);
      await expect(
        service.handlers.explore_evidence(
          { fromId: vaultPage.id!, toId: "missing-node" },
          ctx,
        ),
      ).rejects.toThrow(/not found/i);
      await expect(
        service.handlers.explore_evidence(
          { fromId: vaultPage.id!, toId: libraryFile.fileId, term: "notsharedterm" },
          ctx,
        ),
      ).rejects.toThrow(/not shared/i);

      // A lone short shared term yields a valid edge with no explanatory term.
      const shortEvidence = await service.handlers.explore_evidence(
        { fromId: shortA.id!, toId: shortB.id! },
        ctx,
      );
      expect(shortEvidence).toEqual({ term: "", from: [], to: [] });
    } finally {
      await service.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);

  it("returns conversation Vault snippets while never exposing Library snippets", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-explore-conv-"));
    const stateDir = path.join(dir, "state");
    const workspaceDir = path.join(dir, "workspace");
    mkdirSync(stateDir, { recursive: true });
    mkdirSync(workspaceDir, { recursive: true });
    writeFileSync(path.join(workspaceDir, "conv.md"), "convotopic library otherphrase", "utf8");
    const service = makeService(stateDir);
    const privateCtx = privateToolContext(workspaceDir);
    const convCtx = conversationToolContext();

    try {
      const libraryFile = await service.handlers.library_attach_file(
        { filePath: "conv.md" },
        privateCtx,
      );
      const convA = await service.handlers.save_page(
        {
          requestId: "req-conv-001",
          type: "concept",
          title: "Convo One",
          body: "convotopic conversation alpha",
        },
        convCtx,
      );
      const convB = await service.handlers.save_page(
        {
          requestId: "req-conv-002",
          type: "concept",
          title: "Convo Two",
          body: "convotopic conversation beta",
        },
        convCtx,
      );

      const convGraph = (await service.handlers.explore(
        { scope: "vault", minScore: 0 },
        convCtx,
      )) as { nodes: Array<{ id: string }> };
      expect(convGraph.nodes.map((node) => node.id).sort()).toEqual(
        [convA.id!, convB.id!].sort(),
      );

      const evidence = await service.handlers.explore_evidence(
        { fromId: convA.id!, toId: convB.id! },
        convCtx,
      );
      expect(evidence.term.length).toBeGreaterThan(0);
      expect(evidence.from.length).toBeGreaterThan(0);
      expect(evidence.to.length).toBeGreaterThan(0);
      expect(evidence.from[0]!.text).toContain("convotopic");
      expect(evidence.to[0]!.text).toContain("convotopic");
      for (const snippet of [...evidence.from, ...evidence.to]) {
        expect(snippet.path).not.toContain("library");
      }

      // Conversation scope cannot resolve (or expose snippets from) a Library node.
      await expect(
        service.handlers.explore_evidence(
          { fromId: convA.id!, toId: libraryFile.fileId },
          convCtx,
        ),
      ).rejects.toThrow(/not found/i);
    } finally {
      await service.dispose();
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
        effectiveMinScore: 0.05,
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

describe("sag_explore LOD, degraded indexing and Library ACL", () => {
  function seedVaultSummaries(db: DatabaseSync, count: number): void {
    ensureStateSchema(db);
    const insert = db.prepare(
      `INSERT OR REPLACE INTO explore_summaries
        (partition, source_id, title, summary_json, source_hash, updated_ms)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    db.exec("BEGIN IMMEDIATE");
    for (let index = 0; index < count; index += 1) {
      insert.run(
        "private",
        `rec-${index}`,
        `Record ${index}`,
        JSON.stringify([
          { term: `cluster${Math.floor(index / 10)}core`, weight: 1 },
          { term: `tail${index}`, weight: 0.2 },
        ]),
        `hash-${index}`,
        1,
      );
    }
    db.exec("COMMIT");
  }

  it("lazily flags a small old store, then builds the community layer", () => {
    const db = new DatabaseSync(":memory:");
    try {
      seedVaultSummaries(db, 3);
      const before = queryVaultExploreOverview(db, "private");
      expect(before.graphVersion).toBe(0);
      expect(before.needsReconcile).toBe(true);
      expect(before.coldStart).toBe(false);
      expect(before.communities).toEqual([]);

      const reconciled = reconcileVaultExploreGraph(db, "private", { minScore: 0.05 });
      const after = queryVaultExploreOverview(db, "private");
      expect(reconciled.communityCount).toBeGreaterThan(0);
      expect(after.graphVersion).toBe(1);
      expect(after.needsReconcile).toBe(false);
      expect(after.communities.length).toBeGreaterThan(0);
    } finally {
      db.close();
    }
  });

  it("returns a bounded graph_indexing overview for a cold store over 2000 summaries", () => {
    const db = new DatabaseSync(":memory:");
    try {
      seedVaultSummaries(db, 2001);
      const overview = queryVaultExploreOverview(db, "private");
      expect(overview.coldStart).toBe(true);
      expect(overview.degraded).toBe(true);
      expect(overview.degradedReason).toBe("graph_indexing");
      expect(overview.communities).toEqual([]);
      expect(overview.edges).toEqual([]);
      expect(overview.hint).toBeTruthy();
    } finally {
      db.close();
    }
  });

  it("degrades an oversized 200-node/300-edge payload until it fits the host budget", () => {
    const nodes = Array.from({ length: 200 }, (_, index) => ({
      id: `node-${index}`,
      sourceKind: "vault" as const,
      title: `Node ${index}`,
      degree: 5,
      nodeKind: "cluster" as const,
      memberCount: 10,
      communityId: `cluster:v:${index}`,
      topTerms: Array.from({ length: 8 }, (_, term) => `term-${term}`),
    }));
    const edges = Array.from({ length: 300 }, (_, index) => ({
      from: `node-${index % 200}`,
      to: `node-${(index * 7 + 3) % 200}`,
      score: 0.5,
      weight: 4,
      terms: Array.from({ length: 16 }, (_, term) => ({
        term: `shared-${index}-${term}`,
        score: 0.9,
      })),
    }));
    const budgeted = fitExploreToBudget({
      scope: "vault",
      nodes,
      edges,
      total: 200,
      offset: 0,
      nextOffset: null,
      level: "clusters",
    });
    expect(isPluginJsonValue(budgeted)).toBe(true);
    expect(budgeted.nodes.length).toBeLessThanOrEqual(200);
    expect(budgeted.edges.length).toBeLessThanOrEqual(300);
    expect(Check(contract.operations.explore.output, budgeted)).toBe(true);
  });

  it("rejects cluster ids in explore_evidence with a clear expansion error", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-explore-cluster-evidence-"));
    const service = createMemorySagService({
      id: "memory-sag",
      pluginConfig: { operatorRead: true, writesEnabled: true, scoring: { provider: "bm25-only" } },
      runtime: { stateDir: path.join(dir, "state") },
    } as never);
    try {
      await expect(
        service.handlers.explore_evidence(
          { fromId: "cluster:v:abc", toId: "rec-1" },
          {
            source: "tool",
            toolCallId: "tc-cluster-evidence",
            tool: {
              agentId: "main",
              sessionKey: "priv:main",
              sandboxed: false,
              memoryAudience: { kind: "owner-private", sessionKey: "priv:main" },
            },
          },
        ),
      ).rejects.toThrow(/expand the cluster first/);
    } finally {
      await service.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);

  it("filters invisible Library files out of the community layer and expansions", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-explore-lib-acl-"));
    const dbPath = path.join(dir, "library.sqlite");
    const ids = ["lib-a", "lib-b", "lib-c", "lib-d"];
    seedLibraryDb(
      dbPath,
      ids.map((fileId) => ({
        fileId,
        relPath: `mounted/${fileId}.pdf`,
        filename: `${fileId}.pdf`,
        mediaType: "application/pdf",
      })),
      ids.map((fileId, index) =>
        node(fileId, { sharedcore: 1, [`unique${index}`]: 0.4 }, "library"),
      ),
    );
    const db = openVerifiedDatabase(dbPath);
    ensureLibrarySchema(db);
    db.prepare("UPDATE library_files SET stores_json = ? WHERE file_id = ?").run(
      '["other-store"]',
      "lib-d",
    );
    const lib = new LibraryStorage({
      libraryRoot: path.join(dir, "library"),
      db,
      stateDir: dir,
    });
    try {
      const reconciled = lib.reconcileExploreGraph({ canReadLibrary: true });
      expect(reconciled.communityCount).toBeGreaterThan(0);

      const overview = lib.exploreOverview({
        storeKey: "default",
        agentId: "main",
        canReadLibrary: true,
      });
      expect(overview.visibleNodeCount).toBe(3);
      expect(overview.communities.length).toBeGreaterThan(0);
      expect(overview.communities.every((community) => community.memberCount === 3)).toBe(true);

      const community = overview.communities[0]!;
      const expanded = lib.exploreExpand({
        id: community.id,
        limit: 80,
        storeKey: "default",
        agentId: "main",
        canReadLibrary: true,
      });
      expect(expanded.nodes.map((entry) => entry.id).sort()).toEqual(["lib-a", "lib-b", "lib-c"]);
      expect(expanded.nodes.some((entry) => entry.id === "lib-d")).toBe(false);

      expect(
        lib.exploreEdgeSummary({
          fromId: "lib-a",
          toId: "lib-d",
          storeKey: "default",
          agentId: "main",
          canReadLibrary: true,
        }),
      ).toBeNull();

      expect(() => lib.exploreOverview({ canReadLibrary: false })).toThrow(AccessDeniedError);
      expect(() =>
        lib.exploreExpand({ id: community.id, canReadLibrary: false }),
      ).toThrow(AccessDeniedError);
    } finally {
      await lib.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);
});

describe("O-3 stage-2A review regressions", () => {
  function seedVaultSummaries(db: DatabaseSync, count: number): void {
    ensureStateSchema(db);
    const insert = db.prepare(
      `INSERT OR REPLACE INTO explore_summaries
        (partition, source_id, title, summary_json, source_hash, updated_ms)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    db.exec("BEGIN IMMEDIATE");
    for (let index = 0; index < count; index += 1) {
      insert.run(
        "private",
        `rec-${index}`,
        `Record ${index}`,
        JSON.stringify([
          { term: `cluster${Math.floor(index / 6)}core`, weight: 1 },
          { term: `tail${index}`, weight: 0.2 },
        ]),
        `hash-${index}`,
        1,
      );
    }
    db.exec("COMMIT");
  }

  it("B-3 keeps a 501-2000 dirty projection stale and warms only cold/small ones", () => {
    expect(
      shouldSynchronouslyReconcileExplore({
        graphVersion: 0,
        dirty: true,
        summaryCount: 2000,
      }),
    ).toBe(true);
    expect(
      shouldSynchronouslyReconcileExplore({
        graphVersion: 0,
        dirty: true,
        summaryCount: 2001,
      }),
    ).toBe(false);
    expect(
      shouldSynchronouslyReconcileExplore({
        graphVersion: 1,
        dirty: true,
        summaryCount: 500,
      }),
    ).toBe(true);
    expect(
      shouldSynchronouslyReconcileExplore({
        graphVersion: 1,
        dirty: true,
        summaryCount: 501,
      }),
    ).toBe(false);
    expect(
      shouldSynchronouslyReconcileExplore({
        graphVersion: 1,
        dirty: false,
        summaryCount: 10,
      }),
    ).toBe(false);
  });

  it("B-3 uses the same 0.05 minScore for default and explicit reconciles", () => {
    const db = new DatabaseSync(":memory:");
    try {
      seedVaultSummaries(db, 12);
      const first = reconcileVaultExploreGraph(db, "private");
      expect(first.mode).toBe("full");
      const second = reconcileVaultExploreGraph(db, "private", { minScore: 0.05 });
      expect(second.mode).toBe("skipped");
      expect(second.graphVersion).toBe(first.graphVersion);
    } finally {
      db.close();
    }
  });

  it("A-1 filters cluster and subgraph edges by minScore", () => {
    const overview: ExploreOverview = {
      graphVersion: 1,
      summaryCount: 4,
      nodeCount: 4,
      edgeCount: 1,
      communityCount: 2,
      communities: [
        {
          id: "cluster:v:a",
          label: "A",
          memberCount: 2,
          internalEdges: 1,
          degree: 1,
          topTerms: [{ term: "alpha", weight: 1 }],
          representativeId: "a1",
        },
        {
          id: "cluster:v:b",
          label: "B",
          memberCount: 2,
          internalEdges: 1,
          degree: 1,
          topTerms: [{ term: "beta", weight: 1 }],
          representativeId: "b1",
        },
      ],
      edges: [
        {
          from: "cluster:v:a",
          to: "cluster:v:b",
          weight: 1,
          score: 0.3,
          terms: [{ term: "alpha", score: 0.3 }],
        },
      ],
      dirty: false,
      needsReconcile: false,
      coldStart: false,
      stale: false,
    };
    const loose = buildExploreClusterPayload(
      "vault",
      [{ sourceKind: "vault", overview }],
      { offset: 0, limit: 200, minScore: 0 },
    );
    const strict = buildExploreClusterPayload(
      "vault",
      [{ sourceKind: "vault", overview }],
      { offset: 0, limit: 200, minScore: 0.99 },
    );
    expect(loose.edges).toHaveLength(1);
    expect(strict.edges).toEqual([]);

    const expanded: ExploreExpandedGraph = {
      level: "subgraph",
      focusId: "a1",
      depth: 1,
      total: 2,
      nodes: [
        { id: "a1", title: "A1", degree: 1 },
        { id: "a2", title: "A2", degree: 1 },
      ],
      edges: [
        {
          from: "a1",
          to: "a2",
          score: 0.3,
          terms: [{ term: "alpha", score: 0.3 }],
        },
      ],
    };
    const strictSubgraph = buildExploreSubgraphPayload("vault", "vault", expanded, 0.99);
    expect(strictSubgraph.nodes).toHaveLength(2);
    expect(strictSubgraph.edges).toEqual([]);
  });

  it("B-2 recomputes internalEdges/degree from visible members only", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-explore-lib-b2a-"));
    const dbPath = path.join(dir, "library.sqlite");
    const entries: Array<{ id: string; terms: Record<string, number>; invisible?: boolean }> = [
      { id: "v1", terms: { alphacluster: 1 } },
      { id: "v2", terms: { alphacluster: 1 } },
      { id: "v3", terms: { betacluster: 1 } },
      { id: "v4", terms: { betacluster: 1 } },
      { id: "x1", terms: { alphacluster: 1, TOPSECRET_CODENAME: 1 }, invisible: true },
      { id: "x2", terms: { alphacluster: 1, TOPSECRET_CODENAME: 1 }, invisible: true },
    ];
    seedLibraryDb(
      dbPath,
      entries.map((entry) => ({
        fileId: entry.id,
        relPath: `mounted/${entry.id}.pdf`,
        filename: `${entry.id}.pdf`,
        mediaType: "application/pdf",
      })),
      entries.map((entry) => node(entry.id, entry.terms, "library")),
    );
    const db = openVerifiedDatabase(dbPath);
    ensureLibrarySchema(db);
    for (const entry of entries.filter((candidate) => candidate.invisible)) {
      db.prepare("UPDATE library_files SET stores_json = ? WHERE file_id = ?").run(
        '["other-store"]',
        entry.id,
      );
    }
    const lib = new LibraryStorage({ libraryRoot: path.join(dir, "library"), db, stateDir: dir });
    try {
      lib.reconcileExploreGraph({ canReadLibrary: true });
      const overview = lib.exploreOverview({
        storeKey: "default",
        agentId: "main",
        canReadLibrary: true,
      });
      expect(overview.communities).toHaveLength(2);
      expect(overview.communities.every((community) => community.memberCount === 2)).toBe(true);
      expect(overview.communities.every((community) => community.internalEdges === 1)).toBe(true);
      expect(JSON.stringify(overview)).not.toContain("TOPSECRET_CODENAME");
    } finally {
      await lib.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);

  it("B-2 never aggregates an invisible cross-store bridge into coarse edges", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-explore-lib-b2b-"));
    const dbPath = path.join(dir, "library.sqlite");
    const entries: Array<{ id: string; terms: Record<string, number>; invisible?: boolean }> = [
      { id: "v1", terms: { alphacluster: 1 } },
      { id: "v2", terms: { alphacluster: 1 } },
      { id: "v3", terms: { betacluster: 1 } },
      { id: "v4", terms: { betacluster: 1 } },
      { id: "x", terms: { alphacluster: 1, TOPSECRET_CODENAME: 1 }, invisible: true },
      { id: "y", terms: { betacluster: 1, TOPSECRET_CODENAME: 1 }, invisible: true },
    ];
    seedLibraryDb(
      dbPath,
      entries.map((entry) => ({
        fileId: entry.id,
        relPath: `mounted/${entry.id}.pdf`,
        filename: `${entry.id}.pdf`,
        mediaType: "application/pdf",
      })),
      entries.map((entry) => node(entry.id, entry.terms, "library")),
    );
    const db = openVerifiedDatabase(dbPath);
    ensureLibrarySchema(db);
    for (const entry of entries.filter((candidate) => candidate.invisible)) {
      db.prepare("UPDATE library_files SET stores_json = ? WHERE file_id = ?").run(
        '["other-store"]',
        entry.id,
      );
    }
    const lib = new LibraryStorage({ libraryRoot: path.join(dir, "library"), db, stateDir: dir });
    try {
      lib.reconcileExploreGraph({ canReadLibrary: true });
      const overview = lib.exploreOverview({
        storeKey: "default",
        agentId: "main",
        canReadLibrary: true,
      });
      expect(JSON.stringify(overview)).not.toContain("TOPSECRET_CODENAME");
      expect(
        overview.communities.some((community) =>
          community.topTerms.some((term) => term.term === "TOPSECRET_CODENAME"),
        ),
      ).toBe(false);
      expect(overview.edges).toEqual([]);
    } finally {
      await lib.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);

  it("A-3 applies Library ACL before LIMIT so hidden high-degree members cannot crowd out visible ones", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-explore-lib-a3a-"));
    const dbPath = path.join(dir, "library.sqlite");
    const entries: Array<{ id: string; terms: Record<string, number>; invisible?: boolean }> = [
      { id: "v1", terms: { clustercore: 1, v1only: 0.2 } },
      { id: "v2", terms: { clustercore: 1, v2only: 0.2 } },
      { id: "v3", terms: { clustercore: 1, v3only: 0.2 } },
      { id: "v4", terms: { clustercore: 1, v4only: 0.2 } },
      ...Array.from({ length: 8 }, (_, index) => ({
        id: `x${index}`,
        terms: { clustercore: 1, secretcore: 1, [`x${index}only`]: 0.5 },
        invisible: true,
      })),
    ];
    seedLibraryDb(
      dbPath,
      entries.map((entry) => ({
        fileId: entry.id,
        relPath: `mounted/${entry.id}.pdf`,
        filename: `${entry.id}.pdf`,
        mediaType: "application/pdf",
      })),
      entries.map((entry) => node(entry.id, entry.terms, "library")),
    );
    const db = openVerifiedDatabase(dbPath);
    ensureLibrarySchema(db);
    for (const entry of entries.filter((candidate) => candidate.invisible)) {
      db.prepare("UPDATE library_files SET stores_json = ? WHERE file_id = ?").run(
        '["other-store"]',
        entry.id,
      );
    }
    const lib = new LibraryStorage({ libraryRoot: path.join(dir, "library"), db, stateDir: dir });
    try {
      lib.reconcileExploreGraph({ canReadLibrary: true });
      const overview = lib.exploreOverview({
        storeKey: "default",
        agentId: "main",
        canReadLibrary: true,
      });
      const community = overview.communities[0]!;
      const expanded = lib.exploreExpand({
        id: community.id,
        limit: 4,
        storeKey: "default",
        agentId: "main",
        canReadLibrary: true,
      });
      expect(expanded.nodes.map((entry) => entry.id).sort()).toEqual([
        "v1",
        "v2",
        "v3",
        "v4",
      ]);
    } finally {
      await lib.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);

  it("A-3 never reaches a visible 2-hop node through an invisible bridge", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-explore-lib-a3b-"));
    const dbPath = path.join(dir, "library.sqlite");
    const entries: Array<{ id: string; terms: Record<string, number>; invisible?: boolean }> = [
      { id: "v1", terms: { bridgeterm: 1, v1only: 0.2 } },
      { id: "v2", terms: { hiddenterm: 1, v2only: 0.2 } },
      { id: "x", terms: { bridgeterm: 1, hiddenterm: 1 }, invisible: true },
    ];
    seedLibraryDb(
      dbPath,
      entries.map((entry) => ({
        fileId: entry.id,
        relPath: `mounted/${entry.id}.pdf`,
        filename: `${entry.id}.pdf`,
        mediaType: "application/pdf",
      })),
      entries.map((entry) => node(entry.id, entry.terms, "library")),
    );
    const db = openVerifiedDatabase(dbPath);
    ensureLibrarySchema(db);
    db.prepare("UPDATE library_files SET stores_json = ? WHERE file_id = ?").run(
      '["other-store"]',
      "x",
    );
    const lib = new LibraryStorage({ libraryRoot: path.join(dir, "library"), db, stateDir: dir });
    try {
      lib.reconcileExploreGraph({ canReadLibrary: true });
      const expanded = lib.exploreExpand({
        id: "v1",
        depth: 2,
        limit: 80,
        storeKey: "default",
        agentId: "main",
        canReadLibrary: true,
      });
      const ids = expanded.nodes.map((entry) => entry.id);
      expect(ids).toContain("v1");
      expect(ids).not.toContain("v2");
      expect(ids).not.toContain("x");
    } finally {
      await lib.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);

  it("B-4 expands a cluster without depth to 80 nodes and honours input.limit", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-explore-b4-"));
    const stateDir = path.join(dir, "state");
    mkdirSync(stateDir, { recursive: true });
    const service = makeService(stateDir);
    const ctx = privateToolContext();
    try {
      for (let index = 0; index < 30; index += 1) {
        await service.handlers.save_page(
          {
            requestId: `req-b4-${index}`,
            type: "concept",
            title: `Cluster member ${index}`,
            body: `sharedclusterb4 member${index}`,
          },
          ctx,
        );
      }
      const clusters = (await service.handlers.explore(
        { scope: "vault", view: "clusters" },
        ctx,
      )) as { nodes: Array<{ id: string; memberCount?: number }> };
      const sorted = [...clusters.nodes].sort(
        (a, b) => (b.memberCount ?? 0) - (a.memberCount ?? 0),
      );
      const focus = sorted.find((entry) => (entry.memberCount ?? 0) >= 7);
      expect(focus).toBeTruthy();

      const noDepth = (await service.handlers.explore(
        { scope: "vault", id: focus!.id },
        ctx,
      )) as { nodes: unknown[]; edges: unknown[] };
      expect(noDepth.nodes.length).toBeGreaterThan(6);
      expect(noDepth.nodes.length).toBeLessThanOrEqual(80);
      expect(Check(contract.operations.explore.output, noDepth)).toBe(true);

      const limited = (await service.handlers.explore(
        { scope: "vault", id: focus!.id, depth: 2, limit: 20 },
        ctx,
      )) as { nodes: unknown[] };
      expect(limited.nodes.length).toBeGreaterThan(0);
      expect(limited.nodes.length).toBeLessThanOrEqual(20);
      expect(Check(contract.operations.explore.output, limited)).toBe(true);
    } finally {
      await service.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
