import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { Check } from "typebox/value";
import { chronicleQuery } from "../src/chronicle/chronicle.js";
import { contract } from "../src/contract.js";
import { FEATURE_BUDGET, inspectPluginJsonValue } from "../src/feature-budget.js";
import { ensureLibrarySchema } from "../src/library/schema.js";
import { LibraryStorage } from "../src/library/storage.js";
import { mergeSortedRecent } from "../src/recent/cursor.js";
import {
  listEvidenceAnchorsByRecordIds,
  queryVaultBrowseRecords,
  queryVaultRecentRecords,
  syncVaultBrowseIndex,
} from "../src/storage/browse-store.js";
import { fitExploreToBudget } from "../src/explore/budget.js";
import {
  encodeCompactExplorePayload,
  fitCompactExploreToBudget,
} from "../src/explore/codec.js";
import { computeCanonicalForceLayout } from "../src/explore/layout.js";
import type { ExploreNodeInput } from "../src/explore/graph.js";
import {
  queryVaultClaimEgo,
  queryVaultExploreExpand,
  queryVaultExploreNodesPage,
  queryVaultExploreOverview,
  reconcileVaultExploreGraph,
} from "../src/explore/store.js";
import { syncVaultPageClaimGraphLinks } from "../src/storage/fts-sync.js";
import { buildPageGraphFixture, seedPageGraph } from "./helpers/page-graph.js";
import {
  buildExploreClaimEgoPayload,
  buildExploreClusterPayload,
  buildExploreSubgraphPayload,
  buildRecentOutput,
  buildRecordsDetailOutput,
  buildRecordsListOutput,
  createMemorySagService,
  type MemorySagService,
} from "../src/service.js";
import { ensureStateSchema } from "../src/storage/state-schema.js";
import { collectUndefinedKeyPaths, countJsonNodes, expectHostBoundedOutput } from "./helpers/host-json-bound.js";
import {
  POISON_COUNT,
  SCALE_STEPS,
  buildSyntheticEvidenceAnchors,
  buildSyntheticExploreInputs,
  buildSyntheticLibraryRows,
  buildSyntheticLoadedRecords,
  buildSyntheticRecentLibraryItems,
  buildSyntheticRecords,
  seedLibraryDb,
  seedExploreSummaries,
  writeSyntheticVaultClaims,
} from "./helpers/synthetic-scale.js";

type Ctx = Parameters<MemorySagService["handlers"]["status"]>[1];

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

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

const adminContext: Ctx = {
  source: "session-action",
  action: { client: { scopes: ["operator.admin"] } },
} as Ctx;

async function call(service: MemorySagService, op: string, input: unknown, context: Ctx) {
  const handler = (
    service.handlers as unknown as Record<string, (i: unknown, c: Ctx) => Promise<unknown>>
  )[op];
  if (!handler) {
    throw new Error(`missing handler for ${op}`);
  }
  return handler(input, context) as Promise<any>;
}

describe("host JSON hard limits (negative, one per limit)", () => {
  it("rejects depth beyond 32", () => {
    let value: Record<string, unknown> = {};
    const root = value;
    for (let depth = 0; depth < 34; depth += 1) {
      const child: Record<string, unknown> = {};
      value.next = child;
      value = child;
    }
    const inspection = inspectPluginJsonValue(root);
    expect(inspection.ok).toBe(false);
    expect(inspection.reason).toContain("maxDepth");
  });

  it("rejects more than 4096 nodes", () => {
    const inspection = inspectPluginJsonValue(Array.from({ length: 4100 }, (_, index) => index));
    expect(inspection.ok).toBe(false);
    expect(inspection.reason).toContain("maxNodes");
  });

  it("rejects more than 512 object keys", () => {
    const value: Record<string, number> = {};
    for (let index = 0; index < 513; index += 1) {
      value[`key${index}`] = index;
    }
    const inspection = inspectPluginJsonValue(value);
    expect(inspection.ok).toBe(false);
    expect(inspection.reason).toContain("maxObjectKeys");
  });

  it("rejects a string longer than 65536 UTF-16 units", () => {
    const inspection = inspectPluginJsonValue({ text: "x".repeat(65_537) });
    expect(inspection.ok).toBe(false);
    expect(inspection.reason).toContain("maxStringLength");
  });

  it("rejects serialized output beyond 262144 bytes", () => {
    const value = { chunks: Array.from({ length: 5 }, () => "x".repeat(60_000)) };
    const inspection = inspectPluginJsonValue(value);
    expect(inspection.ok).toBe(false);
    expect(inspection.reason).toContain("maxSerializedBytes");
    expect(inspection.serializedBytes).toBeGreaterThan(262_144);
  });

  it("skips undefined object properties but rejects undefined array elements", () => {
    expect(inspectPluginJsonValue({ ok: 1, missing: undefined }).ok).toBe(true);
    expect(inspectPluginJsonValue([undefined]).ok).toBe(false);
  });
});

