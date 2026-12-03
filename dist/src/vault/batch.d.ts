import { type LoadedRecord, type RecordEnvelope } from "./model.js";
/** Source identity shared by `sag_publish_batch` and `sag_source_check`. */
export type SourceIdentity = {
    provider: string;
    key: string;
    sha256: string;
};
export type SourceCheckInput = SourceIdentity;
export type SourceCheckOutput = {
    state: "missing" | "unchanged" | "changed";
    receipt: import("./storage.js").VaultReceipt | null;
    message: string;
};
export type BatchItemKind = "page" | "claim" | "relationship";
export type PublishBatchItem = {
    key: string;
    kind: BatchItemKind;
    input: Record<string, unknown>;
};
export type PublishBatchInput = {
    requestId: string;
    expectedVaultId: string;
    expectedOntologyFingerprint: string;
    source?: SourceIdentity;
    expectedPreviousRequestId?: string;
    items: PublishBatchItem[];
};
export type PublishBatchReportItem = {
    key: string;
    kind: BatchItemKind;
    id: string;
    revision: number;
    hash: string;
};
export type PublishBatchReport = {
    items: PublishBatchReportItem[];
    source?: {
        state: "missing" | "unchanged" | "changed";
        requestId: string;
    };
};
export type PublishBatchOutput = {
    ok: boolean;
    receipt: import("./storage.js").VaultReceipt;
    report: PublishBatchReport;
};
type BatchOntologyDefinition = {
    kind: "page" | "relationship";
    name: string;
    directory: string;
    from_types?: string[];
    to_types?: string[];
};
/** Strict shape validation for a batch before any storage work happens. */
export declare function validateBatchInput(input: PublishBatchInput): void;
/**
 * Pre-allocate one stable UUID per pure creation item. Page edits are rejected before
 * this point, so no item can reuse an existing record or another item's identity.
 */
export declare function assignBatchIds(items: readonly PublishBatchItem[], newId?: () => string): Map<string, string>;
/**
 * Clone an item payload, resolving typed ID fields and authored body wikilinks.
 * Prose, subject hints, fields, and retained evidence are never rewritten.
 */
export declare function resolveBatchRefs<T extends Record<string, unknown>>(kind: BatchItemKind, input: T, ids: ReadonlyMap<string, string>): Record<string, unknown>;
export type BatchPlanContext = {
    scope: RecordEnvelope["scope"];
    now: string;
    agentId: string;
    requestId: string;
    expectedVaultId: string;
    expectedOntologyFingerprint: string;
    ontology: {
        definitions: readonly BatchOntologyDefinition[];
    };
    existing: readonly LoadedRecord[];
    hubPercentile: number;
    defaultAttribution: string;
    resolvePath: (directory: string, title: string, id: string) => string;
};
export type BatchPlanItem = {
    key: string;
    kind: BatchItemKind;
    record: LoadedRecord;
    created: boolean;
};
export type BatchPlan = {
    /** Distinct records that need a file write, in input order. */
    records: LoadedRecord[];
    /** One entry per input item, including replayed duplicates of existing records. */
    items: BatchPlanItem[];
    artifacts: Record<string, string>;
};
/**
 * Build every batch record in memory against the scanned eligible set. Pages are built
 * first so any later claim or relationship may reference a page created in the same batch.
 * Claims dedupe exactly like `remember`: same kind, normalized text, and sorted entities
 * reuse an active claim (existing or planned) instead of inserting a duplicate.
 * No file or journal write happens here; callers publish the whole plan in one settlement.
 */
export declare function planBatchRecords(items: readonly PublishBatchItem[], ids: ReadonlyMap<string, string>, context: BatchPlanContext): BatchPlan;
export {};
//# sourceMappingURL=batch.d.ts.map