import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { AccessDeniedError, partitionKey, resolveFeaturePrincipal, } from "./access.js";
import { validateOutboundUrl } from "./client/network-policy.js";
import { emptyChronicle, emptyLastSeen, lastSeenOutput } from "./chronicle/chronicle.js";
import { parsePluginConfig, redactConfigSecrets, } from "./config/schema.js";
import { evidenceSnippet, resolveEvidenceTerm } from "./explore/evidence.js";
import { buildCrossSourceCommunityEdges } from "./explore/community.js";
import { capExploreEdges, fitExploreToBudget, truncateExploreTitles } from "./explore/budget.js";
import { encodeCompactExplorePayload, fitCompactExploreToBudget, } from "./explore/codec.js";
import { buildExploreGraph, resolveAdaptiveMinScore, } from "./explore/graph.js";
import { buildExploreLayoutViewKey, exploreAclHash16, } from "./explore/layout-cache.js";
import { FEATURE_BUDGET, SAFE_OUTPUT_BUDGET, admitRowsWithinBudget, isPluginJsonValue, truncateExcerpt, truncateTitle, } from "./feature-budget.js";
import { normalizeAgentId } from "./host-compat/openclaw-sdk.js";
import { truncateUtf16Safe } from "./host-compat/text.js";
import { resolvePluginWorkerSdkUrls, setPluginPackageRoot } from "./host-compat/worker.js";
import { LibraryClient } from "./library/client.js";
import { Maintenance } from "./maintenance/index.js";
import { isSecretOrIgnoredPath, validateMountPath } from "./library/mount-guard.js";
import { assertSessionKeyForAgent } from "./vault/conversations.js";
import { isDisposedError, } from "./memory/hook-lifecycle.js";
import { extractHostGeneration, formatLifecycleLog, isMemorySagLifecycleError, MemorySagLifecycleError, } from "./lifecycle.js";
import { registerMemoryIndexHook } from "./memory/index-hook.js";
import { buildMemoryPrompt, RECALL_TOOL_NAMES } from "./memory/prompt.js";
import { createMemorySagProviderRuntime } from "./memory/provider.js";
import { registerRecallGateHook } from "./memory/recall-gate.js";
import { FederatedSearchEngine, hasVaultOnlyFilters } from "./retrieval/federated.js";
import { configureRegexMatch } from "./retrieval/match.js";
import { decodeRecentCursor, encodeRecentCursor, mergeSortedRecent, } from "./recent/cursor.js";
import { createScorer } from "./retrieval/scorer.js";
import { isSchedulable, parseCron } from "./scribes/cron.js";
import { SCRIBE_SKILL_RPC } from "./scribes/skills.js";
import { SCRIBE_RECORD_TOTAL_RPC } from "./scribes/rpc.js";
import { reportScribeSkillProblems, scribeSkillCheckAnswer, } from "./scribes/skills-host.js";
import { StorageClient } from "./storage/client.js";
import { AUTHORITY_REVOKED, AuthorityRevokedError } from "./stores/protocol.js";
import { Stores } from "./stores/stores.js";
import { projectLeanToolResult, stripUndefined, toHostJson } from "./tool-results.js";
import { extractBodyLinkTargets } from "./vault/lifecycle.js";
import { bundledOntologyView } from "./ontology/view.js";
import { toRememberInput } from "./vault/structured-ops.js";
const SERVICE_ID = "memory-sag:live-state";
const AGENT_SESSION_RE = /^agent:([a-z][a-z0-9_-]{0,63}):/i;
const IN_FLIGHT_DRAIN_TIMEOUT_MS = 3_000;
/**
 * Startup store changes retained until the plugin's Gateway service has started.
 * The queue is bounded because change notifications are advisory: consumers can
 * always recover current state through the operator read APIs.
 */
const STARTUP_CHANGE_QUEUE_LIMIT = 64;
function resolveStateDir(api) {
    const fromStateResolver = api.runtime?.state?.resolveStateDir?.()?.trim();
    if (fromStateResolver) {
        return fromStateResolver;
    }
    const fromApi = api.runtime?.stateDir?.trim();
    if (fromApi) {
        return fromApi;
    }
    const fromEnv = process.env.OPENCLAW_STATE_DIR?.trim();
    if (fromEnv) {
        return fromEnv;
    }
    return path.join(homedir(), ".openclaw");
}
function maybeOverridePackageRoot(api) {
    const src = api.runtimeSource?.trim();
    if (!src) {
        return;
    }
    const candidateDir = existsSync(path.join(src, "package.json")) ? src : path.dirname(src);
    if (existsSync(path.join(candidateDir, "package.json")) && existsSync(path.join(candidateDir, "openclaw.plugin.json"))) {
        setPluginPackageRoot(candidateDir);
    }
}
function parseOptionalDateMs(raw, bound) {
    if (!raw) {
        return undefined;
    }
    const trimmed = raw.trim();
    if (!trimmed) {
        return undefined;
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
        const iso = bound === "start" ? `${trimmed}T00:00:00.000Z` : `${trimmed}T23:59:59.999Z`;
        const ms = Date.parse(iso);
        return Number.isFinite(ms) ? ms : undefined;
    }
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) ? ms : undefined;
}
function sanitizeDiagnostic(message, secrets) {
    let cleaned = message;
    for (const s of secrets) {
        if (s && s.length > 0) {
            cleaned = cleaned.split(s).join("[REDACTED]");
        }
    }
    return cleaned
        .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
        .replace(/(https?:\/\/)([^/@\s:]+):([^/@\s]+)@/gi, "$1[REDACTED]@")
        .slice(0, 300);
}
function extractSessionAgentId(sessionKey, fallback) {
    if (sessionKey) {
        const m = AGENT_SESSION_RE.exec(sessionKey.trim());
        if (m?.[1]) {
            return normalizeAgentId(m[1]);
        }
    }
    return fallback;
}
function sliceEvidenceText(rawText, offsetInput, maxCharsInput) {
    const offset = Math.max(0, Math.floor(offsetInput ?? 0));
    const maxChars = Math.max(1, Math.floor(maxCharsInput ?? 3000));
    const sliced = offset > 0 ? rawText.slice(offset) : rawText;
    return {
        offset,
        maxChars,
        text: sliced.length > maxChars ? truncateUtf16Safe(sliced, maxChars) : sliced,
    };
}
function rethrowIfAuthorizationError(err) {
    if (err instanceof AccessDeniedError) {
        throw err;
    }
    if (err instanceof Error && err.name === "AccessDeniedError") {
        throw new AccessDeniedError(err.message);
    }
    if (err instanceof AuthorityRevokedError ||
        (err instanceof Error &&
            (err.name === "AuthorityRevokedError" ||
                err.code === AUTHORITY_REVOKED ||
                err.message.includes(AUTHORITY_REVOKED)))) {
        throw err;
    }
}
function toAnchorWarningBadges(recordId, anchors) {
    const badges = [];
    for (const a of anchors) {
        if (a.state !== "missing" && a.state !== "unverified") {
            continue;
        }
        badges.push({
            anchorId: a.anchorId,
            recordId,
            sourceKind: a.sourceKind,
            sourceId: a.sourceId,
            path: a.path,
            state: a.state,
            quote: a.quote,
            label: a.state === "missing" ? "外部证据已缺失" : "外部证据未校验",
        });
    }
    return badges;
}
/** Keep list outputs within the shared per-row anchor-warning budget. */
function budgetAnchorWarnings(warnings) {
    return warnings
        .slice(0, FEATURE_BUDGET.maxListAnchorWarningsPerRow)
        .map((warning) => ({
        ...warning,
        quote: truncateUtf16Safe(warning.quote, FEATURE_BUDGET.anchorQuoteMaxChars),
    }));
}
function resolveWikilinkTargets(body, records) {
    const out = {};
    const byId = new Map(records.map((r) => [r.id, r]));
    const byLabel = new Map();
    for (const r of records) {
        for (const label of [r.title, ...(r.metadata.aliases ?? [])]) {
            const key = label.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
            if (key && !byLabel.has(key)) {
                byLabel.set(key, r);
            }
        }
    }
    for (const href of extractBodyLinkTargets(body)) {
        if (!href.startsWith("#wiki=")) {
            continue;
        }
        const rawTarget = decodeURIComponent(href.slice("#wiki=".length)).trim();
        if (!rawTarget || out[rawTarget]) {
            continue;
        }
        const direct = byId.get(rawTarget);
        if (direct) {
            out[rawTarget] = { status: "resolved", targetId: direct.id, title: direct.title };
            continue;
        }
        const normKey = rawTarget.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
        const byName = byLabel.get(normKey);
        if (byName) {
            out[rawTarget] = { status: "resolved", targetId: byName.id, title: byName.title };
        }
        else {
            out[rawTarget] = { status: "missing" };
        }
    }
    return out;
}
/**
 * Project lifecycle replacement/merge chain metadata into optional list-summary fields.
 * Malformed metadata is ignored so existing summaries stay byte-identical when absent.
 */
export function recordLifecycleFields(metadata) {
    const supersededBy = typeof metadata.superseded_by === "string" && metadata.superseded_by
        ? metadata.superseded_by
        : undefined;
    const mergedInto = typeof metadata.merged_into === "string" && metadata.merged_into
        ? metadata.merged_into
        : undefined;
    const mergedFrom = Array.isArray(metadata.merged_from)
        ? metadata.merged_from
            .map((entry) => entry && typeof entry === "object" && typeof entry.id === "string"
            ? entry.id
            : undefined)
            .filter((id) => Boolean(id))
        : [];
    return {
        ...(supersededBy ? { supersededBy } : {}),
        ...(mergedInto ? { mergedInto } : {}),
        ...(mergedFrom.length > 0 ? { mergedFrom } : {}),
    };
}
// First non-empty string in a fallback chain, ignoring absent, blank or non-string values.
function firstNonEmptyText(...values) {
    for (const value of values) {
        if (typeof value === "string" && value.length > 0) {
            return value;
        }
    }
    return undefined;
}
// A string list for a required output field; malformed entries are dropped, not serialized.
function textList(value) {
    return Array.isArray(value)
        ? value.filter((entry) => typeof entry === "string")
        : [];
}
// An optional string output field: only a non-empty string is projected.
function optionalText(value) {
    return typeof value === "string" && value.length > 0 ? value : undefined;
}
const RECORD_KINDS = new Set(["page", "claim", "relationship"]);
/**
 * Project every field the `records` and `records_detail` contracts require the same way. Older
 * or migrated records can miss metadata timestamps or carry malformed values, and a missing
 * required field would fail the host's output-schema check; each field falls back to a value of
 * its contract type. Timestamps prefer `recorded_at`, then `created_at`, then `updated_at`, and
 * are always strings.
 */
export function recordOutputFields(record) {
    const metadata = record.metadata && typeof record.metadata === "object" && !Array.isArray(record.metadata)
        ? record.metadata
        : {};
    const updatedAt = firstNonEmptyText(metadata.updated_at, metadata.recorded_at, metadata.created_at) ?? "";
    const recordedAt = firstNonEmptyText(metadata.recorded_at, metadata.created_at, metadata.updated_at) ?? updatedAt;
    const kind = typeof record.kind === "string" && RECORD_KINDS.has(record.kind)
        ? record.kind
        : "page";
    const revision = typeof record.revision === "number" && Number.isInteger(record.revision) ? record.revision : 0;
    const claimKind = optionalText(metadata.claim_kind);
    const assertionOrigin = optionalText(metadata.assertion_origin);
    const occurredAt = optionalText(metadata.occurred_at);
    const dueAt = optionalText(metadata.due_at);
    return {
        id: typeof record.id === "string" ? record.id : "",
        title: typeof record.title === "string" ? record.title : "",
        kind,
        type: typeof record.type === "string" ? record.type : "",
        path: typeof record.path === "string" ? record.path : "",
        lifecycle: typeof record.lifecycle === "string" ? record.lifecycle : "",
        revision,
        hash: typeof record.hash === "string" ? record.hash : "",
        updatedAt,
        recordedAt,
        aliases: textList(metadata.aliases),
        tags: textList(metadata.tags),
        ...(claimKind ? { claimKind } : {}),
        ...(assertionOrigin ? { assertionOrigin } : {}),
        ...(occurredAt ? { occurredAt } : {}),
        ...(dueAt ? { dueAt } : {}),
        ...recordLifecycleFields(metadata),
    };
}
/** Bound the list-shaped fields of a `records` / `records_detail` row. */
function applyRecordListBudget(fields) {
    return {
        ...fields,
        title: truncateTitle(fields.title),
        aliases: fields.aliases.slice(0, FEATURE_BUDGET.maxListAliasesPerRow),
        tags: fields.tags.slice(0, FEATURE_BUDGET.maxListTagsPerRow),
    };
}
function anchorsByRecord(anchors) {
    const byRecord = new Map();
    for (const anchor of anchors) {
        if (!anchor.recordId)
            continue;
        const list = byRecord.get(anchor.recordId) ?? [];
        list.push(anchor);
        byRecord.set(anchor.recordId, list);
    }
    return byRecord;
}
/** Assemble one bounded `records` page from scanned records and their anchors. */
export function buildRecordsListOutput(records, anchors, meta) {
    const byRecord = anchorsByRecord(anchors);
    const page = records.map((record) => {
        const recordId = typeof record.id === "string" ? record.id : "";
        const warnings = budgetAnchorWarnings(toAnchorWarningBadges(recordId, byRecord.get(recordId) ?? []));
        const body = typeof record.body === "string" ? record.body : "";
        return {
            ...applyRecordListBudget(recordOutputFields(record)),
            excerpt: truncateExcerpt(body),
            hasEvidenceWarning: warnings.length > 0,
            ...(warnings.length > 0 ? { anchorWarnings: warnings } : {}),
        };
    });
    const admitted = admitRowsWithinBudget(page, (rows) => ({
        records: rows,
        total: meta.total,
        offset: meta.offset,
        nextOffset: meta.offset + rows.length < meta.total ? meta.offset + rows.length : null,
        facets: meta.facets,
        issues: meta.issues.slice(0, FEATURE_BUDGET.maxListIssues),
    }));
    return admitted.payload;
}
/** Assemble one bounded `records_detail` page, including truncated bodies. */
export function buildRecordsDetailOutput(entries, anchors, meta) {
    const byRecord = anchorsByRecord(anchors);
    const page = (meta.preSliced ? [...entries] : entries.slice(meta.offset, meta.offset + meta.limit))
        .map(({ record, primitive }) => {
        const recordId = typeof record.id === "string" ? record.id : "";
        const warnings = budgetAnchorWarnings(toAnchorWarningBadges(recordId, byRecord.get(recordId) ?? []));
        const body = typeof record.body === "string" ? record.body : "";
        return {
            ...applyRecordListBudget(recordOutputFields(record)),
            primitive,
            body: truncateExcerpt(body),
            hasEvidenceWarning: warnings.length > 0,
            ...(warnings.length > 0 ? { anchorWarnings: warnings } : {}),
        };
    });
    const total = meta.total ?? entries.length;
    const admitted = admitRowsWithinBudget(page, (rows) => ({
        initialized: true,
        vaultId: meta.vaultId,
        records: rows,
        total,
        offset: meta.offset,
        nextOffset: meta.offset + rows.length < total ? meta.offset + rows.length : null,
        facets: meta.facets,
        issues: meta.issues.slice(0, FEATURE_BUDGET.maxListIssues),
    }));
    return admitted.payload;
}
/** Sort, truncate, paginate, and budget one `recent` page. */
export function buildRecentOutput(items, meta) {
    const normalized = items.map((item) => ({
        ...item,
        title: truncateTitle(item.title),
        ...(item.summary !== undefined ? { summary: truncateExcerpt(item.summary) } : {}),
    }));
    normalized.sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
    const page = normalized.slice(meta.offset, meta.offset + meta.limit);
    const admitted = admitRowsWithinBudget(page, (rows) => {
        const nextOffset = meta.offset + rows.length < normalized.length ? meta.offset + rows.length : null;
        return {
            initialized: meta.initialized,
            vaultId: meta.vaultId,
            items: rows,
            total: normalized.length,
            offset: meta.offset,
            nextOffset,
            nextCursor: nextOffset !== null ? String(nextOffset) : null,
        };
    });
    return admitted.payload;
}
function normalizeOptionalText(raw) {
    if (raw === undefined) {
        return undefined;
    }
    const trimmed = raw.trim();
    return trimmed === "" ? undefined : trimmed;
}
function mergeScoringPatch(base, patch) {
    if (!patch) {
        return { ...base };
    }
    const merged = { ...base, ...patch };
    delete merged.clearApiKey;
    const applyOptional = (key, val) => {
        const norm = normalizeOptionalText(val);
        if (norm !== undefined) {
            merged[key] = norm;
        }
        else {
            delete merged[key];
        }
    };
    applyOptional("baseUrl", merged.baseUrl);
    applyOptional("path", merged.path);
    applyOptional("model", merged.model);
    const nextApiKey = patch.clearApiKey
        ? undefined
        : patch.apiKey !== undefined
            ? normalizeOptionalText(patch.apiKey)
            : normalizeOptionalText(base.apiKey);
    if (nextApiKey !== undefined) {
        merged.apiKey = nextApiKey;
    }
    else {
        delete merged.apiKey;
    }
    return merged;
}
/** Synchronous lazy build only for warm-able projections; larger dirty stores stay stale. */
const EXPLORE_SYNC_RECONCILE_LIMIT = 2000;
const EXPLORE_STALE_RECONCILE_LIMIT = 500;
const EXPLORE_RECONCILE_MIN_SCORE = 0.05;
/**
 * Whether an Explore overview should be rebuilt inside the read path.
 * Cold projections may warm up to 2000 records; an existing projection is only
 * refreshed while <=500 records, so 501-2000 dirty stores keep the stale view.
 */
