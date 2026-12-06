/**
 * Pure (zero-I/O) cursor + merge helpers for the cross-source `recent` timeline.
 * Ordering mirrors SQLite `BINARY` collation exactly: `at DESC`, `id ASC`,
 * `sourceKind ASC` — never `localeCompare`, whose result depends on the system locale.
 */
export type RecentSourceKind = "vault" | "library";
export type RecentSortKey = {
    at: string;
    id: string;
    sourceKind: RecentSourceKind;
};
export type RecentCursorPayload = {
    v: 1;
    at: string;
    sourceKind: RecentSourceKind;
    id: string;
    /** Display-only offset continuation; never used for SQL filtering. */
    offset?: number;
};
export type ParsedRecentCursor = {
    kind: "none";
} | {
    kind: "legacy-offset";
    offset: number;
} | {
    kind: "keyset";
    cursor: RecentCursorPayload;
};
/** Total order over recent rows: `at` DESC, then `id` ASC, then `sourceKind` ASC. */
export declare function compareRecentKeys(a: RecentSortKey, b: RecentSortKey): number;
export declare function encodeRecentCursor(payload: RecentCursorPayload): string;
/** Decode a cursor string, accepting the legacy numeric offset form; throws on corruption. */
export declare function decodeRecentCursor(raw: string | undefined): ParsedRecentCursor;
/** Linear two-pointer merge of two already-sorted recent lists; returns the first `take`. */
export declare function mergeSortedRecent<T extends RecentSortKey>(left: readonly T[], right: readonly T[], take: number): T[];
//# sourceMappingURL=cursor.d.ts.map