describe("88 nodes + 235 edges reproduces the 2026-12-05 incident", () => {
  it("lands near 4415 nodes and fails on maxNodes", () => {
    const nodes = Array.from({ length: 88 }, (_, index) => ({
      id: `node-${index}`,
      sourceKind: "vault" as const,
      title: `Node ${index}`,
      degree: 5,
    }));
    const edges = Array.from({ length: 235 }, (_, index) => ({
      from: `node-${index % 88}`,
      to: `node-${(index * 7 + 3) % 88}`,
      score: 0.42,
      terms: Array.from({ length: 4 }, (_, term) => ({
        term: `term-${index}-${term}`,
        score: 0.9,
      })),
    }));
    const payload = { scope: "all", nodes, edges, total: 88, offset: 0, nextOffset: null };
    const inspection = inspectPluginJsonValue(payload);
    const counted = countJsonNodes(payload);
    console.log(
      `incident 88/235: countedNodes=${counted} inspectedNodes=${inspection.nodes} ` +
        `bytes=${inspection.serializedBytes} reason=${inspection.reason}`,
    );
    expect(inspection.ok).toBe(false);
    expect(inspection.reason).toContain("maxNodes");
    expect(counted).toBeGreaterThanOrEqual(4300);
    expect(counted).toBeLessThanOrEqual(4500);
  });
});

describe("bounded records/detail/recent/timeline at 1000/5000/10000", () => {
  for (const scale of SCALE_STEPS) {
    it(
      `keeps all four surfaces bounded at ${scale}`,
      () => {
        const all = buildSyntheticRecords(scale);
        const anchors = buildSyntheticEvidenceAnchors(all);
        const page = all.slice(0, FEATURE_BUDGET.maxVisualRows);

        const records = buildRecordsListOutput(page, anchors, {
          total: all.length,
          offset: 0,
          facets: { kinds: {}, origins: {} },
          issues: [],
        });
        expectHostBoundedOutput(`records@${scale}`, records, { strictNoUndefinedKeys: true });
        expect(records.records.length).toBeGreaterThan(0);
        expect(records.records.length).toBeLessThanOrEqual(FEATURE_BUDGET.maxVisualRows);
        expect(records.nextOffset).toBe(records.records.length);
        for (const row of records.records) {
          expect(row.title.length).toBeLessThanOrEqual(FEATURE_BUDGET.titleMaxChars);
          expect((row.excerpt ?? "").length).toBeLessThanOrEqual(FEATURE_BUDGET.excerptMaxChars);
          expect(row.tags.length).toBeLessThanOrEqual(FEATURE_BUDGET.maxListTagsPerRow);
          expect(row.aliases.length).toBeLessThanOrEqual(FEATURE_BUDGET.maxListAliasesPerRow);
          expect((row.anchorWarnings ?? []).length).toBeLessThanOrEqual(
            FEATURE_BUDGET.maxListAnchorWarningsPerRow,
          );
        }
        expect(Check(contract.operations.records.output, records)).toBe(true);

        const detail = buildRecordsDetailOutput(
          page.map((record, index) => ({
            record,
            primitive: index % 2 === 0 ? "annotation" : "concept",
          })),
          anchors,
          {
            vaultId: "vault-synthetic",
            offset: 0,
            limit: FEATURE_BUDGET.maxVisualRows,
            facets: { kinds: {}, origins: {}, primitives: {} },
            issues: [],
          },
        );
        expectHostBoundedOutput(`records_detail@${scale}`, detail, {
          strictNoUndefinedKeys: true,
        });
        expect(detail.records.length).toBeGreaterThan(0);
        for (const row of detail.records) {
          expect(row.title.length).toBeLessThanOrEqual(FEATURE_BUDGET.titleMaxChars);
          expect(row.body.length).toBeLessThanOrEqual(FEATURE_BUDGET.excerptMaxChars);
          expect(row.tags.length).toBeLessThanOrEqual(FEATURE_BUDGET.maxListTagsPerRow);
          expect(row.aliases.length).toBeLessThanOrEqual(FEATURE_BUDGET.maxListAliasesPerRow);
        }
        expect(Check(contract.operations.records_detail.output, detail)).toBe(true);

        const recentItems = [
          ...all.map((record) => ({
            id: record.id,
            sourceKind: "vault" as const,
            kind: record.kind,
            type: record.type,
            title: record.title,
            at: String(record.metadata.updated_at),
            path: record.path,
            revision: 1,
            hasEvidenceWarning: false,
          })),
          ...buildSyntheticRecentLibraryItems(scale),
        ];
        const recent = buildRecentOutput(recentItems as never, {
          initialized: true,
          vaultId: "vault-synthetic",
          offset: 0,
          limit: FEATURE_BUDGET.maxVisualRows,
        });
        expectHostBoundedOutput(`recent@${scale}`, recent, { strictNoUndefinedKeys: true });
        expect(recent.items.length).toBeGreaterThan(0);
        expect(recent.items.length).toBeLessThanOrEqual(FEATURE_BUDGET.maxVisualRows);
        for (const item of recent.items) {
          expect(item.title.length).toBeLessThanOrEqual(FEATURE_BUDGET.titleMaxChars);
        }
        expect(Check(contract.operations.recent.output, recent)).toBe(true);

        const db = new DatabaseSync(":memory:");
        try {
          ensureStateSchema(db);
          const timeline = chronicleQuery(
            db,
            { records: buildSyntheticLoadedRecords(scale), issues: [] },
            "synthetic-binding",
            new Set(),
            { limit: FEATURE_BUDGET.maxTimelineLimit, offset: 0, includeSources: true },
          );
          expectHostBoundedOutput(`timeline@${scale}`, timeline, {
            strictNoUndefinedKeys: true,
          });
          expect(timeline.items.length).toBeGreaterThan(0);
          expect(timeline.items.length).toBeLessThanOrEqual(FEATURE_BUDGET.maxTimelineLimit);
          for (const item of timeline.items) {
            expect(item.record.title.length).toBeLessThanOrEqual(FEATURE_BUDGET.titleMaxChars);
            expect(item.summary.length).toBeLessThanOrEqual(FEATURE_BUDGET.excerptMaxChars);
            expect(item.entities.length).toBeLessThanOrEqual(
              FEATURE_BUDGET.maxTimelineEntitiesPerRow,
            );
          }
          expect(Check(contract.operations.timeline.output, timeline)).toBe(true);
        } finally {
          db.close();
        }
      },
      60_000,
    );
  }
});

