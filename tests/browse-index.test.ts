import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Check } from "typebox/value";
import { resolveFeaturePrincipal } from "../src/access.js";
import { contract } from "../src/contract.js";
import { ensureDatabaseSchema, openVerifiedDatabase } from "../src/host-compat/sqlite.js";
import {
  buildRecordsDetailOutput,
  buildRecordsListOutput,
  createMemorySagService,
  type MemorySagService,
} from "../src/service.js";
import {
  hasBrowseExpiryDue,
  listEvidenceAnchorsByRecordIds,
  queryVaultBrowseRecords,
  syncVaultBrowseIndex,
} from "../src/storage/browse-store.js";
import { StorageClient } from "../src/storage/client.js";
import { StorageHost } from "../src/storage/host.js";
import { STATE_SCHEMA, ensureStateSchema } from "../src/storage/state-schema.js";
import { parseMarkdownRecord } from "../src/vault/model.js";
import {
  buildSyntheticLoadedRecords,
  seedVaultBrowseProjection,
} from "./helpers/synthetic-scale.js";

const PARTITION = "private";

function privateAccess() {
  return resolveFeaturePrincipal({
    source: "tool",
    agentId: "main",
    audience: { kind: "owner-private" },
    write: true,
  });
}

function pageMarkdown(id: string, title: string, body: string): string {
  return [
    "---",
    "format: memory-sag-record-v1",
    `id: ${id}`,
    "revision: 1",
    "kind: page",
    "title: " + title,
    "scope:",
    "  visibility: private",
    'recorded_at: "2026-12-05T00:00:00.000Z"',
    'updated_at: "2026-12-05T00:00:00.000Z"',
    "lifecycle: active",
    "type: concept",
    "tags:",
    "  - upgrade",
    "---",
    body,
    "",
  ].join("\n");
}

function writeVaultPage(vaultDir: string, id: string, title: string, body: string): string {
  const dir = path.join(vaultDir, PARTITION, "wiki", "concepts");
  mkdirSync(dir, { recursive: true });
  const rel = `wiki/concepts/${id}.md`;
  const raw = pageMarkdown(id, title, body);
  writeFileSync(path.join(vaultDir, PARTITION, rel), raw, "utf8");
  return raw;
}

function insertAnchor(
  db: import("node:sqlite").DatabaseSync,
  recordId: string,
  suffix: string,
): void {
  db.prepare(
    `INSERT INTO evidence_anchors (
      anchor_id, partition, record_id, source_kind, source_id, path, sha256,
      start_byte, end_byte, start_line, end_line, quote, state, updated_at
    ) VALUES (?, ?, ?, 'vault', ?, ?, ?, 0, 8, 1, 1, 'q', 'intact', ?)`,
  ).run(
    `anc-${recordId}-${suffix}`,
    PARTITION,
    recordId,
    `artifacts/${recordId}.md`,
    `artifacts/${recordId}.md`,
    "a".repeat(64),
    "2026-12-05T00:00:00.000Z",
  );
}

const openDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "sag-browse-index-"));
  openDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of openDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("Vault browse projection backfill and batched anchors", () => {
  it("backfills vault_browse_index_v1 on an existing v2 store even when ftsChanged is false", async () => {
    const dir = tempDir();
    const storeDir = path.join(dir, "store");
    const stateDbPath = path.join(storeDir, "state.sqlite");
    const vaultDir = path.join(storeDir, "vault");
    mkdirSync(storeDir, { recursive: true });
    mkdirSync(vaultDir, { recursive: true });

    const raw = writeVaultPage(vaultDir, "rec-upgrade", "升级回填页面", "浏览投影升级回填正文");
    const parsed = parseMarkdownRecord(raw, "wiki/concepts/rec-upgrade.md");

    // Build a legacy v2 state.sqlite: full v2 tables, no browse projection, but
    // vault_indexed_records already matches the record so the FTS diff is empty.
    const legacy = openVerifiedDatabase(stateDbPath);
    ensureDatabaseSchema(legacy, STATE_SCHEMA);
    legacy
      .prepare(
        `INSERT INTO vault_indexed_records (
          partition, record_id, path, kind, record_type, lifecycle, source_hash, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        PARTITION,
        parsed.id,
        parsed.path,
        parsed.kind,
        parsed.type,
        parsed.lifecycle,
        parsed.hash,
        parsed.metadata.updated_at,
      );
    expect((legacy.prepare("SELECT COUNT(*) AS c FROM chunks").get() as { c: number }).c).toBe(0);
    legacy.close();

    const host = new StorageHost({
      storeKey: "default",
      vaultId: "default-1",
      storeDir,
      stateDbPath,
      vaultDir,
    });
    try {
      const access = privateAccess();
      await host.syncIndex(access);

      // Schema version is untouched; the projection is created idempotently.
      expect(
        (
          host.db
            .prepare("SELECT version FROM sag_schema WHERE store = 'state'")
            .get() as { version: number }
        ).version,
      ).toBe(2);

      const rows = host.db
        .prepare("SELECT * FROM vault_browse_index_v1 WHERE partition = ?")
        .all(PARTITION) as Array<Record<string, unknown>>;
      expect(rows).toHaveLength(1);
      const row = rows[0]!;
      expect(row.record_id).toBe("rec-upgrade");
      expect(row.title).toBe("升级回填页面");
      expect(row.kind).toBe("page");
      expect(row.record_type).toBe("concept");
      expect(row.lifecycle).toBe("active");
      expect(row.eligible_active).toBe(1);
      expect(row.revision).toBe(1);
      expect(row.hash).toBe(parsed.hash);
      expect(row.valid_from_ms).toBeNull();
      expect(row.valid_until_ms).toBeNull();
      expect(row.expires_at_ms).toBeNull();
      expect(JSON.parse(String(row.tags_json))).toEqual(["upgrade"]);
      expect(String(row.excerpt)).toContain("浏览投影升级回填正文");
      // Mirrors `VaultStorage.records`: page bodies are excluded from `query` search_text.
      expect(String(row.search_text)).toContain("升级回填页面");
      expect(String(row.search_text)).not.toContain("浏览投影升级回填正文");

      const tags = host.db
        .prepare("SELECT tag, record_id FROM vault_browse_tags_v1 WHERE partition = ?")
        .all(PARTITION) as Array<{ tag: string; record_id: string }>;
      expect(tags).toEqual([{ tag: "upgrade", record_id: "rec-upgrade" }]);

      const meta = host.db
        .prepare("SELECT issues_json FROM vault_browse_meta_v1 WHERE partition = ?")
        .get(PARTITION) as { issues_json: string } | undefined;
      expect(meta?.issues_json).toBe("[]");

      // The FTS/`chunks` path was genuinely skipped (ftsChanged === false): no chunk rows exist,
      // yet the browse projection was backfilled by the independent sync.
      expect(
        (host.db.prepare("SELECT COUNT(*) AS c FROM chunks").get() as { c: number }).c,
      ).toBe(0);

      // Incremental delete reconciles the projection and its tag rows.
      unlinkSync(path.join(vaultDir, PARTITION, "wiki/concepts/rec-upgrade.md"));
      await host.syncIndex(access);
      expect(
        (
          host.db
            .prepare("SELECT COUNT(*) AS c FROM vault_browse_index_v1 WHERE partition = ?")
            .get(PARTITION) as { c: number }
        ).c,
      ).toBe(0);
      expect(
        (
          host.db
            .prepare("SELECT COUNT(*) AS c FROM vault_browse_tags_v1 WHERE partition = ?")
            .get(PARTITION) as { c: number }
        ).c,
      ).toBe(0);
    } finally {
      await host.close();
    }
  }, 30_000);

  it("backfills a non-null valid_from_ms for a legacy claim on upgrade", async () => {
    const dir = tempDir();
    const storeDir = path.join(dir, "store");
    const stateDbPath = path.join(storeDir, "state.sqlite");
    const vaultDir = path.join(storeDir, "vault");
    mkdirSync(storeDir, { recursive: true });
    mkdirSync(vaultDir, { recursive: true });

    const sha = writeArtifact(vaultDir);
    const validFrom = "2020-01-01T00:00:00.000Z";
    writeRecordFile(
      vaultDir,
      "claims/c-legacy.md",
      claimFrontmatter("c-legacy", { sha, validFrom }),
      "legacy claim body",
    );
    const parsed = parseMarkdownRecord(
      readFileSync(path.join(vaultDir, PARTITION, "claims/c-legacy.md"), "utf8"),
      "claims/c-legacy.md",
    );

    // Legacy v2 store: the FTS diff is empty, so only the independent browse sync can
    // materialize the projection row (and therefore its temporal columns).
    const legacy = openVerifiedDatabase(stateDbPath);
    ensureDatabaseSchema(legacy, STATE_SCHEMA);
    legacy
      .prepare(
        `INSERT INTO vault_indexed_records (
          partition, record_id, path, kind, record_type, lifecycle, source_hash, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        PARTITION,
        parsed.id,
        parsed.path,
        parsed.kind,
        parsed.type,
        parsed.lifecycle,
        parsed.hash,
        parsed.metadata.updated_at,
      );
    legacy.close();

    const host = new StorageHost({
      storeKey: "default",
      vaultId: "default-1",
      storeDir,
      stateDbPath,
      vaultDir,
    });
    try {
      const access = privateAccess();
      await host.syncIndex(access);
      const rows = host.db
        .prepare("SELECT * FROM vault_browse_index_v1 WHERE partition = ?")
        .all(PARTITION) as Array<Record<string, unknown>>;
      expect(rows).toHaveLength(1);
      expect(rows[0]!.record_id).toBe("c-legacy");
      expect(rows[0]!.valid_from_ms).toBe(Date.parse(validFrom));
      // A past valid_from is inside the window at sync time, so the record is active-eligible.
      expect(rows[0]!.eligible_active).toBe(1);
      expect(rows[0]!.valid_until_ms).toBeNull();
      expect(rows[0]!.expires_at_ms).toBeNull();
    } finally {
      await host.close();
    }
  }, 30_000);

  it("returns no rows for an empty recordIds batch and never issues a query", () => {
    let prepared = false;
    const fakeDb = {
      prepare() {
        prepared = true;
        throw new Error("must not query for an empty recordIds batch");
      },
    } as unknown as import("node:sqlite").DatabaseSync;
    expect(listEvidenceAnchorsByRecordIds(fakeDb, PARTITION, [])).toEqual([]);
    expect(prepared).toBe(false);
  });

  it("batches recordIds by 200, preserves ordering, and matches a full-partition scan", async () => {
    const dir = tempDir();
    const storeDir = path.join(dir, "store");
    const stateDbPath = path.join(storeDir, "state.sqlite");
    const vaultDir = path.join(storeDir, "vault");
    mkdirSync(storeDir, { recursive: true });
    mkdirSync(vaultDir, { recursive: true });

    const host = new StorageHost({
      storeKey: "default",
      vaultId: "default-1",
      storeDir,
      stateDbPath,
      vaultDir,
    });
    try {
      const db = host.db;
      for (let i = 0; i < 450; i += 1) {
        const recordId = `rec-${String(i).padStart(4, "0")}`;
        insertAnchor(db, recordId, "a");
        insertAnchor(db, recordId, "b");
      }

      const ids = Array.from({ length: 150 }, (_, i) => `rec-${String(i).padStart(4, "0")}`);
      const oneBatch = listEvidenceAnchorsByRecordIds(db, PARTITION, ids);
      expect(oneBatch).toHaveLength(300);

      const allIds = Array.from({ length: 450 }, (_, i) => `rec-${String(i).padStart(4, "0")}`);
      const batched = listEvidenceAnchorsByRecordIds(db, PARTITION, allIds);
      expect(batched).toHaveLength(900);
      const recordOrder = batched.map((row) => row.recordId);
      expect(recordOrder).toEqual([...recordOrder].sort());
      expect(new Set(recordOrder).size).toBe(450);

      const access = privateAccess();
      const full = host.listEvidenceAnchors(access);
      expect(full).toHaveLength(900);
      expect(batched).toEqual(full);
    } finally {
      await host.close();
    }
  }, 20_000);

  it("routes host.listEvidenceAnchors recordIds through a bounded IN query, not a full scan", async () => {
    const dir = tempDir();
    const storeDir = path.join(dir, "store");
    const stateDbPath = path.join(storeDir, "state.sqlite");
    const vaultDir = path.join(storeDir, "vault");
    mkdirSync(storeDir, { recursive: true });
    mkdirSync(vaultDir, { recursive: true });

    const host = new StorageHost({
      storeKey: "default",
      vaultId: "default-1",
      storeDir,
      stateDbPath,
      vaultDir,
    });
    try {
      for (let i = 0; i < 5; i += 1) {
        insertAnchor(host.db, `rec-${i}`, "a");
      }
      const access = privateAccess();

      // Empty batch short-circuits to [] even though a full scan would return rows.
      expect(host.listEvidenceAnchors(access, { recordIds: [] })).toEqual([]);
      expect(host.listEvidenceAnchors(access)).toHaveLength(5);

      const pageIds = ["rec-1", "rec-3"];
      const prepareSpy = vi.spyOn(host.db, "prepare");
      const rows = host.listEvidenceAnchors(access, { recordIds: pageIds });
      const sqlStatements = prepareSpy.mock.calls.map((call) => String(call[0]));
      prepareSpy.mockRestore();

      expect(rows.map((row) => row.recordId)).toEqual(["rec-1", "rec-3"]);
      expect(sqlStatements.some((sql) => sql.includes("record_id IN"))).toBe(true);
      expect(
        sqlStatements.some((sql) =>
          sql.replace(/\s+/g, " ").includes("FROM evidence_anchors WHERE partition = ? ORDER BY"),
        ),
      ).toBe(false);
    } finally {
      await host.close();
    }
  }, 20_000);

  it("keeps syncVaultBrowseIndex diffing stable across repeated calls", () => {
    const db = openVerifiedDatabase(path.join(tempDir(), "state.sqlite"));
    try {
      ensureStateSchema(db);
      const raw = pageMarkdown("rec-stable", "稳定页面", "重复同步正文");
      const record = parseMarkdownRecord(raw, "wiki/concepts/rec-stable.md");
      const params = {
        historicalEligibleRecords: [record],
        activeEligibleIds: new Set([record.id]),
        scanIssues: [],
      };
      syncVaultBrowseIndex(db, PARTITION, params);
      syncVaultBrowseIndex(db, PARTITION, params);
      const rows = db
        .prepare("SELECT COUNT(*) AS c FROM vault_browse_index_v1 WHERE partition = ?")
        .get(PARTITION) as { c: number };
      expect(rows.c).toBe(1);
      const tags = db
        .prepare("SELECT COUNT(*) AS c FROM vault_browse_tags_v1 WHERE partition = ?")
        .get(PARTITION) as { c: number };
      expect(tags.c).toBe(1);
    } finally {
      db.close();
    }
  });
});

// ===========================================================================
// Freshness triggers: partition dir stamp, temporal expiry, valid_from activation
// ===========================================================================

describe("browse projection freshness triggers", () => {
  it("reflects externally written and deleted files through the partition directory stamp", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-05T00:00:00.000Z"));
      const dir = tempDir();
      const storeDir = path.join(dir, "store");
      const stateDbPath = path.join(storeDir, "state.sqlite");
      const vaultDir = path.join(storeDir, "vault");
      mkdirSync(storeDir, { recursive: true });
      mkdirSync(vaultDir, { recursive: true });
      const sha = writeArtifact(vaultDir);
      writeRecordFile(
        vaultDir,
        "claims/c-one.md",
        claimFrontmatter("c-one", { sha, tags: ["alpha"] }),
        "one body",
      );

      const host = new StorageHost({
        storeKey: "default",
        vaultId: "default-1",
        storeDir,
        stateDbPath,
        vaultDir,
      });
      try {
        const access = privateAccess();
        await host.syncIndex(access);
        expect((await host.browseRecords(access, { offset: 0, limit: 50 })).total).toBe(1);

        // No host.syncIndex: only the changed partition directory stamp can pull the new
        // file into the projection. Timers are faked so the 150ms live-watch debounce cannot
        // be what marks the partition dirty.
        writeRecordFile(
          vaultDir,
          "claims/c-two.md",
          claimFrontmatter("c-two", { sha, tags: ["beta"] }),
          "two body",
        );
        const afterAdd = await host.browseRecords(access, { offset: 0, limit: 50 });
        expect(afterAdd.total).toBe(2);
        expect(afterAdd.records.map((r) => r.id).sort()).toEqual(["c-one", "c-two"]);

        unlinkSync(path.join(vaultDir, PARTITION, "claims/c-one.md"));
        const afterDelete = await host.browseRecords(access, { offset: 0, limit: 50 });
        expect(afterDelete.total).toBe(1);
        expect(afterDelete.records.map((r) => r.id)).toEqual(["c-two"]);
      } finally {
        await host.close();
      }
    } finally {
      vi.useRealTimers();
    }
  }, 30_000);

  it("recomputes the projection when an active record expires, pruning dependents", async () => {
    const t0 = new Date("2026-12-05T00:00:00.000Z").getTime();
    vi.useFakeTimers();
    try {
      vi.setSystemTime(t0);
      const dir = tempDir();
      const storeDir = path.join(dir, "store");
      const stateDbPath = path.join(storeDir, "state.sqlite");
      const vaultDir = path.join(storeDir, "vault");
      mkdirSync(storeDir, { recursive: true });
      mkdirSync(vaultDir, { recursive: true });
      const sha = writeArtifact(vaultDir);
      const expiresAt = new Date(t0 + 60_000).toISOString();
      writeRecordFile(
        vaultDir,
        "claims/c-target.md",
        claimFrontmatter("c-target", { sha, tags: ["alpha"], expiresAt }),
        "target body",
      );
      writeRecordFile(
        vaultDir,
        "claims/c-dep.md",
        claimFrontmatter("c-dep", { sha, tags: ["alpha"], dependencies: ["c-target"] }),
        "dependent body",
      );

      const host = new StorageHost({
        storeKey: "default",
        vaultId: "default-1",
        storeDir,
        stateDbPath,
        vaultDir,
      });
      try {
        const access = privateAccess();
        await host.syncIndex(access);
        expect((await host.browseRecords(access, { offset: 0, limit: 50 })).total).toBe(2);

        vi.setSystemTime(t0 + 120_000);
        // `c-target`'s expiry alone is hidden by the pool temporal filter; `c-dep` only
        // disappears after `hasBrowseExpiryDue` forces the rebuild + transitive pruning.
        const after = await host.browseRecords(access, { offset: 0, limit: 50 });
        expect(after.total).toBe(0);
        expect(after.records).toHaveLength(0);
        const recent = await host.listRecentRecords(access, { offset: 0, limit: 50 });
        expect(recent.total).toBe(0);
        expect(recent.items).toHaveLength(0);
      } finally {
        await host.close();
      }
    } finally {
      vi.useRealTimers();
    }
  }, 30_000);

  it("activates a future valid_from record once its window opens instead of returning total 0", async () => {
    const t0 = new Date("2026-12-05T00:00:00.000Z").getTime();
    vi.useFakeTimers();
    try {
      vi.setSystemTime(t0);
      const dir = tempDir();
      const storeDir = path.join(dir, "store");
      const stateDbPath = path.join(storeDir, "state.sqlite");
      const vaultDir = path.join(storeDir, "vault");
      mkdirSync(storeDir, { recursive: true });
      mkdirSync(vaultDir, { recursive: true });
      const sha = writeArtifact(vaultDir);
      const validFrom = new Date(t0 + 60_000).toISOString();
      writeRecordFile(
        vaultDir,
        "claims/c-future.md",
        claimFrontmatter("c-future", { sha, tags: ["alpha"], validFrom }),
        "future body",
      );

      const host = new StorageHost({
        storeKey: "default",
        vaultId: "default-1",
        storeDir,
        stateDbPath,
        vaultDir,
      });
      try {
        const access = privateAccess();
        await host.syncIndex(access);
        // Before valid_from the record is historical-eligible only (`eligible_active = 0`).
        expect((await host.browseRecords(access, { offset: 0, limit: 50 })).total).toBe(0);
        expect((await host.listRecentRecords(access, { offset: 0, limit: 50 })).total).toBe(0);

        vi.setSystemTime(t0 + 120_000);
        // B1: without the `valid_from_ms` activation branch the projection never resyncs and
        // both surfaces stay at total 0 forever.
        const after = await host.browseRecords(access, { offset: 0, limit: 50 });
        expect(after.total).toBe(1);
        expect(after.records.map((r) => r.id)).toEqual(["c-future"]);
        const recent = await host.listRecentRecords(access, { offset: 0, limit: 50 });
        expect(recent.total).toBe(1);
        expect(recent.items.map((item) => item.id)).toEqual(["c-future"]);
      } finally {
        await host.close();
      }
    } finally {
      vi.useRealTimers();
    }
  }, 30_000);

  it("keeps hasBrowseExpiryDue bounded on a 10k-row projection", () => {
    const dir = tempDir();
    const stateDbPath = path.join(dir, "state.sqlite");
    const records = buildSyntheticLoadedRecords(10_000);
    seedVaultBrowseProjection(stateDbPath, PARTITION, records);

    const db = openVerifiedDatabase(stateDbPath);
    try {
      ensureStateSchema(db);
      const now = Date.now();
      const iterations = 200;
      const start = performance.now();
      for (let i = 0; i < iterations; i += 1) {
        expect(hasBrowseExpiryDue(db, PARTITION, now)).toBe(false);
      }
      const elapsedMs = performance.now() - start;
      console.log(
        `hasBrowseExpiryDue@10k x${iterations}: ${elapsedMs.toFixed(2)}ms ` +
          `(${(elapsedMs / iterations).toFixed(3)}ms/call)`,
      );
      // Guards the hot path: a full 10k scan per read would blow well past this.
      expect(elapsedMs / iterations).toBeLessThan(5);
    } finally {
      db.close();
    }
  }, 60_000);
});

