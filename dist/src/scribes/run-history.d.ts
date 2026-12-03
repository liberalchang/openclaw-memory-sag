import { type ScribeRun, type ScribeSnapshot } from "./state.js";
/** A run that errored, or was skipped because it could not complete. */
export declare const runFailed: (run: ScribeRun) => boolean;
export declare const plural: (key: string, n: number) => string;
export declare function runsSummary(runs: ScribeRun[]): string;
/** The one-line result the detail shows, or the reported summary when saves cannot be counted. */
export declare function resultSummary(snapshot: ScribeSnapshot): string;
export declare function runText(run: ScribeRun): string;
//# sourceMappingURL=run-history.d.ts.map