import { DatabaseSync } from "node:sqlite";
import { beforeAll, describe, expect, it } from "vitest";
import {
  buildExploreGraph,
  collectDocumentFrequency,
  resolveAdaptiveMinScore,
  resolveExploreMaxDfRatio,
  type ExploreGraphResult,
  type ExploreNodeInput,
} from "../src/explore/graph.js";
import { markVaultExploreDirty, reconcileVaultExploreGraph } from "../src/explore/store.js";
import { ensureStateSchema } from "../src/storage/state-schema.js";
import { mulberry32 } from "./helpers/synthetic-scale.js";

const PARTITION = "private";
const CORPUS_SEED = 20261206;
const SAMPLE_SEED = 20261206;
const SAMPLE_SIZE = 20;

type Corpus = {
  inputs: ExploreNodeInput[];
  clusterById: Map<string, number>;
  bridgeDocPairs: Set<string>;
  genericTerms: Set<string>;
};

function pairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

/**
 * Deterministic 10,000-record corpus: 200 topic clusters x 50 docs, 40 bridged
 * document pairs, 15 generic words (20-45% docs), 120 distractor words.
 * Each doc carries one cluster term and one distractor, so single-coincidence
 * edges (~0.12) flood the unpruned 0.05 baseline while the adaptive 0.21 filter
 * keeps topic/bridge edges (>=0.37).
 */
function buildNoisyCorpus(): Corpus {
  const docs = 10_000;
  const clusters = 200;
  const docsPerCluster = docs / clusters;
  const clusterTerms = 30;
  const genericCount = 15;
  const distractorCount = 120;
  const bridgePairCount = 40;

  const rand = mulberry32(CORPUS_SEED);
  const docId = (index: number): string => `doc-${String(index).padStart(5, "0")}`;
  const bridgeDocPairs = new Set<string>();
  const bridgesByDoc = new Map<string, number[]>();
  while (bridgeDocPairs.size < bridgePairCount) {
    const a = Math.floor(rand() * docs);
    const b = Math.floor(rand() * docs);
    if (a === b) continue;
    if (Math.floor(a / docsPerCluster) === Math.floor(b / docsPerCluster)) continue;
    const key = pairKey(docId(a), docId(b));
    if (bridgeDocPairs.has(key)) continue;
    bridgeDocPairs.add(key);
    const pairIndex = bridgeDocPairs.size - 1;
    for (const doc of [a, b]) {
      const list = bridgesByDoc.get(docId(doc)) ?? [];
      list.push(pairIndex);
      bridgesByDoc.set(docId(doc), list);
    }
  }

  const genericTerms = new Set(Array.from({ length: genericCount }, (_, i) => `泛用词${i}`));
  const distractorTerms = Array.from({ length: distractorCount }, (_, i) => `干扰词${i}`);

  const inputs: ExploreNodeInput[] = [];
  const clusterById = new Map<string, number>();
  for (let doc = 0; doc < docs; doc += 1) {
    const cluster = Math.min(clusters - 1, Math.floor(doc / docsPerCluster));
    const id = docId(doc);
    clusterById.set(id, cluster);
    const terms: ExploreNodeInput["terms"][number][] = [
      {
        term: `主题${cluster}-${Math.floor(rand() * clusterTerms)}`,
        weight: 1.4 + rand() * 0.2,
      },
    ];
    for (const generic of genericTerms) {
      if (rand() < 0.3) {
        terms.push({ term: generic, weight: 0.6 });
      }
    }
    terms.push({ term: distractorTerms[Math.floor(rand() * distractorCount)]!, weight: 1 });
    for (const pairIndex of bridgesByDoc.get(id) ?? []) {
      terms.push({ term: `桥接${pairIndex}-a`, weight: 2.5 });
      terms.push({ term: `桥接${pairIndex}-b`, weight: 2.5 });
    }
    inputs.push({ id, sourceKind: "vault", title: `Synthetic ${id}`, terms });
  }
  return { inputs, clusterById, bridgeDocPairs, genericTerms };
}

