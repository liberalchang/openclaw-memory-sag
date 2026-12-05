import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  markVaultExploreDirty,
  queryVaultExploreEdge,
  queryVaultExploreExpand,
  queryVaultExploreOverview,
  reconcileVaultExploreGraph,
} from "../src/explore/store.js";
import {
  markLibraryExploreDirty,
  queryLibraryExploreEdge,
  queryLibraryExploreExpand,
  queryLibraryExploreOverview,
  reconcileLibraryExploreGraph,
} from "../src/library/explore-store.js";
import { ensureLibrarySchema } from "../src/library/schema.js";
import { syncVaultPartitionIndex } from "../src/storage/fts-sync.js";
import { ensureStateSchema } from "../src/storage/state-schema.js";

const PARTITION = "private";
const MIN_SCORE = 0;

function stateDb(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  ensureStateSchema(db);
  return db;
}

function libraryDb(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  ensureLibrarySchema(db);
  return db;
}

function summaryTerms(cluster: number) {
  return [
    { term: `cluster${cluster}core`, weight: 1 },
    { term: `cluster${cluster}extra`, weight: 0.6 },
    { term: "sharedterm", weight: 0.3 },
  ];
}

function seedVaultSummary(
  db: DatabaseSync,
  id: string,
  cluster: number,
  updatedMs: number,
  hash = `hash-${id}`,
  terms: Array<{ term: string; weight: number }> = summaryTerms(cluster),
): void {
  db.prepare(
    `INSERT OR REPLACE INTO explore_summaries
      (partition, source_id, title, summary_json, source_hash, updated_ms)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(PARTITION, id, `Title ${id}`, JSON.stringify(terms), hash, updatedMs);
}

function seedVault(db: DatabaseSync, count = 12): string[] {
  const ids: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const id = `rec-${String(index).padStart(3, "0")}`;
    seedVaultSummary(db, id, index % 3, 100 + index);
    ids.push(id);
  }
  return ids;
}

function seedGraphMember(
  db: DatabaseSync,
  id: string,
  communityId: string,
  degree = 1,
  sourceHash = "",
): void {
  db.prepare(
    `INSERT INTO explore_community_members_v1
      (partition, node_id, community_id, node_title, node_degree, source_hash)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(PARTITION, id, communityId, `Title ${id}`, degree, sourceHash);
}

function seedGraphEdge(
  db: DatabaseSync,
  fromId: string,
  toId: string,
  score: number,
): void {
  const [from, to] = fromId <= toId ? [fromId, toId] : [toId, fromId];
  db.prepare(
    `INSERT INTO explore_edges_v1 (partition, from_id, to_id, score, terms_json)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(PARTITION, from, to, score, JSON.stringify([{ term: "sharedterm", score: 0.5 }]));
}

function graphEdgeRows(db: DatabaseSync): Array<{ from_id: string; to_id: string; score: number }> {
  return db
    .prepare(
      `SELECT from_id, to_id, score FROM explore_edges_v1
       WHERE partition = ? ORDER BY from_id, to_id`,
    )
    .all(PARTITION) as Array<{ from_id: string; to_id: string; score: number }>;
}

function reconcile(db: DatabaseSync, now: number, forceFull = false) {
  return reconcileVaultExploreGraph(db, PARTITION, {
    minScore: MIN_SCORE,
    now,
    forceFull,
  });
}

describe("explore graph store · old database and cold start", () => {
  it("creates empty projection tables and reports graph_version 0", () => {
    const db = stateDb();
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name: string }>;
    const names = new Set(tables.map((row) => row.name));
    expect(names.has("explore_graph_meta_v1")).toBe(true);
    expect(names.has("explore_edges_v1")).toBe(true);
    expect(names.has("explore_communities_v1")).toBe(true);
    expect(names.has("explore_community_members_v1")).toBe(true);
    expect(names.has("explore_community_edges_v1")).toBe(true);

    const overview = queryVaultExploreOverview(db, PARTITION);
    expect(overview.graphVersion).toBe(0);
    expect(overview.needsReconcile).toBe(true);
    expect(overview.coldStart).toBe(false);
    expect(overview.communities).toEqual([]);
    db.close();
  });

  it("returns a bounded cold-start overview above 2000 summaries without building", () => {
    const db = stateDb();
    const insert = db.prepare(
      `INSERT INTO explore_summaries
        (partition, source_id, title, summary_json, source_hash, updated_ms)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    db.exec("BEGIN IMMEDIATE");
    for (let index = 0; index < 2001; index += 1) {
      insert.run(
        PARTITION,
        `cold-${index}`,
        `Cold ${index}`,
        JSON.stringify([{ term: `coldterm${index}`, weight: 1 }]),
        `hash-cold-${index}`,
        100,
      );
    }
    db.exec("COMMIT");

    const overview = queryVaultExploreOverview(db, PARTITION);
    expect(overview.graphVersion).toBe(0);
    expect(overview.summaryCount).toBe(2001);
    expect(overview.coldStart).toBe(true);
    expect(overview.degraded).toBe(true);
    expect(overview.degradedReason).toBe("graph_indexing");
    expect(overview.communities).toEqual([]);
    db.close();
  });

  it("marks the graph dirty from the FTS sync write path", async () => {
    const db = stateDb();
    await syncVaultPartitionIndex({
      db,
      partition: PARTITION,
      eligibleRecords: [
        {
          id: "rec-write",
          title: "Write path",
          kind: "page",
          type: "concept",
          path: "wiki/concepts/rec-write.md",
          lifecycle: "active",
          revision: 1,
          valid: true,
          metadata: {
            format: "memory-sag-record-v1",
            id: "rec-write",
            revision: 1,
            kind: "page",
            title: "Write path",
            scope: { visibility: "private" },
            recorded_at: "2026-12-05T00:00:00Z",
            updated_at: "2026-12-05T00:00:00Z",
            lifecycle: "active",
            type: "concept",
          },
          body: "alpha beta shared content",
          raw: "",
          hash: "a".repeat(64),
        },
      ],
      supersededRecords: [],
      withdrawnIds: new Set(),
    });
    const meta = db
      .prepare("SELECT dirty, graph_version FROM explore_graph_meta_v1 WHERE partition = ?")
      .get(PARTITION) as { dirty: number; graph_version: number } | undefined;
    expect(meta?.dirty).toBe(1);
    expect(meta?.graph_version ?? 0).toBe(0);
    db.close();
  });

  it("creates Library projection tables on an old library database", () => {
    const db = libraryDb();
    const overview = queryLibraryExploreOverview(db);
    expect(overview.graphVersion).toBe(0);
    expect(overview.needsReconcile).toBe(true);
    db.close();
  });
});

