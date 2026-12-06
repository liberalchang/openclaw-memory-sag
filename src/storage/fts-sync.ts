import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { markVaultExploreDirty } from "../explore/store.js";
import { runImmediateTx } from "../host-compat/sqlite.js";
import { buildStructuredChunks } from "../text/chunker.js";
import { buildExploreSummary, tokenizeForIndex } from "../text/tokenizer.js";
import type { LoadedRecord, VaultEvidence } from "../vault/model.js";
import type { ScanIssue } from "../vault/scanner.js";
import { syncVaultBrowseIndex } from "./browse-store.js";
import { deleteFtsRowsByRowIds } from "./fts-utils.js";
import { ensureVaultPartitionFts, stripDiacritics } from "./state-schema.js";

type PreparedChunk = {
  chunkId: string;
  title: string;
  aliases: string;
  heading: string;
  startLine: number;
  endLine: number;
  spansJson: string;
  titleTok: string;
  aliasesTok: string;
  headingTok: string;
  bodyTok: string;
};

type PreparedRecordIndex = {
  record: LoadedRecord;
  updatedMs: number;
  chunks: PreparedChunk[];
  exploreJson: string;
};

type PreparedHistoryEntry = {
  entryId: string;
  record: LoadedRecord;
  supersededBy: string | null;
  updatedMs: number;
  titleTok: string;
  aliasesTok: string;
  headingTok: string;
  bodyTok: string;
};

function computeAnchorId(
  partition: string,
  recordId: string,
  sourceKind: "vault" | "library",
  sourceId: string,
  ev: VaultEvidence,
  startLine: number,
  endLine: number,
  dupIndex: number,
): string {
  const key = [
    partition,
    recordId,
    sourceKind,
    sourceId,
    ev.path,
    ev.sha256,
    String(startLine),
    String(endLine),
    ev.quote ?? "",
    String(dupIndex),
  ].join("|");
  return createHash("sha256").update(key, "utf8").digest("hex").slice(0, 32);
}

/**
 * Sync `evidence_anchors` for active eligible records in `partition` without touching
 * Vault Markdown files or Git history, preserving existing relocation states on unchanged anchors.
 */
export function syncPartitionEvidenceAnchors(
  db: DatabaseSync,
  partition: string,
  eligibleRecords: readonly LoadedRecord[],
): void {
  const now = new Date().toISOString();
  const existingRows = db
    .prepare("SELECT anchor_id FROM evidence_anchors WHERE partition = ?")
    .all(partition) as Array<{ anchor_id: string }>;
  const existingIds = new Set(existingRows.map((r) => String(r.anchor_id)));
  const activeIds = new Set<string>();

  const upsert = db.prepare(
    `INSERT INTO evidence_anchors (
      anchor_id, partition, record_id, source_kind, source_id, path, sha256,
      start_byte, end_byte, start_line, end_line, quote, state, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'intact', ?)
    ON CONFLICT(anchor_id) DO UPDATE SET
      record_id = excluded.record_id,
      path = excluded.path,
      updated_at = excluded.updated_at`,
  );

  for (const record of eligibleRecords) {
    if (record.lifecycle !== "active") {
      continue;
    }
    const evidenceList = record.metadata.evidence ?? [];
    const seenCounts = new Map<string, number>();

    for (const ev of evidenceList) {
      const sourceKind: "vault" | "library" =
        (ev.sourceKind ?? ev.source_kind) === "library" ? "library" : "vault";
      const sourceId =
        sourceKind === "library"
          ? (ev.fileId ?? ev.file_id ?? ev.source ?? ev.path)
          : ev.path;
      const startLine = ev.startLine ?? ev.start_line ?? 1;
      const endLine = ev.endLine ?? ev.end_line ?? startLine;
      const startByte = ev.startByte ?? ev.start_byte ?? 0;
      const endByte = ev.endByte ?? ev.end_byte ?? startByte;
      const quote = ev.quote ?? "";

      const baseSig = `${record.id}|${sourceKind}|${sourceId}|${ev.path}|${ev.sha256}|${startLine}|${endLine}|${quote}`;
      const dupIndex = seenCounts.get(baseSig) ?? 0;
      seenCounts.set(baseSig, dupIndex + 1);

      const anchorId = computeAnchorId(
        partition,
        record.id,
        sourceKind,
        sourceId,
        ev,
        startLine,
        endLine,
        dupIndex,
      );
      activeIds.add(anchorId);
      upsert.run(
        anchorId,
        partition,
        record.id,
        sourceKind,
        sourceId,
        ev.path,
        ev.sha256,
        startByte,
        endByte,
        startLine,
        endLine,
        quote,
        now,
      );
    }
  }

  const del = db.prepare("DELETE FROM evidence_anchors WHERE anchor_id = ?");
  for (const oldId of existingIds) {
    if (!activeIds.has(oldId)) {
      del.run(oldId);
    }
  }
}