function isMeaningful(corpus: Corpus, aId: string, bId: string): boolean {
  const a = corpus.clusterById.get(aId);
  const b = corpus.clusterById.get(bId);
  if (a === undefined || b === undefined) return false;
  return a === b || corpus.bridgeDocPairs.has(pairKey(aId, bId));
}

function sampleNodes(ids: ReadonlyArray<string>, count: number, seed: number): string[] {
  const rand = mulberry32(seed);
  const pool = [...ids].sort();
  const picked: string[] = [];
  while (picked.length < count && pool.length > 0) {
    picked.push(pool.splice(Math.floor(rand() * pool.length), 1)[0]!);
  }
  return picked;
}

/** Scan every retained edge, not just the sampled incident set, for generic terms. */
function collectGenericLeaks(graph: ExploreGraphResult, corpus: Corpus): string[] {
  const leaks = graph.edges.flatMap((edge) =>
    edge.terms
      .filter((term) => corpus.genericTerms.has(term.term))
      .map((term) => term.term),
  );
  return [...new Set(leaks)];
}

/** Fraction of the seed bridge pairs that survived as edges. */
function bridgeRecall(graph: ExploreGraphResult, corpus: Corpus): number {
  if (corpus.bridgeDocPairs.size === 0) return 1;
  const edgePairs = new Set(graph.edges.map((edge) => pairKey(edge.from, edge.to)));
  let recovered = 0;
  for (const key of corpus.bridgeDocPairs) {
    if (edgePairs.has(key)) recovered += 1;
  }
  return recovered / corpus.bridgeDocPairs.size;
}

function evaluateGraph(
  graph: ExploreGraphResult,
  corpus: Corpus,
): {
  precision: number;
  nonIsolatedRatio: number;
  averageDegree: number;
  genericLeaks: string[];
  bridgeRecall: number;
} {
  const nonIsolated = graph.nodes.filter((node) => node.degree > 0).map((node) => node.id);
  const sampled = new Set(sampleNodes(nonIsolated, SAMPLE_SIZE, SAMPLE_SEED));
  const incident = graph.edges.filter(
    (edge) => sampled.has(edge.from) || sampled.has(edge.to),
  );
  const meaningful = incident.filter((edge) => isMeaningful(corpus, edge.from, edge.to));
  const averageDegree =
    graph.nodes.reduce((sum, node) => sum + node.degree, 0) / Math.max(1, graph.nodes.length);
  return {
    precision: incident.length === 0 ? 0 : meaningful.length / incident.length,
    nonIsolatedRatio: nonIsolated.length / Math.max(1, graph.nodes.length),
    averageDegree,
    genericLeaks: collectGenericLeaks(graph, corpus),
    bridgeRecall: bridgeRecall(graph, corpus),
  };
}

function makeInputs(
  count: number,
  termsFor: (index: number) => ExploreNodeInput["terms"],
): ExploreNodeInput[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `n${String(index).padStart(5, "0")}`,
    sourceKind: "vault" as const,
    title: `node ${index}`,
    terms: termsFor(index),
  }));
}

