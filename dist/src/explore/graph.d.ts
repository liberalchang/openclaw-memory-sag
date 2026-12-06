/**
 * Pure-local Explore association graph over Top-64 weighted summaries.
 *
 * Computes document vectors with `w = weight * idf`, L2-normalises them, builds
 * an inverted index truncated to the strongest 101 postings per term, then
 * derives undirected cosine edges while keeping only each node's Top-5 edges.
 * High-DF terms are pruned before vectors (see `docs/explore-scoring-defaults.md`).
 * No I/O, no LLM, no persistence.
 */
export type ExploreSourceKind = "vault" | "library";
export type ExploreTermInput = {
    term: string;
    weight: number;
};
export type ExploreNodeInput = {
    id: string;
    sourceKind: ExploreSourceKind;
    title: string;
    terms: ReadonlyArray<ExploreTermInput>;
};
export type ExploreGraphNode = {
    id: string;
    sourceKind: ExploreSourceKind;
    title: string;
    degree: number;
};
export type ExploreSharedTerm = {
    term: string;
    score: number;
};
export type ExploreEdge = {
    from: string;
    to: string;
    score: number;
    terms: ExploreSharedTerm[];
    /** O-4: `shared_claims` evidence edge or `semantic` fallback (default). */
    edgeKind?: "shared_claims" | "semantic";
    /** O-4: exact shared-claim count for `shared_claims`; 1 otherwise. */
    weight?: number;
};
export type ExploreNeighbor = {
    id: string;
    sourceKind: ExploreSourceKind;
    title: string;
    score: number;
    terms: ExploreSharedTerm[];
};
export type ExploreGraphResult = {
    nodes: ExploreGraphNode[];
    edges: ExploreEdge[];
    neighborsById: Map<string, ExploreNeighbor[]>;
};
export type BuildExploreGraphOptions = {
    minScore?: number;
    maxNeighbors?: number;
    maxTerms?: number;
    postingLimit?: number;
    candidateLimit?: number;
    /**
     * Prune terms whose document frequency exceeds this ratio of the corpus.
     * Defaults to {@link resolveExploreMaxDfRatio} for the corpus size.
     */
    maxDfRatio?: number;
    /** Full-corpus document count when scoring an incremental subset. */
    corpusDocCount?: number;
    /** Full-corpus term document frequencies when scoring an incremental subset. */
    corpusDocumentFrequency?: ReadonlyMap<string, number>;
};
export declare const EXPLORE_MAX_NEIGHBORS = 5;
export declare const EXPLORE_MAX_TERMS = 16;
export declare const EXPLORE_POSTING_LIMIT = 101;
export declare const EXPLORE_CANDIDATE_LIMIT = 100;
/**
 * Historical baseline (`N <= 100`) and the floor of the scale-adaptive
 * threshold; derivation and bands: `docs/explore-scoring-defaults.md`.
 */
export declare const EXPLORE_DEFAULT_MIN_SCORE = 0.05;
export declare const EXPLORE_ADAPTIVE_ANCHOR_DOCS = 100;
export declare const EXPLORE_ADAPTIVE_SLOPE = 0.08;
export declare const EXPLORE_ADAPTIVE_MAX_MIN_SCORE = 0.28;
/**
 * Scale-adaptive default edge threshold. The 0.05 baseline, the 0.08 logarithmic
 * slope and the 0.28 ceiling are derived and justified in
 * `docs/explore-scoring-defaults.md`.
 */
export declare function resolveAdaptiveMinScore(docCount: number): number;
/**
 * Scale-adaptive document-frequency pruning ratio. The bands and their sources
 * are documented in `docs/explore-scoring-defaults.md`; `N < 20` keeps pruning
 * off so tiny corpora and the 0.2.11 baselines are unchanged.
 */
export declare function resolveExploreMaxDfRatio(docCount: number): number;
/** Count the documents in which each term occurs (first occurrence per doc). */
export declare function collectDocumentFrequency(inputs: ReadonlyArray<ExploreNodeInput>): Map<string, number>;
/**
 * Build the Explore graph. Input order is irrelevant: nodes are returned sorted
 * by `degree DESC, id ASC` and edges are de-duplicated by undirected id pair.
 */
export declare function buildExploreGraph(inputs: ReadonlyArray<ExploreNodeInput>, options?: BuildExploreGraphOptions): ExploreGraphResult;
/** Return the Top-5 neighbours for one node, or `[]` when the node is absent. */
export declare function getExploreNeighbors(graph: ExploreGraphResult, id: string): ExploreNeighbor[];
//# sourceMappingURL=graph.d.ts.map