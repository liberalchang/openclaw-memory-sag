import { Type, type Static, type TSchema } from "typebox";
/** Canonical YAML frontmatter format identifier for Memory SAG Vault records. */
export declare const RECORD_FORMAT: "memory-sag-record-v1";
/** Maximum UTF-8 byte size for a single Markdown Vault record. */
export declare const RECORD_MAX_BYTES = 5000000;
/** Maximum UTF-8 byte size for auxiliary YAML/JSON files inside a Vault partition. */
export declare const AUXILIARY_MAX_BYTES = 65536;
export declare const CLAIM_KINDS: readonly ["fact", "preference", "decision", "commitment", "event", "belief"];
export declare const ASSERTION_ORIGINS: readonly ["source", "user_belief", "agent_inference"];
export declare const LIFECYCLE_STATES: readonly ["active", "superseded", "withdrawn", "merged"];
export type RecordKind = "page" | "claim" | "relationship";
export type ClaimKind = (typeof CLAIM_KINDS)[number];
export type AssertionOrigin = (typeof ASSERTION_ORIGINS)[number];
export type LifecycleState = (typeof LIFECYCLE_STATES)[number];
export declare const NameSchema: Type.TString;
export declare const RecordIdSchema: Type.TString;
export declare const TextSchema: (max?: number) => Type.TString;
export declare const StringsSchema: Type.TArray<Type.TString>;
export declare const TimestampSchema: Type.TString;
export declare const SourceDateSchema: Type.TString;
export declare const VaultScopeSchema: Type.TUnion<[Type.TObject<{
    visibility: Type.TLiteral<"private">;
}>, Type.TObject<{
    visibility: Type.TLiteral<"conversation">;
    sessionId: Type.TString;
}>]>;
export type VaultScope = Static<typeof VaultScopeSchema>;
/** Evidence citation attached to a Vault record (local Vault artifact or shared Library file). */
export declare const VaultEvidenceSchema: Type.TObject<{
    sourceKind: Type.TOptional<Type.TUnion<[Type.TLiteral<"vault">, Type.TLiteral<"library">]>>;
    source_kind: Type.TOptional<Type.TUnion<[Type.TLiteral<"vault">, Type.TLiteral<"library">]>>;
    fileId: Type.TOptional<Type.TString>;
    file_id: Type.TOptional<Type.TString>;
    source: Type.TOptional<Type.TString>;
    path: Type.TString;
    sha256: Type.TString;
    start_line: Type.TOptional<Type.TInteger>;
    end_line: Type.TOptional<Type.TInteger>;
    startLine: Type.TOptional<Type.TInteger>;
    endLine: Type.TOptional<Type.TInteger>;
    start_byte: Type.TOptional<Type.TInteger>;
    end_byte: Type.TOptional<Type.TInteger>;
    startByte: Type.TOptional<Type.TInteger>;
    endByte: Type.TOptional<Type.TInteger>;
    filename: Type.TOptional<Type.TString>;
    mediaType: Type.TOptional<Type.TString>;
    size: Type.TOptional<Type.TInteger>;
    attribution: Type.TOptional<Type.TString>;
    quote: Type.TOptional<Type.TString>;
}>;
export type VaultEvidence = Static<typeof VaultEvidenceSchema>;
export declare const RecordAnnotationsSchema: Type.TObject<{
    record_class: Type.TOptional<Type.TUnion<[Type.TLiteral<"production">, Type.TLiteral<"fixture">]>>;
    source_page: Type.TOptional<Type.TString>;
    source_event: Type.TOptional<Type.TBoolean>;
    identity: Type.TOptional<Type.TObject<{
        status: Type.TUnion<[Type.TLiteral<"partial">, Type.TLiteral<"resolved">]>;
        context: Type.TString;
        candidates: Type.TOptional<Type.TArray<Type.TObject<{
            basis: Type.TString;
            evidence: Type.TArray<Type.TObject<{
                sourceKind: Type.TOptional<Type.TUnion<[Type.TLiteral<"vault">, Type.TLiteral<"library">]>>;
                source_kind: Type.TOptional<Type.TUnion<[Type.TLiteral<"vault">, Type.TLiteral<"library">]>>;
                fileId: Type.TOptional<Type.TString>;
                file_id: Type.TOptional<Type.TString>;
                source: Type.TOptional<Type.TString>;
                path: Type.TString;
                sha256: Type.TString;
                start_line: Type.TOptional<Type.TInteger>;
                end_line: Type.TOptional<Type.TInteger>;
                startLine: Type.TOptional<Type.TInteger>;
                endLine: Type.TOptional<Type.TInteger>;
                start_byte: Type.TOptional<Type.TInteger>;
                end_byte: Type.TOptional<Type.TInteger>;
                startByte: Type.TOptional<Type.TInteger>;
                endByte: Type.TOptional<Type.TInteger>;
                filename: Type.TOptional<Type.TString>;
                mediaType: Type.TOptional<Type.TString>;
                size: Type.TOptional<Type.TInteger>;
                attribution: Type.TOptional<Type.TString>;
                quote: Type.TOptional<Type.TString>;
            }>>;
            id: Type.TString;
        }>>>;
    }>>;
    attribution_confidence: Type.TOptional<Type.TObject<{
        basis: Type.TString;
        evidence: Type.TArray<Type.TObject<{
            sourceKind: Type.TOptional<Type.TUnion<[Type.TLiteral<"vault">, Type.TLiteral<"library">]>>;
            source_kind: Type.TOptional<Type.TUnion<[Type.TLiteral<"vault">, Type.TLiteral<"library">]>>;
            fileId: Type.TOptional<Type.TString>;
            file_id: Type.TOptional<Type.TString>;
            source: Type.TOptional<Type.TString>;
            path: Type.TString;
            sha256: Type.TString;
            start_line: Type.TOptional<Type.TInteger>;
            end_line: Type.TOptional<Type.TInteger>;
            startLine: Type.TOptional<Type.TInteger>;
            endLine: Type.TOptional<Type.TInteger>;
            start_byte: Type.TOptional<Type.TInteger>;
            end_byte: Type.TOptional<Type.TInteger>;
            startByte: Type.TOptional<Type.TInteger>;
            endByte: Type.TOptional<Type.TInteger>;
            filename: Type.TOptional<Type.TString>;
            mediaType: Type.TOptional<Type.TString>;
            size: Type.TOptional<Type.TInteger>;
            attribution: Type.TOptional<Type.TString>;
            quote: Type.TOptional<Type.TString>;
        }>>;
        level: Type.TUnion<[Type.TLiteral<"high">, Type.TLiteral<"medium">, Type.TLiteral<"low">]>;
    }>>;
    continuity: Type.TOptional<Type.TArray<Type.TObject<{
        basis: Type.TString;
        evidence: Type.TArray<Type.TObject<{
            sourceKind: Type.TOptional<Type.TUnion<[Type.TLiteral<"vault">, Type.TLiteral<"library">]>>;
            source_kind: Type.TOptional<Type.TUnion<[Type.TLiteral<"vault">, Type.TLiteral<"library">]>>;
            fileId: Type.TOptional<Type.TString>;
            file_id: Type.TOptional<Type.TString>;
            source: Type.TOptional<Type.TString>;
            path: Type.TString;
            sha256: Type.TString;
            start_line: Type.TOptional<Type.TInteger>;
            end_line: Type.TOptional<Type.TInteger>;
            startLine: Type.TOptional<Type.TInteger>;
            endLine: Type.TOptional<Type.TInteger>;
            start_byte: Type.TOptional<Type.TInteger>;
            end_byte: Type.TOptional<Type.TInteger>;
            startByte: Type.TOptional<Type.TInteger>;
            endByte: Type.TOptional<Type.TInteger>;
            filename: Type.TOptional<Type.TString>;
            mediaType: Type.TOptional<Type.TString>;
            size: Type.TOptional<Type.TInteger>;
            attribution: Type.TOptional<Type.TString>;
            quote: Type.TOptional<Type.TString>;
        }>>;
        id: Type.TString;
        relation: Type.TUnion<[Type.TLiteral<"reaffirms">, Type.TLiteral<"updates">, Type.TLiteral<"contradicts">]>;
    }>>>;
}>;
/** Explicit, strict provenance for an evidence-set or representation revision. */
export declare const EvidenceChangeSchema: Type.TObject<{
    reason: Type.TString;
    request_id: Type.TString;
    at: Type.TString;
    representation: Type.TUnion<[Type.TLiteral<"compact">, Type.TLiteral<"expanded">]>;
}>;
export type EvidenceChange = Static<typeof EvidenceChangeSchema>;
export declare const MergedFromSchema: Type.TObject<{
    id: Type.TString;
    request_id: Type.TString;
    at: Type.TString;
    added: Type.TObject<{
        aliases: Type.TArray<Type.TString>;
        tags: Type.TArray<Type.TString>;
        fields: Type.TArray<Type.TString>;
        evidence: Type.TArray<Type.TObject<{
            path: Type.TString;
            sha256: Type.TString;
            start_line: Type.TOptional<Type.TInteger>;
            end_line: Type.TOptional<Type.TInteger>;
        }>>;
    }>;
}>;
export type MergedFrom = Static<typeof MergedFromSchema>;
/** Recall metadata refreshed by an explicit, revision-fenced lifecycle action. */
export declare const VaultRecallSchema: Type.TObject<{
    summary: Type.TString;
    triggers: Type.TOptional<Type.TArray<Type.TString>>;
    importance: Type.TOptional<Type.TUnion<[Type.TLiteral<"low">, Type.TLiteral<"normal">, Type.TLiteral<"high">]>>;
    projects: Type.TOptional<Type.TArray<Type.TString>>;
    approved_at: Type.TString;
    approved_by: Type.TString;
}>;
export type VaultRecall = Static<typeof VaultRecallSchema>;
export declare const RecordMetadataSchema: Type.TObject<{
    format: Type.TLiteral<"memory-sag-record-v1">;
    id: Type.TString;
    revision: Type.TInteger;
    kind: Type.TUnion<[Type.TLiteral<"page">, Type.TLiteral<"claim">, Type.TLiteral<"relationship">]>;
    title: Type.TString;
    scope: Type.TUnion<[Type.TObject<{
        visibility: Type.TLiteral<"private">;
    }>, Type.TObject<{
        visibility: Type.TLiteral<"conversation">;
        sessionId: Type.TString;
    }>]>;
    recorded_at: Type.TString;
    updated_at: Type.TString;
    lifecycle: Type.TUnion<[Type.TLiteral<"active">, Type.TLiteral<"superseded">, Type.TLiteral<"withdrawn">, Type.TLiteral<"merged">]>;
    supersedes: Type.TOptional<Type.TString>;
    superseded_by: Type.TOptional<Type.TString>;
    merged_into: Type.TOptional<Type.TString>;
    merged_from: Type.TOptional<Type.TArray<Type.TObject<{
        id: Type.TString;
        request_id: Type.TString;
        at: Type.TString;
        added: Type.TObject<{
            aliases: Type.TArray<Type.TString>;
            tags: Type.TArray<Type.TString>;
            fields: Type.TArray<Type.TString>;
            evidence: Type.TArray<Type.TObject<{
                path: Type.TString;
                sha256: Type.TString;
                start_line: Type.TOptional<Type.TInteger>;
                end_line: Type.TOptional<Type.TInteger>;
            }>>;
        }>;
    }>>>;
    lifecycle_change: Type.TOptional<Type.TObject<{
        reason: Type.TString;
        at: Type.TString;
        actor: Type.TString;
        request_id: Type.TString;
    }>>;
    aliases: Type.TOptional<Type.TArray<Type.TString>>;
    tags: Type.TOptional<Type.TArray<Type.TString>>;
    type: Type.TOptional<Type.TString>;
    fields: Type.TOptional<Type.TRecord<"^.*$", Type.TUnknown>>;
    claim_kind: Type.TOptional<Type.TUnion<[Type.TLiteral<"fact">, Type.TLiteral<"preference">, Type.TLiteral<"decision">, Type.TLiteral<"commitment">, Type.TLiteral<"event">, Type.TLiteral<"belief">]>>;
    assertion_origin: Type.TOptional<Type.TUnion<[Type.TLiteral<"source">, Type.TLiteral<"user_belief">, Type.TLiteral<"agent_inference">]>>;
    occurred_at: Type.TOptional<Type.TString>;
    valid_from: Type.TOptional<Type.TString>;
    valid_until: Type.TOptional<Type.TString>;
    expires_at: Type.TOptional<Type.TString>;
    owner: Type.TOptional<Type.TString>;
    due_at: Type.TOptional<Type.TString>;
    attribution: Type.TOptional<Type.TString>;
    entities: Type.TOptional<Type.TArray<Type.TString>>;
    subject_hint: Type.TOptional<Type.TString>;
    recall: Type.TOptional<Type.TObject<{
        summary: Type.TString;
        triggers: Type.TOptional<Type.TArray<Type.TString>>;
        importance: Type.TOptional<Type.TUnion<[Type.TLiteral<"low">, Type.TLiteral<"normal">, Type.TLiteral<"high">]>>;
        projects: Type.TOptional<Type.TArray<Type.TString>>;
        approved_at: Type.TString;
        approved_by: Type.TString;
    }>>;
    from: Type.TOptional<Type.TString>;
    to: Type.TOptional<Type.TString>;
    label: Type.TOptional<Type.TString>;
    evidence: Type.TOptional<Type.TArray<Type.TObject<{
        sourceKind: Type.TOptional<Type.TUnion<[Type.TLiteral<"vault">, Type.TLiteral<"library">]>>;
        source_kind: Type.TOptional<Type.TUnion<[Type.TLiteral<"vault">, Type.TLiteral<"library">]>>;
        fileId: Type.TOptional<Type.TString>;
        file_id: Type.TOptional<Type.TString>;
        source: Type.TOptional<Type.TString>;
        path: Type.TString;
        sha256: Type.TString;
        start_line: Type.TOptional<Type.TInteger>;
        end_line: Type.TOptional<Type.TInteger>;
        startLine: Type.TOptional<Type.TInteger>;
        endLine: Type.TOptional<Type.TInteger>;
        start_byte: Type.TOptional<Type.TInteger>;
        end_byte: Type.TOptional<Type.TInteger>;
        startByte: Type.TOptional<Type.TInteger>;
        endByte: Type.TOptional<Type.TInteger>;
        filename: Type.TOptional<Type.TString>;
        mediaType: Type.TOptional<Type.TString>;
        size: Type.TOptional<Type.TInteger>;
        attribution: Type.TOptional<Type.TString>;
        quote: Type.TOptional<Type.TString>;
    }>>>;
    evidence_change: Type.TOptional<Type.TObject<{
        reason: Type.TString;
        request_id: Type.TString;
        at: Type.TString;
        representation: Type.TUnion<[Type.TLiteral<"compact">, Type.TLiteral<"expanded">]>;
    }>>;
    dependencies: Type.TOptional<Type.TArray<Type.TString>>;
    record_class: Type.TOptional<Type.TUnion<[Type.TLiteral<"production">, Type.TLiteral<"fixture">]>>;
    source_page: Type.TOptional<Type.TString>;
    source_event: Type.TOptional<Type.TBoolean>;
    identity: Type.TOptional<Type.TObject<{
        status: Type.TUnion<[Type.TLiteral<"partial">, Type.TLiteral<"resolved">]>;
        context: Type.TString;
        candidates: Type.TOptional<Type.TArray<Type.TObject<{
            basis: Type.TString;
            evidence: Type.TArray<Type.TObject<{
                sourceKind: Type.TOptional<Type.TUnion<[Type.TLiteral<"vault">, Type.TLiteral<"library">]>>;
                source_kind: Type.TOptional<Type.TUnion<[Type.TLiteral<"vault">, Type.TLiteral<"library">]>>;
                fileId: Type.TOptional<Type.TString>;
                file_id: Type.TOptional<Type.TString>;
                source: Type.TOptional<Type.TString>;
                path: Type.TString;
                sha256: Type.TString;
                start_line: Type.TOptional<Type.TInteger>;
                end_line: Type.TOptional<Type.TInteger>;
                startLine: Type.TOptional<Type.TInteger>;
                endLine: Type.TOptional<Type.TInteger>;
                start_byte: Type.TOptional<Type.TInteger>;
                end_byte: Type.TOptional<Type.TInteger>;
                startByte: Type.TOptional<Type.TInteger>;
                endByte: Type.TOptional<Type.TInteger>;
                filename: Type.TOptional<Type.TString>;
                mediaType: Type.TOptional<Type.TString>;
                size: Type.TOptional<Type.TInteger>;
                attribution: Type.TOptional<Type.TString>;
                quote: Type.TOptional<Type.TString>;
            }>>;
            id: Type.TString;
        }>>>;
    }>>;
    attribution_confidence: Type.TOptional<Type.TObject<{
        basis: Type.TString;
        evidence: Type.TArray<Type.TObject<{
            sourceKind: Type.TOptional<Type.TUnion<[Type.TLiteral<"vault">, Type.TLiteral<"library">]>>;
            source_kind: Type.TOptional<Type.TUnion<[Type.TLiteral<"vault">, Type.TLiteral<"library">]>>;
            fileId: Type.TOptional<Type.TString>;
            file_id: Type.TOptional<Type.TString>;
            source: Type.TOptional<Type.TString>;
            path: Type.TString;
            sha256: Type.TString;
            start_line: Type.TOptional<Type.TInteger>;
            end_line: Type.TOptional<Type.TInteger>;
            startLine: Type.TOptional<Type.TInteger>;
            endLine: Type.TOptional<Type.TInteger>;
            start_byte: Type.TOptional<Type.TInteger>;
            end_byte: Type.TOptional<Type.TInteger>;
            startByte: Type.TOptional<Type.TInteger>;
            endByte: Type.TOptional<Type.TInteger>;
            filename: Type.TOptional<Type.TString>;
            mediaType: Type.TOptional<Type.TString>;
            size: Type.TOptional<Type.TInteger>;
            attribution: Type.TOptional<Type.TString>;
            quote: Type.TOptional<Type.TString>;
        }>>;
        level: Type.TUnion<[Type.TLiteral<"high">, Type.TLiteral<"medium">, Type.TLiteral<"low">]>;
    }>>;
    continuity: Type.TOptional<Type.TArray<Type.TObject<{
        basis: Type.TString;
        evidence: Type.TArray<Type.TObject<{
            sourceKind: Type.TOptional<Type.TUnion<[Type.TLiteral<"vault">, Type.TLiteral<"library">]>>;
            source_kind: Type.TOptional<Type.TUnion<[Type.TLiteral<"vault">, Type.TLiteral<"library">]>>;
            fileId: Type.TOptional<Type.TString>;
            file_id: Type.TOptional<Type.TString>;
            source: Type.TOptional<Type.TString>;
            path: Type.TString;
            sha256: Type.TString;
            start_line: Type.TOptional<Type.TInteger>;
            end_line: Type.TOptional<Type.TInteger>;
            startLine: Type.TOptional<Type.TInteger>;
            endLine: Type.TOptional<Type.TInteger>;
            start_byte: Type.TOptional<Type.TInteger>;
            end_byte: Type.TOptional<Type.TInteger>;
            startByte: Type.TOptional<Type.TInteger>;
            endByte: Type.TOptional<Type.TInteger>;
            filename: Type.TOptional<Type.TString>;
            mediaType: Type.TOptional<Type.TString>;
            size: Type.TOptional<Type.TInteger>;
            attribution: Type.TOptional<Type.TString>;
            quote: Type.TOptional<Type.TString>;
        }>>;
        id: Type.TString;
        relation: Type.TUnion<[Type.TLiteral<"reaffirms">, Type.TLiteral<"updates">, Type.TLiteral<"contradicts">]>;
    }>>>;
}>;
export type RecordMetadata = Static<typeof RecordMetadataSchema>;
export type RecordEnvelope = RecordMetadata & {
    body?: string;
};
export declare const OntologyFieldSchema: Type.TObject<{
    name: Type.TString;
    label: Type.TString;
    type: Type.TUnion<[Type.TLiteral<"string">, Type.TLiteral<"number">, Type.TLiteral<"boolean">, Type.TLiteral<"string[]">]>;
    required: Type.TOptional<Type.TBoolean>;
    values: Type.TOptional<Type.TArray<Type.TString>>;
}>;
export type OntologyField = Static<typeof OntologyFieldSchema>;
export declare const OntologyDefinitionSchema: Type.TObject<{
    name: Type.TString;
    label: Type.TString;
    description: Type.TString;
    kind: Type.TUnion<[Type.TLiteral<"page">, Type.TLiteral<"relationship">]>;
    directory: Type.TString;
    fields: Type.TArray<Type.TObject<{
        name: Type.TString;
        label: Type.TString;
        type: Type.TUnion<[Type.TLiteral<"string">, Type.TLiteral<"number">, Type.TLiteral<"boolean">, Type.TLiteral<"string[]">]>;
        required: Type.TOptional<Type.TBoolean>;
        values: Type.TOptional<Type.TArray<Type.TString>>;
    }>>;
    primitive: Type.TOptional<Type.TUnion<[Type.TLiteral<"entity">, Type.TLiteral<"media">, Type.TLiteral<"temporal">, Type.TLiteral<"annotation">, Type.TLiteral<"concept">]>>;
    aliases: Type.TOptional<Type.TArray<Type.TString>>;
    path_prefixes: Type.TOptional<Type.TArray<Type.TString>>;
    behaviors: Type.TOptional<Type.TObject<{
        extractable: Type.TBoolean;
        expert_routing: Type.TBoolean;
    }>>;
    from_types: Type.TOptional<Type.TArray<Type.TString>>;
    to_types: Type.TOptional<Type.TArray<Type.TString>>;
}>;
export type OntologyDefinition = Static<typeof OntologyDefinitionSchema>;
/** Validated Vault Markdown record loaded from disk or constructed for publication. */
export type LoadedRecord = {
    id: string;
    title: string;
    kind: RecordKind;
    type: string;
    path: string;
    lifecycle: LifecycleState;
    revision: number;
    valid: boolean;
    metadata: RecordMetadata;
    body: string;
    raw: string;
    hash: string;
    writtenByAgentId?: string;
    redirected?: Record<string, string>;
};
/** Compute SHA-256 hex digest of UTF-8 string or byte buffer. */
export declare function digest(value: string | Buffer): string;
/** Deterministic canonical JSON serialization with sorted object keys. */
export declare function canonicalJson(value: unknown): string;
/** Constant-time equality check on SHA-256 hex digests. */
export declare function hashMatches(actual: string, expected: string): boolean;
/** Parse YAML strictly while disabling YAML anchors/aliases and duplicate keys. */
export declare function parseYamlStrict(raw: string): unknown;
/** Format TypeBox validation errors as `path: message`. */
export declare function formatSchemaErrors(schema: TSchema, value: unknown): string;
/** Validate a source date string (`YYYY-MM-DD` or ISO-8601 instant with explicit offset). */
export declare function validSourceDate(value: string): boolean;
/** Validate temporal consistency constraints for a record envelope. */
export declare function temporalProblems(m: RecordMetadata): string[];
/** Return true when a record is active and within its `[valid_from, valid_until)` / `expires_at` window. */
export declare function activeNow(m: RecordMetadata, now?: number): boolean;
/** Parse and validate a Markdown Vault record with `memory-sag-record-v1` YAML frontmatter. */
export declare function parseMarkdownRecord(raw: string, relPath: string): LoadedRecord;
/** Serialize a `RecordEnvelope` into canonical `memory-sag-record-v1` Markdown + YAML frontmatter. */
export declare function serializeMarkdownRecord(record: RecordEnvelope): string;
/** Preserve existing YAML frontmatter ordering and comments while applying targeted updates. */
export declare function updateFrontmatterYaml(previousRaw: string, updates: Record<string, unknown>, removals?: string[], nextBody?: string): string;
//# sourceMappingURL=model.d.ts.map