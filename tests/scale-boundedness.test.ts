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
import { fitExploreToBudget } from "../src/explore/budget.js";
import {
  queryVaultExploreExpand,
  queryVaultExploreOverview,
  reconcileVaultExploreGraph,
} from "../src/explore/store.js";
import {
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

          const clusters = fitExploreToBudget(
            buildExploreClusterPayload(
              "vault",
              [{ sourceKind: "vault", overview }],
              {
                offset: 0,
                limit: FEATURE_BUDGET.maxExploreNodes,
                maxEdges: FEATURE_BUDGET.maxExploreEdges,
              },
            ),
          );
          expectHostBoundedOutput(`explore-clusters@${scale}`, clusters, {
            strictNoUndefinedKeys: true,
          });
          expect(Check(contract.operations.explore.output, clusters)).toBe(true);
          expect(clusters.nodes.length).toBeGreaterThan(0);
          expect(clusters.nodes.length).toBeLessThanOrEqual(FEATURE_BUDGET.maxExploreNodes);
          expect(clusters.edges.length).toBeLessThanOrEqual(FEATURE_BUDGET.maxExploreEdges);
          expect(clusters.level).toBe("clusters");
          expect(clusters.totalRecords).toBe(scale);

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
