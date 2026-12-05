import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { buildExploreGraph, type ExploreNodeInput } from "../../src/explore/graph.js";
import { ensureLibrarySchema } from "../../src/library/schema.js";
import { ensureStateSchema } from "../../src/storage/state-schema.js";
import { syncVaultBrowseIndex } from "../../src/storage/browse-store.js";
import type { LoadedRecord } from "../../src/vault/model.js";
import type { ScanIssue } from "../../src/vault/scanner.js";
import type { EvidenceAnchorRow } from "../../src/evidence/anchor.js";

export const SYNTHETIC_SEED = 20261205;
export const POISON_COUNT = 20;
export const SCALE_STEPS = [1000, 5000, 10000] as const;

const BASE_MS = Date.parse("2026-12-05T12:00:00Z");
const HASH = "a".repeat(64);
const PAGE_ENTITY_ID = "page-entity";
const ENTITY_RECORD_ID = "rec-000017";

function contiguousCluster(index: number, total: number, clusters: number): number {
  return Math.min(clusters - 1, Math.floor((index * clusters) / Math.max(1, total)));
}

export function mulberry32(seed: number): () => number {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function clusterCount(count: number): number {
  return Math.min(120, Math.max(12, Math.floor(count / 40)));
}

function pad(index: number): string {
  return String(index).padStart(6, "0");
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function range(count: number, prefix: string): string[] {
  return Array.from({ length: count }, (_, index) => `${prefix}-${index}`);
}

const POISON_TITLE = `${"毒".repeat(140)}😀${"长".repeat(20)}`;

export type SyntheticRecord = {
  id: string;
  title: string;
  kind: "claim" | "page";
  type: string;
  path: string;
  lifecycle: "active";
  revision: number;
  hash: string;
  metadata: Record<string, unknown>;
  body: string;
};

/**
 * Deterministic 85% claim / 10% page vault records. The first 20 rows are poison
 * samples with the newest `updated_at`, so they sort into the first page.
 */
export function buildSyntheticRecords(count: number, startIndex = 0): SyntheticRecord[] {
  const rand = mulberry32(SYNTHETIC_SEED);
  const rows: SyntheticRecord[] = [];
  const clusters = clusterCount(count + startIndex);
  for (let offset = 0; offset < count; offset += 1) {
    const index = startIndex + offset;
    const poison = index < POISON_COUNT;
    const kind: "claim" | "page" = index % 20 < 17 ? "claim" : "page";
    const cluster = contiguousCluster(index, count + startIndex, clusters);
    const updatedMs = poison
      ? BASE_MS + (POISON_COUNT - index) * 60_000
      : BASE_MS - Math.max(0, index - POISON_COUNT) * 60_000;
    const id = `rec-${pad(index)}`;
    const title = poison ? POISON_TITLE : `Synthetic ${kind} ${index}`;
    const tags = poison ? range(25, "tag") : range(3 + Math.floor(rand() * 3), "tag");
    const aliases = poison ? range(15, "alias") : range(1 + Math.floor(rand() * 2), "alias");
    const entities = poison
      ? Array.from({ length: 45 }, () => ENTITY_RECORD_ID)
      : [ENTITY_RECORD_ID];
    const body = poison
      ? "深".repeat(4000)
      : `cluster${cluster} sharedtopic bridgeterm tail${Math.floor(rand() * 10000)} body ${index}`;
    rows.push({
      id,
      title,
      kind,
      type: kind === "claim" ? "fact" : "concept",
      path: kind === "claim" ? `claims/${id}.md` : `wiki/concepts/${id}.md`,
      lifecycle: "active",
      revision: 1,
      hash: HASH,
      metadata: {
        format: "memory-sag-record-v1",
        id,
        revision: 1,
        kind,
        title,
        scope: { visibility: "private" },
        recorded_at: iso(updatedMs),
        updated_at: iso(updatedMs),
        lifecycle: "active",
        ...(kind === "claim"
          ? {
              claim_kind: "fact",
              assertion_origin: "agent_inference",
              occurred_at: iso(updatedMs - 86_400_000),
              attribution: "synthetic",
            }
          : { type: "concept" }),
        tags,
        aliases,
        entities,
      },
      body,
    });
  }
  return rows;
}

/** Convert synthetic rows into the `LoadedRecord` shape real chronicle projections consume. */
export function buildSyntheticLoadedRecords(count: number, startIndex = 0): LoadedRecord[] {
  return buildSyntheticRecords(count, startIndex).map((record) => ({
    id: record.id,
    title: record.title,
    kind: record.kind,
    type: record.type,
    path: record.path,
    lifecycle: "active",
    revision: 1,
    valid: true,
    metadata: record.metadata as LoadedRecord["metadata"],
    body: record.body,
    raw: "",
    hash: HASH,
  }));
}

/** Eight 500-character missing-anchor badges for each poison record. */
export function buildSyntheticEvidenceAnchors(
  records: ReadonlyArray<{ id: string }>,
  poisonCount = POISON_COUNT,
): EvidenceAnchorRow[] {
  const anchors: EvidenceAnchorRow[] = [];
  for (const record of records.slice(0, poisonCount)) {
    for (let index = 0; index < 8; index += 1) {
      anchors.push({
        anchorId: `anchor-${record.id}-${index}`,
        recordId: record.id,
        sourceKind: "vault",
        sourceId: `source-${index}`,
        path: `artifacts/source-${index}.md`,
        sha256: HASH,
        startByte: index * 10,
        endByte: index * 10 + 8,
        startLine: index + 1,
        endLine: index + 1,
        quote: "证".repeat(500),
        state: "missing",
      });
    }
  }
  return anchors;
}

export type SyntheticRecentLibraryItem = {
  id: string;
  sourceKind: "library";
  title: string;
  at: string;
  path: string;
  sha256: string;
  parseStatus: "ready";
};

/** 5% library share for the recent timeline. */
export function buildSyntheticRecentLibraryItems(count: number): SyntheticRecentLibraryItem[] {
  const total = Math.max(1, Math.floor(count * 0.05));
  return Array.from({ length: total }, (_, index) => ({
    id: `lib-${pad(index)}`,
    sourceKind: "library" as const,
    title:
      index < POISON_COUNT
        ? `${"长".repeat(140)}😀${"题".repeat(20)}`
        : `Synthetic library file ${index}.pdf`,
    at: iso(BASE_MS - index * 60_000),
    path: `mounted/synthetic-${pad(index)}.pdf`,
    sha256: HASH,
    parseStatus: "ready" as const,
  }));
}

/** Cluster-shaped Explore inputs: 4 cluster terms + 2 bridges + 4 long-tail terms per node. */
export function buildSyntheticExploreInputs(
  count: number,
  sourceKind: "vault" | "library" = "vault",
): ExploreNodeInput[] {
  const rand = mulberry32(SYNTHETIC_SEED);
  const clusters = clusterCount(count);
  const inputs: ExploreNodeInput[] = [];
  for (let index = 0; index < count; index += 1) {
    const cluster = contiguousCluster(index, count, clusters);
    const terms: ExploreNodeInput["terms"] = [];
    for (let term = 0; term < 4; term += 1) {
      terms.push({ term: `c${cluster}t${term}`, weight: 0.5 + rand() });
    }
    for (let term = 0; term < 2; term += 1) {
      terms.push({
        term: `bridge${(cluster * 7 + term * 13) % Math.max(8, clusters)}`,
        weight: 0.3 + rand() * 0.4,
      });
    }
    for (let term = 0; term < 4; term += 1) {
      terms.push({ term: `tail${Math.floor(rand() * 100000)}`, weight: 0.1 + rand() * 0.3 });
    }
    inputs.push({
      id: `${sourceKind === "vault" ? "rec" : "lib"}-${pad(index)}`,
      sourceKind,
      title: index < POISON_COUNT ? POISON_TITLE : `Synthetic ${sourceKind} node ${index}`,
      terms,
    });
  }
  return inputs;
}

export type LegacyExplorePayload = {
  scope: "all";
  nodes: ReturnType<typeof buildExploreGraph>["nodes"];
  edges: ReturnType<typeof buildExploreGraph>["edges"];
  total: number;
  offset: number;
  nextOffset: number | null;
};

/**
 * The pre-LOD Explore response: every graph node and every retained edge with up
 * to 16 terms, before O-1's node/edge/term caps and row admission. This is the
 * O-3 red baseline (the full graph O-3 replaces with community LOD).
 */
export function buildPreLodExplorePayload(
  inputs: ReadonlyArray<ExploreNodeInput>,
): LegacyExplorePayload {
  const graph = buildExploreGraph(inputs, { minScore: 0 });
  return {
    scope: "all",
    nodes: graph.nodes,
    edges: graph.edges,
    total: graph.nodes.length,
    offset: 0,
    nextOffset: null,
  };
}

/** Insert deterministic Explore summaries in one transaction (partition-scoped). */
export function seedExploreSummaries(
  stateDbPath: string,
  partition: string,
  inputs: ReadonlyArray<ExploreNodeInput>,
): void {
  const db = new DatabaseSync(stateDbPath);
  try {
    ensureStateSchema(db);
    const insert = db.prepare(
      `INSERT OR REPLACE INTO explore_summaries
        (partition, source_id, title, summary_json, source_hash, updated_ms)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    db.exec("BEGIN IMMEDIATE");
    for (const input of inputs) {
      insert.run(
        partition,
        input.id,
        input.title,
        JSON.stringify(input.terms),
        HASH,
        BASE_MS,
      );
    }
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}

export type SyntheticLibraryRow = {
  fileId: string;
  relPath: string;
  filename: string;
  mediaType: string;
  /** Exact `library_files.recent_at` sort key; defaults to a deterministic descending time. */
  recentAt?: string;
};

export function buildSyntheticLibraryRows(count: number): SyntheticLibraryRow[] {
  return Array.from({ length: count }, (_, index) => ({
    fileId: `lib-${pad(index)}`,
    relPath: `mounted/synthetic-${pad(index)}.pdf`,
    filename: `synthetic-${pad(index)}.pdf`,
    mediaType: "application/pdf",
    recentAt: iso(BASE_MS - index * 60_000),
  }));
}

/** Insert library files + Explore summaries in one transaction. */
export function seedLibraryDb(
  libraryDbPath: string,
  rows: ReadonlyArray<SyntheticLibraryRow>,
  summaries: ReadonlyArray<ExploreNodeInput> = [],
): void {
  const db = new DatabaseSync(libraryDbPath);
  try {
    ensureLibrarySchema(db);
    const insertFile = db.prepare(
      `INSERT OR REPLACE INTO library_files
        (file_id, origin, root_id, rel_path, abs_path, filename, media_type, format,
         size_bytes, mtime_ms, sha256, stores_json, agents_json, parse_status, dirty, updated_ms,
         recent_at)
       VALUES (?, 'mounted', 'synthetic-root', ?, ?, ?, ?, 'text', 1024, ?, ?, '[]', '[]', 'ready', 0, ?, ?)`,
    );
    const insertSummary = db.prepare(
      `INSERT OR REPLACE INTO library_explore_summaries
        (file_id, title, summary_json, source_hash, updated_ms)
       VALUES (?, ?, ?, ?, ?)`,
    );
    db.exec("BEGIN IMMEDIATE");
    for (const row of rows) {
      insertFile.run(
        row.fileId,
        row.relPath,
        `/synthetic/${row.relPath}`,
        row.filename,
        row.mediaType,
        BASE_MS,
        HASH,
        BASE_MS,
        row.recentAt ?? iso(BASE_MS),
      );
    }
    for (const summary of summaries) {
      insertSummary.run(summary.id, summary.title, JSON.stringify(summary.terms), HASH, BASE_MS);
    }
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}

/** Seed the `vault_browse_index_v1` projection directly from `LoadedRecord`s (one transaction). */
export function seedVaultBrowseProjection(
  stateDbPath: string,
  partition: string,
  records: ReadonlyArray<LoadedRecord>,
  issues: readonly ScanIssue[] = [],
): void {
  const db = new DatabaseSync(stateDbPath);
  try {
    ensureStateSchema(db);
    db.exec("BEGIN IMMEDIATE");
    syncVaultBrowseIndex(db, partition, {
      historicalEligibleRecords: records,
      activeEligibleIds: new Set(records.map((record) => record.id)),
      scanIssues: issues,
    });
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}

export type SyntheticVaultWrite = {
  ids: string[];
  poisonIds: string[];
  artifactPath: string;
  artifactSha256: string;
};

/**
 * Write `count` valid claim Markdown files (plus one page entity and one artifact)
 * under `vaultDir/private`. Used only for the 1000-record real-service e2e.
 */
export function writeSyntheticVaultClaims(
  vaultDir: string,
  count: number,
  options: { poisonCount?: number } = {},
): SyntheticVaultWrite {
  const poisonCount = options.poisonCount ?? POISON_COUNT;
  const partition = path.join(vaultDir, "private");
  const claimsDir = path.join(partition, "claims");
  const artifactsDir = path.join(partition, "artifacts");
  const conceptsDir = path.join(partition, "wiki", "concepts");
  mkdirSync(claimsDir, { recursive: true });
  mkdirSync(artifactsDir, { recursive: true });
  mkdirSync(conceptsDir, { recursive: true });

  const artifactContent = "synthetic evidence source content\n";
  writeFileSync(path.join(artifactsDir, "source.md"), artifactContent, "utf8");
  const artifactSha256 = createHash("sha256").update(artifactContent).digest("hex");

  const pageEntity = [
    "---",
    "format: memory-sag-record-v1",
    `id: ${PAGE_ENTITY_ID}`,
    "revision: 1",
    "kind: page",
    "title: Synthetic Entity",
    "scope:",
    "  visibility: private",
    `recorded_at: "${iso(BASE_MS)}"`,
    `updated_at: "${iso(BASE_MS)}"`,
    "lifecycle: active",
    "type: concept",
    "---",
    "entity body",
    "",
  ].join("\n");
  writeFileSync(path.join(conceptsDir, `${PAGE_ENTITY_ID}.md`), pageEntity, "utf8");

  const ids: string[] = [];
  const poisonIds: string[] = [];
  const rand = mulberry32(SYNTHETIC_SEED);
  for (let index = 0; index < count; index += 1) {
    const poison = index < poisonCount;
    const id = `rec-${pad(index)}`;
    const updatedMs = poison
      ? BASE_MS + (poisonCount - index) * 60_000
      : BASE_MS - Math.max(0, index - poisonCount) * 60_000;
    const title = poison ? POISON_TITLE : `Synthetic claim ${index}`;
    const tags = poison ? range(25, "tag") : range(3 + Math.floor(rand() * 3), "tag");
    const aliases = poison ? range(15, "alias") : range(1 + Math.floor(rand() * 2), "alias");
    const entityCount = poison ? 45 : 1;
    const lines = [
      "---",
      "format: memory-sag-record-v1",
      `id: ${id}`,
      "revision: 1",
      "kind: claim",
      `title: "${title}"`,
      "scope:",
      "  visibility: private",
      `recorded_at: "${iso(updatedMs)}"`,
      `updated_at: "${iso(updatedMs)}"`,
      "lifecycle: active",
      "type: fact",
      "claim_kind: fact",
      "assertion_origin: agent_inference",
      "attribution: synthetic",
      `occurred_at: "${iso(updatedMs - 86_400_000).slice(0, 10)}"`,
      "tags:",
      ...tags.map((tag) => `  - ${tag}`),
      "aliases:",
      ...aliases.map((alias) => `  - ${alias}`),
      "entities:",
      ...Array.from({ length: entityCount }, () => `  - ${PAGE_ENTITY_ID}`),
      "evidence:",
      "  - path: artifacts/source.md",
      `    sha256: ${artifactSha256}`,
      "---",
      poison ? "深".repeat(4000) : `sharedtopic cluster${index % 37} body ${index}`,
      "",
    ];
    writeFileSync(path.join(claimsDir, `${id}.md`), lines.join("\n"), "utf8");
    ids.push(id);
    if (poison) {
      poisonIds.push(id);
    }
  }
  return {
    ids,
    poisonIds,
    artifactPath: path.join(artifactsDir, "source.md"),
    artifactSha256,
  };
}
