import { FEATURE_BUDGET, truncateExcerpt } from "../feature-budget.js";
import { expandTypes } from "../vault/ontology.js";
export const EVIDENCE_ANCHOR_BATCH_SIZE = 200;
/** Internal safety cap for browse/recent page fetches; display callers clamp to FEATURE_BUDGET. */
export const BROWSE_FETCH_LIMIT = 100_000;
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
        // Legacy/migrated rows may lack timestamps; the projection columns are STRICT NOT NULL TEXT.
        updatedAt: typeof metadata.updated_at === "string" ? metadata.updated_at : "",
        recordedAt: typeof metadata.recorded_at === "string" ? metadata.recorded_at : "",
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
 * Return true when the browse projection may newly admit or prune records as of `nowMs`:
 * an active-eligible record's temporal window has closed, or a future-effective active record
 * has reached its `valid_from_ms` since the last sync. In either case
 * `computeEligibleVaultRecords(..., false)` must be recomputed to apply transitive dependency
 * pruning.
 *
 * The `valid_from_ms` branch is gated on `valid_from_ms > synced_ms` so a record that stays
 * ineligible after activation (for example, because its dependency is still missing) does not
 * force a projection rebuild on every read.
 */
export function hasBrowseExpiryDue(db, partition, nowMs) {
    // Each predicate hits its own partial index (see `ensureBrowseIndexSchema`).
    const validUntilDue = db
        .prepare(`SELECT 1 AS due
       FROM vault_browse_index_v1
       WHERE partition = ? AND eligible_active = 1
         AND valid_until_ms IS NOT NULL AND valid_until_ms <= ?
       LIMIT 1`)
        .get(partition, nowMs);
    if (validUntilDue?.due === 1) {
        return true;
    }
    const expiresDue = db
        .prepare(`SELECT 1 AS due
       FROM vault_browse_index_v1
       WHERE partition = ? AND eligible_active = 1
         AND expires_at_ms IS NOT NULL AND expires_at_ms <= ?
       LIMIT 1`)
        .get(partition, nowMs);
    if (expiresDue?.due === 1) {
        return true;
    }
    const activation = db
        .prepare(`SELECT 1 AS due
       FROM vault_browse_index_v1 b
       LEFT JOIN vault_browse_meta_v1 m ON m.partition = b.partition
       WHERE b.partition = ? AND b.eligible_active = 0 AND b.lifecycle = 'active'
         AND b.valid_from_ms IS NOT NULL AND b.valid_from_ms <= ?
         AND b.valid_from_ms > COALESCE(m.synced_ms, 0)
         AND (b.valid_until_ms IS NULL OR b.valid_until_ms > ?)
         AND (b.expires_at_ms IS NULL OR b.expires_at_ms > ?)
       LIMIT 1`)
        .get(partition, nowMs, nowMs, nowMs);
    return activation?.due === 1;
}
const RECENT_ACTIVE_WHERE = `b.partition = ? AND b.eligible_active = 1 AND b.lifecycle = 'active'
  AND (b.valid_from_ms IS NULL OR b.valid_from_ms <= ?)
  AND (b.valid_until_ms IS NULL OR b.valid_until_ms > ?)
  AND (b.expires_at_ms IS NULL OR b.expires_at_ms > ?)`;
const RECENT_COLUMNS = "b.record_id, b.kind, b.record_type, b.title, b.updated_at, b.path, b.revision";
function mapRecentRows(rows) {
    return rows.map((r) => ({
        id: r.record_id,
        kind: r.kind,
        type: r.record_type,
        title: r.title,
        updatedAt: r.updated_at,
        path: r.path,
        revision: r.revision,
    }));
}
/**
 * Query active Vault records ordered by `updated_at DESC, record_id ASC` with optional keyset
 * continuation. Identical double-seek shape to `LibraryStorage.listFilesPage` so neither source is
 * silently truncated at the old `limit: 100` boundary.
 */