// ===========================================================================
// O-7: SQL Browse parity with VaultStorage.records, 1200-row boundary, anchors
// ===========================================================================

const ARTIFACT_BODY = "synthetic evidence source\n";

function writeRecordFile(
  vaultDir: string,
  relPath: string,
  frontmatter: string[],
  body: string,
): void {
  const abs = path.join(vaultDir, PARTITION, relPath);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, ["---", ...frontmatter, "---", body, ""].join("\n"), "utf8");
}

function writeArtifact(vaultDir: string): string {
  const abs = path.join(vaultDir, PARTITION, "artifacts", "source.md");
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, ARTIFACT_BODY, "utf8");
  return createHash("sha256").update(ARTIFACT_BODY).digest("hex");
}

function commonFrontmatter(id: string, kind: string, title: string, lifecycle = "active"): string[] {
  return [
    "format: memory-sag-record-v1",
    `id: ${id}`,
    "revision: 1",
    `kind: ${kind}`,
    `title: "${title}"`,
    "scope:",
    "  visibility: private",
    'recorded_at: "2026-12-05T00:00:00.000Z"',
    'updated_at: "2026-12-05T00:00:00.000Z"',
    `lifecycle: ${lifecycle}`,
  ];
}

function claimFrontmatter(
  id: string,
  options: {
    claimKind?: string;
    origin?: string;
    lifecycle?: string;
    supersededBy?: string;
    expiresAt?: string;
    validFrom?: string;
    dependencies?: string[];
    tags?: string[];
    aliases?: string[];
    sha: string;
  },
): string[] {
  return [
    ...commonFrontmatter(id, "claim", `Claim ${id}`, options.lifecycle ?? "active"),
    "type: fact",
    `claim_kind: ${options.claimKind ?? "fact"}`,
    `assertion_origin: ${options.origin ?? "source"}`,
    "attribution: synthetic",
    ...(options.supersededBy ? [`superseded_by: ${options.supersededBy}`] : []),
    ...(options.validFrom ? [`valid_from: "${options.validFrom}"`] : []),
    ...(options.dependencies?.length
      ? ["dependencies:", ...options.dependencies.map((d) => `  - ${d}`)]
      : []),
    ...(options.expiresAt ? [`expires_at: "${options.expiresAt}"`] : []),
    ...(options.tags?.length ? ["tags:", ...options.tags.map((t) => `  - ${t}`)] : []),
    ...(options.aliases?.length ? ["aliases:", ...options.aliases.map((a) => `  - ${a}`)] : []),
    "evidence:",
    "  - path: artifacts/source.md",
    `    sha256: ${options.sha}`,
  ];
}

