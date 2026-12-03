import type { ContractOperationName, ContractOutput } from "./contract.js";
/**
 * Project full operation outputs to concise agent-friendly payloads (`leanToolResults`),
 * stripping verbose UI-only trace/byte/raw fields while preserving citations, anchor warnings,
 * and Scorer degradation notices.
 */
export declare function projectLeanToolResult<K extends ContractOperationName>(operation: K, fullResult: ContractOutput<K>): unknown;
export declare const leanToolResults: {
    readonly project: typeof projectLeanToolResult;
};
//# sourceMappingURL=tool-results.d.ts.map