describe("explore graph store · full reconcile and queries", () => {
  it("persists edges, communities, version, and serves overview/expand/edge", () => {
    const db = stateDb();
    const ids = seedVault(db);
    markVaultExploreDirty(db, PARTITION, 50);

    const result = reconcile(db, 1000);
    expect(result.mode).toBe("full");
    expect(result.graphVersion).toBe(1);
    expect(result.nodeCount).toBe(ids.length);
    expect(result.communityCount).toBeGreaterThanOrEqual(2);
    expect(result.edgeCount).toBeGreaterThan(0);

    const meta = db
      .prepare("SELECT * FROM explore_graph_meta_v1 WHERE partition = ?")
      .get(PARTITION) as { graph_version: number; dirty: number; incremental_runs: number };
    expect(meta.graph_version).toBe(1);
    expect(meta.dirty).toBe(0);
    expect(meta.incremental_runs).toBe(0);

    const overview = queryVaultExploreOverview(db, PARTITION);
    expect(overview.graphVersion).toBe(1);
    expect(overview.needsReconcile).toBe(false);
    expect(overview.communities.length).toBe(result.communityCount);
    expect(overview.edges.length).toBeLessThanOrEqual(300);
    for (const community of overview.communities) {
      expect(community.topTerms.length).toBeLessThanOrEqual(8);
      expect(community.label.length).toBeLessThanOrEqual(120);
    }

    const clusterId = overview.communities[0]!.id;
    const expandedCluster = queryVaultExploreExpand(db, PARTITION, {
      id: clusterId,
      limit: 80,
    });
    expect(expandedCluster.nodes.length).toBeGreaterThan(0);
    expect(expandedCluster.nodes.length).toBeLessThanOrEqual(80);
    const clusterIds = new Set(expandedCluster.nodes.map((node) => node.id));
    for (const edge of expandedCluster.edges) {
      expect(clusterIds.has(edge.from)).toBe(true);
      expect(clusterIds.has(edge.to)).toBe(true);
    }

    const nodeExpanded = queryVaultExploreExpand(db, PARTITION, {
      id: ids[0]!,
      depth: 2,
      limit: 80,
    });
    expect(nodeExpanded.nodes.length).toBeLessThanOrEqual(80);
    const nodeIds = new Set(nodeExpanded.nodes.map((node) => node.id));
    for (const edge of nodeExpanded.edges) {
      expect(nodeIds.has(edge.from)).toBe(true);
      expect(nodeIds.has(edge.to)).toBe(true);
    }

    const storedEdge = db
      .prepare("SELECT from_id, to_id FROM explore_edges_v1 WHERE partition = ? LIMIT 1")
      .get(PARTITION) as { from_id: string; to_id: string };
    const edge = queryVaultExploreEdge(db, PARTITION, storedEdge.from_id, storedEdge.to_id);
    expect(edge).not.toBeNull();
    expect(edge!.terms.length).toBeGreaterThan(0);
    expect(queryVaultExploreEdge(db, PARTITION, storedEdge.to_id, storedEdge.from_id)).toEqual(edge);
    db.close();
  });

  it("clears a dirty flag without rebuilding when the summary fingerprint is unchanged", () => {
    const db = stateDb();
    seedVault(db);
    reconcile(db, 1000);
    markVaultExploreDirty(db, PARTITION, 1100);

    const dirtyOverview = queryVaultExploreOverview(db, PARTITION);
    expect(dirtyOverview.needsReconcile).toBe(true);
    expect(dirtyOverview.graphVersion).toBe(1);

    const skipped = reconcile(db, 1200);
    expect(skipped.mode).toBe("skipped");
    expect(skipped.graphVersion).toBe(1);
    const meta = db
      .prepare("SELECT dirty FROM explore_graph_meta_v1 WHERE partition = ?")
      .get(PARTITION) as { dirty: number };
    expect(meta.dirty).toBe(0);
    db.close();
  });
});

