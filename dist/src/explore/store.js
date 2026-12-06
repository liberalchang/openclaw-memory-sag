import { createHash } from "node:crypto";
import { runImmediateTx } from "../host-compat/sqlite.js";
import { FEATURE_BUDGET } from "../feature-budget.js";
import { vaultFtsTableNames } from "../storage/state-schema.js";
import { buildCommunityEdges, detectExploreCommunities, } from "./community.js";
import { buildExploreGraph, collectDocumentFrequency, resolveAdaptiveMinScore, resolveExploreMaxDfRatio, } from "./graph.js";
import { buildExploreLayoutViewKey, invalidateExploreLayouts, resolveExploreLayout, } from "./layout-cache.js";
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
/**
 * Page-model fingerprint covers page content hashes and every page/claim link,
 * so attaching a new claim to two pages invalidates the projection even when no
 * page Markdown changed.
 */
function computePageFingerprint(data) {
    const hash = createHash("sha256");
    hash.update("page\u0002");
    for (const page of [...data.pages].sort((a, b) => compareText(a.sourceId, b.sourceId))) {
        hash.update(page.sourceId);
        hash.update("\u0000");
        hash.update(page.sourceHash);
        hash.update("\u0001");
    }
    const links = [...data.links].sort((a, b) => compareText(a.pageId, b.pageId) || compareText(a.claimId, b.claimId));
    for (const link of links) {
        hash.update(link.pageId);
        hash.update("\u0000");
        hash.update(link.claimId);
        hash.update("\u0001");
    }
    hash.update(String(data.excludedClaimCount));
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
function toExploreEdge(row) {
    const edge = {
        from: row.from_id,
        to: row.to_id,
        score: row.score,
        terms: parseTerms(row.terms_json),
    };
    if (row.edge_kind === "shared_claims") {
        edge.edgeKind = "shared_claims";
    }
    else if (row.edge_kind === "semantic") {
        edge.edgeKind = "semantic";
    }
    if (typeof row.weight === "number" && Number.isFinite(row.weight)) {
        edge.weight = row.weight;
    }
    return edge;
}
function edgeColumns(cfg) {
    return cfg.loadPageGraph !== undefined
        ? "from_id, to_id, score, terms_json, edge_kind, weight"
        : "from_id, to_id, score, terms_json";
}
function loadEdges(db, cfg) {
    const columns = edgeColumns(cfg);
    const rows = (cfg.partition === null
        ? db.prepare(`SELECT ${columns} FROM ${cfg.tables.edges}`).all()
        : db
            .prepare(`SELECT ${columns} FROM ${cfg.tables.edges} WHERE partition = ?`)
            .all(cfg.partition));
    return rows.map(toExploreEdge);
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
    // The O-4 columns exist only on the Vault state tables; Library keeps its v1 shape.
    const extended = cfg.loadPageGraph !== undefined;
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
        ? extended
            ? db.prepare(`INSERT INTO ${tables.edges}
              (from_id, to_id, score, terms_json, edge_kind, weight)
             VALUES (?, ?, ?, ?, ?, ?)`)
            : db.prepare(`INSERT INTO ${tables.edges} (from_id, to_id, score, terms_json) VALUES (?, ?, ?, ?)`)
        : extended
            ? db.prepare(`INSERT INTO ${tables.edges}
              (partition, from_id, to_id, score, terms_json, edge_kind, weight)
             VALUES (?, ?, ?, ?, ?, ?, ?)`)
            : db.prepare(`INSERT INTO ${tables.edges} (partition, from_id, to_id, score, terms_json)
             VALUES (?, ?, ?, ?, ?)`);
    for (const edge of params.edges) {
        const termsJson = JSON.stringify(edge.terms);
        const edgeKind = edge.edgeKind ?? "semantic";
        const weight = edge.weight ?? 1;
        if (partition === null) {
            if (extended) {
                insertEdgeStmt.run(edge.from, edge.to, edge.score, termsJson, edgeKind, weight);
            }
            else {
                insertEdgeStmt.run(edge.from, edge.to, edge.score, termsJson);
            }
        }
        else if (extended) {
            insertEdgeStmt.run(partition, edge.from, edge.to, edge.score, termsJson, edgeKind, weight);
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
        ? extended
            ? db.prepare(`INSERT INTO ${tables.members}
              (node_id, community_id, node_title, node_degree, source_hash,
               record_kind, record_type, claim_count)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
            : db.prepare(`INSERT INTO ${tables.members}
              (node_id, community_id, node_title, node_degree, source_hash)
             VALUES (?, ?, ?, ?, ?)`)
        : extended
            ? db.prepare(`INSERT INTO ${tables.members}
              (partition, node_id, community_id, node_title, node_degree, source_hash,
               record_kind, record_type, claim_count)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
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
                if (extended) {
                    insertMemberStmt.run(memberId, community.id, title, nodeDegree, sourceHash, "page", "", 0);
                }
                else {
                    insertMemberStmt.run(memberId, community.id, title, nodeDegree, sourceHash);
                }
            }
            else if (extended) {
                const meta = params.nodeMeta?.get(memberId);
                insertMemberStmt.run(partition, memberId, community.id, title, nodeDegree, sourceHash, "page", meta?.recordType ?? "", meta?.claimCount ?? 0);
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
        ? extended
            ? db.prepare(`INSERT INTO ${tables.meta}
              (id, graph_version, summary_fingerprint, node_count, edge_count, community_count,
               min_score, max_df_ratio, dirty, incremental_runs, updated_ms,
               graph_model, excluded_claim_count)
             VALUES (1, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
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
               updated_ms = excluded.updated_ms,
               graph_model = excluded.graph_model,
               excluded_claim_count = excluded.excluded_claim_count`)
            : db.prepare(`INSERT INTO ${tables.meta}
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
        : extended
            ? db.prepare(`INSERT INTO ${tables.meta}
              (partition, graph_version, summary_fingerprint, node_count, edge_count,
               community_count, min_score, max_df_ratio, dirty, incremental_runs, updated_ms,
               graph_model, excluded_claim_count)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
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
               updated_ms = excluded.updated_ms,
               graph_model = excluded.graph_model,
               excluded_claim_count = excluded.excluded_claim_count`)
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
        if (extended) {
            upsertMetaStmt.run(...metaArgs, params.graphModel, params.excludedClaimCount);
        }
        else {
            upsertMetaStmt.run(...metaArgs);
        }
    }
    else if (extended) {
        upsertMetaStmt.run(partition, ...metaArgs, params.graphModel, params.excludedClaimCount);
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
/** A single claim attached to more than 50 pages is truncated deterministically. */
const SHARED_CLAIM_MAX_PAGES = 50;
const PAGE_EDGE_TOP_K = 5;
/** Small-store node layer may rescore live for an explicit sub-adaptive threshold. */
const PAGE_LIVE_MIN_SCORE_MAX_NODES = 64;
function round4(value) {
    return Math.round(value * 10000) / 10000;
}
/**
 * O-4 page edges: shared-assertion main edges plus O-8 semantic fallback edges.
 * Every page keeps at most 5 incident edges, preferring shared-claim edges by
 * weight and filling any remainder from the semantic graph.
 */
function buildPageEdges(inputs, links, minScore, maxDfRatio) {
    const pageIds = new Set(inputs.map((input) => input.id));
    const claimPages = new Map();
    for (const link of links) {
        if (!pageIds.has(link.pageId))
            continue;
        let pages = claimPages.get(link.claimId);
        if (!pages) {
            pages = new Set();
            claimPages.set(link.claimId, pages);
        }
        pages.add(link.pageId);
    }
    const pairWeights = new Map();
    for (const pages of claimPages.values()) {
        if (pages.size < 2)
            continue;
        const ordered = [...pages].sort(compareText).slice(0, SHARED_CLAIM_MAX_PAGES);
        for (let left = 0; left < ordered.length; left += 1) {
            for (let right = left + 1; right < ordered.length; right += 1) {
                const key = `${ordered[left]}|${ordered[right]}`;
                pairWeights.set(key, (pairWeights.get(key) ?? 0) + 1);
            }
        }
    }
    const semanticEdges = buildExploreGraph(inputs, { minScore, maxDfRatio }).edges;
    const semanticByKey = new Map();
    const semanticIncident = new Map();
    for (const edge of semanticEdges) {
        const key = `${edge.from}|${edge.to}`;
        if (pairWeights.has(key))
            continue;
        semanticByKey.set(key, edge);
        for (const id of [edge.from, edge.to]) {
            const incident = semanticIncident.get(id);
            if (incident) {
                incident.push(edge);
            }
            else {
                semanticIncident.set(id, [edge]);
            }
        }
    }
    const sharedIncident = new Map();
    for (const [key, weight] of pairWeights) {
        const separator = key.indexOf("|");
        const from = key.slice(0, separator);
        const to = key.slice(separator + 1);
        for (const [id, other] of [
            [from, to],
            [to, from],
        ]) {
            const incident = sharedIncident.get(id);
            const entry = { key, other, weight };
            if (incident) {
                incident.push(entry);
            }
            else {
                sharedIncident.set(id, [entry]);
            }
        }
    }
    const kept = new Set();
    for (const input of inputs) {
        const shared = [...(sharedIncident.get(input.id) ?? [])].sort((a, b) => b.weight - a.weight || compareText(a.other, b.other));
        const pickedShared = shared.slice(0, PAGE_EDGE_TOP_K);
        for (const entry of pickedShared) {
            kept.add(entry.key);
        }
        const remaining = PAGE_EDGE_TOP_K - pickedShared.length;
        if (remaining <= 0)
            continue;
        const semantic = [...(semanticIncident.get(input.id) ?? [])].sort((a, b) => b.score - a.score ||
            compareText(a.from === input.id ? a.to : a.from, b.from === input.id ? b.to : b.from));
        // Each node selects its own fallback slice. Previously a semantic edge that
        // an earlier node had already kept was skipped without counting toward the
        // budget, so later nodes over-picked extra fallback edges.
        for (const edge of semantic.slice(0, remaining)) {
            kept.add(`${edge.from}|${edge.to}`);
        }
    }
    const edges = [];
    for (const key of kept) {
        const weight = pairWeights.get(key);
        if (weight !== undefined) {
            const separator = key.indexOf("|");
            edges.push({
                from: key.slice(0, separator),
                to: key.slice(separator + 1),
                score: round4(weight / (weight + 2)),
                terms: [],
                edgeKind: "shared_claims",
                weight,
            });
            continue;
        }
        const edge = semanticByKey.get(key);
        if (edge) {
            edges.push({ ...edge, edgeKind: "semantic", weight: 1 });
        }
    }
    // Per-node selections may still overlap: a neighbour can keep a shared or
    // semantic edge that this node did not select itself. Rank deterministically
    // (shared before semantic, then weight/score) and enforce Top-K per endpoint.
    edges.sort((a, b) => {
        const aShared = a.edgeKind === "shared_claims" ? 0 : 1;
        const bShared = b.edgeKind === "shared_claims" ? 0 : 1;
        if (aShared !== bShared)
            return aShared - bShared;
        if (aShared === 0) {
            const byWeight = (b.weight ?? 0) - (a.weight ?? 0);
            if (byWeight !== 0)
                return byWeight;
        }
        else {
            const byScore = b.score - a.score;
            if (byScore !== 0)
                return byScore;
        }
        return compareText(a.from, b.from) || compareText(a.to, b.to);
    });
    const degree = new Map();
    const capped = [];
    for (const edge of edges) {
        if ((degree.get(edge.from) ?? 0) >= PAGE_EDGE_TOP_K)
            continue;
        if ((degree.get(edge.to) ?? 0) >= PAGE_EDGE_TOP_K)
            continue;
        degree.set(edge.from, (degree.get(edge.from) ?? 0) + 1);
        degree.set(edge.to, (degree.get(edge.to) ?? 0) + 1);
        capped.push(edge);
    }
    capped.sort((a, b) => compareText(a.from, b.from) || compareText(a.to, b.to));
    return capped;
}
const EXPLORE_LAYOUT_PREHEAT_LIMIT = FEATURE_BUDGET.maxExploreNodes;
/**
 * O-10: after a graph write, drop superseded layout rows and (Vault page model
 * only) preheat the default global view. Library rows are never preheated — the
 * first read materializes an ACL-keyed layout from the visible subgraph.
 */
function refreshLayoutCachesAfterWrite(db, cfg, version, docCount, pageData, layoutContext) {
    if (!cfg.layoutCacheTable) {
        return;
    }
    invalidateExploreLayouts(db, {
        kind: cfg.layoutCacheTable,
        partition: cfg.partition,
        currentVersion: version,
    });
    if (cfg.layoutCacheTable !== "explore" || cfg.partition === null || pageData === null) {
        return;
    }
    if (docCount <= 0) {
        return;
    }
    const limit = EXPLORE_LAYOUT_PREHEAT_LIMIT;
    const maxEdges = FEATURE_BUDGET.maxExploreEdges;
    const minScore = resolveAdaptiveMinScore(docCount);
    let level;
    let nodes;
    let edges;
    if (docCount > FEATURE_BUDGET.exploreLodThreshold) {
        level = "clusters";
        const overview = queryExploreOverview(db, cfg, { limit, maxEdges });
        const picked = [...overview.communities]
            .sort((a, b) => b.memberCount - a.memberCount ||
            b.degree - a.degree ||
            compareText(a.id, b.id))
            .slice(0, limit);
        const ids = new Set(picked.map((community) => community.id));
        nodes = picked.map((community) => ({ id: community.id, degree: community.degree }));
        edges = overview.edges
            .filter((edge) => ids.has(edge.from) &&
            ids.has(edge.to) &&
            Number.isFinite(edge.score) &&
            edge.score >= minScore)
            .map((edge) => ({ from: edge.from, to: edge.to, score: edge.score }));
    }
    else {
        level = "nodes";
        const page = queryExploreNodesPage(db, cfg, {
            offset: 0,
            limit,
            minScore,
            maxEdges,
        });
        nodes = page.nodes.map((node) => ({ id: node.id, degree: node.degree }));
        edges = page.edges
            .filter((edge) => Number.isFinite(edge.score) && edge.score >= minScore)
            .map((edge) => ({ from: edge.from, to: edge.to, score: edge.score }));
    }
    if (nodes.length === 0) {
        return;
    }
    const store = (scope, aclHash16) => {
        const viewKey = buildExploreLayoutViewKey({
            scope,
            ...(aclHash16 !== undefined ? { aclHash16 } : {}),
            level,
            offset: 0,
            limit,
            minScore,
        });
        resolveExploreLayout(db, {
            kind: "explore",
            partition: cfg.partition,
            request: {
                viewKey,
                graphVersion: version,
                auxVersion: 0,
                nodes,
                edges,
            },
        });
    };
    store("vault");
    if (layoutContext?.allScope && layoutContext.aclHash16) {
        store("all", layoutContext.aclHash16);
    }
}
function fullReconcile(db, cfg, rows, fingerprint, minScore, maxDfRatio, previous, now, pageData, layoutContext) {
    const inputs = toInputs(cfg, rows);
    const sourceHashes = new Map(rows.map((row) => [row.sourceId, row.sourceHash]));
    // Persist at the precomputed threshold: a query-time `minScore` must never
    // change the stored edge set, communities, degrees or `meta.min_score`.
    // Explicit lower thresholds are served live by `queryExploreNodesPage`.
    const edges = pageData
        ? buildPageEdges(inputs, pageData.links, minScore, maxDfRatio)
        : buildExploreGraph(inputs, { minScore, maxDfRatio }).edges;
    const derived = buildDerived(cfg, inputs, edges);
    const version = (previous?.graph_version ?? 0) + 1;
    const nodeMeta = pageData
        ? new Map(pageData.pages.map((page) => [
            page.sourceId,
            { recordType: page.recordType ?? "", claimCount: page.claimCount ?? 0 },
        ]))
        : undefined;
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
            graphModel: pageData ? "page" : "document",
            excludedClaimCount: pageData?.excludedClaimCount ?? 0,
            ...(nodeMeta ? { nodeMeta } : {}),
        });
        refreshLayoutCachesAfterWrite(db, cfg, version, rows.length, pageData, layoutContext);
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
            graphModel: "document",
            excludedClaimCount: 0,
        });
        refreshLayoutCachesAfterWrite(db, cfg, version, inputs.length, null, undefined);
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
    const pageData = cfg.loadPageGraph?.(db) ?? null;
    const rows = pageData
        ? pageData.pages
        : cfg.loadSummaries(db);
    const fingerprint = pageData
        ? computePageFingerprint(pageData)
        : computeFingerprint(rows);
    const previous = readMeta(db, cfg);
    const minScore = resolveReconcileMinScore(options.minScore, rows.length, previous, forceFull);
    const maxDfRatio = resolveExploreMaxDfRatio(rows.length);
    const minScoreMatches = previous !== null && Math.abs(previous.min_score - minScore) < 1e-9;
    const maxDfRatioMatches = previous !== null && Math.abs(previous.max_df_ratio - maxDfRatio) < 1e-9;
    const graphModel = pageData ? "page" : "document";
    const previousModel = previous?.graph_model ?? "document";
    const modelMatches = previousModel === graphModel;
    if (!forceFull &&
        previous !== null &&
        previous.summary_fingerprint === fingerprint &&
        minScoreMatches &&
        maxDfRatioMatches &&
        modelMatches) {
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
    if (previous === null || previous.graph_version === 0 || forceFull || !modelMatches) {
        return fullReconcile(db, cfg, rows, fingerprint, minScore, maxDfRatio, previous, now, pageData, options.layoutContext);
    }
    const previousHashes = previousMemberHashes(db, cfg);
    const changedIds = new Set(rows
        .filter((row) => previousHashes.get(row.sourceId) !== row.sourceHash)
        .map((row) => row.sourceId));
    const currentIds = new Set(rows.map((row) => row.sourceId));
    const deletedCount = [...previousHashes.keys()].filter((id) => !currentIds.has(id)).length;
    const changedCount = changedIds.size + deletedCount;
    const threshold = Math.max(20, Math.ceil(rows.length * 0.05));
    const canIncrement = pageData === null &&
        previous.incremental_runs < MAX_INCREMENTAL_RUNS &&
        changedCount > 0 &&
        changedCount <= threshold &&
        minScoreMatches &&
        maxDfRatioMatches;
    if (canIncrement) {
        return incrementalReconcile(db, cfg, rows, fingerprint, minScore, maxDfRatio, previous, changedIds, now);
    }
    return fullReconcile(db, cfg, rows, fingerprint, minScore, maxDfRatio, previous, now, pageData, options.layoutContext);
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
    // An old v2 store keeps `graph_model = 'document'` after migration; detecting
    // a page-capable store must force one rebuild even when the data fingerprint
    // is unchanged and no page/claim links exist yet.
    const wantsPageModel = cfg.detectPageModel?.(db) === true;
    const storedPageModel = meta?.graph_model === "page";
    const modelUpgradeNeeded = wantsPageModel && meta !== null && version > 0 && !storedPageModel;
    const dirty = meta === null || meta.dirty === 1 || modelUpgradeNeeded;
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
            graphModel: wantsPageModel ? "page" : "document",
            excludedClaimCount: meta?.excluded_claim_count ?? 0,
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
        graphModel: version > 0 ? (storedPageModel ? "page" : "document") : wantsPageModel ? "page" : "document",
        excludedClaimCount: meta?.excluded_claim_count ?? 0,
    };
    if (stale) {
        overview.degraded = true;
        overview.degradedReason = "stale_cache";
        overview.hint = "图谱索引稍后刷新；当前展示的是上一版本社区视图。";
    }
    return overview;
}
function memberColumns(cfg) {
    return cfg.loadPageGraph !== undefined
        ? "node_id, node_title, node_degree, record_kind, record_type, claim_count"
        : "node_id, node_title, node_degree";
}
function toExpandedNode(row) {
    const node = {
        id: row.node_id,
        title: row.node_title,
        degree: row.node_degree,
    };
    if (row.record_kind === "page" || row.record_kind === "claim") {
        node.recordKind = row.record_kind;
    }
    if (row.record_type) {
        node.recordType = row.record_type;
    }
    if (typeof row.claim_count === "number" && Number.isFinite(row.claim_count)) {
        node.claimCount = row.claim_count;
    }
    return node;
}
function memberNodes(db, cfg, communityId, limit) {
    const columns = memberColumns(cfg);
    const rows = (cfg.partition === null
        ? db
            .prepare(`SELECT ${columns} FROM ${cfg.tables.members}
             WHERE community_id = ? ORDER BY node_degree DESC, node_id LIMIT ?`)
            .all(communityId, limit ?? -1)
        : db
            .prepare(`SELECT ${columns} FROM ${cfg.tables.members}
             WHERE partition = ? AND community_id = ? ORDER BY node_degree DESC, node_id LIMIT ?`)
            .all(cfg.partition, communityId, limit ?? -1));
    return rows.map(toExpandedNode);
}
function edgesAmong(db, cfg, ids, maxEdges) {
    if (ids.size === 0)
        return [];
    const placeholders = [...ids].map(() => "?").join(",");
    const columns = edgeColumns(cfg);
    const rows = (cfg.partition === null
        ? db
            .prepare(`SELECT ${columns} FROM ${cfg.tables.edges}
             WHERE from_id IN (${placeholders}) AND to_id IN (${placeholders})
             ORDER BY score DESC LIMIT ?`)
            .all(...ids, ...ids, maxEdges)
        : db
            .prepare(`SELECT ${columns} FROM ${cfg.tables.edges}
             WHERE partition = ? AND from_id IN (${placeholders}) AND to_id IN (${placeholders})
             ORDER BY score DESC LIMIT ?`)
            .all(cfg.partition, ...ids, ...ids, maxEdges));
    return rows.filter((row) => ids.has(row.from_id) && ids.has(row.to_id)).map(toExploreEdge);
}
/** Expand a cluster or a node's k-hop neighbourhood (depth <= 2, limit <= 80). */
export function queryExploreExpand(db, cfg, options) {
    const depth = Math.max(1, Math.min(2, Math.floor(options.depth ?? 1)));
    const limit = Math.max(1, Math.min(80, Math.floor(options.limit ?? 80)));
    const maxEdges = Math.max(0, Math.min(300, Math.floor(options.maxEdges ?? 300)));
    const allowed = options.filterNode;
    const isAllowed = (id) => allowed === undefined || allowed(id);
    const memberStmt = cfg.partition === null
        ? db.prepare(`SELECT ${memberColumns(cfg)} FROM ${cfg.tables.members}
           WHERE node_id = ?`)
        : db.prepare(`SELECT ${memberColumns(cfg)} FROM ${cfg.tables.members}
           WHERE partition = ? AND node_id = ?`);
    const memberFor = (id) => (cfg.partition === null ? memberStmt.get(id) : memberStmt.get(cfg.partition, id));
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
        ? db.prepare(`SELECT ${edgeColumns(cfg)} FROM ${cfg.tables.edges}
           WHERE from_id = ? OR to_id = ?
           ORDER BY score DESC LIMIT ?`)
        : db.prepare(`SELECT ${edgeColumns(cfg)} FROM ${cfg.tables.edges}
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
            selected.set(id, toExpandedNode(row));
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
            selected.set(id, toExpandedNode(row));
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
    const columns = edgeColumns(cfg);
    const row = (cfg.partition === null
        ? db
            .prepare(`SELECT ${columns} FROM ${cfg.tables.edges}
             WHERE from_id = ? AND to_id = ?`)
            .get(from, to)
        : db
            .prepare(`SELECT ${columns} FROM ${cfg.tables.edges}
             WHERE partition = ? AND from_id = ? AND to_id = ?`)
            .get(cfg.partition, from, to));
    if (!row)
        return null;
    const edge = toExploreEdge(row);
    const summary = {
        fromId: edge.from,
        toId: edge.to,
        score: edge.score,
        terms: edge.terms,
    };
    if (edge.edgeKind !== undefined)
        summary.edgeKind = edge.edgeKind;
    if (edge.weight !== undefined)
        summary.weight = edge.weight;
    return summary;
}
/**
 * O-4 node layer: paginate the precomputed page graph directly so small stores
 * and the large-store LOD share the same page-only projection.
 */
export function queryExploreNodesPage(db, cfg, options = {}) {
    const limit = Math.max(1, Math.min(200, Math.floor(options.limit ?? 200)));
    const offset = Math.max(0, Math.floor(options.offset ?? 0));
    const maxEdges = Math.max(0, Math.min(300, Math.floor(options.maxEdges ?? 300)));
    const minScore = Math.max(0, Math.min(1, options.minScore ?? 0));
    const total = (cfg.partition === null
        ? db.prepare(`SELECT COUNT(*) AS count FROM ${cfg.tables.members}`).get()
        : db
            .prepare(`SELECT COUNT(*) AS count FROM ${cfg.tables.members} WHERE partition = ?`)
            .get(cfg.partition));
    // The persisted projection is built at the adaptive threshold. When a caller
    // explicitly asks for a lower threshold on a small page set, score the pages
    // live (≤64 pages, sub-millisecond) so weak edges are visible without
    // polluting communities, degrees or `meta.min_score`.
    const liveMinScore = options.liveMinScore !== undefined && Number.isFinite(options.liveMinScore)
        ? Math.max(0, Math.min(1, options.liveMinScore))
        : undefined;
    if (liveMinScore !== undefined &&
        cfg.loadPageGraph !== undefined &&
        total.count <= PAGE_LIVE_MIN_SCORE_MAX_NODES &&
        maxEdges > 0) {
        const meta = readMeta(db, cfg);
        if (liveMinScore < (meta?.min_score ?? 0) - 1e-9) {
            const pageData = cfg.loadPageGraph(db);
            if (pageData && pageData.pages.length > 0) {
                const inputs = toInputs(cfg, pageData.pages);
                const liveEdges = buildPageEdges(inputs, pageData.links, liveMinScore, resolveExploreMaxDfRatio(inputs.length));
                const pageById = new Map(pageData.pages.map((page) => [page.sourceId, page]));
                const degreeById = degreeByNode(liveEdges);
                const allNodes = inputs.map((input) => {
                    const page = pageById.get(input.id);
                    return {
                        id: input.id,
                        title: input.title,
                        degree: degreeById.get(input.id) ?? 0,
                        recordKind: "page",
                        recordType: page?.recordType ?? "",
                        claimCount: page?.claimCount ?? 0,
                    };
                });
                allNodes.sort((a, b) => b.degree - a.degree || compareText(a.id, b.id));
                const nodes = allNodes.slice(offset, offset + limit);
                const liveIds = new Set(nodes.map((node) => node.id));
                const edges = liveEdges
                    .filter((edge) => liveIds.has(edge.from) &&
                    liveIds.has(edge.to) &&
                    edge.score >= liveMinScore)
                    .sort((a, b) => b.score - a.score ||
                    (b.weight ?? 0) - (a.weight ?? 0) ||
                    compareText(a.from, b.from) ||
                    compareText(a.to, b.to))
                    .slice(0, maxEdges);
                return { nodes, edges, total: allNodes.length };
            }
        }
    }
    const columns = memberColumns(cfg);
    const rows = (cfg.partition === null
        ? db
            .prepare(`SELECT ${columns} FROM ${cfg.tables.members}
             ORDER BY node_degree DESC, node_id ASC LIMIT ? OFFSET ?`)
            .all(limit, offset)
        : db
            .prepare(`SELECT ${columns} FROM ${cfg.tables.members}
             WHERE partition = ? ORDER BY node_degree DESC, node_id ASC LIMIT ? OFFSET ?`)
            .all(cfg.partition, limit, offset));
    const nodes = rows.map((row) => ({
        id: row.node_id,
        title: row.node_title,
        degree: row.node_degree,
        recordKind: "page",
        recordType: row.record_type ?? "",
        claimCount: row.claim_count ?? 0,
    }));
    const ids = nodes.map((node) => node.id);
    let edges = [];
    if (ids.length > 0 && maxEdges > 0) {
        const placeholders = ids.map(() => "?").join(",");
        const edgeRowColumns = edgeColumns(cfg);
        const edgeRows = (cfg.partition === null
            ? db
                .prepare(`SELECT ${edgeRowColumns} FROM ${cfg.tables.edges}
               WHERE from_id IN (${placeholders}) AND to_id IN (${placeholders})
                 AND score >= ?
               ORDER BY score DESC, weight DESC, from_id, to_id LIMIT ?`)
                .all(...ids, ...ids, minScore, maxEdges)
            : db
                .prepare(`SELECT ${edgeRowColumns} FROM ${cfg.tables.edges}
               WHERE partition = ?
                 AND from_id IN (${placeholders}) AND to_id IN (${placeholders})
                 AND score >= ?
               ORDER BY score DESC, weight DESC, from_id, to_id LIMIT ?`)
                .all(cfg.partition, ...ids, ...ids, minScore, maxEdges));
        edges = edgeRows.map(toExploreEdge);
    }
    return { nodes, edges, total: total.count };
}
/** Vault store config bound to one partition. */
export function vaultExploreStoreConfig(partition) {
    return {
        tables: VAULT_EXPLORE_TABLES,
        partition,
        idPrefix: "cluster:v:",
        sourceKind: "vault",
        layoutCacheTable: "explore",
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
        countSummaries: (db) => {
            const indexed = db
                .prepare("SELECT COUNT(*) AS count FROM vault_indexed_records WHERE partition = ?")
                .get(partition).count;
            if (indexed === 0) {
                return db
                    .prepare("SELECT COUNT(*) AS count FROM explore_summaries WHERE partition = ?")
                    .get(partition).count;
            }
            // Page model: claims are evidence, not nodes, so they must not inflate the
            // adaptive threshold, cold-start gate, or node count.
            return db
                .prepare(`SELECT COUNT(*) AS count FROM explore_summaries s
             JOIN vault_indexed_records r
               ON r.partition = s.partition AND r.record_id = s.source_id
             WHERE s.partition = ? AND r.kind = 'page' AND r.lifecycle = 'active'`)
                .get(partition).count;
        },
        detectPageModel: (db) => db
            .prepare("SELECT COUNT(*) AS count FROM vault_indexed_records WHERE partition = ?")
            .get(partition).count > 0,
        loadPageGraph: (db) => {
            const indexed = db
                .prepare("SELECT COUNT(*) AS count FROM vault_indexed_records WHERE partition = ?")
                .get(partition).count;
            if (indexed === 0)
                return null;
            const pageRows = db
                .prepare(`SELECT s.source_id, s.title, s.summary_json, s.source_hash, s.updated_ms,
                  r.record_type, COALESCE(l.claim_count, 0) AS claim_count
           FROM explore_summaries s
           JOIN vault_indexed_records r
             ON r.partition = s.partition AND r.record_id = s.source_id
           LEFT JOIN (
             SELECT page_id, COUNT(DISTINCT claim_id) AS claim_count
             FROM vault_page_claim_links_v1
             WHERE partition = ?
             GROUP BY page_id
           ) l ON l.page_id = s.source_id
           WHERE s.partition = ? AND r.kind = 'page' AND r.lifecycle = 'active'
           ORDER BY s.source_id ASC`)
                .all(partition, partition);
            const linkRows = db
                .prepare(`SELECT DISTINCT page_id, claim_id FROM vault_page_claim_links_v1
           WHERE partition = ?
           ORDER BY page_id ASC, claim_id ASC`)
                .all(partition);
            const excludedClaimCount = db
                .prepare(`SELECT COUNT(*) AS count FROM vault_indexed_records
             WHERE partition = ? AND kind = 'claim' AND lifecycle = 'active'`)
                .get(partition).count;
            return {
                pages: pageRows.map((row) => ({
                    sourceId: row.source_id,
                    title: row.title,
                    terms: parseWeightedTerms(row.summary_json),
                    sourceHash: row.source_hash,
                    updatedMs: row.updated_ms,
                    recordType: row.record_type,
                    claimCount: row.claim_count,
                })),
                links: linkRows.map((row) => ({ pageId: row.page_id, claimId: row.claim_id })),
                excludedClaimCount,
            };
        },
    };
}
/** Library store config (no partition column, `cluster:l:` prefixes). */
export function libraryExploreStoreConfig() {
    return {
        tables: LIBRARY_EXPLORE_TABLES,
        partition: null,
        idPrefix: "cluster:l:",
        sourceKind: "library",
        layoutCacheTable: "library",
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
/** Paginate the precomputed Vault page graph (O-4 node layer). */
export function queryVaultExploreNodesPage(db, partition, options) {
    return queryExploreNodesPage(db, vaultExploreStoreConfig(partition), options);
}
/**
 * Shared active claims between two pages, ordered by claim `updated_at` desc.
 * Reads the O-4 link index plus the Browse projection; never scans the Vault.
 */
export function queryVaultPageSharedClaims(db, partition, pageA, pageB, limit = 30) {
    if (pageA === pageB) {
        return { total: 0, claims: [] };
    }
    const page = Math.max(1, Math.min(30, Math.floor(limit)));
    const sharedSql = `
    SELECT a.claim_id AS claim_id
    FROM vault_page_claim_links_v1 a
    JOIN vault_page_claim_links_v1 b
      ON a.partition = b.partition AND a.claim_id = b.claim_id
    WHERE a.partition = ? AND a.page_id = ? AND b.page_id = ?
    GROUP BY a.claim_id`;
    const total = db
        .prepare(`SELECT COUNT(*) AS count FROM (${sharedSql})`)
        .get(partition, pageA, pageB).count;
    const rows = db
        .prepare(`SELECT s.claim_id, b.title, b.claim_kind, b.assertion_origin, b.excerpt, b.updated_at
       FROM (${sharedSql}) s
       LEFT JOIN vault_browse_index_v1 b
         ON b.partition = ? AND b.record_id = s.claim_id
       ORDER BY COALESCE(b.updated_at, '') DESC, s.claim_id ASC
       LIMIT ?`)
        .all(partition, pageA, pageB, partition, page);
    const claims = rows.map((row) => {
        const claim = {
            id: row.claim_id,
            title: row.title && row.title.length > 0 ? row.title : row.claim_id,
        };
        if (row.claim_kind)
            claim.claimKind = row.claim_kind;
        if (row.assertion_origin)
            claim.assertionOrigin = row.assertion_origin;
        if (row.excerpt)
            claim.excerpt = row.excerpt;
        if (row.updated_at)
            claim.updatedAt = row.updated_at;
        return claim;
    });
    return { total, claims };
}
function readActiveEgoRecord(db, partition, recordId) {
    return db
        .prepare(`SELECT record_id, title, kind, record_type, updated_at, claim_kind
       FROM vault_browse_index_v1
       WHERE partition = ? AND record_id = ? AND eligible_active = 1 AND lifecycle = 'active'`)
        .get(partition, recordId);
}
function readEgoSummaryTerms(db, partition, sourceId) {
    const row = db
        .prepare("SELECT summary_json FROM explore_summaries WHERE partition = ? AND source_id = ?")
        .get(partition, sourceId);
    return row ? parseWeightedTerms(row.summary_json) : [];
}
/**
 * Tier 4 for an isolated claim: search the partition FTS with the claim's Top-4
 * summary terms, then score candidates with the same TF-IDF builder used by the
 * global graph. Never throws on a missing/malformed FTS index.
 */
function semanticEgoCandidates(db, partition, center, slots) {
    const centerTerms = [...readEgoSummaryTerms(db, partition, center.record_id)]
        .sort((a, b) => b.weight - a.weight || compareText(a.term, b.term))
        .slice(0, 4);
    if (centerTerms.length === 0 || slots <= 0) {
        return [];
    }
    const fts = vaultFtsTableNames(partition).chunkFts;
    const matchExpr = centerTerms
        .map((term) => `"${term.term.replace(/"/g, '""')}"`)
        .join(" OR ");
    let sourceIds;
    try {
        const rows = db
            .prepare(`SELECT DISTINCT c.source_id AS source_id
         FROM "${fts}" JOIN chunks c ON c.rowid = "${fts}".rowid
         WHERE "${fts}" MATCH ? AND c.partition = ? AND c.source_id <> ?
         LIMIT ?`)
            .all(matchExpr, partition, center.record_id, Math.max(slots * 4, 16));
        sourceIds = rows.map((row) => row.source_id);
    }
    catch {
        return [];
    }
    const inputs = [
        {
            id: center.record_id,
            sourceKind: "vault",
            title: center.title,
            terms: centerTerms,
        },
    ];
    const rowById = new Map();
    for (const sourceId of sourceIds) {
        if (rowById.has(sourceId))
            continue;
        const row = readActiveEgoRecord(db, partition, sourceId);
        if (!row)
            continue;
        const terms = readEgoSummaryTerms(db, partition, sourceId);
        if (terms.length === 0)
            continue;
        rowById.set(sourceId, row);
        inputs.push({
            id: sourceId,
            sourceKind: "vault",
            title: row.title,
            terms,
        });
    }
    if (inputs.length < 2) {
        return [];
    }
    const graph = buildExploreGraph(inputs, {
        minScore: 0,
        maxNeighbors: Math.max(1, slots),
        maxTerms: 4,
    });
    const best = new Map();
    for (const edge of graph.edges) {
        const otherId = edge.from === center.record_id ? edge.to : edge.to === center.record_id ? edge.from : null;
        if (!otherId)
            continue;
        const row = rowById.get(otherId);
        if (!row)
            continue;
        const existing = best.get(otherId);
        if (!existing || edge.score > existing.score) {
            best.set(otherId, {
                row,
                score: edge.score,
                terms: edge.terms.slice(0, 4),
                edgeKind: "semantic",
            });
        }
    }
    return [...best.values()]
        .sort((a, b) => b.score - a.score || compareText(a.row.record_id, b.row.record_id))
        .slice(0, slots);
}
/**
 * O-5: one-hop ego graph around an active claim, assembled from index SQL only.
 * Tiers: direct pages (claim_entity), explicit relations (claim_relation), shared
 * pages (shared_pages), and semantic fallback for an isolated claim. The node
 * list is hard-capped at `limit` (≤30) and induced edges at 60.
 */
export function queryVaultClaimEgo(db, partition, options) {
    const empty = { nodes: [], edges: [], total: 0 };
    const claimId = options.claimId;
    if (!claimId)
        return empty;
    const limit = Math.max(1, Math.min(FEATURE_BUDGET.maxExploreEgoNodes, Math.floor(options.limit ?? FEATURE_BUDGET.maxExploreEgoNodes)));
    const center = readActiveEgoRecord(db, partition, claimId);
    if (!center || center.kind !== "claim") {
        return empty;
    }
    const slots = limit - 1;
    const picked = [center];
    const seen = new Set([center.record_id]);
    const edges = [];
    const candidates = [];
    // Tier 1: direct pages, ordered by link-role priority then page id.
    const tier1 = db
        .prepare(`SELECT b.record_id AS record_id, b.title AS title, b.kind AS kind,
              b.record_type AS record_type, b.updated_at AS updated_at,
              b.claim_kind AS claim_kind, l.link_role AS link_role
       FROM vault_page_claim_links_v1 AS l INDEXED BY idx_vpcl_claim
       JOIN vault_browse_index_v1 b
         ON b.partition = l.partition AND b.record_id = l.page_id
       WHERE l.partition = ? AND l.claim_id = ?
         AND b.eligible_active = 1 AND b.lifecycle = 'active' AND b.kind = 'page'
       ORDER BY CASE l.link_role
                  WHEN 'source_page' THEN 0
                  WHEN 'entity' THEN 1
                  ELSE 2
                END,
                l.page_id ASC`)
        .all(partition, claimId);
    const tier1Pages = [];
    for (const row of tier1) {
        if (tier1Pages.includes(row.record_id))
            continue;
        tier1Pages.push(row.record_id);
        if (seen.has(row.record_id) || picked.length > slots)
            continue;
        seen.add(row.record_id);
        picked.push(row);
        candidates.push({
            row,
            score: 1.0,
            weight: 1,
            terms: [],
            edgeKind: "claim_entity",
        });
    }
    // Tier 2: explicit claim relations, both directions.
    const relationRows = db
        .prepare(`SELECT from_claim_id, to_record_id, relation
       FROM vault_claim_relations_v1
       WHERE partition = ? AND from_claim_id = ?
       UNION
       SELECT from_claim_id, to_record_id, relation
       FROM vault_claim_relations_v1 AS r INDEXED BY idx_vcr_to
       WHERE partition = ? AND to_record_id = ?
       ORDER BY relation ASC, from_claim_id ASC, to_record_id ASC`)
        .all(partition, claimId, partition, claimId);
    for (const relation of relationRows) {
        if (picked.length > slots)
            break;
        const otherId = relation.from_claim_id === claimId ? relation.to_record_id : relation.from_claim_id;
        if (seen.has(otherId))
            continue;
        const row = readActiveEgoRecord(db, partition, otherId);
        if (!row || row.kind !== "claim")
            continue;
        seen.add(otherId);
        picked.push(row);
        candidates.push({
            row,
            score: 0.9,
            weight: 1,
            relation: relation.relation,
            terms: [],
            edgeKind: "claim_relation",
        });
    }
    // Tier 3: sibling claims sharing at least one page.
    const tier3Slots = slots - candidates.length;
    if (tier3Slots > 0) {
        const excludedIds = [...seen];
        const excludedPlaceholders = excludedIds.map(() => "?").join(",");
        const tier3 = db
            .prepare(`SELECT b.record_id AS record_id, b.title AS title, b.kind AS kind,
                b.record_type AS record_type, b.updated_at AS updated_at,
                b.claim_kind AS claim_kind,
                COUNT(DISTINCT l1.page_id) AS shared
         FROM vault_page_claim_links_v1 AS l1 INDEXED BY idx_vpcl_claim
         CROSS JOIN vault_page_claim_links_v1 AS l2 INDEXED BY idx_vpcl_page
         JOIN vault_browse_index_v1 b
           ON b.partition = l2.partition AND b.record_id = l2.claim_id
         WHERE l1.partition = ? AND l1.claim_id = ?
           AND l2.partition = l1.partition AND l2.page_id = l1.page_id
           AND l2.claim_id <> ?
           AND l2.claim_id NOT IN (${excludedPlaceholders})
           AND b.eligible_active = 1 AND b.lifecycle = 'active' AND b.kind = 'claim'
         GROUP BY l2.claim_id
         ORDER BY shared DESC, b.updated_at DESC, l2.claim_id ASC
         LIMIT ?`)
            .all(partition, claimId, claimId, ...excludedIds, tier3Slots);
        for (const row of tier3) {
            if (picked.length > slots || seen.has(row.record_id))
                continue;
            const shared = Math.max(1, Number(row.shared));
            seen.add(row.record_id);
            picked.push(row);
            candidates.push({
                row,
                score: round4(shared / (shared + 1)),
                weight: shared,
                terms: [],
                edgeKind: "shared_pages",
            });
        }
    }
    // Tier 4: only when the claim has no structural neighbour at all.
    if (candidates.length === 0 && slots > 0) {
        for (const semantic of semanticEgoCandidates(db, partition, center, slots)) {
            if (seen.has(semantic.row.record_id))
                continue;
            seen.add(semantic.row.record_id);
            picked.push(semantic.row);
            candidates.push(semantic);
        }
    }
    for (const candidate of candidates) {
        const from = candidate.edgeKind === "claim_relation" &&
            candidate.relation !== undefined &&
            db
                .prepare(`SELECT 1 FROM vault_claim_relations_v1
           WHERE partition = ? AND from_claim_id = ? AND to_record_id = ? AND relation = ?`)
                .get(partition, candidate.row.record_id, claimId, candidate.relation) !== undefined
            ? candidate.row.record_id
            : claimId;
        const to = from === claimId ? candidate.row.record_id : claimId;
        edges.push({
            from,
            to,
            score: candidate.score,
            terms: candidate.terms,
            edgeKind: candidate.edgeKind,
            ...(candidate.weight !== undefined ? { weight: candidate.weight } : {}),
            ...(candidate.relation !== undefined ? { relation: candidate.relation } : {}),
        });
    }
    // Induced edges among the selected neighbours (never through the center).
    const induced = [];
    const starKeys = new Set(edges.map((edge) => `${edge.from}\u0000${edge.to}`));
    const selectedIds = picked.map((row) => row.record_id);
    const pageIds = picked.filter((row) => row.kind === "page").map((row) => row.record_id);
    const claimIds = picked
        .filter((row) => row.kind === "claim" && row.record_id !== claimId)
        .map((row) => row.record_id);
    if (pageIds.length > 0 && claimIds.length > 0) {
        const placeholders = pageIds.map(() => "?").join(",");
        const claimPlaceholders = claimIds.map(() => "?").join(",");
        const linkRows = db
            .prepare(`SELECT page_id, claim_id FROM vault_page_claim_links_v1
         WHERE partition = ? AND page_id IN (${placeholders}) AND claim_id IN (${claimPlaceholders})`)
            .all(partition, ...pageIds, ...claimIds);
        for (const link of linkRows) {
            const key = `${link.claim_id}\u0000${link.page_id}`;
            if (starKeys.has(key))
                continue;
            starKeys.add(key);
            induced.push({
                from: link.claim_id,
                to: link.page_id,
                score: 1.0,
                terms: [],
                edgeKind: "claim_entity",
                weight: 1,
            });
        }
    }
    if (pageIds.length > 1) {
        const placeholders = pageIds.map(() => "?").join(",");
        const pageEdgeRows = db
            .prepare(`SELECT from_id, to_id, score, weight, edge_kind, terms_json
         FROM explore_edges_v1
         WHERE partition = ? AND from_id IN (${placeholders}) AND to_id IN (${placeholders})
         ORDER BY score DESC, from_id ASC, to_id ASC`)
            .all(partition, ...pageIds, ...pageIds);
        for (const row of pageEdgeRows) {
            const key = `${row.from_id}\u0000${row.to_id}`;
            if (starKeys.has(key))
                continue;
            starKeys.add(key);
            const edgeKind = row.edge_kind === "shared_claims" ? "shared_claims" : "semantic";
            induced.push({
                from: row.from_id,
                to: row.to_id,
                score: row.score,
                terms: parseTerms(row.terms_json).slice(0, 2),
                edgeKind,
                weight: Math.max(1, Number(row.weight)),
            });
        }
    }
    induced.sort((a, b) => b.score - a.score ||
        (b.weight ?? 1) - (a.weight ?? 1) ||
        compareText(a.from, b.from) ||
        compareText(a.to, b.to));
    for (const edge of induced) {
        if (edges.length >= FEATURE_BUDGET.maxExploreEgoEdges)
            break;
        edges.push(edge);
    }
    // Degree = incident edge count, computed after the final edge set.
    const degree = new Map(selectedIds.map((id) => [id, 0]));
    for (const edge of edges) {
        if (degree.has(edge.from))
            degree.set(edge.from, (degree.get(edge.from) ?? 0) + 1);
        if (degree.has(edge.to))
            degree.set(edge.to, (degree.get(edge.to) ?? 0) + 1);
    }
    const pageClaimCounts = new Map();
    if (pageIds.length > 0) {
        const placeholders = pageIds.map(() => "?").join(",");
        const countRows = db
            .prepare(`SELECT page_id, COUNT(DISTINCT claim_id) AS count
         FROM vault_page_claim_links_v1
         WHERE partition = ? AND page_id IN (${placeholders})
         GROUP BY page_id`)
            .all(partition, ...pageIds);
        for (const row of countRows) {
            pageClaimCounts.set(row.page_id, Number(row.count));
        }
    }
    const nodes = picked.map((row) => {
        const recordKind = row.kind === "page" ? "page" : "claim";
        return {
            id: row.record_id,
            title: row.title,
            degree: degree.get(row.record_id) ?? 0,
            recordKind,
            ...(row.record_type ? { recordType: row.record_type } : {}),
            ...(recordKind === "page" && pageClaimCounts.has(row.record_id)
                ? { claimCount: pageClaimCounts.get(row.record_id) }
                : {}),
        };
    });
    let returnPageId;
    if (options.fromPageId) {
        const provided = readActiveEgoRecord(db, partition, options.fromPageId);
        if (provided && provided.kind === "page") {
            returnPageId = provided.record_id;
        }
    }
    if (!returnPageId && tier1Pages.length > 0) {
        returnPageId = tier1Pages[0];
    }
    return {
        nodes,
        edges,
        total: nodes.length,
        ...(returnPageId ? { returnPageId } : {}),
    };
}
export function markVaultExploreDirty(db, partition, now) {
    markExploreDirty(db, vaultExploreStoreConfig(partition), now);
}
//# sourceMappingURL=store.js.map