import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { Check } from "typebox/value";
import { contract } from "../src/contract.js";
import { fitExploreToBudget } from "../src/explore/budget.js";
import {
  queryVaultClaimEgo,
  queryVaultExploreNodesPage,
  queryVaultExploreOverview,
  reconcileVaultExploreGraph,
} from "../src/explore/store.js";
import { FEATURE_BUDGET } from "../src/feature-budget.js";
import {
  buildExploreClaimEgoPayload,
  buildExploreClusterPayload,
  createMemorySagService,
} from "../src/service.js";
import { ensureStateSchema, ensureVaultPartitionFts } from "../src/storage/state-schema.js";
import {
  syncVaultClaimRelations,
  syncVaultPageClaimGraphLinks,
  syncVaultPartitionIndex,
} from "../src/storage/fts-sync.js";
import type { LoadedRecord } from "../src/vault/model.js";
import { expectHostBoundedOutput } from "./helpers/host-json-bound.js";
import { buildPageGraphFixture, seedPageGraph } from "./helpers/page-graph.js";

const BASE_MS = Date.parse("2026-12-01T00:00:00.000Z");
const HASH = "a".repeat(64);

function egoClaim(
  id: string,
  metadata: Record<string, unknown>,
  index = 0,
): LoadedRecord {
  return {
    id,
    title: `Claim ${id}`,
    kind: "claim",
    type: "fact",
    path: `claims/${id}.md`,
    lifecycle: "active",
    revision: 1,
    valid: true,
    metadata: {
      claim_kind: "fact",
      assertion_origin: "agent_inference",
      updated_at: new Date(BASE_MS - index * 1000).toISOString(),
      ...metadata,
    },
    body: `claim body ${id}`,
    raw: "",
    hash: HASH,
  } as unknown as LoadedRecord;
}

function allRecords(fixture: {
  pages: LoadedRecord[];
  claims: LoadedRecord[];
}): LoadedRecord[] {
  return [...fixture.pages, ...fixture.claims];
}

