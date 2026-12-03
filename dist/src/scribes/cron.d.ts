/**
 * Five-field cron expressions (minute hour day-of-month month day-of-week)
 * evaluated in an IANA time zone. Supports *, numbers, ranges, lists and
 * steps; day-of-month and day-of-week combine with cron's OR rule when both
 * are restricted. Only the Knowledge maintenance schedule uses this.
 */
type Field = {
    values: Set<number>;
    any: boolean;
};
export type Cron = ReturnType<typeof parseCron>;
/** Parse and validate an expression and time zone; throws a readable error. */
export declare function parseCron(expr: string, timeZone: string): {
    expr: string;
    timeZone: string;
    minute: Field;
    hour: Field;
    dom: Field;
    month: Field;
    dow: Field;
};
/**
 * Cheap calendar check for a schedule that can never fire. Covers impossible
 * day/month pairs such as February 30 or April 31; when day-of-week is
 * restricted, cron's OR rule guarantees at least one weekday per month.
 */
export declare function isSchedulable(cron: Cron): boolean;
/**
 * First matching minute strictly after `afterMs`, as UTC ms. A wall-clock
 * minute repeated by a daylight-saving fall-back fires once (its first
 * occurrence); a skipped one does not fire. A day skip that lands after
 * local midnight steps back to that midnight.
 */
export declare function nextRun(cron: Cron, afterMs: number): number;
export {};
//# sourceMappingURL=cron.d.ts.map