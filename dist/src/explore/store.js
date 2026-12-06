import { createHash } from "node:crypto";
import { runImmediateTx } from "../host-compat/sqlite.js";
import { buildCommunityEdges, detectExploreCommunities, } from "./community.js";
import { buildExploreGraph, collectDocumentFrequency, resolveAdaptiveMinScore, resolveExploreMaxDfRatio, } from "./graph.js";
export const VAULT_EXPLORE_TABLES = {
    meta: "explore_graph_meta_v1",
    edges: "explore_edges_v1",
    communities: "explore_communities_v1",
    members: "explore_community_members_v1",
    communityEdges: "explore_community_edges_v1",
};
export const LIBRARY_EXPLORE_TABLES = {
    meta: "library_explore_graph_meta_v1",
    edges: "library_explore_edges_v1",
    communities: "library_explore_communities_v1",
    members: "library_explore_community_members_v1",
    communityEdges: "library_explore_community_edges_v1",
};
const COLD_START_SUMMARY_LIMIT = 2000;
const STALE_CACHE_SYNC_LIMIT = 500;
const MAX_INCREMENTAL_RUNS = 10;
/**
 * Adaptive-threshold hysteresis in integer hundredths. Raw float subtraction of
 * 0.02 steps is unreliable (`0.09 - 0.07 === 0.01999999999999999`), which would
 * wrongly keep a stale threshold on a real band crossing, so scores are rounded
 * to cents before comparison.
 */
