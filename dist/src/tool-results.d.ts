import type { ContractOperationName, ContractOutput } from "./contract.js";
/**
 * Project full operation outputs to concise agent-friendly payloads (`leanToolResults`),
 * stripping verbose UI-only trace/byte/raw fields while preserving every contract-required
 * field, citations, anchor warnings, receipts and Scorer degradation notices.
 */
/**
 * Host JSON validation rejects \`undefined\` anywhere in a feature output, and hand-written
 * projectors keep regressing by writing optional keys unconditionally. Normalise once at the
 * boundary instead of relying on every projector to remember conditional spreads.
 */
export declare function stripUndefined<T>(value: T): T;
/** Final JSON-safe normalisation: drops undefined, bigint and prototypes the host rejects. */
export declare function toHostJson<T>(value: T): T;
export declare function projectLeanToolResult<K extends ContractOperationName>(operation: K, fullResult: ContractOutput<K>): ContractOutput<K>;
export declare const leanToolResults: {
    readonly project: typeof projectLeanToolResult;
};
//# sourceMappingURL=tool-results.d.ts.map