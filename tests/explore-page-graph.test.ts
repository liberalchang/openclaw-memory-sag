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
  queryVaultExploreEdge,
  queryVaultExploreExpand,
  queryVaultExploreNodesPage,
  queryVaultExploreOverview,
  queryVaultPageSharedClaims,
  reconcileVaultExploreGraph,
} from "../src/explore/store.js";
import { resolveAdaptiveMinScore } from "../src/explore/graph.js";
import { FEATURE_BUDGET } from "../src/feature-budget.js";
import {
  buildExploreClusterPayload,
  buildExploreSubgraphPayload,
  createMemorySagService,
} from "../src/service.js";
import { syncVaultPageClaimGraphLinks } from "../src/storage/fts-sync.js";
import { ensureStateSchema } from "../src/storage/state-schema.js";
import { expectHostBoundedOutput } from "./helpers/host-json-bound.js";
import { buildPageGraphFixture, seedPageGraph } from "./helpers/page-graph.js";
import {
  buildSyntheticLibraryRows,
  seedLibraryDb,
} from "./helpers/synthetic-scale.js";

function activeRecords(
  fixture: ReturnType<typeof buildPageGraphFixture>,
): ReturnType<typeof buildPageGraphFixture>["pages"] {
  return [...fixture.pages, ...fixture.claims];
}

function claimRecord(
  id: string,
  metadata: Record<string, unknown>,
): ReturnType<typeof buildPageGraphFixture>["claims"][number] {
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
      updated_at: "2026-12-01T00:00:00.000Z",
      ...metadata,
    },
    body: "",
    raw: "",
    hash: "a".repeat(64),
  } as unknown as ReturnType<typeof buildPageGraphFixture>["claims"][number];
}