async function prepareRecordIndex(
  partition: string,
  record: LoadedRecord,
  chunkChars?: number,
  overlapChars?: number,
): Promise<PreparedRecordIndex> {
  const aliasesStr = (record.metadata.aliases ?? []).join(" ");
  const rawChunks = buildStructuredChunks(record.body, {
    ext: ".md",
    chunkChars,
    overlapChars,
  });

  const chunksToIndex =
    rawChunks.length > 0
      ? rawChunks
      : [
          {
            ordinal: 0,
            heading: "",
            text: record.title,
            span: {
              startByte: 0,
              endByte: Buffer.byteLength(record.title, "utf8"),
              startLine: 1,
              endLine: 1,
              startColumn: 1,
              endColumn: record.title.length + 1,
            },
          },
        ];

  const titleTok = await tokenizeForIndex(record.title);
  const aliasesTok = await tokenizeForIndex(aliasesStr);
  const preparedChunks: PreparedChunk[] = [];

  for (const chunk of chunksToIndex) {
    const headingTok = await tokenizeForIndex(chunk.heading);
    const bodyTok = await tokenizeForIndex(chunk.text);
    const metaPayload = {
      ...chunk.span,
      ordinal: chunk.ordinal,
      kind: record.kind,
      type: record.type,
      tags: record.metadata.tags ?? [],
      lifecycle: record.lifecycle,
      assertionOrigin: record.metadata.assertion_origin,
      occurredAt: record.metadata.occurred_at,
      dueAt: record.metadata.due_at,
      path: record.path,
      syntheticTitleOnly: rawChunks.length === 0,
    };
    preparedChunks.push({
      chunkId: `${partition}::${record.id}::${chunk.ordinal}`,
      title: record.title,
      aliases: aliasesStr,
      heading: chunk.heading,
      startLine: chunk.span.startLine,
      endLine: chunk.span.endLine,
      spansJson: JSON.stringify(metaPayload),
      titleTok,
      aliasesTok,
      headingTok,
      bodyTok,
    });
  }

  const exploreSummary = await buildExploreSummary(
    record.title,
    chunksToIndex.map((c) => ({ heading: c.heading, text: c.text })),
  );

  return {
    record,
    updatedMs: Date.parse(record.metadata.updated_at) || Date.now(),
    chunks: preparedChunks,
    exploreJson: JSON.stringify(exploreSummary),
  };
}

type PageClaimLinkRow = {
  pageId: string;
  claimId: string;
  role: "entity" | "owner" | "source_page";
};

/**
 * Derive the active page -> active claim links that back the O-4 page graph.
 * Link roles mirror `VaultStorage.connections()`: claim `entities`, `owner`, and
 * `source_page`. Returns whether the stored rows changed; callers mark Explore dirty.
 */
export function syncVaultPageClaimGraphLinks(
  db: DatabaseSync,
  partition: string,
  activeRecords: readonly LoadedRecord[],
): boolean {
  const activePageIds = new Set(
    activeRecords
      .filter((record) => record.kind === "page" && record.lifecycle === "active")
      .map((record) => record.id),
  );

  const desired = new Map<string, PageClaimLinkRow>();
  const addLink = (
    pageId: string | undefined,
    claimId: string,
    role: PageClaimLinkRow["role"],
  ): void => {
    if (!pageId || !activePageIds.has(pageId)) return;
    desired.set(`${pageId}\u0000${claimId}\u0000${role}`, { pageId, claimId, role });
  };
  for (const record of activeRecords) {
    if (record.kind !== "claim" || record.lifecycle !== "active") continue;
    for (const entityId of record.metadata.entities ?? []) {
      addLink(entityId, record.id, "entity");
    }
    addLink(record.metadata.owner, record.id, "owner");
    addLink(record.metadata.source_page, record.id, "source_page");
  }

  const existingRows = db
    .prepare(
      "SELECT page_id, claim_id, link_role FROM vault_page_claim_links_v1 WHERE partition = ?",
    )
    .all(partition) as Array<{ page_id: string; claim_id: string; link_role: string }>;
  const unchanged =
    existingRows.length === desired.size &&
    existingRows.every((row) =>
      desired.has(`${row.page_id}\u0000${row.claim_id}\u0000${row.link_role}`),
    );

  if (unchanged) {
    return false;
  }

  db.prepare("DELETE FROM vault_page_claim_links_v1 WHERE partition = ?").run(partition);
  const insert = db.prepare(
    `INSERT INTO vault_page_claim_links_v1 (partition, page_id, claim_id, link_role)
     VALUES (?, ?, ?, ?)`,
  );
  for (const link of desired.values()) {
    insert.run(partition, link.pageId, link.claimId, link.role);
  }
  return true;
}