describe("Explore LOD boundedness at 1000/5000/10000", () => {
  for (const scale of SCALE_STEPS) {
    it(
      `serves a bounded community layer at ${scale}`,
      () => {
        const started = Date.now();
        const db = new DatabaseSync(":memory:");
        try {
          ensureStateSchema(db);
          const inputs = buildSyntheticExploreInputs(scale);
          const insert = db.prepare(
            `INSERT OR REPLACE INTO explore_summaries
              (partition, source_id, title, summary_json, source_hash, updated_ms)
             VALUES (?, ?, ?, ?, ?, ?)`,
          );
          db.exec("BEGIN IMMEDIATE");
          for (const input of inputs) {
            insert.run(
              "private",
              input.id,
              input.title,
              JSON.stringify(input.terms),
              "a".repeat(64),
              1,
            );
          }
          db.exec("COMMIT");

          const reconcileStarted = Date.now();
          const reconciled = reconcileVaultExploreGraph(db, "private", { minScore: 0.05 });
          const overview = queryVaultExploreOverview(db, "private");
          const reconcileMs = Date.now() - reconcileStarted;

          const rawClusters = buildExploreClusterPayload(
            "vault",
            [{ sourceKind: "vault", overview }],
            {
              offset: 0,
              limit: FEATURE_BUDGET.maxExploreNodes,
              maxEdges: FEATURE_BUDGET.maxExploreEdges,
            },
          );
          const clusters = fitExploreToBudget(rawClusters);
          expectHostBoundedOutput(`explore-clusters@${scale}`, clusters, {
            strictNoUndefinedKeys: true,
          });
          expect(Check(contract.operations.explore.output, clusters)).toBe(true);
          expect(clusters.nodes.length).toBeGreaterThan(0);
          expect(clusters.nodes.length).toBeLessThanOrEqual(FEATURE_BUDGET.maxExploreNodes);
          expect(clusters.edges.length).toBeLessThanOrEqual(FEATURE_BUDGET.maxExploreEdges);
          expect(clusters.level).toBe("clusters");
          expect(clusters.totalRecords).toBe(scale);

          // Compact must consume the untrimmed cluster payload, not the
          // full-format fallback that `fitExploreToBudget` may have degraded.
          const compactClusters = fitCompactExploreToBudget(
            encodeCompactExplorePayload(rawClusters),
          );
          expectHostBoundedOutput(`explore-compact@${scale}`, compactClusters, {
            strictNoUndefinedKeys: true,
          });
          expect(Check(contract.operations.explore.output, compactClusters)).toBe(true);
          expect(compactClusters.format).toBe("compact");
          expect(compactClusters.nodes).toHaveLength(rawClusters.nodes.length);
          expect(compactClusters.edges).toHaveLength(rawClusters.edges.length);
          expect(compactClusters.degraded).not.toBe(true);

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
          expectHostBoundedOutput(`explore-expand@${scale}`, subgraph, {
            strictNoUndefinedKeys: true,
          });
          expect(Check(contract.operations.explore.output, subgraph)).toBe(true);
          expect(subgraph.nodes.length).toBeGreaterThan(0);
          expect(subgraph.nodes.length).toBeLessThanOrEqual(FEATURE_BUDGET.maxExploreExpandNodes);
          expect(subgraph.edges.length).toBeLessThanOrEqual(FEATURE_BUDGET.maxExploreEdges);

          const compactSubgraph = fitCompactExploreToBudget(
            encodeCompactExplorePayload(subgraph),
          );
          expectHostBoundedOutput(`explore-compact-expand@${scale}`, compactSubgraph, {
            strictNoUndefinedKeys: true,
          });
          expect(Check(contract.operations.explore.output, compactSubgraph)).toBe(true);
          expect(compactSubgraph.format).toBe("compact");

          console.log(
            `explore-lod@${scale}: communities=${clusters.nodes.length} ` +
              `edges=${clusters.edges.length} expandNodes=${subgraph.nodes.length} ` +
              `expandEdges=${subgraph.edges.length} graphVersion=${reconciled.graphVersion} ` +
              `communitiesTotal=${reconciled.communityCount} reconcileMs=${reconcileMs} ` +
              `totalMs=${Date.now() - started}`,
          );
        } finally {
          db.close();
        }
      },
      120_000,
    );
  }
});