export function shouldSynchronouslyReconcileExplore(overview) {
    return overview.graphVersion === 0
        ? overview.summaryCount <= EXPLORE_SYNC_RECONCILE_LIMIT
        : overview.dirty && overview.summaryCount <= EXPLORE_STALE_RECONCILE_LIMIT;
}
export function emptyExploreGraph(scope) {
    return { scope, nodes: [], edges: [], total: 0, offset: 0, nextOffset: null };
}
/** Map a stored O-5 ego graph into the bounded `explore` output contract. */
export function buildExploreClaimEgoPayload(scope, claimId, ego) {
    const nodes = ego.nodes.map((node) => ({
        id: node.id,
        sourceKind: "vault",
        title: truncateTitle(node.title),
        degree: node.degree,
        recordKind: node.recordKind,
        ...(node.recordType !== undefined ? { recordType: node.recordType.slice(0, 64) } : {}),
        ...(node.claimCount !== undefined ? { claimCount: node.claimCount } : {}),
    }));
    const edges = ego.edges.map((edge) => ({
        from: edge.from,
        to: edge.to,
        score: edge.score,
        terms: edge.terms,
        edgeKind: edge.edgeKind,
        ...(edge.weight !== undefined ? { weight: edge.weight } : {}),
        ...(edge.relation !== undefined ? { relation: edge.relation } : {}),
    }));
    return {
        scope,
        nodes,
        edges,
        total: ego.total,
        offset: 0,
        nextOffset: null,
        level: "ego",
        focusId: claimId,
        ...(ego.returnPageId ? { returnPageId: ego.returnPageId } : {}),
    };
}
function withEffectiveMinScore(payload, minScore) {
    return { ...payload, effectiveMinScore: minScore };
}
function exploreVisibleRecordCount(overview) {
    return "visibleNodeCount" in overview ? overview.visibleNodeCount : overview.summaryCount;
}
/**
 * Merge Vault/Library community layers into one bounded `level: "clusters"`
 * payload. Both sources share a hard 200-node / 300-edge ceiling; a two-source
 * `scope: "all"` view keeps the Vault share proportional but never starves the
 * Library when it has visible communities.
 */
export function buildExploreClusterPayload(scope, sources, options) {
    const capNodes = Math.max(1, Math.min(FEATURE_BUDGET.maxExploreNodes, Math.floor(options.limit)));
    const capEdges = Math.max(0, Math.min(FEATURE_BUDGET.maxExploreEdges, Math.floor(options.maxEdges ?? FEATURE_BUDGET.maxExploreEdges)));
    const minScore = Math.max(0, Math.min(1, options.minScore ?? EXPLORE_RECONCILE_MIN_SCORE));
    const offset = Math.max(0, Math.floor(options.offset));
    const vault = sources.find((source) => source.sourceKind === "vault");
    const library = sources.find((source) => source.sourceKind === "library");
    const vaultCommunities = vault?.overview.communities ?? [];
    const libraryCommunities = library?.overview.communities ?? [];
    let picked;
    if (vaultCommunities.length > 0 && libraryCommunities.length > 0) {
        const total = vaultCommunities.length + libraryCommunities.length;
        let vaultQuota = Math.min(vaultCommunities.length, Math.max(Math.min(120, capNodes), Math.round(capNodes * (vaultCommunities.length / total))));
        let libraryQuota = Math.min(libraryCommunities.length, capNodes - vaultQuota);
        vaultQuota = Math.min(vaultCommunities.length, capNodes - libraryQuota);
        picked = [
            ...vaultCommunities
                .slice(0, vaultQuota)
                .map((community) => ({ sourceKind: "vault", community })),
            ...libraryCommunities
                .slice(0, libraryQuota)
                .map((community) => ({ sourceKind: "library", community })),
        ];
    }
    else {
        picked = [
            ...vaultCommunities
                .slice(0, capNodes)
                .map((community) => ({ sourceKind: "vault", community })),
            ...libraryCommunities
                .slice(0, capNodes)
                .map((community) => ({ sourceKind: "library", community })),
        ];
    }
    picked.sort((a, b) => b.community.memberCount - a.community.memberCount ||
        b.community.degree - a.community.degree ||
        a.community.id.localeCompare(b.community.id));
    const page = picked.slice(offset, offset + capNodes);
    const pageIds = new Set(page.map((entry) => entry.community.id));
    const selectedVault = page
        .filter((entry) => entry.sourceKind === "vault")
        .map((entry) => entry.community);
    const selectedLibrary = page
        .filter((entry) => entry.sourceKind === "library")
        .map((entry) => entry.community);
    const internal = sources.flatMap((source) => source.overview.edges.map((edge) => ({ ...edge })));
    const cross = selectedVault.length > 0 && selectedLibrary.length > 0
        ? buildCrossSourceCommunityEdges(selectedVault, selectedLibrary, capEdges)
        : [];
    const edges = [...internal, ...cross]
        .filter((edge) => pageIds.has(edge.from) &&
        pageIds.has(edge.to) &&
        Number.isFinite(edge.score) &&
        edge.score >= minScore)
        .map((edge) => ({
        from: edge.from,
        to: edge.to,
        score: edge.score,
        terms: edge.terms.slice(0, 4),
        weight: edge.weight,
    }))
        .sort((a, b) => b.score - a.score ||
        b.weight - a.weight ||
        a.from.localeCompare(b.from) ||
        a.to.localeCompare(b.to))
        .slice(0, capEdges);
    const nodes = page.map((entry) => ({
        id: entry.community.id,
        sourceKind: entry.sourceKind,
        title: truncateTitle(entry.community.label),
        degree: entry.community.degree,
        nodeKind: "cluster",
        memberCount: entry.community.memberCount,
        communityId: entry.community.id,
        topTerms: entry.community.topTerms.slice(0, 8).map((term) => term.term),
    }));
    const total = Math.max(sources.reduce((count, source) => count + source.overview.communityCount, 0), picked.length);
    const degradedSource = sources.find((source) => source.overview.degraded === true);
    const payload = {
        scope,
        nodes,
        edges,
        total,
        offset,
        nextOffset: offset + page.length < total ? offset + page.length : null,
        level: "clusters",
        graphVersion: Math.max(0, ...sources.map((source) => source.overview.graphVersion)),
        totalRecords: sources.reduce((count, source) => count + exploreVisibleRecordCount(source.overview), 0),
        ...(vault
            ? {
                graphModel: vault.overview.graphModel ?? "document",
                excludedClaimCount: vault.overview.excludedClaimCount ?? 0,
            }
            : {}),
    };
    if (degradedSource) {
        payload.degraded = true;
        payload.degradedReason = degradedSource.overview.degradedReason ?? "stale_cache";
        if (degradedSource.overview.hint)
            payload.hint = degradedSource.overview.hint;
    }
    return payload;
}
/** Map one bounded `exploreExpand` result into the `level: "subgraph"` contract shape. */
export function buildExploreSubgraphPayload(scope, sourceKind, expanded, minScore = EXPLORE_RECONCILE_MIN_SCORE) {
    const threshold = Math.max(0, Math.min(1, minScore));
    const payload = {
        scope,
        nodes: expanded.nodes.map((node) => ({
            id: node.id,
            sourceKind,
            title: truncateTitle(node.title),
            degree: node.degree,
            ...(node.recordKind ? { recordKind: node.recordKind } : {}),
            ...(node.recordType ? { recordType: node.recordType.slice(0, 64) } : {}),
            ...(node.claimCount !== undefined ? { claimCount: node.claimCount } : {}),
        })),
        edges: expanded.edges
            .filter((edge) => Number.isFinite(edge.score) && edge.score >= threshold)
            .map((edge) => ({
            from: edge.from,
            to: edge.to,
            score: edge.score,
            terms: edge.terms,
            ...(edge.edgeKind ? { edgeKind: edge.edgeKind } : {}),
            ...(edge.weight !== undefined ? { weight: edge.weight } : {}),
        })),
        total: expanded.nodes.length,
        offset: 0,
        nextOffset: null,
        level: "subgraph",
        focusId: expanded.focusId,
    };
    if (expanded.depth !== undefined) {
        payload.depth = expanded.depth;
    }
    return payload;
}
/**
 * Create the full `memory-sag` plugin service wiring `Stores`, `LibraryClient`,
 * `StorageClient`, dynamic `Scorer`, `FederatedSearchEngine`, all 20 `sag_*` tools,
 * all 15 Control UI operator actions, `MemoryCapability`, `LearnContribution`,
 * both `before_prompt_build` hooks, and `apiVersion: 2` service lifecycle.
 */