describe("explore graph store · incremental and full rebuild switching", () => {
  it("uses an incremental rebuild for a small change and bumps the version", () => {
    const db = stateDb();
    const ids = seedVault(db);
    reconcile(db, 1000);
    seedVaultSummary(db, ids[0]!, 2, 2000, "hash-replaced");

    const result = reconcile(db, 3000);
    expect(result.mode).toBe("incremental");
    expect(result.graphVersion).toBe(2);
    const meta = db
      .prepare("SELECT incremental_runs FROM explore_graph_meta_v1 WHERE partition = ?")
      .get(PARTITION) as { incremental_runs: number };
    expect(meta.incremental_runs).toBe(1);
    db.close();
  });

  it("switches to a full rebuild after 10 incremental runs", () => {
    const db = stateDb();
    const ids = seedVault(db);
    reconcile(db, 1000);
    db.prepare(
      "UPDATE explore_graph_meta_v1 SET incremental_runs = 10 WHERE partition = ?",
    ).run(PARTITION);
    seedVaultSummary(db, ids[1]!, 1, 2000, "hash-after-ten");

    const result = reconcile(db, 3000);
    expect(result.mode).toBe("full");
    expect(result.graphVersion).toBe(2);
    const meta = db
      .prepare("SELECT incremental_runs FROM explore_graph_meta_v1 WHERE partition = ?")
      .get(PARTITION) as { incremental_runs: number };
    expect(meta.incremental_runs).toBe(0);
    db.close();
  });

  it("switches to a full rebuild when the changed set exceeds max(20, 5% N)", () => {
    const db = stateDb();
    const ids = seedVault(db, 40);
    reconcile(db, 1000);
    for (const id of ids.slice(0, 21)) {
      seedVaultSummary(db, id, 1, 2000, `hash-changed-${id}`);
    }
    const result = reconcile(db, 3000);
    expect(result.mode).toBe("full");
    expect(result.graphVersion).toBe(2);
    db.close();
  });
});

