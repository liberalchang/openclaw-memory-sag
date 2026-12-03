import { buildLifecycleRevision, computeLifecycleImpact, mergeRedirects, } from "./lifecycle.js";
import { canonicalJson, digest, hashMatches, parseMarkdownRecord, updateFrontmatterYaml, } from "./model.js";
const LIFECYCLE_REQUEST_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
/**
 * Lifecycle mutations persist their request id in `lifecycle_change` and `merged_from`,
 * whose stored patterns only accept a UUID; reject anything else before publishing.
 */
export function assertLifecycleRequestId(requestId) {
    if (requestId === undefined) {
        return;
    }
    if (!LIFECYCLE_REQUEST_ID.test(requestId)) {
        throw new Error("Lifecycle actions require a lowercase UUID requestId. No publication accepted.");
    }
}
/** True when `actual` starts with a 16-64 character lowercase hex prefix `expected`. */
export function hashPrefixMatches(actual, expected) {
    const a = actual.trim().toLowerCase();
    const e = expected.trim().toLowerCase();
    return a.length === 64 && /^[a-f0-9]{64}$/.test(a) && e.length >= 16 && e.length <= 64 && /^[a-f0-9]+$/.test(e) && a.startsWith(e);
}
function fenceMatches(record, fence) {
    return (record.revision === fence.expectedRevision &&
        (hashMatches(record.hash, fence.expectedHash) ||
            hashPrefixMatches(record.hash, fence.expectedHash)));
}
/** Resolve and check one exact record fence. */
export function assertRecordFence(records, fence, role, opts = {}) {
    const matches = records.filter((r) => r.id === fence.id);
    const record = matches.length === 1 ? matches[0] : undefined;
    if (!record ||
        !record.valid ||
        (opts.kind !== undefined && record.kind !== opts.kind) ||
        (opts.requireActive && record.lifecycle !== "active") ||
        (opts.lifecycle !== undefined && record.lifecycle !== opts.lifecycle) ||
        !fenceMatches(record, fence)) {
        throw new Error(`${role} record is unavailable, invalid, of the wrong kind/lifecycle, or changed: ${fence.id}. No publication accepted.`);
    }
    return record;
}
const normalize = (value) => value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
const evidenceLine = (value, key) => {
    if (value && typeof value === "object") {
        const entry = value;
        return entry[key] ?? entry[key === "start_line" ? "startLine" : "endLine"] ?? null;
    }
    return null;
};
const evidenceKey = (evidence) => JSON.stringify([
    evidence.path,
    evidence.sha256,
    evidenceLine(evidence, "start_line"),
    evidenceLine(evidence, "end_line"),
]);
/** Convert a Vault evidence citation into the subset persisted in `merged_from.added.evidence`. */
function addedEvidence(evidence) {
    return evidence.map((e) => {
        const start = evidenceLine(e, "start_line");
        const end = evidenceLine(e, "end_line");
        return {
            path: e.path,
            sha256: e.sha256,
            ...(typeof start === "number" ? { start_line: start } : {}),
            ...(typeof end === "number" ? { end_line: end } : {}),
        };
    });
}
/** Rewrite one record's frontmatter transactionally and reparse it. */
function rewriteRecord(previous, set, remove = [], body = previous.body) {
    const raw = updateFrontmatterYaml(previous.raw, set, remove, body);
    return parseMarkdownRecord(raw, previous.path);
}
/**
 * Plan superseding 1-25 active claims by one existing claim, or undo a supersession this
 * tool performed. The superseding claim is never rewritten.
 */
