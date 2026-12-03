import { computeLifecycleImpact } from "./lifecycle.js";
import { type LifecycleState, type LoadedRecord, type VaultEvidence } from "./model.js";
/** Revision/hash fence accepted from a caller; hashes may be a 16+ hex prefix. */
export type RecordFence = {
    id: string;
    expectedRevision: number;
    expectedHash: string;
};
export type SupersedeInput = {
    requestId: string;
    expectedVaultId?: string;
    expectedOntologyFingerprint?: string;
    by: RecordFence;
    superseded: RecordFence[];
    undo?: boolean;
    reason: string;
};
export type MergeInput = {
    requestId: string;
    expectedVaultId?: string;
    expectedOntologyFingerprint?: string;
    survivor: RecordFence;
    absorbed: RecordFence;
    title?: string;
    body?: string;
    evidence?: VaultEvidence[];
    reason: string;
};
export type UnmergeInput = {
    requestId: string;
    expectedVaultId?: string;
    survivor: RecordFence;
    merged: RecordFence;
    reason: string;
};
export type RecallSet = {
    summary: string;
    triggers?: string[];
    importance?: "low" | "normal" | "high";
    projects?: string[];
};
export type RecallInput = {
    requestId: string;
    expectedVaultId?: string;
    id: string;
    expectedRevision: number;
    expectedHash: string;
    set?: RecallSet;
    clear?: true;
};
export type VerifyRecordExpectation = {
    id: string;
    expectedRevision?: number;
    expectedHash?: string;
    expectedLifecycle?: LifecycleState;
    expectedOwner?: string | null;
    expectedOccurredAt?: string | null;
    expectedSourcePage?: string | null;
    expectedFrom?: string | null;
    expectedTo?: string | null;
    expectedLabel?: string | null;
    expectedEntities?: string[];
    expectedDependencies?: string[];
};
export type VerifyInput = {
    requestId?: string;
    expectedVaultId?: string;
    records: VerifyRecordExpectation[];
    offset?: number;
    limit?: number;
    snapshot?: string;
};
export type VerifyOutput = {
    ok: true;
    action: "verify";
    checked: number;
    passed: number;
    failed: number;
    exceptions: Array<{
        id: string;
        issues: string[];
    }>;
    offset: number;
    nextOffset: number | null;
    snapshot: string;
};
export type LifecycleChange = {
    reason: string;
    requestId: string;
    actor: string;
    at: string;
};
/**
 * Lifecycle mutations persist their request id in `lifecycle_change` and `merged_from`,
 * whose stored patterns only accept a UUID; reject anything else before publishing.
 */
export declare function assertLifecycleRequestId(requestId: string | undefined): void;
/** True when `actual` starts with a 16-64 character lowercase hex prefix `expected`. */
export declare function hashPrefixMatches(actual: string, expected: string): boolean;
/** Resolve and check one exact record fence. */
export declare function assertRecordFence(records: readonly LoadedRecord[], fence: RecordFence, role: string, opts?: {
    kind?: LoadedRecord["kind"];
    lifecycle?: LifecycleState;
    requireActive?: boolean;
}): LoadedRecord;
export type SupersedePlan = {
    by: LoadedRecord;
    changes: Array<{
        before: LoadedRecord;
        after: LoadedRecord;
    }>;
    impact?: ReturnType<typeof computeLifecycleImpact>;
};
/**
 * Plan superseding 1-25 active claims by one existing claim, or undo a supersession this
 * tool performed. The superseding claim is never rewritten.
 */
export declare function planSupersede(records: LoadedRecord[], current: LoadedRecord[], input: SupersedeInput, actor: string): SupersedePlan;
export type MergePlan = {
    survivor: LoadedRecord;
    absorbed: LoadedRecord;
    aliases: string[];
    fieldConflicts: string[];
};
/**
 * Plan merging an absorbed page into a survivor of the same type. Bodies are never combined;
 * the survivor gains the absorbed page's names, tags, missing fields and evidence.
 */
export declare function planMerge(survivor: LoadedRecord, absorbed: LoadedRecord, input: {
    title?: string;
    body?: string;
    evidence?: VaultEvidence[];
}, change: LifecycleChange): MergePlan;
export type UnmergePlan = {
    survivor: LoadedRecord;
    absorbed: LoadedRecord;
    aliases: string[];
};
/** Plan restoring a merged page and removing only what the corresponding merge added. */
export declare function planUnmerge(survivor: LoadedRecord, merged: LoadedRecord, change: LifecycleChange): UnmergePlan;
/** Apply a revision-fenced recall metadata set or clear to one active record. */
export declare function applyRecall(previous: LoadedRecord, input: RecallInput, actor: string): LoadedRecord;
/**
 * Structural verification for at most 100 record expectations. Returns only failures, keyed
 * by record, with a stable snapshot and id-ordered pagination.
 */
export declare function verifyRecords(records: LoadedRecord[], eligible: readonly LoadedRecord[], input: VerifyInput): VerifyOutput;
//# sourceMappingURL=lifecycle-ops.d.ts.map