async function buildMixedVault(): Promise<{
  host: StorageHost;
  access: ReturnType<typeof privateAccess>;
}> {
  const dir = tempDir();
  const storeDir = path.join(dir, "store");
  const stateDbPath = path.join(storeDir, "state.sqlite");
  const vaultDir = path.join(storeDir, "vault");
  mkdirSync(storeDir, { recursive: true });
  mkdirSync(vaultDir, { recursive: true });
  const sha = writeArtifact(vaultDir);

  writeRecordFile(
    vaultDir,
    "people/p-person.md",
    [
      ...commonFrontmatter("p-person", "page", "Person Alpha"),
      "type: person",
      "tags:",
      "  - alpha",
      "aliases:",
      "  - alias-person",
    ],
    "bodyperson sharedtopic",
  );
  writeRecordFile(
    vaultDir,
    "wiki/concepts/p-concept.md",
    [
      ...commonFrontmatter("p-concept", "page", "Concept Beta"),
      "type: concept",
      "merged_from:",
      "  - id: p-merged",
      "    request_id: 123e4567-e89b-12d3-a456-426614174000",
      '    at: "2026-12-05T00:00:00.000Z"',
      "    added:",
      "      aliases: []",
      "      tags: []",
      "      fields: []",
      "      evidence: []",
      "tags:",
      "  - alpha",
      "  - beta",
    ],
    "bodyconcept needle shared",
  );
  writeRecordFile(
    vaultDir,
    "atoms/p-atom.md",
    [...commonFrontmatter("p-atom", "page", "Atom"), "type: atom", "tags:", "  - beta"],
    "bodyatom",
  );
  writeRecordFile(
    vaultDir,
    "media/p-media.md",
    [...commonFrontmatter("p-media", "page", "Media"), "type: media", "tags:", "  - alpha"],
    "bodymedia",
  );
  writeRecordFile(
    vaultDir,
    "wiki/concepts/p-merged.md",
    [
      ...commonFrontmatter("p-merged", "page", "Merged Page", "merged"),
      "type: concept",
      "merged_into: p-concept",
    ],
    "mergedbody",
  );

  writeRecordFile(
    vaultDir,
    "claims/c-fact.md",
    claimFrontmatter("c-fact", { tags: ["alpha"], aliases: ["alias-fact"], sha }),
    "claimbody needle",
  );
  writeRecordFile(
    vaultDir,
    "claims/c-pref.md",
    claimFrontmatter("c-pref", { claimKind: "preference", origin: "user_belief", tags: ["beta"], sha }),
    "prefbody",
  );
  writeRecordFile(
    vaultDir,
    "claims/c-decision.md",
    claimFrontmatter("c-decision", {
      claimKind: "decision",
      origin: "agent_inference",
      tags: ["alpha"],
      sha,
    }),
    "decisionbody",
  );
  writeRecordFile(
    vaultDir,
    "claims/c-valid.md",
    claimFrontmatter("c-valid", {
      tags: ["gamma"],
      validFrom: "2020-01-01T00:00:00.000Z",
      sha,
    }),
    "validbody",
  );
  writeRecordFile(
    vaultDir,
    "claims/c-old.md",
    claimFrontmatter("c-old", { lifecycle: "superseded", supersededBy: "c-fact", sha }),
    "oldbody",
  );
  writeRecordFile(
    vaultDir,
    "claims/c-expired.md",
    claimFrontmatter("c-expired", { expiresAt: "2000-01-01T00:00:00.000Z", sha }),
    "expiredbody",
  );
  writeRecordFile(
    vaultDir,
    "claims/c-withdrawn.md",
    claimFrontmatter("c-withdrawn", { lifecycle: "withdrawn", sha }),
    "withdrawnbody",
  );
  writeRecordFile(
    vaultDir,
    "relationships/r-rel.md",
    [
      ...commonFrontmatter("r-rel", "relationship", "Rel"),
      "label: relates_to",
      "from: p-person",
      "to: p-concept",
      "attribution: synthetic",
      "evidence:",
      "  - path: artifacts/source.md",
      `    sha256: ${sha}`,
    ],
    "relbody",
  );

  const host = new StorageHost({
    storeKey: "default",
    vaultId: "default-1",
    storeDir,
    stateDbPath,
    vaultDir,
  });
  const access = privateAccess();
  await host.syncIndex(access);
  return { host, access };
}

