import type { ScribeQueueEntry, ScribeSkipReason } from "./scheduler.js";
import { type ScribeRun, type ScribeSnapshot } from "./state.js";
/** A run that errored, was skipped because it could not complete, or reported a business failure. */
export declare const runFailed: (run: ScribeRun) => boolean;
export declare const plural: (key: string, n: number) => string;
export declare function runsSummary(runs: ScribeRun[]): string;
/** The one-line result the detail shows, or the reported summary when saves cannot be counted. */
export declare function resultSummary(snapshot: ScribeSnapshot): string;
/** The page's words for why the scheduler skipped a request. */
export declare function queueSkipReasonText(reason: ScribeSkipReason | undefined): string;
/** One scheduler-history line: running, queued, skipped or a dispatch failure. */
export declare function queueEntryText(entry: ScribeQueueEntry): string;
/** The scheduler entries worth showing above the Gateway's run history. */
export declare const visibleQueueEntries: (entries: readonly ScribeQueueEntry[]) => ScribeQueueEntry[];
export declare function runText(run: ScribeRun): string;
//# sourceMappingURL=run-history.d.ts.map