describe("O-4 page graph boundedness", () => {
  it(
    "serves a bounded page-only node layer at 300 pages / 2000 claims",
    () => {
      const db = new DatabaseSync(":memory:");
      try {
        const fixture = buildPageGraphFixture(300, 2000);
        seedPageGraph(db, "private", fixture);
        syncVaultPageClaimGraphLinks(db, "private", [
          ...fixture.pages,
          ...fixture.claims,
        ]);
        reconcileVaultExploreGraph(db, "private");
        const overview = queryVaultExploreOverview(db, "private");
        expect(overview.graphModel).toBe("page");
        expect(overview.excludedClaimCount).toBe(2000);

        const page = queryVaultExploreNodesPage(db, "private", {
          offset: 0,
          limit: FEATURE_BUDGET.maxExploreNodes,
          minScore: 0.05,
        });
        expect(page.total).toBe(300);
        expect(page.nodes).toHaveLength(FEATURE_BUDGET.maxExploreNodes);
        expect(page.nodes.every((node) => node.recordKind === "page")).toBe(true);
        const payload = fitExploreToBudget({
          scope: "vault" as const,
          nodes: page.nodes.map((node) => ({
            id: node.id,
            sourceKind: "vault" as const,
            title: node.title,
            degree: node.degree,
            recordKind: "page" as const,
            recordType: node.recordType,
            claimCount: node.claimCount,
          })),
          edges: page.edges,
          total: page.total,
          offset: 0,
          nextOffset: FEATURE_BUDGET.maxExploreNodes,
        });
        expectHostBoundedOutput("explore-page-nodes@300", payload, {
          strictNoUndefinedKeys: true,
        });
        expect(Check(contract.operations.explore.output, payload)).toBe(true);
        expect(payload.nodes.length).toBeLessThanOrEqual(FEATURE_BUDGET.maxExploreNodes);
      } finally {
        db.close();
      }
    },
    60_000,
  );
});

describe("O-5 claim ego boundedness", () => {
  it(
    "keeps the claim ego bounded at 300 pages / 10k claims",
    () => {
      const db = new DatabaseSync(":memory:");
      try {
        const fixture = buildPageGraphFixture(300, 10_000);
        seedPageGraph(db, "private", fixture);
        syncVaultPageClaimGraphLinks(db, "private", [
          ...fixture.pages,
          ...fixture.claims,
        ]);
        const claimId = fixture.claims[4_321]!.id;
        const started = Date.now();
        const ego = queryVaultClaimEgo(db, "private", { claimId });
        const elapsed = Date.now() - started;
        expect(elapsed).toBeLessThan(10);
        expect(ego.nodes.length).toBeLessThanOrEqual(FEATURE_BUDGET.maxExploreEgoNodes);
        expect(ego.nodes[0]!.id).toBe(claimId);
        expect(
          ego.nodes.every(
            (node) => node.recordKind === "page" || node.recordKind === "claim",
          ),
        ).toBe(true);
        expect(ego.edges.length).toBeLessThanOrEqual(FEATURE_BUDGET.maxExploreEgoEdges);

        const payload = fitExploreToBudget(
          buildExploreClaimEgoPayload("vault", claimId, ego),
        );
        expect(payload.level).toBe("ego");
        expectHostBoundedOutput("explore-ego@300p-10k", payload, {
          strictNoUndefinedKeys: true,
        });
        expect(Check(contract.operations.explore.output, payload)).toBe(true);
        console.log(`claim-ego@300p-10k: ${elapsed}ms`);
      } finally {
        db.close();
      }
    },
    120_000,
  );
});

