import { type LoadedRecord, type RecordMetadata, type VaultEvidence } from "./model.js";
/** camelCase `sag_create_claim` payload mapped onto one `remember` item. */
export type CreateClaimToolInput = {
    requestId: string;
    expectedVaultId?: string;
    expectedOntologyFingerprint: string;
    attribution?: string;
    claim: {
        kind: "fact" | "preference" | "decision" | "commitment" | "event" | "belief";
        text: string;
        entities?: string[];
        origin?: "source" | "user_belief" | "agent_inference";
        subject?: string;
        about?: string;
        inferSubject?: boolean;
        occurredAt?: string;
        dueAt?: string;
        validFrom?: string;
        validUntil?: string;
        expiresAt?: string;
        owner?: string;
        attribution?: string;
        evidence?: VaultEvidence[];
        dependencies?: string[];
    };
};
export type RememberInputLike = {
    requestId: string;
    expectedVaultId?: string;
    expectedOntologyFingerprint?: string;
    attribution?: string;
    items: Array<{
        kind: CreateClaimToolInput["claim"]["kind"];
        text: string;
        entities?: string[];
        subject?: string;
        about?: string;
        infer_subject?: boolean;
        origin?: CreateClaimToolInput["claim"]["origin"];
        occurred_at?: string;
        due_at?: string;
        valid_from?: string;
        valid_until?: string;
        expires_at?: string;
        owner?: string;
        attribution?: string;
        evidence?: VaultEvidence[];
        dependencies?: string[];
    }>;
};
/** Map the agent-facing claim shape to the existing single-item `remember` payload. */
export declare function toRememberInput(input: CreateClaimToolInput): RememberInputLike;
/** Stable merge identity for retained evidence: path, hash, and range (quote excluded). */
export declare function evidenceKey(evidence: VaultEvidence): string;
/** Append retained evidence while dropping exact duplicates (path/hash/range). */
export declare function mergeEvidence(existing: readonly VaultEvidence[], additions: readonly VaultEvidence[]): VaultEvidence[];
/** Add/remove aliases case-insensitively, preserving the original spelling of survivors. */
export declare function applyAliasChanges(existing: readonly string[], changes: {
    add?: readonly string[];
    remove?: readonly string[];
}): string[];
/** True when an alias carries a typed identity key such as `email:<address>`. */
export declare function isIdentityAlias(alias: string): boolean;
export type AnnotationChanges = {
    annotations?: Partial<Pick<RecordMetadata, "record_class" | "source_page" | "source_event" | "identity" | "attribution_confidence" | "continuity">>;
    entities?: string[];
    addEvidence?: VaultEvidence[];
    aliases?: {
        add?: string[];
        remove?: string[];
    };
};
/**
 * Build a metadata-only revision: revision/updated_at plus the supplied annotation, entity,
 * evidence, and alias changes. Body, title, and lifecycle are never rewritten.
 */
export declare function buildAnnotationRevision(previous: LoadedRecord, changes: AnnotationChanges, now?: string): {
    record: LoadedRecord;
    raw: string;
};
/** True when the requested annotation change would alter at least one stored field. */
export declare function hasEffectiveAnnotationChanges(previous: LoadedRecord, changes: AnnotationChanges): boolean;
export type RelinkOutcome = "linked" | "ambiguous" | "no_subject";
export type RelinkTier = "page" | "hint" | "mention";
export type RelinkPlan = {
    record: LoadedRecord;
    outcome: RelinkOutcome;
    tier?: RelinkTier;
    subject?: LoadedRecord;
    reason?: string;
};
/**
 * Decide one unlinked claim's subject with zero model calls, in priority order:
 * its recorded source page, the one active page its `subject_hint` names, then the
 * one entity page its body names with no competing entity.
 */
export declare function planRelink(record: LoadedRecord, activePages: readonly LoadedRecord[], entityPages: readonly LoadedRecord[]): RelinkPlan;
/** Stable request ID per claim revision + subject, so an interrupted relink replays its publish. */
export declare function relinkRequestId(record: Pick<LoadedRecord, "id" | "revision">, subjectId: string): string;
//# sourceMappingURL=structured-ops.d.ts.map