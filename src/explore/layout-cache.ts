/**
 * O-10 layout cache read/write helpers.
 *
 * Node-only (`node:crypto` + `node:sqlite` types): the Control UI never imports
 * this module — it only decodes the `layout` payload produced from here.
 */

import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  CANONICAL_LAYOUT_HEIGHT,
  CANONICAL_LAYOUT_WIDTH,
  LAYOUT_ALGO_VERSION,
  MAX_LAYOUT_CACHE_ENTRIES,
  computeCanonicalForceLayout,
  type CanonicalLayoutEdge,
  type CanonicalLayoutNode,
  type ExploreLayoutPayload,
} from "./layout.js";

export type LayoutCacheTableKind = "explore" | "library";

export type LayoutCacheRequest = {
  viewKey: string;
  graphVersion: number;
  auxVersion?: number;
  nodes: ReadonlyArray<CanonicalLayoutNode>;
  edges: ReadonlyArray<CanonicalLayoutEdge>;
};

/** SHA-256(storeKey + NUL + agentId) truncated to 16 hex chars (Library ACL key). */
export function exploreAclHash16(storeKey: string | undefined, agentId: string | undefined): string {
  return createHash("sha256")
    .update(`${storeKey ?? ""}\0${agentId ?? ""}`)
    .digest("hex")
    .slice(0, 16);
}

export type LayoutViewScope = "vault" | "library" | "all";

export type LayoutViewKeyInput = {
  scope: LayoutViewScope;
  aclHash16?: string;
  level: "clusters" | "nodes" | "subgraph" | "ego";
  offset?: number;
  limit: number;
  minScore?: number;
  focusId?: string;
  depth?: number;
};

/** 2-decimal score segment; adaptive defaults are already 2-decimal. */
export function formatLayoutScore(score: number | undefined): string {
  const value = score !== undefined && Number.isFinite(score) ? score : 0;
  return Math.max(0, Math.min(1, value)).toFixed(2);
}

function layoutKeyPrefix(scope: LayoutViewScope, aclHash16: string | undefined): string {
  if (scope === "vault") {
    return "v";
  }
  if (scope === "library") {
    return `l:${aclHash16 ?? ""}`;
  }
  return `all:${aclHash16 ?? ""}`;
}

/** Canonical `view_key` shared by the writer (preheat/read-through) and reader. */
export function buildExploreLayoutViewKey(input: LayoutViewKeyInput): string {
  const prefix = layoutKeyPrefix(input.scope, input.aclHash16);
  const limit = Math.max(1, Math.floor(input.limit));
  const focus = input.focusId ?? "";
  if (input.level === "ego") {
    return `${prefix}:ego:${focus}:l${limit}`;
  }
  if (input.level === "subgraph") {
    const depth = input.depth === undefined ? 1 : Math.max(1, Math.floor(input.depth));
    return `${prefix}:subgraph:${focus}:d${depth}:l${limit}:m${formatLayoutScore(input.minScore)}`;
  }
  const offset = Math.max(0, Math.floor(input.offset ?? 0));
  return `${prefix}:${input.level}:o${offset}:l${limit}:m${formatLayoutScore(input.minScore)}`;
}

const TABLE_NAMES: Record<LayoutCacheTableKind, string> = {
  explore: "explore_layout_cache_v1",
  library: "library_explore_layout_cache_v1",
};

type StoredLayoutRow = {
  graph_version: number;
  aux_version: number;
  algo_version: number;
  width: number;
  height: number;
  node_count: number;
  positions_json: string;
};

type ParsedPositions = Map<string, { x: number; y: number }> | null;

function parsePositions(raw: string): ParsedPositions {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) {
    return null;
  }
  const positions = new Map<string, { x: number; y: number }>();
  for (const entry of parsed) {
    if (!Array.isArray(entry) || entry.length < 3) {
      return null;
    }
    const [id, x, y] = entry as unknown[];
    if (
      typeof id !== "string" ||
      typeof x !== "number" ||
      typeof y !== "number" ||
      !Number.isFinite(x) ||
      !Number.isFinite(y)
    ) {
      return null;
    }
    positions.set(id, { x, y });
  }
  return positions;
}

