import { truncateUtf16Safe } from "./host-compat/text.js";
const LEAN_HIT_TEXT_MAX_CHARS = 1200;
const LEAN_RECORD_BODY_MAX_CHARS = 12_000;
function stripUndefined(obj) {
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
        if (v !== undefined) {
            out[k] = v;
        }
    }
    return out;
}
function trimSearchHit(hit) {
    return stripUndefined({
        chunkId: hit.chunkId,
        sourceKind: hit.sourceKind,
        sourceId: hit.sourceId,
        title: hit.title,
        heading: hit.heading,
        path: hit.path,
        startLine: hit.startLine,
        endLine: hit.endLine,
        sha256: hit.sha256,
        filename: hit.filename,
        page: hit.page,
        sheet: hit.sheet,
        text: truncateUtf16Safe(hit.text, LEAN_HIT_TEXT_MAX_CHARS),
        score: hit.score,
        supersededBy: hit.supersededBy,
        via: hit.via,
        hopFound: hit.hopFound,
        viaTerms: hit.viaTerms,
        contextBefore: hit.contextBefore,
        contextAfter: hit.contextAfter,
        hasEvidenceWarning: hit.hasEvidenceWarning,
        anchorWarnings: hit.anchorWarnings,
    });
}
function trimTemporalReference(ref) {
    return {
        id: ref.id,
        title: ref.title,
        kind: ref.kind,
        type: ref.type,
        lifecycle: ref.lifecycle,
    };
}
function trimChronicleItem(item) {
    return {
        record: trimTemporalReference(item.record),
        date: item.date,
        dateField: item.dateField,
        summary: item.summary,
        entities: item.entities,
    };
}
function trimChronicleOutput(res) {
    return {
        items: res.items.map(trimChronicleItem),
        total: res.total,
        offset: res.offset,
        nextOffset: res.nextOffset,
        snapshot: res.snapshot,
        freshness: res.freshness,
        ...(res.sources ? { sources: res.sources.map(trimTemporalReference) } : {}),
    };
}
/**
 * Project full operation outputs to concise agent-friendly payloads (`leanToolResults`),
 * stripping verbose UI-only trace/byte/raw fields while preserving citations, anchor warnings,
 * and Scorer degradation notices.
 */
