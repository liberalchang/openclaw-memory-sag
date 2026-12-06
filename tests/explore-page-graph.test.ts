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
  reconcileVaultExploreGraph,
} from "../src/explore/store.js";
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

function activeRecords(
  fixture: ReturnType<typeof buildPageGraphFixture>,
): ReturnType<typeof buildPageGraphFixture>["pages"] {
  return [...fixture.pages, ...fixture.claims];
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

      const claimMembers = db
        .prepare(
          `SELECT COUNT(*) AS count FROM explore_community_members_v1
           WHERE partition = ? AND record_kind = 'claim'`,
        )
        .get("private") as { count: number };
      expect(claimMembers.count).toBe(0);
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

        const evidence = await service.handlers.explore_evidence(
          { fromId: pageA.id!, toId: pageB.id! },
          ctx,
        );
        expect(evidence).toMatchObject({
          term: "",
          from: [],
          to: [],
          edgeKind: "shared_claims",
          totalSharedClaims: 35,
        });
        expect(evidence.sharedClaims).toHaveLength(FEATURE_BUDGET.maxExploreSharedClaims);
        expect(evidence.sharedClaims?.[0]).toMatchObject({
          title: expect.stringContaining("Claim"),
        });
        expect(Check(contract.operations.explore_evidence.output, evidence)).toBe(true);
        expectHostBoundedOutput("explore_evidence shared claims", evidence, {
          strictNoUndefinedKeys: true,
        });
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
});