export function planSupersede(records, current, input, actor) {
    if (input.superseded.length < 1 || input.superseded.length > 25) {
        throw new Error("supersede accepts between 1 and 25 superseded claims.");
    }
    const ids = input.superseded.map((fence) => fence.id);
    if (new Set(ids).size !== ids.length) {
        throw new Error("Each superseded claim may be listed once. No publication accepted.");
    }
    if (ids.includes(input.by.id)) {
        throw new Error("A claim cannot supersede itself. No publication accepted.");
    }
    const exact = (fence, role) => {
        const matches = records.filter((r) => r.id === fence.id);
        const record = matches.length === 1 ? matches[0] : undefined;
        if (!record ||
            !record.valid ||
            record.kind !== "claim" ||
            !fenceMatches(record, fence)) {
            throw new Error(`${role} claim unavailable, not a claim, invalid or changed: ${fence.id}. Reread it and retry with a new request. No publication accepted.`);
        }
        return record;
    };
    const by = exact(input.by, "Superseding");
    const change = { reason: input.reason, requestId: input.requestId };
    if (input.undo) {
        const changes = input.superseded.map((fence) => {
            const record = exact(fence, "Superseded");
            if (record.lifecycle !== "superseded" || record.metadata.superseded_by !== by.id) {
                throw new Error(`${record.title} (${record.id}) is not superseded by ${by.id}. No publication accepted.`);
            }
            if (by.metadata.supersedes === record.id) {
                throw new Error(`${record.title} (${record.id}) was replaced by sag_correct, which wrote ${by.id} as its new version. Correct or withdraw ${by.id} instead. No publication accepted.`);
            }
            return {
                before: record,
                after: buildLifecycleRevision(record, "active", change, actor),
            };
        });
        return { by, changes };
    }
    if (!current.some((r) => r.id === by.id)) {
        throw new Error(`Superseding claim ${by.title} (${by.id}) is not current in this scope: it is ${by.lifecycle}, expired, or depends on an unavailable record. No publication accepted.`);
    }
    const redirects = mergeRedirects(records);
    const subjects = (record) => [...(record.metadata.entities ?? []), ...(record.metadata.source_page ? [record.metadata.source_page] : [])].map((id) => redirects.get(id) ?? id);
    const shared = new Set(subjects(by));
    const changes = input.superseded.map((fence) => {
        const record = exact(fence, "Superseded");
        if (record.lifecycle !== "active") {
            throw new Error(`${record.title} (${record.id}) is ${record.lifecycle}, not active. A superseded claim keeps its first replacement; undo that supersession first. No publication accepted.`);
        }
        if (!subjects(record).some((id) => shared.has(id))) {
            throw new Error(`${record.title} (${record.id}) shares no linked page with ${by.title} (${by.id}), so they may not be about the same subject. Link both to the page they are about first. No publication accepted.`);
        }
        return {
            before: record,
            after: buildLifecycleRevision(record, "superseded", change, actor, by.id),
        };
    });
    const impacts = ids.map((id) => computeLifecycleImpact(records, id));
    const hidden = impacts.findIndex((impact) => impact.items.some((item) => item.id === by.id));
    if (hidden !== -1) {
        const record = changes[hidden].before;
        throw new Error(`${by.title} (${by.id}) depends on ${record.title} (${record.id}), directly or through its dependents, so superseding it would hide the replacement too. No publication accepted.`);
    }
    const items = [
        ...new Map(impacts
            .flatMap((impact) => impact.items)
            .filter((item) => !ids.includes(item.id))
            .map((item) => [item.id, item])).values(),
    ];
    return {
        by,
        changes,
        impact: { ...impacts[0], items, total: items.length },
    };
}
const sameJson = (a, b) => canonicalJson(a) === canonicalJson(b);
/**
 * Plan merging an absorbed page into a survivor of the same type. Bodies are never combined;
 * the survivor gains the absorbed page's names, tags, missing fields and evidence.
 */