const MIN_SCORE_HYSTERESIS_CENTS = 2;
const GRAPH_INDEXING_HINT = "图谱社区索引正在后台构建，请稍后刷新或运行维护任务。";
function compareText(a, b) {
    return a < b ? -1 : a > b ? 1 : 0;
}
function canonicalPair(from, to) {
    return from <= to ? [from, to] : [to, from];
}
function computeFingerprint(rows) {
    const hash = createHash("sha256");
    for (const row of [...rows].sort((a, b) => compareText(a.sourceId, b.sourceId))) {
        hash.update(row.sourceId);
        hash.update("\u0000");
        hash.update(row.sourceHash);
        hash.update("\u0001");
    }
    return hash.digest("hex");
}
function parseTerms(raw) {
    try {
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed))
            return [];
        return parsed
            .filter((term) => typeof term === "object" &&
            term !== null &&
            typeof term.term === "string" &&
            typeof term.score === "number")
            .map((term) => ({ term: term.term, score: term.score }));
    }
    catch {
        return [];
    }
}
function parseWeightedTerms(raw) {
    try {
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed))
            return [];
        const terms = [];
        for (const entry of parsed) {
            if (typeof entry !== "object" ||
                entry === null ||
                typeof entry.term !== "string") {
                continue;
            }
            const value = entry;
            const weight = typeof value.weight === "number"
                ? value.weight
                : typeof value.score === "number"
                    ? value.score
                    : undefined;
            if (weight === undefined)
                continue;
            terms.push({ term: value.term, weight });
        }
        return terms;
    }
    catch {
        return [];
    }
}
function readMeta(db, cfg) {
    if (cfg.partition === null) {
        return (db
            .prepare(`SELECT * FROM ${cfg.tables.meta} WHERE id = 1`)
            .get() ?? null);
    }
    return (db
        .prepare(`SELECT * FROM ${cfg.tables.meta} WHERE partition = ?`)
        .get(cfg.partition) ?? null);
}
function summaryCount(db, cfg) {
    return cfg.countSummaries(db);
}
function clearDirty(db, cfg) {
    if (cfg.partition === null) {
        db.prepare(`UPDATE ${cfg.tables.meta} SET dirty = 0 WHERE id = 1`).run();
    }
    else {
        db.prepare(`UPDATE ${cfg.tables.meta} SET dirty = 0 WHERE partition = ?`).run(cfg.partition);
    }
}
function loadEdges(db, cfg) {
    const rows = (cfg.partition === null
        ? db.prepare(`SELECT from_id, to_id, score, terms_json FROM ${cfg.tables.edges}`).all()
        : db
            .prepare(`SELECT from_id, to_id, score, terms_json FROM ${cfg.tables.edges} WHERE partition = ?`)
            .all(cfg.partition));
    return rows.map((row) => ({
        from: row.from_id,
        to: row.to_id,
        score: row.score,
        terms: parseTerms(row.terms_json),
    }));
}
function previousMemberHashes(db, cfg) {
    const rows = (cfg.partition === null
        ? db.prepare(`SELECT node_id, source_hash FROM ${cfg.tables.members}`).all()
        : db
            .prepare(`SELECT node_id, source_hash FROM ${cfg.tables.members} WHERE partition = ?`)
            .all(cfg.partition));
    return new Map(rows.map((row) => [row.node_id, row.source_hash]));
}
function degreeByNode(edges) {
    const degree = new Map();
    for (const edge of edges) {
        degree.set(edge.from, (degree.get(edge.from) ?? 0) + 1);
        degree.set(edge.to, (degree.get(edge.to) ?? 0) + 1);
    }
    return degree;
}
function writeGraph(db, cfg, params) {
    const { tables, partition } = cfg;
    for (const table of [tables.edges, tables.communities, tables.members, tables.communityEdges]) {
        if (partition === null) {
            db.prepare(`DELETE FROM ${table}`).run();
        }
        else {
            db.prepare(`DELETE FROM ${table} WHERE partition = ?`).run(partition);
        }
    }
    const degree = degreeByNode(params.edges);
    const titleById = new Map(params.inputs.map((input) => [input.id, input.title]));
    const insertEdgeStmt = partition === null
        ? db.prepare(`INSERT INTO ${tables.edges} (from_id, to_id, score, terms_json) VALUES (?, ?, ?, ?)`)
        : db.prepare(`INSERT INTO ${tables.edges} (partition, from_id, to_id, score, terms_json)
           VALUES (?, ?, ?, ?, ?)`);
    for (const edge of params.edges) {
        const termsJson = JSON.stringify(edge.terms);
        if (partition === null) {
            insertEdgeStmt.run(edge.from, edge.to, edge.score, termsJson);
        }
        else {
            insertEdgeStmt.run(partition, edge.from, edge.to, edge.score, termsJson);
        }
    }
    const insertCommunityStmt = partition === null
        ? db.prepare(`INSERT INTO ${tables.communities}
            (community_id, label, member_count, internal_edges, degree, top_terms_json,
             representative_id, graph_version)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        : db.prepare(`INSERT INTO ${tables.communities}
            (partition, community_id, label, member_count, internal_edges, degree, top_terms_json,
             representative_id, graph_version)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const insertMemberStmt = partition === null
        ? db.prepare(`INSERT INTO ${tables.members}
            (node_id, community_id, node_title, node_degree, source_hash)
           VALUES (?, ?, ?, ?, ?)`)
        : db.prepare(`INSERT INTO ${tables.members}
            (partition, node_id, community_id, node_title, node_degree, source_hash)
           VALUES (?, ?, ?, ?, ?, ?)`);
    for (const community of params.communities) {
        const topTermsJson = JSON.stringify(community.topTerms);
        if (partition === null) {
            insertCommunityStmt.run(community.id, community.label, community.memberCount, community.internalEdges, community.degree, topTermsJson, community.representativeId, params.version);
        }
        else {
            insertCommunityStmt.run(partition, community.id, community.label, community.memberCount, community.internalEdges, community.degree, topTermsJson, community.representativeId, params.version);
        }
        for (const memberId of community.memberIds) {
            const title = titleById.get(memberId) ?? "";
            const nodeDegree = degree.get(memberId) ?? 0;
            const sourceHash = params.sourceHashes.get(memberId) ?? "";
            if (partition === null) {
                insertMemberStmt.run(memberId, community.id, title, nodeDegree, sourceHash);
            }
            else {
                insertMemberStmt.run(partition, memberId, community.id, title, nodeDegree, sourceHash);
            }
        }
    }
    const insertCommunityEdgeStmt = partition === null
        ? db.prepare(`INSERT INTO ${tables.communityEdges}
            (from_community, to_community, weight, score, terms_json) VALUES (?, ?, ?, ?, ?)`)
        : db.prepare(`INSERT INTO ${tables.communityEdges}
            (partition, from_community, to_community, weight, score, terms_json)
           VALUES (?, ?, ?, ?, ?, ?)`);
    for (const edge of params.communityEdges) {
        const termsJson = JSON.stringify(edge.terms);
        if (partition === null) {
            insertCommunityEdgeStmt.run(edge.from, edge.to, edge.weight, edge.score, termsJson);
        }
        else {
            insertCommunityEdgeStmt.run(partition, edge.from, edge.to, edge.weight, edge.score, termsJson);
        }
    }
    const upsertMetaStmt = partition === null
        ? db.prepare(`INSERT INTO ${tables.meta}
            (id, graph_version, summary_fingerprint, node_count, edge_count, community_count,
             min_score, max_df_ratio, dirty, incremental_runs, updated_ms)
           VALUES (1, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             graph_version = excluded.graph_version,
             summary_fingerprint = excluded.summary_fingerprint,
             node_count = excluded.node_count,
             edge_count = excluded.edge_count,
             community_count = excluded.community_count,
             min_score = excluded.min_score,
             max_df_ratio = excluded.max_df_ratio,
             dirty = 0,
             incremental_runs = excluded.incremental_runs,
             updated_ms = excluded.updated_ms`)
        : db.prepare(`INSERT INTO ${tables.meta}
            (partition, graph_version, summary_fingerprint, node_count, edge_count, community_count,
             min_score, max_df_ratio, dirty, incremental_runs, updated_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
           ON CONFLICT(partition) DO UPDATE SET
             graph_version = excluded.graph_version,
             summary_fingerprint = excluded.summary_fingerprint,
             node_count = excluded.node_count,
             edge_count = excluded.edge_count,
             community_count = excluded.community_count,
             min_score = excluded.min_score,
             max_df_ratio = excluded.max_df_ratio,
             dirty = 0,
             incremental_runs = excluded.incremental_runs,
             updated_ms = excluded.updated_ms`);
    const metaArgs = [
        params.version,
        params.fingerprint,
        params.inputs.length,
        params.edges.length,
        params.communities.length,
        params.minScore,
        params.maxDfRatio,
        params.incrementalRuns,
        params.now,
    ];
    if (partition === null) {
        upsertMetaStmt.run(...metaArgs);
    }
    else {
        upsertMetaStmt.run(partition, ...metaArgs);
    }
}
function buildDerived(cfg, inputs, edges) {
    const graphed = [...edges];
    const communityNodes = inputs.map((input) => ({
        id: input.id,
        title: input.title,
        terms: input.terms,
    }));
    const communities = detectExploreCommunities(communityNodes, graphed, {
        idPrefix: cfg.idPrefix,
    });
    const communityEdges = buildCommunityEdges(communities, graphed);
    return { edges: graphed, communities, communityEdges };
}
function toInputs(cfg, rows) {
    return rows.map((row) => ({
        id: row.sourceId,
        sourceKind: cfg.sourceKind,
        title: row.title,
        terms: row.terms,
    }));
}
function fullReconcile(db, cfg, rows, fingerprint, minScore, maxDfRatio, previous, now) {
    const inputs = toInputs(cfg, rows);
    const sourceHashes = new Map(rows.map((row) => [row.sourceId, row.sourceHash]));
    const graph = buildExploreGraph(inputs, { minScore, maxDfRatio });
    const derived = buildDerived(cfg, inputs, graph.edges);
    const version = (previous?.graph_version ?? 0) + 1;
    runImmediateTx(db, () => {
        writeGraph(db, cfg, {
            version,
            fingerprint,
            minScore,
            maxDfRatio,
            incrementalRuns: 0,
            now,
            inputs,
            edges: derived.edges,
            communities: derived.communities,
            communityEdges: derived.communityEdges,
            sourceHashes,
        });
    });
    return {
        graphVersion: version,
        nodeCount: inputs.length,
        edgeCount: derived.edges.length,
        communityCount: derived.communities.length,
        mode: "full",
        summaryFingerprint: fingerprint,
        summaryCount: rows.length,
    };
}
function incrementalReconcile(db, cfg, rows, fingerprint, minScore, maxDfRatio, previous, changedIds, now) {
    const inputs = toInputs(cfg, rows);
    const corpusDocumentFrequency = collectDocumentFrequency(inputs);
    const inputById = new Map(inputs.map((input) => [input.id, input]));
    const sourceHashes = new Map(rows.map((row) => [row.sourceId, row.sourceHash]));
    const previousHashes = previousMemberHashes(db, cfg);
    const currentIds = new Set(inputs.map((input) => input.id));
    const deletedIds = new Set([...previousHashes.keys()].filter((id) => !currentIds.has(id)));
    const incident = new Set([...changedIds, ...deletedIds]);
    const existing = loadEdges(db, cfg).filter((edge) => !incident.has(edge.from) && !incident.has(edge.to));
    // Build a focused subgraph over the changed nodes plus every node sharing a term
    // with them, then keep only edges incident to the changed nodes. IDF and DF
    // pruning use the full corpus so incremental scores match a full rebuild.
    // Terms the builder prunes cannot produce edges, so they are skipped here too.
    const corpusDocCount = Math.max(1, inputs.length);
    const isUsableTerm = (term) => Boolean(term.term) &&
        Number.isFinite(term.weight) &&
        term.weight > 0 &&
        (corpusDocumentFrequency.get(term.term) ?? 0) / corpusDocCount <= maxDfRatio;
    const termIndex = new Map();
    for (const input of inputs) {
        for (const term of input.terms) {
            if (!isUsableTerm(term))
                continue;
            const ids = termIndex.get(term.term) ?? new Set();
            ids.add(input.id);
            termIndex.set(term.term, ids);
        }
    }
    const candidates = new Set(changedIds);
    for (const id of changedIds) {
        const input = inputById.get(id);
        if (!input)
            continue;
        for (const term of input.terms) {
            if (!isUsableTerm(term))
                continue;
            for (const neighbor of termIndex.get(term.term) ?? []) {
                candidates.add(neighbor);
            }
        }
    }
    const subset = inputs.filter((input) => candidates.has(input.id));
    const focused = buildExploreGraph(subset, {
        minScore,
        maxDfRatio,
        corpusDocCount: inputs.length,
        corpusDocumentFrequency: corpusDocumentFrequency,
    }).edges.filter((edge) => changedIds.has(edge.from) || changedIds.has(edge.to));
    const merged = new Map();
    for (const edge of existing) {
        merged.set(`${edge.from}|${edge.to}`, edge);
    }
    for (const edge of focused) {
        const [from, to] = canonicalPair(edge.from, edge.to);
        merged.set(`${from}|${to}`, { ...edge, from, to });
    }
    const edges = [...merged.values()];
    const communityNodes = inputs.map((input) => ({
        id: input.id,
        title: input.title,
        terms: input.terms,
    }));
    const communities = detectExploreCommunities(communityNodes, edges, {
        idPrefix: cfg.idPrefix,
    });
    const communityEdges = buildCommunityEdges(communities, edges);
    const version = previous.graph_version + 1;
    const incrementalRuns = Math.min(MAX_INCREMENTAL_RUNS, previous.incremental_runs + 1);
    runImmediateTx(db, () => {
        writeGraph(db, cfg, {
            version,
            fingerprint,
            minScore,
            maxDfRatio,
            incrementalRuns,
            now,
            inputs,
            edges,
            communities,
            communityEdges,
            sourceHashes,
        });
    });
    return {
        graphVersion: version,
        nodeCount: inputs.length,
        edgeCount: edges.length,
        communityCount: communities.length,
        mode: "incremental",
        summaryFingerprint: fingerprint,
        summaryCount: rows.length,
    };
}
function scoreCents(score) {
    return Math.round(score * 100);
}
/**
 * Adaptive default with a hysteresis band so small growth does not rebuild.
 * A `graph_version = 0` row is the cold-start placeholder written by
 * `markExploreDirty`; its column defaults (`min_score = 0.05`) are not a
 * previous decision, so the adaptive target must win on the first build.
 */
function resolveReconcileMinScore(explicit, docCount, previous, forceFull) {
    if (explicit !== undefined && Number.isFinite(explicit)) {
        return explicit;
    }
    const target = resolveAdaptiveMinScore(docCount);
    if (!forceFull &&
        previous !== null &&
        previous.graph_version > 0 &&
        Number.isFinite(previous.min_score) &&
        Math.abs(scoreCents(previous.min_score) - scoreCents(target)) <
            MIN_SCORE_HYSTERESIS_CENTS) {
        return previous.min_score;
    }
    return target;
}
/** Reconcile one partition/library graph. All writes happen in one immediate transaction. */
export function reconcileExploreGraph(db, cfg, options = {}) {
    const now = options.now ?? Date.now();
    const forceFull = options.forceFull === true;
    const rows = cfg.loadSummaries(db);
    const fingerprint = computeFingerprint(rows);
    const previous = readMeta(db, cfg);
    const minScore = resolveReconcileMinScore(options.minScore, rows.length, previous, forceFull);
    const maxDfRatio = resolveExploreMaxDfRatio(rows.length);
    const minScoreMatches = previous !== null && Math.abs(previous.min_score - minScore) < 1e-9;
    const maxDfRatioMatches = previous !== null && Math.abs(previous.max_df_ratio - maxDfRatio) < 1e-9;
    if (!forceFull &&
        previous !== null &&
        previous.summary_fingerprint === fingerprint &&
        minScoreMatches &&
        maxDfRatioMatches) {
        if (previous.dirty === 1) {
            runImmediateTx(db, () => {
                clearDirty(db, cfg);
            });
        }
        return {
            graphVersion: previous.graph_version,
            nodeCount: previous.node_count,
            edgeCount: previous.edge_count,
            communityCount: previous.community_count,
            mode: "skipped",
            summaryFingerprint: fingerprint,
            summaryCount: rows.length,
        };
    }
    if (previous === null || previous.graph_version === 0 || forceFull) {
        return fullReconcile(db, cfg, rows, fingerprint, minScore, maxDfRatio, previous, now);
    }
    const previousHashes = previousMemberHashes(db, cfg);
    const changedIds = new Set(rows
        .filter((row) => previousHashes.get(row.sourceId) !== row.sourceHash)
        .map((row) => row.sourceId));
    const currentIds = new Set(rows.map((row) => row.sourceId));
    const deletedCount = [...previousHashes.keys()].filter((id) => !currentIds.has(id)).length;
    const changedCount = changedIds.size + deletedCount;
    const threshold = Math.max(20, Math.ceil(rows.length * 0.05));
    const canIncrement = previous.incremental_runs < MAX_INCREMENTAL_RUNS &&
        changedCount > 0 &&
        changedCount <= threshold &&
        minScoreMatches &&
        maxDfRatioMatches;
    if (canIncrement) {
        return incrementalReconcile(db, cfg, rows, fingerprint, minScore, maxDfRatio, previous, changedIds, now);
    }
    return fullReconcile(db, cfg, rows, fingerprint, minScore, maxDfRatio, previous, now);
}
/** O(1) dirty mark for the write hot path; never builds the graph. */
export function markExploreDirty(db, cfg, now = Date.now()) {
    if (cfg.partition === null) {
        db.prepare(`INSERT INTO ${cfg.tables.meta} (id, dirty, updated_ms) VALUES (1, 1, ?)
       ON CONFLICT(id) DO UPDATE SET dirty = 1`).run(now);
    }
    else {
        db.prepare(`INSERT INTO ${cfg.tables.meta} (partition, dirty, updated_ms) VALUES (?, 1, ?)
       ON CONFLICT(partition) DO UPDATE SET dirty = 1`).run(cfg.partition, now);
    }
}
/** Read the global community layer. Never triggers a build. */
export function queryExploreOverview(db, cfg, options = {}) {
    const limit = Math.max(1, Math.min(200, Math.floor(options.limit ?? 200)));
    const maxEdges = Math.max(0, Math.min(300, Math.floor(options.maxEdges ?? 300)));
    const meta = readMeta(db, cfg);
    const count = summaryCount(db, cfg);
    const version = meta?.graph_version ?? 0;
    const dirty = meta === null || meta.dirty === 1;
    if (version === 0 && count > COLD_START_SUMMARY_LIMIT) {
        return {
            graphVersion: 0,
            summaryCount: count,
            nodeCount: 0,
            edgeCount: 0,
            communityCount: 0,
            communities: [],
            edges: [],
            dirty: true,
            needsReconcile: true,
            coldStart: true,
            stale: false,
            degraded: true,
            degradedReason: "graph_indexing",
            hint: GRAPH_INDEXING_HINT,
        };
    }
    const communityRows = (cfg.partition === null
        ? db
            .prepare(`SELECT community_id, label, member_count, internal_edges, degree, top_terms_json,
                    representative_id
             FROM ${cfg.tables.communities}
             ORDER BY member_count DESC, degree DESC, community_id LIMIT ?`)
            .all(limit)
        : db
            .prepare(`SELECT community_id, label, member_count, internal_edges, degree, top_terms_json,
                    representative_id
             FROM ${cfg.tables.communities}
             WHERE partition = ?
             ORDER BY member_count DESC, degree DESC, community_id LIMIT ?`)
            .all(cfg.partition, limit));
    const edgeRows = (cfg.partition === null
        ? db
            .prepare(`SELECT from_community, to_community, weight, score, terms_json
             FROM ${cfg.tables.communityEdges}
             ORDER BY score DESC, weight DESC, from_community, to_community LIMIT ?`)
            .all(maxEdges)
        : db
            .prepare(`SELECT from_community, to_community, weight, score, terms_json
             FROM ${cfg.tables.communityEdges}
             WHERE partition = ?
             ORDER BY score DESC, weight DESC, from_community, to_community LIMIT ?`)
            .all(cfg.partition, maxEdges));
    const stale = dirty && version > 0 && count > STALE_CACHE_SYNC_LIMIT;
    const overview = {
        graphVersion: version,
        summaryCount: count,
        nodeCount: meta?.node_count ?? 0,
        edgeCount: meta?.edge_count ?? 0,
        communityCount: meta?.community_count ?? 0,
        communities: communityRows.map((row) => ({
            id: row.community_id,
            label: row.label,
            memberCount: row.member_count,
            internalEdges: row.internal_edges,
            degree: row.degree,
            topTerms: parseWeightedTerms(row.top_terms_json),
            representativeId: row.representative_id,
        })),
        edges: edgeRows.map((row) => ({
            from: row.from_community,
            to: row.to_community,
            weight: row.weight,
            score: row.score,
            terms: parseTerms(row.terms_json),
        })),
        dirty,
        needsReconcile: dirty,
        coldStart: false,
        stale,
    };
    if (stale) {
        overview.degraded = true;
        overview.degradedReason = "stale_cache";
        overview.hint = "图谱索引稍后刷新；当前展示的是上一版本社区视图。";
    }
    return overview;
}
function memberNodes(db, cfg, communityId, limit) {
    const rows = (cfg.partition === null
        ? db
            .prepare(`SELECT node_id, node_title, node_degree FROM ${cfg.tables.members}
             WHERE community_id = ? ORDER BY node_degree DESC, node_id LIMIT ?`)
            .all(communityId, limit ?? -1)
        : db
            .prepare(`SELECT node_id, node_title, node_degree FROM ${cfg.tables.members}
             WHERE partition = ? AND community_id = ? ORDER BY node_degree DESC, node_id LIMIT ?`)
            .all(cfg.partition, communityId, limit ?? -1));
    return rows.map((row) => ({ id: row.node_id, title: row.node_title, degree: row.node_degree }));
}
function edgesAmong(db, cfg, ids, maxEdges) {
    if (ids.size === 0)
        return [];
    const placeholders = [...ids].map(() => "?").join(",");
    const rows = (cfg.partition === null
        ? db
            .prepare(`SELECT from_id, to_id, score, terms_json FROM ${cfg.tables.edges}
             WHERE from_id IN (${placeholders}) AND to_id IN (${placeholders})
             ORDER BY score DESC LIMIT ?`)
            .all(...ids, ...ids, maxEdges)
        : db
            .prepare(`SELECT from_id, to_id, score, terms_json FROM ${cfg.tables.edges}
             WHERE partition = ? AND from_id IN (${placeholders}) AND to_id IN (${placeholders})
             ORDER BY score DESC LIMIT ?`)
            .all(cfg.partition, ...ids, ...ids, maxEdges));
    return rows
        .filter((row) => ids.has(row.from_id) && ids.has(row.to_id))
        .map((row) => ({
        from: row.from_id,
        to: row.to_id,
        score: row.score,
        terms: parseTerms(row.terms_json),
    }));
}
/** Expand a cluster or a node's k-hop neighbourhood (depth <= 2, limit <= 80). */
export function queryExploreExpand(db, cfg, options) {
    const depth = Math.max(1, Math.min(2, Math.floor(options.depth ?? 1)));
    const limit = Math.max(1, Math.min(80, Math.floor(options.limit ?? 80)));
    const maxEdges = Math.max(0, Math.min(300, Math.floor(options.maxEdges ?? 300)));
    const allowed = options.filterNode;
    const isAllowed = (id) => allowed === undefined || allowed(id);
    const memberStmt = cfg.partition === null
        ? db.prepare(`SELECT node_id, node_title, node_degree FROM ${cfg.tables.members}
           WHERE node_id = ?`)
        : db.prepare(`SELECT node_id, node_title, node_degree FROM ${cfg.tables.members}
           WHERE partition = ? AND node_id = ?`);
    const memberFor = (id) => (cfg.partition === null
        ? memberStmt.get(id)
        : memberStmt.get(cfg.partition, id));
    if (options.id.startsWith(cfg.idPrefix)) {
        const members = allowed
            ? memberNodes(db, cfg, options.id).filter((node) => isAllowed(node.id))
            : memberNodes(db, cfg, options.id, limit);
        const nodes = members.slice(0, limit);
        const ids = new Set(nodes.map((node) => node.id));
        return {
            level: "subgraph",
            focusId: options.id,
            total: nodes.length,
            nodes,
            edges: edgesAmong(db, cfg, ids, maxEdges),
        };
    }
    const incidentStmt = cfg.partition === null
        ? db.prepare(`SELECT from_id, to_id, score, terms_json FROM ${cfg.tables.edges}
           WHERE from_id = ? OR to_id = ?
           ORDER BY score DESC LIMIT ?`)
        : db.prepare(`SELECT from_id, to_id, score, terms_json FROM ${cfg.tables.edges}
           WHERE partition = ? AND (from_id = ? OR to_id = ?)
           ORDER BY score DESC LIMIT ?`);
    const frontier = [options.id];
    const selected = new Map();
    for (let hop = 0; hop < depth && frontier.length > 0 && selected.size < limit; hop += 1) {
        const next = [];
        for (const id of frontier) {
            if (selected.has(id))
                continue;
            if (!isAllowed(id))
                continue;
            const row = memberFor(id);
            if (!row)
                continue;
            selected.set(id, {
                id: row.node_id,
                title: row.node_title,
                degree: row.node_degree,
            });
            const incident = (cfg.partition === null
                ? incidentStmt.all(id, id, limit)
                : incidentStmt.all(cfg.partition, id, id, limit));
            for (const edgeRow of incident) {
                const other = edgeRow.from_id === id ? edgeRow.to_id : edgeRow.from_id;
                if (!isAllowed(other))
                    continue;
                if (!selected.has(other) && selected.size + next.length >= limit)
                    continue;
                if (!next.includes(other))
                    next.push(other);
            }
        }
        frontier.length = 0;
        frontier.push(...next);
    }
    for (const id of frontier) {
        if (selected.has(id) || selected.size >= limit)
            continue;
        if (!isAllowed(id))
            continue;
        const row = memberFor(id);
        if (row) {
            selected.set(id, { id: row.node_id, title: row.node_title, degree: row.node_degree });
        }
    }
    const nodes = [...selected.values()].slice(0, limit);
    const ids = new Set(nodes.map((node) => node.id));
    return {
        level: "subgraph",
        focusId: options.id,
        depth,
        total: nodes.length,
        nodes,
        edges: edgesAmong(db, cfg, ids, maxEdges),
    };
}
/** Point-read one stored edge by its two endpoints. */
export function queryExploreEdge(db, cfg, fromId, toId) {
    const [from, to] = canonicalPair(fromId, toId);
    const row = (cfg.partition === null
        ? db
            .prepare(`SELECT from_id, to_id, score, terms_json FROM ${cfg.tables.edges}
             WHERE from_id = ? AND to_id = ?`)
            .get(from, to)
        : db
            .prepare(`SELECT from_id, to_id, score, terms_json FROM ${cfg.tables.edges}
             WHERE partition = ? AND from_id = ? AND to_id = ?`)
            .get(cfg.partition, from, to));
    return row
        ? {
            fromId: row.from_id,
            toId: row.to_id,
            score: row.score,
            terms: parseTerms(row.terms_json),
        }
        : null;
}
/** Vault store config bound to one partition. */
export function vaultExploreStoreConfig(partition) {
    return {
        tables: VAULT_EXPLORE_TABLES,
        partition,
        idPrefix: "cluster:v:",
        sourceKind: "vault",
        loadSummaries: (db) => {
            const rows = db
                .prepare(`SELECT source_id, title, summary_json, source_hash, updated_ms
           FROM explore_summaries WHERE partition = ?`)
                .all(partition);
            return rows.map((row) => ({
                sourceId: row.source_id,
                title: row.title,
                terms: parseWeightedTerms(row.summary_json),
                sourceHash: row.source_hash,
                updatedMs: row.updated_ms,
            }));
        },
        countSummaries: (db) => db
            .prepare("SELECT COUNT(*) AS count FROM explore_summaries WHERE partition = ?")
            .get(partition).count,
    };
}
/** Library store config (no partition column, `cluster:l:` prefixes). */
export function libraryExploreStoreConfig() {
    return {
        tables: LIBRARY_EXPLORE_TABLES,
        partition: null,
        idPrefix: "cluster:l:",
        sourceKind: "library",
        loadSummaries: (db) => {
            const rows = db
                .prepare(`SELECT file_id, title, summary_json, source_hash, updated_ms
           FROM library_explore_summaries`)
                .all();
            return rows.map((row) => ({
                sourceId: row.file_id,
                title: row.title,
                terms: parseWeightedTerms(row.summary_json),
                sourceHash: row.source_hash,
                updatedMs: row.updated_ms,
            }));
        },
        countSummaries: (db) => db.prepare("SELECT COUNT(*) AS count FROM library_explore_summaries").get().count,
    };
}
export function reconcileVaultExploreGraph(db, partition, options) {
    return reconcileExploreGraph(db, vaultExploreStoreConfig(partition), options);
}
export function queryVaultExploreOverview(db, partition, options) {
    return queryExploreOverview(db, vaultExploreStoreConfig(partition), options);
}
export function queryVaultExploreExpand(db, partition, options) {
    return queryExploreExpand(db, vaultExploreStoreConfig(partition), options);
}
export function queryVaultExploreEdge(db, partition, fromId, toId) {
    return queryExploreEdge(db, vaultExploreStoreConfig(partition), fromId, toId);
}
export function markVaultExploreDirty(db, partition, now) {
    markExploreDirty(db, vaultExploreStoreConfig(partition), now);
}
//# sourceMappingURL=store.js.map