describe("explore graph store · review regressions", () => {
  it("cluster expansion returns only induced edges and omits depth", () => {
    const db = stateDb();
    seedGraphMember(db, "node-a", "cluster:v:test");
    seedGraphMember(db, "node-b", "cluster:v:test");
    for (let index = 0; index < 5; index += 1) {
      seedGraphEdge(db, "node-a", `node-x${index}`, 0.9);
    }
    seedGraphEdge(db, "node-a", "node-b", 0.1);

    const expanded = queryVaultExploreExpand(db, PARTITION, {
      id: "cluster:v:test",
      limit: 80,
      maxEdges: 2,
    });
    expect(expanded.nodes.map((node) => node.id).sort()).toEqual(["node-a", "node-b"]);
    expect(expanded.edges).toHaveLength(1);
    expect(expanded.edges[0]).toMatchObject({ from: "node-a", to: "node-b" });
    expect("depth" in expanded).toBe(false);
    db.close();
  });

  it("caps BFS edges and keeps the highest-scoring neighbours", () => {
    const db = stateDb();
    seedGraphMember(db, "hub", "cluster:v:hub", 100);
    for (let index = 0; index < 100; index += 1) {
      const leaf = `leaf-${String(index).padStart(3, "0")}`;
      seedGraphMember(db, leaf, "cluster:v:hub", 1);
      seedGraphEdge(db, "hub", leaf, 1 + index / 100);
    }

    const five = queryVaultExploreExpand(db, PARTITION, {
      id: "hub",
      depth: 1,
      limit: 80,
      maxEdges: 5,
    });
    expect(five.edges).toHaveLength(5);
    expect(five.edges[0]!.score).toBeCloseTo(1.99, 5);
    expect(five.edges[4]!.score).toBeCloseTo(1.95, 5);

    const eighty = queryVaultExploreExpand(db, PARTITION, {
      id: "hub",
      depth: 1,
      limit: 80,
    });
    expect(eighty.nodes).toHaveLength(80);
    expect(eighty.edges.length).toBe(79);
    const selectedLeaves = new Set(
      eighty.nodes.map((node) => node.id).filter((id) => id !== "hub"),
    );
    expect(selectedLeaves.size).toBe(79);
    expect(selectedLeaves.has("leaf-099")).toBe(true);
    expect(selectedLeaves.has("leaf-021")).toBe(true);
    expect(selectedLeaves.has("leaf-020")).toBe(false);
    expect(selectedLeaves.has("leaf-000")).toBe(false);
    db.close();
  });

  it("recomputes a changed record even when its updated_at timestamp is old", () => {
    const db = stateDb();
    const ids = seedVault(db);
    reconcile(db, 1000);
    seedVaultSummary(db, ids[0]!, 0, 2000, "hash-new-a");
    // Keep the old timestamp but replace every shared term, so the stored node
    // must become isolated after a correct incremental reconcile.
    seedVaultSummary(db, ids[1]!, 2, 100, "hash-new-b", [
      { term: "unique-b-only", weight: 1 },
    ]);

    const result = reconcile(db, 3000);
    expect(result.mode).toBe("incremental");
    expect(result.graphVersion).toBe(2);
    const bEdges = graphEdgeRows(db).filter(
      (edge) => edge.from_id === ids[1] || edge.to_id === ids[1],
    );
    expect(bEdges).toEqual([]);
    const member = db
      .prepare(
        `SELECT source_hash FROM explore_community_members_v1
         WHERE partition = ? AND node_id = ?`,
      )
      .get(PARTITION, ids[1]!) as { source_hash: string };
    expect(member.source_hash).toBe("hash-new-b");
    db.close();
  });

  it("recovers the exact full graph after incremental drift", () => {
    const db = stateDb();
    const ids = seedVault(db);
    reconcile(db, 1000);
    seedVaultSummary(db, ids[0]!, 2, 2000, "hash-drift-a");
    seedVaultSummary(db, ids[1]!, 1, 100, "hash-drift-b");
    expect(reconcile(db, 3000).mode).toBe("incremental");

    const full = reconcile(db, 4000, true);
    expect(full.mode).toBe("full");

    const fresh = stateDb();
    const summaries = db
      .prepare(
        `SELECT source_id, title, summary_json, source_hash, updated_ms
         FROM explore_summaries WHERE partition = ?`,
      )
      .all(PARTITION) as Array<{
      source_id: string;
      title: string;
      summary_json: string;
      source_hash: string;
      updated_ms: number;
    }>;
    const insert = fresh.prepare(
      `INSERT INTO explore_summaries
        (partition, source_id, title, summary_json, source_hash, updated_ms)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const row of summaries) {
      insert.run(PARTITION, row.source_id, row.title, row.summary_json, row.source_hash, row.updated_ms);
    }
    const freshResult = reconcile(fresh, 5000, true);

    expect(graphEdgeRows(db)).toEqual(graphEdgeRows(fresh));
    expect(full.edgeCount).toBe(freshResult.edgeCount);
    expect(full.communityCount).toBe(freshResult.communityCount);
    db.close();
    fresh.close();
  });

  it("returns a stale-cache overview for a dirty graph above 500 summaries", () => {
    const db = stateDb();
    const insert = db.prepare(
      `INSERT INTO explore_summaries
        (partition, source_id, title, summary_json, source_hash, updated_ms)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    db.exec("BEGIN IMMEDIATE");
    for (let index = 0; index < 501; index += 1) {
      insert.run(
        PARTITION,
        `stale-${index}`,
        `Stale ${index}`,
        JSON.stringify([{ term: "sharedterm", weight: 1 }]),
        `hash-stale-${index}`,
        100,
      );
    }
    db.exec("COMMIT");

    const full = reconcile(db, 1000);
    expect(full.mode).toBe("full");
    markVaultExploreDirty(db, PARTITION, 2000);

    const overview = queryVaultExploreOverview(db, PARTITION);
    expect(overview.graphVersion).toBe(1);
    expect(overview.summaryCount).toBe(501);
    expect(overview.dirty).toBe(true);
    expect(overview.stale).toBe(true);
    expect(overview.degraded).toBe(true);
    expect(overview.degradedReason).toBe("stale_cache");
    expect(overview.communities.length).toBeGreaterThan(0);
    db.close();
  });
});

describe("explore graph store · Library", () => {
  it("reconciles and queries the Library community layer", () => {
    const db = libraryDb();
    const insertFile = db.prepare(
      `INSERT INTO library_files
        (file_id, origin, root_id, rel_path, abs_path, filename, size_bytes, mtime_ms,
         sha256, parse_status, updated_ms)
       VALUES (?, 'upload', '', ?, ?, ?, 1, 1, ?, 'ready', 1)`,
    );
    const insert = db.prepare(
      `INSERT INTO library_explore_summaries
        (file_id, title, summary_json, source_hash, updated_ms)
       VALUES (?, ?, ?, ?, ?)`,
    );
    for (let index = 0; index < 8; index += 1) {
      const fileId = `lib-${index}`;
      insertFile.run(fileId, `uploads/${fileId}.md`, `/tmp/${fileId}.md`, `${fileId}.md`, `hash-${fileId}`);
      insert.run(
        fileId,
        `Library ${index}`,
        JSON.stringify(summaryTerms(index % 2)),
        `lib-hash-${index}`,
        100 + index,
      );
    }
    markLibraryExploreDirty(db, 50);
    const result = reconcileLibraryExploreGraph(db, { minScore: MIN_SCORE, now: 1000 });
    expect(result.mode).toBe("full");
    expect(result.graphVersion).toBe(1);
    for (const community of queryLibraryExploreOverview(db).communities) {
      expect(community.id.startsWith("cluster:l:")).toBe(true);
    }
    const overview = queryLibraryExploreOverview(db);
    const expanded = queryLibraryExploreExpand(db, {
      id: overview.communities[0]!.id,
      limit: 80,
    });
    expect(expanded.nodes.length).toBeGreaterThan(0);

    const storedEdge = db
      .prepare("SELECT from_id, to_id FROM library_explore_edges_v1 LIMIT 1")
      .get() as { from_id: string; to_id: string };
    expect(queryLibraryExploreEdge(db, storedEdge.from_id, storedEdge.to_id)).not.toBeNull();

    markLibraryExploreDirty(db, 2000);
    expect(queryLibraryExploreOverview(db).needsReconcile).toBe(true);
    db.close();
  });
});
