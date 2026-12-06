import { lstatSync, readdirSync } from "node:fs";
import path from "node:path";
import { partitionKey } from "../access.js";
import { reconcileStoreAnchors, } from "../evidence/anchor.js";
import { openVerifiedDatabase, runImmediateTx } from "../host-compat/sqlite.js";
import { buildExploreSummary, tokenizeForIndex } from "../text/tokenizer.js";
import { chronicleQuery } from "../chronicle/chronicle.js";
import { reconcileChronicle as reconcileChronicleIndex } from "../chronicle/index.js";
import { applyLifecycleGuards, computeEligibleVaultRecords, readWithdrawnIds, } from "../vault/lifecycle.js";
import { digest, parseMarkdownRecord } from "../vault/model.js";
import { PublicationFiles } from "../vault/publication-files.js";
import { VaultScanner } from "../vault/scanner.js";
import { VaultStorage, } from "../vault/storage.js";
import { queryVaultClaimEgo, queryVaultExploreEdge, queryVaultExploreExpand, queryVaultExploreNodesPage, queryVaultExploreOverview, queryVaultPageSharedClaims, reconcileVaultExploreGraph, } from "../explore/store.js";
import { exploreAclHash16, resolveExploreLayout, } from "../explore/layout-cache.js";
import { syncVaultPartitionIndex } from "./fts-sync.js";
import { hasBrowseExpiryDue, listEvidenceAnchorsByRecordIds, queryVaultBrowseRecords, queryVaultRecentRecords, } from "./browse-store.js";
import { loadEffectiveOntology } from "../vault/ontology.js";
import { buildFtsMatchExpr, executeHistoryFtsQuery, queryFilteredTempFtsBm25, resolveQueryTerms, } from "./fts-utils.js";
import { searchFtsBm25 } from "../retrieval/bm25.js";
import { LiveState } from "./live-state.js";
import { ensureStateSchema, vaultFtsTableNames } from "./state-schema.js";
function parseSpanMeta(spansJson) {
    try {
        return JSON.parse(spansJson);
    }
    catch {
        return {};
    }
}
function parseRecordDateSpan(raw) {
    if (!raw) {
        return null;
    }
    const trimmed = raw.trim();
    if (!trimmed) {
        return null;
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
        const start = Date.parse(`${trimmed}T00:00:00.000Z`);
        const end = Date.parse(`${trimmed}T23:59:59.999Z`);
        return Number.isFinite(start) && Number.isFinite(end) ? [start, end] : null;
    }
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) ? [ms, ms] : null;
}
function matchesDateRange(rawDate, afterMs, beforeMs) {
    if (afterMs === undefined && beforeMs === undefined) {
        return true;
    }
    const span = parseRecordDateSpan(rawDate);
    if (!span) {
        return false;
    }
    if (afterMs !== undefined && span[1] < afterMs) {
        return false;
    }
    if (beforeMs !== undefined && span[0] > beforeMs) {
        return false;
    }
    return true;
}
function matchesVaultSearchFilters(meta, updatedMs, input) {
    if (input.kind && meta.kind !== input.kind)
        return false;
    if (input.type && meta.type !== input.type)
        return false;
    if (input.tag && !(meta.tags ?? []).includes(input.tag))
        return false;
    if (input.lifecycle && (meta.lifecycle ?? "active") !== input.lifecycle)
        return false;
    if (input.assertionOrigin && meta.assertionOrigin !== input.assertionOrigin)
        return false;
    if (!matchesDateRange(meta.occurredAt, input.occurredAfterMs, input.occurredBeforeMs))
        return false;
    if (!matchesDateRange(meta.dueAt, input.dueAfterMs, input.dueBeforeMs))
        return false;
    if (input.updatedAfterMs !== undefined && updatedMs < input.updatedAfterMs)
        return false;
    if (input.updatedBeforeMs !== undefined && updatedMs > input.updatedBeforeMs)
        return false;
    return true;
}
function resolvePartitionFromWatchPath(vaultDir, changedPath) {
    const rel = path.relative(vaultDir, changedPath).replace(/\\/g, "/");
    if (!rel || rel.startsWith("..")) {
        return undefined;
    }
    if (rel === "private" || rel.startsWith("private/")) {
        return "private";
    }
    const convMatch = /^(conversations\/[^/]+)(?:\/|$)/.exec(rel);
    return convMatch ? convMatch[1] : undefined;
}
/**
 * Worker-side Store coordinator wrapping `VaultStorage`, lazy per-partition Contentless FTS5
 * indexing, `evidence_anchors`, `session_activity`, and 150ms coalesced `LiveState` watching.
 */