export function planMerge(survivor, absorbed, input, change) {
    if (survivor.id === absorbed.id) {
        throw new Error("A page cannot be merged into itself. No publication accepted.");
    }
    if (survivor.kind !== "page" || absorbed.kind !== "page") {
        throw new Error("Only pages can be merged. No publication accepted.");
    }
    if (survivor.lifecycle !== "active" || absorbed.lifecycle !== "active") {
        throw new Error("Merge requires two active pages. No publication accepted.");
    }
    if (survivor.type !== absorbed.type) {
        throw new Error("Merge requires pages of the same type. No publication accepted.");
    }
    if (absorbed.metadata.merged_into === survivor.id ||
        survivor.metadata.merged_into === absorbed.id) {
        throw new Error("Merge would form a cycle. No publication accepted.");
    }
    const s = survivor.metadata;
    const a = absorbed.metadata;
    const title = input.title ?? survivor.title;
    const existing = (s.aliases ?? []).filter((alias) => normalize(alias) !== normalize(title));
    const known = new Set([normalize(title), ...existing.map(normalize)]);
    const aliases = [];
    for (const name of [
        absorbed.title,
        ...(a.aliases ?? []),
        ...(title !== survivor.title ? [survivor.title] : []),
    ]) {
        if (!known.has(normalize(name))) {
            known.add(normalize(name));
            aliases.push(name);
        }
    }
    if (existing.length + aliases.length > 100) {
        throw new Error("The merged page would have more than 100 aliases. No publication accepted.");
    }
    const tags = (a.tags ?? []).filter((tag) => !(s.tags ?? []).includes(tag));
    const fields = Object.keys(a.fields ?? {}).filter((key) => !Object.hasOwn(s.fields ?? {}, key));
    const fieldConflicts = Object.keys(a.fields ?? {}).filter((key) => Object.hasOwn(s.fields ?? {}, key) && !sameJson(s.fields[key], a.fields[key]));
    const seen = new Set((s.evidence ?? []).map(evidenceKey));
    const evidence = [];
    for (const entry of [...(a.evidence ?? []), ...(input.evidence ?? [])]) {
        const key = evidenceKey(entry);
        if (!seen.has(key)) {
            seen.add(key);
            evidence.push(entry);
        }
    }
    const added = {
        aliases,
        tags,
        fields,
        evidence: addedEvidence(evidence),
    };
    const mergedFrom = [
        ...(s.merged_from ?? []),
        { id: absorbed.id, request_id: change.requestId, at: change.at, added },
    ];
    if (mergedFrom.length > 100) {
        throw new Error("A page can record at most 100 merges. No publication accepted.");
    }
    const survivorSet = {
        revision: survivor.revision + 1,
        updated_at: change.at,
        merged_from: mergedFrom,
        ...(title !== survivor.title ? { title } : {}),
        ...(aliases.length || existing.length !== (s.aliases ?? []).length
            ? { aliases: [...existing, ...aliases] }
            : {}),
        ...(tags.length ? { tags: [...(s.tags ?? []), ...tags] } : {}),
        ...(fields.length
            ? {
                fields: {
                    ...s.fields,
                    ...Object.fromEntries(fields.map((key) => [key, a.fields[key]])),
                },
            }
            : {}),
        ...(evidence.length ? { evidence: [...(s.evidence ?? []), ...evidence] } : {}),
    };
    return {
        survivor: rewriteRecord(survivor, survivorSet, [], input.body ?? survivor.body),
        absorbed: rewriteRecord(absorbed, {
            revision: absorbed.revision + 1,
            updated_at: change.at,
            lifecycle: "merged",
            merged_into: survivor.id,
            lifecycle_change: {
                reason: change.reason,
                at: change.at,
                actor: change.actor,
                request_id: change.requestId,
            },
        }),
        aliases,
        fieldConflicts,
    };
}
/** Plan restoring a merged page and removing only what the corresponding merge added. */
export function planUnmerge(survivor, merged, change) {
    if (merged.lifecycle !== "merged" || merged.metadata.merged_into !== survivor.id) {
        throw new Error(`${merged.title} (${merged.id}) is not merged into ${survivor.title} (${survivor.id}). No publication accepted.`);
    }
    if (survivor.lifecycle !== "active") {
        throw new Error(`${survivor.title} (${survivor.id}) is not active. No publication accepted.`);
    }
    const s = survivor.metadata;
    const entry = s.merged_from?.find((candidate) => candidate.id === merged.id);
    if (!entry) {
        throw new Error(`${survivor.title} has no merge record for ${merged.id}. No publication accepted.`);
    }
    const aliases = (s.aliases ?? []).filter((alias) => !entry.added.aliases.includes(alias));
    const tags = (s.tags ?? []).filter((tag) => !entry.added.tags.includes(tag));
    const fields = Object.fromEntries(Object.entries(s.fields ?? {}).filter(([key, value]) => !entry.added.fields.includes(key) || !sameJson(value, merged.metadata.fields?.[key])));
    const addedEvidenceKeys = new Set(entry.added.evidence.map((e) => evidenceKey(e)));
    const evidence = (s.evidence ?? []).filter((e) => !addedEvidenceKeys.has(evidenceKey(e)));
    const rest = (s.merged_from ?? []).filter((candidate) => candidate.id !== merged.id);
    const survivorSet = {
        revision: survivor.revision + 1,
        updated_at: change.at,
        ...(s.aliases ? { aliases } : {}),
        ...(s.tags ? { tags } : {}),
        ...(s.fields ? { fields } : {}),
        ...(s.evidence ? { evidence } : {}),
        ...(rest.length ? { merged_from: rest } : {}),
    };
    return {
        survivor: rewriteRecord(survivor, survivorSet, rest.length ? [] : ["merged_from"]),
        absorbed: rewriteRecord(merged, {
            revision: merged.revision + 1,
            updated_at: change.at,
            lifecycle: "active",
            lifecycle_change: {
                reason: change.reason,
                at: change.at,
                actor: change.actor,
                request_id: change.requestId,
            },
        }, ["merged_into"]),
        aliases: (s.aliases ?? []).filter((alias) => entry.added.aliases.includes(alias)),
    };
}
const assertBoundedStrings = (values, maxItems, maxLength, label) => {
    if (!values) {
        return;
    }
    if (values.length > maxItems) {
        throw new Error(`recall ${label} accepts at most ${maxItems} entries.`);
    }
    for (const value of values) {
        if (typeof value !== "string" || !value.trim() || value.length > maxLength) {
            throw new Error(`recall ${label} entries must be non-empty strings of at most ${maxLength} characters.`);
        }
    }
};
/** Apply a revision-fenced recall metadata set or clear to one active record. */
export function applyRecall(previous, input, actor) {
    if (previous.lifecycle !== "active" || !previous.valid) {
        throw new Error(`Recall target "${previous.id}" is ${previous.lifecycle}, invalid, or unavailable; only active records can carry recall metadata.`);
    }
    if (Boolean(input.set) === Boolean(input.clear)) {
        throw new Error("recall requires exactly one of set or clear; they are mutually exclusive.");
    }
    const now = new Date().toISOString();
    if (input.clear) {
        return rewriteRecord(previous, { revision: previous.revision + 1, updated_at: now }, ["recall"]);
    }
    const summary = input.set.summary;
    if (typeof summary !== "string" || !summary.trim() || summary.length > 500) {
        throw new Error("recall set.summary must be a non-empty string of at most 500 characters.");
    }
    assertBoundedStrings(input.set.triggers, 20, 100, "triggers");
    assertBoundedStrings(input.set.projects, 20, 200, "projects");
    return rewriteRecord(previous, {
        revision: previous.revision + 1,
        updated_at: now,
        recall: {
            summary,
            ...(input.set.triggers ? { triggers: input.set.triggers } : {}),
            ...(input.set.importance ? { importance: input.set.importance } : {}),
            ...(input.set.projects ? { projects: input.set.projects } : {}),
            approved_at: now,
            approved_by: actor.slice(0, 100),
        },
    });
}
function snapshotOf(records) {
    const rows = records
        .filter((record) => record.valid)
        .map((record) => [record.id, record.path, record.revision, record.hash, record.lifecycle])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0])) || String(a[1]).localeCompare(String(b[1])));
    return digest(canonicalJson(rows));
}
function checkMeta(issues, label, actual, expected) {
    if (expected === undefined) {
        return;
    }
    if (expected === null) {
        if (actual !== undefined && actual !== null) {
            issues.push(`Expected ${label} to be absent but found ${String(actual)}.`);
        }
        return;
    }
    if (actual !== expected) {
        issues.push(`Expected ${label} ${expected} but found ${String(actual ?? "absent")}.`);
    }
}
/**
 * Structural verification for at most 100 record expectations. Returns only failures, keyed
 * by record, with a stable snapshot and id-ordered pagination.
 */
