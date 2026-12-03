import { createHash } from "node:crypto";
import { canonicalJson, parseMarkdownRecord, updateFrontmatterYaml, } from "./model.js";
/** Map the agent-facing claim shape to the existing single-item `remember` payload. */
export function toRememberInput(input) {
    const claim = input.claim;
    return {
        requestId: input.requestId,
        ...(input.expectedVaultId ? { expectedVaultId: input.expectedVaultId } : {}),
        expectedOntologyFingerprint: input.expectedOntologyFingerprint,
        ...(input.attribution ? { attribution: input.attribution } : {}),
        items: [
            {
                kind: claim.kind,
                text: claim.text,
                ...(claim.entities ? { entities: claim.entities } : {}),
                ...(claim.subject !== undefined ? { subject: claim.subject } : {}),
                ...(claim.about !== undefined ? { about: claim.about } : {}),
                ...(claim.inferSubject !== undefined ? { infer_subject: claim.inferSubject } : {}),
                ...(claim.origin !== undefined ? { origin: claim.origin } : {}),
                ...(claim.occurredAt !== undefined ? { occurred_at: claim.occurredAt } : {}),
                ...(claim.dueAt !== undefined ? { due_at: claim.dueAt } : {}),
                ...(claim.validFrom !== undefined ? { valid_from: claim.validFrom } : {}),
                ...(claim.validUntil !== undefined ? { valid_until: claim.validUntil } : {}),
                ...(claim.expiresAt !== undefined ? { expires_at: claim.expiresAt } : {}),
                ...(claim.owner !== undefined ? { owner: claim.owner } : {}),
                ...(claim.attribution !== undefined ? { attribution: claim.attribution } : {}),
                ...(claim.evidence !== undefined ? { evidence: claim.evidence } : {}),
                ...(claim.dependencies !== undefined ? { dependencies: claim.dependencies } : {}),
            },
        ],
    };
}
const normalize = (value) => value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
/** Stable merge identity for retained evidence: path, hash, and range (quote excluded). */
export function evidenceKey(evidence) {
    return [
        evidence.path,
        evidence.sha256,
        evidence.startLine ?? evidence.start_line ?? "",
        evidence.endLine ?? evidence.end_line ?? "",
        evidence.startByte ?? evidence.start_byte ?? "",
        evidence.endByte ?? evidence.end_byte ?? "",
    ].join("|");
}
/** Append retained evidence while dropping exact duplicates (path/hash/range). */
export function mergeEvidence(existing, additions) {
    const seen = new Set(existing.map(evidenceKey));
    const merged = [...existing];
    for (const evidence of additions) {
        const key = evidenceKey(evidence);
        if (!seen.has(key)) {
            seen.add(key);
            merged.push(evidence);
        }
    }
    return merged;
}
/** Add/remove aliases case-insensitively, preserving the original spelling of survivors. */
export function applyAliasChanges(existing, changes) {
    const addKeys = new Set((changes.add ?? []).map(normalize).filter(Boolean));
    const removeKeys = new Set((changes.remove ?? []).map(normalize).filter(Boolean));
    for (const key of addKeys) {
        if (removeKeys.has(key)) {
            throw new Error(`Alias "${key}" cannot be added and removed in the same request.`);
        }
    }
    const aliases = existing.filter((alias) => !removeKeys.has(normalize(alias)));
    const present = new Set(aliases.map(normalize));
    for (const alias of changes.add ?? []) {
        const key = normalize(alias);
        if (key && !present.has(key)) {
            present.add(key);
            aliases.push(alias);
        }
    }
    return aliases;
}
/** True when an alias carries a typed identity key such as `email:<address>`. */
export function isIdentityAlias(alias) {
    return /^[a-z][a-z0-9_-]*:\S+$/i.test(alias.trim());
}
/**
 * Build a metadata-only revision: revision/updated_at plus the supplied annotation, entity,
 * evidence, and alias changes. Body, title, and lifecycle are never rewritten.
 */