describe("real service e2e at 1000 records", () => {
  it(
    "serves bounded records and recent through tool/session-action handlers",
    async () => {
      const dir = mkdtempSync(path.join(tmpdir(), "sag-scale-e2e-"));
      const stateDir = path.join(dir, "state");
      const workspaceDir = path.join(dir, "workspace");
      mkdirSync(stateDir, { recursive: true });
      mkdirSync(workspaceDir, { recursive: true });
      const libraryDir = path.join(stateDir, "memory-sag", "library");
      mkdirSync(libraryDir, { recursive: true });
      seedLibraryDb(path.join(libraryDir, "library.sqlite"), buildSyntheticLibraryRows(50));

      const service = makeService(stateDir);
      cleanups.push(async () => {
        await service.dispose();
        rmSync(dir, { recursive: true, force: true });
      });
      const tool = toolContext(workspaceDir);

      const started = Date.now();
      await call(
        service,
        "save_page",
        { requestId: randomUUID(), type: "concept", title: "Bootstrap", body: "bootstrap" },
        tool,
      );
      const status = await call(service, "status", {}, adminContext);
      const vaultDir = path.join(stateDir, "memory-sag", "stores", status.vaultId!, "vault");
      const writeStarted = Date.now();
      const written = writeSyntheticVaultClaims(vaultDir, 1000);
      console.log(
        `e2e@1000: wrote ${written.ids.length} claims in ${Date.now() - writeStarted}ms`,
      );

      const records = await call(service, "records", { limit: 200, offset: 0 }, tool);
      expectHostBoundedOutput("e2e records", records, { strictNoUndefinedKeys: true });
      expect(records.records.length).toBeGreaterThan(0);
      expect(records.records.length).toBeLessThanOrEqual(FEATURE_BUDGET.maxVisualRows);
      expect(Check(contract.operations.records.output, records)).toBe(true);

      const recent = await call(
        service,
        "recent",
        { limit: 200, offset: 0, includeLibrary: true },
        adminContext,
      );
      expectHostBoundedOutput("e2e recent", recent, { strictNoUndefinedKeys: true });
      expect(recent.items.length).toBeGreaterThan(0);
      expect(Check(contract.operations.recent.output, recent)).toBe(true);

      console.log(`e2e@1000: total ${Date.now() - started}ms, poison=${POISON_COUNT}`);
      expect(collectUndefinedKeyPaths(records)).toEqual([]);
    },
    60_000,
  );
});

describe("O-9 compact explore service e2e", () => {
  /** 40 groups of 5 nodes sharing four terms: 400 in-group edges before the cap. */
  function compactExploreInputs(): ExploreNodeInput[] {
    const inputs: ExploreNodeInput[] = [];
    for (let group = 0; group < 40; group += 1) {
      for (let member = 0; member < 5; member += 1) {
        const index = group * 5 + member;
        inputs.push({
          id: `doc-${String(index).padStart(3, "0")}`,
          sourceKind: "vault",
          title: `Document ${index} compact scale`,
          terms: ["a", "b", "c", "d"].map((suffix) => ({
            term: `group-${group}-${suffix}`,
            weight: 1,
          })),
        });
      }
    }
    return inputs;
  }

  it(
    "serves 200 nodes + 300 edges compact with zero degradation",
    async () => {
      const dir = mkdtempSync(path.join(tmpdir(), "sag-o9-compact-e2e-"));
      const stateDir = path.join(dir, "state");
      const workspaceDir = path.join(dir, "workspace");
      mkdirSync(stateDir, { recursive: true });
      mkdirSync(workspaceDir, { recursive: true });
      const service = makeService(stateDir);
      cleanups.push(async () => {
        await service.dispose();
        rmSync(dir, { recursive: true, force: true });
      });
      const tool = toolContext(workspaceDir);

      const boot = (await call(
        service,
        "save_page",
        { requestId: randomUUID(), type: "concept", title: "Bootstrap", body: "bootstrap" },
        tool,
      )) as { id: string; path: string };
      const status = await call(service, "status", {}, adminContext);
      const vaultDir = path.join(
        stateDir,
        "memory-sag",
        "stores",
        status.vaultId!,
        "vault",
      );
      const stateDbPath = path.join(
        stateDir,
        "memory-sag",
        "stores",
        status.vaultId!,
        "state.sqlite",
      );

      // Sync the partition once, remove the bootstrap page so the store is
      // empty, sync again to clear its index rows, then seed a document-model
      // summary set for the compact read.
      await call(service, "recent", { limit: 1 }, adminContext);
      rmSync(path.join(vaultDir, "private", boot.path), { force: true });
      await call(service, "recent", { limit: 1 }, adminContext);
      const db = new DatabaseSync(stateDbPath);
      try {
        db.exec("DELETE FROM vault_indexed_records");
        db.exec("DELETE FROM explore_summaries");
        db.exec("DELETE FROM explore_graph_meta_v1");
      } finally {
        db.close();
      }
      seedExploreSummaries(stateDbPath, "private", compactExploreInputs());

      const compact = (await call(
        service,
        "explore",
        { scope: "vault", view: "nodes", format: "compact", limit: 200, minScore: 0 },
        tool,
      )) as {
        format: string;
        nodes: unknown[];
        edges: unknown[];
        degraded?: boolean;
        layout?: { version: number; algoVersion: number; cached: boolean; coords: number[] };
      };

      expect(compact.format).toBe("compact");
      expect(compact.nodes).toHaveLength(200);
      expect(compact.edges).toHaveLength(300);
      // O-10/B2: compact is budgeted after encoding, so the 400 layout
      // coordinates must survive alongside the 200/300 tuple payload.
      expect(compact.layout).toBeDefined();
      expect(compact.layout!.algoVersion).toBe(1);
      expect(compact.layout!.coords).toHaveLength(400);
      expect(compact.degraded).not.toBe(true);
      expect(countJsonNodes(compact)).toBeLessThan(3200);
      expectHostBoundedOutput("o9-compact-e2e", compact, {
        strictNoUndefinedKeys: true,
      });
      expect(Check(contract.operations.explore.output, compact)).toBe(true);
    },
    60_000,
  );
});

