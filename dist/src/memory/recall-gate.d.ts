import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import type { RecallGatePolicy } from "../config/schema.js";
import type { FederatedSearchEngine } from "../retrieval/federated.js";
import type { Scorer, ScorerCandidate, ScorerResult } from "../retrieval/scorer.js";
import type { Stores } from "../stores/stores.js";
import { type HookLifecycle } from "./hook-lifecycle.js";
export type RecallGateCandidate = {
    id: string;
    label: string;
    path?: string;
    text: string;
    sourceKind?: "vault" | "library";
    bm25Score?: number;
};
export type EvaluateRecallGateParams = {
    policy: RecallGatePolicy;
    message: string;
    allowLibrary?: boolean;
    shortlistVaultPages: (query: string, limit: number) => Promise<RecallGateCandidate[]>;
    shortlistLibraryChunks?: (query: string, limit: number) => Promise<RecallGateCandidate[]>;
    scoreFn: (input: {
        question: string;
        candidates: ScorerCandidate[];
        timeoutMs: number;
        signal: AbortSignal;
    }) => Promise<ScorerResult>;
    logger?: {
        debug?: (msg: string, ...args: unknown[]) => void;
    };
};
export type RecallGateOutcome = {
    mode: RecallGatePolicy["mode"];
    injectedText?: string;
    degraded: boolean;
    degradedReason?: string;
    candidates: Array<{
        id: string;
        label: string;
        score: number;
        tier: "high" | "medium" | "skip";
    }>;
};
/**
 * Evaluate a single conversation turn through the bounded single-hop Recall Gate:
 * - Never triggers multi-hop search
 * - Respects `includeLibrary` (default `false`) and caller `allowLibrary`
 * - Enforces `timeoutMs` and degrades silently on timeout or scorer failure
 */
export declare function evaluateRecallGateTurn(params: EvaluateRecallGateParams): Promise<RecallGateOutcome>;
/**
 * Register Hook #2 (`before_prompt_build`) for optional per-turn Recall Gate (`off` by default,
 * `includeLibrary: false` by default, single-turn `fast` BM25 + `Scorer`, never multi-hop).
 */
export declare function registerRecallGateHook(api: OpenClawPluginApi, storesOrGetter: Stores | (() => Stores), federatedOrGetter: FederatedSearchEngine | (() => FederatedSearchEngine), scorerOrGetter: Scorer | (() => Scorer), life?: HookLifecycle): void;
//# sourceMappingURL=recall-gate.d.ts.map