export function queryVaultRecentRecords(db, partition, input) {
    const limit = Math.max(1, Math.min(BROWSE_FETCH_LIMIT, Math.floor(input.limit)));
    const offset = Math.max(0, Math.floor(input.offset ?? 0));
    const nowMs = input.nowMs ?? Date.now();
    const includeTotal = input.includeTotal !== false;
    const baseParams = [partition, nowMs, nowMs, nowMs];
    const total = includeTotal
        ? db
            .prepare(`SELECT COUNT(*) AS total FROM vault_browse_index_v1 b WHERE ${RECENT_ACTIVE_WHERE}`)
            .get(...baseParams).total
        : 0;
    const beforeAt = input.beforeAt;
    if (beforeAt === undefined) {
        const rows = db
            .prepare(`SELECT ${RECENT_COLUMNS} FROM vault_browse_index_v1 b
         WHERE ${RECENT_ACTIVE_WHERE}
         ORDER BY b.updated_at DESC, b.record_id ASC
         LIMIT ? OFFSET ?`)
            .all(...baseParams, limit, offset);
        return { items: mapRecentRows(rows), total };
    }
    const rows = [];
    const beforeId = input.beforeId;
    if (beforeId) {
        const comparator = input.beforeIdInclusive ? ">=" : ">";
        const sameAt = db
            .prepare(`SELECT ${RECENT_COLUMNS} FROM vault_browse_index_v1 b
         WHERE ${RECENT_ACTIVE_WHERE} AND b.updated_at = ? AND b.record_id ${comparator} ?
         ORDER BY b.record_id ASC
         LIMIT ?`)
            .all(...baseParams, beforeAt, beforeId, limit);
        rows.push(...sameAt);
    }
    if (rows.length < limit) {
        const remaining = limit - rows.length;
        const older = db
            .prepare(`SELECT ${RECENT_COLUMNS} FROM vault_browse_index_v1 b
         WHERE ${RECENT_ACTIVE_WHERE} AND b.updated_at < ?
         ORDER BY b.updated_at DESC, b.record_id ASC
         LIMIT ?`)
            .all(...baseParams, beforeAt, remaining);
        rows.push(...older);
    }
    return { items: mapRecentRows(rows), total };
}
const BROWSE_COLUMNS = `b.record_id, b.title, b.kind, b.record_type, b.lifecycle, b.revision,
  b.hash, b.path, b.assertion_origin, b.claim_kind, b.updated_at, b.recorded_at, b.occurred_at,
  b.due_at, b.aliases_json, b.tags_json, b.excerpt, b.superseded_by, b.merged_into,
  b.merged_from_json`;
function parseJsonArray(raw) {
    try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
    }
    catch {
        return [];
    }
}
function parseStringArray(raw) {
    return parseJsonArray(raw).filter((x) => typeof x === "string");
}
function primitiveMapFor(ontology) {
    const map = new Map();
    for (const def of ontology?.definitions ?? []) {
        if (def.kind === "page" && def.primitive) {
            map.set(def.name, def.primitive);
        }
    }
    return map;
}
function primitiveFor(kind, recordType, primitiveMap) {
    return kind === "page"
        ? (primitiveMap.get(recordType) ?? "concept")
        : kind === "claim"
            ? "annotation"
            : "concept";
}
function placeholders(count) {
    return new Array(count).fill("?").join(", ");
}
/** Build the SQL predicate for a `primitive` filter, mirroring the JS kind→primitive mapping. */
function primitivePredicate(primitive, primitiveMap) {
    const matchedPageTypes = [];
    const nonConceptPageTypes = [];
    for (const [type, value] of primitiveMap) {
        if (value !== "concept") {
            nonConceptPageTypes.push(type);
        }
        if (value === primitive) {
            matchedPageTypes.push(type);
        }
    }
    if (primitive === "annotation") {
        const parts = ["b.kind = 'claim'"];
        if (matchedPageTypes.length > 0) {
            parts.push(`(b.kind = 'page' AND b.record_type IN (${placeholders(matchedPageTypes.length)}))`);
        }
        return { sql: parts.join(" OR "), params: matchedPageTypes };
    }
    if (primitive === "concept") {
        const pagePredicate = nonConceptPageTypes.length > 0
            ? `b.kind = 'page' AND b.record_type NOT IN (${placeholders(nonConceptPageTypes.length)})`
            : "b.kind = 'page'";
        return {
            sql: `b.kind = 'relationship' OR (${pagePredicate})`,
            params: nonConceptPageTypes,
        };
    }
    if (matchedPageTypes.length === 0) {
        return { sql: "1 = 0", params: [] };
    }
    return {
        sql: `b.kind = 'page' AND b.record_type IN (${placeholders(matchedPageTypes.length)})`,
        params: matchedPageTypes,
    };
}
/**
 * Query the Browse surface from the derived projection with pool/filter/facets/primitives/tag/query
 * all evaluated in SQLite, preserving exact parity with `VaultStorage.records`.
 */
