import { FEATURE_BUDGET, truncateExcerpt } from "../feature-budget.js";
export const EVIDENCE_ANCHOR_BATCH_SIZE = 200;
const EVIDENCE_ANCHOR_COLUMNS = `anchor_id, partition, record_id, source_kind, source_id, path, sha256,
  start_byte, end_byte, start_line, end_line, quote, state, similarity,
  relocated_start_byte, relocated_end_byte, relocated_start_line, relocated_end_line, checked_at`;
function mapEvidenceAnchorRow(r) {
    return {
        anchorId: r.anchor_id,
        partition: r.partition,
        recordId: r.record_id,
        sourceKind: r.source_kind,
        sourceId: r.source_id,
        path: r.path,
        sha256: r.sha256,
        startByte: r.start_byte,
        endByte: r.end_byte,
        startLine: r.start_line,
        endLine: r.end_line,
        quote: r.quote,
        state: r.state,
        similarity: r.similarity,
        relocatedStartByte: r.relocated_start_byte,
        relocatedEndByte: r.relocated_end_byte,
        relocatedStartLine: r.relocated_start_line,
        relocatedEndLine: r.relocated_end_line,
        checkedAt: r.checked_at,
    };
}
/**
 * Batch-load `evidence_anchors` rows for a bounded set of record IDs within one partition.
 * Never falls back to a full-partition scan: an empty input returns `[]` without querying.
 */
export function listEvidenceAnchorsByRecordIds(db, partition, recordIds) {
    const uniqueIds = [...new Set(recordIds.filter((id) => typeof id === "string" && id.length > 0))];
    if (uniqueIds.length === 0) {
        return [];
    }
    const out = [];
    for (let i = 0; i < uniqueIds.length; i += EVIDENCE_ANCHOR_BATCH_SIZE) {
        const batch = uniqueIds.slice(i, i + EVIDENCE_ANCHOR_BATCH_SIZE);
        const placeholders = batch.map(() => "?").join(", ");
        const rows = db
            .prepare(`SELECT ${EVIDENCE_ANCHOR_COLUMNS}
         FROM evidence_anchors
         WHERE partition = ? AND record_id IN (${placeholders})
         ORDER BY record_id ASC, anchor_id ASC`)
            .all(partition, ...batch);
        for (const row of rows) {
            out.push(mapEvidenceAnchorRow(row));
        }
    }
    if (uniqueIds.length > EVIDENCE_ANCHOR_BATCH_SIZE) {
        out.sort((a, b) => (a.recordId ?? "") < (b.recordId ?? "")
            ? -1
            : (a.recordId ?? "") > (b.recordId ?? "")
                ? 1
                : a.anchorId < b.anchorId
                    ? -1
                    : a.anchorId > b.anchorId
                        ? 1
                        : 0);
    }
    return out;
}
/** Normalize text for the `search_text` substring match, mirroring `normalizeQueryText`. */
export function normalizeBrowseQueryText(value) {
    return value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}
/** Build the NUL-separated `search_text` used by structured Browse `query` filtering. */
export function buildBrowseSearchText(record) {
    const parts = [
        record.id,
        record.title,
        ...(record.kind === "claim" ? [record.body] : []),
        ...(record.metadata.aliases ?? []),
    ];
    return parts.map((part) => normalizeBrowseQueryText(part).replace(/\u0000/g, " ")).join("\u0000");
}
function parseMs(value) {
    if (!value) {
        return null;
    }
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
}
function buildBrowseIndexRow(record, eligibleActive) {
    const metadata = record.metadata;
    const tags = [...new Set(metadata.tags ?? [])];
    return {
        recordId: record.id,
        title: record.title,
        kind: record.kind,
        recordType: record.type,
        lifecycle: record.lifecycle,
        eligibleActive,
        revision: record.revision,
        hash: record.hash,
        path: record.path,
        assertionOrigin: metadata.assertion_origin ?? "",
        claimKind: metadata.claim_kind ?? "",
        updatedAt: metadata.updated_at,
        recordedAt: metadata.recorded_at,
        occurredAt: metadata.occurred_at ?? "",
        dueAt: metadata.due_at ?? "",
        validFromMs: parseMs(metadata.valid_from),
        validUntilMs: parseMs(metadata.valid_until),
        expiresAtMs: parseMs(metadata.expires_at),
        aliasesJson: JSON.stringify(metadata.aliases ?? []),
        tagsJson: JSON.stringify(tags),
        excerpt: truncateExcerpt(record.body),
        supersededBy: metadata.superseded_by ?? "",
        mergedInto: metadata.merged_into ?? "",
        mergedFromJson: JSON.stringify(metadata.merged_from ?? []),
        searchText: buildBrowseSearchText(record),
        tags,
    };
}
/**
 * Reconcile `vault_browse_index_v1` / `vault_browse_tags_v1` / `vault_browse_meta_v1` for
 * `partition` against the desired historical-eligible record set. Diffs on
 * `(hash, lifecycle, eligible_active)` only, so the caller must run this inside a
 * transaction independent of `ftsChanged` (upgrading an existing v2 store leaves
 * `vault_indexed_records` full while the browse tables start empty).
 */
