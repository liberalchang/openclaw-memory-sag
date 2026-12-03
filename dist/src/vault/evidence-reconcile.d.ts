import { type LoadedRecord, type RecordMetadata, type VaultEvidence } from "./model.js";
/** Reviewed replacement of a current evidence set or an explicit representation migration. */
export type ReconcileEvidenceInput = {
    requestId: string;
    id: string;
    expectedRevision: number;
    expectedHash: string;
    expectedVaultId: string;
    expectedOntologyFingerprint: string;
    reason: string;
    dryRun: boolean;
    representation: "compact" | "expanded";
    evidence?: VaultEvidence[];
};
export type EvidencePreview = {
    state: "preview";
    id: string;
    revision: number;
    hash: string;
    beforeBytes: number;
    afterBytes: number;
    descriptors: number;
    beforeEvidence: number;
    afterEvidence: number;
    representation: "compact" | "expanded";
};
/** Evidence that supports annotations on the record itself, independent of its cited sources. */
export declare function annotationEvidence(metadata: RecordMetadata): VaultEvidence[];
/** Evidence descriptors that name a Vault artifact (Library citations carry no local descriptor). */
export declare function descriptorCount(evidence: readonly VaultEvidence[]): number;
/**
 * Build the metadata-only evidence revision: revision/updated_at plus the reviewed evidence set
 * (when supplied) and an `evidence_change` provenance block. Body, title, lifecycle, and every
 * other metadata field are preserved.
 */
export declare function buildEvidenceRevision(previous: LoadedRecord, input: ReconcileEvidenceInput, now?: string): {
    record: LoadedRecord;
    metadata: RecordMetadata;
};
//# sourceMappingURL=evidence-reconcile.d.ts.map