import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { Check } from "typebox/value";
import { contract } from "../src/contract.js";
import { ensureLibrarySchema } from "../src/library/schema.js";
import { LibraryStorage } from "../src/library/storage.js";
import { createMemorySagService, type MemorySagService } from "../src/service.js";
import {
  buildExploreLayoutViewKey,
  exploreAclHash16,
  resolveExploreLayout,
  type LayoutCacheRequest,
} from "../src/explore/layout-cache.js";
import {
  CANONICAL_LAYOUT_HEIGHT,
  CANONICAL_LAYOUT_WIDTH,
  LAYOUT_ALGO_VERSION,
  MAX_LAYOUT_CACHE_ENTRIES,
  computeCanonicalForceLayout,
  type CanonicalLayoutEdge,
  type CanonicalLayoutNode,
} from "../src/explore/layout.js";
import { resolveAdaptiveMinScore } from "../src/explore/graph.js";
import {
  queryVaultExploreNodesPage,
  queryVaultExploreOverview,
  reconcileVaultExploreGraph,
} from "../src/explore/store.js";
import { ensureStateSchema } from "../src/storage/state-schema.js";
import { buildPageGraphFixture, seedPageGraph } from "./helpers/page-graph.js";

const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function layoutNodes(count: number): CanonicalLayoutNode[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `n-${String(index).padStart(3, "0")}`,
    degree: (index * 7) % 5,
  }));
}

function layoutEdges(
  nodes: ReadonlyArray<CanonicalLayoutNode>,
  count: number,
): CanonicalLayoutEdge[] {
  const out: CanonicalLayoutEdge[] = [];
  for (let index = 0; index < count; index += 1) {
    const from = nodes[index % nodes.length]!.id;
    const to = nodes[(index * 7 + 3) % nodes.length]!.id;
    if (from !== to) {
      out.push({ from, to, score: 0.2 + (index % 6) * 0.1 });
    }
  }
  return out;
}

