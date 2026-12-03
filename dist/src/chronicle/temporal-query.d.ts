import { type LoadedRecord } from "../vault/model.js";
export type TimeField = "occurred_at" | "recorded_at" | "updated_at" | "due_at";
export type TimeFilter = {
    timeField?: TimeField;
    since?: string;
    until?: string;
};
/** Accept storage timestamp fractions without relaxing authored occurrence-date validation. */
export declare function validTemporalDate(value: string): boolean;
/** Compare identical precision: calendar dates or equivalent timezone-bearing instants. */
export declare function sameTemporalDate(a: string | undefined, b: string | undefined): boolean;
/** Query-only interval: date-only values retain their original precision. */
export declare function dateInterval(value: string): {
    start: number;
    end: number;
};
/** Inclusive range; a date-only upper bound includes that entire UTC calendar day. */
export declare function timeBounds(input: TimeFilter): {
    start: number | null;
    end: number | null;
};
/** Read an authored date, never substituting ingestion time for unknown occurrence. */
export declare function recordDate(record: LoadedRecord, field: TimeField): string | undefined;
/** Apply the same precision-aware interval semantics to search and inventory. */
export declare function temporalPredicate(input: TimeFilter): (record: LoadedRecord) => boolean;
/** Source dates remain calendar dates; timestamp days use the requested IANA zone. */
export declare function calendarDay(value: string, timezone?: string): string;
/** Calendar arithmetic independent of the machine's timezone and DST. */
export declare function shiftDay(day: string, days: number): string;
//# sourceMappingURL=temporal-query.d.ts.map