import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveFeaturePrincipal } from "../src/access.js";
import { ensureDatabaseSchema, openVerifiedDatabase } from "../src/host-compat/sqlite.js";
import {
  listEvidenceAnchorsByRecordIds,
  syncVaultBrowseIndex,
} from "../src/storage/browse-store.js";
import { StorageHost } from "../src/storage/host.js";
import { STATE_SCHEMA, ensureStateSchema } from "../src/storage/state-schema.js";
import { parseMarkdownRecord } from "../src/vault/model.js";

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