function rowCount(db: DatabaseSync, table: string): number {
  return (db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c;
}

describe("O-10 canonical layout determinism", () => {
  it("produces identical integer coordinates inside [24, 976] for identical input", () => {
    const nodes = layoutNodes(60);
    const edges = layoutEdges(nodes, 90);
    const first = computeCanonicalForceLayout(nodes, edges);
    const second = computeCanonicalForceLayout(nodes, edges);

    expect(first).toHaveLength(nodes.length);
    expect(first).toEqual(second);
    for (const [id, x, y] of first) {
      expect(nodes.some((node) => node.id === id)).toBe(true);
      expect(Number.isInteger(x)).toBe(true);
      expect(Number.isInteger(y)).toBe(true);
      expect(x).toBeGreaterThanOrEqual(24);
      expect(x).toBeLessThanOrEqual(CANONICAL_LAYOUT_WIDTH - 24);
      expect(y).toBeGreaterThanOrEqual(24);
      expect(y).toBeLessThanOrEqual(CANONICAL_LAYOUT_HEIGHT - 24);
    }
  });

  it("returns an empty layout for an empty node set", () => {
    expect(computeCanonicalForceLayout([], [])).toEqual([]);
  });
});

describe("O-10 Vault reconcile preheat and version invalidation", () => {
  it("preheats the default page-layer layout so the first read is a cache hit", () => {
    const db = new DatabaseSync(":memory:");
    cleanups.push(() => db.close());
    seedPageGraph(db, "private", buildPageGraphFixture(40, 0));

    const aclHash16 = "0123456789abcdef";
    const first = reconcileVaultExploreGraph(db, "private", {
      layoutContext: { aclHash16, allScope: true },
    });
    expect(first.graphVersion).toBe(1);

    // Both the vault-only key and the all-scope alias were preheated.
    expect(rowCount(db, "explore_layout_cache_v1")).toBe(2);
    const versions = db
      .prepare("SELECT DISTINCT graph_version AS v FROM explore_layout_cache_v1")
      .all() as Array<{ v: number }>;
    expect(versions.map((row) => row.v)).toEqual([1]);

    const minScore = resolveAdaptiveMinScore(40);
    expect(minScore).toBe(0.05);
    const page = queryVaultExploreNodesPage(db, "private", {
      offset: 0,
      limit: 200,
      minScore,
      maxEdges: 300,
    });
    expect(page.nodes).toHaveLength(40);
    const request = (viewKey: string): LayoutCacheRequest => ({
      viewKey,
      graphVersion: first.graphVersion,
      auxVersion: 0,
      nodes: page.nodes.map((node) => ({ id: node.id, degree: node.degree })),
      edges: page.edges.map((edge) => ({ from: edge.from, to: edge.to, score: edge.score })),
    });

    const vaultKey = buildExploreLayoutViewKey({
      scope: "vault",
      level: "nodes",
      offset: 0,
      limit: 200,
      minScore,
    });
    const vaultLayout = resolveExploreLayout(db, {
      kind: "explore",
      partition: "private",
      request: request(vaultKey),
    });
    expect(vaultLayout.cached).toBe(true);
    expect(vaultLayout.coords).toHaveLength(40 * 2);
    for (const coord of vaultLayout.coords) {
      expect(Number.isInteger(coord)).toBe(true);
      expect(coord).toBeGreaterThanOrEqual(24);
      expect(coord).toBeLessThanOrEqual(976);
    }

    const allKey = buildExploreLayoutViewKey({
      scope: "all",
      aclHash16,
      level: "nodes",
      offset: 0,
      limit: 200,
      minScore,
    });
    expect(
      resolveExploreLayout(db, {
        kind: "explore",
        partition: "private",
        request: request(allKey),
      }).cached,
    ).toBe(true);
  });

  it("preheats the cluster layer above the LOD threshold", () => {
    const db = new DatabaseSync(":memory:");
    cleanups.push(() => db.close());
    seedPageGraph(db, "private", buildPageGraphFixture(80, 0));
    const minScore = resolveAdaptiveMinScore(80);
    const version = reconcileVaultExploreGraph(db, "private", {
      layoutContext: { aclHash16: "0123456789abcdef", allScope: false },
    }).graphVersion;

    const overview = queryVaultExploreOverview(db, "private", { limit: 200, maxEdges: 300 });
    expect(overview.communities.length).toBeGreaterThan(0);
    const communities = [...overview.communities]
      .sort(
        (a, b) =>
          b.memberCount - a.memberCount ||
          b.degree - a.degree ||
          (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      )
      .slice(0, 200);
    const ids = new Set(communities.map((community) => community.id));
    const viewKey = buildExploreLayoutViewKey({
      scope: "vault",
      level: "clusters",
      offset: 0,
      limit: 200,
      minScore,
    });
    const layout = resolveExploreLayout(db, {
      kind: "explore",
      partition: "private",
      request: {
        viewKey,
        graphVersion: version,
        auxVersion: 0,
        nodes: communities.map((community) => ({
          id: community.id,
          degree: community.degree,
        })),
        edges: overview.edges
          .filter(
            (edge) => ids.has(edge.from) && ids.has(edge.to) && edge.score >= minScore,
          )
          .map((edge) => ({ from: edge.from, to: edge.to, score: edge.score })),
      },
    });
    expect(layout.cached).toBe(true);
    expect(layout.coords).toHaveLength(communities.length * 2);
  });

  it("drops superseded layouts when the graph version increments", () => {    const db = new DatabaseSync(":memory:");
    cleanups.push(() => db.close());
    seedPageGraph(db, "private", buildPageGraphFixture(40, 0));
    const context = { aclHash16: "0123456789abcdef", allScope: true };
    const first = reconcileVaultExploreGraph(db, "private", { layoutContext: context });
    expect(first.graphVersion).toBe(1);
    expect(rowCount(db, "explore_layout_cache_v1")).toBe(2);

    // Add one page and force a rebuild: version 2 preheats and the v1 rows vanish.
    seedPageGraph(db, "private", buildPageGraphFixture(41, 0));
    const second = reconcileVaultExploreGraph(db, "private", {
      forceFull: true,
      layoutContext: context,
    });
    expect(second.graphVersion).toBe(2);
    const stale = (
      db
        .prepare(
          "SELECT COUNT(*) AS c FROM explore_layout_cache_v1 WHERE graph_version < ?",
        )
        .get(second.graphVersion) as { c: number }
    ).c;
    expect(stale).toBe(0);
    const current = db
      .prepare("SELECT DISTINCT graph_version AS v FROM explore_layout_cache_v1")
      .all() as Array<{ v: number }>;
    expect(current.map((row) => row.v)).toEqual([2]);
  });
});

describe("O-10 layout cache LRU cap", () => {
  it(`keeps at most ${MAX_LAYOUT_CACHE_ENTRIES} rows for 80 distinct views`, () => {
    const db = new DatabaseSync(":memory:");
    cleanups.push(() => db.close());
    ensureStateSchema(db);
    const nodes: CanonicalLayoutNode[] = [
      { id: "a", degree: 1 },
      { id: "b", degree: 1 },
    ];
    const edges: CanonicalLayoutEdge[] = [{ from: "a", to: "b", score: 0.9 }];
    for (let index = 0; index < 80; index += 1) {
      const viewKey = buildExploreLayoutViewKey({
        scope: "vault",
        level: "nodes",
        offset: index,
        limit: 10,
        minScore: 0.05,
      });
      resolveExploreLayout(db, {
        kind: "explore",
        partition: "private",
        request: { viewKey, graphVersion: 1, nodes, edges },
      });
    }
    expect(rowCount(db, "explore_layout_cache_v1")).toBe(MAX_LAYOUT_CACHE_ENTRIES);
  });
});

describe("O-10 Library ACL isolation", () => {
  it("keeps coordinates per ACL hash and leaves them untouched by other callers", () => {
    const db = new DatabaseSync(":memory:");
    cleanups.push(() => db.close());
    ensureLibrarySchema(db);

    const userOne = exploreAclHash16("store-a", "agent-1");
    const userTwo = exploreAclHash16("store-a", "agent-2");
    expect(userOne).not.toBe(userTwo);

    const visible: CanonicalLayoutNode[] = [
      { id: "visible-1", degree: 1 },
      { id: "visible-2", degree: 1 },
    ];
    const visibleEdges: CanonicalLayoutEdge[] = [
      { from: "visible-1", to: "visible-2", score: 0.8 },
    ];
    const keyFor = (hash: string) =>
      buildExploreLayoutViewKey({
        scope: "library",
        aclHash16: hash,
        level: "nodes",
        offset: 0,
        limit: 200,
        minScore: 0.05,
      });

    const first = resolveExploreLayout(db, {
      kind: "library",
      partition: null,
      request: {
        viewKey: keyFor(userOne),
        graphVersion: 1,
        nodes: visible,
        edges: visibleEdges,
      },
    });
    expect(first.cached).toBe(false);
    expect(first.coords).toHaveLength(4);

    const hit = resolveExploreLayout(db, {
      kind: "library",
      partition: null,
      request: {
        viewKey: keyFor(userOne),
        graphVersion: 1,
        nodes: visible,
        edges: visibleEdges,
      },
    });
    expect(hit.cached).toBe(true);
    expect(hit.coords).toEqual(first.coords);

    // Another caller's (larger, differently shaped) visible subgraph writes its
    // own row; it must not alter the first caller's cached coordinates.
    resolveExploreLayout(db, {
      kind: "library",
      partition: null,
      request: {
        viewKey: keyFor(userTwo),
        graphVersion: 1,
        nodes: [...visible, { id: "other-1", degree: 3 }, { id: "other-2", degree: 3 }],
        edges: visibleEdges,
      },
    });
    const afterOtherUser = resolveExploreLayout(db, {
      kind: "library",
      partition: null,
      request: {
        viewKey: keyFor(userOne),
        graphVersion: 1,
        nodes: visible,
        edges: visibleEdges,
      },
    });
    expect(afterOtherUser.cached).toBe(true);
    expect(afterOtherUser.coords).toEqual(first.coords);
  });

  it("rejects a Library cache key that does not embed the caller's ACL hash", () => {
    const dir = tempDir("sag-layout-acl-");
    const libraryRoot = path.join(dir, "library");
    const db = new DatabaseSync(":memory:");
    cleanups.push(() => db.close());
    const storage = new LibraryStorage({
      libraryRoot,
      db,
      stateDir: dir,
      mountedRoots: [],
    });
    const aclHash16 = exploreAclHash16("store-a", "agent-1");
    expect(() =>
      storage.exploreLayout({
        viewKey: "l:nodes:o0:l10:m0.05",
        graphVersion: 1,
        nodes: [{ id: "a", degree: 1 }],
        edges: [],
        storeKey: "store-a",
        agentId: "agent-1",
        canReadLibrary: true,
      }),
    ).toThrow(/ACL hash/);
    const layout = storage.exploreLayout({
      viewKey: buildExploreLayoutViewKey({
        scope: "library",
        aclHash16,
        level: "nodes",
        offset: 0,
        limit: 10,
        minScore: 0.05,
      }),
      graphVersion: 1,
      nodes: [{ id: "a", degree: 1 }],
      edges: [],
      storeKey: "store-a",
      agentId: "agent-1",
      canReadLibrary: true,
    });
    expect(layout.algoVersion).toBe(LAYOUT_ALGO_VERSION);
    expect(layout.coords).toHaveLength(2);
  });
});

type Ctx = Parameters<MemorySagService["handlers"]["status"]>[1];

const adminContext: Ctx = {
  source: "session-action",
  action: { client: { scopes: ["operator.admin"] } },
} as Ctx;

function makeService(stateDir: string): MemorySagService {
  return createMemorySagService({
    id: "memory-sag",
    pluginConfig: {
      operatorRead: true,
      writesEnabled: true,
      scoring: { provider: "bm25-only" },
    },
    runtime: { stateDir },
    lifecycle: { onDispose: () => {} },
    session: { controls: { registerSessionAction: () => {} } },
    registerTool: () => {},
    registerMemoryCapability: () => {},
    registerLearnContribution: () => {},
    registerService: () => {},
    on: () => {},
  } as never);
}

function toolContext(workspaceDir: string): Ctx {
  return {
    source: "tool",
    toolCallId: randomUUID(),
    tool: {
      agentId: "main",
      sessionKey: "priv:main",
      workspaceDir,
      sandboxed: false,
      memoryAudience: { kind: "owner-private", sessionKey: "priv:main" },
    },
  } as Ctx;
}

async function call(
  service: MemorySagService,
  op: string,
  input: unknown,
  context: Ctx,
): Promise<any> {
  const handler = (
    service.handlers as unknown as Record<string, (i: unknown, c: Ctx) => Promise<unknown>>
  )[op];
  if (!handler) {
    throw new Error(`missing handler for ${op}`);
  }
  return handler(input, context);
}

describe("O-10 explore service end-to-end", () => {
  it(
    "returns a preheated hit on the first open and invalidates after a graph update",
    async () => {
      const dir = tempDir("sag-o10-e2e-");
      const stateDir = path.join(dir, "state");
      const workspaceDir = path.join(dir, "workspace");
      mkdirSync(stateDir, { recursive: true });
      mkdirSync(workspaceDir, { recursive: true });
      const service = makeService(stateDir);
      cleanups.push(() => service.dispose());
      const tool = toolContext(workspaceDir);

      // Publish 40 real pages so the first explore synchronously reconciles the
      // page model, preheats the default layout, and serves it from cache.
      const pageTypes = ["concept", "person", "project"] as const;
      for (let index = 0; index < 20; index += 1) {
        await call(
          service,
          "save_page",
          {
            requestId: randomUUID(),
            type: pageTypes[index % pageTypes.length],
            title: `Layout Page ${index}`,
            body: `group-${Math.floor(index / 10)} sharedtopic detail ${index}`,
          },
          tool,
        );
      }

      const status = await call(service, "status", {}, adminContext);
      const stateDbPath = path.join(
        stateDir,
        "memory-sag",
        "stores",
        status.vaultId!,
        "state.sqlite",
      );

      const request = { scope: "vault" as const, format: "compact" as const, limit: 200 };
      const first = await call(service, "explore", request, tool);
      expect(first.format).toBe("compact");
      expect(first.layout).toBeDefined();
      expect(first.layout.cached).toBe(true);
      expect(first.layout.algoVersion).toBe(LAYOUT_ALGO_VERSION);
      expect(first.layout.coords).toHaveLength(first.nodes.length * 2);
      expect(Check(contract.operations.explore.output, first)).toBe(true);

      const second = await call(service, "explore", request, tool);
      expect(second.layout.cached).toBe(true);
      expect(second.layout.coords).toEqual(first.layout.coords);

      // Data update: add one page. The next explore reconciles to graph_version
      // 2, preheats, and drops every v1 layout row.
      await call(
        service,
        "save_page",
        {
          requestId: randomUUID(),
          type: "concept",
          title: "Layout Page 40",
          body: "group-2 sharedtopic detail 40",
        },
        tool,
      );
      const third = await call(service, "explore", request, tool);
      expect(third.layout.cached).toBe(true);
      expect(third.layout.version).toBeGreaterThanOrEqual(2);

      const verifyDb = new DatabaseSync(stateDbPath);
      try {
        const version = (
          verifyDb
            .prepare(
              "SELECT graph_version AS v FROM explore_graph_meta_v1 WHERE partition = 'private'",
            )
            .get() as { v: number }
        ).v;
        expect(version).toBeGreaterThanOrEqual(2);
        expect(third.layout.version).toBe(version);
        const stale = (
          verifyDb
            .prepare(
              `SELECT COUNT(*) AS c FROM explore_layout_cache_v1
               WHERE partition = 'private' AND graph_version < ?`,
            )
            .get(version) as { c: number }
        ).c;
        expect(stale).toBe(0);
      } finally {
        verifyDb.close();
      }
    },
    60_000,
  );
});