export function queryVaultBrowseRecords(db, partition, input, ontology) {
    const offset = Math.max(0, Math.floor(input.offset ?? 0));
    const limit = Math.max(1, Math.min(BROWSE_FETCH_LIMIT, Math.floor(input.limit ?? 50)));
    const nowMs = Date.now();
    const historical = input.lifecycle === "all" || input.historical === true;
    const primitiveMap = primitiveMapFor(ontology);
    // Pool predicate for facets: active-eligible when not historical, otherwise the whole projection.
    const poolWhere = historical
        ? ["b.partition = ?"]
        : [
            "b.partition = ? AND b.eligible_active = 1 AND b.lifecycle = 'active'",
            "(b.valid_from_ms IS NULL OR b.valid_from_ms <= ?)",
            "(b.valid_until_ms IS NULL OR b.valid_until_ms > ?)",
            "(b.expires_at_ms IS NULL OR b.expires_at_ms > ?)",
        ];
    const poolSql = poolWhere.join(" AND ");
    const poolParams = historical
        ? [partition]
        : [partition, nowMs, nowMs, nowMs];
    const kinds = {};
    const kindRows = db
        .prepare(`SELECT b.record_type AS key, COUNT(*) AS cnt FROM vault_browse_index_v1 b
       WHERE ${poolSql} AND b.kind = 'claim' AND b.lifecycle = 'active'
       GROUP BY b.record_type`)
        .all(...poolParams);
    for (const row of kindRows) {
        kinds[row.key] = row.cnt;
    }
    const origins = {};
    const originRows = db
        .prepare(`SELECT CASE WHEN b.assertion_origin = '' THEN 'unknown' ELSE b.assertion_origin END AS key,
              COUNT(*) AS cnt
       FROM vault_browse_index_v1 b
       WHERE ${poolSql} AND b.kind = 'claim' AND b.lifecycle = 'active'
       GROUP BY key`)
        .all(...poolParams);
    for (const row of originRows) {
        origins[row.key] = row.cnt;
    }
    // Filter predicate (everything except the primitive filter).
    const where = [poolSql];
    const params = [...poolParams];
    if (input.lifecycle !== "all") {
        where.push("b.lifecycle = 'active'");
    }
    if (input.kind) {
        where.push("b.kind = ?");
        params.push(input.kind);
    }
    if (input.assertionOrigin) {
        where.push("(CASE WHEN b.assertion_origin = '' THEN 'unknown' ELSE b.assertion_origin END) = ?");
        params.push(input.assertionOrigin);
    }
    if (input.type) {
        const expandedTypes = expandTypes(ontology, input.type);
        const list = [...expandedTypes];
        where.push(`((b.kind = 'page' AND b.record_type IN (${placeholders(list.length)})) OR (b.kind != 'page' AND b.record_type = ?))`);
        params.push(...list, input.type);
    }
    if (input.tag) {
        where.push("b.record_id IN (SELECT t.record_id FROM vault_browse_tags_v1 t WHERE t.partition = ? AND t.tag = ?)");
        params.push(partition, input.tag);
    }
    const normalizedQuery = input.query ? normalizeBrowseQueryText(input.query) : "";
    if (normalizedQuery) {
        where.push("instr(b.search_text, ?) > 0");
        params.push(normalizedQuery);
    }
    const filterSql = where.join(" AND ");
    // Primitive facets count everything matching the filter, before the primitive filter itself.
    const primitives = {};
    const primitiveGroups = db
        .prepare(`SELECT b.kind AS kind, b.record_type AS record_type, COUNT(*) AS cnt
       FROM vault_browse_index_v1 b
       WHERE ${filterSql}
       GROUP BY b.kind, b.record_type`)
        .all(...params);
    for (const group of primitiveGroups) {
        const primitive = primitiveFor(group.kind, group.record_type, primitiveMap);
        primitives[primitive] = (primitives[primitive] ?? 0) + group.cnt;
    }
    let finalSql = filterSql;
    let finalParams = params;
    if (input.primitive) {
        const predicate = primitivePredicate(input.primitive, primitiveMap);
        finalSql = `${filterSql} AND (${predicate.sql})`;
        finalParams = [...params, ...predicate.params];
    }
    const total = db
        .prepare(`SELECT COUNT(*) AS total FROM vault_browse_index_v1 b WHERE ${finalSql}`)
        .get(...finalParams).total;
    const rows = db
        .prepare(`SELECT ${BROWSE_COLUMNS} FROM vault_browse_index_v1 b
       WHERE ${finalSql}
       ORDER BY b.updated_at DESC, b.record_id ASC
       LIMIT ? OFFSET ?`)
        .all(...finalParams, limit, offset);
    const records = rows.map((r) => {
        // `merged_from_json` is an array of objects (`{ id, request_id, at, added }`), so preserve the
        // objects here; `recordLifecycleFields` extracts the `id` string field downstream.
        const mergedFrom = parseJsonArray(r.merged_from_json);
        const metadata = {
            updated_at: r.updated_at,
            recorded_at: r.recorded_at,
            aliases: parseStringArray(r.aliases_json),
            tags: parseStringArray(r.tags_json),
            ...(r.claim_kind ? { claim_kind: r.claim_kind } : {}),
            ...(r.assertion_origin ? { assertion_origin: r.assertion_origin } : {}),
            ...(r.occurred_at ? { occurred_at: r.occurred_at } : {}),
            ...(r.due_at ? { due_at: r.due_at } : {}),
            ...(r.superseded_by ? { superseded_by: r.superseded_by } : {}),
            ...(r.merged_into ? { merged_into: r.merged_into } : {}),
            ...(mergedFrom.length > 0 ? { merged_from: mergedFrom } : {}),
        };
        return {
            id: r.record_id,
            title: r.title,
            kind: r.kind,
            type: r.record_type,
            path: r.path,
            lifecycle: r.lifecycle,
            revision: r.revision,
            hash: r.hash,
            metadata,
            body: r.excerpt,
            primitive: primitiveFor(r.kind, r.record_type, primitiveMap),
        };
    });
    const metaRow = db
        .prepare("SELECT issues_json FROM vault_browse_meta_v1 WHERE partition = ?")
        .get(partition);
    const issues = metaRow ? parseJsonArray(metaRow.issues_json) : [];
    return {
        records,
        total,
        offset,
        nextOffset: offset + records.length < total ? offset + records.length : null,
        facets: { kinds, origins, primitives },
        issues,
    };
}
//# sourceMappingURL=browse-store.js.map