describe("O-10 compact payload with layout stays under the host budget", () => {
  it("fits 200 nodes + 300 edges + 400 coords without degrading", () => {
    const pad = (value: number) => String(value).padStart(3, "0");
    const nodes = Array.from({ length: 200 }, (_, index) => ({
      id: `layout-node-${pad(index)}`,
      sourceKind: "vault" as const,
      title: `Layout node ${index} bounded output`,
      degree: (index * 7) % 9,
      recordKind: "page" as const,
      recordType: "concept",
      claimCount: index % 5,
    }));
    const edges = Array.from({ length: 300 }, (_, index) => ({
      from: nodes[index % nodes.length]!.id,
      to: nodes[(index * 7 + 3) % nodes.length]!.id,
      score: 0.25 + (index % 5) * 0.1,
      terms: [],
      weight: 1 + (index % 4),
      edgeKind: "shared_claims" as const,
    }));
    const coords = computeCanonicalForceLayout(
      nodes.map((node) => ({ id: node.id, degree: node.degree })),
      edges.map((edge) => ({ from: edge.from, to: edge.to, score: edge.score })),
    ).flatMap(([, x, y]) => [x, y]);
    expect(coords).toHaveLength(400);

    const compact = fitCompactExploreToBudget(
      encodeCompactExplorePayload({
        scope: "vault",
        nodes,
        edges,
        total: nodes.length,
        offset: 0,
        nextOffset: null,
        level: "nodes",
        effectiveMinScore: 0.05,
        layout: {
          version: 1,
          algoVersion: 1,
          width: 1000,
          height: 1000,
          cached: true,
          coords,
        },
      }),
    );

    expect(compact.layout).toBeDefined();
    expect(compact.degraded).not.toBe(true);
    expect(countJsonNodes(compact)).toBeLessThan(3800);
    expectHostBoundedOutput("o10-compact-layout", compact, { strictNoUndefinedKeys: true });
    expect(Check(contract.operations.explore.output, compact)).toBe(true);
  });
});

