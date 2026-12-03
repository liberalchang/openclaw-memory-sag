import { mergeEvidence } from "./structured-ops.js";
import { EvidenceChangeSchema, RecordMetadataSchema, parseMarkdownRecord, updateFrontmatterYaml, } from "./model.js";
import { Check } from "typebox/value";
/** Evidence that supports annotations on the record itself, independent of its cited sources. */
export function annotationEvidence(metadata) {
    const evidence = [];
    for (const candidate of metadata.identity?.candidates ?? []) {
        evidence.push(...candidate.evidence);
    }
    if (metadata.attribution_confidence) {
        evidence.push(...metadata.attribution_confidence.evidence);
    }
    for (const link of metadata.continuity ?? []) {
        evidence.push(...link.evidence);
    }
    return evidence;
}
/** Evidence descriptors that name a Vault artifact (Library citations carry no local descriptor). */
export function descriptorCount(evidence) {
    return evidence.filter((citation) => (citation.sourceKind ?? citation.source_kind ?? "vault") !== "library").length;
}
/**
 * Build the metadata-only evidence revision: revision/updated_at plus the reviewed evidence set
 * (when supplied) and an `evidence_change` provenance block. Body, title, lifecycle, and every
 * other metadata field are preserved.
 */
export function buildEvidenceRevision(previous, input, now = new Date().toISOString()) {
    const metadata = {
        ...previous.metadata,
        revision: previous.revision + 1,
        updated_at: now,
    };
    // Annotation support remains even when the caller replaces current page associations.
    if (input.evidence !== undefined) {
        metadata.evidence = mergeEvidence(input.evidence, annotationEvidence(metadata));
    }
    const change = {
        reason: input.reason,
        request_id: input.requestId,
        at: now,
        representation: input.representation,
    };
    metadata.evidence_change = change;
    const raw = updateFrontmatterYaml(previous.raw, {
        revision: metadata.revision,
        updated_at: metadata.updated_at,
        ...(input.evidence !== undefined ? { evidence: metadata.evidence ?? [] } : {}),
        evidence_change: change,
    }, [], previous.body);
    if (!Check(EvidenceChangeSchema, change) || !Check(RecordMetadataSchema, metadata)) {
        throw new Error("Evidence reconciliation metadata is invalid.");
    }
    return { record: parseMarkdownRecord(raw, previous.path), metadata };
}
//# sourceMappingURL=evidence-reconcile.js.map