function readRow(
  db: DatabaseSync,
  kind: LayoutCacheTableKind,
  partition: string | null,
  viewKey: string,
): StoredLayoutRow | null {
  const table = TABLE_NAMES[kind];
  // The Library table is single-tenant and has no `aux_version` column.
  const auxColumn = kind === "explore" ? "aux_version" : "0 AS aux_version";
  const row =
    partition === null
      ? (db
          .prepare(
            `SELECT graph_version, ${auxColumn}, algo_version, width, height, node_count, positions_json
             FROM ${table} WHERE view_key = ?`,
          )
          .get(viewKey) as StoredLayoutRow | undefined)
      : (db
          .prepare(
            `SELECT graph_version, ${auxColumn}, algo_version, width, height, node_count, positions_json
             FROM ${table} WHERE partition = ? AND view_key = ?`,
          )
          .get(partition, viewKey) as StoredLayoutRow | undefined);
  return row ?? null;
}

/**
 * Look up a stored layout and validate it against the request. A row only hits
 * when graph/aux/algo versions and node count match and every requested node id
 * has finite coordinates; anything else is treated as a miss and recomputed.
 */
function tryReadCachedLayout(
  db: DatabaseSync,
  kind: LayoutCacheTableKind,
  partition: string | null,
  request: LayoutCacheRequest,
): ExploreLayoutPayload | null {
  const row = readRow(db, kind, partition, request.viewKey);
  if (!row) {
    return null;
  }
  const auxVersion = request.auxVersion ?? 0;
  if (
    row.graph_version !== request.graphVersion ||
    row.aux_version !== auxVersion ||
    row.algo_version !== LAYOUT_ALGO_VERSION ||
    row.node_count !== request.nodes.length ||
    !Number.isFinite(row.width) ||
    !Number.isFinite(row.height) ||
    row.width <= 0 ||
    row.height <= 0
  ) {
    return null;
  }
  const positions = parsePositions(row.positions_json);
  if (!positions || positions.size < request.nodes.length) {
    return null;
  }
  const coords: number[] = [];
  for (const node of request.nodes) {
    const point = positions.get(node.id);
    if (!point) {
      return null;
    }
    coords.push(point.x, point.y);
  }
  // A hit is a use: refresh the monotonic timestamp the LRU is ordered by.
  touchRow(db, kind, partition, request.viewKey, Date.now());
  return {
    version: request.graphVersion,
    algoVersion: LAYOUT_ALGO_VERSION,
    width: row.width,
    height: row.height,
    cached: true,
    coords,
  };
}

function writeRow(
  db: DatabaseSync,
  kind: LayoutCacheTableKind,
  partition: string | null,
  request: LayoutCacheRequest,
  positions: ReadonlyArray<[string, number, number]>,
  lastUsedMs: number,
): void {
  const table = TABLE_NAMES[kind];
  const positionsJson = JSON.stringify(positions);
  const auxVersion = request.auxVersion ?? 0;
  if (partition === null) {
    db.prepare(
      `INSERT INTO ${table}
         (view_key, graph_version, algo_version, width, height, node_count, positions_json, last_used_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(view_key) DO UPDATE SET
         graph_version = excluded.graph_version,
         algo_version = excluded.algo_version,
         width = excluded.width,
         height = excluded.height,
         node_count = excluded.node_count,
         positions_json = excluded.positions_json,
         last_used_ms = excluded.last_used_ms`,
    ).run(
      request.viewKey,
      request.graphVersion,
      LAYOUT_ALGO_VERSION,
      CANONICAL_LAYOUT_WIDTH,
      CANONICAL_LAYOUT_HEIGHT,
      request.nodes.length,
      positionsJson,
      lastUsedMs,
    );
  } else {
    db.prepare(
      `INSERT INTO ${table}
         (partition, view_key, graph_version, aux_version, algo_version, width, height,
          node_count, positions_json, last_used_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(partition, view_key) DO UPDATE SET
         graph_version = excluded.graph_version,
         aux_version = excluded.aux_version,
         algo_version = excluded.algo_version,
         width = excluded.width,
         height = excluded.height,
         node_count = excluded.node_count,
         positions_json = excluded.positions_json,
         last_used_ms = excluded.last_used_ms`,
    ).run(
      partition,
      request.viewKey,
      request.graphVersion,
      auxVersion,
      LAYOUT_ALGO_VERSION,
      CANONICAL_LAYOUT_WIDTH,
      CANONICAL_LAYOUT_HEIGHT,
      request.nodes.length,
      positionsJson,
      lastUsedMs,
    );
  }
}