export function verifyRecords(records, eligible, input) {
    const snapshot = snapshotOf(records);
    if (input.snapshot && input.snapshot !== snapshot) {
        throw new Error("Verification snapshot changed; rerun verification against the current Vault.");
    }
    const eligibleIds = new Set(eligible.map((record) => record.id));
    const ordered = input.records
        .map((expectation, index) => ({ expectation, index }))
        .sort((a, b) => a.expectation.id.localeCompare(b.expectation.id) || a.index - b.index)
        .map((entry) => entry.expectation);
    const offset = Math.max(0, Math.floor(input.offset ?? 0));
    const limit = Math.max(1, Math.min(50, Math.floor(input.limit ?? 50)));
    const page = ordered.slice(offset, offset + limit);
    const exceptions = [];
    let failed = 0;
    for (const expectation of page) {
        const issues = [];
        const matches = records.filter((record) => record.id === expectation.id);
        if (matches.length === 0) {
            issues.push("Record not found in the current scope.");
        }
        else if (matches.length > 1) {
            issues.push("Record ID is ambiguous: multiple files carry this ID.");
        }
        else {
            const record = matches[0];
            if (!record.valid) {
                issues.push("Record is invalid on disk.");
            }
            if (record.lifecycle === "active" &&
                !eligibleIds.has(record.id)) {
                issues.push("Record is not eligible in the current scope (it depends on an unavailable record or is outside its validity window).");
            }
            if (expectation.expectedLifecycle !== undefined &&
                record.lifecycle !== expectation.expectedLifecycle) {
                issues.push(`Expected lifecycle ${expectation.expectedLifecycle} but found ${record.lifecycle}.`);
            }
            if (expectation.expectedRevision !== undefined &&
                record.revision !== expectation.expectedRevision) {
                issues.push(`Expected revision ${expectation.expectedRevision} but found ${record.revision}.`);
            }
            if (expectation.expectedHash !== undefined) {
                if (!hashPrefixMatches(record.hash, expectation.expectedHash)) {
                    issues.push(`Expected hash prefix ${expectation.expectedHash} but found ${record.hash.slice(0, Math.max(16, expectation.expectedHash.length))}.`);
                }
            }
            const metadata = record.metadata;
            checkMeta(issues, "owner", metadata.owner, expectation.expectedOwner);
            checkMeta(issues, "occurred_at", metadata.occurred_at, expectation.expectedOccurredAt);
            checkMeta(issues, "source_page", metadata.source_page, expectation.expectedSourcePage);
            checkMeta(issues, "from", metadata.from, expectation.expectedFrom);
            checkMeta(issues, "to", metadata.to, expectation.expectedTo);
            checkMeta(issues, "label", metadata.label, expectation.expectedLabel);
            if (expectation.expectedEntities) {
                const actual = metadata.entities ?? [];
                const missing = expectation.expectedEntities.filter((id) => !actual.includes(id));
                if (missing.length) {
                    issues.push(`Missing expected entities: ${missing.join(", ")}.`);
                }
            }
            if (expectation.expectedDependencies) {
                const actual = metadata.dependencies ?? [];
                const missing = expectation.expectedDependencies.filter((id) => !actual.includes(id));
                if (missing.length) {
                    issues.push(`Missing expected dependencies: ${missing.join(", ")}.`);
                }
            }
        }
        if (issues.length) {
            failed += 1;
            exceptions.push({ id: expectation.id, issues });
        }
    }
    return {
        ok: true,
        action: "verify",
        checked: page.length,
        passed: page.length - failed,
        failed,
        exceptions,
        offset,
        nextOffset: offset + page.length < ordered.length ? offset + page.length : null,
        snapshot,
    };
}
//# sourceMappingURL=lifecycle-ops.js.map