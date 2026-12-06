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
} from "../src/service.js";
import { ensureStateSchema, ensureVaultPartitionFts } from "../src/storage/state-schema.js";
import {
  syncVaultClaimRelations,
  syncVaultPageClaimGraphLinks,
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
      expect(elapsed).toBeLessThan(50);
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
});