/** Refresh a cache row's monotonic last-used timestamp so LRU sees the read. */
function touchRow(
  db: DatabaseSync,
  kind: LayoutCacheTableKind,
  partition: string | null,
  viewKey: string,
  lastUsedMs: number,
): void {
  const table = TABLE_NAMES[kind];
  if (partition === null) {
    db.prepare(`UPDATE ${table} SET last_used_ms = ? WHERE view_key = ?`).run(lastUsedMs, viewKey);
  } else {
    db.prepare(`UPDATE ${table} SET last_used_ms = ? WHERE partition = ? AND view_key = ?`).run(
      lastUsedMs,
      partition,
      viewKey,
    );
  }
}

function evictOldest(db: DatabaseSync, kind: LayoutCacheTableKind, partition: string | null): void {
  const table = TABLE_NAMES[kind];
  if (partition === null) {
    db.prepare(
      `DELETE FROM ${table}
       WHERE rowid NOT IN (
         SELECT rowid FROM ${table}
         ORDER BY last_used_ms DESC, rowid DESC
         LIMIT ?
       )`,
    ).run(MAX_LAYOUT_CACHE_ENTRIES);
  } else {
    db.prepare(
      `DELETE FROM ${table}
       WHERE partition = ? AND rowid NOT IN (
         SELECT rowid FROM ${table}
         WHERE partition = ?
         ORDER BY last_used_ms DESC, rowid DESC
         LIMIT ?
       )`,
    ).run(partition, partition, MAX_LAYOUT_CACHE_ENTRIES);
  }
}

/**
 * Cache hit or compute-and-store. The caller must supply the already
 * ACL-filtered visible nodes/edges; coordinates are keyed by node id, so the
 * result is independent of this request's node order.
 */
export function resolveExploreLayout(
  db: DatabaseSync,
  params: {
    kind: LayoutCacheTableKind;
    partition: string | null;
    request: LayoutCacheRequest;
  },
): ExploreLayoutPayload {
  const { kind, partition, request } = params;
  const cached = tryReadCachedLayout(db, kind, partition, request);
  if (cached) {
    return cached;
  }
  if (request.nodes.length === 0) {
    return {
      version: request.graphVersion,
      algoVersion: LAYOUT_ALGO_VERSION,
      width: CANONICAL_LAYOUT_WIDTH,
      height: CANONICAL_LAYOUT_HEIGHT,
      cached: false,
      coords: [],
    };
  }
  const points = computeCanonicalForceLayout(request.nodes, request.edges, {
    width: CANONICAL_LAYOUT_WIDTH,
    height: CANONICAL_LAYOUT_HEIGHT,
  });
  // Store a monotonic last-used timestamp, not the layout duration; the LRU
  // keeps the most recently written or read rows and evicts the oldest.
  writeRow(db, kind, partition, request, points, Date.now());
  evictOldest(db, kind, partition);
  const coords: number[] = [];
  for (const node of request.nodes) {
    const point = points.find((entry) => entry[0] === node.id);
    if (point) {
      coords.push(point[1], point[2]);
    }
  }
  return {
    version: request.graphVersion,
    algoVersion: LAYOUT_ALGO_VERSION,
    width: CANONICAL_LAYOUT_WIDTH,
    height: CANONICAL_LAYOUT_HEIGHT,
    cached: false,
    coords,
  };
}

/** Drop layouts bound to a superseded graph version so the next read recomputes. */
export function invalidateExploreLayouts(
  db: DatabaseSync,
  params: { kind: LayoutCacheTableKind; partition: string | null; currentVersion: number },
): void {
  const table = TABLE_NAMES[params.kind];
  if (params.partition === null) {
    db.prepare(`DELETE FROM ${table} WHERE graph_version < ?`).run(params.currentVersion);
  } else {
    db.prepare(`DELETE FROM ${table} WHERE partition = ? AND graph_version < ?`).run(
      params.partition,
      params.currentVersion,
    );
  }
}