type ClaimRelationRow = {
  fromClaimId: string;
  toRecordId: string;
  relation: "reaffirms" | "updates" | "contradicts" | "depends_on" | "supersedes";
};

/**
 * Derive explicit active-claim relations for the O-5 ego graph from claim
 * `continuity` / `dependencies` / `supersedes`. Targets must be active records.
 * Returns whether the stored rows changed; callers mark Explore dirty.
 */
export function syncVaultClaimRelations(
  db: DatabaseSync,
  partition: string,
  activeRecords: readonly LoadedRecord[],
): boolean {
  const activeIds = new Set(
    activeRecords.filter((record) => record.lifecycle === "active").map((record) => record.id),
  );
  const desired = new Map<string, ClaimRelationRow>();
  const add = (
    fromClaimId: string,
    toRecordId: string | undefined,
    relation: ClaimRelationRow["relation"],
  ): void => {
    if (!toRecordId || toRecordId === fromClaimId || !activeIds.has(toRecordId)) return;
    desired.set(`${fromClaimId}\u0000${toRecordId}\u0000${relation}`, {
      fromClaimId,
      toRecordId,
      relation,
    });
  };
  for (const record of activeRecords) {
    if (record.kind !== "claim" || record.lifecycle !== "active") continue;
    for (const link of record.metadata.continuity ?? []) {
      add(record.id, link.id, link.relation);
    }
    for (const dependency of record.metadata.dependencies ?? []) {
      add(record.id, dependency, "depends_on");
    }
    add(record.id, record.metadata.supersedes, "supersedes");
  }

  const existingRows = db
    .prepare(
      "SELECT from_claim_id, to_record_id, relation FROM vault_claim_relations_v1 WHERE partition = ?",
    )
    .all(partition) as Array<{
    from_claim_id: string;
    to_record_id: string;
    relation: string;
  }>;
  const unchanged =
    existingRows.length === desired.size &&
    existingRows.every((row) =>
      desired.has(`${row.from_claim_id}\u0000${row.to_record_id}\u0000${row.relation}`),
    );
  if (unchanged) {
    return false;
  }

  db.prepare("DELETE FROM vault_claim_relations_v1 WHERE partition = ?").run(partition);
  const insert = db.prepare(
    `INSERT INTO vault_claim_relations_v1 (partition, from_claim_id, to_record_id, relation)
     VALUES (?, ?, ?, ?)`,
  );
  for (const relation of desired.values()) {
    insert.run(partition, relation.fromClaimId, relation.toRecordId, relation.relation);
  }
  return true;
}

/**
 * Incrementally sync a Vault partition's Contentless FTS5 (`chunk_fts_vault_<hash>`),
 * `history_fts_<hash>`, `partition_term_df`, `retrieval_vocabulary`, `explore_summaries`,
 * and `evidence_anchors` against scanned records.
 */
