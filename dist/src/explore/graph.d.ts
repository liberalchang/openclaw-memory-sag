/**
 * Pure-local Explore association graph over Top-64 weighted summaries.
 *
 * Computes document vectors with `w = weight * idf`, L2-normalises them, builds
 * an inverted index truncated to the strongest 101 postings per term, then
 * derives undirected cosine edges while keeping only each node's Top-5 edges.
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
};
export declare const EXPLORE_MAX_NEIGHBORS = 5;
export declare const EXPLORE_MAX_TERMS = 16;
export declare const EXPLORE_POSTING_LIMIT = 101;
export declare const EXPLORE_CANDIDATE_LIMIT = 100;
export declare const EXPLORE_DEFAULT_MIN_SCORE = 0.05;
/**
 * Build the Explore graph. Input order is irrelevant: nodes are returned sorted
 * by `degree DESC, id ASC` and edges are de-duplicated by undirected id pair.
 */
export declare function buildExploreGraph(inputs: ReadonlyArray<ExploreNodeInput>, options?: BuildExploreGraphOptions): ExploreGraphResult;
/** Return the Top-5 neighbours for one node, or `[]` when the node is absent. */
export declare function getExploreNeighbors(graph: ExploreGraphResult, id: string): ExploreNeighbor[];
//# sourceMappingURL=graph.d.ts.map