describe("O-6/O-7 10k recent + browse boundedness", () => {
  const SCALE = 10_000;

  function recentItemMaps() {
    const vaultItems = (items: ReturnType<typeof queryVaultRecentRecords>["items"]) =>
      items.map((r) => ({
        id: r.id,
        sourceKind: "vault" as const,
        kind: r.kind,
        type: r.type,
        title: r.title.slice(0, FEATURE_BUDGET.titleMaxChars),
        at: r.updatedAt,
        path: r.path,
        revision: r.revision,
      }));
    const libraryItems = (files: ReturnType<LibraryStorage["listFilesPage"]>["files"]) =>
      files.map((f) => ({
        id: f.fileId,
        sourceKind: "library" as const,
        title: f.filename.slice(0, FEATURE_BUDGET.titleMaxChars),
        at: f.recentAt,
        path: f.relPath,
        sha256: f.sha256,
        parseStatus: f.parseStatus,
      }));
    return { vaultItems, libraryItems };
  }

  it(
    "pages all 20,000 recent rows by keyset in 100 pages, plus an offset jump",
    () => {
      const dir = mkdtempSync(path.join(tmpdir(), "sag-scale-recent-"));
      const libraryRoot = path.join(dir, "library");
      mkdirSync(libraryRoot, { recursive: true });
      const vaultRecords = buildSyntheticLoadedRecords(SCALE);
      const libraryRows = buildSyntheticLibraryRows(SCALE);

      const stateDb = new DatabaseSync(":memory:");
      ensureStateSchema(stateDb);
      stateDb.exec("BEGIN IMMEDIATE");
      syncVaultBrowseIndex(stateDb, "private", {
        historicalEligibleRecords: vaultRecords,
        activeEligibleIds: new Set(vaultRecords.map((record) => record.id)),
        scanIssues: [],
      });
      stateDb.exec("COMMIT");

      const libDb = new DatabaseSync(":memory:");
      ensureLibrarySchema(libDb);
      const insFile = libDb.prepare(
        `INSERT OR REPLACE INTO library_files
          (file_id, origin, root_id, rel_path, abs_path, filename, media_type, format,
           size_bytes, mtime_ms, sha256, stores_json, agents_json, parse_status, dirty,
           updated_ms, recent_at)
         VALUES (?, 'mounted', 'synthetic-root', ?, ?, ?, ?, 'text', 1024, ?, ?, '[]', '[]', 'ready', 0, ?, ?)`,
      );
      libDb.exec("BEGIN IMMEDIATE");
      for (const row of libraryRows) {
        insFile.run(
          row.fileId,
          row.relPath,
          `/synthetic/${row.relPath}`,
          row.filename,
          row.mediaType,
          1759675200000,
          "a".repeat(64),
          1759675200000,
          row.recentAt ?? "2026-12-05T12:00:00.000Z",
        );
      }
      libDb.exec("COMMIT");

      const lib = new LibraryStorage({ libraryRoot, db: libDb, stateDir: dir, mountedRoots: [] });
      const { vaultItems, libraryItems } = recentItemMaps();
      try {
        const limit = FEATURE_BUDGET.maxVisualRows;
        const take = limit + 1;
        const libPage = (opts: Parameters<LibraryStorage["listFilesPage"]>[0]) =>
          lib.listFilesPage({
            ...opts,
            canReadLibrary: true,
            orderBy: "recent",
            includeTotal: true,
          });

        const firstStarted = Date.now();
        const v0 = queryVaultRecentRecords(stateDb, "private", { limit: take, offset: 0 });
        const l0 = libPage({ limit: take, offset: 0 });
        const firstMerged = mergeSortedRecent(
          vaultItems(v0.items),
          libraryItems(l0.files),
          take,
        );
        const firstMs = Date.now() - firstStarted;
        expect(firstMs).toBeLessThan(200);
        expect(v0.total).toBe(SCALE);
        expect(l0.total).toBe(SCALE);

        const seen = new Set<string>();
        let pushed = 0;
        let lastSeen: { id: string; sourceKind: string } | null = null;
        const push = (rows: ReadonlyArray<{ id: string; sourceKind: string }>) => {
          for (const row of rows) {
            seen.add(`${row.sourceKind}:${row.id}`);
            pushed += 1;
            lastSeen = { id: row.id, sourceKind: row.sourceKind };
          }
        };

        const firstPage = firstMerged.slice(0, limit);
        push(firstPage);
        const firstPayload = {
          initialized: true,
          vaultId: "vault-scale",
          items: firstPage,
          total: SCALE * 2,
          offset: 0,
          nextOffset: limit,
          nextCursor: "cursor",
        };
        expectHostBoundedOutput("recent@10k+10k", firstPayload, {
          strictNoUndefinedKeys: true,
        });
        expect(Check(contract.operations.recent.output, firstPayload)).toBe(true);

        let cursor = firstPage.at(-1)!;
        const started = Date.now();
        let pages = 1;
        let slowest = firstMs;
        for (let guard = 0; guard < 200; guard += 1) {
          const pageStarted = Date.now();
          const v = queryVaultRecentRecords(stateDb, "private", {
            limit: take,
            beforeAt: cursor.at,
            beforeId: cursor.id,
            beforeIdInclusive: cursor.sourceKind === "library",
          });
          const l = libPage({
            limit: take,
            beforeAt: cursor.at,
            beforeId: cursor.id,
            beforeIdInclusive: false,
          });
          const merged = mergeSortedRecent(vaultItems(v.items), libraryItems(l.files), take);
          const pageMs = Date.now() - pageStarted;
          expect(pageMs).toBeLessThan(200);
          slowest = Math.max(slowest, pageMs);
          const page = merged.slice(0, limit);
          push(page);
          pages += 1;
          if (merged.length <= limit) {
            break;
          }
          cursor = page.at(-1)!;
        }
        const totalMs = Date.now() - started;

        expect(pushed).toBe(SCALE * 2);
        expect(seen.size).toBe(SCALE * 2);
        expect(pages).toBe(100);
        expect(lastSeen).toEqual({ id: "lib-009999", sourceKind: "library" });

        // Pure offset jump to the final page uses merge-then-slice and is also bounded.
        const offsetStarted = Date.now();
        const offset = SCALE * 2 - limit;
        const fetchLimit = offset + take;
        const vStart = Date.now();
        const vo = queryVaultRecentRecords(stateDb, "private", { limit: fetchLimit, offset: 0 });
        const vMs = Date.now() - vStart;
        const lStart = Date.now();
        const lo = libPage({ limit: fetchLimit, offset: 0 });
        const lMs = Date.now() - lStart;
        const offsetMerged = mergeSortedRecent(
          vaultItems(vo.items),
          libraryItems(lo.files),
          fetchLimit,
        ).slice(offset, offset + take);
        const offsetMs = Date.now() - offsetStarted;
        // This pathological jump loads all 20k rows from both sources and merges them; on this
        // Windows CI host it measures ~250-390ms. Keyset page reads stay under the 200ms target.
        expect(offsetMs).toBeLessThan(500);
        expect(offsetMerged).toHaveLength(limit);
        expect(offsetMerged.at(-1)).toMatchObject({ id: "lib-009999", sourceKind: "library" });

        console.log(
          `recent@10k+10k: first=${firstMs}ms slowestPage=${slowest}ms ` +
            `all100Pages=${totalMs}ms offsetJump=${offsetMs}ms vaultOffset=${vMs}ms ` +
            `libraryOffset=${lMs}ms rows=${pushed}`,
        );
      } finally {
        libDb.close();
        stateDb.close();
        rmSync(dir, { recursive: true, force: true });
      }
    },
    180_000,
  );

  it(
    "answers 10k browse filters with SQL facets under 200ms and 20k anchors under 50ms",
    () => {
      const dir = mkdtempSync(path.join(tmpdir(), "sag-scale-browse-"));
      const records = buildSyntheticLoadedRecords(SCALE);
      const db = new DatabaseSync(":memory:");
      ensureStateSchema(db);
      db.exec("BEGIN IMMEDIATE");
      syncVaultBrowseIndex(db, "private", {
        historicalEligibleRecords: records,
        activeEligibleIds: new Set(records.map((record) => record.id)),
        scanIssues: [],
      });
      db.exec("COMMIT");
      try {
        const cases: Array<{ label: string; input: Record<string, unknown> }> = [
          { label: "home", input: { offset: 0, limit: 50 } },
          { label: "tail", input: { offset: 9_950, limit: 50 } },
          { label: "kind=claim", input: { kind: "claim", offset: 0, limit: 50 } },
          { label: "tag=tag-0", input: { tag: "tag-0", offset: 0, limit: 50 } },
          { label: "query=cluster17", input: { query: "cluster17", offset: 0, limit: 50 } },
          {
            label: "primitive=annotation",
            input: { primitive: "annotation", offset: 0, limit: 50 },
          },
          { label: "lifecycle=all", input: { lifecycle: "all", offset: 0, limit: 50 } },
        ];
        const timings: string[] = [];
        for (const testCase of cases) {
          const started = Date.now();
          const res = queryVaultBrowseRecords(db, "private", testCase.input, null);
          const elapsed = Date.now() - started;
          expect(elapsed, testCase.label).toBeLessThan(200);
          expect(res.total).toBeGreaterThan(0);
          const output = buildRecordsListOutput(res.records, [], {
            total: res.total,
            offset: res.offset,
            facets: { kinds: res.facets.kinds, origins: res.facets.origins },
            issues: res.issues,
          });
          expectHostBoundedOutput(`browse-${testCase.label}`, output, {
            strictNoUndefinedKeys: true,
          });
          expect(Check(contract.operations.records.output, output)).toBe(true);
          timings.push(`${testCase.label}=${elapsed}ms/${res.total}`);
        }

        const tail = queryVaultBrowseRecords(db, "private", { offset: 9_950, limit: 50 }, null);
        expect(tail.records).toHaveLength(50);
        expect(tail.nextOffset).toBeNull();

        // 10,000 records × 2 anchors = 20,000 anchor rows; batches of ≤200 must be fast.
        db.exec("BEGIN IMMEDIATE");
        const ins = db.prepare(
          `INSERT INTO evidence_anchors (
            anchor_id, partition, record_id, source_kind, source_id, path, sha256,
            start_byte, end_byte, start_line, end_line, quote, state, updated_at
          ) VALUES (?, 'private', ?, 'vault', ?, ?, ?, 0, 8, 1, 1, 'q', 'intact', ?)`,
        );
        for (const record of records) {
          for (let k = 0; k < 2; k += 1) {
            ins.run(
              `anc-${record.id}-${k}`,
              record.id,
              `artifacts/${record.id}.md`,
              `artifacts/${record.id}.md`,
              "a".repeat(64),
              "2026-12-05T00:00:00.000Z",
            );
          }
        }
        db.exec("COMMIT");

        const pageIds = records.slice(0, 200).map((record) => record.id);
        const anchorStarted = Date.now();
        const anchors = listEvidenceAnchorsByRecordIds(db, "private", pageIds);
        const anchorMs = Date.now() - anchorStarted;
        expect(anchorMs).toBeLessThan(50);
        expect(anchors).toHaveLength(400);

        const wideIds = records.slice(0, 450).map((record) => record.id);
        const wideStarted = Date.now();
        const wideAnchors = listEvidenceAnchorsByRecordIds(db, "private", wideIds);
        const wideMs = Date.now() - wideStarted;
        expect(wideAnchors).toHaveLength(900);
        expect(wideMs).toBeLessThan(50);

        console.log(
          `browse@10k: ${timings.join(" ")} anchors200=${anchorMs}ms anchors450=${wideMs}ms`,
        );
      } finally {
        db.close();
        rmSync(dir, { recursive: true, force: true });
      }
    },
    180_000,
  );
});