export function createMemorySagService(api, events, options) {
    maybeOverridePackageRoot(api);
    // A scribe's prompt names a skill this package must ship. Without it the host never gets the
    // skill, and the run would only discover that after an agent turn started. Fail visibly at
    // activation; each dispatched scribe run checks again before spawning its turn.
    reportScribeSkillProblems(api.logger);
    const stateDir = resolveStateDir(api);
    const sdkUrls = resolvePluginWorkerSdkUrls(import.meta.url);
    let currentConfig = parsePluginConfig(api.pluginConfig);
    configureRegexMatch(currentConfig.search.matchRegex);
    let currentScorer = createScorer(currentConfig.scoring, api.runtime?.decisions);
    const admittedRuntimeScope = new AsyncLocalStorage();
    const instanceId = `sag-${randomUUID().slice(0, 8)}`;
    let hostGeneration = extractHostGeneration(api);
    let phase = "registered";
    let transitionAt = new Date().toISOString();
    let runtimeEpoch = 0;
    let hasStartedOnce = false;
    let permanentlyDisposed = false;
    let activeRuntime = null;
    let lastRuntime;
    let transitionTail = Promise.resolve();
    let disposingPromise = null;
    const inFlightOperations = new Set();
    const pendingBackgroundTimers = new Set();
    const setPhase = (nextPhase) => {
        phase = nextPhase;
        transitionAt = new Date().toISOString();
    };
    const logLifecycle = (level, details) => {
        const line = formatLifecycleLog({
            ...details,
            instanceId,
            serviceId: SERVICE_ID,
            phase,
            runtimeEpoch: activeRuntime?.runtimeEpoch ?? runtimeEpoch,
            transitionAt,
            ...(hostGeneration ? { hostGeneration } : {}),
        });
        try {
            if (level === "error") {
                api.logger?.error?.(line);
            }
            else if (level === "warn") {
                api.logger?.warn?.(line);
            }
            else {
                api.logger?.info?.(line);
            }
        }
        catch {
            /* Diagnostic logging must never throw back into lifecycle or worker paths. */
        }
    };
    // ---------------------------------------------------------------------------
    // Startup event-delivery gate.
    //
    // `defineFeaturePlugin` hands us an emitter backed by the host's
    // `${pluginId}:feature-events` Gateway service. Until that service starts,
    // `emit()` throws "Feature event emitter is unavailable until its Gateway
    // service starts". Store/Library workers can report changes during gateway
    // startup inside a worker `message` handler, where an escaping exception
    // terminates the process (the 2026-12-04 crash loop).
    //
    // Only events observed BEFORE the first `start()` are buffered in the bounded
    // pre-start queue and flushed on initial startup. Pause-period events during
    // stop/restart are dropped rather than buffered so restarts never replay stale
    // duplicates or grow memory unboundedly.
    // ---------------------------------------------------------------------------
    let eventsReady = false;
    let eventsDisposed = false;
    let emittedChangeEvents = 0;
    let droppedChangeEvents = 0;
    let queuedChangeEvents = [];
    const warnEventDelivery = (message, error) => {
        const detail = error instanceof Error ? error.message : String(error);
        try {
            api.logger?.warn?.(`${message}: ${detail}`);
        }
        catch {
            /* Logging must never throw back into a worker message handler. */
        }
    };
    const deliverChangeEvent = (payload) => {
        if (!events || eventsDisposed || permanentlyDisposed) {
            droppedChangeEvents += 1;
            return;
        }
        if (!eventsReady) {
            if (!hasStartedOnce && phase === "registered") {
                if (queuedChangeEvents.length >= STARTUP_CHANGE_QUEUE_LIMIT) {
                    queuedChangeEvents.shift();
                    droppedChangeEvents += 1;
                }
                queuedChangeEvents.push(payload);
            }
            else {
                droppedChangeEvents += 1;
            }
            return;
        }
        try {
            events.emit("changed", payload);
            emittedChangeEvents += 1;
        }
        catch (error) {
            droppedChangeEvents += 1;
            warnEventDelivery("memory-sag: failed to emit changed event", error);
        }
    };
    const flushQueuedChangeEvents = () => {
        const pending = queuedChangeEvents;
        queuedChangeEvents = [];
        if (!events || eventsDisposed || permanentlyDisposed) {
            droppedChangeEvents += pending.length;
            return;
        }
        let failures = 0;
        let firstError;
        for (const payload of pending) {
            try {
                events.emit("changed", payload);
                emittedChangeEvents += 1;
            }
            catch (error) {
                failures += 1;
                firstError ??= error;
            }
        }
        if (failures > 0) {
            droppedChangeEvents += failures;
            warnEventDelivery(`memory-sag: failed to flush ${failures} queued changed event(s)`, firstError);
        }
    };
    const dynamicScorer = {
        get backend() {
            return currentScorer.backend;
        },
        score(req) {
            return currentScorer.score(req);
        },
    };
    const createRuntimeBundle = () => {
        runtimeEpoch += 1;
        const epoch = runtimeEpoch;
        const nextLibraryClient = new LibraryClient({
            stateDir,
            config: currentConfig.library,
            sdkUrls,
        });
        const nextStores = new Stores({
            stateDir,
            config: currentConfig,
            defaultAgent: "main",
            sdkUrls,
            libraryClient: nextLibraryClient,
            onChangeListenerError: (error, event) => {
                droppedChangeEvents += 1;
                warnEventDelivery(`memory-sag: store change listener failed (${event.type})`, error);
            },
            createStoreClient: (record) => new StorageClient({
                storeKey: record.storeKey,
                vaultId: record.vaultId,
                storeDir: record.storeDir,
                stateDbPath: record.stateDbPath,
                vaultDir: record.vaultDir,
                writesEnabled: currentConfig.writesEnabled,
                hubPercentile: currentConfig.pageBudgets.hubPercentile,
                chunkChars: currentConfig.library.chunkChars,
                overlapChars: currentConfig.library.overlapChars,
                sdkUrls,
            }),
        });
        const nextStoresUnsub = nextStores.onChanged((ev) => {
            if (activeRuntime?.runtimeEpoch !== epoch) {
                return;
            }
            try {
                const rawPayload = ev.type === "grant"
                    ? { sessionKey: ev.sessionKey, access: ev.access }
                    : ev.type === "cutover"
                        ? {
                            cutoverId: ev.cutoverId,
                            generation: ev.generation,
                            retiredStoreKeys: ev.retiredStoreKeys,
                        }
                        : "payload" in ev
                            ? ev.payload
                            : undefined;
                const scope = rawPayload && typeof rawPayload === "object" && "scope" in rawPayload
                    ? String(rawPayload.scope ?? "") || undefined
                    : undefined;
                deliverChangeEvent({
                    type: ev.type,
                    ...("storeKey" in ev && ev.storeKey ? { storeKey: ev.storeKey } : {}),
                    ...(scope ? { scope } : {}),
                    ...("reason" in ev && ev.reason ? { reason: ev.reason } : {}),
                    ...(rawPayload !== undefined ? { payload: rawPayload } : {}),
                    at: new Date().toISOString(),
                });
            }
            catch (error) {
                droppedChangeEvents += 1;
                warnEventDelivery("memory-sag: failed to prepare changed event", error);
            }
        });
        const runOnBundleStore = async (access, fn) => {
            const { store, access: pinned } = await nextStores.forPrincipal(access);
            const client = store.client;
            if (!client) {
                throw new Error(`StorageClient not attached for store "${pinned.storeKey}".`);
            }
            return store.enqueue(() => fn(client, pinned, store), {
                assertCurrent: pinned.assertCurrent,
            });
        };
        const nextFederated = new FederatedSearchEngine({
            scorer: dynamicScorer,
            libraryClient: nextLibraryClient,
            searchVault: (access, input) => runOnBundleStore(access, (client, pinned) => client.searchFts(pinned, input)),
            getVaultVocabulary: (access, opts) => runOnBundleStore(access, (client, pinned) => client.getVocabulary(pinned, opts)),
            listVaultTargets: (access) => runOnBundleStore(access, (client, pinned) => client.listReadableTargets(pinned)),
            listEvidenceAnchors: (access, opts) => runOnBundleStore(access, (client, pinned) => client.listEvidenceAnchors(pinned, opts)),
        });
        return {
            runtimeEpoch: epoch,
            disposed: false,
            libraryClient: nextLibraryClient,
            stores: nextStores,
            federated: nextFederated,
            storesUnsub: nextStoresUnsub,
            runOnStore: runOnBundleStore,
        };
    };
    activeRuntime = createRuntimeBundle();
    lastRuntime = activeRuntime;
    logLifecycle("info", {
        event: "register",
        entrypoint: "service:register",
    });
    const canServe = () => !permanentlyDisposed &&
        activeRuntime !== null &&
        (phase === "registered" || phase === "running");
    const createLifecycleRejection = (entrypoint, opts) => {
        const isDisposed = permanentlyDisposed || phase === "disposing" || phase === "disposed";
        const code = isDisposed ? "INSTANCE_DISPOSED" : "SERVICE_UNAVAILABLE";
        const reason = opts?.reason ?? (isDisposed ? "disposed" : phase);
        const actionHint = isDisposed
            ? "re-resolve-tool"
            : "retry-after-start";
        logLifecycle("warn", {
            event: "reject",
            entrypoint,
            reason,
            actionHint,
        });
        return new MemorySagLifecycleError({
            code,
            instanceId,
            serviceId: SERVICE_ID,
            phase,
            entrypoint,
            transitionAt,
            hostGeneration,
            actionHint,
            cause: opts?.cause,
        });
    };
    const requireActiveRuntime = (entrypoint) => {
        if (!canServe() || !activeRuntime) {
            throw createLifecycleRejection(entrypoint);
        }
        return activeRuntime;
    };
    // Internal runtime accessors used inside already-admitted operations and maintenance.
    // Admitted operations are pinned to the RuntimeBundle active at admission time via
    // AsyncLocalStorage so a slow in-flight operation can never jump onto a newer runtime
    // generation after stop -> start.
    const getRuntimeForAdmitted = (entrypoint) => {
        const pinned = admittedRuntimeScope.getStore();
        if (pinned) {
            if (pinned.disposed) {
                throw createLifecycleRejection(entrypoint, {
                    reason: permanentlyDisposed ? "disposed_mid_flight" : "runtime_superseded",
                });
            }
            return pinned;
        }
        if (!activeRuntime || activeRuntime.disposed) {
            throw createLifecycleRejection(entrypoint);
        }
        return activeRuntime;
    };
    const getStores = () => getRuntimeForAdmitted("internal:stores").stores;
    const getLibraryClient = () => getRuntimeForAdmitted("internal:library").libraryClient;
    const getFederated = () => getRuntimeForAdmitted("internal:federated").federated;
    const runAdmittedOperation = async (entrypoint, fn) => {
        const rt = requireActiveRuntime(entrypoint);
        const execution = admittedRuntimeScope.run(rt, async () => {
            try {
                return await fn(rt);
            }
            catch (err) {
                if (isMemorySagLifecycleError(err)) {
                    throw err;
                }
                if (isDisposedError(err)) {
                    if (permanentlyDisposed || phase === "disposing" || phase === "disposed") {
                        throw createLifecycleRejection(entrypoint, {
                            reason: "disposed_mid_flight",
                            cause: err,
                        });
                    }
                    if (rt.disposed ||
                        phase === "stopping" ||
                        phase === "stopped" ||
                        phase === "starting") {
                        throw createLifecycleRejection(entrypoint, {
                            reason: rt.disposed ? "runtime_superseded" : `${phase}_mid_flight`,
                            cause: err,
                        });
                    }
                    logLifecycle("error", {
                        event: "runtime_error",
                        entrypoint,
                        reason: "stop_start_recovery_error",
                        actionHint: "inspect-resource-recovery",
                    });
                }
                throw err;
            }
        });
        inFlightOperations.add(execution);
        try {
            return await execution;
        }
        finally {
            inFlightOperations.delete(execution);
        }
    };
    // The Scribes page asks this before a run starts; the answer is read from the installed package.
    api.registerGatewayMethod?.(SCRIBE_SKILL_RPC, ({ params }) => {
        requireActiveRuntime("gateway:scribe_skill");
        return scribeSkillCheckAnswer(params);
    }, { scope: "operator.read" });
    const runOnStore = async (access, fn) => getRuntimeForAdmitted("internal:store").runOnStore(access, fn);
    // Maintenance runs outside any caller session, so it needs an explicit
    // system-level Library adapter carrying `canReadLibrary: true`; passing the
    // bare LibraryClient would make every reconcile fail the ACL assertion.
    const maintenanceLibrary = {
        rescan: () => getLibraryClient().rescan(),
        checkAnchorTarget: (input, assertCurrent) => getLibraryClient().checkAnchorTarget(input, assertCurrent),
        dispose: () => getLibraryClient().dispose(),
        reconcileExploreGraph: () => getLibraryClient().reconcileExploreGraph({ canReadLibrary: true }),
    };
    const maintenance = new Maintenance({
        getConfig: () => currentConfig,
        snapshot: () => getStores().snapshot(),
        library: maintenanceLibrary,
        runOnStore: (access, fn) => runOnStore(access, (client, pinned) => fn(client, pinned)),
        log: {
            info: (message) => api.logger?.info?.(message),
            warn: (message) => api.logger?.warn?.(message),
        },
    });
    const resolveContextAccess = async (context, opts = {}) => {
        const activeStores = getStores();
        if (context.source === "tool") {
            if (opts.requireAdmin) {
                throw new AccessDeniedError("Administrative operations cannot be invoked from a tool context.");
            }
            const rawAudience = context.tool?.memoryAudience;
            const effectiveSessionKey = rawAudience?.sessionKey ?? context.tool?.sessionKey;
            if (rawAudience?.kind === "conversation" && effectiveSessionKey) {
                await activeStores.grantFor(effectiveSessionKey);
            }
            const agentId = normalizeAgentId(context.tool?.agentId ?? "");
            return resolveFeaturePrincipal(context, {
                write: opts.write ?? false,
                requireAdmin: opts.requireAdmin ?? false,
                writesEnabled: currentConfig.writesEnabled,
                operatorRead: currentConfig.operatorRead,
                grantLookup: (key) => activeStores.getCachedGrant(key),
                storeKey: agentId ? activeStores.resolveStore(agentId) : "default",
            });
        }
        if (context.source === "session-action") {
            const targetAgent = opts.operatorAgentId
                ? normalizeAgentId(opts.operatorAgentId)
                : extractSessionAgentId(context.action?.sessionKey, activeStores.defaultAgent);
            return resolveFeaturePrincipal(context, {
                agentId: targetAgent,
                write: opts.write ?? false,
                requireAdmin: opts.requireAdmin ?? false,
                writesEnabled: currentConfig.writesEnabled,
                operatorRead: currentConfig.operatorRead,
                storeKey: activeStores.resolveStore(targetAgent),
            });
        }
        const fallbackAgent = normalizeAgentId(opts.operatorAgentId ?? context.agentId ?? activeStores.defaultAgent);
        return resolveFeaturePrincipal(context, {
            agentId: fallbackAgent,
            write: opts.write ?? false,
            requireAdmin: opts.requireAdmin ?? false,
            writesEnabled: currentConfig.writesEnabled,
            operatorRead: currentConfig.operatorRead,
            storeKey: activeStores.resolveStore(fallbackAgent),
        });
    };
    const checkStoreExists = async (storeKey) => {
        const snap = await getStores().snapshot();
        return snap.stores.some((s) => s.storeKey === storeKey && s.status === "active");
    };
    const requireLibraryRead = (access) => {
        if (access.canReadLibrary !== true) {
            throw new AccessDeniedError("Library access denied: caller lacks canReadLibrary=true authorization.");
        }
    };
    /**
     * Read both Vault and Library Explore overviews. A projection is rebuilt
     * synchronously only while it can stay fast: cold stores up to 2000 records,
     * or dirty stores up to 500. Bigger cold stores degrade with `graph_indexing`
     * and schedule a non-blocking background build; bigger dirty stores keep the
     * previous community view with `stale_cache`.
     */
    const exploreReconcileInFlight = new Set();
    const clearPendingBackgroundTimers = () => {
        for (const timer of pendingBackgroundTimers) {
            clearTimeout(timer);
        }
        pendingBackgroundTimers.clear();
        exploreReconcileInFlight.clear();
    };
    const scheduleBackgroundExploreReconcile = (access, vaultCold, libraryCold) => {
        if (!currentConfig.writesEnabled || !canServe())
            return;
        if (vaultCold) {
            const key = `vault:${access.storeKey}:${partitionKey(access.scope)}`;
            if (!exploreReconcileInFlight.has(key)) {
                exploreReconcileInFlight.add(key);
                const timer = setTimeout(() => {
                    pendingBackgroundTimers.delete(timer);
                    if (!canServe()) {
                        exploreReconcileInFlight.delete(key);
                        return;
                    }
                    void runAdmittedOperation("background:explore_reconcile_vault", async () => {
                        const audience = access.scope.visibility === "conversation"
                            ? {
                                kind: "conversation",
                                sessionId: access.scope.sessionId,
                                ...(access.sessionKey ? { sessionKey: access.sessionKey } : {}),
                            }
                            : {
                                kind: "owner-private",
                                ...(access.sessionKey ? { sessionKey: access.sessionKey } : {}),
                            };
                        const backgroundAccess = resolveFeaturePrincipal({
                            source: "service",
                            agentId: access.agentId,
                            storeKey: access.storeKey,
                            audience,
                            write: false,
                            writesEnabled: true,
                        });
                        await runOnStore(backgroundAccess, (client, pinned) => client.reconcileExploreGraph(pinned));
                    })
                        .catch(() => {
                        // Nightly maintenance retries any partition that could not warm here.
                    })
                        .finally(() => {
                        exploreReconcileInFlight.delete(key);
                    });
                }, 0);
                timer.unref?.();
                pendingBackgroundTimers.add(timer);
            }
        }
        if (libraryCold && !exploreReconcileInFlight.has("library")) {
            exploreReconcileInFlight.add("library");
            const timer = setTimeout(() => {
                pendingBackgroundTimers.delete(timer);
                if (!canServe()) {
                    exploreReconcileInFlight.delete("library");
                    return;
                }
                void runAdmittedOperation("background:explore_reconcile_library", async (rt) => {
                    await rt.libraryClient.reconcileExploreGraph({ canReadLibrary: true });
                })
                    .catch(() => {
                    // Nightly maintenance retries the shared Library projection.
                })
                    .finally(() => {
                    exploreReconcileInFlight.delete("library");
                });
            }, 0);
            timer.unref?.();
            pendingBackgroundTimers.add(timer);
        }
    };
    const shouldSyncReconcile = (overview) => shouldSynchronouslyReconcileExplore(overview);
    const loadExploreOverviews = async (access, includeVault, includeLibrary) => {
        let vault = null;
        if (includeVault && (await checkStoreExists(access.storeKey))) {
            vault = await runOnStore(access, (client, pinned) => client.exploreOverview(pinned));
            if (shouldSyncReconcile(vault)) {
                await runOnStore(access, (client, pinned) => client.reconcileExploreGraph(pinned));
                vault = await runOnStore(access, (client, pinned) => client.exploreOverview(pinned));
            }
        }
        let library = null;
        if (includeLibrary && access.canReadLibrary === true) {
            library = await getLibraryClient().exploreOverview({
                storeKey: access.storeKey,
                agentId: access.agentId,
                canReadLibrary: true,
            }, access.assertCurrent);
            if (shouldSyncReconcile(library)) {
                await getLibraryClient().reconcileExploreGraph({ canReadLibrary: true }, access.assertCurrent);
                library = await getLibraryClient().exploreOverview({
                    storeKey: access.storeKey,
                    agentId: access.agentId,
                    canReadLibrary: true,
                }, access.assertCurrent);
            }
        }
        scheduleBackgroundExploreReconcile(access, vault?.coldStart === true, library?.coldStart === true);
        return { vault, library };
    };
    const requireWorkspaceToolContext = (context, access, filePath) => {
        if (context.source === "tool") {
            if (context.tool.sandboxed) {
                throw new AccessDeniedError("Sandboxed callers cannot attach host workspace files directly; use chunked attach instead.");
            }
            if (!context.tool.workspaceDir?.trim()) {
                throw new AccessDeniedError("Tool context is missing an authorized workspaceDir.");
            }
            if (isSecretOrIgnoredPath(filePath)) {
                throw new AccessDeniedError(`Refusing secret or ignored workspace file: "${filePath}".`);
            }
            return { workspaceDir: context.tool.workspaceDir, sandboxed: false };
        }
        const extraDir = context.workspaceDir;
        if (!extraDir?.trim()) {
            throw new AccessDeniedError("Missing authorized workspaceDir in invocation context.");
        }
        if (isSecretOrIgnoredPath(filePath)) {
            throw new AccessDeniedError(`Refusing secret or ignored workspace file: "${filePath}".`);
        }
        void access;
        return { workspaceDir: extraDir, sandboxed: false };
    };
    const getLibraryStats = async (access) => {
        try {
            const files = await getLibraryClient().listFiles({
                ...(access?.storeKey ? { storeKey: access.storeKey } : {}),
                ...(access?.agentId ? { agentId: access.agentId } : {}),
                canReadLibrary: true,
            });
            return {
                available: true,
                fileCount: files.length,
                readyCount: files.filter((f) => f.parseStatus === "ready").length,
                needsOcrCount: files.filter((f) => f.parseStatus === "needs_ocr").length,
                errorCount: files.filter((f) => f.parseStatus === "error").length,
                mountedRootCount: currentConfig.library.mountedRoots.filter((r) => r.enabled).length,
            };
        }
        catch {
            return {
                available: false,
                fileCount: 0,
                readyCount: 0,
                needsOcrCount: 0,
                errorCount: 0,
                mountedRootCount: currentConfig.library.mountedRoots.filter((r) => r.enabled).length,
            };
        }
    };
    const maybeProject = (context, opName, full) => {
        return toHostJson(context.source === "tool"
            ? projectLeanToolResult(opName, full)
            : stripUndefined(full));
    };
    const rawHandlers = {
        // =========================================================================
        // 20 Phase 1 sag_* Tools
        // =========================================================================
        async search(input, context) {
            const access = await resolveContextAccess(context, { write: false });
            const scope = input.scope ?? "all";
            const mode = input.mode ?? "fast";
            const offset = Math.max(0, Math.floor(input.offset ?? 0));
            const limit = Math.max(1, Math.min(100, Math.floor(input.limit ?? input.topK ?? 20)));
            const updatedAfterMs = input.updatedAfterMs ?? parseOptionalDateMs(input.updatedAfter, "start");
            const updatedBeforeMs = input.updatedBeforeMs ?? parseOptionalDateMs(input.updatedBefore, "end");
            if (scope === "library") {
                requireLibraryRead(access);
            }
            const storeExists = await checkStoreExists(access.storeKey);
            let effectiveScope = scope;
            let vaultId;
            if (!storeExists && (context.source === "session-action" || scope === "library")) {
                if (scope === "vault") {
                    return maybeProject(context, "search", {
                        hits: [],
                        mode,
                        scope,
                        backend: currentScorer.backend,
                        degraded: false,
                        total: 0,
                        offset,
                        nextOffset: null,
                    });
                }
                if (scope === "all") {
                    if (!access.canReadLibrary || hasVaultOnlyFilters(input)) {
                        return maybeProject(context, "search", {
                            hits: [],
                            mode,
                            scope,
                            backend: currentScorer.backend,
                            degraded: false,
                            total: 0,
                            offset,
                            nextOffset: null,
                        });
                    }
                    effectiveScope = "library";
                }
            }
            if (storeExists && effectiveScope !== "library") {
                const snap = await getStores().snapshot();
                vaultId = snap.stores.find((s) => s.storeKey === access.storeKey)?.vaultId;
            }
            else if (!storeExists && context.source === "tool" && effectiveScope !== "library") {
                const { store } = await getStores().forPrincipal(access);
                vaultId = store.vaultId;
            }
            const res = await getFederated().search(access, {
                ...input,
                scope: effectiveScope,
                mode,
                offset,
                limit,
                ...(updatedAfterMs !== undefined ? { updatedAfterMs } : {}),
                ...(updatedBeforeMs !== undefined ? { updatedBeforeMs } : {}),
            });
            const hasMore = res.hasMore ?? false;
            const full = {
                hits: res.hits,
                mode: res.mode,
                scope,
                backend: res.backend,
                degraded: res.degraded,
                ...(res.degradedReason ? { degradedReason: res.degradedReason } : {}),
                ...(vaultId ? { vaultId } : {}),
                total: res.hits.length === 0 ? 0 : offset + res.hits.length + (hasMore ? 1 : 0),
                offset,
                nextOffset: hasMore ? offset + limit : null,
                ...(res.trace ? { trace: res.trace } : {}),
            };
            return maybeProject(context, "search", full);
        },
        async lookup(input, context) {
            const access = await resolveContextAccess(context, { write: false });
            const scope = input.scope ?? "all";
            const limit = Math.max(1, Math.min(50, Math.floor(input.limit ?? 15)));
            if (scope === "library") {
                requireLibraryRead(access);
            }
            const q = input.query.trim().toLowerCase();
            const items = [];
            const storeExists = context.source === "session-action" ? await checkStoreExists(access.storeKey) : true;
            if (scope !== "library" && storeExists) {
                const vRes = await runOnStore(access, (client, pinned) => client.records(pinned, { query: input.query, lifecycle: "active", limit }));
                for (const r of vRes.records) {
                    items.push({
                        id: r.id,
                        sourceKind: "vault",
                        kind: r.kind,
                        type: r.type,
                        title: r.title,
                        aliases: r.metadata.aliases ?? [],
                        path: r.path,
                    });
                }
            }
            if (scope !== "vault" && access.canReadLibrary) {
                const files = await getLibraryClient().listFiles({ storeKey: access.storeKey, agentId: access.agentId, canReadLibrary: true }, access.assertCurrent);
                for (const f of files) {
                    if (f.filename.toLowerCase().includes(q) ||
                        f.relPath.toLowerCase().includes(q) ||
                        f.fileId.toLowerCase().includes(q)) {
                        items.push({
                            id: f.fileId,
                            sourceKind: "library",
                            title: f.filename,
                            path: f.relPath,
                            parseStatus: f.parseStatus,
                            sha256: f.sha256,
                        });
                    }
                }
            }
            items.sort((a, b) => {
                const aExact = a.title.toLowerCase().startsWith(q) ? 0 : 1;
                const bExact = b.title.toLowerCase().startsWith(q) ? 0 : 1;
                return aExact - bExact || a.title.localeCompare(b.title);
            });
            const sliced = items.slice(0, limit);
            return { items: sliced, total: sliced.length };
        },
        async record(input, context) {
            const access = await resolveContextAccess(context, { write: false });
            const res = await runOnStore(access, async (client, pinned) => {
                const found = await client.record(pinned, {
                    id: input.id,
                    historical: input.historical,
                });
                if (!found.record) {
                    return { found: false, record: null, issues: found.issues };
                }
                const anchors = await client.listEvidenceAnchors(pinned, { recordId: found.record.id });
                const warnings = toAnchorWarningBadges(found.record.id, anchors);
                return {
                    found: true,
                    record: {
                        id: found.record.id,
                        title: found.record.title,
                        kind: found.record.kind,
                        type: found.record.type,
                        path: found.record.path,
                        lifecycle: found.record.lifecycle,
                        revision: found.record.revision,
                        hash: found.record.hash,
                        metadata: found.record.metadata,
                        body: found.record.body,
                        raw: found.record.raw,
                        evidenceAnchors: anchors,
                        evidenceWarnings: warnings,
                        hasEvidenceWarning: warnings.length > 0,
                    },
                    issues: found.issues,
                };
            });
            return maybeProject(context, "record", res);
        },
        async records(input, context) {
            const access = await resolveContextAccess(context, { write: false });
            const offset = Math.max(0, Math.floor(input.offset ?? 0));
            const limit = Math.max(1, Math.min(FEATURE_BUDGET.maxVisualRows, Math.floor(input.limit ?? FEATURE_BUDGET.defaultRecordsLimit)));
            const res = await runOnStore(access, async (client, pinned) => {
                const out = await client.browseRecords(pinned, { ...input, offset, limit });
                const anchors = await client.listEvidenceAnchors(pinned, {
                    recordIds: out.records.map((record) => record.id),
                });
                return buildRecordsListOutput(out.records, anchors, {
                    total: out.total,
                    offset: out.offset,
                    facets: { kinds: out.facets.kinds, origins: out.facets.origins },
                    issues: out.issues,
                });
            });
            return maybeProject(context, "records", res);
        },
        async connections(input, context) {
            const access = await resolveContextAccess(context, { write: false });
            return runOnStore(access, (client, pinned) => client.connections(pinned, input));
        },
        async status(_input, context) {
            const access = await resolveContextAccess(context, { write: false });
            const exists = await checkStoreExists(access.storeKey);
            const libStats = access.canReadLibrary
                ? await getLibraryStats({ storeKey: access.storeKey, agentId: access.agentId })
                : {
                    available: false,
                    fileCount: 0,
                    readyCount: 0,
                    needsOcrCount: 0,
                    errorCount: 0,
                    mountedRootCount: 0,
                };
            if (!exists) {
                return {
                    initialized: false,
                    storeKey: access.storeKey,
                    vaultId: null,
                    scope: partitionKey(access.scope),
                    writesEnabled: currentConfig.writesEnabled,
                    readOnly: access.readOnly,
                    canReadLibrary: access.canReadLibrary,
                    pendingMutations: 0,
                    conflictMutations: 0,
                    ontologyFingerprint: null,
                    git: { state: "idle", pending: 0, message: "Store not yet initialized." },
                    recordCounts: { total: 0, active: 0 },
                    issues: [],
                    library: libStats,
                    scoring: {
                        provider: currentConfig.scoring.provider,
                        backend: currentScorer.backend,
                        degraded: currentScorer.backend === "bm25-only",
                    },
                };
            }
            const st = await runOnStore(access, (client, pinned) => client.status(pinned));
            return {
                initialized: true,
                storeKey: access.storeKey,
                vaultId: st.vaultId,
                scope: st.scope,
                writesEnabled: st.writesEnabled,
                readOnly: access.readOnly,
                canReadLibrary: access.canReadLibrary,
                pendingMutations: st.pendingMutations,
                conflictMutations: st.conflictMutations,
                ontologyFingerprint: st.ontologyFingerprint,
                git: st.git,
                recordCounts: st.recordCounts,
                issues: st.issues,
                library: libStats,
                scoring: {
                    provider: currentConfig.scoring.provider,
                    backend: currentScorer.backend,
                    degraded: currentScorer.backend === "bm25-only",
                },
            };
        },
        async library_list(input, context) {
            const access = await resolveContextAccess(context, { write: false });
            requireLibraryRead(access);
            const offset = Math.max(0, Math.floor(input.offset ?? 0));
            const limit = Math.max(1, Math.min(FEATURE_BUDGET.maxVisualRows, Math.floor(input.limit ?? 50)));
            const { files: page, total } = await getLibraryClient().listFilesPage({
                storeKey: access.storeKey,
                agentId: access.agentId,
                origin: input.origin,
                parseStatus: input.parseStatus,
                rootId: input.rootId,
                canReadLibrary: true,
                orderBy: "path",
                offset,
                limit,
            }, access.assertCurrent);
            const mountedRoots = currentConfig.library.mountedRoots
                .filter((r) => {
                if (r.stores && r.stores.length > 0 && !r.stores.includes(access.storeKey))
                    return false;
                if (r.agents && r.agents.length > 0 && !r.agents.includes(access.agentId))
                    return false;
                return true;
            })
                .map((r) => ({
                id: r.id,
                ...(r.label ? { label: r.label } : {}),
                enabled: r.enabled,
                reachable: existsSync(r.path),
            }));
            // `recentAt` is an internal recent-sort key; keep the library_list output contract unchanged.
            const visiblePage = page.map((file) => {
                const { recentAt: _recentAt, ...rest } = file;
                return rest;
            });
            const admitted = admitRowsWithinBudget(visiblePage, (rows) => ({
                files: rows,
                mountedRoots,
                total,
                offset,
                nextOffset: offset + rows.length < total ? offset + rows.length : null,
            }));
            return maybeProject(context, "library_list", admitted.payload);
        },
        async library_read(input, context) {
            const access = await resolveContextAccess(context, { write: false });
            requireLibraryRead(access);
            return getLibraryClient().readFileWindow({
                fileId: input.fileId,
                startLine: input.startLine,
                endLine: input.endLine,
                page: input.page,
                maxChars: input.maxChars,
                storeKey: access.storeKey,
                agentId: access.agentId,
                canReadLibrary: true,
            }, access.assertCurrent);
        },
        async library_attach(input, context) {
            const access = await resolveContextAccess(context, { write: true });
            requireLibraryRead(access);
            const res = await getLibraryClient().uploadChunk({
                requestId: input.requestId,
                filename: input.filename,
                mediaType: input.mediaType,
                offset: input.offset,
                data: input.data,
                final: input.final,
                stores: input.stores,
                agents: input.agents,
                uploadedBy: access.agentId,
                canReadLibrary: true,
            }, access.assertCurrent);
            return maybeProject(context, "library_attach", res);
        },
        async library_attach_file(input, context) {
            const access = await resolveContextAccess(context, { write: true });
            requireLibraryRead(access);
            const { workspaceDir, sandboxed } = requireWorkspaceToolContext(context, access, input.filePath);
            const file = await getLibraryClient().attachWorkspaceFile({
                requestId: input.requestId,
                filePath: input.filePath,
                workspaceDir,
                sha256: input.sha256,
                filename: input.filename,
                mediaType: input.mediaType,
                stores: input.stores,
                agents: input.agents,
                uploadedBy: access.agentId,
                sandboxed,
                canReadLibrary: true,
            }, access.assertCurrent);
            return maybeProject(context, "library_attach_file", file);
        },
        async remember(input, context) {
            const access = await resolveContextAccess(context, { write: true });
            const res = await runOnStore(access, (client, pinned) => client.remember(pinned, input));
            return maybeProject(context, "remember", res);
        },
        async save_page(input, context) {
            const access = await resolveContextAccess(context, { write: true });
            const res = await runOnStore(access, (client, pinned) => client.savePage(pinned, input));
            return maybeProject(context, "save_page", res);
        },
        async edit_body(input, context) {
            const access = await resolveContextAccess(context, { write: true });
            const res = await runOnStore(access, (client, pinned) => client.editBody(pinned, input));
            return maybeProject(context, "edit_body", res);
        },
        async attach(input, context) {
            const access = await resolveContextAccess(context, { write: true });
            return runOnStore(access, (client, pinned) => client.attach(pinned, input));
        },
        async attach_file(input, context) {
            const access = await resolveContextAccess(context, { write: true });
            const { workspaceDir, sandboxed } = requireWorkspaceToolContext(context, access, input.filePath);
            return runOnStore(access, (client, pinned) => client.attachFile(pinned, {
                ...input,
                workspaceDir,
                sandboxed,
            }));
        },
        async evidence_read(input, context) {
            const access = await resolveContextAccess(context, { write: false });
            const prep = await runOnStore(access, async (client, pinned) => {
                const recRes = await client.record(pinned, { id: input.id });
                const ev = recRes.record?.metadata.evidence?.find((e) => e.path === input.path && e.sha256 === input.sha256);
                const evSourceKind = ev?.sourceKind ?? ev?.source_kind ?? "vault";
                if (ev && evSourceKind === "library") {
                    requireLibraryRead(access);
                    const anchors = await client.listEvidenceAnchors(pinned, { recordId: input.id });
                    const anchor = anchors.find((a) => a.sourceKind === "library" && a.path === input.path && a.sha256 === input.sha256);
                    const fileId = ev.fileId ?? ev.file_id ?? anchor?.sourceId ?? "";
                    if (fileId) {
                        return {
                            kind: "library",
                            pinned,
                            record: recRes.record,
                            ev,
                            anchor,
                            fileId,
                        };
                    }
                    const staticRes = await client.evidenceRead(pinned, input);
                    return { kind: "static-library", staticRes };
                }
                const vaultRes = await client.evidenceRead(pinned, input);
                return { kind: "vault", vaultRes };
            });
            if (prep.kind === "vault") {
                return prep.vaultRes;
            }
            if (prep.kind === "static-library") {
                const slicedStatic = sliceEvidenceText(prep.staticRes.text, input.offset, input.maxChars);
                return { ...prep.staticRes, text: slicedStatic.text, offset: slicedStatic.offset };
            }
            prep.pinned.assertCurrent();
            const offset = Math.max(0, Math.floor(input.offset ?? 0));
            const maxChars = Math.max(1, Math.floor(input.maxChars ?? 3000));
            try {
                const win = await getLibraryClient().readFileWindow({
                    fileId: prep.fileId,
                    startLine: input.startLine ?? prep.ev.startLine ?? prep.ev.start_line ?? 1,
                    endLine: input.endLine ?? prep.ev.endLine ?? prep.ev.end_line,
                    maxChars: Math.min(10_000_000, offset + maxChars),
                    storeKey: prep.pinned.storeKey,
                    agentId: prep.pinned.agentId,
                    canReadLibrary: true,
                }, prep.pinned.assertCurrent);
                prep.pinned.assertCurrent();
                const hashMatches = win.sha256 === prep.ev.sha256;
                const sliced = sliceEvidenceText(win.text, offset, maxChars);
                return {
                    record: {
                        id: prep.record.id,
                        revision: prep.record.revision,
                        hash: prep.record.hash,
                    },
                    source: { filename: win.filename, sha256: win.sha256, sourceKind: "library" },
                    range: { startLine: win.startLine, endLine: win.endLine },
                    text: sliced.text,
                    offset: sliced.offset,
                    verification: {
                        hashMatches,
                        rangeValid: true,
                        anchorState: prep.anchor?.state ?? (hashMatches ? "intact" : "changed"),
                        ...(!hashMatches ? { warning: "外部证据文件已变更，建议核对锚点。" } : {}),
                    },
                };
            }
            catch (err) {
                rethrowIfAuthorizationError(err);
                const sliced = sliceEvidenceText(prep.ev.quote ?? "", offset, maxChars);
                return {
                    record: {
                        id: prep.record.id,
                        revision: prep.record.revision,
                        hash: prep.record.hash,
                    },
                    source: {
                        filename: prep.ev.filename ?? path.basename(prep.ev.path),
                        sha256: prep.ev.sha256,
                        sourceKind: "library",
                    },
                    range: {
                        startLine: input.startLine ?? prep.ev.startLine ?? prep.ev.start_line ?? 1,
                        endLine: input.endLine ?? prep.ev.endLine ?? prep.ev.end_line ?? 1,
                    },
                    text: sliced.text,
                    offset: sliced.offset,
                    verification: {
                        hashMatches: false,
                        rangeValid: false,
                        anchorState: prep.anchor?.state === "unverified" ? "unverified" : "missing",
                        warning: "外部证据文件已缺失或不可达，保留写入时静态摘录。",
                    },
                };
            }
        },
        async correct(input, context) {
            const access = await resolveContextAccess(context, { write: true });
            const res = await runOnStore(access, (client, pinned) => client.correct(pinned, input));
            return maybeProject(context, "correct", res);
        },
        async withdraw(input, context) {
            const access = await resolveContextAccess(context, { write: true });
            const res = await runOnStore(access, (client, pinned) => client.withdraw(pinned, input));
            return maybeProject(context, "withdraw", res);
        },
        async create_claim(input, context) {
            const access = await resolveContextAccess(context, { write: true });
            const res = await runOnStore(access, (client, pinned) => client.remember(pinned, toRememberInput(input)));
            return maybeProject(context, "create_claim", {
                ok: res.state === "published",
                receipt: res.receipt,
                id: res.id,
                recordIds: res.recordIds,
                decisions: res.rememberItems,
            });
        },
        async create_relationship(input, context) {
            const access = await resolveContextAccess(context, { write: true });
            const res = await runOnStore(access, (client, pinned) => client.createRelationship(pinned, input));
            return maybeProject(context, "create_relationship", {
                ok: res.ok,
                receipt: res.receipt,
                id: res.id,
            });
        },
        async publish_batch(input, context) {
            const access = await resolveContextAccess(context, { write: true });
            const initialized = await checkStoreExists(access.storeKey);
            if (!initialized) {
                throw new Error("Store is not initialized; batch publication requires an existing Vault.");
            }
            const res = await runOnStore(access, (client, pinned) => client.publishBatch(pinned, input));
            return maybeProject(context, "publish_batch", res);
        },
        async source_check(input, context) {
            const access = await resolveContextAccess(context, { write: false });
            const initialized = await checkStoreExists(access.storeKey);
            if (!initialized) {
                throw new Error("Store is not initialized; source check requires an existing Vault.");
            }
            const res = await runOnStore(access, (client, pinned) => client.sourceCheck(pinned, input));
            return maybeProject(context, "source_check", res);
        },
        async annotate(input, context) {
            const access = await resolveContextAccess(context, { write: true });
            const res = await runOnStore(access, (client, pinned) => client.annotate(pinned, input));
            return maybeProject(context, "annotate", {
                ok: res.ok,
                receipt: res.receipt,
                id: res.id,
            });
        },
        async extract_section(input, context) {
            const access = await resolveContextAccess(context, { write: true });
            const initialized = await checkStoreExists(access.storeKey);
            if (!initialized) {
                throw new Error("Store is not initialized; section extraction requires an existing Vault.");
            }
            const res = await runOnStore(access, (client, pinned) => client.extractSection(pinned, input));
            return maybeProject(context, "extract_section", res);
        },
        async reconcile_evidence(input, context) {
            const access = await resolveContextAccess(context, { write: true });
            const initialized = await checkStoreExists(access.storeKey);
            if (!initialized) {
                throw new Error("Store is not initialized; evidence reconciliation requires an existing Vault.");
            }
            const res = await runOnStore(access, (client, pinned) => client.reconcileEvidence(pinned, input));
            return maybeProject(context, "reconcile_evidence", res);
        },
        async explore(input, context) {
            const access = await resolveContextAccess(context, { write: false });
            const scope = input.scope ?? "all";
            if (scope === "library") {
                requireLibraryRead(access);
            }
            const offset = Math.max(0, Math.floor(input.offset ?? 0));
            const limit = Math.max(1, Math.min(FEATURE_BUDGET.maxExploreNodes, Math.floor(input.limit ?? 100)));
            const view = input.view ?? "auto";
            // O-10: compact callers get coordinates by default; full callers opt in.
            const includeLayout = input.includeLayout ?? (input.format === "compact");
            // O-9: `format: "compact"` opts into the tuple wire form; the default
            // (`full`) path is byte-for-byte unchanged for every existing caller.
            const isGraphPayload = (value) => typeof value === "object" &&
                value !== null &&
                Array.isArray(value.nodes);
            const admitExplorePayload = (payload) => {
                const admitted = admitRowsWithinBudget(payload.nodes, (rows) => {
                    const ids = new Set(rows.map((node) => node.id));
                    return {
                        ...payload,
                        nodes: rows,
                        edges: rows.length === payload.nodes.length
                            ? payload.edges
                            : payload.edges.filter((edge) => ids.has(edge.from) && ids.has(edge.to)),
                        nextOffset: rows.length > 0 && payload.offset + rows.length < payload.total
                            ? payload.offset + rows.length
                            : null,
                    };
                }, {
                    maxNodes: SAFE_OUTPUT_BUDGET.maxJsonNodes,
                    maxBytes: SAFE_OUTPUT_BUDGET.maxSerializedBytes,
                });
                return admitted.payload;
            };
            const finishExplore = async (payload, budget = "none") => {
                let base = payload;
                if (isGraphPayload(payload)) {
                    if (input.format !== "compact") {
                        if (budget === "fit") {
                            base = fitExploreToBudget(payload);
                        }
                        else if (budget === "admit") {
                            base = admitExplorePayload(payload);
                        }
                    }
                    if (includeLayout) {
                        const withLayout = await attachLayout(base);
                        if (input.format === "compact") {
                            // Compact is budgeted as tuples after encoding; never drop the
                            // layout by measuring the pre-encode full-object shape.
                            base = withLayout;
                        }
                        else if (withLayout.layout !== undefined &&
                            isPluginJsonValue(withLayout, {
                                maxNodes: SAFE_OUTPUT_BUDGET.maxJsonNodes,
                                maxSerializedBytes: SAFE_OUTPUT_BUDGET.maxSerializedBytes,
                            })) {
                            base = withLayout;
                        }
                    }
                }
                if (input.format === "compact" && isGraphPayload(base)) {
                    const compact = fitCompactExploreToBudget(encodeCompactExplorePayload(base));
                    return maybeProject(context, "explore", compact);
                }
                return maybeProject(context, "explore", base);
            };
            const includeVault = scope !== "library";
            const includeLibrary = scope !== "vault" && access.canReadLibrary === true;
            const { vault, library } = await loadExploreOverviews(access, includeVault, includeLibrary);
            const vaultVisibleCount = vault?.summaryCount ?? 0;
            const libraryVisibleCount = library?.visibleNodeCount ?? 0;
            const visibleCount = vaultVisibleCount + libraryVisibleCount;
            const explicitMinScore = input.minScore !== undefined && Number.isFinite(input.minScore);
            const minScore = explicitMinScore
                ? Math.max(0, Math.min(1, input.minScore))
                : resolveAdaptiveMinScore(visibleCount);
            const graphMeta = vault !== null
                ? {
                    graphModel: vault.graphModel ?? "document",
                    excludedClaimCount: vault.excludedClaimCount ?? 0,
                }
                : null;
            const withGraphMeta = (payload) => {
                if (!graphMeta)
                    return payload;
                return { ...payload, ...graphMeta };
            };
            /**
             * O-10: ask the owning worker for the canonical layout of the final node
             * set. The view key binds the graph version(s) so an updated graph misses
             * automatically; the worker validates coverage and otherwise recomputes.
             * Layout is optional — an RPC failure lets the client recompute safely.
             */
            async function attachLayout(payload) {
                if (!includeLayout || payload.nodes.length === 0) {
                    return payload;
                }
                if (payload.degradedReason === "graph_indexing") {
                    return payload;
                }
                const level = payload.level ?? "nodes";
                const hasVaultNodes = payload.nodes.some((node) => node.sourceKind === "vault");
                const useLibraryTable = !hasVaultNodes && (scope === "library" || vault === null);
                const keyScope = scope === "all" ? "all" : useLibraryTable ? "library" : "vault";
                const aclHash16 = exploreAclHash16(access.storeKey, access.agentId);
                const keyLimit = level === "ego"
                    ? Math.max(1, Math.min(FEATURE_BUDGET.maxExploreEgoNodes, Math.floor(input.limit ?? FEATURE_BUDGET.maxExploreEgoNodes)))
                    : level === "subgraph"
                        ? Math.max(1, Math.min(FEATURE_BUDGET.maxExploreExpandNodes, Math.floor(input.limit ?? FEATURE_BUDGET.maxExploreExpandNodes)))
                        : limit;
                const viewKey = buildExploreLayoutViewKey({
                    scope: keyScope,
                    ...(keyScope !== "vault" ? { aclHash16 } : {}),
                    level,
                    offset: payload.offset,
                    limit: keyLimit,
                    minScore: payload.effectiveMinScore ?? minScore,
                    ...(payload.focusId !== undefined ? { focusId: payload.focusId } : {}),
                    ...(payload.depth !== undefined ? { depth: payload.depth } : {}),
                });
                let graphVersion;
                let auxVersion = 0;
                if (keyScope === "all") {
                    graphVersion = vault?.graphVersion ?? library?.graphVersion ?? 0;
                    if (vault) {
                        auxVersion = library?.graphVersion ?? 0;
                    }
                }
                else if (useLibraryTable) {
                    graphVersion = library?.graphVersion ?? 0;
                }
                else {
                    graphVersion = vault?.graphVersion ?? 0;
                }
                const request = {
                    viewKey,
                    graphVersion,
                    auxVersion,
                    nodes: payload.nodes.map((node) => ({
                        id: node.id,
                        degree: Number.isFinite(node.degree) ? node.degree : 0,
                    })),
                    edges: payload.edges.map((edge) => ({
                        from: edge.from,
                        to: edge.to,
                        score: edge.score,
                    })),
                };
                try {
                    const layout = useLibraryTable
                        ? await getLibraryClient().exploreLayout({
                            ...request,
                            storeKey: access.storeKey,
                            agentId: access.agentId,
                            canReadLibrary: true,
                        }, access.assertCurrent)
                        : await runOnStore(access, (client, pinned) => client.exploreLayout(pinned, request));
                    return { ...payload, layout };
                }
                catch {
                    return payload;
                }
            }
            if (view === "ego") {
                const claimId = input.id ?? "";
                if (!claimId || scope === "library" || !includeVault || vault === null) {
                    return finishExplore(withGraphMeta({
                        ...emptyExploreGraph(scope),
                        level: "ego",
                        ...(claimId ? { focusId: claimId } : {}),
                    }));
                }
                const egoLimit = Math.max(1, Math.min(FEATURE_BUDGET.maxExploreEgoNodes, Math.floor(input.limit ?? FEATURE_BUDGET.maxExploreEgoNodes)));
                const ego = await runOnStore(access, (client, pinned) => client.exploreClaimEgo(pinned, {
                    claimId,
                    limit: egoLimit,
                    ...(input.fromPageId ? { fromPageId: input.fromPageId } : {}),
                }));
                return finishExplore(withGraphMeta(buildExploreClaimEgoPayload(scope, claimId, ego)), "fit");
            }
            if (input.id) {
                const id = input.id;
                const isCluster = id.startsWith("cluster:");
                const wantsDepth = input.depth !== undefined;
                const depth = Math.max(1, Math.min(FEATURE_BUDGET.maxExploreExpandDepth, Math.floor(input.depth ?? 1)));
                const isSubgraph = wantsDepth || isCluster;
                const expandLimit = isSubgraph
                    ? Math.max(1, Math.min(FEATURE_BUDGET.maxExploreExpandNodes, Math.floor(input.limit ?? FEATURE_BUDGET.maxExploreExpandNodes)))
                    : 6;
                let expanded = null;
                if (includeVault && vault !== null && (!isCluster || id.startsWith("cluster:v:"))) {
                    const graph = await runOnStore(access, (client, pinned) => client.exploreExpand(pinned, {
                        id,
                        depth: wantsDepth ? depth : 1,
                        limit: expandLimit,
                    }));
                    if (graph.nodes.length > 0) {
                        expanded = { graph, sourceKind: "vault" };
                    }
                }
                if (!expanded &&
                    includeLibrary &&
                    library !== null &&
                    (!isCluster || id.startsWith("cluster:l:"))) {
                    const graph = await getLibraryClient().exploreExpand({
                        id,
                        depth: wantsDepth ? depth : 1,
                        limit: expandLimit,
                        storeKey: access.storeKey,
                        agentId: access.agentId,
                        canReadLibrary: true,
                    }, access.assertCurrent);
                    if (graph.nodes.length > 0) {
                        expanded = { graph, sourceKind: "library" };
                    }
                }
                if (!wantsDepth && !isCluster) {
                    if (!expanded) {
                        return finishExplore({ scope, node: null, neighbors: [] });
                    }
                    const { graph, sourceKind } = expanded;
                    const nodesById = new Map(graph.nodes.map((node) => [node.id, node]));
                    const focus = nodesById.get(id);
                    if (!focus) {
                        return finishExplore({ scope, node: null, neighbors: [] });
                    }
                    const neighbors = graph.edges
                        .filter((edge) => (edge.from === id || edge.to === id) && edge.score >= minScore)
                        .flatMap((edge) => {
                        const otherId = edge.from === id ? edge.to : edge.from;
                        const other = nodesById.get(otherId);
                        return other
                            ? [
                                {
                                    id: other.id,
                                    sourceKind,
                                    title: truncateTitle(other.title),
                                    score: edge.score,
                                    terms: edge.terms.slice(0, FEATURE_BUDGET.maxExploreNeighborTerms),
                                },
                            ]
                            : [];
                    })
                        .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
                        .slice(0, 5);
                    return finishExplore({
                        scope,
                        node: { id: focus.id, sourceKind, title: truncateTitle(focus.title) },
                        neighbors,
                    });
                }
                if (!expanded) {
                    return finishExplore(withEffectiveMinScore(withGraphMeta({
                        ...emptyExploreGraph(scope),
                        level: "subgraph",
                        focusId: id,
                        depth,
                    }), minScore));
                }
                return finishExplore(withEffectiveMinScore(withGraphMeta(buildExploreSubgraphPayload(scope, expanded.sourceKind, expanded.graph, minScore)), minScore), "fit");
            }
            const coldSource = [vault, library].find((overview) => overview?.coldStart === true);
            if (coldSource) {
                const nodes = [];
                if (vault?.coldStart) {
                    const rows = await runOnStore(access, (client, pinned) => client.getExploreSummaries(pinned, {
                        limit: FEATURE_BUDGET.maxExploreNodes,
                        ...(vault.graphModel === "page" ? { recordKind: "page" } : {}),
                    }));
                    for (const row of rows) {
                        nodes.push({
                            id: row.sourceId,
                            sourceKind: "vault",
                            title: truncateTitle(row.title),
                            degree: 0,
                        });
                    }
                }
                if (library?.coldStart) {
                    const rows = await getLibraryClient().getExploreSummaries({
                        storeKey: access.storeKey,
                        agentId: access.agentId,
                        canReadLibrary: true,
                        limit: FEATURE_BUDGET.maxExploreNodes,
                    }, access.assertCurrent);
                    for (const row of rows) {
                        nodes.push({
                            id: row.fileId,
                            sourceKind: "library",
                            title: truncateTitle(row.title),
                            degree: 0,
                        });
                    }
                }
                return finishExplore(withEffectiveMinScore(withGraphMeta({
                    scope,
                    nodes: nodes.slice(0, FEATURE_BUDGET.maxExploreNodes),
                    edges: [],
                    total: visibleCount,
                    offset: 0,
                    nextOffset: null,
                    level: "nodes",
                    degraded: true,
                    degradedReason: "graph_indexing",
                    hint: coldSource.hint ??
                        "图谱社区索引正在后台构建，请稍后刷新或运行维护任务。",
                }), minScore), "fit");
            }
            const useNodeLayer = view === "nodes" ||
                (view !== "clusters" && visibleCount <= FEATURE_BUDGET.exploreLodThreshold);
            if (useNodeLayer) {
                const explicitSample = view === "nodes" && visibleCount > FEATURE_BUDGET.exploreLodThreshold;
                const pageModel = includeVault && vault !== null && vault.graphModel === "page";
                const hasLibraryNodes = includeLibrary && library !== null && libraryVisibleCount > 0;
                // O-4: a Vault-only node layer reads the precomputed page graph directly,
                // so active claims can never leak into the small-store path.
                if (pageModel && !hasLibraryNodes) {
                    const liveMinScore = explicitMinScore && visibleCount <= FEATURE_BUDGET.exploreLodThreshold
                        ? minScore
                        : undefined;
                    const page = await runOnStore(access, (client, pinned) => client.exploreNodesPage(pinned, {
                        offset,
                        limit,
                        minScore,
                        maxEdges: FEATURE_BUDGET.maxExploreEdges,
                        ...(liveMinScore !== undefined ? { liveMinScore } : {}),
                    }));
                    const pageNodes = page.nodes.map((node) => ({
                        id: node.id,
                        sourceKind: "vault",
                        title: truncateTitle(node.title),
                        degree: node.degree,
                        recordKind: "page",
                        recordType: node.recordType.slice(0, 64),
                        claimCount: node.claimCount,
                    }));
                    const payload = {
                        scope,
                        nodes: pageNodes,
                        edges: page.edges.map((edge) => ({
                            from: edge.from,
                            to: edge.to,
                            score: edge.score,
                            terms: edge.terms,
                            ...(edge.edgeKind ? { edgeKind: edge.edgeKind } : {}),
                            ...(edge.weight !== undefined ? { weight: edge.weight } : {}),
                        })),
                        total: page.total,
                        offset,
                        nextOffset: offset + pageNodes.length < page.total
                            ? offset + pageNodes.length
                            : null,
                    };
                    return finishExplore(withEffectiveMinScore(withGraphMeta(payload), minScore), "fit");
                }
                // O-4 with Library nodes visible: keep the Vault page projection (page
                // metadata + shared-claim edges) and merge Library nodes with their
                // Library-internal and cross-source semantic edges.
                if (pageModel) {
                    const liveMinScore = explicitMinScore && visibleCount <= FEATURE_BUDGET.exploreLodThreshold
                        ? minScore
                        : undefined;
                    const page = await runOnStore(access, (client, pinned) => client.exploreNodesPage(pinned, {
                        offset: 0,
                        limit: FEATURE_BUDGET.maxExploreNodes,
                        minScore,
                        maxEdges: FEATURE_BUDGET.maxExploreEdges,
                        ...(liveMinScore !== undefined ? { liveMinScore } : {}),
                    }));
                    const vaultNodeIds = page.nodes.map((node) => node.id);
                    const vaultRows = await runOnStore(access, (client, pinned) => client.getExploreSummaries(pinned, {
                        recordKind: "page",
                        ids: vaultNodeIds,
                    }));
                    const vaultRowById = new Map(vaultRows.map((row) => [row.sourceId, row]));
                    const vaultInputs = [];
                    for (const id of vaultNodeIds) {
                        const row = vaultRowById.get(id);
                        if (!row)
                            continue;
                        vaultInputs.push({
                            id: row.sourceId,
                            sourceKind: "vault",
                            title: row.title,
                            terms: row.terms,
                        });
                    }
                    const libraryInputs = [];
                    if (includeLibrary && library && libraryVisibleCount > 0) {
                        const rows = await getLibraryClient().getExploreSummaries({
                            storeKey: access.storeKey,
                            agentId: access.agentId,
                            canReadLibrary: true,
                            ...(explicitSample ? { limit: FEATURE_BUDGET.maxExploreNodes } : {}),
                        }, access.assertCurrent);
                        for (const summary of rows) {
                            libraryInputs.push({
                                id: summary.fileId,
                                sourceKind: "library",
                                title: summary.title,
                                terms: summary.terms,
                            });
                        }
                    }
                    const libraryIds = new Set(libraryInputs.map((input) => input.id));
                    const semantic = buildExploreGraph([...vaultInputs, ...libraryInputs], {
                        minScore,
                    });
                    const crossEdges = semantic.edges.filter((edge) => libraryIds.has(edge.from) || libraryIds.has(edge.to));
                    const libraryDegree = new Map();
                    for (const input of libraryInputs) {
                        libraryDegree.set(input.id, 0);
                    }
                    const vaultIdSet = new Set(vaultNodeIds);
                    const vaultCrossDegree = new Map();
                    for (const edge of crossEdges) {
                        if (libraryDegree.has(edge.from)) {
                            libraryDegree.set(edge.from, (libraryDegree.get(edge.from) ?? 0) + 1);
                        }
                        if (libraryDegree.has(edge.to)) {
                            libraryDegree.set(edge.to, (libraryDegree.get(edge.to) ?? 0) + 1);
                        }
                        if (vaultIdSet.has(edge.from)) {
                            vaultCrossDegree.set(edge.from, (vaultCrossDegree.get(edge.from) ?? 0) + 1);
                        }
                        if (vaultIdSet.has(edge.to)) {
                            vaultCrossDegree.set(edge.to, (vaultCrossDegree.get(edge.to) ?? 0) + 1);
                        }
                    }
                    const vaultNodes = page.nodes.map((node) => ({
                        id: node.id,
                        sourceKind: "vault",
                        title: truncateTitle(node.title),
                        degree: node.degree + (vaultCrossDegree.get(node.id) ?? 0),
                        recordKind: "page",
                        recordType: node.recordType.slice(0, 64),
                        claimCount: node.claimCount,
                    }));
                    const libraryNodes = libraryInputs.map((input) => ({
                        id: input.id,
                        sourceKind: "library",
                        title: truncateTitle(input.title),
                        degree: libraryDegree.get(input.id) ?? 0,
                    }));
                    const allNodes = [...vaultNodes, ...libraryNodes].sort((a, b) => b.degree - a.degree || a.id.localeCompare(b.id));
                    const total = allNodes.length;
                    const pageNodes = truncateExploreTitles(allNodes.slice(offset, offset + limit));
                    const pageIds = new Set(pageNodes.map((node) => node.id));
                    const edgeByKey = new Map();
                    for (const edge of page.edges) {
                        if (pageIds.has(edge.from) && pageIds.has(edge.to)) {
                            edgeByKey.set(`${edge.from}|${edge.to}`, edge);
                        }
                    }
                    for (const edge of crossEdges) {
                        if (pageIds.has(edge.from) && pageIds.has(edge.to)) {
                            edgeByKey.set(`${edge.from}|${edge.to}`, {
                                ...edge,
                                edgeKind: "semantic",
                                weight: edge.weight ?? 1,
                            });
                        }
                    }
                    const edges = capExploreEdges([...edgeByKey.values()]);
                    return finishExplore(withEffectiveMinScore(withGraphMeta({
                        scope,
                        nodes: pageNodes,
                        edges,
                        total,
                        offset,
                        nextOffset: offset + pageNodes.length < total
                            ? offset + pageNodes.length
                            : null,
                    }), minScore), "admit");
                }
                const nodes = [];
                if (includeVault && vault && vaultVisibleCount > 0) {
                    const vaultSummaryOpts = explicitSample
                        ? { limit: FEATURE_BUDGET.maxExploreNodes }
                        : undefined;
                    const rows = await runOnStore(access, (client, pinned) => client.getExploreSummaries(pinned, vaultSummaryOpts));
                    for (const summary of rows) {
                        nodes.push({
                            id: summary.sourceId,
                            sourceKind: "vault",
                            title: summary.title,
                            terms: summary.terms,
                        });
                    }
                }
                if (includeLibrary && library && libraryVisibleCount > 0) {
                    const rows = await getLibraryClient().getExploreSummaries({
                        storeKey: access.storeKey,
                        agentId: access.agentId,
                        canReadLibrary: true,
                        ...(explicitSample ? { limit: FEATURE_BUDGET.maxExploreNodes } : {}),
                    }, access.assertCurrent);
                    for (const summary of rows) {
                        nodes.push({
                            id: summary.fileId,
                            sourceKind: "library",
                            title: summary.title,
                            terms: summary.terms,
                        });
                    }
                }
                const graph = buildExploreGraph(nodes, { minScore });
                const total = graph.nodes.length;
                const page = graph.nodes.slice(offset, offset + limit);
                const pageNodes = truncateExploreTitles(page);
                const pageIds = new Set(pageNodes.map((node) => node.id));
                const edges = capExploreEdges(graph.edges.filter((edge) => pageIds.has(edge.from) && pageIds.has(edge.to)));
                return finishExplore(withEffectiveMinScore(withGraphMeta({
                    scope,
                    nodes: pageNodes,
                    edges,
                    total,
                    offset,
                    nextOffset: offset + pageNodes.length < total
                        ? offset + pageNodes.length
                        : null,
                }), minScore), "admit");
            }
            const clusterSources = [];
            if (includeVault && vault) {
                clusterSources.push({ sourceKind: "vault", overview: vault });
            }
            if (includeLibrary && library) {
                clusterSources.push({ sourceKind: "library", overview: library });
            }
            if (clusterSources.length === 0) {
                return finishExplore(withEffectiveMinScore(withGraphMeta(emptyExploreGraph(scope)), minScore));
            }
            return finishExplore(withEffectiveMinScore(buildExploreClusterPayload(scope, clusterSources, {
                offset,
                limit,
                maxEdges: FEATURE_BUDGET.maxExploreEdges,
                minScore,
            }), minScore), "fit");
        },
        async explore_evidence(input, context) {
            const access = await resolveContextAccess(context, { write: false });
            const limit = Math.max(1, Math.min(10, Math.floor(input.limit ?? 5)));
            if (input.fromId.startsWith("cluster:") || input.toId.startsWith("cluster:")) {
                throw new Error("Explore evidence requires concrete record/file IDs; expand the cluster first.");
            }
            if (input.fromId === input.toId) {
                throw new Error("Explore evidence requires two distinct nodes; fromId and toId must differ.");
            }
            const includeLibrary = access.canReadLibrary === true;
            const vaultAvailable = await checkStoreExists(access.storeKey);
            const libraryAvailable = includeLibrary;
            const byId = new Map();
            if (vaultAvailable) {
                const rows = await runOnStore(access, (client, pinned) => client.getExploreSummaries(pinned, { ids: [input.fromId, input.toId] }));
                for (const row of rows) {
                    byId.set(row.sourceId, {
                        node: {
                            id: row.sourceId,
                            sourceKind: "vault",
                            title: row.title,
                            terms: row.terms,
                        },
                        sourceKind: "vault",
                    });
                }
            }
            if (libraryAvailable) {
                const rows = await getLibraryClient().getExploreSummaries({
                    storeKey: access.storeKey,
                    agentId: access.agentId,
                    canReadLibrary: true,
                    ids: [input.fromId, input.toId],
                }, access.assertCurrent);
                for (const row of rows) {
                    byId.set(row.fileId, {
                        node: {
                            id: row.fileId,
                            sourceKind: "library",
                            title: row.title,
                            terms: row.terms,
                        },
                        sourceKind: "library",
                    });
                }
            }
            if (!byId.has(input.fromId)) {
                throw new Error(`Explore node not found: "${input.fromId}".`);
            }
            if (!byId.has(input.toId)) {
                throw new Error(`Explore node not found: "${input.toId}".`);
            }
            const fromEntry = byId.get(input.fromId);
            const toEntry = byId.get(input.toId);
            // O-4: two Vault pages may share explicit claims rather than terms. The link
            // tables answer this without loading the graph or scanning the Vault. Keep
            // the result so shared claims and shared-term snippets can be returned together.
            let sharedClaims = [];
            let totalSharedClaims = 0;
            if (fromEntry.sourceKind === "vault" &&
                toEntry.sourceKind === "vault" &&
                vaultAvailable) {
                const shared = await runOnStore(access, (client, pinned) => client.exploreSharedClaims(pinned, input.fromId, input.toId, FEATURE_BUDGET.maxExploreSharedClaims));
                if (shared.total > 0) {
                    totalSharedClaims = shared.total;
                    sharedClaims = shared.claims.map((claim) => ({
                        id: claim.id,
                        title: truncateTitle(claim.title),
                        ...(claim.claimKind ? { claimKind: claim.claimKind.slice(0, 64) } : {}),
                        ...(claim.assertionOrigin
                            ? { assertionOrigin: claim.assertionOrigin.slice(0, 64) }
                            : {}),
                        ...(claim.excerpt ? { excerpt: truncateExcerpt(claim.excerpt) } : {}),
                        ...(claim.updatedAt ? { updatedAt: claim.updatedAt.slice(0, 64) } : {}),
                    }));
                }
            }
            // Point-read the precomputed edge when both ends share a source; cross-source
            // pairs are scored on just those two summaries (O(1)), never the whole graph.
            let edge = null;
            if (fromEntry.sourceKind === toEntry.sourceKind) {
                if (fromEntry.sourceKind === "vault" && vaultAvailable) {
                    edge = await runOnStore(access, (client, pinned) => client.exploreEdgeSummary(pinned, input.fromId, input.toId));
                }
                else if (fromEntry.sourceKind === "library" && libraryAvailable) {
                    edge = await getLibraryClient().exploreEdgeSummary({
                        fromId: input.fromId,
                        toId: input.toId,
                        storeKey: access.storeKey,
                        agentId: access.agentId,
                        canReadLibrary: true,
                    }, access.assertCurrent);
                }
            }
            // A persisted shared-claims edge intentionally stores no terms. Recompute
            // the pair's shared terms so the shared claim list and snippet evidence can
            // be returned together, and so an explicit `term` can still be validated.
            if (!edge || edge.terms.length === 0) {
                const pair = buildExploreGraph([fromEntry.node, toEntry.node], { minScore: 0 });
                const found = pair.edges.find((candidate) => (candidate.from === input.fromId && candidate.to === input.toId) ||
                    (candidate.from === input.toId && candidate.to === input.fromId));
                if (found) {
                    edge = edge
                        ? { ...edge, terms: found.terms }
                        : { fromId: found.from, toId: found.to, score: found.score, terms: found.terms };
                }
            }
            if (!edge) {
                if (sharedClaims.length > 0) {
                    return {
                        term: "",
                        from: [],
                        to: [],
                        edgeKind: "shared_claims",
                        sharedClaims,
                        totalSharedClaims,
                    };
                }
                throw new Error(`Explore relation not found between "${input.fromId}" and "${input.toId}".`);
            }
            const term = resolveEvidenceTerm(edge.terms, input.term);
            if (!term) {
                if (sharedClaims.length > 0) {
                    return {
                        term: "",
                        from: [],
                        to: [],
                        edgeKind: "shared_claims",
                        sharedClaims,
                        totalSharedClaims,
                    };
                }
                return { term: "", from: [], to: [] };
            }
            const fetchSnippets = async (entry) => {
                if (entry.sourceKind === "vault") {
                    const chunks = await runOnStore(access, (client, pinned) => client.exploreSnippets(pinned, entry.node.id, term, limit));
                    return chunks.map(evidenceSnippet);
                }
                const chunks = await getLibraryClient().exploreSnippets({
                    fileId: entry.node.id,
                    term,
                    limit,
                    storeKey: access.storeKey,
                    agentId: access.agentId,
                    canReadLibrary: true,
                }, access.assertCurrent);
                return chunks.map(evidenceSnippet);
            };
            const [from, to] = await Promise.all([
                fetchSnippets(fromEntry),
                fetchSnippets(toEntry),
            ]);
            return {
                term,
                from,
                to,
                edgeKind: sharedClaims.length > 0
                    ? "shared_claims"
                    : edge.edgeKind ?? "semantic",
                terms: edge.terms.slice(0, 16),
                ...(sharedClaims.length > 0 ? { sharedClaims, totalSharedClaims } : {}),
            };
        },
        async ontology(input, context) {
            const access = await resolveContextAccess(context, { write: false });
            const initialized = await checkStoreExists(access.storeKey);
            if (!initialized) {
                return maybeProject(context, "ontology", bundledOntologyView(input));
            }
            const full = await runOnStore(access, (client, pinned) => client.ontologyView(pinned, input));
            return maybeProject(context, "ontology", full);
        },
        async relink(input, context) {
            const dryRun = input.dryRun !== false;
            if (input.include === "all" && !dryRun) {
                throw new Error('include:"all" requires dryRun:true.');
            }
            const access = await resolveContextAccess(context, { write: !dryRun });
            const initialized = await checkStoreExists(access.storeKey);
            if (!initialized) {
                return maybeProject(context, "relink", {
                    dryRun,
                    scanned: 0,
                    linked: 0,
                    ambiguous: 0,
                    noSubject: 0,
                    failed: 0,
                    examples: [],
                    nextCursor: null,
                    message: "Store is not initialized; no claims to relink.",
                });
            }
            const full = await runOnStore(access, (client, pinned) => client.relink(pinned, input));
            return maybeProject(context, "relink", full);
        },
        async history(input, context) {
            const access = await resolveContextAccess(context, { write: false });
            return runOnStore(access, (client, pinned) => client.history(pinned, input));
        },
        async mutation(input, context) {
            const access = await resolveContextAccess(context, { write: false });
            return runOnStore(access, (client, pinned) => client.mutation(pinned, input.requestId));
        },
        // =========================================================================
        // 4 Phase 2 Temporal Chronicle Tools
        // =========================================================================
        async timeline(input, context) {
            const access = await resolveContextAccess(context, { write: false });
            const initialized = await checkStoreExists(access.storeKey);
            if (!initialized) {
                return maybeProject(context, "timeline", emptyChronicle(input));
            }
            const full = await runOnStore(access, (client, pinned) => client.chronicle(pinned, input));
            return maybeProject(context, "timeline", full);
        },
        async chronicle_day(input, context) {
            const access = await resolveContextAccess(context, { write: false });
            const { date, week, timezone, ...filters } = input;
            const day = { date, ...(week !== undefined ? { week } : {}), ...(timezone ? { timezone } : {}) };
            const initialized = await checkStoreExists(access.storeKey);
            if (!initialized) {
                return maybeProject(context, "chronicle_day", emptyChronicle({ ...filters, order: "asc" }, day));
            }
            const full = await runOnStore(access, (client, pinned) => client.chronicle(pinned, { ...filters, order: "asc" }, day));
            return maybeProject(context, "chronicle_day", full);
        },
        async chronicle_since(input, context) {
            const access = await resolveContextAccess(context, { write: false });
            if (!input.since) {
                throw new Error("Invalid since query input.");
            }
            const initialized = await checkStoreExists(access.storeKey);
            if (!initialized) {
                return maybeProject(context, "chronicle_since", emptyChronicle({ ...input, order: "asc" }));
            }
            const full = await runOnStore(access, (client, pinned) => client.chronicle(pinned, { ...input, order: "asc" }));
            return maybeProject(context, "chronicle_since", full);
        },
        async chronicle_last_seen(input, context) {
            const access = await resolveContextAccess(context, { write: false });
            const cutoff = input.occurredOnOrBefore ?? new Date().toISOString();
            const initialized = await checkStoreExists(access.storeKey);
            if (!initialized) {
                return maybeProject(context, "chronicle_last_seen", emptyLastSeen(input));
            }
            const full = await runOnStore(access, async (client, pinned) => {
                const result = await client.chronicle(pinned, {
                    entity: input.entity,
                    until: cutoff,
                    ...(input.eligibility !== undefined ? { eligibility: input.eligibility } : {}),
                    ...(input.includeSources !== undefined ? { includeSources: input.includeSources } : {}),
                    order: "desc",
                    limit: 1,
                });
                return lastSeenOutput(input, cutoff, result);
            });
            return maybeProject(context, "chronicle_last_seen", full);
        },
        async scribe_status(_input, context) {
            const access = await resolveContextAccess(context, { write: false });
            if (access.scope.visibility !== "private") {
                throw new AccessDeniedError("Conversation scribe tools require the private scope.");
            }
            const initialized = await checkStoreExists(access.storeKey);
            if (!initialized) {
                return { checkpoints: [] };
            }
            return runOnStore(access, (client, pinned) => client.scribeStatus(pinned));
        },
        async scribe_plan_conversations(input, context) {
            const access = await resolveContextAccess(context, { write: false });
            if (access.scope.visibility !== "private") {
                throw new AccessDeniedError("Conversation scribe tools require the private scope.");
            }
            for (const source of input.sources) {
                assertSessionKeyForAgent(source.sessionKey, access.agentId);
            }
            const initialized = await checkStoreExists(access.storeKey);
            if (!initialized) {
                return { pending: input.sources.map((source) => source.sessionKey), covered: [] };
            }
            return runOnStore(access, (client, pinned) => client.planConversations(pinned, input));
        },
        async scribe_finish_conversation(input, context) {
            const access = await resolveContextAccess(context, { write: true });
            if (access.scope.visibility !== "private") {
                throw new AccessDeniedError("Conversation scribe tools require the private scope.");
            }
            const initialized = await checkStoreExists(access.storeKey);
            if (!initialized) {
                throw new Error("Store is not initialized; conversation finish requires an existing Vault.");
            }
            return maybeProject(context, "scribe_finish_conversation", await runOnStore(access, (client, pinned) => client.finishConversation(pinned, input)));
        },
        async lifecycle(input, context) {
            if (input.action === "verify") {
                const access = await resolveContextAccess(context, { write: false });
                const initialized = await checkStoreExists(access.storeKey);
                if (!initialized) {
                    return maybeProject(context, "lifecycle", {
                        ok: true,
                        action: "verify",
                        checked: 0,
                        passed: 0,
                        failed: 0,
                        exceptions: [],
                        offset: Math.max(0, Math.floor(input.offset ?? 0)),
                        nextOffset: null,
                        snapshot: "0".repeat(64),
                    });
                }
                const full = await runOnStore(access, (client, pinned) => client.verifyRecords(pinned, input));
                return maybeProject(context, "lifecycle", full);
            }
            const access = await resolveContextAccess(context, { write: true });
            const initialized = await checkStoreExists(access.storeKey);
            if (!initialized) {
                throw new Error("Store is not initialized; lifecycle writes require an existing Vault.");
            }
            if (input.action === "supersede") {
                const res = await runOnStore(access, (client, pinned) => client.supersede(pinned, input));
                return maybeProject(context, "lifecycle", res);
            }
            if (input.action === "merge") {
                const res = await runOnStore(access, (client, pinned) => client.mergePages(pinned, input));
                return maybeProject(context, "lifecycle", res);
            }
            if (input.action === "unmerge") {
                const res = await runOnStore(access, (client, pinned) => client.unmergePages(pinned, input));
                return maybeProject(context, "lifecycle", res);
            }
            const res = await runOnStore(access, (client, pinned) => client.setRecall(pinned, input));
            return maybeProject(context, "lifecycle", res);
        },
        // =========================================================================
        // 15 Control UI Operator Actions
        // =========================================================================
        async recent(input, context) {
            const access = await resolveContextAccess(context, {
                write: false,
                operatorAgentId: input.agentId,
            });
            const parsed = decodeRecentCursor(input.cursor);
            const limit = Math.max(1, Math.min(FEATURE_BUDGET.maxVisualRows, Math.floor(input.limit ?? FEATURE_BUDGET.defaultRecentLimit)));
            const take = limit + 1;
            const initialized = await checkStoreExists(access.storeKey);
            const vaultActive = initialized;
            const libraryActive = input.includeLibrary !== false && access.canReadLibrary;
            const fetchVault = async (opts) => {
                if (!vaultActive) {
                    return { items: [], total: 0, vaultId: null };
                }
                return runOnStore(access, async (client, pinned, store) => {
                    const res = await client.listRecentRecords(pinned, {
                        limit: opts.limit,
                        offset: opts.offset,
                        includeTotal: true,
                        ...(opts.beforeAt !== undefined ? { beforeAt: opts.beforeAt } : {}),
                        ...(opts.beforeId !== undefined ? { beforeId: opts.beforeId } : {}),
                        ...(opts.beforeIdInclusive !== undefined
                            ? { beforeIdInclusive: opts.beforeIdInclusive }
                            : {}),
                    });
                    const items = res.items.map((r) => ({
                        id: r.id,
                        sourceKind: "vault",
                        kind: r.kind,
                        type: r.type,
                        title: truncateTitle(r.title),
                        at: r.updatedAt,
                        path: r.path,
                        revision: r.revision,
                    }));
                    return { items, total: res.total, vaultId: store.vaultId };
                });
            };
            const fetchLibrary = async (opts) => {
                if (!libraryActive) {
                    return { items: [], total: 0 };
                }
                const res = await getLibraryClient().listFilesPage({
                    storeKey: access.storeKey,
                    agentId: access.agentId,
                    canReadLibrary: true,
                    orderBy: "recent",
                    offset: opts.offset,
                    limit: opts.limit,
                    includeTotal: true,
                    ...(opts.beforeAt !== undefined ? { beforeAt: opts.beforeAt } : {}),
                    ...(opts.beforeId !== undefined ? { beforeId: opts.beforeId } : {}),
                    ...(opts.beforeIdInclusive !== undefined
                        ? { beforeIdInclusive: opts.beforeIdInclusive }
                        : {}),
                }, access.assertCurrent);
                const items = res.files.map((f) => ({
                    id: f.fileId,
                    sourceKind: "library",
                    title: truncateTitle(f.filename),
                    at: f.recentAt,
                    path: f.relPath,
                    sha256: f.sha256,
                    parseStatus: f.parseStatus,
                }));
                return { items, total: res.total };
            };
            let effectiveOffset;
            let vaultTotal = 0;
            let libraryTotal = 0;
            let vaultId = null;
            let merged;
            if (parsed.kind === "keyset") {
                // Path A: keyset continuation. Continue strictly after the cursor row in its own source,
                // and inclusively in the other source only when the cursor came from Library (which sorts
                // before Vault at an identical `(at, id)`).
                const cursor = parsed.cursor;
                effectiveOffset = Math.max(0, Math.floor(input.offset ?? cursor.offset ?? 0));
                const [v, l] = await Promise.all([
                    fetchVault({
                        limit: take,
                        offset: 0,
                        beforeAt: cursor.at,
                        beforeId: cursor.id,
                        beforeIdInclusive: cursor.sourceKind === "library",
                    }),
                    fetchLibrary({
                        limit: take,
                        offset: 0,
                        beforeAt: cursor.at,
                        beforeId: cursor.id,
                        beforeIdInclusive: false,
                    }),
                ]);
                vaultTotal = v.total;
                libraryTotal = l.total;
                vaultId = v.vaultId;
                merged = mergeSortedRecent(v.items, l.items, take);
            }
            else {
                // Path B: no keyset — home page, legacy numeric cursor, or "previous page" offset jump.
                effectiveOffset = Math.max(0, Math.floor(input.offset ?? (parsed.kind === "legacy-offset" ? parsed.offset : 0)));
                if (vaultActive && libraryActive) {
                    const fetchLimit = effectiveOffset + take;
                    const [v, l] = await Promise.all([
                        fetchVault({ limit: fetchLimit, offset: 0 }),
                        fetchLibrary({ limit: fetchLimit, offset: 0 }),
                    ]);
                    vaultTotal = v.total;
                    libraryTotal = l.total;
                    vaultId = v.vaultId;
                    const combined = mergeSortedRecent(v.items, l.items, fetchLimit);
                    merged = combined.slice(effectiveOffset, effectiveOffset + take);
                }
                else if (vaultActive) {
                    const v = await fetchVault({ limit: take, offset: effectiveOffset });
                    vaultTotal = v.total;
                    vaultId = v.vaultId;
                    merged = v.items;
                }
                else if (libraryActive) {
                    const l = await fetchLibrary({ limit: take, offset: effectiveOffset });
                    libraryTotal = l.total;
                    merged = l.items;
                }
                else {
                    merged = [];
                }
            }
            const pageCandidates = merged.slice(0, limit);
            const hasMoreAfterPage = merged.length > limit;
            // Fetch warning badges only for the Vault records on this page (≤ limit ≤ 200 IDs).
            const pageVaultIds = pageCandidates
                .filter((item) => item.sourceKind === "vault")
                .map((item) => item.id);
            let warnIds = new Set();
            if (vaultActive && pageVaultIds.length > 0) {
                const anchors = await runOnStore(access, (client, pinned) => client.listEvidenceAnchors(pinned, { recordIds: pageVaultIds }));
                warnIds = new Set(anchors
                    .filter((a) => a.state === "missing" || a.state === "unverified")
                    .map((a) => a.recordId)
                    .filter((id) => Boolean(id)));
            }
            for (const item of pageCandidates) {
                if (item.sourceKind === "vault") {
                    item.hasEvidenceWarning = warnIds.has(item.id);
                }
            }
            const total = vaultTotal + libraryTotal;
            const admitted = admitRowsWithinBudget(pageCandidates, (rows) => {
                const hasMore = hasMoreAfterPage || rows.length < pageCandidates.length;
                const nextOffset = hasMore ? effectiveOffset + rows.length : null;
                const last = rows.at(-1);
                const nextCursor = hasMore && last
                    ? encodeRecentCursor({
                        v: 1,
                        at: last.at,
                        sourceKind: last.sourceKind,
                        id: last.id,
                        offset: nextOffset,
                    })
                    : null;
                return {
                    initialized,
                    vaultId,
                    items: rows,
                    total,
                    offset: effectiveOffset,
                    nextOffset,
                    nextCursor,
                };
            });
            return admitted.payload;
        },
        async records_detail(input, context) {
            const access = await resolveContextAccess(context, {
                write: false,
                operatorAgentId: input.agentId,
            });
            const offset = Math.max(0, Math.floor(input.offset ?? 0));
            const limit = Math.max(1, Math.min(FEATURE_BUDGET.maxVisualRows, Math.floor(input.limit ?? 50)));
            const initialized = await checkStoreExists(access.storeKey);
            if (!initialized) {
                return {
                    initialized: false,
                    vaultId: null,
                    records: [],
                    total: 0,
                    offset,
                    nextOffset: null,
                    facets: { kinds: {}, origins: {}, primitives: {} },
                    issues: [],
                };
            }
            return runOnStore(access, async (client, pinned, store) => {
                const out = await client.browseRecords(pinned, {
                    kind: input.kind,
                    type: input.type,
                    primitive: input.primitive,
                    tag: input.tag,
                    query: input.query,
                    assertionOrigin: input.assertionOrigin,
                    lifecycle: input.lifecycle,
                    historical: input.historical,
                    offset,
                    limit,
                });
                const anchors = await client.listEvidenceAnchors(pinned, {
                    recordIds: out.records.map((record) => record.id),
                });
                return buildRecordsDetailOutput(out.records.map((record) => ({ record, primitive: record.primitive })), anchors, {
                    vaultId: store.vaultId,
                    offset,
                    limit,
                    preSliced: true,
                    total: out.total,
                    facets: out.facets,
                    issues: out.issues,
                });
            });
        },
        async record_detail(input, context) {
            const access = await resolveContextAccess(context, {
                write: false,
                operatorAgentId: input.agentId,
            });
            const initialized = await checkStoreExists(access.storeKey);
            if (!initialized) {
                return {
                    initialized: false,
                    vaultId: null,
                    found: false,
                    record: null,
                    connections: [],
                    evidenceAnchors: [],
                    evidenceWarnings: [],
                    wikilinkTargets: {},
                    history: [],
                    issues: [],
                };
            }
            return runOnStore(access, async (client, pinned, store) => {
                const foundRes = await client.record(pinned, {
                    id: input.id,
                    historical: input.historical,
                });
                if (!foundRes.record) {
                    return {
                        initialized: true,
                        vaultId: store.vaultId,
                        found: false,
                        record: null,
                        connections: [],
                        evidenceAnchors: [],
                        evidenceWarnings: [],
                        wikilinkTargets: {},
                        history: [],
                        issues: foundRes.issues,
                    };
                }
                const rec = foundRes.record;
                const [connRes, anchors, histRes, allRecordsRes] = await Promise.all([
                    client.connections(pinned, { id: rec.id, historical: input.historical, limit: 200 }),
                    client.listEvidenceAnchors(pinned, { recordId: rec.id }),
                    client.history(pinned, { id: rec.id, limit: 50 }),
                    client.records(pinned, { lifecycle: "active", limit: 1000 }),
                ]);
                const warnings = toAnchorWarningBadges(rec.id, anchors);
                const wikilinkTargets = resolveWikilinkTargets(rec.body, allRecordsRes.records);
                return {
                    initialized: true,
                    vaultId: store.vaultId,
                    found: true,
                    record: {
                        id: rec.id,
                        title: rec.title,
                        kind: rec.kind,
                        type: rec.type,
                        path: rec.path,
                        lifecycle: rec.lifecycle,
                        revision: rec.revision,
                        hash: rec.hash,
                        metadata: rec.metadata,
                        body: rec.body,
                    },
                    connections: connRes.connections,
                    evidenceAnchors: anchors,
                    evidenceWarnings: warnings,
                    wikilinkTargets,
                    history: histRes.entries.map((e) => ({
                        sequence: e.sequence,
                        provenance: e.provenance,
                        at: e.at,
                        revision: e.revision,
                        hash: e.hash,
                    })),
                    issues: foundRes.issues,
                };
            });
        },
        async session_activity(input, context) {
            const access = await resolveContextAccess(context, {
                write: false,
                operatorAgentId: input.agentId,
            });
            const offset = Math.max(0, Math.floor(input.offset ?? 0));
            const limit = Math.max(1, Math.min(500, Math.floor(input.limit ?? 50)));
            const initialized = await checkStoreExists(access.storeKey);
            if (!initialized) {
                return {
                    initialized: false,
                    vaultId: null,
                    activities: [],
                    total: 0,
                    offset,
                    nextOffset: null,
                };
            }
            return runOnStore(access, async (client, pinned, store) => {
                const rows = await client.listActivity(pinned, { limit: 500, offset: 0 });
                const filtered = input.sessionKey
                    ? rows.filter((r) => r.sessionKey === input.sessionKey)
                    : rows;
                const page = filtered.slice(offset, offset + limit);
                return {
                    initialized: true,
                    vaultId: store.vaultId,
                    activities: page,
                    total: filtered.length,
                    offset,
                    nextOffset: offset + page.length < filtered.length ? offset + page.length : null,
                };
            });
        },
        async stores_snapshot(_input, context) {
            await resolveContextAccess(context, { write: false });
            const snap = await getStores().snapshot();
            return {
                initialized: snap.initialized,
                registryId: snap.registryId,
                generation: snap.generation,
                defaultAgent: snap.defaultAgent,
                stores: snap.stores.map((s) => ({
                    storeKey: s.storeKey,
                    vaultId: s.vaultId,
                    ...(s.label ? { label: s.label } : {}),
                    status: s.status,
                    agents: s.agents,
                    createdAt: s.createdAt,
                    updatedAt: s.updatedAt,
                })),
                grants: snap.grants,
                activeCutover: snap.activeCutover,
                agentBindings: snap.agentBindings,
                configuredStores: currentConfig.stores,
            };
        },
        async stores_change(input, context) {
            await resolveContextAccess(context, { write: true, requireAdmin: true });
            const activeStores = getStores();
            const res = await activeStores.cutover({
                stores: input.stores,
                reason: input.reason ?? "control-ui-stores-change",
                retireUnused: input.retireUnused,
            });
            currentConfig = activeStores.currentConfig;
            configureRegexMatch(currentConfig.search.matchRegex);
            return {
                cutoverId: res.cutoverId,
                generation: res.generation,
                retiredStoreKeys: res.retiredStoreKeys,
                stores: res.stores.map((s) => ({
                    storeKey: s.storeKey,
                    vaultId: s.vaultId,
                    ...(s.label ? { label: s.label } : {}),
                    status: s.status,
                    agents: s.agents,
                    createdAt: s.createdAt,
                    updatedAt: s.updatedAt,
                })),
            };
        },
        async stores_grant(input, context) {
            const access = await resolveContextAccess(context, { write: true, requireAdmin: true });
            const activeStores = getStores();
            if (input.action === "remove") {
                const res = await activeStores.removeGrant(input.sessionKey);
                const grants = await activeStores.listGrants();
                return { ok: true, removed: res.removed, grants };
            }
            if (input.access !== "read" && input.access !== "read-write") {
                throw new Error('stores_grant action="set" requires access="read" or "read-write".');
            }
            const grant = await activeStores.setGrant({
                sessionKey: input.sessionKey,
                access: input.access,
                grantedBy: access.activity?.connId ?? access.agentId,
                note: input.note,
            });
            const grants = await activeStores.listGrants();
            return { ok: true, grant, grants };
        },
        async library_upload(input, context) {
            const access = await resolveContextAccess(context, { write: true, requireAdmin: true });
            return getLibraryClient().uploadChunk({
                requestId: input.requestId,
                filename: input.filename,
                mediaType: input.mediaType,
                offset: input.offset,
                data: input.data,
                final: input.final,
                stores: input.stores,
                agents: input.agents,
                uploadedBy: access.activity?.connId ?? access.agentId,
                canReadLibrary: true,
            }, access.assertCurrent);
        },
        async library_delete(input, context) {
            const access = await resolveContextAccess(context, { write: true, requireAdmin: true });
            return getLibraryClient().deleteUpload(input.fileId, { canReadLibrary: true }, access.assertCurrent);
        },
        async library_rescan(input, context) {
            await resolveContextAccess(context, { write: true, requireAdmin: true });
            return getLibraryClient().rescan({ rootId: input.rootId });
        },
        async settings_snapshot(input, context) {
            const access = await resolveContextAccess(context, {
                write: false,
                operatorAgentId: input.agentId,
            });
            const libraryStats = await getLibraryStats({
                storeKey: access.storeKey,
                agentId: access.agentId,
            });
            return {
                config: redactConfigSecrets(currentConfig),
                scoringStatus: {
                    provider: currentConfig.scoring.provider,
                    backend: currentScorer.backend,
                    degraded: currentScorer.backend === "bm25-only",
                },
                libraryStats,
            };
        },
        async settings_update(input, context) {
            await resolveContextAccess(context, { write: true, requireAdmin: true });
            const nextRawScoring = mergeScoringPatch(currentConfig.scoring, input.scoring);
            const nextRawLibrary = input.library
                ? {
                    ...currentConfig.library,
                    ...input.library,
                    // Preserve host-locked allowedMountBases — UI cannot widen its own mount jail.
                    allowedMountBases: [...currentConfig.library.allowedMountBases],
                }
                : currentConfig.library;
            const nextRawMaintenance = input.maintenance
                ? {
                    ...currentConfig.maintenance,
                    ...input.maintenance,
                }
                : currentConfig.maintenance;
            const parsedNext = parsePluginConfig({
                ...currentConfig,
                ...(input.stores ? { stores: input.stores } : {}),
                scoring: nextRawScoring,
                library: nextRawLibrary,
                maintenance: nextRawMaintenance,
            });
            // Validate a submitted schedule/time zone before mutating state. Preserve
            // an existing config error rather than blocking unrelated settings updates.
            if (input.maintenance) {
                if (input.maintenance.timezone !== undefined &&
                    input.maintenance.timezone.trim() === "") {
                    throw new Error("maintenance.timezone must be a non-empty IANA time zone.");
                }
                const cron = parseCron(parsedNext.maintenance.schedule, parsedNext.maintenance.timezone);
                // Reject impossible day/month pairs without scanning the calendar.
                if (!isSchedulable(cron)) {
                    throw new Error(`Cron schedule "${cron.expr}" never fires.`);
                }
            }
            if (parsedNext.scoring.baseUrl && parsedNext.scoring.allowPrivateNetwork === false) {
                await validateOutboundUrl(parsedNext.scoring.baseUrl, false, options?.lookup);
            }
            if (parsedNext.library.ocr.enabled &&
                parsedNext.library.ocr.baseUrl &&
                parsedNext.scoring.allowPrivateNetwork === false) {
                await validateOutboundUrl(parsedNext.library.ocr.baseUrl, false, options?.lookup);
            }
            if (input.library?.mountedRoots) {
                for (const root of parsedNext.library.mountedRoots) {
                    if (!root.enabled)
                        continue;
                    try {
                        await validateMountPath(root.path, {
                            stateDir,
                            allowedMountBases: parsedNext.library.allowedMountBases,
                        });
                    }
                    catch (err) {
                        const code = err?.code;
                        if (code !== "ENOENT" && code !== "ENOTDIR" && code !== "EACCES") {
                            throw err;
                        }
                    }
                }
            }
            const prevConfig = currentConfig;
            const activeStores = getStores();
            try {
                await activeStores.reconfigure({
                    ...(input.stores ? { stores: parsedNext.stores } : {}),
                    scoring: parsedNext.scoring,
                    library: parsedNext.library,
                    maintenance: parsedNext.maintenance,
                    reason: input.reason ?? "settings-update",
                });
            }
            catch (err) {
                await activeStores
                    .reconfigure({
                    stores: prevConfig.stores,
                    scoring: prevConfig.scoring,
                    library: prevConfig.library,
                    maintenance: prevConfig.maintenance,
                    reason: "settings-update-rollback",
                })
                    .catch(() => { });
                throw err;
            }
            currentConfig = activeStores.currentConfig;
            configureRegexMatch(currentConfig.search.matchRegex);
            currentScorer = createScorer(currentConfig.scoring, api.runtime?.decisions);
            if (input.maintenance) {
                const rearm = maintenance.reconfigure();
                if (!rearm.ok) {
                    const reason = rearm.error ?? "unknown scheduling error";
                    // The host rejected the new schedule: put the previous configuration
                    // back and re-arm it so settings_update stays atomic.
                    await activeStores
                        .reconfigure({
                        stores: prevConfig.stores,
                        scoring: prevConfig.scoring,
                        library: prevConfig.library,
                        maintenance: prevConfig.maintenance,
                        reason: "settings-update-rollback",
                    })
                        .catch(() => { });
                    currentConfig = activeStores.currentConfig;
                    configureRegexMatch(currentConfig.search.matchRegex);
                    currentScorer = createScorer(currentConfig.scoring, api.runtime?.decisions);
                    maintenance.reconfigure();
                    throw new Error(`Maintenance schedule could not be re-armed: ${reason}`);
                }
            }
            return {
                ok: true,
                config: redactConfigSecrets(currentConfig),
                scoringStatus: {
                    provider: currentConfig.scoring.provider,
                    backend: currentScorer.backend,
                    degraded: currentScorer.backend === "bm25-only",
                },
            };
        },
        async scorer_test(input, context) {
            await resolveContextAccess(context, { write: false, requireAdmin: true });
            const mergedScoring = mergeScoringPatch(currentConfig.scoring, input.scoring);
            const probeScorer = createScorer(mergedScoring, api.runtime?.decisions);
            const started = Date.now();
            const res = await probeScorer.score({
                question: input.query ?? "memory-sag scorer connectivity probe",
                candidates: [
                    {
                        id: "probe-1",
                        title: "Connectivity Probe",
                        heading: "",
                        passage: "Memory SAG scoring endpoint connectivity verification.",
                        bm25Score: 1,
                    },
                ],
                timeoutMs: mergedScoring.timeoutMs,
            });
            return {
                ok: !res.degraded,
                backend: res.backend,
                degraded: res.degraded,
                ...(res.degradedReason
                    ? {
                        degradedReason: sanitizeDiagnostic(res.degradedReason, [
                            mergedScoring.apiKey,
                            currentConfig.scoring.apiKey,
                        ]),
                    }
                    : {}),
                latencyMs: Date.now() - started,
            };
        },
        async agent_query(input, context) {
            const access = await resolveContextAccess(context, {
                write: false,
                operatorAgentId: input.agentId,
            });
            const initialized = await checkStoreExists(access.storeKey);
            let recordCount = 0;
            const suggestions = [];
            if (initialized) {
                const res = await runOnStore(access, async (client, pinned) => {
                    const st = await client.status(pinned);
                    const recs = input.query
                        ? await client.records(pinned, { query: input.query, lifecycle: "active", limit: 10 })
                        : null;
                    return { st, recs };
                });
                recordCount = res.st.recordCounts.active;
                for (const r of res.recs?.records ?? []) {
                    suggestions.push({ id: r.id, sourceKind: "vault", title: r.title, path: r.path });
                }
            }
            let libraryFileCount = 0;
            if (access.canReadLibrary) {
                const files = await getLibraryClient().listFiles({ storeKey: access.storeKey, agentId: access.agentId, canReadLibrary: true }, access.assertCurrent);
                libraryFileCount = files.length;
                if (input.query && input.includeLibrary !== false) {
                    const q = input.query.toLowerCase();
                    for (const f of files) {
                        if (f.filename.toLowerCase().includes(q) || f.relPath.toLowerCase().includes(q)) {
                            suggestions.push({
                                id: f.fileId,
                                sourceKind: "library",
                                title: f.filename,
                                path: f.relPath,
                            });
                        }
                    }
                }
            }
            const identity = api.runtime?.agent?.resolveAgentIdentity?.(api.runtime?.config?.current?.(), access.agentId);
            return {
                agentId: access.agentId,
                ...(identity?.name ? { name: identity.name } : {}),
                storeKey: access.storeKey,
                initialized,
                writesEnabled: currentConfig.writesEnabled,
                canReadLibrary: access.canReadLibrary,
                recordCount,
                libraryFileCount,
                ...(input.query ? { suggestions: suggestions.slice(0, 15) } : {}),
            };
        },
        async agent_action(input, context) {
            const access = await resolveContextAccess(context, {
                write: true,
                requireAdmin: true,
                operatorAgentId: input.agentId,
            });
            if (input.action === "rescan_library") {
                const res = await getLibraryClient().rescan();
                return {
                    ok: true,
                    action: input.action,
                    agentId: access.agentId,
                    storeKey: access.storeKey,
                    detail: res,
                };
            }
            const initialized = await checkStoreExists(access.storeKey);
            if (!initialized) {
                return {
                    ok: false,
                    action: input.action,
                    agentId: access.agentId,
                    storeKey: access.storeKey,
                    detail: { reason: "Store is not yet initialized." },
                };
            }
            if (input.action === "sync_index") {
                const detail = await runOnStore(access, (client, pinned) => client.syncIndex(pinned));
                return { ok: true, action: input.action, agentId: access.agentId, storeKey: access.storeKey, detail };
            }
            if (input.action === "reconcile_anchors") {
                const updated = await runOnStore(access, (client, pinned) => client.reconcileAnchors(pinned, getLibraryClient(), input.recordId ? { recordId: input.recordId } : undefined));
                return {
                    ok: true,
                    action: input.action,
                    agentId: access.agentId,
                    storeKey: access.storeKey,
                    detail: { reconciled: updated.length },
                };
            }
            // ask_handoff: log structured Ask intent into session_activity for traceability
            await runOnStore(access, (client, pinned) => client.logActivity(pinned, {
                action: "ask_handoff",
                summary: truncateUtf16Safe(input.prompt?.trim() || "Operator Ask handoff", 200),
                detail: {
                    ...(input.recordId ? { recordId: input.recordId } : {}),
                    ...(input.fileId ? { fileId: input.fileId } : {}),
                    ...(input.context ? { context: input.context } : {}),
                },
            }));
            return {
                ok: true,
                action: input.action,
                agentId: access.agentId,
                storeKey: access.storeKey,
                detail: {
                    queued: true,
                    recordId: input.recordId,
                    fileId: input.fileId,
                },
            };
        },
        async maintenance_status(_input, context) {
            await resolveContextAccess(context, { write: false, requireAdmin: true });
            return maintenance.status();
        },
        async maintenance_run(_input, context) {
            await resolveContextAccess(context, { write: false, requireAdmin: true });
            return maintenance.runNow();
        },
    };
    // Every tool and Control UI session action shares the same unified lifecycle guard
    // and in-flight operation tracker.
    const handlers = Object.fromEntries(Object.entries(rawHandlers).map(([opName, fn]) => [
        opName,
        (input, context) => {
            const source = context?.source ?? "service";
            const entrypoint = `${source}:${opName}`;
            return runAdmittedOperation(entrypoint, () => fn(input, context));
        },
    ]));
    // The Scribes page's before/after fallback: a cheap total for one agent's Store, read without
    // scanning records. The Gateway method itself is operator.read-scoped.
    api.registerGatewayMethod?.(SCRIBE_RECORD_TOTAL_RPC, async ({ params }) => {
        const agentId = params && typeof params === "object" && typeof params.agentId === "string"
            ? params.agentId
            : undefined;
        const status = await handlers.status({}, { source: "service", ...(agentId ? { agentId } : {}) });
        return { total: status.recordCounts.total, active: status.recordCounts.active };
    }, { scope: "operator.read" });
    // Register Memory Capability + Learn Contribution + Dual Hooks
    const memoryCapability = {
        providerRuntime: createMemorySagProviderRuntime(activeRuntime.stores, activeRuntime.federated, {
            runOperation: (entrypoint, fn) => runAdmittedOperation(entrypoint, (rt) => fn({
                runtimeEpoch: rt.runtimeEpoch,
                stores: rt.stores,
                federated: rt.federated,
            })),
        }),
        recallToolNames: [...RECALL_TOOL_NAMES],
        promptBuilder: (params) => {
            if (!canServe() || !activeRuntime) {
                logLifecycle("info", {
                    event: "reject",
                    entrypoint: "memoryCapability:promptBuilder",
                    reason: permanentlyDisposed ? "disposed" : phase,
                    actionHint: permanentlyDisposed ? "re-resolve-tool" : "retry-after-start",
                });
                return "";
            }
            const ext = params;
            const grant = params.agentSessionKey
                ? activeRuntime.stores.getCachedGrant(params.agentSessionKey)
                : undefined;
            return buildMemoryPrompt({
                availableTools: params.availableTools,
                writesEnabled: currentConfig.writesEnabled && ext.readOnly !== true && grant !== "read",
                canReadLibrary: ext.canReadLibrary,
                agentSessionKey: params.agentSessionKey,
            });
        },
    };
    api.registerMemoryCapability?.(memoryCapability);
    const learnWritesEnabled = currentConfig.writesEnabled;
    api.registerLearnContribution?.({
        medium: "memory",
        toolNames: [...RECALL_TOOL_NAMES],
        buildGuidance: ({ availableTools }) => {
            const prompt = buildMemoryPrompt({
                availableTools,
                writesEnabled: learnWritesEnabled,
            });
            const lines = prompt.split(/\r?\n/).filter((line) => line.length > 0);
            return { lines: lines.length > 1 ? lines : [] };
        },
    });
    // A replaced or paused plugin generation can still receive prompt-build calls.
    // Sharing the unified lifecycle state lets both hooks stand down quietly without
    // throwing, while resuming cleanly once a same-registration stop -> start completes.
    const hookLifecycle = {
        disposed: false,
        get phase() {
            return phase;
        },
        canServe,
        getRuntimeEpoch: () => activeRuntime?.runtimeEpoch ?? runtimeEpoch,
        onStandDown: (entrypoint, reason) => {
            logLifecycle("info", {
                event: "reject",
                entrypoint,
                reason,
                actionHint: reason === "disposed" ? "re-resolve-tool" : "retry-after-start",
            });
        },
        runOperation: (entrypoint, fn) => runAdmittedOperation(entrypoint, () => fn()),
    };
    registerMemoryIndexHook(api, () => getStores(), hookLifecycle);
    registerRecallGateHook(api, () => getStores(), () => getFederated(), () => currentScorer, hookLifecycle);
    const drainInFlightOperations = async () => {
        if (inFlightOperations.size === 0) {
            return;
        }
        const deadline = Date.now() + IN_FLIGHT_DRAIN_TIMEOUT_MS;
        while (inFlightOperations.size > 0) {
            const remaining = deadline - Date.now();
            if (remaining <= 0) {
                break;
            }
            let timer;
            const snapshot = [...inFlightOperations];
            await Promise.race([
                Promise.allSettled(snapshot),
                new Promise((resolve) => {
                    timer = setTimeout(resolve, remaining);
                    timer.unref?.();
                }),
            ]).finally(() => {
                if (timer !== undefined) {
                    clearTimeout(timer);
                }
            });
        }
    };
    const teardownActiveRuntime = async () => {
        await drainInFlightOperations();
        await maintenance.stop();
        const rt = activeRuntime;
        activeRuntime = null;
        if (rt) {
            rt.disposed = true;
            rt.storesUnsub();
            await rt.stores.dispose();
        }
    };
    const stopService = () => {
        if (permanentlyDisposed) {
            return disposingPromise ?? Promise.resolve();
        }
        let handedOffToDispose = false;
        const run = transitionTail.then(async () => {
            if (permanentlyDisposed) {
                // Yield immediately without awaiting disposingPromise inside transitionTail:
                // dispose() awaits transitionTail before teardown, so awaiting disposingPromise
                // here would create a cycle. The outer caller awaits disposingPromise once run settles.
                handedOffToDispose = true;
                return;
            }
            if (phase === "stopped" && activeRuntime === null) {
                return;
            }
            const fromPhase = phase;
            setPhase("stopping");
            eventsReady = false;
            if (queuedChangeEvents.length > 0) {
                droppedChangeEvents += queuedChangeEvents.length;
                queuedChangeEvents = [];
            }
            clearPendingBackgroundTimers();
            logLifecycle("info", {
                event: "stop",
                fromPhase,
                entrypoint: "service:stop",
            });
            await teardownActiveRuntime();
            if (!permanentlyDisposed) {
                setPhase("stopped");
            }
        });
        transitionTail = run.then(() => undefined, () => undefined);
        return run.then(() => handedOffToDispose && disposingPromise ? disposingPromise : undefined);
    };
    const startService = (ctx) => {
        const nextGen = extractHostGeneration(ctx);
        if (nextGen) {
            hostGeneration = nextGen;
        }
        if (permanentlyDisposed) {
            return Promise.reject(createLifecycleRejection("service:start", { reason: "start_after_dispose" }));
        }
        const run = transitionTail.then(async () => {
            if (permanentlyDisposed) {
                throw createLifecycleRejection("service:start", { reason: "start_after_dispose" });
            }
            const fromPhase = phase;
            if (phase === "running" && activeRuntime) {
                maintenance.start(ctx?.scheduler);
                logLifecycle("info", {
                    event: "start",
                    fromPhase,
                    entrypoint: "service:start",
                    reason: "already-running-rebind",
                });
                return;
            }
            setPhase("starting");
            let rebuiltThisStart = false;
            try {
                if (!activeRuntime) {
                    activeRuntime = createRuntimeBundle();
                    lastRuntime = activeRuntime;
                    rebuiltThisStart = true;
                }
                maintenance.start(ctx?.scheduler);
                if (permanentlyDisposed) {
                    return;
                }
                // The host registers its feature-events service before calling setup()
                // and starts plugin services in registration order, so the emitter is
                // ready by the time our own start() settles.
                hasStartedOnce = true;
                eventsDisposed = false;
                eventsReady = true;
                setPhase("running");
                flushQueuedChangeEvents();
                logLifecycle("info", {
                    event: "start",
                    fromPhase,
                    entrypoint: "service:start",
                });
            }
            catch (err) {
                eventsReady = false;
                await maintenance.stop().catch(() => { });
                if (rebuiltThisStart && activeRuntime) {
                    const failedRt = activeRuntime;
                    activeRuntime = null;
                    failedRt.disposed = true;
                    failedRt.storesUnsub();
                    await failedRt.stores.dispose().catch(() => { });
                }
                if (!permanentlyDisposed) {
                    setPhase("stopped");
                }
                throw err;
            }
        });
        transitionTail = run.then(() => undefined, () => undefined);
        return run;
    };
    const dispose = (entrypoint = "service:dispose") => {
        if (disposingPromise) {
            return disposingPromise;
        }
        // First statements, before any await: even if a later caller receives the
        // same in-flight promise, hooks from this generation are already silent and
        // new tool/provider/action calls are immediately rejected.
        const fromPhase = phase;
        permanentlyDisposed = true;
        hookLifecycle.disposed = true;
        setPhase("disposing");
        // Stop forwarding before teardown so shutdown-time worker notifications do
        // not attempt emits against a stopped feature-events service.
        eventsReady = false;
        eventsDisposed = true;
        if (queuedChangeEvents.length > 0) {
            droppedChangeEvents += queuedChangeEvents.length;
            queuedChangeEvents = [];
        }
        clearPendingBackgroundTimers();
        logLifecycle("info", {
            event: "dispose",
            fromPhase,
            entrypoint,
        });
        const pendingTransition = transitionTail;
        disposingPromise = (async () => {
            await pendingTransition.catch(() => { });
            await teardownActiveRuntime();
            setPhase("disposed");
        })();
        return disposingPromise;
    };
    api.registerService?.({
        apiVersion: 2,
        id: SERVICE_ID,
        start(ctx) {
            return startService(ctx);
        },
        stop() {
            return stopService();
        },
    });
    api.lifecycle?.onDispose?.(() => dispose("lifecycle:onDispose"));
    return {
        get stores() {
            return activeRuntime?.stores ?? lastRuntime.stores;
        },
        get libraryClient() {
            return activeRuntime?.libraryClient ?? lastRuntime.libraryClient;
        },
        get federated() {
            return activeRuntime?.federated ?? lastRuntime.federated;
        },
        handlers,
        getScorer: () => currentScorer,
        getConfig: () => currentConfig,
        getChangeEventStats: () => ({
            ready: eventsReady,
            queued: queuedChangeEvents.length,
            emitted: emittedChangeEvents,
            dropped: droppedChangeEvents,
        }),
        getLifecycleState: () => ({
            instanceId,
            serviceId: SERVICE_ID,
            phase,
            runtimeEpoch: activeRuntime?.runtimeEpoch ?? runtimeEpoch,
            disposed: permanentlyDisposed,
            transitionAt,
            ...(hostGeneration ? { hostGeneration } : {}),
            inFlightOperations: inFlightOperations.size,
        }),
        dispose: () => dispose("service:dispose"),
    };
}
//# sourceMappingURL=service.js.map