export function buildAnnotationRevision(previous, changes, now = new Date().toISOString()) {
    const updates = {
        revision: previous.revision + 1,
        updated_at: now,
    };
    const removals = [];
    if (changes.annotations) {
        for (const [key, value] of Object.entries(changes.annotations)) {
            if (value !== undefined) {
                updates[key] = value;
            }
        }
    }
    if (changes.entities !== undefined) {
        if (changes.entities.length > 0) {
            updates.entities = changes.entities;
        }
        else {
            removals.push("entities");
        }
    }
    if (changes.addEvidence?.length) {
        updates.evidence = mergeEvidence(previous.metadata.evidence ?? [], changes.addEvidence);
    }
    if (changes.aliases) {
        const aliases = applyAliasChanges(previous.metadata.aliases ?? [], changes.aliases);
        if (aliases.length > 0) {
            updates.aliases = aliases;
        }
        else {
            removals.push("aliases");
        }
    }
    const raw = updateFrontmatterYaml(previous.raw, updates, removals, previous.body);
    return { record: parseMarkdownRecord(raw, previous.path), raw };
}
const canonicalValue = (value) => value === undefined ? "undefined" : canonicalJson(value);
/** True when the requested annotation change would alter at least one stored field. */
export function hasEffectiveAnnotationChanges(previous, changes) {
    if (changes.annotations) {
        for (const [key, value] of Object.entries(changes.annotations)) {
            if (value !== undefined &&
                canonicalValue(previous.metadata[key]) !== canonicalValue(value)) {
                return true;
            }
        }
    }
    if (changes.entities !== undefined &&
        canonicalValue(previous.metadata.entities ?? []) !== canonicalValue(changes.entities)) {
        return true;
    }
    if (changes.addEvidence?.length &&
        mergeEvidence(previous.metadata.evidence ?? [], changes.addEvidence).length >
            (previous.metadata.evidence ?? []).length) {
        return true;
    }
    if (changes.aliases) {
        const aliases = applyAliasChanges(previous.metadata.aliases ?? [], changes.aliases);
        if (canonicalValue(aliases) !== canonicalValue(previous.metadata.aliases ?? [])) {
            return true;
        }
    }
    return false;
}
function pageNameKey(page) {
    return [page.id, page.title, ...(page.metadata.aliases ?? [])]
        .map((name) => normalize(name))
        .filter((name) => name.length > 0);
}
/**
 * Capitalized role and business terms that are not names, so a bare mention of
 * "AI" or "HR" never links a claim to a same-named page.
 */
const ROLE_AND_TERM_TOKENS = new Set([
    "ceo", "cfo", "cto", "coo", "cmo", "cpo", "cro", "vp", "svp", "evp", "gm", "pm",
    "hr", "qa", "ops", "api", "sdk", "ai", "ml", "mvp", "kpi", "okr", "okrs", "arr",
    "mrr", "ipo", "loi", "nda", "saas", "b2b", "b2c", "pr", "ui", "ux", "q1", "q2",
    "q3", "q4", "h1", "h2", "fy", "eod", "eow", "asap", "faq", "tbd", "n/a",
]);
const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
/** Names that are safe to look for: at least two characters and not a bare role term. */
function isMentionName(name) {
    return name.length >= 2 && (/\s/u.test(name) || !ROLE_AND_TERM_TOKENS.has(name));
}
/** Token-boundary match so "AI" never matches "email" and "Al" never matches "also". */
function mentionsName(text, name) {
    return new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegExp(name)}(?![\\p{L}\\p{N}_])`, "u").test(text);
}
function matchHint(activePages, hint) {
    const needle = normalize(hint);
    if (!needle) {
        return { ambiguous: false };
    }
    const matches = activePages.filter((page) => pageNameKey(page).includes(needle));
    if (matches.length === 1) {
        return { page: matches[0], ambiguous: false };
    }
    return { ambiguous: matches.length > 1 };
}
function matchedEntityMentions(entityPages, body) {
    const text = normalize(body);
    const matches = new Map();
    for (const page of entityPages) {
        const names = [page.title, ...(page.metadata.aliases ?? [])]
            .map((name) => normalize(name))
            .filter(isMentionName);
        if (names.some((name) => mentionsName(text, name))) {
            matches.set(page.id, page);
        }
    }
    return [...matches.values()];
}
/**
 * Decide one unlinked claim's subject with zero model calls, in priority order:
 * its recorded source page, the one active page its `subject_hint` names, then the
 * one entity page its body names with no competing entity.
 */
export function planRelink(record, activePages, entityPages) {
    const sourceId = record.metadata.source_page;
    if (sourceId) {
        const source = activePages.find((page) => page.id === sourceId);
        if (source) {
            return { record, outcome: "linked", tier: "page", subject: source };
        }
    }
    let hintAmbiguous = false;
    const hint = record.metadata.subject_hint;
    if (hint) {
        const matched = matchHint(activePages, hint);
        if (matched.page) {
            return { record, outcome: "linked", tier: "hint", subject: matched.page };
        }
        hintAmbiguous = matched.ambiguous;
    }
    const mentions = matchedEntityMentions(entityPages, record.body);
    if (mentions.length === 1) {
        return { record, outcome: "linked", tier: "mention", subject: mentions[0] };
    }
    if (mentions.length > 1) {
        return { record, outcome: "ambiguous", reason: "ambiguous_mention" };
    }
    if (hintAmbiguous) {
        return { record, outcome: "ambiguous", reason: "ambiguous_hint" };
    }
    return { record, outcome: "no_subject", reason: "no_page" };
}
/** Stable request ID per claim revision + subject, so an interrupted relink replays its publish. */
export function relinkRequestId(record, subjectId) {
    const bytes = createHash("sha256")
        .update("memory-sag-relink\0")
        .update(record.id)
        .update("\0")
        .update(String(record.revision))
        .update("\0")
        .update(subjectId)
        .digest()
        .subarray(0, 16);
    bytes[6] = (bytes[6] & 0x0f) | 0x80;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = bytes.toString("hex");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
//# sourceMappingURL=structured-ops.js.map