describe("O-5 claim ego graph", () => {
  it("caps the ego at 30 nodes / 60 edges and prioritises pages and relations", () => {
    const db = new DatabaseSync(":memory:");
    try {
      const pages = buildPageGraphFixture(5, 0).pages;
      const pageIds = pages.map((page) => page.id);
      const center = egoClaim("claim-center", {
        entities: pageIds,
        continuity: [
          { id: "rel-contradicts", relation: "contradicts" },
          { id: "rel-updates", relation: "updates" },
          { id: "rel-reaffirms", relation: "reaffirms" },
        ],
      });
      const relationClaims = [
        egoClaim("rel-contradicts", { entities: [pageIds[0]] }),
        egoClaim("rel-updates", { entities: [pageIds[0]] }),
        egoClaim("rel-reaffirms", { entities: [pageIds[0]] }),
      ];
      const siblings = Array.from({ length: 50 }, (_, index) =>
        egoClaim(
          `sib-${String(index).padStart(3, "0")}`,
          { entities: pageIds },
          index + 1,
        ),
      );
      const claims = [center, ...relationClaims, ...siblings];
      const fixture = { pages, claims };
      seedPageGraph(db, "private", fixture);
      const records = allRecords(fixture);
      expect(syncVaultPageClaimGraphLinks(db, "private", records)).toBe(true);
      expect(syncVaultClaimRelations(db, "private", records)).toBe(true);
      reconcileVaultExploreGraph(db, "private");

      const ego = queryVaultClaimEgo(db, "private", { claimId: "claim-center" });
      expect(ego.total).toBe(FEATURE_BUDGET.maxExploreEgoNodes);
      expect(ego.nodes).toHaveLength(FEATURE_BUDGET.maxExploreEgoNodes);
      expect(ego.edges.length).toBeLessThanOrEqual(FEATURE_BUDGET.maxExploreEgoEdges);
      expect(ego.nodes[0]).toMatchObject({
        id: "claim-center",
        recordKind: "claim",
      });
      expect(ego.returnPageId).toBe(pageIds[0]);

      const ids = new Set(ego.nodes.map((node) => node.id));
      // Tier 1 and Tier 2 are admitted before any Tier 3 sibling.
      for (const pageId of pageIds) {
        expect(ids.has(pageId)).toBe(true);
      }
      expect(ids.has("rel-contradicts")).toBe(true);
      expect(ids.has("rel-updates")).toBe(true);
      expect(ids.has("rel-reaffirms")).toBe(true);
      const siblingNodes = ego.nodes.filter((node) => node.id.startsWith("sib-"));
      expect(siblingNodes).toHaveLength(30 - 1 - 5 - 3);
      expect(ego.nodes.slice(1, 6).every((node) => node.recordKind === "page")).toBe(
        true,
      );

      const relationEdges = ego.edges.filter(
        (edge) => edge.edgeKind === "claim_relation",
      );
      expect(relationEdges).toHaveLength(3);
      expect(relationEdges.map((edge) => edge.relation).sort()).toEqual([
        "contradicts",
        "reaffirms",
        "updates",
      ]);
      expect(
        ego.edges.filter((edge) => edge.edgeKind === "claim_entity").length,
      ).toBeGreaterThanOrEqual(5);
      // Induced edges among the selected neighbours are admitted after the star.
      expect(
        ego.edges.some(
          (edge) => edge.from !== "claim-center" && edge.to !== "claim-center",
        ),
      ).toBe(true);

      const explicit = queryVaultClaimEgo(db, "private", {
        claimId: "claim-center",
        fromPageId: pageIds[3],
        limit: 5,
      });
      expect(explicit.nodes).toHaveLength(5);
      expect(explicit.returnPageId).toBe(pageIds[3]);
      const invalidPage = queryVaultClaimEgo(db, "private", {
        claimId: "claim-center",
        fromPageId: "claim-center",
        limit: 5,
      });
      expect(invalidPage.returnPageId).toBe(pageIds[0]);
    } finally {
      db.close();
    }
  });

  it("falls back to bounded semantic neighbours for an isolated claim", () => {
    const db = new DatabaseSync(":memory:");
    try {
      ensureStateSchema(db);
      const fts = ensureVaultPartitionFts(db, "private");
      const page = buildPageGraphFixture(1, 0).pages[0]!;
      seedPageGraph(db, "private", { pages: [page], claims: [] });
      db.prepare(
        "UPDATE explore_summaries SET summary_json = ? WHERE partition = ? AND source_id = ?",
      ).run(JSON.stringify([{ term: "isolatedsemantic", weight: 1 }]), "private", page.id);

      const center = egoClaim("isolated-claim", { entities: [] });
      seedPageGraph(db, "private", { pages: [], claims: [center] });
      db.prepare(
        "UPDATE explore_summaries SET summary_json = ? WHERE partition = ? AND source_id = ?",
      ).run(
        JSON.stringify([{ term: "isolatedsemantic", weight: 1 }]),
        "private",
        center.id,
      );
      db.prepare(
        `INSERT INTO chunks (chunk_id, partition, source_kind, source_id, title, aliases,
           heading, start_line, end_line, spans_json, source_hash, updated_ms)
         VALUES ('private::page-00000::0', 'private', 'vault', ?, ?, '', '', 1, 1, '{}', ?, 1)`,
      ).run(page.id, page.title, page.hash);
      const rowid = (
        db.prepare("SELECT rowid FROM chunks WHERE chunk_id = ?").get(
          "private::page-00000::0",
        ) as { rowid: number }
      ).rowid;
      db.prepare(
        `INSERT INTO "${fts.chunkFts}" (rowid, title, aliases, heading, body) VALUES (?, ?, '', '', ?)`,
      ).run(rowid, page.title, "isolatedsemantic");

      const ego = queryVaultClaimEgo(db, "private", { claimId: center.id });
      expect(ego.total).toBe(2);
      expect(ego.nodes.map((node) => node.id)).toEqual([center.id, page.id]);
      expect(ego.edges).toHaveLength(1);
      expect(ego.edges[0]).toMatchObject({
        from: center.id,
        to: page.id,
        edgeKind: "semantic",
      });
      expect(ego.edges[0]!.score).toBeGreaterThan(0);
      expect(ego.edges.length).toBeLessThanOrEqual(FEATURE_BUDGET.maxExploreEgoEdges);
    } finally {
      db.close();
    }
  });

  it("never admits a claim into the global nodes or cluster layers", () => {
    const db = new DatabaseSync(":memory:");
    try {
      const fixture = buildPageGraphFixture(4, 40);
      seedPageGraph(db, "private", fixture);
      const records = allRecords(fixture);
      syncVaultPageClaimGraphLinks(db, "private", records);
      syncVaultClaimRelations(db, "private", records);
      reconcileVaultExploreGraph(db, "private");

      const overview = queryVaultExploreOverview(db, "private");
      expect(overview.graphModel).toBe("page");

      // `view: auto|nodes` reads this page projection; no claim may leak in.
      const nodes = queryVaultExploreNodesPage(db, "private", { limit: 200 });
      expect(nodes.nodes.every((node) => node.recordKind === "page")).toBe(true);
      expect(nodes.nodes.some((node) => node.id.startsWith("claim-"))).toBe(false);

      // `view: clusters` reads the overview communities.
      const clusters = buildExploreClusterPayload(
        "vault",
        [{ sourceKind: "vault", overview }],
        {
          offset: 0,
          limit: FEATURE_BUDGET.maxExploreNodes,
          maxEdges: FEATURE_BUDGET.maxExploreEdges,
        },
      );
      expect(clusters.nodes.some((node) => node.id.startsWith("claim-"))).toBe(false);
      expect(
        clusters.nodes.every(
          (node) =>
            node.id.startsWith("cluster:") ||
            fixture.pages.some((page) => page.id === node.id),
        ),
      ).toBe(true);

      const memberRows = db
        .prepare(
          "SELECT node_id FROM explore_community_members_v1 WHERE partition = ?",
        )
        .all("private") as Array<{ node_id: string }>;
      expect(memberRows.some((row) => row.node_id.startsWith("claim-"))).toBe(false);
    } finally {
      db.close();
    }
  });

  it("answers a 10k-claim ego in under 50ms within the host budget", () => {
    const db = new DatabaseSync(":memory:");
    try {
      const fixture = buildPageGraphFixture(300, 10_000);
      seedPageGraph(db, "private", fixture);
      syncVaultPageClaimGraphLinks(db, "private", allRecords(fixture));

      const claimId = fixture.claims[5_000]!.id;
      const started = Date.now();
      const ego = queryVaultClaimEgo(db, "private", { claimId });
      const elapsed = Date.now() - started;
      expect(elapsed).toBeLessThan(10);
      expect(ego.total).toBeLessThanOrEqual(FEATURE_BUDGET.maxExploreEgoNodes);
      expect(ego.edges.length).toBeLessThanOrEqual(FEATURE_BUDGET.maxExploreEgoEdges);

      const payload = fitExploreToBudget(
        buildExploreClaimEgoPayload("vault", claimId, ego),
      );
      expect(payload.level).toBe("ego");
      expectHostBoundedOutput("explore-ego@10k", payload, {
        strictNoUndefinedKeys: true,
      });
      expect(Check(contract.operations.explore.output, payload)).toBe(true);
      console.log(`claim-ego@10k: ${elapsed}ms`);
    } finally {
      db.close();
    }
  });

  it("returns an empty ego for a missing or non-claim centre without throwing", () => {
    const db = new DatabaseSync(":memory:");
    try {
      const fixture = buildPageGraphFixture(2, 2);
      seedPageGraph(db, "private", fixture);
      const missing = queryVaultClaimEgo(db, "private", { claimId: "does-not-exist" });
      expect(missing).toEqual({ nodes: [], edges: [], total: 0 });
      const pageCentre = queryVaultClaimEgo(db, "private", {
        claimId: fixture.pages[0]!.id,
      });
      expect(pageCentre).toEqual({ nodes: [], edges: [], total: 0 });
    } finally {
      db.close();
    }
  });

  it("fills Tier 3 slots after Tier 2 siblings were already selected", () => {
    const db = new DatabaseSync(":memory:");
    try {
      const pages = buildPageGraphFixture(1, 0).pages;
      const pageId = pages[0]!.id;
      const center = egoClaim("claim-center", {
        entities: [pageId],
        continuity: [
          { id: "rel-a", relation: "contradicts" },
          { id: "rel-b", relation: "updates" },
        ],
      });
      const relationClaims = [
        egoClaim("rel-a", { entities: [pageId] }),
        egoClaim("rel-b", { entities: [pageId] }),
      ];
      const siblings = Array.from({ length: 4 }, (_, index) =>
        egoClaim(`sib-${index}`, { entities: [pageId] }, index + 1),
      );
      const fixture = { pages, claims: [center, ...relationClaims, ...siblings] };
      seedPageGraph(db, "private", fixture);
      const records = allRecords(fixture);
      syncVaultPageClaimGraphLinks(db, "private", records);
      syncVaultClaimRelations(db, "private", records);

      // center + 1 page + 2 relations = 4; slots = 5, so Tier 3 must add 2.
      const ego = queryVaultClaimEgo(db, "private", {
        claimId: "claim-center",
        limit: 6,
      });
      expect(ego.nodes).toHaveLength(6);
      expect(ego.nodes.map((node) => node.id).sort()).toEqual(
        ["claim-center", pageId, "rel-a", "rel-b", "sib-0", "sib-1"].sort(),
      );
      expect(
        ego.edges.filter((edge) => edge.edgeKind === "shared_pages"),
      ).toHaveLength(2);
      expect(
        new Set(ego.nodes.map((node) => node.id)).size,
      ).toBe(ego.nodes.length);
    } finally {
      db.close();
    }
  });

  it("backfills relation rows for an already-indexed old store", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      const pages = buildPageGraphFixture(1, 0).pages;
      const pageId = pages[0]!.id;
      const center = egoClaim("claim-center", {
        entities: [pageId],
        continuity: [{ id: "rel-old", relation: "reaffirms" }],
      });
      const relationClaim = egoClaim("rel-old", { entities: [pageId] });
      const fixture = { pages, claims: [center, relationClaim] };
      seedPageGraph(db, "private", fixture);
      const records = allRecords(fixture);
      syncVaultPageClaimGraphLinks(db, "private", records);

      expect(
        (
          db
            .prepare(
              "SELECT COUNT(*) AS count FROM vault_claim_relations_v1 WHERE partition = ?",
            )
            .get("private") as { count: number }
        ).count,
      ).toBe(0);

      // Every record hash already matches: legacy `v2` stores still get the O-5
      // backfill because relation sync runs independently of `ftsChanged`.
      await syncVaultPartitionIndex({
        db,
        partition: "private",
        eligibleRecords: records,
        supersededRecords: [],
        withdrawnIds: new Set<string>(),
      });

      const relationRows = db
        .prepare(
          "SELECT from_claim_id, to_record_id, relation FROM vault_claim_relations_v1 WHERE partition = ?",
        )
        .all("private");
      expect(relationRows).toEqual([
        { from_claim_id: "claim-center", to_record_id: "rel-old", relation: "reaffirms" },
      ]);
      expect(
        (
          db
            .prepare("SELECT dirty FROM explore_graph_meta_v1 WHERE partition = ?")
            .get("private") as { dirty: number } | undefined
        )?.dirty ?? 1,
      ).toBe(1);
      const ego = queryVaultClaimEgo(db, "private", { claimId: "claim-center" });
      expect(ego.nodes.map((node) => node.id)).toContain("rel-old");
      expect(ego.edges.some((edge) => edge.edgeKind === "claim_relation")).toBe(true);
    } finally {
      db.close();
    }
  });

  it("never crosses partitions when assembling the ego", () => {
    const db = new DatabaseSync(":memory:");
    try {
      const pages = buildPageGraphFixture(1, 0).pages;
      const pageId = pages[0]!.id;
      const center = egoClaim("claim-center", { entities: [pageId] });
      const fixture = { pages, claims: [center] };
      seedPageGraph(db, "private", fixture);
      seedPageGraph(db, "shared", fixture);
      syncVaultPageClaimGraphLinks(db, "private", allRecords(fixture));
      syncVaultPageClaimGraphLinks(db, "shared", allRecords(fixture));
      db.prepare(
        "UPDATE vault_browse_index_v1 SET title = 'Shared Claim' WHERE partition = 'shared' AND record_id = ?",
      ).run("claim-center");
      db.prepare(
        "UPDATE vault_browse_index_v1 SET title = 'Shared Page' WHERE partition = 'shared' AND record_id = ?",
      ).run(pageId);

      const ego = queryVaultClaimEgo(db, "private", { claimId: "claim-center" });
      expect(ego.nodes.map((node) => node.title)).toEqual(
        expect.arrayContaining(["Claim claim-center", "Poison page 0"]),
      );
      expect(ego.nodes.some((node) => node.title.startsWith("Shared"))).toBe(false);
    } finally {
      db.close();
    }
  });

  it(
    "serves ego through the real service RPC with the 30-node clamp",
    async () => {
      const dir = mkdtempSync(path.join(tmpdir(), "sag-o5-rpc-"));
      const stateDir = path.join(dir, "state");
      mkdirSync(stateDir, { recursive: true });
      const service = createMemorySagService({
        id: "memory-sag",
        pluginConfig: {
          operatorRead: true,
          writesEnabled: true,
          scoring: { provider: "bm25-only" },
        },
        runtime: { stateDir },
      } as never);
      const ctx = {
        source: "tool",
        toolCallId: "tc-o5-rpc",
        tool: {
          agentId: "main",
          sessionKey: "priv:main",
          sandboxed: false,
          memoryAudience: { kind: "owner-private", sessionKey: "priv:main" },
        },
      } as never;
      try {
        const pageA = await service.handlers.save_page(
          {
            requestId: "req-o5-page-a",
            type: "concept",
            title: "O5 Page A",
            body: "ego rpc alpha",
          },
          ctx,
        );
        const pageB = await service.handlers.save_page(
          {
            requestId: "req-o5-page-b",
            type: "concept",
            title: "O5 Page B",
            body: "ego rpc beta",
          },
          ctx,
        );
        const status = await service.handlers.status({}, ctx);
        const vaultDir = path.join(
          stateDir,
          "memory-sag",
          "stores",
          status.vaultId as string,
          "vault",
        );
        const claimsDir = path.join(vaultDir, "private", "claims");
        const artifactsDir = path.join(vaultDir, "private", "artifacts");
        mkdirSync(claimsDir, { recursive: true });
        mkdirSync(artifactsDir, { recursive: true });
        const artifact = "o5 ego rpc evidence";
        writeFileSync(path.join(artifactsDir, "source.md"), `${artifact}\n`, "utf8");
        const artifactSha = createHash("sha256").update(`${artifact}\n`).digest("hex");
        const iso = "2026-12-01T00:00:00.000Z";
        const writeClaim = (
          id: string,
          entities: string[],
          continuity?: Array<{ id: string; relation: string }>,
        ) => {
          writeFileSync(
            path.join(claimsDir, `${id}.md`),
            [
              "---",
              "format: memory-sag-record-v1",
              `id: ${id}`,
              "revision: 1",
              "kind: claim",
              `title: "Claim ${id}"`,
              "scope:",
              "  visibility: private",
              `recorded_at: "${iso}"`,
              `updated_at: "${iso}"`,
              "lifecycle: active",
              "type: fact",
              "claim_kind: fact",
              "assertion_origin: agent_inference",
              "attribution: o5 rpc test",
              "entities:",
              ...entities.map((entity) => `  - ${entity}`),
              ...(continuity
                ? [
                    "continuity:",
                    ...continuity.flatMap((link) => [
                      `  - id: ${link.id}`,
                      `    relation: ${link.relation}`,
                      "    basis: o5 rpc continuity",
                      "    evidence:",
                      "      - path: artifacts/source.md",
                      `        sha256: ${artifactSha}`,
                    ]),
                  ]
                : []),
              "evidence:",
              "  - path: artifacts/source.md",
              `    sha256: ${artifactSha}`,
              "---",
              `body for ${id} egoshared`,
              "",
            ].join("\n"),
            "utf8",
          );
        };
        writeClaim("ego-center", [pageA.id!, pageB.id!], [
          { id: "ego-rel", relation: "contradicts" },
        ]);
        writeClaim("ego-rel", [pageA.id!]);
        for (let index = 0; index < 35; index += 1) {
          writeClaim(`ego-sib-${String(index).padStart(2, "0")}`, [pageA.id!]);
        }

        const ego = await service.handlers.explore(
          { view: "ego", id: "ego-center", limit: 500, fromPageId: pageB.id! },
          ctx,
        );
        expect(ego.level).toBe("ego");
        expect(ego.nodes).toHaveLength(FEATURE_BUDGET.maxExploreEgoNodes);
        expect(ego.edges.length).toBeLessThanOrEqual(
          FEATURE_BUDGET.maxExploreEgoEdges,
        );
        const ids = ego.nodes.map((node) => node.id);
        expect(ids).toContain(pageA.id);
        expect(ids).toContain(pageB.id);
        expect(ids).toContain("ego-rel");
        expect(ego.returnPageId).toBe(pageB.id);
        expect(ego.nodes.every((node) => node.sourceKind === "vault")).toBe(true);
        expect(Check(contract.operations.explore.output, ego)).toBe(true);
        expectHostBoundedOutput("explore-ego-rpc", ego, { strictNoUndefinedKeys: true });

        const small = await service.handlers.explore(
          { view: "ego", id: "ego-center", limit: 5 },
          ctx,
        );
        expect(small.nodes).toHaveLength(5);

        const libraryScope = await service.handlers.explore(
          { scope: "library", view: "ego", id: "ego-center" },
          ctx,
        );
        expect(libraryScope).toMatchObject({ level: "ego", nodes: [] });
      } finally {
        await service.dispose();
        rmSync(dir, { recursive: true, force: true });
      }
    },
    120_000,
  );
});

