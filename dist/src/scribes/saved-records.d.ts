/**
 * What one scribe run saved, for the Scribes page.
 *
 * The primary projection reads the run's `session_activity` rows through the plugin's own
 * `session_activity` operation (an existing `plugins.sessionAction` RPC). A host that cannot
 * answer it (older Gateway, closed session, operator scope) leaves the count unknown; when the
 * page captured the store's record total before dispatch, the record-total difference is then
 * reported as an "at least" count instead.
 */
import type { ScribeReader } from "./state.js";
/** A saved-record count the Scribes page can show. */
export type SavedRecords = {
    count: number;
    kind: "claims" | "records";
    /** True for a lower bound (a before/after total difference), false for an exact count. */
    morePossible: boolean;
};
/** What a count needs: the run's activity session/window, and the optional fallback total. */
export type SavedRecordsInput = {
    agentId?: string;
    /** The session the run executed in; activity rows from that session belong to the run. */
    activitySessionKey?: string;
    /** The run's start and end, for sessions that carry more than one run. */
    activitySinceMs?: number;
    activityUntilMs?: number;
    /** The store's record total read just before the run was dispatched. */
    recordTotalBefore?: number;
    /** The total read when the run completed; when absent, the current total is read instead. */
    recordTotalAfter?: number;
};
/**
 * Count the records newly saved by the write rows in a run's activity window. Rows for other
 * actions (lane checks, recalls, edits, withdrawals) are not saves. A `session_activity` row
 * without record IDs (an older plugin version) is counted as unknown for that row: the caller
 * then falls back to the record-total difference rather than claiming an exact count.
 */
export declare function countSavedActivity(activities: readonly unknown[], window?: {
    sinceMs?: number;
    untilMs?: number;
}): {
    count: number;
    complete: boolean;
};
/** Count one run's saves from `session_activity`; throws when the host cannot answer. */
export declare function countRunSaves(host: ScribeReader, input: SavedRecordsInput & {
    activitySessionKey: string;
}): Promise<SavedRecords | undefined>;
/** Read the store's total record count; undefined when the host cannot answer. */
export declare function readRecordTotal(host: ScribeReader, agentId?: string): Promise<number | undefined>;
/**
 * The run's saved-record count: the exact `session_activity` projection when it answers, else
 * the record-total difference since dispatch (reported as an "at least" count).
 */
export declare function resolveSavedRecords(host: ScribeReader, input: SavedRecordsInput): Promise<SavedRecords | undefined>;
//# sourceMappingURL=saved-records.d.ts.map