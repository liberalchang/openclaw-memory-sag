/**
 * Shared-term selection and snippet truncation for `sag_explore_evidence`.
 * Pure helpers only; storage access lives in `StorageHost` / `LibraryStorage`.
 */
import type { ExploreSharedTerm } from "./graph.js";
export declare const EVIDENCE_TEXT_MAX_CHARS = 1200;
export type ExploreTermWeight = {
    term: string;
    weight: number;
};
export type ExploreEvidenceSnippet = {
    chunkId: string;
    path: string;
    startLine: number;
    endLine: number;
    text: string;
};
export type EvidenceChunkLike = {
    chunkId: string;
    path: string;
    startLine: number;
    endLine: number;
    text: string;
};
/**
 * Intersect two summaries' terms and rank each shared term by the product of
 * its stored weights (`weight_a * weight_b DESC, term ASC`).
 */
export declare function sharedExploreTerms(from: ReadonlyArray<ExploreTermWeight>, to: ReadonlyArray<ExploreTermWeight>): ExploreSharedTerm[];
/**
 * Resolve the evidence term: an explicit `requested` term must be shared, while
 * omitting it picks the highest-contribution shared term. Returns `undefined`
 * only when no term is shared and none was requested.
 */
export declare function resolveEvidenceTerm(shared: ReadonlyArray<ExploreSharedTerm>, requested?: string): string | undefined;
/** Project one hydrated chunk to a citation-shaped snippet truncated to 1200 UTF-16 chars. */
export declare function evidenceSnippet(chunk: EvidenceChunkLike): ExploreEvidenceSnippet;
//# sourceMappingURL=evidence.d.ts.map