describe("state schema index upgrade", () => {
  it("rebuilds a legacy idx_vcr_to that lacks the relation column", () => {
    const db = new DatabaseSync(":memory:");
    try {
      // Establish a valid, stamped state DB, then downgrade just the index to
      // the first O-5 delivery shape (no trailing `relation` column).
      ensureStateSchema(db);
      db.exec("DROP INDEX idx_vcr_to");
      db.exec(
        `CREATE INDEX idx_vcr_to
          ON vault_claim_relations_v1(partition, to_record_id, from_claim_id)`,
      );

      // The legacy index DDL already contains "relation" via the table name,
      // which is exactly what the old substring check mistook for an upgrade.
      const legacyDdl = db
        .prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_vcr_to'")
        .get() as { sql: string };
      expect(legacyDdl.sql.includes("relation")).toBe(true);
      const legacyColumns = db
        .prepare("PRAGMA index_info(idx_vcr_to)")
        .all() as Array<{ name: string | null }>;
      expect(legacyColumns.map((column) => column.name)).not.toContain("relation");

      ensureStateSchema(db);

      const upgradedColumns = db
        .prepare("PRAGMA index_info(idx_vcr_to)")
        .all() as Array<{ name: string | null }>;
      expect(upgradedColumns.map((column) => column.name)).toEqual([
        "partition",
        "to_record_id",
        "from_claim_id",
        "relation",
      ]);
    } finally {
      db.close();
    }
  });
});