describe("browse projection parity with VaultStorage.records", () => {
  it("matches records, totals, offsets, facets, and issues across the filter matrix", async () => {
    const { host, access } = await buildMixedVault();
    try {
      const queries: Array<Record<string, unknown>> = [
        {},
        { lifecycle: "all" },
        { historical: true },
        { kind: "claim" },
        { kind: "page" },
        { kind: "relationship" },
        { type: "concept-stub" },
        { type: "person" },
        { tag: "alpha" },
        { tag: "beta" },
        { query: "needle" },
        { query: "bodyconcept" },
        { query: "alias-fact" },
        { assertionOrigin: "source" },
        { assertionOrigin: "unknown" },
        { kind: "claim", type: "fact" },
        { lifecycle: "all", kind: "claim" },
        { offset: 1, limit: 2 },
        { lifecycle: "all", tag: "alpha", query: "needle" },
      ];

      for (const query of queries) {
        const input = {
          ...query,
          offset: (query.offset as number) ?? 0,
          limit: (query.limit as number) ?? 1000,
        };
        const vaultRes = await host.vault.records(access, input);
        const browseRes = await host.browseRecords(access, input);
        const expected = buildRecordsListOutput(vaultRes.records, [], {
          total: vaultRes.total,
          offset: vaultRes.offset,
          facets: vaultRes.facets,
          issues: vaultRes.issues,
        });
        const actual = buildRecordsListOutput(browseRes.records, [], {
          total: browseRes.total,
          offset: browseRes.offset,
          facets: { kinds: browseRes.facets.kinds, origins: browseRes.facets.origins },
          issues: browseRes.issues,
        });
        expect(actual, JSON.stringify(query)).toEqual(expected);
        if (query.limit === 2) {
          // The `{ offset: 1, limit: 2 }` matrix entry must actually truncate the page and
          // surface a non-null continuation, not be overridden to `limit: 1000`.
          expect(actual.records).toHaveLength(2);
          expect(actual.offset).toBe(1);
          expect(actual.nextOffset).toBe(3);
        }
      }
    } finally {
      await host.close();
    }
  }, 60_000);

  it("keeps primitive facets and the primitive filter consistent with record kinds", async () => {
    const { host, access } = await buildMixedVault();
    try {
      const all = await host.browseRecords(access, { offset: 0, limit: 1000 });
      // page `atom` → annotation; person → entity; media → media; concept pages → concept;
      // claims → annotation; relationships → concept.
      expect(all.facets.primitives.annotation).toBe(5);
      expect(all.facets.primitives.entity).toBe(1);
      expect(all.facets.primitives.media).toBe(1);
      expect(all.facets.primitives.concept).toBe(2);
      expect(
        Object.values(all.facets.primitives).reduce((sum, n) => sum + n, 0),
      ).toBe(all.total);

      const annotations = await host.browseRecords(access, {
        primitive: "annotation",
        offset: 0,
        limit: 1000,
      });
      expect(annotations.total).toBe(5);
      expect(
        annotations.records.every((r) => r.kind === "claim" || r.type === "atom"),
      ).toBe(true);

      const entities = await host.browseRecords(access, {
        primitive: "entity",
        offset: 0,
        limit: 1000,
      });
      // `person` maps to entity; every other page/claim maps elsewhere.
      expect(entities.total).toBe(1);
      expect(entities.records[0]!.id).toBe("p-person");
    } finally {
      await host.close();
    }
  }, 60_000);

  it("round-trips merged_from and a passed valid_from through the browse projection", async () => {
    const { host, access } = await buildMixedVault();
    try {
      const res = await host.browseRecords(access, { offset: 0, limit: 1000 });
      // `c-valid` carries a past `valid_from`, so it stays in the active pool and the parity
      // matrix above exercises the non-null `valid_from_ms` temporal path.
      expect(res.records.some((r) => r.id === "c-valid")).toBe(true);

      const conceptPage = res.records.find((r) => r.id === "p-concept");
      expect(conceptPage).toBeDefined();
      expect(conceptPage!.metadata.merged_from).toEqual([
        expect.objectContaining({ id: "p-merged" }),
      ]);

      const output = buildRecordsListOutput([conceptPage!], [], {
        total: 1,
        offset: 0,
        facets: { kinds: {}, origins: {} },
        issues: [],
      });
      expect(output.records[0]!.mergedFrom).toEqual(["p-merged"]);
    } finally {
      await host.close();
    }
  }, 60_000);

  it("pages past the old 1000-row boundary without dropping records", () => {
    const dir = tempDir();
    const stateDbPath = path.join(dir, "state.sqlite");
    const records = buildSyntheticLoadedRecords(1200);
    seedVaultBrowseProjection(stateDbPath, PARTITION, records);

    const db = openVerifiedDatabase(stateDbPath);
    try {
      ensureStateSchema(db);
      const expected = [...records].sort((a, b) =>
        b.metadata.updated_at < a.metadata.updated_at
          ? -1
          : b.metadata.updated_at > a.metadata.updated_at
            ? 1
            : a.id < b.id
              ? -1
              : a.id > b.id
                ? 1
                : 0,
      );
      const res = queryVaultBrowseRecords(db, PARTITION, { offset: 1150, limit: 50 }, null);
      expect(res.total).toBe(1200);
      expect(res.records).toHaveLength(50);
      expect(res.records.map((r) => r.id)).toEqual(expected.slice(1150, 1200).map((r) => r.id));
      expect(res.nextOffset).toBeNull();

      const annotationCount = expected.filter((r) => r.kind === "claim").length;
      expect(res.facets.primitives.annotation).toBe(annotationCount);
      expect(res.facets.kinds.fact).toBe(annotationCount);
      expect(res.facets.origins.agent_inference).toBe(annotationCount);

      const annotations = queryVaultBrowseRecords(
        db,
        PARTITION,
        { primitive: "annotation", offset: 0, limit: 5 },
        null,
      );
      expect(annotations.total).toBe(annotationCount);
      expect(annotations.records.every((r) => r.kind === "claim")).toBe(true);
    } finally {
      db.close();
    }
  }, 60_000);
});

