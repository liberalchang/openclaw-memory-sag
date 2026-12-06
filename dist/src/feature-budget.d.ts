/** Host `host-hook-json` hard limits; a read-only mirror so we never emit past them. */
export declare const HOST_JSON_LIMITS: {
    readonly maxDepth: 32;
    readonly maxNodes: 4096;
    readonly maxObjectKeys: 512;
    readonly maxStringLength: 65536;
    readonly maxSerializedBytes: 262144;
};
/** Runtime head-room below the host limits for outer wrappers and future fields. */
export declare const SAFE_OUTPUT_BUDGET: {
    readonly maxJsonNodes: 3800;
    readonly maxSerializedBytes: number;
    readonly chronicleMaxBytes: number;
};
/** Single source of truth for the bounded output of every feature surface. */
export declare const FEATURE_BUDGET: {
    readonly maxVisualRows: 200;
    readonly maxExploreNodes: 200;
    readonly maxExploreExpandNodes: 80;
    readonly maxExploreExpandDepth: 2;
    readonly maxExploreEdges: 300;
    readonly exploreLodThreshold: 64;
    readonly maxExploreEgoNodes: 30;
    readonly maxExploreEgoEdges: 60;
    readonly maxExploreCoarseEdgeTerms: 2;
    readonly maxExploreExpandEdgeTerms: 4;
    readonly maxExploreNeighborTerms: 16;
    readonly maxExploreSharedClaims: 30;
    readonly titleMaxChars: 120;
    readonly excerptMaxChars: 240;
    readonly anchorQuoteMaxChars: 240;
    readonly hintMaxChars: 300;
    readonly maxListTagsPerRow: 12;
    readonly maxListAliasesPerRow: 8;
    readonly maxListAnchorWarningsPerRow: 5;
    readonly maxListIssues: 20;
    readonly maxTimelineEntitiesPerRow: 20;
    readonly defaultRecordsLimit: 50;
    readonly defaultRecentLimit: 50;
    readonly defaultTimelineLimit: 20;
    readonly maxTimelineLimit: 100;
};
export type HostJsonLimits = {
    maxDepth: number;
    maxNodes: number;
    maxObjectKeys: number;
    maxStringLength: number;
    maxSerializedBytes: number;
};
export type PluginJsonInspection = {
    ok: boolean;
    reason?: string;
    nodes: number;
    maxDepth: number;
    maxObjectKeys: number;
    maxStringLength: number;
    serializedBytes: number;
    topPaths?: Array<{
        path: string;
        nodes: number;
    }>;
};
/** Truncate a display title without splitting a UTF-16 surrogate pair. */
export declare function truncateTitle(text: string): string;
/** Trim and truncate a preview/excerpt to the shared 240-character budget. */
export declare function truncateExcerpt(text: string): string;
/**
 * Walk a value with the host's bounded-JSON rules: depth, node count, object keys,
 * string length, serialized bytes, plain-object prototypes, cycles, and non-finite
 * numbers. `text` returns the observed maxima so callers can budget before emitting.
 */
export declare function inspectPluginJsonValue(value: unknown, limits?: Partial<HostJsonLimits>): PluginJsonInspection;
/** Whether `value` satisfies the host's bounded-JSON contract. */
export declare function isPluginJsonValue(value: unknown, limits?: Partial<HostJsonLimits>): boolean;
export type AdmitRowsBudget = {
    maxNodes?: number;
    maxBytes?: number;
};
export type AdmitRowsResult<TRow, TPayload> = {
    admitted: TRow[];
    payload: TPayload;
    cappedByBudget: boolean;
};
/**
 * Admit the longest prefix of `rows` whose assembled payload fits the JSON budget.
 * A full page costs one inspection; a full page that overflows is narrowed with a
 * binary search over the prefix length, never a quadratic re-serialize loop.
 */
export declare function admitRowsWithinBudget<TRow, TPayload>(rows: readonly TRow[], buildPayload: (admitted: TRow[]) => TPayload, budget?: AdmitRowsBudget): AdmitRowsResult<TRow, TPayload>;
//# sourceMappingURL=feature-budget.d.ts.map