export class StorageHost {
    storeKey;
    vaultId;
    db;
    vault;
    vaultDir;
    chunkChars;
    overlapChars;
    liveState;
    onChanged;
    dirtyPartitions = new Set();
    syncedPartitions = new Set();
    partitionDirStamps = new Map();
    partitionOntologies = new Map();
    scanner = new VaultScanner();
    constructor(options) {
        this.storeKey = options.storeKey;
        this.vaultId = options.vaultId;
        this.vaultDir = options.vaultDir;
        this.chunkChars = options.chunkChars;
        this.overlapChars = options.overlapChars;
        this.onChanged = options.onChanged;
        this.db = openVerifiedDatabase(options.stateDbPath);
        ensureStateSchema(this.db);
        this.vault = new VaultStorage({
            vaultRoot: options.vaultDir,
            db: this.db,
            vaultId: options.vaultId,
            writesEnabled: options.writesEnabled,
            hubPercentile: options.hubPercentile,
            gitExecutable: options.gitExecutable,
        });
        this.liveState = new LiveState({ coalesceMs: 150 });
        this.liveState.onFlush((batch) => {
            const affected = new Set();
            for (const p of batch.paths) {
                const part = resolvePartitionFromWatchPath(this.vaultDir, p);
                if (part) {
                    this.dirtyPartitions.add(part);
                    affected.add(part);
                }
            }
            if (affected.size === 0) {
                for (const p of this.syncedPartitions) {
                    this.dirtyPartitions.add(p);
                }
            }
            this.onChanged?.({
                storeKey: this.storeKey,
                reason: "live-watch",
                payload: { scopes: [...affected], paths: batch.paths },
            });
        });
        void this.liveState.setRoots([{ id: this.vaultId, path: this.vaultDir }]);
    }
    emitChanged(scope, reason, payload) {
        this.onChanged?.({
            storeKey: this.storeKey,
            scope,
            reason,
            payload,
        });
    }
    recordActivityRow(access, action, summary, detail) {
        const partition = partitionKey(access.scope);
        const activity = access.activity;
        this.db
            .prepare(`INSERT INTO session_activity (
          partition, agent_id, session_id, session_key, source, action, summary, detail_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(partition, activity?.agentId ?? access.agentId, activity?.sessionId ?? access.sessionId ?? null, activity?.sessionKey ?? access.sessionKey ?? null, activity?.source ?? "internal", action, summary.slice(0, 500), detail !== undefined ? JSON.stringify(detail) : null, new Date().toISOString());
    }
    /**
     * Cheap (<0.3ms) directory-tree freshness stamp for a partition. Only `lstat`s directories
     * (never `.md` files) so externally written/removed records trigger a resync without the
     * 150ms `LiveState` debounce.
     */
    computePartitionDirStamp(partDir) {
        const stamps = [];
        const skipDirs = new Set(["artifacts", ".knowledge-history", ".git"]);
        const walk = (dir, rel, depth) => {
            if (depth > 8) {
                return;
            }
            let entries;
            try {
                entries = readdirSync(dir, { withFileTypes: true });
            }
            catch {
                return;
            }
            entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
            for (const entry of entries) {
                if (!entry.isDirectory() || skipDirs.has(entry.name)) {
                    continue;
                }
                const childRel = rel ? `${rel}/${entry.name}` : entry.name;
                const childAbs = path.join(dir, entry.name);
                try {
                    const stat = lstatSync(childAbs, { bigint: true });
                    stamps.push(`${childRel}:${stat.mtimeNs}:${stat.ctimeNs}`);
                }
                catch {
                    continue;
                }
                walk(childAbs, childRel, depth + 1);
            }
        };
        try {
            const root = lstatSync(partDir, { bigint: true });
            stamps.unshift(`.:${root.mtimeNs}:${root.ctimeNs}`);
        }
        catch {
            return "";
        }
        walk(partDir, "", 0);
        return stamps.join("|");
    }
    async syncIfNeeded(access) {
        const partition = partitionKey(access.scope);
        const partDir = path.join(this.vaultDir, partition);
        const needsSync = !this.syncedPartitions.has(partition) ||
            this.dirtyPartitions.has(partition) ||
            this.computePartitionDirStamp(partDir) !== this.partitionDirStamps.get(partition) ||
            hasBrowseExpiryDue(this.db, partition, Date.now());
        if (needsSync) {
            await this.syncIndex(access);
        }
    }
    /** Incrementally sync Contentless FTS5, vocab, DF, explore, and `evidence_anchors` for `access.scope`. */
    async syncIndex(access) {
        access.assertCurrent();
        const partition = partitionKey(access.scope);
        const partDir = path.join(this.vaultDir, partition);
        const binding = `${this.vault.vaultId}:${partition}`;
        // Ensure VaultStorage observation & lifecycle guards are current.
        await this.vault.records(access, { limit: 1 });
        const scan = await this.scanner.scan(partDir, { expectedScope: access.scope });
        applyLifecycleGuards(this.db, scan.records, binding);
        const withdrawn = readWithdrawnIds(this.db, binding);
        const eligible = computeEligibleVaultRecords(scan.records, withdrawn, false);
        const historicalEligible = computeEligibleVaultRecords(scan.records, withdrawn, true);
        const superseded = historicalEligible.filter((r) => r.lifecycle === "superseded");
        const res = await syncVaultPartitionIndex({
            db: this.db,
            partition,
            eligibleRecords: eligible,
            supersededRecords: superseded,
            withdrawnIds: withdrawn,
            chunkChars: this.chunkChars,
            overlapChars: this.overlapChars,
            historicalEligibleRecords: historicalEligible,
            scanIssues: scan.issues,
        });
        this.dirtyPartitions.delete(partition);
        this.syncedPartitions.add(partition);
        this.partitionDirStamps.set(partition, this.computePartitionDirStamp(partDir));
        this.partitionOntologies.set(partition, scan.ontology);
        return res;
    }
    /**
     * Read the temporal chronicle for `access.scope`: sync the derived index, rescan so
     * externally written records are visible, then reconcile and query inside one transaction.
     * Read-only: never triggers Git or writes Markdown.
     */
    async chronicle(access, input, day) {
        access.assertCurrent();
        await this.syncIfNeeded(access);
        const partition = partitionKey(access.scope);
        const binding = `${this.vault.vaultId}:${partition}`;
        const partDir = path.join(this.vaultDir, partition);
        const scan = await this.scanner.scan(partDir, { expectedScope: access.scope });
        applyLifecycleGuards(this.db, scan.records, binding);
        const withdrawn = readWithdrawnIds(this.db, binding);
        access.assertCurrent();
        return chronicleQuery(this.db, scan, binding, withdrawn, input, day);
    }
    /** Forward `VaultStorage.status()`. */
    status(access) {
        return this.vault.status(access);
    }
    /**
     * Reconcile the rebuildable temporal chronicle projection for `access.scope`.
     * Scans the partition, applies lifecycle guards, then rewrites changed date rows
     * in one immediate transaction. Never writes Markdown or triggers Git.
     */
    async reconcileChronicle(access) {
        access.assertCurrent();
        await this.syncIfNeeded(access);
        const partition = partitionKey(access.scope);
        const binding = `${this.vault.vaultId}:${partition}`;
        const partDir = path.join(this.vaultDir, partition);
        const scan = await this.scanner.scan(partDir, { expectedScope: access.scope });
        applyLifecycleGuards(this.db, scan.records, binding);
        const withdrawn = readWithdrawnIds(this.db, binding);
        const records = computeEligibleVaultRecords([...scan.records], withdrawn, false);
        access.assertCurrent();
        const snapshot = runImmediateTx(this.db, () => reconcileChronicleIndex(this.db, records, binding));
        return { reconciled: records.length, snapshot };
    }
    /** Publish a page and update FTS5, `evidence_anchors`, and `session_activity`. */
    async savePage(access, input) {
        const receipt = await this.vault.savePage(access, input);
        if (receipt.state === "published") {
            const scope = partitionKey(access.scope);
            this.recordActivityRow(access, "savePage", `Saved page ${receipt.id}: ${input.title}`, {
                id: receipt.id,
                revision: receipt.revision,
            });
            await this.syncIndex(access);
            this.emitChanged(scope, "savePage", { id: receipt.id, revision: receipt.revision });
        }
        return receipt;
    }
    /** Remember claims and update FTS5, `evidence_anchors`, and `session_activity`. */
    async remember(access, input) {
        const out = await this.vault.remember(access, input);
        if (out.state === "published") {
            const scope = partitionKey(access.scope);
            this.recordActivityRow(access, "remember", `Remembered ${out.recordIds.length} claim(s)`, {
                recordIds: out.recordIds,
                // Items that already existed are skipped on a rerun; only these were newly saved.
                savedRecordIds: out.rememberItems
                    .filter((item) => !item.duplicateOf)
                    .map((item) => item.id),
            });
            await this.syncIndex(access);
            this.emitChanged(scope, "remember", { recordIds: out.recordIds });
        }
        return out;
    }
    /** List conversation-scribe checkpoints for a private scope (read-only). */
    scribeStatus(access) {
        return this.vault.scribeStatus(access);
    }
    /** Plan in-scope conversation sources against saved checkpoints (read-only). */
    planConversations(access, input) {
        return this.vault.planConversations(access, input);
    }
    /** Finish a conversation window and refresh derived indexes on a fresh publication. */
    async finishConversation(access, input) {
        const out = await this.vault.finishConversation(access, input);
        if (out.receipt.state === "published" && !out.alreadyPublished) {
            const scope = partitionKey(access.scope);
            this.recordActivityRow(access, "finishConversation", `Finished conversation window ${input.sessionKey}`, {
                sessionKey: input.sessionKey,
                through: input.through,
            });
            await this.syncIndex(access);
            this.emitChanged(scope, "finishConversation", {
                sessionKey: input.sessionKey,
                through: input.through,
            });
        }
        return out;
    }
    /** Create an evidenced Relationship and refresh derived indexes after a published change. */
    async createRelationship(access, input) {
        const out = await this.vault.createRelationship(access, input);
        if (out.receipt.state === "published") {
            const scope = partitionKey(access.scope);
            this.recordActivityRow(access, "createRelationship", `Created relationship ${out.id}`, {
                id: out.id,
                from: input.relationship.from,
                to: input.relationship.to,
                label: input.relationship.label,
            });
            await this.syncIndex(access);
            this.emitChanged(scope, "createRelationship", { id: out.id });
        }
        return out;
    }
    /** Publish a batch atomically and refresh derived indexes after a published change. */
    async publishBatch(access, input) {
        const out = await this.vault.publishBatch(access, input);
        if (out.receipt.state === "published") {
            const scope = partitionKey(access.scope);
            this.recordActivityRow(access, "publishBatch", `Published batch ${out.receipt.requestId}: ${out.report.items.length} item(s)`, {
                requestId: out.receipt.requestId,
                keys: out.report.items.map((item) => item.key),
                ids: out.report.items.map((item) => item.id),
                source: out.report.source?.state,
            });
            await this.syncIndex(access);
            this.emitChanged(scope, "publishBatch", {
                requestId: out.receipt.requestId,
                ids: out.report.items.map((item) => item.id),
            });
        }
        return out;
    }
    /** Read the last batch receipt for a source identity without changing state. */
    async sourceCheck(access, input) {
        return this.vault.sourceCheck(access, input);
    }
    /** Annotate metadata and refresh derived indexes after a published change. */
    async annotate(access, input) {
        const out = await this.vault.annotate(access, input);
        if (out.receipt.state === "published") {
            const scope = partitionKey(access.scope);
            this.recordActivityRow(access, "annotate", `Annotated ${out.id}`, {
                id: out.id,
                reason: input.reason,
            });
            await this.syncIndex(access);
            this.emitChanged(scope, "annotate", { id: out.id });
        }
        return out;
    }
    /** Move one section and refresh derived indexes after a published change. */
    async extractSection(access, input) {
        const out = await this.vault.extractSection(access, input);
        if (out.receipt.state === "published") {
            const scope = partitionKey(access.scope);
            this.recordActivityRow(access, "extractSection", `Extracted section "${out.report.heading}" from ${out.report.sourceId} to ${out.report.destinationId}`, {
                sourceId: out.report.sourceId,
                destinationId: out.report.destinationId,
                relinkedClaims: out.report.relinkedClaims,
            });
            await this.syncIndex(access);
            this.emitChanged(scope, "extractSection", {
                sourceId: out.report.sourceId,
                destinationId: out.report.destinationId,
            });
        }
        return out;
    }
    /** Replace or preview a page evidence set and refresh indexes after a published change. */
    async reconcileEvidence(access, input) {
        const out = await this.vault.reconcileEvidence(access, input);
        if ("receipt" in out && out.receipt.state === "published") {
            const scope = partitionKey(access.scope);
            this.recordActivityRow(access, "reconcileEvidence", `Reconciled evidence for ${input.id}`, {
                id: input.id,
                representation: input.representation,
                beforeEvidence: out.report.beforeEvidence,
                afterEvidence: out.report.afterEvidence,
            });
            await this.syncIndex(access);
            this.emitChanged(scope, "reconcileEvidence", {
                id: input.id,
                representation: input.representation,
            });
        }
        return out;
    }
    /** Plan or apply zero-model claim relinking and refresh indexes after published links. */
    async relink(access, input) {
        const out = await this.vault.relink(access, input);
        if (!out.dryRun && out.linked > 0) {
            const scope = partitionKey(access.scope);
            this.recordActivityRow(access, "relink", `Relinked ${out.linked} claim(s)`, {
                linked: out.linked,
                failed: out.failed,
            });
            await this.syncIndex(access);
            this.emitChanged(scope, "relink", { linked: out.linked, failed: out.failed });
        }
        return out;
    }
    /** Read-only ontology projection; never mutates or syncs indexes. */
    async ontologyView(access, input = {}) {
        return this.vault.ontologyView(access, input);
    }
    /** Edit page body and update FTS5, `evidence_anchors`, and `session_activity`. */
    async editBody(access, input) {
        const receipt = await this.vault.editBody(access, input);
        if (receipt.state === "published") {
            const scope = partitionKey(access.scope);
            this.recordActivityRow(access, "editBody", `Edited body of ${receipt.id}`, {
                id: receipt.id,
                revision: receipt.revision,
            });
            await this.syncIndex(access);
            this.emitChanged(scope, "editBody", { id: receipt.id, revision: receipt.revision });
        }
        return receipt;
    }
    /** Correct a claim/relationship and update FTS5, `history_fts`, `evidence_anchors`, and activity. */
    async correct(access, input) {
        const receipt = await this.vault.correct(access, input);
        if (receipt.state === "published") {
            const scope = partitionKey(access.scope);
            this.recordActivityRow(access, "correct", `Corrected ${input.id} -> ${receipt.replacementId ?? receipt.id}`, { targetId: input.id, replacementId: receipt.replacementId });
            await this.syncIndex(access);
            this.emitChanged(scope, "correct", {
                targetId: input.id,
                replacementId: receipt.replacementId,
            });
        }
        return receipt;
    }
    /** Withdraw a record and prune it from FTS5, `history_fts`, and `evidence_anchors`. */
    async withdraw(access, input) {
        const receipt = await this.vault.withdraw(access, input);
        if (receipt.state === "published") {
            const scope = partitionKey(access.scope);
            this.recordActivityRow(access, "withdraw", `Withdrew record ${input.id}`, {
                id: input.id,
                reason: input.reason,
            });
            await this.syncIndex(access);
            this.emitChanged(scope, "withdraw", { id: input.id });
        }
        return receipt;
    }
    /** Supersede claims and refresh derived indexes after a published change. */
    async supersede(access, input) {
        const out = await this.vault.supersede(access, input);
        if (out.receipt.state === "published") {
            const scope = partitionKey(access.scope);
            this.recordActivityRow(access, "supersede", `Superseded ${input.superseded.length} claim(s) by ${input.by.id}`, {
                byId: input.by.id,
                supersededIds: out.report.supersededIds,
                restoredIds: out.report.restoredIds,
            });
            await this.syncIndex(access);
            this.emitChanged(scope, "supersede", {
                byId: input.by.id,
                supersededIds: out.report.supersededIds,
                restoredIds: out.report.restoredIds,
            });
        }
        return out;
    }
    /** Merge pages and refresh derived indexes after a published change. */
    async mergePages(access, input) {
        const out = await this.vault.mergePages(access, input);
        if (out.receipt.state === "published") {
            const scope = partitionKey(access.scope);
            this.recordActivityRow(access, "merge", `Merged ${input.absorbed.id} into ${input.survivor.id}`, {
                survivorId: input.survivor.id,
                absorbedId: input.absorbed.id,
            });
            await this.syncIndex(access);
            this.emitChanged(scope, "merge", {
                survivorId: input.survivor.id,
                absorbedId: input.absorbed.id,
            });
        }
        return out;
    }
    /** Unmerge a page and refresh derived indexes after a published change. */
    async unmergePages(access, input) {
        const out = await this.vault.unmergePages(access, input);
        if (out.receipt.state === "published") {
            const scope = partitionKey(access.scope);
            this.recordActivityRow(access, "unmerge", `Unmerged ${input.merged.id} from ${input.survivor.id}`, {
                survivorId: input.survivor.id,
                mergedId: input.merged.id,
            });
            await this.syncIndex(access);
            this.emitChanged(scope, "unmerge", {
                survivorId: input.survivor.id,
                mergedId: input.merged.id,
            });
        }
        return out;
    }
    /** Set or clear recall metadata and refresh derived indexes after a published change. */
    async setRecall(access, input) {
        const out = await this.vault.setRecall(access, input);
        if (out.receipt.state === "published") {
            const scope = partitionKey(access.scope);
            this.recordActivityRow(access, "recall", `Updated recall metadata for ${input.id}`, {
                id: input.id,
                cleared: Boolean(input.clear),
            });
            await this.syncIndex(access);
            this.emitChanged(scope, "recall", { id: input.id, cleared: Boolean(input.clear) });
        }
        return out;
    }
    /** Read-only structural record verification. */
    verifyRecords(access, input) {
        return this.vault.verifyRecords(access, input);
    }
    history(access, input) {
        return this.vault.history(access, input);
    }
    mutation(access, requestId) {
        return this.vault.mutation(access, requestId);
    }
    record(access, input) {
        return this.vault.record(access, input);
    }
    records(access, input) {
        return this.vault.records(access, input);
    }
    /**
     * Query the derived browse projection for Browse reads (no full-partition scan). Syncs first so
     * the projection reflects on-disk records.
     */
    async browseRecords(access, input) {
        access.assertCurrent();
        await this.syncIfNeeded(access);
        access.assertCurrent();
        const partition = partitionKey(access.scope);
        const ontology = await this.loadPartitionOntology(partition);
        return queryVaultBrowseRecords(this.db, partition, input ?? {}, ontology);
    }
    /** Query active Vault records for the cross-source Recent timeline with keyset continuation. */
    async listRecentRecords(access, input) {
        access.assertCurrent();
        await this.syncIfNeeded(access);
        access.assertCurrent();
        return queryVaultRecentRecords(this.db, partitionKey(access.scope), input);
    }
    async loadPartitionOntology(partition) {
        const cached = this.partitionOntologies.get(partition);
        if (cached) {
            return cached;
        }
        try {
            const loaded = await loadEffectiveOntology(path.join(this.vaultDir, partition));
            this.partitionOntologies.set(partition, loaded.ontology);
            return loaded.ontology;
        }
        catch {
            return null;
        }
    }
    connections(access, input) {
        return this.vault.connections(access, input);
    }
    async attach(access, input) {
        const out = await this.vault.attach(access, input);
        if (out.state === "completed") {
            this.recordActivityRow(access, "attach", `Attached Vault artifact ${input.filename}`, {
                requestId: input.requestId,
                path: out.evidence?.path,
            });
        }
        return out;
    }
    async attachFile(access, input) {
        const out = await this.vault.attachFile(access, input);
        if (out.state === "completed") {
            this.recordActivityRow(access, "attachFile", `Attached workspace file ${input.filePath}`, {
                requestId: input.requestId,
                path: out.evidence?.path,
            });
        }
        return out;
    }
    evidenceRead(access, input) {
        return this.vault.evidenceRead(access, input);
    }
    readRawFile(access, relPath) {
        return this.vault.readRawFile(access, relPath);
    }
    /** Hydrate Vault chunks after verifying current disk SHA-256; skips stale hits and marks dirty. */
    hydrateChunks(access, items) {
        access.assertCurrent();
        if (items.length === 0) {
            return [];
        }
        const partition = partitionKey(access.scope);
        const files = new PublicationFiles(this.vault.vaultRoot);
        const selectChunk = this.db.prepare(`SELECT chunk_id, source_id, title, heading, start_line, end_line, spans_json, source_hash
       FROM chunks WHERE chunk_id = ? AND partition = ?`);
        const parsedCache = new Map();
        const out = [];
        for (const item of items) {
            access.assertCurrent();
            const row = selectChunk.get(item.chunkId, partition);
            if (!row) {
                continue;
            }
            const meta = parseSpanMeta(row.spans_json);
            const relPath = meta.path;
            if (!relPath) {
                continue;
            }
            const expectedHash = item.expectedHash ?? row.source_hash;
            const cacheKey = `${relPath}|${expectedHash}`;
            let loaded = parsedCache.get(cacheKey);
            if (loaded === undefined) {
                const raw = files.read(`${partition}/${relPath}`, false, "record");
                if (raw === null || digest(raw) !== expectedHash) {
                    this.dirtyPartitions.add(partition);
                    parsedCache.set(cacheKey, null);
                    continue;
                }
                try {
                    loaded = parseMarkdownRecord(raw, relPath);
                }
                catch {
                    this.dirtyPartitions.add(partition);
                    parsedCache.set(cacheKey, null);
                    continue;
                }
                parsedCache.set(cacheKey, loaded);
            }
            if (!loaded) {
                continue;
            }
            const startByte = meta.startByte ?? 0;
            const endByte = meta.endByte ?? 0;
            let text;
            if (meta.syntheticTitleOnly) {
                text = loaded.title;
            }
            else {
                const bodyBuf = Buffer.from(loaded.body, "utf8");
                const safeStart = Math.max(0, Math.min(startByte, bodyBuf.length));
                const safeEnd = Math.max(safeStart, Math.min(endByte, bodyBuf.length));
                text = bodyBuf.subarray(safeStart, safeEnd).toString("utf8");
            }
            out.push({
                chunkId: row.chunk_id,
                sourceKind: "vault",
                sourceId: row.source_id,
                title: row.title,
                heading: row.heading,
                path: relPath,
                startLine: row.start_line,
                endLine: row.end_line,
                startByte,
                endByte,
                sourceHash: row.source_hash,
                text,
            });
        }
        return out;
    }
    /** Search per-partition Contentless FTS5 with optional subset temp-table BM25 and SHA-256 hydration. */
    async searchFts(access, input) {
        access.assertCurrent();
        await this.syncIfNeeded(access);
        const partition = partitionKey(access.scope);
        const fts = vaultFtsTableNames(partition);
        const limit = Math.max(1, Math.floor(input.limit ?? 20));
        const offset = Math.max(0, Math.floor(input.offset ?? 0));
        const groupBySourceId = input.groupBySourceId ?? true;
        const hasFilters = Boolean(input.kind ||
            input.type ||
            input.tag ||
            input.lifecycle ||
            input.assertionOrigin ||
            input.occurredAfterMs !== undefined ||
            input.occurredBeforeMs !== undefined ||
            input.dueAfterMs !== undefined ||
            input.dueBeforeMs !== undefined ||
            input.updatedAfterMs !== undefined ||
            input.updatedBeforeMs !== undefined);
        const results = [];
        const seenSources = new Set();
        if (!hasFilters) {
            const batchSize = Math.max(limit * 4, 64);
            let batchOffset = 0;
            while (results.length < offset + limit) {
                const bm25Hits = await searchFtsBm25(this.db, {
                    ftsTable: fts.chunkFts,
                    chunksTable: "chunks",
                    partition,
                    termDfTable: "partition_term_df",
                    query: input.query,
                    mode: input.mode,
                    limit: batchSize,
                    offset: batchOffset,
                    groupBySourceId: false,
                    includeHistory: false,
                });
                if (bm25Hits.length === 0) {
                    break;
                }
                const hydrated = this.hydrateChunks(access, bm25Hits.map((h) => ({ chunkId: h.chunkId, expectedHash: h.sourceHash })));
                const hydratedMap = new Map(hydrated.map((h) => [h.chunkId, h]));
                for (const hit of bm25Hits) {
                    const body = hydratedMap.get(hit.chunkId);
                    if (!body) {
                        continue;
                    }
                    if (groupBySourceId) {
                        if (seenSources.has(hit.sourceId)) {
                            continue;
                        }
                        seenSources.add(hit.sourceId);
                    }
                    results.push({
                        ...body,
                        score: hit.score,
                        bm25: hit.bm25,
                    });
                    if (results.length >= offset + limit) {
                        break;
                    }
                }
                if (bm25Hits.length < batchSize) {
                    break;
                }
                batchOffset += batchSize;
            }
        }
        else if (!input.lifecycle || input.lifecycle === "active") {
            const allChunks = this.db
                .prepare(`SELECT rowid, chunk_id, source_kind, source_id, title, aliases, heading,
                  start_line, end_line, spans_json, source_hash, updated_ms
           FROM chunks WHERE partition = ?`)
                .all(partition);
            const filteredRows = allChunks.filter((c) => matchesVaultSearchFilters(parseSpanMeta(c.spans_json), c.updated_ms, input));
            if (filteredRows.length > 0) {
                const hydratedForTemp = this.hydrateChunks(access, filteredRows.map((r) => ({ chunkId: r.chunk_id, expectedHash: r.source_hash })));
                const hydratedMap = new Map(hydratedForTemp.map((h) => [h.chunkId, h]));
                const tempInput = [];
                for (const row of filteredRows) {
                    const h = hydratedMap.get(row.chunk_id);
                    if (!h) {
                        continue;
                    }
                    tempInput.push({
                        rowid: row.rowid,
                        chunkId: row.chunk_id,
                        sourceKind: row.source_kind,
                        sourceId: row.source_id,
                        title: row.title,
                        aliases: row.aliases,
                        heading: row.heading,
                        startLine: row.start_line,
                        endLine: row.end_line,
                        spansJson: row.spans_json,
                        sourceHash: row.source_hash,
                        updatedMs: row.updated_ms,
                        titleTok: await tokenizeForIndex(row.title),
                        aliasesTok: await tokenizeForIndex(row.aliases),
                        headingTok: await tokenizeForIndex(row.heading),
                        bodyTok: await tokenizeForIndex(h.text),
                    });
                }
                const res = await queryFilteredTempFtsBm25(this.db, {
                    rows: tempInput,
                    query: input.query,
                    mode: input.mode,
                    limit: Math.max(1, tempInput.length),
                    offset: 0,
                });
                for (const hit of res.hits) {
                    const body = hydratedMap.get(hit.chunkId);
                    if (!body) {
                        continue;
                    }
                    if (groupBySourceId) {
                        if (seenSources.has(hit.sourceId)) {
                            continue;
                        }
                        seenSources.add(hit.sourceId);
                    }
                    results.push({
                        ...body,
                        score: hit.score,
                        bm25: hit.bm25,
                    });
                }
            }
        }
        const shouldSearchHistory = Boolean(input.includeHistory || input.lifecycle === "superseded");
        if (!shouldSearchHistory) {
            return results.slice(offset, offset + limit);
        }
        const terms = await resolveQueryTerms(input.query);
        if (terms.length === 0) {
            return results.slice(offset, offset + limit);
        }
        const runHistoryQuery = (mode) => executeHistoryFtsQuery(this.db, {
            historyFtsTable: fts.historyFts,
            partition,
            expr: buildFtsMatchExpr(terms, mode),
        });
        let histRows = input.mode === "any" ? runHistoryQuery("any") : runHistoryQuery("all");
        if (histRows.length === 0 && input.mode !== "all" && input.mode !== "any" && terms.length > 1) {
            histRows = runHistoryQuery("any");
        }
        const lookupHistoryRaw = hasFilters
            ? this.db.prepare("SELECT raw FROM history WHERE scope = ? AND id = ? AND hash = ? ORDER BY sequence DESC LIMIT 1")
            : null;
        const seenHistRecords = new Set();
        const histHits = [];
        for (const h of histRows) {
            if (seenSources.has(h.recordId) || seenHistRecords.has(h.recordId)) {
                continue;
            }
            if (lookupHistoryRaw) {
                const rawRow = lookupHistoryRaw.get(partition, h.recordId, h.sourceHash);
                if (!rawRow) {
                    continue;
                }
                try {
                    const parsed = parseMarkdownRecord(rawRow.raw, h.path);
                    const meta = {
                        kind: parsed.kind,
                        type: parsed.type,
                        tags: parsed.metadata.tags ?? [],
                        lifecycle: "superseded",
                        assertionOrigin: parsed.metadata.assertion_origin,
                        occurredAt: parsed.metadata.occurred_at,
                        dueAt: parsed.metadata.due_at,
                    };
                    if (!matchesVaultSearchFilters(meta, h.updatedMs, input)) {
                        continue;
                    }
                }
                catch {
                    continue;
                }
            }
            seenHistRecords.add(h.recordId);
            histHits.push({
                chunkId: h.entryId,
                sourceKind: "vault",
                sourceId: h.recordId,
                title: h.title,
                heading: h.heading,
                path: h.path,
                startLine: 1,
                endLine: Math.max(1, h.body.split("\n").length),
                startByte: 0,
                endByte: Buffer.byteLength(h.body, "utf8"),
                sourceHash: h.sourceHash,
                text: h.body,
                bm25: h.bm25,
                score: h.score,
                ...(h.supersededBy ? { supersededBy: h.supersededBy } : {}),
            });
        }
        return [...results, ...histHits].slice(offset, offset + limit);
    }
    /** Return partition-scoped `retrieval_vocabulary` and DF statistics. */
    async getVocabulary(access, opts) {
        access.assertCurrent();
        await this.syncIfNeeded(access);
        const partition = partitionKey(access.scope);
        const limit = Math.max(1, Math.min(5000, Math.floor(opts?.limit ?? 500)));
        if (opts?.folded) {
            return this.db
                .prepare(`SELECT term, folded_term AS foldedTerm, df
           FROM retrieval_vocabulary
           WHERE partition = ? AND folded_term = ?
           ORDER BY df DESC, term ASC LIMIT ?`)
                .all(partition, opts.folded, limit);
        }
        if (opts?.prefix) {
            const escaped = opts.prefix.replace(/[%_]/g, "");
            return this.db
                .prepare(`SELECT term, folded_term AS foldedTerm, df
           FROM retrieval_vocabulary
           WHERE partition = ? AND (term LIKE ? OR folded_term LIKE ?)
           ORDER BY df DESC, term ASC LIMIT ?`)
                .all(partition, `${escaped}%`, `${escaped}%`, limit);
        }
        return this.db
            .prepare(`SELECT term, folded_term AS foldedTerm, df
         FROM retrieval_vocabulary
         WHERE partition = ?
         ORDER BY df DESC, term ASC LIMIT ?`)
            .all(partition, limit);
    }
    /** Return Explore summaries for records in the authorized partition (all, by id, or Top-N). */
    async getExploreSummaries(access, opts) {
        access.assertCurrent();
        await this.syncIfNeeded(access);
        const partition = partitionKey(access.scope);
        const ids = opts?.ids?.filter((id) => typeof id === "string" && id.length > 0);
        const pageJoin = opts?.recordKind === "page"
            ? `JOIN vault_indexed_records r
             ON r.partition = explore_summaries.partition
            AND r.record_id = explore_summaries.source_id
            AND r.kind = 'page'
            AND r.lifecycle = 'active'`
            : "";
        const rows = ids && ids.length > 0
            ? this.db
                .prepare(`SELECT source_id, title, summary_json FROM explore_summaries
             ${pageJoin}
             WHERE explore_summaries.partition = ?
               AND source_id IN (${ids.map(() => "?").join(",")})`)
                .all(partition, ...ids)
            : opts?.limit !== undefined
                ? this.db
                    .prepare(`SELECT source_id, title, summary_json FROM explore_summaries
               ${pageJoin}
               WHERE explore_summaries.partition = ?
               ORDER BY updated_ms DESC, source_id ASC LIMIT ?`)
                    .all(partition, Math.max(0, Math.min(2000, Math.floor(opts.limit))))
                : this.db
                    .prepare(`SELECT source_id, title, summary_json FROM explore_summaries
               ${pageJoin}
               WHERE explore_summaries.partition = ?`)
                    .all(partition);
        return rows.map((r) => ({
            sourceId: r.source_id,
            title: r.title,
            terms: JSON.parse(r.summary_json),
        }));
    }
    /** Rebuild the Vault Explore graph projection for `access.scope` (maintenance or small-library lazy build). */
    async reconcileExploreGraph(access, opts) {
        access.assertCurrent();
        await this.syncIfNeeded(access);
        access.assertCurrent();
        const partition = partitionKey(access.scope);
        return reconcileVaultExploreGraph(this.db, partition, {
            ...opts,
            layoutContext: {
                aclHash16: exploreAclHash16(access.storeKey, access.agentId),
                allScope: access.canReadLibrary !== true,
            },
        });
    }
    /**
     * O-10 read-through layout cache. The service supplies the already
     * ACL-filtered visible nodes/edges plus a normalized view key; a hit is an
     * index point read, a miss computes once and stores with a 64-row LRU cap.
     */
    async exploreLayout(access, request) {
        access.assertCurrent();
        await this.syncIfNeeded(access);
        access.assertCurrent();
        return resolveExploreLayout(this.db, {
            kind: "explore",
            partition: partitionKey(access.scope),
            request,
        });
    }
    /** Read the precomputed Vault community layer; never builds the graph. */
    async exploreOverview(access, opts) {
        access.assertCurrent();
        await this.syncIfNeeded(access);
        access.assertCurrent();
        return queryVaultExploreOverview(this.db, partitionKey(access.scope), opts);
    }
    /** Expand a Vault cluster or a node's bounded neighbourhood from the projection. */
    async exploreExpand(access, opts) {
        access.assertCurrent();
        await this.syncIfNeeded(access);
        access.assertCurrent();
        return queryVaultExploreExpand(this.db, partitionKey(access.scope), opts);
    }
    /** Point-read one precomputed Vault edge. */
    async exploreEdgeSummary(access, fromId, toId) {
        access.assertCurrent();
        await this.syncIfNeeded(access);
        access.assertCurrent();
        return queryVaultExploreEdge(this.db, partitionKey(access.scope), fromId, toId);
    }
    /** Paginate the precomputed Vault page graph (O-4 node layer). */
    async exploreNodesPage(access, opts) {
        access.assertCurrent();
        await this.syncIfNeeded(access);
        access.assertCurrent();
        return queryVaultExploreNodesPage(this.db, partitionKey(access.scope), opts);
    }
    /** O-5 one-hop ego graph around an active claim. */
    async exploreClaimEgo(access, opts) {
        access.assertCurrent();
        await this.syncIfNeeded(access);
        access.assertCurrent();
        return queryVaultClaimEgo(this.db, partitionKey(access.scope), opts);
    }
    /** Shared active claims between two Vault pages, for the O-4 evidence drawer. */
    async exploreSharedClaims(access, fromId, toId, limit = 30) {
        access.assertCurrent();
        await this.syncIfNeeded(access);
        access.assertCurrent();
        return queryVaultPageSharedClaims(this.db, partitionKey(access.scope), fromId, toId, limit);
    }
    /**
     * Read-only co-occurrence evidence: return up to `limit` chunks of one
     * partition-scoped source whose body/heading/title match `term`.
     */
    async exploreSnippets(access, sourceId, term, limit = 5) {
        access.assertCurrent();
        const query = term.trim();
        if (!query || !sourceId) {
            return [];
        }
        await this.syncIfNeeded(access);
        access.assertCurrent();
        const partition = partitionKey(access.scope);
        const safeLimit = Math.max(1, Math.min(10, Math.floor(limit)));
        const rows = this.db
            .prepare(`SELECT rowid, chunk_id, title, aliases, heading, start_line, end_line,
                spans_json, source_hash, updated_ms
         FROM chunks WHERE partition = ? AND source_id = ? ORDER BY rowid ASC`)
            .all(partition, sourceId);
        if (rows.length === 0) {
            return [];
        }
        const hydrated = this.hydrateChunks(access, rows.map((row) => ({ chunkId: row.chunk_id, expectedHash: row.source_hash })));
        const hydratedById = new Map(hydrated.map((chunk) => [chunk.chunkId, chunk]));
        const tempRows = [];
        for (const row of rows) {
            const chunk = hydratedById.get(row.chunk_id);
            if (!chunk) {
                continue;
            }
            tempRows.push({
                rowid: row.rowid,
                chunkId: row.chunk_id,
                sourceKind: "vault",
                sourceId,
                title: row.title,
                aliases: row.aliases,
                heading: row.heading,
                startLine: row.start_line,
                endLine: row.end_line,
                spansJson: row.spans_json,
                sourceHash: row.source_hash,
                updatedMs: row.updated_ms,
                titleTok: await tokenizeForIndex(row.title),
                aliasesTok: await tokenizeForIndex(row.aliases),
                headingTok: await tokenizeForIndex(row.heading),
                bodyTok: await tokenizeForIndex(chunk.text),
            });
        }
        if (tempRows.length === 0) {
            return [];
        }
        access.assertCurrent();
        const res = await queryFilteredTempFtsBm25(this.db, {
            rows: tempRows,
            query,
            mode: "all",
            limit: safeLimit,
            offset: 0,
        });
        const out = [];
        for (const hit of res.hits) {
            const chunk = hydratedById.get(hit.chunkId);
            if (chunk) {
                out.push({ ...chunk, score: hit.score, bm25: hit.bm25 });
            }
        }
        return out.slice(0, safeLimit);
    }
    /** Return authorized readable Vault Markdown files for exact/regex `match` search. */
    async listReadableTargets(access) {
        access.assertCurrent();
        const partition = partitionKey(access.scope);
        const res = await this.vault.records(access, { limit: 10_000 });
        return res.records.map((rec) => ({
            id: rec.id,
            sourceKind: "vault",
            path: path.join(this.vaultDir, partition, rec.path),
            relPath: rec.path,
            title: rec.title,
        }));
    }
    /** List `evidence_anchors` rows in the caller's authorized partition. */
    listEvidenceAnchors(access, opts) {
        access.assertCurrent();
        const partition = partitionKey(access.scope);
        if (opts?.recordIds !== undefined) {
            return listEvidenceAnchorsByRecordIds(this.db, partition, opts.recordIds);
        }
        const rows = (opts?.recordId
            ? this.db
                .prepare(`SELECT anchor_id, partition, record_id, source_kind, source_id, path, sha256,
                      start_byte, end_byte, start_line, end_line, quote, state, similarity,
                      relocated_start_byte, relocated_end_byte, relocated_start_line, relocated_end_line, checked_at
               FROM evidence_anchors WHERE partition = ? AND record_id = ? ORDER BY anchor_id`)
                .all(partition, opts.recordId)
            : this.db
                .prepare(`SELECT anchor_id, partition, record_id, source_kind, source_id, path, sha256,
                      start_byte, end_byte, start_line, end_line, quote, state, similarity,
                      relocated_start_byte, relocated_end_byte, relocated_start_line, relocated_end_line, checked_at
               FROM evidence_anchors WHERE partition = ? ORDER BY record_id, anchor_id`)
                .all(partition));
        return rows.map((r) => ({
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
        }));
    }
    /** Insert or update `evidence_anchors` rows in `state.sqlite` for `access.scope`. */
    upsertEvidenceAnchors(access, anchors) {
        access.assertCurrent();
        const partition = partitionKey(access.scope);
        const now = new Date().toISOString();
        runImmediateTx(this.db, () => {
            const stmt = this.db.prepare(`INSERT INTO evidence_anchors (
          anchor_id, partition, record_id, source_kind, source_id, path, sha256,
          start_byte, end_byte, start_line, end_line, quote, state,
          similarity, relocated_start_byte, relocated_end_byte, relocated_start_line, relocated_end_line,
          checked_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(anchor_id) DO UPDATE SET
          record_id = excluded.record_id,
          source_kind = excluded.source_kind,
          source_id = excluded.source_id,
          path = excluded.path,
          sha256 = excluded.sha256,
          start_byte = excluded.start_byte,
          end_byte = excluded.end_byte,
          start_line = excluded.start_line,
          end_line = excluded.end_line,
          quote = excluded.quote,
          state = excluded.state,
          similarity = excluded.similarity,
          relocated_start_byte = excluded.relocated_start_byte,
          relocated_end_byte = excluded.relocated_end_byte,
          relocated_start_line = excluded.relocated_start_line,
          relocated_end_line = excluded.relocated_end_line,
          checked_at = excluded.checked_at,
          updated_at = excluded.updated_at`);
            for (const a of anchors) {
                stmt.run(a.anchorId, partition, a.recordId ?? "", a.sourceKind, a.sourceId, a.path, a.sha256, a.startByte, a.endByte, a.startLine, a.endLine, a.quote, a.state ?? "unverified", a.similarity ?? null, a.relocatedStartByte ?? null, a.relocatedEndByte ?? null, a.relocatedStartLine ?? null, a.relocatedEndLine ?? null, a.checkedAt ?? null, now);
            }
        });
    }
    /**
     * Reconcile `evidence_anchors` for `access.scope`, reading `"vault"` artifacts via
     * `PublicationFiles` (enforcing full ancestor-directory `realpath` containment) and
     * applying `libraryTargets` for `"library"` anchors.
     */
    async reconcileAnchors(access, libraryTargets = {}, opts) {
        access.assertCurrent();
        const partition = partitionKey(access.scope);
        const files = new PublicationFiles(this.vault.vaultRoot);
        const updated = await reconcileStoreAnchors(this.db, (anchor) => {
            if (anchor.sourceKind === "library") {
                const byId = libraryTargets[anchor.anchorId];
                if (byId) {
                    return byId;
                }
                const byKey = libraryTargets[`${anchor.sourceId}|${anchor.path}`];
                if (byKey) {
                    return byKey;
                }
                return { reachable: false, exists: false, text: null, sha256: null };
            }
            const normRel = anchor.path.replace(/\\/g, "/").replace(/^\/+/, "");
            if (!normRel || normRel.includes("..") || normRel.includes("\0")) {
                return { reachable: true, exists: false, text: null, sha256: null };
            }
            try {
                const raw = files.read(`${partition}/${normRel}`, false, "artifact");
                if (raw === null) {
                    return { reachable: true, exists: false, text: null, sha256: null };
                }
                return {
                    reachable: true,
                    exists: true,
                    text: raw.replace(/\r\n?/g, "\n"),
                    sha256: digest(raw),
                };
            }
            catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                if (msg.includes("Unsafe publication") ||
                    err.code === "ENOENT" ||
                    err.code === "ENOTDIR") {
                    return { reachable: true, exists: false, text: null, sha256: null };
                }
                return { reachable: false, exists: false, text: null, sha256: null };
            }
        }, { partition, recordId: opts?.recordId });
        if (updated.length > 0) {
            this.emitChanged(partition, "anchors-reconciled", { count: updated.length });
        }
        return updated;
    }
    /** Append a `session_activity` audit row in `state.sqlite`. */
    logActivity(access, input) {
        access.assertCurrent();
        this.recordActivityRow(access, input.action, input.summary, input.detail);
    }
    /** Query `session_activity` rows strictly within `access.scope`. */
    listActivity(access, opts) {
        access.assertCurrent();
        const partition = partitionKey(access.scope);
        const limit = Math.max(1, Math.min(500, Math.floor(opts?.limit ?? 50)));
        const offset = Math.max(0, Math.floor(opts?.offset ?? 0));
        const rows = this.db
            .prepare(`SELECT id, partition, agent_id, session_id, session_key, source, action, summary, detail_json, created_at
         FROM session_activity
         WHERE partition = ?
         ORDER BY id DESC LIMIT ? OFFSET ?`)
            .all(partition, limit, offset);
        return rows.map((r) => ({
            id: r.id,
            partition: r.partition,
            agentId: r.agent_id,
            ...(r.session_id ? { sessionId: r.session_id } : {}),
            ...(r.session_key ? { sessionKey: r.session_key } : {}),
            source: r.source,
            action: r.action,
            summary: r.summary,
            ...(r.detail_json ? { detail: JSON.parse(r.detail_json) } : {}),
            createdAt: r.created_at,
        }));
    }
    /** Close `LiveState` watchers and SQLite handle cleanly. */
    async close() {
        await this.liveState.close();
        this.db.close();
    }
}
export { buildExploreSummary };
//# sourceMappingURL=host.js.map