function seedSummaries(db: DatabaseSync, inputs: ReadonlyArray<ExploreNodeInput>): void {
  ensureStateSchema(db);
  const insert = db.prepare(
    `INSERT OR REPLACE INTO explore_summaries
      (partition, source_id, title, summary_json, source_hash, updated_ms)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  db.exec("BEGIN IMMEDIATE");
  for (const input of inputs) {
    insert.run(
      PARTITION,
      input.id,
      input.title,
      JSON.stringify(input.terms),
      `hash:${input.id}`,
      1,
    );
  }
  db.exec("COMMIT");
}

function readMeta(db: DatabaseSync): { min_score: number; max_df_ratio: number } {
  return db
    .prepare(`SELECT min_score, max_df_ratio FROM explore_graph_meta_v1 WHERE partition = ?`)
    .get(PARTITION) as { min_score: number; max_df_ratio: number };
}

function readEdgeMap(
  db: DatabaseSync,
): Map<string, { score: number; terms: Array<{ term: string; score: number }> }> {
  const rows = db
    .prepare(
      `SELECT from_id, to_id, score, terms_json FROM explore_edges_v1 WHERE partition = ?`,
    )
    .all(PARTITION) as Array<{
    from_id: string;
    to_id: string;
    score: number;
    terms_json: string;
  }>;
  return new Map(
    rows.map((row) => [
      `${row.from_id}|${row.to_id}`,
      {
        score: row.score,
        terms: JSON.parse(row.terms_json) as Array<{ term: string; score: number }>,
      },
    ]),
  );
}

describe("O-8 adaptive threshold segmentation", () => {
  it("resolves adaptive minScore at every boundary", () => {
    const expected: Array<[number, number]> = [
      [0, 0.05],
      [12, 0.05],
      [19, 0.05],
      [20, 0.05],
      [100, 0.05],
      [200, 0.07],
      [1000, 0.13],
      [5000, 0.19],
      [10000, 0.21],
      [100000, 0.28],
    ];
    for (const [docCount, value] of expected) {
      expect(resolveAdaptiveMinScore(docCount)).toBeCloseTo(value, 10);
    }
    expect(resolveAdaptiveMinScore(Number.NaN)).toBe(0.05);
  });

  it("resolves the DF pruning ratio at every band", () => {
    const expected: Array<[number, number]> = [
      [0, 1],
      [12, 1],
      [19, 1],
      [20, 0.5],
      [100, 0.5],
      [200, 0.3],
      [1000, 0.3],
      [5000, 0.15],
      [10000, 0.15],
      [100000, 0.15],
    ];
    for (const [docCount, value] of expected) {
      expect(resolveExploreMaxDfRatio(docCount)).toBeCloseTo(value, 10);
    }
    expect(resolveExploreMaxDfRatio(Number.NaN)).toBe(1);
  });
});

describe("O-8 DF pruning", () => {
  it("drops high-DF terms before vectors and honours explicit override", () => {
    const inputs = makeInputs(40, (index) => [
      { term: "common", weight: 1 },
      { term: `pair${index % 2}`, weight: 1 },
    ]);
    expect(collectDocumentFrequency(inputs).get("common")).toBe(40);

    const pruned = buildExploreGraph(inputs, { minScore: 0 });
    expect(pruned.edges.length).toBeGreaterThan(0);
    expect(pruned.edges.every((edge) => edge.terms.every((term) => term.term !== "common"))).toBe(
      true,
    );

    const unpruned = buildExploreGraph(inputs, { minScore: 0, maxDfRatio: 1 });
    expect(
      unpruned.edges.some((edge) => edge.terms.some((term) => term.term === "common")),
    ).toBe(true);
  });

  it("uses full-corpus DF when scoring an incremental subset", () => {
    const all = makeInputs(40, (index) => [
      { term: "common", weight: 1 },
      { term: `pair${index % 2}`, weight: 1 },
    ]);
    const subset = [all[0]!, all[2]!];
    const corpusDocumentFrequency = collectDocumentFrequency(all);
    const subsetGraph = buildExploreGraph(subset, {
      minScore: 0,
      corpusDocCount: all.length,
      corpusDocumentFrequency,
    });
    expect(subsetGraph.edges.length).toBe(1);
    expect(subsetGraph.edges[0]!.terms.some((term) => term.term === "common")).toBe(false);
  });

  it("keeps incremental scores identical to a full rebuild after a hash-only change", () => {
    const inputs = makeInputs(60, (index) => [
      { term: `cluster${index % 3}`, weight: 1.2 },
      { term: `pair${index % 2}`, weight: 0.8 },
      { term: `solo${index}`, weight: 1.5 },
    ]);
    const incrementalDb = new DatabaseSync(":memory:");
    const fullDb = new DatabaseSync(":memory:");
    try {
      seedSummaries(incrementalDb, inputs);
      seedSummaries(fullDb, inputs);
      expect(reconcileVaultExploreGraph(incrementalDb, PARTITION).mode).toBe("full");
      expect(reconcileVaultExploreGraph(fullDb, PARTITION).mode).toBe("full");

      const changedId = inputs[7]!.id;
      for (const db of [incrementalDb, fullDb]) {
        db.prepare(
          `UPDATE explore_summaries SET source_hash = ? WHERE partition = ? AND source_id = ?`,
        ).run("hash:changed", PARTITION, changedId);
      }

      const incremental = reconcileVaultExploreGraph(incrementalDb, PARTITION);
      expect(incremental.mode).toBe("incremental");
      const full = reconcileVaultExploreGraph(fullDb, PARTITION, { forceFull: true });
      expect(full.mode).toBe("full");

      const incrementalEdges = readEdgeMap(incrementalDb);
      const fullEdges = readEdgeMap(fullDb);
      expect(incrementalEdges.size).toBe(fullEdges.size);
      for (const [key, edge] of incrementalEdges) {
        const expected = fullEdges.get(key);
        expect(expected).toBeDefined();
        expect(Math.abs(edge.score - expected!.score)).toBeLessThan(1e-9);
        expect(edge.terms).toEqual(expected!.terms);
      }
    } finally {
      incrementalDb.close();
      fullDb.close();
    }
  });
});

describe("O-8 reconcile hysteresis", () => {
  it("keeps min_score within the 0.02 band and rebuilds at the boundary", () => {
    const db = new DatabaseSync(":memory:");
    try {
      const termsFor = (index: number) => [
        { term: `topic${index % 10}`, weight: 1 },
        { term: `solo${index}`, weight: 1 },
      ];
      seedSummaries(db, makeInputs(100, termsFor));
      expect(reconcileVaultExploreGraph(db, PARTITION).mode).toBe("full");
      expect(readMeta(db).min_score).toBeCloseTo(0.05, 10);
      expect(readMeta(db).max_df_ratio).toBeCloseTo(0.5, 10);

      seedSummaries(db, makeInputs(120, termsFor));
      const smallGrowth = reconcileVaultExploreGraph(db, PARTITION);
      expect(smallGrowth.mode).toBe("incremental");
      expect(readMeta(db).min_score).toBeCloseTo(0.05, 10);

      seedSummaries(db, makeInputs(160, termsFor));
      const rebuild = reconcileVaultExploreGraph(db, PARTITION);
      expect(rebuild.mode).toBe("full");
      expect(readMeta(db).min_score).toBeCloseTo(0.07, 10);
      expect(readMeta(db).max_df_ratio).toBeCloseTo(0.5, 10);
    } finally {
      db.close();
    }
  });

  // Float subtraction makes 0.09 - 0.07 land at 0.01999999999999999, which the
  // old `< 0.02` check treated as inside the band and skipped the rebuild.
  it("crosses the band at 0.07 -> 0.09", () => {
    const db = new DatabaseSync(":memory:");
    try {
      const termsFor = (index: number) => [
        { term: `topic${index % 10}`, weight: 1 },
        { term: `solo${index}`, weight: 1 },
      ];
      seedSummaries(db, makeInputs(160, termsFor));
      expect(reconcileVaultExploreGraph(db, PARTITION).mode).toBe("full");
      expect(readMeta(db).min_score).toBeCloseTo(0.07, 10);

      seedSummaries(db, makeInputs(316, termsFor));
      const grown = reconcileVaultExploreGraph(db, PARTITION);
      expect(grown.mode).toBe("full");
      expect(readMeta(db).min_score).toBeCloseTo(0.09, 10);
    } finally {
      db.close();
    }
  });

  // 0.21 - 0.19 is also 0.01999999999999999; the graph must not stay on 0.19.
  it("crosses the band at 0.19 -> 0.21", () => {
    const db = new DatabaseSync(":memory:");
    try {
      seedSummaries(db, makeInputs(10_000, (index) => [{ term: `solo${index}`, weight: 1 }]));
      expect(reconcileVaultExploreGraph(db, PARTITION).mode).toBe("full");
      db.prepare(`UPDATE explore_graph_meta_v1 SET min_score = 0.19 WHERE partition = ?`).run(
        PARTITION,
      );

      const regrown = reconcileVaultExploreGraph(db, PARTITION);
      expect(regrown.mode).toBe("full");
      expect(readMeta(db).min_score).toBeCloseTo(0.21, 10);
    } finally {
      db.close();
    }
  });

  // The real write path stamps a graph_version = 0 placeholder with default
  // min_score 0.05 before the first reconcile; it must not win the hysteresis.
  it("ignores the cold-start dirty placeholder when picking the adaptive target", () => {
    const db = new DatabaseSync(":memory:");
    try {
      const termsFor = (index: number) => [
        { term: `topic${index % 10}`, weight: 1 },
        { term: `solo${index}`, weight: 1 },
      ];
      seedSummaries(db, makeInputs(150, termsFor));
      markVaultExploreDirty(db, PARTITION);

      const first = reconcileVaultExploreGraph(db, PARTITION);
      expect(first.mode).toBe("full");
      expect(readMeta(db).min_score).toBeCloseTo(0.06, 10);
    } finally {
      db.close();
    }
  });
});

describe("O-8 10,000-record edge quality", () => {
  let corpus!: Corpus;
  let docCount = 0;
  let control!: ExploreGraphResult;
  let experiment!: ExploreGraphResult;
  let ablated!: ExploreGraphResult;

  beforeAll(() => {
    corpus = buildNoisyCorpus();
    docCount = corpus.inputs.length;
    control = buildExploreGraph(corpus.inputs, { minScore: 0.05, maxDfRatio: 1 });
    experiment = buildExploreGraph(corpus.inputs, {
      minScore: resolveAdaptiveMinScore(docCount),
    });
    ablated = buildExploreGraph(corpus.inputs, { minScore: 0.21, maxDfRatio: 1 });
  });

  it("uses the 0.21 / 0.15 defaults at 10,000 records", () => {
    expect(docCount).toBe(10_000);
    expect(resolveAdaptiveMinScore(docCount)).toBeCloseTo(0.21, 10);
    expect(resolveExploreMaxDfRatio(docCount)).toBeCloseTo(0.15, 10);
  });

  it("reaches >=80% sampled-edge precision, zero generic-word leaks, >=75% non-isolated", () => {
    const metrics = evaluateGraph(experiment, corpus);
    expect(metrics.precision).toBeGreaterThanOrEqual(0.8);
    expect(metrics.genericLeaks).toEqual([]);
    expect(metrics.nonIsolatedRatio).toBeGreaterThanOrEqual(0.75);
    expect(metrics.averageDegree).toBeGreaterThanOrEqual(1.5);
    expect(metrics.averageDegree).toBeLessThanOrEqual(6);
    expect(metrics.bridgeRecall).toBeGreaterThanOrEqual(0.9);
  });

  it("scans every retained edge for leaks, not just the sample", () => {
    expect(experiment.edges.length).toBeGreaterThan(1_000);
    expect(collectGenericLeaks(ablated, corpus).length).toBeGreaterThan(0);
  });

  it("shows the pre-O-8 baseline is measurably noisier", () => {
    const baseline = evaluateGraph(control, corpus);
    const adaptive = evaluateGraph(experiment, corpus);
    expect(baseline.precision).toBeLessThan(0.8);
    expect(adaptive.precision).toBeGreaterThan(baseline.precision);
  });
});
