import type { FtsMatchMode } from "../storage/fts-utils.js";
import type { Scorer, ScorerBackend } from "./scorer.js";
export type Sag2Candidate = {
    id: string;
    chunkId?: string;
    sourceKind: "vault" | "library";
    sourceId: string;
    title: string;
    heading: string;
    path: string;
    startLine: number;
    endLine: number;
    startByte?: number;
    endByte?: number;
    sourceHash?: string;
    sha256?: string;
    page?: number;
    sheet?: string;
    text: string;
    score: number;
    bm25Score: number;
    supersededBy?: string;
    via?: string;
    hopFound?: number;
    protected?: boolean;
    viaTerms?: string[];
};
export type FrontierPassage = {
    id: string;
    title: string;
    heading: string;
    passage: string;
    score: number;
};
export type ExpansionTerm = {
    term: string;
    score: number;
    idf: number;
    tf: number;
    isPhrase?: boolean;
};
export type ComputeExpansionTermsParams = {
    frontier: readonly FrontierPassage[];
    queryTerms: ReadonlySet<string>;
    totalChunks: number;
    dfLookup: (term: string) => Promise<number> | number;
    limit?: number;
};
export type Sag2HopTrace = {
    hop: number;
    candidateCount: number;
    protectedIds: string[];
    frontierIds: string[];
    expansionTerms: ExpansionTerm[];
    newCandidateIds: string[];
    titleFallbacks: Array<{
        phrase: string;
        matchedTitle: string;
    }>;
    backend: ScorerBackend;
    degraded: boolean;
    degradedReason?: string;
};
export type Sag2SearchTrace = {
    query: string;
    repairedQuery: string;
    repairedTerms: Array<{
        from: string;
        to: string;
    }>;
    hops: Sag2HopTrace[];
    backend: ScorerBackend;
    degraded: boolean;
    degradedReason?: string;
};
export type Sag2Params = {
    query: string;
    scorer: Scorer;
    searchFts: (input: {
        query: string;
        mode?: FtsMatchMode;
        limit: number;
    }) => Promise<Sag2Candidate[]>;
    lookupVocabulary?: (foldedTerm: string) => Promise<Array<{
        term: string;
        foldedTerm: string;
        df: number;
    }>>;
    dfLookup?: (term: string) => Promise<number> | number;
    totalChunks?: number | (() => Promise<number> | number);
    lookupCorpusTitles?: () => Promise<string[]> | string[];
    candidateK?: number;
    seedK?: number;
    expansionTermLimit?: number;
    maxHops?: number;
    topK?: number;
    diversify?: boolean;
    timeoutMs?: number;
    signal?: AbortSignal;
};
export type Sag2SearchResult = {
    hits: Sag2Candidate[];
    trace: Sag2SearchTrace;
    backend: ScorerBackend;
    degraded: boolean;
    degradedReason?: string;
};
/**
 * Split mixed Chinese/English passage text into sentences while protecting English
 * abbreviations and single-letter initials (e.g. `J. R. Smith`, `Dr. Lee`, `3.5 Hz`).
 */
export declare function splitProtectedSentences(text: string): string[];
/**
 * Compute SAG2 V10 sentence-aware expansion terms using:
 * `TermScore(t) = max_{p in frontier} [ (1 + ln tf_{p,t}) * IDF(t) * (1 + max_{s ni t} context(s)) * weight(p) ]`.
 */
export declare function computeExpansionTerms(params: ComputeExpansionTermsParams): Promise<ExpansionTerm[]>;
/**
 * Round-robin interleave ranked candidate lists across hops/terms, deduplicating
 * while preserving first-seen rank priority up to `limit`.
 */
export declare function interleaveCandidateLists<T>(lists: readonly (readonly T[])[], limit: number, getKey?: (item: T) => string): T[];
/**
 * Execute the complete SAG2 V10 multi-hop retrieval pipeline:
 * 1. Diacritic alias repair via `retrieval_vocabulary`;
 * 2. Hop 0 BM25 recall + top-5 `protected` lock + unified `Scorer`;
 * 3. Hop 1..`maxHops` sentence-aware `TermScore` expansion with multi-word proper-noun
 *    title fallback, parallel conditional BM25 + `interleaveCandidateLists`, and
 *    pool rescoring (`protected ∪ carried ∪ candidates`) with shared context;
 * 4. Optional diversification (`diversify: false` default) and multi-hop trace output.
 */
export declare function runSag2DeepSearch(params: Sag2Params): Promise<Sag2SearchResult>;
//# sourceMappingURL=sag2.d.ts.map