import type { DecisionRuntimeV2 } from "openclaw/plugin-sdk/decisions";
import { type PinnedFetchInit } from "../client/pinned-fetch.js";
import type { ScoringConfig, ScoringProvider } from "../config/schema.js";
export type ScorerBackend = "host-decisions" | "rerank-http" | "jev-http" | "bm25-only";
export type ScorerCandidate = {
    id: string;
    title: string;
    heading: string;
    passage: string;
    bm25Score?: number;
    sourceKind?: "vault" | "library";
};
export type ScorerRequest = {
    question: string;
    candidates: readonly ScorerCandidate[];
    contextPassages?: readonly string[];
    frontierTerms?: readonly string[];
    hop?: number;
    /** Optional per-call timeout override (e.g. 1500ms for Recall Gate vs 15000ms for Deep Search). */
    timeoutMs?: number;
    /** Optional per-call abort signal for caller isolation. */
    signal?: AbortSignal;
};
export type ScorerResult = {
    scores: Map<string, number>;
    backend: ScorerBackend;
    degraded: boolean;
    degradedReason?: string;
};
export interface Scorer {
    readonly backend: ScorerBackend;
    score(request: ScorerRequest): Promise<ScorerResult>;
}
export type ScorerFetch = (input: string | URL, init: PinnedFetchInit) => Promise<Response>;
/**
 * Create the unified `Scorer` implementing `auto` routing (`scoring.baseUrl` >
 * `host-decisions` > `bm25-only`), HTTP 400/413/422 binary split retry, host concurrency
 * (`<= 4`) & timeout (`<= 30s`) caps, per-call `timeoutMs`/`signal` isolation, and
 * zero-throw `bm25-only` degradation.
 */
export declare function createScorer(cfg: Partial<ScoringConfig> & {
    provider?: ScoringProvider;
}, hostDecisions?: DecisionRuntimeV2, fetchImpl?: ScorerFetch): Scorer;
//# sourceMappingURL=scorer.d.ts.map