export function syncVaultBrowseIndex(db, partition, params) {
    const { historicalEligibleRecords, activeEligibleIds, scanIssues } = params;
    const existingRows = db
        .prepare("SELECT record_id, hash, lifecycle, eligible_active FROM vault_browse_index_v1 WHERE partition = ?")
        .all(partition);
    const existingMap = new Map(existingRows.map((row) => [row.record_id, row]));
    const desired = new Map();
    for (const record of historicalEligibleRecords) {
        desired.set(record.id, buildBrowseIndexRow(record, activeEligibleIds.has(record.id) ? 1 : 0));
    }
    const toDelete = [];
    for (const [recordId] of existingMap) {
        if (!desired.has(recordId)) {
            toDelete.push(recordId);
        }
    }
    const toUpsert = [];
    for (const [recordId, row] of desired) {
        const existing = existingMap.get(recordId);
        if (!existing ||
            existing.hash !== row.hash ||
            existing.lifecycle !== row.lifecycle ||
            existing.eligible_active !== row.eligibleActive) {
            toUpsert.push(row);
        }
    }
    if (toDelete.length > 0) {
        const delRow = db.prepare("DELETE FROM vault_browse_index_v1 WHERE partition = ? AND record_id = ?");
        const delTags = db.prepare("DELETE FROM vault_browse_tags_v1 WHERE partition = ? AND record_id = ?");
        for (const recordId of toDelete) {
            delRow.run(partition, recordId);
            delTags.run(partition, recordId);
        }
    }
    if (toUpsert.length > 0) {
        const upsertRow = db.prepare(`INSERT INTO vault_browse_index_v1 (
        partition, record_id, title, kind, record_type, lifecycle, eligible_active,
        revision, hash, path, assertion_origin, claim_kind, updated_at, recorded_at,
        occurred_at, due_at, valid_from_ms, valid_until_ms, expires_at_ms,
        aliases_json, tags_json, excerpt, superseded_by, merged_into, merged_from_json,
        search_text
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(partition, record_id) DO UPDATE SET
        title = excluded.title,
        kind = excluded.kind,
        record_type = excluded.record_type,
        lifecycle = excluded.lifecycle,
        eligible_active = excluded.eligible_active,
        revision = excluded.revision,
        hash = excluded.hash,
        path = excluded.path,
        assertion_origin = excluded.assertion_origin,
        claim_kind = excluded.claim_kind,
        updated_at = excluded.updated_at,
        recorded_at = excluded.recorded_at,
        occurred_at = excluded.occurred_at,
        due_at = excluded.due_at,
        valid_from_ms = excluded.valid_from_ms,
        valid_until_ms = excluded.valid_until_ms,
        expires_at_ms = excluded.expires_at_ms,
        aliases_json = excluded.aliases_json,
        tags_json = excluded.tags_json,
        excerpt = excluded.excerpt,
        superseded_by = excluded.superseded_by,
        merged_into = excluded.merged_into,
        merged_from_json = excluded.merged_from_json,
        search_text = excluded.search_text`);
        const delTags = db.prepare("DELETE FROM vault_browse_tags_v1 WHERE partition = ? AND record_id = ?");
        const insTag = db.prepare("INSERT INTO vault_browse_tags_v1 (partition, tag, record_id) VALUES (?, ?, ?)");
        for (const row of toUpsert) {
            upsertRow.run(partition, row.recordId, row.title, row.kind, row.recordType, row.lifecycle, row.eligibleActive, row.revision, row.hash, row.path, row.assertionOrigin, row.claimKind, row.updatedAt, row.recordedAt, row.occurredAt, row.dueAt, row.validFromMs, row.validUntilMs, row.expiresAtMs, row.aliasesJson, row.tagsJson, row.excerpt, row.supersededBy, row.mergedInto, row.mergedFromJson, row.searchText);
            delTags.run(partition, row.recordId);
            for (const tag of row.tags) {
                insTag.run(partition, tag, row.recordId);
            }
        }
    }
    db.prepare(`INSERT INTO vault_browse_meta_v1 (partition, issues_json, synced_ms)
     VALUES (?, ?, ?)
     ON CONFLICT(partition) DO UPDATE SET
       issues_json = excluded.issues_json,
       synced_ms = excluded.synced_ms`).run(partition, JSON.stringify(scanIssues.slice(0, FEATURE_BUDGET.maxListIssues)), Date.now());
}
/**
 * Return true when the browse projection holds an active-eligible record whose temporal
 * window has since closed, meaning `computeEligibleVaultRecords(..., false)` must be
 * recomputed to apply transitive dependency pruning.
 */
export function hasBrowseExpiryDue(db, partition, nowMs) {
    const row = db
        .prepare(`SELECT 1 AS due
       FROM vault_browse_index_v1
       WHERE partition = ? AND eligible_active = 1
         AND ((valid_until_ms IS NOT NULL AND valid_until_ms <= ?)
           OR (expires_at_ms IS NOT NULL AND expires_at_ms <= ?))
       LIMIT 1`)
        .get(partition, nowMs, nowMs);
    return row?.due === 1;
}
//# sourceMappingURL=browse-store.js.map