export async function syncVaultPartitionIndex(params: {
  db: DatabaseSync;
  partition: string;
  eligibleRecords: readonly LoadedRecord[];
  supersededRecords: readonly LoadedRecord[];
  withdrawnIds: ReadonlySet<string>;
  chunkChars?: number;
  overlapChars?: number;
  historicalEligibleRecords?: readonly LoadedRecord[];
  scanIssues?: readonly ScanIssue[];
}): Promise<{ indexedRecords: number; removedRecords: number }> {
  const { db, partition, eligibleRecords, supersededRecords, withdrawnIds } = params;
  const fts = ensureVaultPartitionFts(db, partition);

  const activeRecords = eligibleRecords.filter((r) => r.lifecycle === "active");
  const activeById = new Map(activeRecords.map((r) => [r.id, r]));

  const existingRows = db
    .prepare("SELECT record_id, source_hash FROM vault_indexed_records WHERE partition = ?")
    .all(partition) as Array<{ record_id: string; source_hash: string }>;
  const existingMap = new Map(existingRows.map((r) => [r.record_id, r.source_hash]));

  const toRemove: string[] = [];
  for (const [recordId] of existingMap) {
    const live = activeById.get(recordId);
    if (!live || live.hash !== existingMap.get(recordId)) {
      toRemove.push(recordId);
    }
  }

  const toIndex: LoadedRecord[] = [];
  for (const rec of activeRecords) {
    if (existingMap.get(rec.id) !== rec.hash) {
      toIndex.push(rec);
    }
  }

  // Prepare superseded records for history_fts_<partitionHash>
  const validSuperseded = supersededRecords.filter(
    (r) =>
      r.valid &&
      r.lifecycle === "superseded" &&
      !withdrawnIds.has(r.id) &&
      !activeById.has(r.id),
  );
  const existingHistRows = db
    .prepare("SELECT entry_id, record_id, source_hash FROM history_fts_entries WHERE partition = ?")
    .all(partition) as Array<{ entry_id: string; record_id: string; source_hash: string }>;
  const desiredHistMap = new Map(
    validSuperseded.map((r) => [`${partition}::${r.id}::${r.hash}`, r]),
  );
  const histToRemove = existingHistRows
    .filter((row) => !desiredHistMap.has(row.entry_id))
    .map((row) => row.entry_id);
  const existingHistIds = new Set(existingHistRows.map((r) => r.entry_id));
  const histToAdd = validSuperseded.filter(
    (r) => !existingHistIds.has(`${partition}::${r.id}::${r.hash}`),
  );

  // Run async tokenization & chunking BEFORE opening any SQLite write lock.
  const preparedActive: PreparedRecordIndex[] = [];
  for (const rec of toIndex) {
    preparedActive.push(
      await prepareRecordIndex(partition, rec, params.chunkChars, params.overlapChars),
    );
  }

  const preparedHistory: PreparedHistoryEntry[] = [];
  for (const rec of histToAdd) {
    const aliases = (rec.metadata.aliases ?? []).join(" ");
    preparedHistory.push({
      entryId: `${partition}::${rec.id}::${rec.hash}`,
      record: rec,
      supersededBy: rec.metadata.superseded_by ?? null,
      updatedMs: Date.parse(rec.metadata.updated_at) || Date.now(),
      titleTok: await tokenizeForIndex(rec.title),
      aliasesTok: await tokenizeForIndex(aliases),
      headingTok: "",
      bodyTok: await tokenizeForIndex(rec.body || rec.title),
    });
  }

  const ftsChanged = toRemove.length > 0 || preparedActive.length > 0;
  const histChanged = histToRemove.length > 0 || preparedHistory.length > 0;
  const historicalEligible =
    params.historicalEligibleRecords ?? [...eligibleRecords, ...supersededRecords];
  const activeEligibleIds = new Set(activeRecords.map((r) => r.id));

  runImmediateTx(db, () => {
    syncPartitionEvidenceAnchors(db, partition, activeRecords);

    if (ftsChanged) {
      const findChunkRowids = db.prepare(
        "SELECT rowid FROM chunks WHERE partition = ? AND source_id = ?",
      );
      const delChunks = db.prepare("DELETE FROM chunks WHERE partition = ? AND source_id = ?");
      const delExplore = db.prepare(
        "DELETE FROM explore_summaries WHERE partition = ? AND source_id = ?",
      );
      const delRec = db.prepare(
        "DELETE FROM vault_indexed_records WHERE partition = ? AND record_id = ?",
      );

      for (const recordId of toRemove) {
        const rowids = findChunkRowids.all(partition, recordId) as Array<{ rowid: number }>;
        deleteFtsRowsByRowIds(
          db,
          fts.chunkFts,
          rowids.map((r) => r.rowid),
        );
        delChunks.run(partition, recordId);
        delExplore.run(partition, recordId);
        delRec.run(partition, recordId);
      }

      const insChunk = db.prepare(
        `INSERT INTO chunks (
          chunk_id, partition, source_kind, source_id, title, aliases, heading,
          start_line, end_line, spans_json, source_hash, updated_ms
        ) VALUES (?, ?, 'vault', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const insFts = db.prepare(
        `INSERT INTO "${fts.chunkFts}" (rowid, title, aliases, heading, body) VALUES (?, ?, ?, ?, ?)`,
      );
      insFts.setReadBigInts(true);
      const upsertExplore = db.prepare(
        `INSERT INTO explore_summaries (partition, source_id, title, summary_json, source_hash, updated_ms)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(partition, source_id) DO UPDATE SET
           title = excluded.title,
           summary_json = excluded.summary_json,
           source_hash = excluded.source_hash,
           updated_ms = excluded.updated_ms`,
      );
      const upsertRec = db.prepare(
        `INSERT INTO vault_indexed_records (partition, record_id, path, kind, record_type, lifecycle, source_hash, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(partition, record_id) DO UPDATE SET
           path = excluded.path,
           kind = excluded.kind,
           record_type = excluded.record_type,
           lifecycle = excluded.lifecycle,
           source_hash = excluded.source_hash,
           updated_at = excluded.updated_at`,
      );

      for (const item of preparedActive) {
        for (const chunk of item.chunks) {
          const res = insChunk.run(
            chunk.chunkId,
            partition,
            item.record.id,
            chunk.title,
            chunk.aliases,
            chunk.heading,
            chunk.startLine,
            chunk.endLine,
            chunk.spansJson,
            item.record.hash,
            item.updatedMs,
          );
          insFts.run(
            Number(res.lastInsertRowid),
            chunk.titleTok,
            chunk.aliasesTok,
            chunk.headingTok,
            chunk.bodyTok,
          );
        }
        upsertExplore.run(
          partition,
          item.record.id,
          item.record.title,
          item.exploreJson,
          item.record.hash,
          item.updatedMs,
        );
        upsertRec.run(
          partition,
          item.record.id,
          item.record.path,
          item.record.kind,
          item.record.type,
          item.record.lifecycle,
          item.record.hash,
          item.record.metadata.updated_at,
        );
      }

      // Refresh per-partition DF & retrieval_vocabulary directly from fts5vocab
      db.prepare("DELETE FROM partition_term_df WHERE partition = ?").run(partition);
      db.prepare("DELETE FROM retrieval_vocabulary WHERE partition = ?").run(partition);
      const vocabRows = db
        .prepare(`SELECT term, doc FROM "${fts.chunkVocab}"`)
        .all() as Array<{ term: string; doc: number }>;
      const insDf = db.prepare(
        "INSERT INTO partition_term_df (partition, term, df) VALUES (?, ?, ?)",
      );
      const insVocab = db.prepare(
        "INSERT INTO retrieval_vocabulary (partition, term, folded_term, df) VALUES (?, ?, ?, ?)",
      );
      for (const row of vocabRows) {
        insDf.run(partition, row.term, row.doc);
        insVocab.run(partition, row.term, stripDiacritics(row.term), row.doc);
      }
      markVaultExploreDirty(db, partition);
    }

    if (histChanged) {
      const findHistRowid = db.prepare(
        "SELECT rowid FROM history_fts_entries WHERE entry_id = ?",
      );
      const delHistEntry = db.prepare("DELETE FROM history_fts_entries WHERE entry_id = ?");

      for (const entryId of histToRemove) {
        const row = findHistRowid.get(entryId) as { rowid: number } | undefined;
        if (row) {
          deleteFtsRowsByRowIds(db, fts.historyFts, [row.rowid]);
        }
        delHistEntry.run(entryId);
      }

      const insHistEntry = db.prepare(
        `INSERT INTO history_fts_entries (
          entry_id, partition, record_id, superseded_by, title, aliases, heading, body,
          path, revision, source_hash, updated_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const insHistFts = db.prepare(
        `INSERT INTO "${fts.historyFts}" (rowid, title, aliases, heading, body) VALUES (?, ?, ?, ?, ?)`,
      );
      insHistFts.setReadBigInts(true);

      for (const entry of preparedHistory) {
        const res = insHistEntry.run(
          entry.entryId,
          partition,
          entry.record.id,
          entry.supersededBy,
          entry.record.title,
          (entry.record.metadata.aliases ?? []).join(" "),
          "",
          entry.record.body || entry.record.title,
          entry.record.path,
          entry.record.revision,
          entry.record.hash,
          entry.updatedMs,
        );
        insHistFts.run(
          Number(res.lastInsertRowid),
          entry.titleTok,
          entry.aliasesTok,
          entry.headingTok,
          entry.bodyTok,
        );
      }
    }

    // Independent of `ftsChanged` and `histChanged`: an existing v2 store may already have
    // every `vault_indexed_records` row while the browse projection is still empty.
    syncVaultBrowseIndex(db, partition, {
      historicalEligibleRecords: historicalEligible,
      activeEligibleIds,
      scanIssues: params.scanIssues ?? [],
    });

    // Independent of `ftsChanged`: old v2 stores may already have every indexed row
    // while this O-4 projection is still empty.
    if (syncVaultPageClaimGraphLinks(db, partition, activeRecords)) {
      markVaultExploreDirty(db, partition);
    }

    // O-5: backfill claim relations for old stores independently of `ftsChanged`.
    if (syncVaultClaimRelations(db, partition, activeRecords)) {
      markVaultExploreDirty(db, partition);
    }
  });

  return { indexedRecords: preparedActive.length, removedRecords: toRemove.length };
}