export function projectLeanToolResult(operation, fullResult) {
    switch (operation) {
        case "search": {
            const res = fullResult;
            return stripUndefined({
                hits: res.hits.map(trimSearchHit),
                mode: res.mode,
                scope: res.scope,
                backend: res.backend,
                degraded: res.degraded,
                degradedReason: res.degradedReason,
                total: res.total,
                offset: res.offset,
                nextOffset: res.nextOffset,
            });
        }
        case "record": {
            const res = fullResult;
            if (!res.record) {
                return { found: false, record: null, issues: res.issues };
            }
            const { raw: _raw, evidenceAnchors: _anchors, ...rest } = res.record;
            return {
                found: true,
                record: {
                    ...rest,
                    body: truncateUtf16Safe(res.record.body, LEAN_RECORD_BODY_MAX_CHARS),
                },
                issues: res.issues,
            };
        }
        case "records": {
            const res = fullResult;
            return {
                records: res.records.map((r) => stripUndefined({
                    id: r.id,
                    title: r.title,
                    kind: r.kind,
                    type: r.type,
                    path: r.path,
                    lifecycle: r.lifecycle,
                    revision: r.revision,
                    hash: r.hash,
                    updatedAt: r.updatedAt,
                    recordedAt: r.recordedAt,
                    assertionOrigin: r.assertionOrigin,
                    aliases: r.aliases,
                    tags: r.tags,
                    claimKind: r.claimKind,
                    occurredAt: r.occurredAt,
                    dueAt: r.dueAt,
                    excerpt: r.excerpt,
                    hasEvidenceWarning: r.hasEvidenceWarning,
                    anchorWarnings: r.anchorWarnings,
                    supersededBy: r.supersededBy,
                    mergedInto: r.mergedInto,
                    mergedFrom: r.mergedFrom,
                })),
                total: res.total,
                offset: res.offset,
                nextOffset: res.nextOffset,
                facets: res.facets,
                issues: res.issues,
            };
        }
        case "library_list": {
            const res = fullResult;
            return {
                files: res.files.map((f) => stripUndefined({
                    fileId: f.fileId,
                    origin: f.origin,
                    rootId: f.rootId,
                    path: f.path,
                    filename: f.filename,
                    mediaType: f.mediaType,
                    format: f.format,
                    sizeBytes: f.sizeBytes,
                    sha256: f.sha256,
                    stores: f.stores,
                    agents: f.agents,
                    parseStatus: f.parseStatus,
                    pageCount: f.pageCount,
                    issue: f.issue,
                    uploadedAt: f.uploadedAt,
                })),
                mountedRoots: res.mountedRoots,
                total: res.total,
                offset: res.offset,
                nextOffset: res.nextOffset,
            };
        }
        case "library_attach_file": {
            const file = fullResult;
            return stripUndefined({
                fileId: file.fileId,
                origin: file.origin,
                path: file.path,
                filename: file.filename,
                mediaType: file.mediaType,
                format: file.format,
                sizeBytes: file.sizeBytes,
                sha256: file.sha256,
                parseStatus: file.parseStatus,
                pageCount: file.pageCount,
                issue: file.issue,
            });
        }
        case "library_attach": {
            const res = fullResult;
            return stripUndefined({
                requestId: res.requestId,
                state: res.state,
                receivedBytes: res.receivedBytes,
                file: res.file
                    ? projectLeanToolResult("library_attach_file", res.file)
                    : undefined,
            });
        }
        case "remember": {
            const res = fullResult;
            return stripUndefined({
                requestId: res.requestId,
                state: res.state,
                id: res.id,
                path: res.path,
                revision: res.revision,
                hash: res.hash,
                message: res.message,
                recordIds: res.recordIds,
                rememberItems: res.rememberItems,
                ontologyFingerprint: res.ontologyFingerprint,
            });
        }
        case "create_claim": {
            const res = fullResult;
            return stripUndefined({
                ok: res.ok,
                requestId: res.receipt.requestId,
                state: res.receipt.state,
                id: res.id,
                path: res.receipt.path,
                revision: res.receipt.revision,
                hash: res.receipt.hash,
                message: res.receipt.message,
                recordIds: res.recordIds,
                decisions: res.decisions,
                ontologyFingerprint: res.receipt.ontologyFingerprint,
            });
        }
        case "create_relationship":
        case "annotate": {
            const res = fullResult;
            return stripUndefined({
                ok: res.ok,
                requestId: res.receipt.requestId,
                state: res.receipt.state,
                id: res.id,
                path: res.receipt.path,
                revision: res.receipt.revision,
                hash: res.receipt.hash,
                message: res.receipt.message,
                ontologyFingerprint: res.receipt.ontologyFingerprint,
            });
        }
        case "save_page":
        case "edit_body":
        case "correct":
        case "withdraw": {
            const res = fullResult;
            return stripUndefined({
                requestId: res.requestId,
                state: res.state,
                id: res.id,
                path: res.path,
                revision: res.revision,
                hash: res.hash,
                message: res.message,
                targetId: res.targetId,
                replacementId: res.replacementId,
                impact: res.impact,
                budget: res.budget,
                ontologyFingerprint: res.ontologyFingerprint,
            });
        }
        case "timeline":
        case "chronicle_day":
        case "chronicle_since": {
            return trimChronicleOutput(fullResult);
        }
        case "chronicle_last_seen": {
            const res = fullResult;
            return {
                entity: res.entity,
                selection: res.selection,
                last: res.last ? trimChronicleItem(res.last) : null,
                message: res.message,
                snapshot: res.snapshot,
                freshness: res.freshness,
                ...(res.sources ? { sources: res.sources.map(trimTemporalReference) } : {}),
            };
        }
        case "lifecycle": {
            const res = fullResult;
            if (res.action === "verify") {
                return {
                    ok: res.ok,
                    action: res.action,
                    checked: res.checked,
                    passed: res.passed,
                    failed: res.failed,
                    exceptions: res.exceptions.map((exception) => ({
                        id: exception.id,
                        issues: exception.issues,
                    })),
                    offset: res.offset,
                    nextOffset: res.nextOffset,
                    snapshot: res.snapshot,
                };
            }
            return {
                ok: res.ok,
                action: res.action,
                receipt: {
                    state: res.receipt.state,
                    id: res.receipt.id,
                    revision: res.receipt.revision,
                    hash: res.receipt.hash,
                    message: res.receipt.message,
                },
                report: res.report,
            };
        }
        case "extract_section": {
            const res = fullResult;
            return stripUndefined({
                ok: res.ok,
                requestId: res.receipt.requestId,
                state: res.receipt.state,
                id: res.receipt.id,
                path: res.receipt.path,
                revision: res.receipt.revision,
                hash: res.receipt.hash,
                message: res.receipt.message,
                report: res.report,
                ontologyFingerprint: res.receipt.ontologyFingerprint,
            });
        }
        case "reconcile_evidence": {
            const res = fullResult;
            if ("state" in res) {
                return res;
            }
            return stripUndefined({
                ok: res.ok,
                requestId: res.receipt.requestId,
                state: res.receipt.state,
                id: res.receipt.id,
                path: res.receipt.path,
                revision: res.receipt.revision,
                hash: res.receipt.hash,
                message: res.receipt.message,
                report: res.report,
                ontologyFingerprint: res.receipt.ontologyFingerprint,
            });
        }
        case "publish_batch": {
            const res = fullResult;
            return stripUndefined({
                ok: res.ok,
                requestId: res.receipt.requestId,
                state: res.receipt.state,
                id: res.receipt.id,
                path: res.receipt.path,
                revision: res.receipt.revision,
                hash: res.receipt.hash,
                message: res.receipt.message,
                report: res.report,
                ontologyFingerprint: res.receipt.ontologyFingerprint,
            });
        }
        case "source_check":
            return fullResult;
        case "explore":
        case "explore_evidence":
            return fullResult;
        case "scribe_status":
        case "scribe_plan_conversations":
            return fullResult;
        case "scribe_finish_conversation": {
            const res = fullResult;
            return stripUndefined({
                ok: res.ok,
                requestId: res.receipt.requestId,
                state: res.receipt.state,
                id: res.receipt.id,
                path: res.receipt.path,
                revision: res.receipt.revision,
                hash: res.receipt.hash,
                message: res.receipt.message,
                alreadyPublished: res.alreadyPublished,
                sessionKey: res.sessionKey,
                through: res.through,
            });
        }
        default:
            return fullResult;
    }
}
export const leanToolResults = {
    project: projectLeanToolResult,
};
//# sourceMappingURL=tool-results.js.map