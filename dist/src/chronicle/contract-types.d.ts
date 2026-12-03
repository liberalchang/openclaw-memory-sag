import type { TimeField } from "./temporal-query.js";
export type Eligibility = "current" | "include_inactive";
/** Core query shape shared by `sag_timeline`, `sag_chronicle_day`, and `sag_chronicle_since`. */
export type TimelineQueryInput = {
    timeField?: TimeField;
    since?: string;
    until?: string;
    entity?: string;
    kind?: string;
    eligibility?: Eligibility;
    includeSources?: boolean;
    offset?: number;
    limit?: number;
    snapshot?: string;
    order?: "asc" | "desc";
};
/** Day/week selector carried alongside a `TimelineQueryInput`. */
export type DayQueryInput = {
    date: string;
    week?: boolean;
    timezone?: string;
};
/** `sag_chronicle_last_seen` input. */
export type LastSeenQueryInput = {
    entity: string;
    occurredOnOrBefore?: string;
    eligibility?: Eligibility;
    includeSources?: boolean;
};
/** Compact reference to a record that the caller is authorized to see. */
export type TemporalReference = {
    id: string;
    title: string;
    path: string;
    kind: string;
    type: string;
    revision: number;
    hash: string;
    lifecycle: string;
    supersededBy?: string;
    expiresAt?: string;
};
export type ChronicleItem = {
    record: TemporalReference;
    date: string;
    dateField: TimeField;
    precision: "day" | "instant";
    summary: string;
    entities: string[];
    sourcePage?: string;
    evidenceCount: number;
};
export type ChronicleFreshness = {
    state: "fresh";
    checkedAt: string;
};
export type ChronicleCoverage = {
    complete: boolean;
    message: string;
};
export type ChronicleOutput = {
    items: ChronicleItem[];
    total: number;
    offset: number;
    nextOffset: number | null;
    snapshot: string;
    freshness: ChronicleFreshness;
    sources?: TemporalReference[];
    coverage: ChronicleCoverage;
};
export type LastSeenOutput = {
    entity: string;
    selection: {
        timeField: "occurred_at";
        onOrBefore: string;
        eligibility: Eligibility;
    };
    last: ChronicleItem | null;
    message: string;
    snapshot: string;
    freshness: ChronicleFreshness;
    sources?: TemporalReference[];
};
/** Minimal scan projection accepted by the chronicle query core. */
export type ChronicleScanData = {
    records: ReadonlyArray<import("../vault/model.js").LoadedRecord>;
    issues: ReadonlyArray<{
        path: string;
        code: string;
        message: string;
    }>;
    checkedAt?: string;
};
//# sourceMappingURL=contract-types.d.ts.map