describe("O-4 page-level graph", () => {
  it("plots only active pages and counts excluded claims", () => {
    const db = new DatabaseSync(":memory:");
    try {
      const fixture = buildPageGraphFixture(10, 500);
      seedPageGraph(db, "private", fixture);
      expect(
        syncVaultPageClaimGraphLinks(db, "private", activeRecords(fixture)),
      ).toBe(true);

      const reconciled = reconcileVaultExploreGraph(db, "private");
      const overview = queryVaultExploreOverview(db, "private");
      expect(reconciled.nodeCount).toBe(10);
      expect(overview.graphModel).toBe("page");
      expect(overview.excludedClaimCount).toBe(500);

      const page = queryVaultExploreNodesPage(db, "private", { offset: 0, limit: 200 });
      expect(page.total).toBe(10);
      expect(page.nodes).toHaveLength(10);
      expect(page.nodes.map((node) => node.id).sort()).toEqual(
        fixture.pages.map((pageRecord) => pageRecord.id).sort(),
      );
      expect(page.nodes.every((node) => node.recordKind === "page")).toBe(true);
      expect(page.nodes.some((node) => node.id.startsWith("claim-"))).toBe(false);

      const memberRows = db
        .prepare(
          `SELECT m.node_id, r.kind AS record_kind
           FROM explore_community_members_v1 m
           LEFT JOIN vault_indexed_records r
             ON r.partition = m.partition AND r.record_id = m.node_id
           WHERE m.partition = ?`,
        )
        .all("private") as Array<{ node_id: string; record_kind: string | null }>;
      expect(memberRows).toHaveLength(10);
      expect(memberRows.some((row) => row.node_id.startsWith("claim-"))).toBe(false);
      expect(memberRows.every((row) => row.record_kind === "page")).toBe(true);
      expect(page.edges.every((edge) => edge.from.startsWith("page-"))).toBe(true);
      expect(page.edges.every((edge) => edge.to.startsWith("page-"))).toBe(true);
    } finally {
      db.close();
    }
  });

  it("counts shared claims exactly and rebuilds when a claim is attached", () => {
    const db = new DatabaseSync(":memory:");
    try {
      const initial = buildPageGraphFixture(2, 4);
      const firstThree = { pages: initial.pages, claims: initial.claims.slice(0, 3) };
      seedPageGraph(db, "private", firstThree);
      syncVaultPageClaimGraphLinks(db, "private", activeRecords(firstThree));
      const first = reconcileVaultExploreGraph(db, "private");

      const from = initial.pages[0]!.id;
      const to = initial.pages[1]!.id;
      const edge = queryVaultExploreEdge(db, "private", from, to);
      expect(edge).not.toBeNull();
      expect(edge).toMatchObject({ edgeKind: "shared_claims", weight: 3, score: 0.6 });

      // Page content hashes are unchanged: only the link table grew.
      seedPageGraph(db, "private", initial);
      syncVaultPageClaimGraphLinks(db, "private", activeRecords(initial));
      const second = reconcileVaultExploreGraph(db, "private");
      expect(second.graphVersion).toBe(first.graphVersion + 1);
      expect(second.mode).toBe("full");

      const grown = queryVaultExploreEdge(db, "private", from, to);
      expect(grown).toMatchObject({ edgeKind: "shared_claims", weight: 4 });
      expect(grown?.score).toBeCloseTo(4 / 6, 4);
    } finally {
      db.close();
    }
  });

  it(
    "expands explore_evidence into a bounded shared-claim list",
    async () => {
      const dir = mkdtempSync(path.join(tmpdir(), "sag-o4-evidence-"));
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
        toolCallId: "tc-o4-evidence",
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
            requestId: "req-o4-page-a",
            type: "concept",
            title: "O4 Page A",
            body: "sharedpage term alpha",
          },
          ctx,
        );
        const pageB = await service.handlers.save_page(
          {
            requestId: "req-o4-page-b",
            type: "concept",
            title: "O4 Page B",
            body: "sharedpage term beta",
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
        const artifact = "o4 shared claim evidence";
        writeFileSync(
          path.join(artifactsDir, "source.md"),
          `${artifact}\n`,
          "utf8",
        );
        const artifactSha = createHash("sha256").update(`${artifact}\n`).digest("hex");
        const iso = "2026-12-01T00:00:00.000Z";
        for (let index = 0; index < 35; index += 1) {
          const id = `o4-claim-${String(index).padStart(3, "0")}`;
          writeFileSync(
            path.join(claimsDir, `${id}.md`),
            [
              "---",
              "format: memory-sag-record-v1",
              `id: ${id}`,
              "revision: 1",
              "kind: claim",
              `title: "Claim ${index}"`,
              "scope:",
              "  visibility: private",
              `recorded_at: "${iso}"`,
              `updated_at: "${iso}"`,
              "lifecycle: active",
              "type: fact",
              "claim_kind: fact",
              "assertion_origin: agent_inference",
              "attribution: o4 test",
              "entities:",
              `  - ${pageA.id}`,
              `  - ${pageB.id}`,
              "evidence:",
              "  - path: artifacts/source.md",
              `    sha256: ${artifactSha}`,
              "---",
              `body for claim ${index} sharedtopic`,
              "",
            ].join("\n"),
            "utf8",
          );
        }

        // Real UI order: the graph query persists the shared-claims edge with
        // `terms: []` before the evidence drawer is opened.
        await service.handlers.explore({ scope: "vault" }, ctx);

        const evidence = await service.handlers.explore_evidence(
          { fromId: pageA.id!, toId: pageB.id! },
          ctx,
        );
        expect(evidence).toMatchObject({
          edgeKind: "shared_claims",
          totalSharedClaims: 35,
        });
        // Shared claims and shared-term evidence are returned together.
        expect(evidence.term).toBeTruthy();
        expect(evidence.from.length + evidence.to.length).toBeGreaterThan(0);
        expect(evidence.terms?.length).toBeGreaterThan(0);
        expect(evidence.sharedClaims).toHaveLength(FEATURE_BUDGET.maxExploreSharedClaims);
        expect(evidence.sharedClaims?.[0]).toMatchObject({
          title: expect.stringContaining("Claim"),
        });
        expect(Check(contract.operations.explore_evidence.output, evidence)).toBe(true);
        expectHostBoundedOutput("explore_evidence shared claims", evidence, {
          strictNoUndefinedKeys: true,
        });

        const explicitTerm = evidence.terms![0]!.term;
        const explicit = await service.handlers.explore_evidence(
          { fromId: pageA.id!, toId: pageB.id!, term: explicitTerm },
          ctx,
        );
        expect(explicit.term).toBe(explicitTerm);
        expect(explicit.sharedClaims).toHaveLength(FEATURE_BUDGET.maxExploreSharedClaims);
        expect(Check(contract.operations.explore_evidence.output, explicit)).toBe(true);
      } finally {
        await service.dispose();
        rmSync(dir, { recursive: true, force: true });
      }
    },
    60_000,
  );

  it(
    "keeps a 10k-claim / 300-page graph bounded",
    () => {
      const db = new DatabaseSync(":memory:");
      try {
        const started = Date.now();
        const fixture = buildPageGraphFixture(300, 10_000);
        seedPageGraph(db, "private", fixture);
        syncVaultPageClaimGraphLinks(db, "private", activeRecords(fixture));
        reconcileVaultExploreGraph(db, "private");
        const overview = queryVaultExploreOverview(db, "private");
        expect(overview.graphModel).toBe("page");
        expect(overview.excludedClaimCount).toBe(10_000);

        const nodesPage = queryVaultExploreNodesPage(db, "private", {
          offset: 0,
          limit: FEATURE_BUDGET.maxExploreNodes,
          minScore: 0.05,
        });
        expect(nodesPage.total).toBe(300);
        expect(nodesPage.nodes).toHaveLength(FEATURE_BUDGET.maxExploreNodes);
        const nodesPayload = fitExploreToBudget({
          scope: "vault" as const,
          nodes: nodesPage.nodes.map((node) => ({
            id: node.id,
            sourceKind: "vault" as const,
            title: node.title,
            degree: node.degree,
            recordKind: "page" as const,
            recordType: node.recordType,
            claimCount: node.claimCount,
          })),
          edges: nodesPage.edges.map((edge) => ({
            from: edge.from,
            to: edge.to,
            score: edge.score,
            terms: edge.terms,
            ...(edge.edgeKind ? { edgeKind: edge.edgeKind } : {}),
            ...(edge.weight !== undefined ? { weight: edge.weight } : {}),
          })),
          total: nodesPage.total,
          offset: 0,
          nextOffset: FEATURE_BUDGET.maxExploreNodes,
        });
        expectHostBoundedOutput("page-graph nodes@10k", nodesPayload, {
          strictNoUndefinedKeys: true,
        });
        expect(Check(contract.operations.explore.output, nodesPayload)).toBe(true);

        const clusters = fitExploreToBudget(
          buildExploreClusterPayload("vault", [{ sourceKind: "vault", overview }], {
            offset: 0,
            limit: FEATURE_BUDGET.maxExploreNodes,
            maxEdges: FEATURE_BUDGET.maxExploreEdges,
            minScore: 0.05,
          }),
        );
        expectHostBoundedOutput("page-graph clusters@10k", clusters, {
          strictNoUndefinedKeys: true,
        });
        expect(Check(contract.operations.explore.output, clusters)).toBe(true);
        expect(clusters.nodes.length).toBeLessThanOrEqual(FEATURE_BUDGET.maxExploreNodes);
        expect(clusters.edges.length).toBeLessThanOrEqual(FEATURE_BUDGET.maxExploreEdges);

        const focus = clusters.nodes.find((node) => node.id.startsWith("cluster:"));
        expect(focus).toBeTruthy();
        const expanded = queryVaultExploreExpand(db, "private", {
          id: focus!.id,
          depth: 1,
          limit: FEATURE_BUDGET.maxExploreExpandNodes,
        });
        const subgraph = fitExploreToBudget(
          buildExploreSubgraphPayload("vault", "vault", expanded),
        );
        expectHostBoundedOutput("page-graph expand@10k", subgraph, {
          strictNoUndefinedKeys: true,
        });
        expect(Check(contract.operations.explore.output, subgraph)).toBe(true);
        expect(subgraph.nodes.length).toBeLessThanOrEqual(
          FEATURE_BUDGET.maxExploreExpandNodes,
        );
        expect(subgraph.nodes.every((node) => node.recordKind === "page")).toBe(true);
        console.log(`page-graph@10k: ${Date.now() - started}ms`);
      } finally {
        db.close();
      }
    },
    120_000,
  );

  it("keeps the legacy document model for summary-only fixtures", () => {
    const db = new DatabaseSync(":memory:");
    try {
      ensureStateSchema(db);
      const insert = db.prepare(
        `INSERT OR REPLACE INTO explore_summaries
          (partition, source_id, title, summary_json, source_hash, updated_ms)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      db.exec("BEGIN IMMEDIATE");
      for (let index = 0; index < 3; index += 1) {
        insert.run(
          "private",
          `legacy-${index}`,
          `Legacy ${index}`,
          JSON.stringify([{ term: "legacyterm", weight: 1 }]),
          `hash-${index}`,
          1,
        );
      }
      db.exec("COMMIT");
      const reconciled = reconcileVaultExploreGraph(db, "private");
      expect(reconciled.nodeCount).toBe(3);
      expect(queryVaultExploreOverview(db, "private").graphModel).toBe("document");
    } finally {
      db.close();
    }
  });

  it("persists the adaptive threshold and serves an explicit minScore 0 live", () => {
    const db = new DatabaseSync(":memory:");
    try {
      ensureStateSchema(db);
      const insertRecord = db.prepare(
        `INSERT INTO vault_indexed_records
          (partition, record_id, path, kind, record_type, lifecycle, source_hash, updated_at)
         VALUES ('private', ?, ?, 'page', 'concept', 'active', 'hash', '2026-12-01T00:00:00.000Z')`,
      );
      const insertSummary = db.prepare(
        `INSERT INTO explore_summaries
          (partition, source_id, title, summary_json, source_hash, updated_ms)
         VALUES ('private', ?, ?, ?, 'hash', ?)`,
      );
      const rows: Array<[string, string, Array<{ term: string; weight: number }>]> = [
        ["page-a", "Page A", [{ term: "x", weight: 1 }, { term: "alphaonly", weight: 1 }]],
        ["page-b", "Page B", [{ term: "x", weight: 1 }, { term: "betaonly", weight: 1 }]],
        ["page-c", "Page C", [{ term: "gammaonly", weight: 1 }]],
      ];
      db.exec("BEGIN IMMEDIATE");
      for (const [id, title, terms] of rows) {
        insertRecord.run(id, `wiki/${id}.md`);
        insertSummary.run(
          id,
          title,
          JSON.stringify(terms),
          Date.parse("2026-12-01T00:00:00.000Z"),
        );
      }
      db.exec("COMMIT");

      reconcileVaultExploreGraph(db, "private");
      const readThreshold = () =>
        (
          db
            .prepare("SELECT min_score FROM explore_graph_meta_v1 WHERE partition = ?")
            .get("private") as { min_score: number }
        ).min_score;
      const storedEdgeCount = () =>
        (
          db
            .prepare("SELECT COUNT(*) AS count FROM explore_edges_v1 WHERE partition = ?")
            .get("private") as { count: number }
        ).count;
      expect(readThreshold()).toBeCloseTo(resolveAdaptiveMinScore(3), 10);
      // The weak A-B pair scores below the adaptive threshold, so it is not persisted.
      expect(storedEdgeCount()).toBe(0);

      const live = queryVaultExploreNodesPage(db, "private", {
        limit: 200,
        minScore: 0,
        liveMinScore: 0,
      });
      expect(live.total).toBe(3);
      expect(live.edges.map((edge) => `${edge.from}|${edge.to}`)).toContain(
        "page-a|page-b",
      );
      // A query-time threshold must never rewrite the persisted projection.
      expect(storedEdgeCount()).toBe(0);
      expect(readThreshold()).toBeCloseTo(resolveAdaptiveMinScore(3), 10);
    } finally {
      db.close();
    }
  });

  it("upgrades an old v2 document projection when no page/claim links exist", () => {
    const db = new DatabaseSync(":memory:");
    try {
      const fixture = buildPageGraphFixture(4, 12);
      seedPageGraph(db, "private", fixture);
      // Deliberately no `syncVaultPageClaimGraphLinks`: an old store has no links yet.
      reconcileVaultExploreGraph(db, "private");
      db.prepare(
        "UPDATE explore_graph_meta_v1 SET graph_model = 'document', dirty = 0 WHERE partition = ?",
      ).run("private");
      db.prepare(
        `INSERT OR REPLACE INTO explore_community_members_v1
          (partition, node_id, community_id, node_title, node_degree, source_hash,
           record_kind, record_type, claim_count)
         VALUES ('private', 'claim-stale', 'cluster:v:old', 'Stale claim', 0, '',
                 'claim', 'fact', 0)`,
      ).run();

      const before = queryVaultExploreOverview(db, "private");
      expect(before.graphModel).toBe("document");
      expect(before.dirty).toBe(true);
      expect(before.needsReconcile).toBe(true);

      const reconciled = reconcileVaultExploreGraph(db, "private");
      expect(reconciled.mode).toBe("full");
      const after = queryVaultExploreOverview(db, "private");
      expect(after.graphModel).toBe("page");
      expect(after.excludedClaimCount).toBe(12);
      const staleMembers = (
        db
          .prepare(
            `SELECT COUNT(*) AS count FROM explore_community_members_v1
             WHERE partition = ? AND node_id = 'claim-stale'`,
          )
          .get("private") as { count: number }
      ).count;
      expect(staleMembers).toBe(0);
      const page = queryVaultExploreNodesPage(db, "private", { limit: 200 });
      expect(page.nodes.map((node) => node.id).sort()).toEqual(
        fixture.pages.map((pageRecord) => pageRecord.id).sort(),
      );
    } finally {
      db.close();
    }
  });

  it("builds identical page edges on repeat and caps each node at Top-K", () => {
    const db = new DatabaseSync(":memory:");
    try {
      // Semantic-only pages: >5 same-group neighbours per page and no shared
      // claims, so a node that sees an already-kept edge must not over-pick.
      const fixture = buildPageGraphFixture(60, 0);
      seedPageGraph(db, "private", fixture);
      syncVaultPageClaimGraphLinks(db, "private", fixture.pages);
      reconcileVaultExploreGraph(db, "private");
      const readEdges = () =>
        db
          .prepare(
            `SELECT from_id, to_id, edge_kind, weight, score
             FROM explore_edges_v1 WHERE partition = ?
             ORDER BY from_id ASC, to_id ASC`,
          )
          .all("private");
      const first = readEdges();
      expect(first.length).toBeGreaterThan(0);
      reconcileVaultExploreGraph(db, "private", { forceFull: true });
      expect(readEdges()).toEqual(first);

      const degree = new Map<string, number>();
      for (const row of first as Array<{ from_id: string; to_id: string }>) {
        degree.set(row.from_id, (degree.get(row.from_id) ?? 0) + 1);
        degree.set(row.to_id, (degree.get(row.to_id) ?? 0) + 1);
      }
      expect(Math.max(...degree.values())).toBeLessThanOrEqual(5);
    } finally {
      db.close();
    }
  });

  it("indexes entity, owner and source_page roles as shared claim evidence", () => {
    const db = new DatabaseSync(":memory:");
    try {
      const pages = buildPageGraphFixture(2, 0).pages;
      const [pageA, pageB] = pages;
      const claims = [
        claimRecord("claim-entity", { entities: [pageA!.id, pageB!.id] }),
        claimRecord("claim-owner", { owner: pageA!.id, entities: [pageB!.id] }),
        claimRecord("claim-source", { source_page: pageA!.id, entities: [pageB!.id] }),
      ];
      seedPageGraph(db, "private", { pages, claims });
      syncVaultPageClaimGraphLinks(db, "private", [...pages, ...claims]);
      const roleRows = db
        .prepare(
          `SELECT link_role, COUNT(*) AS count FROM vault_page_claim_links_v1
           WHERE partition = ? GROUP BY link_role`,
        )
        .all("private") as Array<{ link_role: string; count: number }>;
      expect(roleRows.map((row) => row.link_role).sort()).toEqual([
        "entity",
        "owner",
        "source_page",
      ]);

      reconcileVaultExploreGraph(db, "private");
      const edge = queryVaultExploreEdge(db, "private", pageA!.id, pageB!.id);
      expect(edge).toMatchObject({ edgeKind: "shared_claims", weight: 3 });
      const shared = queryVaultPageSharedClaims(db, "private", pageA!.id, pageB!.id);
      expect(shared.total).toBe(3);
      expect(shared.claims.map((claim) => claim.id).sort()).toEqual([
        "claim-entity",
        "claim-owner",
        "claim-source",
      ]);
    } finally {
      db.close();
    }
  });

  it("removes a deleted shared claim from the page graph", () => {
    const db = new DatabaseSync(":memory:");
    try {
      const fixture = buildPageGraphFixture(4, 2);
      seedPageGraph(db, "private", fixture);
      syncVaultPageClaimGraphLinks(db, "private", activeRecords(fixture));
      reconcileVaultExploreGraph(db, "private");
      const [pageA, pageB, pageC, pageD] = fixture.pages;
      expect(queryVaultExploreEdge(db, "private", pageA!.id, pageD!.id)).toMatchObject({
        edgeKind: "shared_claims",
        weight: 1,
      });

      db.prepare(
        "DELETE FROM vault_indexed_records WHERE partition = ? AND record_id = ?",
      ).run("private", fixture.claims[0]!.id);
      syncVaultPageClaimGraphLinks(db, "private", [
        ...fixture.pages,
        ...fixture.claims.slice(1),
      ]);
      reconcileVaultExploreGraph(db, "private");
      expect(queryVaultExploreEdge(db, "private", pageA!.id, pageD!.id)).toBeNull();
      expect(queryVaultExploreEdge(db, "private", pageB!.id, pageC!.id)).not.toBeNull();
      expect(queryVaultExploreOverview(db, "private").excludedClaimCount).toBe(1);
    } finally {
      db.close();
    }
  });

  it("renders an empty page-only projection when there are no claims or links", () => {
    const db = new DatabaseSync(":memory:");
    try {
      const fixture = buildPageGraphFixture(1, 0);
      seedPageGraph(db, "private", fixture);
      const reconciled = reconcileVaultExploreGraph(db, "private");
      expect(reconciled.nodeCount).toBe(1);
      expect(reconciled.edgeCount).toBe(0);
      const overview = queryVaultExploreOverview(db, "private");
      expect(overview.graphModel).toBe("page");
      expect(overview.excludedClaimCount).toBe(0);
      const page = queryVaultExploreNodesPage(db, "private", { limit: 200 });
      expect(page.nodes).toHaveLength(1);
      expect(page.edges).toHaveLength(0);
      expect(page.nodes[0]).toMatchObject({
        recordKind: "page",
        recordType: "concept",
        claimCount: 0,
      });
    } finally {
      db.close();
    }
  });

  it(
    "keeps page metadata and shared-claim edges when scope all includes Library nodes",
    async () => {
      const dir = mkdtempSync(path.join(tmpdir(), "sag-o4-all-"));
      const stateDir = path.join(dir, "state");
      const libraryDir = path.join(stateDir, "memory-sag", "library");
      mkdirSync(libraryDir, { recursive: true });
      seedLibraryDb(
        path.join(libraryDir, "library.sqlite"),
        buildSyntheticLibraryRows(3),
        [
          {
            id: "lib-000000",
            sourceKind: "library",
            title: "forklift-manual.pdf",
            terms: [{ term: "alpha", weight: 1 }],
          },
          {
            id: "lib-000001",
            sourceKind: "library",
            title: "agv-guide.pdf",
            terms: [{ term: "libonlyone", weight: 1 }],
          },
          {
            id: "lib-000002",
            sourceKind: "library",
            title: "safety-brief.pdf",
            terms: [{ term: "libonlytwo", weight: 1 }],
          },
        ],
      );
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
        toolCallId: "tc-o4-all",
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
            requestId: "req-o4-all-a",
            type: "concept",
            title: "O4 All Page A",
            body: "sharedpage alpha",
          },
          ctx,
        );
        const pageB = await service.handlers.save_page(
          {
            requestId: "req-o4-all-b",
            type: "concept",
            title: "O4 All Page B",
            body: "sharedpage beta",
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
        const artifact = "o4 all shared claim evidence";
        writeFileSync(
          path.join(artifactsDir, "source.md"),
          `${artifact}\n`,
          "utf8",
        );
        const artifactSha = createHash("sha256").update(`${artifact}\n`).digest("hex");
        writeFileSync(
          path.join(claimsDir, "o4-all-shared.md"),
          [
            "---",
            "format: memory-sag-record-v1",
            "id: o4-all-shared",
            "revision: 1",
            "kind: claim",
            'title: "Shared claim"',
            "scope:",
            "  visibility: private",
            'recorded_at: "2026-12-01T00:00:00.000Z"',
            'updated_at: "2026-12-01T00:00:00.000Z"',
            "lifecycle: active",
            "type: fact",
            "claim_kind: fact",
            "assertion_origin: agent_inference",
            "attribution: o4 test",
            "entities:",
            `  - ${pageA.id}`,
            `  - ${pageB.id}`,
            "evidence:",
            "  - path: artifacts/source.md",
            `    sha256: ${artifactSha}`,
            "---",
            "body for the shared claim",
            "",
          ].join("\n"),
          "utf8",
        );

        const result = await service.handlers.explore(
          { scope: "all", view: "nodes" },
          ctx,
        );
        const vaultNodes = result.nodes.filter(
          (node) => node.sourceKind === "vault",
        );
        expect(vaultNodes).toHaveLength(2);
        expect(vaultNodes.every((node) => node.recordKind === "page")).toBe(true);
        expect(vaultNodes.every((node) => node.recordType === "concept")).toBe(true);
        expect(vaultNodes.every((node) => (node.claimCount ?? 0) >= 1)).toBe(true);
        expect(result.nodes.some((node) => node.sourceKind === "library")).toBe(true);

        const expectedPair = [pageA.id!, pageB.id!].sort();
        const shared = result.edges.find(
          (edge) => edge.edgeKind === "shared_claims",
        );
        expect(shared).toMatchObject({
          from: expectedPair[0],
          to: expectedPair[1],
          weight: 1,
        });
        expect(
          result.edges.some(
            (edge) => edge.from.startsWith("lib-") || edge.to.startsWith("lib-"),
          ),
        ).toBe(true);
        expect(result.graphModel).toBe("page");
        expect(result.excludedClaimCount).toBe(1);
        expect(Check(contract.operations.explore.output, result)).toBe(true);
      } finally {
        await service.dispose();
        rmSync(dir, { recursive: true, force: true });
      }
    },
    60_000,
  );

  it(
    "terminates scope=all node pagination past the 200-page Vault sample",
    async () => {
      const dir = mkdtempSync(path.join(tmpdir(), "sag-o4-paging-"));
      const stateDir = path.join(dir, "state");
      const libraryDir = path.join(stateDir, "memory-sag", "library");
      mkdirSync(libraryDir, { recursive: true });
      seedLibraryDb(
        path.join(libraryDir, "library.sqlite"),
        buildSyntheticLibraryRows(3),
        [
          {
            id: "lib-000000",
            sourceKind: "library",
            title: "forklift-manual.pdf",
            terms: [{ term: "bulkterm0", weight: 1 }],
          },
          {
            id: "lib-000001",
            sourceKind: "library",
            title: "agv-guide.pdf",
            terms: [{ term: "bulkterm1", weight: 1 }],
          },
          {
            id: "lib-000002",
            sourceKind: "library",
            title: "safety-brief.pdf",
            terms: [{ term: "bulkterm2", weight: 1 }],
          },
        ],
      );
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
        toolCallId: "tc-o4-paging",
        tool: {
          agentId: "main",
          sessionKey: "priv:main",
          sandboxed: false,
          memoryAudience: { kind: "owner-private", sessionKey: "priv:main" },
        },
      } as never;
      try {
        await service.handlers.save_page(
          {
            requestId: "req-o4-paging-seed",
            type: "concept",
            title: "Bulk Seed Page",
            body: "bulkterm0 seed",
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
        const pagesDir = path.join(vaultDir, "private", "wiki", "concepts");
        mkdirSync(pagesDir, { recursive: true });
        for (let index = 0; index < 250; index += 1) {
          const id = `page-bulk-${String(index).padStart(3, "0")}`;
          writeFileSync(
            path.join(pagesDir, `${id}.md`),
            [
              "---",
              "format: memory-sag-record-v1",
              `id: ${id}`,
              "revision: 1",
              "kind: page",
              `title: "Bulk Page ${index}"`,
              "scope:",
              "  visibility: private",
              'recorded_at: "2026-12-01T00:00:00.000Z"',
              'updated_at: "2026-12-01T00:00:00.000Z"',
              "lifecycle: active",
              "type: concept",
              "---",
              `bulkterm${index % 5} page body ${index}`,
              "",
            ].join("\n"),
            "utf8",
          );
        }

        const first = await service.handlers.explore(
          { scope: "all", view: "nodes", limit: 100, offset: 0 },
          ctx,
        );
        const perPage = first.nodes.length;
        expect(perPage).toBe(100);
        // The page layer samples at most 200 Vault pages; `total` must be the
        // merged sample length, not the unsampled Vault summary count.
        expect(first.total).toBeLessThanOrEqual(FEATURE_BUDGET.maxExploreNodes + 3);

        const seen = new Set<string>();
        let offset = 0;
        let terminated = false;
        for (let step = 0; step < 8; step += 1) {
          const result = await service.handlers.explore(
            { scope: "all", view: "nodes", limit: 100, offset },
            ctx,
          );
          for (const node of result.nodes) {
            seen.add(node.id);
          }
          if (result.nodes.length === 0) {
            expect(result.nextOffset).toBeNull();
            terminated = true;
            break;
          }
          if (result.nextOffset === null) {
            terminated = true;
            break;
          }
          expect(result.nextOffset).toBeGreaterThan(offset);
          offset = result.nextOffset;
        }
        expect(terminated).toBe(true);
        expect(seen.size).toBeGreaterThan(0);
        expect(seen.size).toBeLessThanOrEqual(FEATURE_BUDGET.maxExploreNodes + 3);
      } finally {
        await service.dispose();
        rmSync(dir, { recursive: true, force: true });
      }
    },
    120_000,
  );
});