// ===========================================================================
// O-7: service-level per-page `{ recordIds }` anchor batching
// ===========================================================================

type ServiceCtx = Parameters<MemorySagService["handlers"]["status"]>[1];

function makeBrowseService(stateDir: string): MemorySagService {
  return createMemorySagService({
    id: "memory-sag",
    pluginConfig: { operatorRead: true, writesEnabled: true, scoring: { provider: "bm25-only" } },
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

function browseToolContext(workspaceDir: string): ServiceCtx {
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
  } as ServiceCtx;
}

describe("records and records_detail batch their anchor lookups", () => {
  it("passes only the current page recordIds, never a full-partition scan", async () => {
    const dir = tempDir();
    const stateDir = path.join(dir, "state");
    const workspaceDir = path.join(dir, "workspace");
    mkdirSync(stateDir, { recursive: true });
    mkdirSync(workspaceDir, { recursive: true });
    const service = makeBrowseService(stateDir);
    try {
      const tool = browseToolContext(workspaceDir);
      const handlers = service.handlers as unknown as Record<
        string,
        (i: unknown, c: ServiceCtx) => Promise<any>
      >;
      await handlers.save_page!(
        { requestId: randomUUID(), type: "concept", title: "Bootstrap", body: "bootstrap" },
        tool,
      );
      const status = await handlers.status!(
        {},
        {
          source: "session-action",
          action: { client: { scopes: ["operator.admin"] } },
        } as ServiceCtx,
      );
      const vaultDir = path.join(stateDir, "memory-sag", "stores", status.vaultId, "vault");
      const sha = writeArtifact(vaultDir);
      for (let i = 0; i < 5; i += 1) {
        writeRecordFile(
          vaultDir,
          `claims/page-${i}.md`,
          claimFrontmatter(`page-${i}`, { tags: ["alpha"], sha }),
          `claim body ${i}`,
        );
      }

      const calls: Array<{ recordIds?: readonly string[] } | undefined> = [];
      const spy = vi
        .spyOn(StorageClient.prototype, "listEvidenceAnchors")
        .mockImplementation(async function (this: StorageClient, _access, opts) {
          calls.push(opts);
          return [];
        });
      try {
        const records = await handlers.records!({ limit: 3, offset: 0 }, tool);
        expect(Check(contract.operations.records.output, records)).toBe(true);
        const detail = await handlers.records_detail!({ limit: 3, offset: 0 }, tool);
        expect(Check(contract.operations.records_detail.output, detail)).toBe(true);
      } finally {
        spy.mockRestore();
      }

      expect(calls.length).toBeGreaterThanOrEqual(2);
      for (const opts of calls) {
        expect(opts).toBeDefined();
        expect(Array.isArray(opts!.recordIds)).toBe(true);
        expect(opts!.recordIds!.length).toBeGreaterThan(0);
        expect(opts!.recordIds!.length).toBeLessThanOrEqual(3);
      }
    } finally {
      await service.dispose();
    }
  }, 60_000);
});
