import { Type, type Static } from "typebox";
import type { FeatureInput, FeatureOutput } from "openclaw/plugin-sdk/feature-contract";
export declare const AnchorWarningBadgeSchema: Type.TObject<{
    anchorId: Type.TString;
    recordId: Type.TString;
    sourceKind: Type.TUnion<[Type.TLiteral<"vault">, Type.TLiteral<"library">]>;
    sourceId: Type.TString;
    path: Type.TString;
    state: Type.TUnion<[Type.TLiteral<"missing">, Type.TLiteral<"unverified">]>;
    quote: Type.TString;
    label: Type.TString;
}>;
export declare const EvidenceAnchorSchema: Type.TObject<{
    anchorId: Type.TString;
    recordId: Type.TOptional<Type.TString>;
    partition: Type.TOptional<Type.TString>;
    sourceKind: Type.TUnion<[Type.TLiteral<"vault">, Type.TLiteral<"library">]>;
    sourceId: Type.TString;
    path: Type.TString;
    sha256: Type.TString;
    startByte: Type.TInteger;
    endByte: Type.TInteger;
    startLine: Type.TInteger;
    endLine: Type.TInteger;
    quote: Type.TString;
    state: Type.TOptional<Type.TUnion<[Type.TLiteral<"intact">, Type.TLiteral<"moved">, Type.TLiteral<"changed">, Type.TLiteral<"missing">, Type.TLiteral<"unverified">]>>;
    similarity: Type.TOptional<Type.TUnion<[Type.TNumber, Type.TNull]>>;
    relocatedStartByte: Type.TOptional<Type.TUnion<[Type.TInteger, Type.TNull]>>;
    relocatedEndByte: Type.TOptional<Type.TUnion<[Type.TInteger, Type.TNull]>>;
    relocatedStartLine: Type.TOptional<Type.TUnion<[Type.TInteger, Type.TNull]>>;
    relocatedEndLine: Type.TOptional<Type.TUnion<[Type.TInteger, Type.TNull]>>;
    checkedAt: Type.TOptional<Type.TUnion<[Type.TString, Type.TNull]>>;
}>;
export declare const VaultEvidenceInputSchema: Type.TObject<{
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
declare const SearchHitSchema: Type.TObject<{
    chunkId: Type.TString;
    sourceKind: Type.TUnion<[Type.TLiteral<"vault">, Type.TLiteral<"library">]>;
    sourceId: Type.TString;
    title: Type.TString;
    heading: Type.TString;
    path: Type.TString;
    startLine: Type.TInteger;
    endLine: Type.TInteger;
    startByte: Type.TOptional<Type.TInteger>;
    endByte: Type.TOptional<Type.TInteger>;
    sourceHash: Type.TOptional<Type.TString>;
    sha256: Type.TOptional<Type.TString>;
    filename: Type.TOptional<Type.TString>;
    page: Type.TOptional<Type.TInteger>;
    sheet: Type.TOptional<Type.TString>;
    text: Type.TString;
    score: Type.TNumber;
    bm25: Type.TOptional<Type.TNumber>;
    supersededBy: Type.TOptional<Type.TString>;
    via: Type.TOptional<Type.TString>;
    hopFound: Type.TOptional<Type.TInteger>;
    protected: Type.TOptional<Type.TBoolean>;
    viaTerms: Type.TOptional<Type.TArray<Type.TString>>;
    contextBefore: Type.TOptional<Type.TArray<Type.TString>>;
    contextAfter: Type.TOptional<Type.TArray<Type.TString>>;
    hasEvidenceWarning: Type.TOptional<Type.TBoolean>;
    anchorWarnings: Type.TOptional<Type.TArray<Type.TObject<{
        anchorId: Type.TString;
        recordId: Type.TString;
        sourceKind: Type.TUnion<[Type.TLiteral<"vault">, Type.TLiteral<"library">]>;
        sourceId: Type.TString;
        path: Type.TString;
        state: Type.TUnion<[Type.TLiteral<"missing">, Type.TLiteral<"unverified">]>;
        quote: Type.TString;
        label: Type.TString;
    }>>>;
}>;
/** Validated input schema shared with `emptyChronicle` so direct calls cannot emit invalid output. */
export declare const TimelineInputSchema: Type.TObject<{
    timeField: Type.TOptional<Type.TUnion<[Type.TLiteral<"occurred_at">, Type.TLiteral<"recorded_at">, Type.TLiteral<"updated_at">, Type.TLiteral<"due_at">]>>;
    since: Type.TOptional<Type.TString>;
    until: Type.TOptional<Type.TString>;
    order: Type.TOptional<Type.TUnion<[Type.TLiteral<"asc">, Type.TLiteral<"desc">]>>;
    entity: Type.TOptional<Type.TString>;
    kind: Type.TOptional<Type.TString>;
    eligibility: Type.TOptional<Type.TUnion<[Type.TLiteral<"current">, Type.TLiteral<"include_inactive">]>>;
    includeSources: Type.TOptional<Type.TBoolean>;
    offset: Type.TOptional<Type.TInteger>;
    limit: Type.TOptional<Type.TInteger>;
    snapshot: Type.TOptional<Type.TString>;
}>;
export declare const ChronicleDayInputSchema: Type.TObject<{
    date: Type.TString;
    week: Type.TOptional<Type.TBoolean>;
    timezone: Type.TOptional<Type.TString>;
    entity: Type.TOptional<Type.TString>;
    kind: Type.TOptional<Type.TString>;
    eligibility: Type.TOptional<Type.TUnion<[Type.TLiteral<"current">, Type.TLiteral<"include_inactive">]>>;
    includeSources: Type.TOptional<Type.TBoolean>;
    offset: Type.TOptional<Type.TInteger>;
    limit: Type.TOptional<Type.TInteger>;
    snapshot: Type.TOptional<Type.TString>;
}>;
export declare const ChronicleSinceInputSchema: Type.TObject<{
    since: Type.TString;
    until: Type.TOptional<Type.TString>;
    entity: Type.TOptional<Type.TString>;
    kind: Type.TOptional<Type.TString>;
    eligibility: Type.TOptional<Type.TUnion<[Type.TLiteral<"current">, Type.TLiteral<"include_inactive">]>>;
    includeSources: Type.TOptional<Type.TBoolean>;
    offset: Type.TOptional<Type.TInteger>;
    limit: Type.TOptional<Type.TInteger>;
    snapshot: Type.TOptional<Type.TString>;
}>;
export declare const ChronicleLastSeenInputSchema: Type.TObject<{
    entity: Type.TString;
    occurredOnOrBefore: Type.TOptional<Type.TString>;
    eligibility: Type.TOptional<Type.TUnion<[Type.TLiteral<"current">, Type.TLiteral<"include_inactive">]>>;
    includeSources: Type.TOptional<Type.TBoolean>;
}>;
/**
 * Full TypeBox feature contract for `memory-sag` covering all 25 `sag_*`
 * agent tools, all 15 Control UI operator actions, and the `changed` live-state event.
 * Browser-safe (zero `node:*` imports).
 */
export declare const contract: {
    pluginId: string;
    events: {
        changed: Type.TObject<{
            type: Type.TString;
            storeKey: Type.TOptional<Type.TString>;
            scope: Type.TOptional<Type.TString>;
            reason: Type.TOptional<Type.TString>;
            at: Type.TOptional<Type.TString>;
            payload: Type.TOptional<Type.TUnknown>;
        }>;
    };
    operations: {
        search: {
            kind: "query";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: false;
                profiles: string[];
            };
            input: Type.TObject<{
                query: Type.TString;
                scope: Type.TOptional<Type.TUnion<[Type.TLiteral<"all">, Type.TLiteral<"vault">, Type.TLiteral<"library">]>>;
                mode: Type.TOptional<Type.TUnion<[Type.TLiteral<"fast">, Type.TLiteral<"deep">, Type.TLiteral<"match">]>>;
                ftsMode: Type.TOptional<Type.TUnion<[Type.TLiteral<"all">, Type.TLiteral<"any">]>>;
                kind: Type.TOptional<Type.TUnion<[Type.TLiteral<"page">, Type.TLiteral<"claim">, Type.TLiteral<"relationship">]>>;
                type: Type.TOptional<Type.TString>;
                tag: Type.TOptional<Type.TString>;
                lifecycle: Type.TOptional<Type.TString>;
                assertionOrigin: Type.TOptional<Type.TUnion<[Type.TLiteral<"source">, Type.TLiteral<"user_belief">, Type.TLiteral<"agent_inference">]>>;
                occurredAt: Type.TOptional<Type.TString>;
                occurredAfter: Type.TOptional<Type.TString>;
                occurredBefore: Type.TOptional<Type.TString>;
                dueAt: Type.TOptional<Type.TString>;
                dueAfter: Type.TOptional<Type.TString>;
                dueBefore: Type.TOptional<Type.TString>;
                updatedAfter: Type.TOptional<Type.TString>;
                updatedBefore: Type.TOptional<Type.TString>;
                updatedAfterMs: Type.TOptional<Type.TNumber>;
                updatedBeforeMs: Type.TOptional<Type.TNumber>;
                includeHistory: Type.TOptional<Type.TBoolean>;
                limit: Type.TOptional<Type.TInteger>;
                offset: Type.TOptional<Type.TInteger>;
                candidateK: Type.TOptional<Type.TInteger>;
                seedK: Type.TOptional<Type.TInteger>;
                expansionTermLimit: Type.TOptional<Type.TInteger>;
                maxHops: Type.TOptional<Type.TInteger>;
                topK: Type.TOptional<Type.TInteger>;
                diversify: Type.TOptional<Type.TBoolean>;
                regex: Type.TOptional<Type.TBoolean>;
                ignoreCase: Type.TOptional<Type.TBoolean>;
                wholeWord: Type.TOptional<Type.TBoolean>;
                beforeLines: Type.TOptional<Type.TInteger>;
                afterLines: Type.TOptional<Type.TInteger>;
                contextLines: Type.TOptional<Type.TInteger>;
            }>;
            output: Type.TObject<{
                hits: Type.TArray<Type.TObject<{
                    chunkId: Type.TString;
                    sourceKind: Type.TUnion<[Type.TLiteral<"vault">, Type.TLiteral<"library">]>;
                    sourceId: Type.TString;
                    title: Type.TString;
                    heading: Type.TString;
                    path: Type.TString;
                    startLine: Type.TInteger;
                    endLine: Type.TInteger;
                    startByte: Type.TOptional<Type.TInteger>;
                    endByte: Type.TOptional<Type.TInteger>;
                    sourceHash: Type.TOptional<Type.TString>;
                    sha256: Type.TOptional<Type.TString>;
                    filename: Type.TOptional<Type.TString>;
                    page: Type.TOptional<Type.TInteger>;
                    sheet: Type.TOptional<Type.TString>;
                    text: Type.TString;
                    score: Type.TNumber;
                    bm25: Type.TOptional<Type.TNumber>;
                    supersededBy: Type.TOptional<Type.TString>;
                    via: Type.TOptional<Type.TString>;
                    hopFound: Type.TOptional<Type.TInteger>;
                    protected: Type.TOptional<Type.TBoolean>;
                    viaTerms: Type.TOptional<Type.TArray<Type.TString>>;
                    contextBefore: Type.TOptional<Type.TArray<Type.TString>>;
                    contextAfter: Type.TOptional<Type.TArray<Type.TString>>;
                    hasEvidenceWarning: Type.TOptional<Type.TBoolean>;
                    anchorWarnings: Type.TOptional<Type.TArray<Type.TObject<{
                        anchorId: Type.TString;
                        recordId: Type.TString;
                        sourceKind: Type.TUnion<[Type.TLiteral<"vault">, Type.TLiteral<"library">]>;
                        sourceId: Type.TString;
                        path: Type.TString;
                        state: Type.TUnion<[Type.TLiteral<"missing">, Type.TLiteral<"unverified">]>;
                        quote: Type.TString;
                        label: Type.TString;
                    }>>>;
                }>>;
                mode: Type.TUnion<[Type.TLiteral<"fast">, Type.TLiteral<"deep">, Type.TLiteral<"match">]>;
                scope: Type.TUnion<[Type.TLiteral<"all">, Type.TLiteral<"vault">, Type.TLiteral<"library">]>;
                backend: Type.TUnion<[Type.TLiteral<"host-decisions">, Type.TLiteral<"rerank-http">, Type.TLiteral<"jev-http">, Type.TLiteral<"bm25-only">]>;
                degraded: Type.TBoolean;
                degradedReason: Type.TOptional<Type.TString>;
                vaultId: Type.TOptional<Type.TString>;
                total: Type.TInteger;
                offset: Type.TInteger;
                nextOffset: Type.TUnion<[Type.TInteger, Type.TNull]>;
                trace: Type.TOptional<Type.TUnknown>;
            }>;
        };
        lookup: {
            kind: "query";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: false;
                profiles: string[];
            };
            input: Type.TObject<{
                query: Type.TString;
                scope: Type.TOptional<Type.TUnion<[Type.TLiteral<"all">, Type.TLiteral<"vault">, Type.TLiteral<"library">]>>;
                limit: Type.TOptional<Type.TInteger>;
            }>;
            output: Type.TObject<{
                items: Type.TArray<Type.TObject<{
                    id: Type.TString;
                    sourceKind: Type.TUnion<[Type.TLiteral<"vault">, Type.TLiteral<"library">]>;
                    kind: Type.TOptional<Type.TString>;
                    type: Type.TOptional<Type.TString>;
                    title: Type.TString;
                    aliases: Type.TOptional<Type.TArray<Type.TString>>;
                    path: Type.TString;
                    parseStatus: Type.TOptional<Type.TString>;
                    sha256: Type.TOptional<Type.TString>;
                }>>;
                total: Type.TInteger;
            }>;
        };
        record: {
            kind: "query";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: false;
                profiles: string[];
            };
            input: Type.TObject<{
                id: Type.TString;
                historical: Type.TOptional<Type.TBoolean>;
            }>;
            output: Type.TObject<{
                found: Type.TBoolean;
                record: Type.TUnion<[Type.TObject<{
                    id: Type.TString;
                    title: Type.TString;
                    kind: Type.TUnion<[Type.TLiteral<"page">, Type.TLiteral<"claim">, Type.TLiteral<"relationship">]>;
                    type: Type.TString;
                    path: Type.TString;
                    lifecycle: Type.TString;
                    revision: Type.TInteger;
                    hash: Type.TString;
                    metadata: Type.TRecord<"^.*$", Type.TUnknown>;
                    body: Type.TString;
                    raw: Type.TOptional<Type.TString>;
                    evidenceAnchors: Type.TOptional<Type.TArray<Type.TObject<{
                        anchorId: Type.TString;
                        recordId: Type.TOptional<Type.TString>;
                        partition: Type.TOptional<Type.TString>;
                        sourceKind: Type.TUnion<[Type.TLiteral<"vault">, Type.TLiteral<"library">]>;
                        sourceId: Type.TString;
                        path: Type.TString;
                        sha256: Type.TString;
                        startByte: Type.TInteger;
                        endByte: Type.TInteger;
                        startLine: Type.TInteger;
                        endLine: Type.TInteger;
                        quote: Type.TString;
                        state: Type.TOptional<Type.TUnion<[Type.TLiteral<"intact">, Type.TLiteral<"moved">, Type.TLiteral<"changed">, Type.TLiteral<"missing">, Type.TLiteral<"unverified">]>>;
                        similarity: Type.TOptional<Type.TUnion<[Type.TNumber, Type.TNull]>>;
                        relocatedStartByte: Type.TOptional<Type.TUnion<[Type.TInteger, Type.TNull]>>;
                        relocatedEndByte: Type.TOptional<Type.TUnion<[Type.TInteger, Type.TNull]>>;
                        relocatedStartLine: Type.TOptional<Type.TUnion<[Type.TInteger, Type.TNull]>>;
                        relocatedEndLine: Type.TOptional<Type.TUnion<[Type.TInteger, Type.TNull]>>;
                        checkedAt: Type.TOptional<Type.TUnion<[Type.TString, Type.TNull]>>;
                    }>>>;
                    evidenceWarnings: Type.TOptional<Type.TArray<Type.TObject<{
                        anchorId: Type.TString;
                        recordId: Type.TString;
                        sourceKind: Type.TUnion<[Type.TLiteral<"vault">, Type.TLiteral<"library">]>;
                        sourceId: Type.TString;
                        path: Type.TString;
                        state: Type.TUnion<[Type.TLiteral<"missing">, Type.TLiteral<"unverified">]>;
                        quote: Type.TString;
                        label: Type.TString;
                    }>>>;
                    hasEvidenceWarning: Type.TOptional<Type.TBoolean>;
                }>, Type.TNull]>;
                issues: Type.TArray<Type.TObject<{
                    path: Type.TString;
                    code: Type.TString;
                    message: Type.TString;
                }>>;
            }>;
        };
        records: {
            kind: "query";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: false;
                profiles: string[];
            };
            input: Type.TObject<{
                kind: Type.TOptional<Type.TUnion<[Type.TLiteral<"page">, Type.TLiteral<"claim">, Type.TLiteral<"relationship">]>>;
                type: Type.TOptional<Type.TString>;
                tag: Type.TOptional<Type.TString>;
                query: Type.TOptional<Type.TString>;
                assertionOrigin: Type.TOptional<Type.TUnion<[Type.TLiteral<"source">, Type.TLiteral<"user_belief">, Type.TLiteral<"agent_inference">]>>;
                lifecycle: Type.TOptional<Type.TUnion<[Type.TLiteral<"active">, Type.TLiteral<"all">]>>;
                historical: Type.TOptional<Type.TBoolean>;
                offset: Type.TOptional<Type.TInteger>;
                limit: Type.TOptional<Type.TInteger>;
            }>;
            output: Type.TObject<{
                records: Type.TArray<Type.TObject<{
                    id: Type.TString;
                    title: Type.TString;
                    kind: Type.TUnion<[Type.TLiteral<"page">, Type.TLiteral<"claim">, Type.TLiteral<"relationship">]>;
                    type: Type.TString;
                    path: Type.TString;
                    lifecycle: Type.TString;
                    revision: Type.TInteger;
                    hash: Type.TString;
                    updatedAt: Type.TString;
                    recordedAt: Type.TString;
                    aliases: Type.TArray<Type.TString>;
                    tags: Type.TArray<Type.TString>;
                    claimKind: Type.TOptional<Type.TString>;
                    assertionOrigin: Type.TOptional<Type.TString>;
                    occurredAt: Type.TOptional<Type.TString>;
                    dueAt: Type.TOptional<Type.TString>;
                    excerpt: Type.TOptional<Type.TString>;
                    hasEvidenceWarning: Type.TOptional<Type.TBoolean>;
                    anchorWarnings: Type.TOptional<Type.TArray<Type.TObject<{
                        anchorId: Type.TString;
                        recordId: Type.TString;
                        sourceKind: Type.TUnion<[Type.TLiteral<"vault">, Type.TLiteral<"library">]>;
                        sourceId: Type.TString;
                        path: Type.TString;
                        state: Type.TUnion<[Type.TLiteral<"missing">, Type.TLiteral<"unverified">]>;
                        quote: Type.TString;
                        label: Type.TString;
                    }>>>;
                    supersededBy: Type.TOptional<Type.TString>;
                    mergedInto: Type.TOptional<Type.TString>;
                    mergedFrom: Type.TOptional<Type.TArray<Type.TString>>;
                }>>;
                total: Type.TInteger;
                offset: Type.TInteger;
                nextOffset: Type.TUnion<[Type.TInteger, Type.TNull]>;
                facets: Type.TObject<{
                    kinds: Type.TRecord<"^.*$", Type.TInteger>;
                    origins: Type.TRecord<"^.*$", Type.TInteger>;
                }>;
                issues: Type.TArray<Type.TObject<{
                    path: Type.TString;
                    code: Type.TString;
                    message: Type.TString;
                }>>;
            }>;
        };
        connections: {
            kind: "query";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: false;
                profiles: string[];
            };
            input: Type.TObject<{
                id: Type.TString;
                direction: Type.TOptional<Type.TUnion<[Type.TLiteral<"outgoing">, Type.TLiteral<"incoming">, Type.TLiteral<"dependents">, Type.TLiteral<"claims">, Type.TLiteral<"links">, Type.TLiteral<"backlinks">]>>;
                historical: Type.TOptional<Type.TBoolean>;
                offset: Type.TOptional<Type.TInteger>;
                limit: Type.TOptional<Type.TInteger>;
            }>;
            output: Type.TObject<{
                connections: Type.TArray<Type.TObject<{
                    direction: Type.TString;
                    id: Type.TString;
                    kind: Type.TUnion<[Type.TLiteral<"page">, Type.TLiteral<"claim">, Type.TLiteral<"relationship">]>;
                    type: Type.TString;
                    title: Type.TString;
                    label: Type.TOptional<Type.TString>;
                }>>;
                total: Type.TInteger;
                offset: Type.TInteger;
                nextOffset: Type.TUnion<[Type.TInteger, Type.TNull]>;
            }>;
        };
        status: {
            kind: "query";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: false;
                profiles: string[];
            };
            input: Type.TObject<{}>;
            output: Type.TObject<{
                initialized: Type.TBoolean;
                storeKey: Type.TString;
                vaultId: Type.TUnion<[Type.TString, Type.TNull]>;
                scope: Type.TString;
                writesEnabled: Type.TBoolean;
                readOnly: Type.TBoolean;
                canReadLibrary: Type.TBoolean;
                pendingMutations: Type.TInteger;
                conflictMutations: Type.TInteger;
                ontologyFingerprint: Type.TUnion<[Type.TString, Type.TNull]>;
                git: Type.TObject<{
                    state: Type.TString;
                    pending: Type.TInteger;
                    message: Type.TString;
                }>;
                recordCounts: Type.TObject<{
                    total: Type.TInteger;
                    active: Type.TInteger;
                }>;
                issues: Type.TArray<Type.TObject<{
                    path: Type.TString;
                    code: Type.TString;
                    message: Type.TString;
                }>>;
                library: Type.TObject<{
                    available: Type.TBoolean;
                    fileCount: Type.TInteger;
                    readyCount: Type.TInteger;
                    needsOcrCount: Type.TInteger;
                    errorCount: Type.TInteger;
                    mountedRootCount: Type.TInteger;
                }>;
                scoring: Type.TObject<{
                    provider: Type.TString;
                    backend: Type.TUnion<[Type.TLiteral<"host-decisions">, Type.TLiteral<"rerank-http">, Type.TLiteral<"jev-http">, Type.TLiteral<"bm25-only">]>;
                    degraded: Type.TBoolean;
                }>;
            }>;
        };
        library_list: {
            kind: "query";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: false;
                profiles: string[];
            };
            input: Type.TObject<{
                origin: Type.TOptional<Type.TUnion<[Type.TLiteral<"upload">, Type.TLiteral<"mounted">]>>;
                parseStatus: Type.TOptional<Type.TUnion<[Type.TLiteral<"ready">, Type.TLiteral<"needs_ocr">, Type.TLiteral<"error">, Type.TLiteral<"pending">]>>;
                rootId: Type.TOptional<Type.TString>;
                offset: Type.TOptional<Type.TInteger>;
                limit: Type.TOptional<Type.TInteger>;
            }>;
            output: Type.TObject<{
                files: Type.TArray<Type.TObject<{
                    fileId: Type.TString;
                    origin: Type.TUnion<[Type.TLiteral<"upload">, Type.TLiteral<"mounted">]>;
                    rootId: Type.TString;
                    path: Type.TString;
                    relPath: Type.TString;
                    absPath: Type.TOptional<Type.TString>;
                    filename: Type.TString;
                    mediaType: Type.TString;
                    format: Type.TString;
                    sizeBytes: Type.TInteger;
                    mtimeMs: Type.TNumber;
                    sha256: Type.TString;
                    stores: Type.TArray<Type.TString>;
                    agents: Type.TArray<Type.TString>;
                    parseStatus: Type.TUnion<[Type.TLiteral<"ready">, Type.TLiteral<"needs_ocr">, Type.TLiteral<"error">, Type.TLiteral<"pending">]>;
                    pageCount: Type.TOptional<Type.TInteger>;
                    issue: Type.TOptional<Type.TString>;
                    dirty: Type.TBoolean;
                    firstChunkId: Type.TUnion<[Type.TString, Type.TNull]>;
                    uploadedBy: Type.TOptional<Type.TString>;
                    uploadedAt: Type.TOptional<Type.TString>;
                    indexedAt: Type.TOptional<Type.TString>;
                }>>;
                mountedRoots: Type.TArray<Type.TObject<{
                    id: Type.TString;
                    label: Type.TOptional<Type.TString>;
                    enabled: Type.TBoolean;
                    reachable: Type.TBoolean;
                    error: Type.TOptional<Type.TString>;
                }>>;
                total: Type.TInteger;
                offset: Type.TInteger;
                nextOffset: Type.TUnion<[Type.TInteger, Type.TNull]>;
            }>;
        };
        library_read: {
            kind: "query";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: false;
                profiles: string[];
            };
            input: Type.TObject<{
                fileId: Type.TString;
                startLine: Type.TOptional<Type.TInteger>;
                endLine: Type.TOptional<Type.TInteger>;
                page: Type.TOptional<Type.TInteger>;
                maxChars: Type.TOptional<Type.TInteger>;
            }>;
            output: Type.TObject<{
                fileId: Type.TString;
                filename: Type.TString;
                path: Type.TString;
                sha256: Type.TString;
                stale: Type.TBoolean;
                startLine: Type.TInteger;
                endLine: Type.TInteger;
                totalLines: Type.TInteger;
                text: Type.TString;
            }>;
        };
        library_attach: {
            kind: "action";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: true;
                profiles: string[];
            };
            input: Type.TObject<{
                requestId: Type.TString;
                filename: Type.TString;
                mediaType: Type.TOptional<Type.TString>;
                offset: Type.TInteger;
                data: Type.TString;
                final: Type.TBoolean;
                stores: Type.TOptional<Type.TArray<Type.TString>>;
                agents: Type.TOptional<Type.TArray<Type.TString>>;
            }>;
            output: Type.TObject<{
                requestId: Type.TString;
                state: Type.TUnion<[Type.TLiteral<"uploading">, Type.TLiteral<"completed">]>;
                receivedBytes: Type.TInteger;
                file: Type.TOptional<Type.TObject<{
                    fileId: Type.TString;
                    origin: Type.TUnion<[Type.TLiteral<"upload">, Type.TLiteral<"mounted">]>;
                    rootId: Type.TString;
                    path: Type.TString;
                    relPath: Type.TString;
                    absPath: Type.TOptional<Type.TString>;
                    filename: Type.TString;
                    mediaType: Type.TString;
                    format: Type.TString;
                    sizeBytes: Type.TInteger;
                    mtimeMs: Type.TNumber;
                    sha256: Type.TString;
                    stores: Type.TArray<Type.TString>;
                    agents: Type.TArray<Type.TString>;
                    parseStatus: Type.TUnion<[Type.TLiteral<"ready">, Type.TLiteral<"needs_ocr">, Type.TLiteral<"error">, Type.TLiteral<"pending">]>;
                    pageCount: Type.TOptional<Type.TInteger>;
                    issue: Type.TOptional<Type.TString>;
                    dirty: Type.TBoolean;
                    firstChunkId: Type.TUnion<[Type.TString, Type.TNull]>;
                    uploadedBy: Type.TOptional<Type.TString>;
                    uploadedAt: Type.TOptional<Type.TString>;
                    indexedAt: Type.TOptional<Type.TString>;
                }>>;
            }>;
        };
        library_attach_file: {
            kind: "action";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: true;
                profiles: string[];
            };
            input: Type.TObject<{
                requestId: Type.TOptional<Type.TString>;
                filePath: Type.TString;
                sha256: Type.TOptional<Type.TString>;
                filename: Type.TOptional<Type.TString>;
                mediaType: Type.TOptional<Type.TString>;
                stores: Type.TOptional<Type.TArray<Type.TString>>;
                agents: Type.TOptional<Type.TArray<Type.TString>>;
            }>;
            output: Type.TObject<{
                fileId: Type.TString;
                origin: Type.TUnion<[Type.TLiteral<"upload">, Type.TLiteral<"mounted">]>;
                rootId: Type.TString;
                path: Type.TString;
                relPath: Type.TString;
                absPath: Type.TOptional<Type.TString>;
                filename: Type.TString;
                mediaType: Type.TString;
                format: Type.TString;
                sizeBytes: Type.TInteger;
                mtimeMs: Type.TNumber;
                sha256: Type.TString;
                stores: Type.TArray<Type.TString>;
                agents: Type.TArray<Type.TString>;
                parseStatus: Type.TUnion<[Type.TLiteral<"ready">, Type.TLiteral<"needs_ocr">, Type.TLiteral<"error">, Type.TLiteral<"pending">]>;
                pageCount: Type.TOptional<Type.TInteger>;
                issue: Type.TOptional<Type.TString>;
                dirty: Type.TBoolean;
                firstChunkId: Type.TUnion<[Type.TString, Type.TNull]>;
                uploadedBy: Type.TOptional<Type.TString>;
                uploadedAt: Type.TOptional<Type.TString>;
                indexedAt: Type.TOptional<Type.TString>;
            }>;
        };
        remember: {
            kind: "action";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: true;
                profiles: string[];
            };
            input: Type.TObject<{
                requestId: Type.TString;
                expectedVaultId: Type.TOptional<Type.TString>;
                expectedOntologyFingerprint: Type.TOptional<Type.TString>;
                excerpt: Type.TOptional<Type.TString>;
                attribution: Type.TOptional<Type.TString>;
                items: Type.TArray<Type.TObject<{
                    kind: Type.TUnion<[Type.TLiteral<"fact">, Type.TLiteral<"preference">, Type.TLiteral<"decision">, Type.TLiteral<"commitment">, Type.TLiteral<"event">, Type.TLiteral<"belief">]>;
                    text: Type.TString;
                    entities: Type.TOptional<Type.TArray<Type.TString>>;
                    subject: Type.TOptional<Type.TString>;
                    about: Type.TOptional<Type.TString>;
                    infer_subject: Type.TOptional<Type.TBoolean>;
                    origin: Type.TOptional<Type.TUnion<[Type.TLiteral<"source">, Type.TLiteral<"user_belief">, Type.TLiteral<"agent_inference">]>>;
                    occurred_at: Type.TOptional<Type.TString>;
                    due_at: Type.TOptional<Type.TString>;
                    valid_from: Type.TOptional<Type.TString>;
                    valid_until: Type.TOptional<Type.TString>;
                    expires_at: Type.TOptional<Type.TString>;
                    owner: Type.TOptional<Type.TString>;
                    attribution: Type.TOptional<Type.TString>;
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
                    dependencies: Type.TOptional<Type.TArray<Type.TString>>;
                }>>;
            }>;
            output: Type.TObject<{
                requestId: Type.TString;
                state: Type.TUnion<[Type.TLiteral<"accepted">, Type.TLiteral<"published">, Type.TLiteral<"conflict">, Type.TLiteral<"rejected">]>;
                id: Type.TString;
                path: Type.TString;
                revision: Type.TInteger;
                hash: Type.TString;
                at: Type.TString;
                message: Type.TString;
                recordIds: Type.TArray<Type.TString>;
                rememberItems: Type.TArray<Type.TObject<{
                    key: Type.TString;
                    id: Type.TString;
                    subject: Type.TUnion<[Type.TLiteral<"attached">, Type.TLiteral<"inferred">, Type.TLiteral<"explicit">, Type.TLiteral<"none">, Type.TLiteral<"ambiguous">, Type.TLiteral<"missing">]>;
                    subjectId: Type.TOptional<Type.TString>;
                    duplicateOf: Type.TOptional<Type.TString>;
                }>>;
                ontologyFingerprint: Type.TOptional<Type.TString>;
                git: Type.TOptional<Type.TObject<{
                    state: Type.TUnion<[Type.TLiteral<"pending">, Type.TLiteral<"unavailable">, Type.TLiteral<"committed">]>;
                    commit: Type.TOptional<Type.TString>;
                    message: Type.TString;
                }>>;
                receipt: Type.TObject<{
                    requestId: Type.TString;
                    state: Type.TUnion<[Type.TLiteral<"accepted">, Type.TLiteral<"published">, Type.TLiteral<"conflict">, Type.TLiteral<"rejected">]>;
                    id: Type.TString;
                    path: Type.TString;
                    revision: Type.TInteger;
                    hash: Type.TString;
                    at: Type.TString;
                    message: Type.TString;
                    operation: Type.TOptional<Type.TUnion<[Type.TLiteral<"savePage">, Type.TLiteral<"remember">, Type.TLiteral<"editBody">, Type.TLiteral<"correct">, Type.TLiteral<"withdraw">, Type.TLiteral<"supersede">, Type.TLiteral<"merge">, Type.TLiteral<"unmerge">, Type.TLiteral<"recall">, Type.TLiteral<"createRelationship">, Type.TLiteral<"annotate">, Type.TLiteral<"extractSection">, Type.TLiteral<"reconcileEvidence">, Type.TLiteral<"publishBatch">]>>;
                    items: Type.TOptional<Type.TArray<Type.TObject<{
                        key: Type.TString;
                        id: Type.TString;
                        path: Type.TString;
                        revision: Type.TInteger;
                        hash: Type.TString;
                    }>>>;
                    targetId: Type.TOptional<Type.TString>;
                    replacementId: Type.TOptional<Type.TString>;
                    reason: Type.TOptional<Type.TString>;
                    impact: Type.TOptional<Type.TObject<{
                        items: Type.TArray<Type.TObject<{
                            id: Type.TString;
                            title: Type.TString;
                            kind: Type.TString;
                            direct: Type.TBoolean;
                        }>>;
                        total: Type.TInteger;
                        message: Type.TString;
                    }>>;
                    ontologyFingerprint: Type.TOptional<Type.TString>;
                    indexed: Type.TLiteral<false>;
                    git: Type.TOptional<Type.TObject<{
                        state: Type.TUnion<[Type.TLiteral<"pending">, Type.TLiteral<"unavailable">, Type.TLiteral<"committed">]>;
                        commit: Type.TOptional<Type.TString>;
                        message: Type.TString;
                    }>>;
                    gitToken: Type.TOptional<Type.TString>;
                    budget: Type.TOptional<Type.TObject<{
                        limit: Type.TInteger;
                        actual: Type.TInteger;
                        largestSections: Type.TArray<Type.TObject<{
                            heading: Type.TString;
                            chars: Type.TInteger;
                        }>>;
                    }>>;
                }>;
            }>;
        };
        scribe_status: {
            kind: "query";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: false;
                profiles: string[];
            };
            input: Type.TObject<{}>;
            output: Type.TObject<{
                checkpoints: Type.TArray<Type.TObject<{
                    sessionKey: Type.TString;
                    through: Type.TInteger;
                    listedAt: Type.TOptional<Type.TInteger>;
                    updatedAt: Type.TInteger;
                    requestId: Type.TOptional<Type.TString>;
                }>>;
            }>;
        };
        scribe_plan_conversations: {
            kind: "query";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: false;
                profiles: string[];
            };
            input: Type.TObject<{
                sources: Type.TArray<Type.TObject<{
                    sessionKey: Type.TString;
                    updatedAt: Type.TInteger;
                }>>;
            }>;
            output: Type.TObject<{
                pending: Type.TArray<Type.TString>;
                previousCursors: Type.TOptional<Type.TArray<Type.TObject<{
                    sessionKey: Type.TString;
                    through: Type.TInteger;
                }>>>;
                covered: Type.TArray<Type.TObject<{
                    sessionKey: Type.TString;
                    through: Type.TInteger;
                    updatedAt: Type.TInteger;
                    requestId: Type.TOptional<Type.TString>;
                }>>;
            }>;
        };
        scribe_finish_conversation: {
            kind: "action";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: true;
                profiles: string[];
            };
            input: Type.TObject<{
                sessionKey: Type.TString;
                through: Type.TInteger;
                listedAt: Type.TOptional<Type.TInteger>;
                lessons: Type.TArray<Type.TObject<{
                    kind: Type.TUnion<[Type.TLiteral<"fact">, Type.TLiteral<"preference">, Type.TLiteral<"decision">, Type.TLiteral<"commitment">, Type.TLiteral<"event">, Type.TLiteral<"belief">]>;
                    text: Type.TString;
                    entities: Type.TOptional<Type.TArray<Type.TString>>;
                    subject: Type.TOptional<Type.TString>;
                    about: Type.TOptional<Type.TString>;
                    infer_subject: Type.TOptional<Type.TBoolean>;
                    origin: Type.TOptional<Type.TUnion<[Type.TLiteral<"source">, Type.TLiteral<"user_belief">, Type.TLiteral<"agent_inference">]>>;
                    occurred_at: Type.TOptional<Type.TString>;
                    due_at: Type.TOptional<Type.TString>;
                    valid_from: Type.TOptional<Type.TString>;
                    valid_until: Type.TOptional<Type.TString>;
                    expires_at: Type.TOptional<Type.TString>;
                    owner: Type.TOptional<Type.TString>;
                    attribution: Type.TOptional<Type.TString>;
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
                    dependencies: Type.TOptional<Type.TArray<Type.TString>>;
                    excerpt: Type.TString;
                }>>;
            }>;
            output: Type.TObject<{
                ok: Type.TBoolean;
                receipt: Type.TObject<{
                    requestId: Type.TString;
                    state: Type.TUnion<[Type.TLiteral<"accepted">, Type.TLiteral<"published">, Type.TLiteral<"conflict">, Type.TLiteral<"rejected">]>;
                    id: Type.TString;
                    path: Type.TString;
                    revision: Type.TInteger;
                    hash: Type.TString;
                    at: Type.TString;
                    message: Type.TString;
                    operation: Type.TOptional<Type.TUnion<[Type.TLiteral<"savePage">, Type.TLiteral<"remember">, Type.TLiteral<"editBody">, Type.TLiteral<"correct">, Type.TLiteral<"withdraw">, Type.TLiteral<"supersede">, Type.TLiteral<"merge">, Type.TLiteral<"unmerge">, Type.TLiteral<"recall">, Type.TLiteral<"createRelationship">, Type.TLiteral<"annotate">, Type.TLiteral<"extractSection">, Type.TLiteral<"reconcileEvidence">, Type.TLiteral<"publishBatch">]>>;
                    items: Type.TOptional<Type.TArray<Type.TObject<{
                        key: Type.TString;
                        id: Type.TString;
                        path: Type.TString;
                        revision: Type.TInteger;
                        hash: Type.TString;
                    }>>>;
                    targetId: Type.TOptional<Type.TString>;
                    replacementId: Type.TOptional<Type.TString>;
                    reason: Type.TOptional<Type.TString>;
                    impact: Type.TOptional<Type.TObject<{
                        items: Type.TArray<Type.TObject<{
                            id: Type.TString;
                            title: Type.TString;
                            kind: Type.TString;
                            direct: Type.TBoolean;
                        }>>;
                        total: Type.TInteger;
                        message: Type.TString;
                    }>>;
                    ontologyFingerprint: Type.TOptional<Type.TString>;
                    indexed: Type.TLiteral<false>;
                    git: Type.TOptional<Type.TObject<{
                        state: Type.TUnion<[Type.TLiteral<"pending">, Type.TLiteral<"unavailable">, Type.TLiteral<"committed">]>;
                        commit: Type.TOptional<Type.TString>;
                        message: Type.TString;
                    }>>;
                    gitToken: Type.TOptional<Type.TString>;
                    budget: Type.TOptional<Type.TObject<{
                        limit: Type.TInteger;
                        actual: Type.TInteger;
                        largestSections: Type.TArray<Type.TObject<{
                            heading: Type.TString;
                            chars: Type.TInteger;
                        }>>;
                    }>>;
                }>;
                alreadyPublished: Type.TOptional<Type.TLiteral<true>>;
                sessionKey: Type.TString;
                through: Type.TInteger;
            }>;
        };
        save_page: {
            kind: "action";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: true;
                profiles: string[];
            };
            input: Type.TObject<{
                requestId: Type.TString;
                expectedVaultId: Type.TOptional<Type.TString>;
                expectedOntologyFingerprint: Type.TOptional<Type.TString>;
                id: Type.TOptional<Type.TString>;
                expectedRevision: Type.TOptional<Type.TInteger>;
                expectedHash: Type.TOptional<Type.TString>;
                type: Type.TOptional<Type.TString>;
                title: Type.TString;
                body: Type.TString;
                aliases: Type.TOptional<Type.TArray<Type.TString>>;
                tags: Type.TOptional<Type.TArray<Type.TString>>;
                fields: Type.TOptional<Type.TRecord<"^.*$", Type.TUnknown>>;
                dependencies: Type.TOptional<Type.TArray<Type.TString>>;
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
                attachments: Type.TOptional<Type.TArray<Type.TObject<{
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
                attribution: Type.TOptional<Type.TString>;
                source: Type.TOptional<Type.TObject<{
                    text: Type.TString;
                    attribution: Type.TString;
                }>>;
                record_class: Type.TOptional<Type.TUnion<[Type.TLiteral<"production">, Type.TLiteral<"fixture">]>>;
            }>;
            output: Type.TObject<{
                requestId: Type.TString;
                state: Type.TUnion<[Type.TLiteral<"accepted">, Type.TLiteral<"published">, Type.TLiteral<"conflict">, Type.TLiteral<"rejected">]>;
                id: Type.TString;
                path: Type.TString;
                revision: Type.TInteger;
                hash: Type.TString;
                at: Type.TString;
                message: Type.TString;
                operation: Type.TOptional<Type.TUnion<[Type.TLiteral<"savePage">, Type.TLiteral<"remember">, Type.TLiteral<"editBody">, Type.TLiteral<"correct">, Type.TLiteral<"withdraw">, Type.TLiteral<"supersede">, Type.TLiteral<"merge">, Type.TLiteral<"unmerge">, Type.TLiteral<"recall">, Type.TLiteral<"createRelationship">, Type.TLiteral<"annotate">, Type.TLiteral<"extractSection">, Type.TLiteral<"reconcileEvidence">, Type.TLiteral<"publishBatch">]>>;
                items: Type.TOptional<Type.TArray<Type.TObject<{
                    key: Type.TString;
                    id: Type.TString;
                    path: Type.TString;
                    revision: Type.TInteger;
                    hash: Type.TString;
                }>>>;
                targetId: Type.TOptional<Type.TString>;
                replacementId: Type.TOptional<Type.TString>;
                reason: Type.TOptional<Type.TString>;
                impact: Type.TOptional<Type.TObject<{
                    items: Type.TArray<Type.TObject<{
                        id: Type.TString;
                        title: Type.TString;
                        kind: Type.TString;
                        direct: Type.TBoolean;
                    }>>;
                    total: Type.TInteger;
                    message: Type.TString;
                }>>;
                ontologyFingerprint: Type.TOptional<Type.TString>;
                indexed: Type.TLiteral<false>;
                git: Type.TOptional<Type.TObject<{
                    state: Type.TUnion<[Type.TLiteral<"pending">, Type.TLiteral<"unavailable">, Type.TLiteral<"committed">]>;
                    commit: Type.TOptional<Type.TString>;
                    message: Type.TString;
                }>>;
                gitToken: Type.TOptional<Type.TString>;
                budget: Type.TOptional<Type.TObject<{
                    limit: Type.TInteger;
                    actual: Type.TInteger;
                    largestSections: Type.TArray<Type.TObject<{
                        heading: Type.TString;
                        chars: Type.TInteger;
                    }>>;
                }>>;
            }>;
        };
        edit_body: {
            kind: "action";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: true;
                profiles: string[];
            };
            input: Type.TObject<{
                requestId: Type.TString;
                id: Type.TString;
                expectedRevision: Type.TInteger;
                expectedHash: Type.TString;
                expectedVaultId: Type.TOptional<Type.TString>;
                expectedOntologyFingerprint: Type.TOptional<Type.TString>;
                reason: Type.TString;
                body: Type.TOptional<Type.TString>;
                oldText: Type.TOptional<Type.TString>;
                newText: Type.TOptional<Type.TString>;
                replacements: Type.TOptional<Type.TArray<Type.TObject<{
                    oldText: Type.TString;
                    newText: Type.TString;
                }>>>;
                append: Type.TOptional<Type.TString>;
                prepend: Type.TOptional<Type.TString>;
            }>;
            output: Type.TObject<{
                requestId: Type.TString;
                state: Type.TUnion<[Type.TLiteral<"accepted">, Type.TLiteral<"published">, Type.TLiteral<"conflict">, Type.TLiteral<"rejected">]>;
                id: Type.TString;
                path: Type.TString;
                revision: Type.TInteger;
                hash: Type.TString;
                at: Type.TString;
                message: Type.TString;
                operation: Type.TOptional<Type.TUnion<[Type.TLiteral<"savePage">, Type.TLiteral<"remember">, Type.TLiteral<"editBody">, Type.TLiteral<"correct">, Type.TLiteral<"withdraw">, Type.TLiteral<"supersede">, Type.TLiteral<"merge">, Type.TLiteral<"unmerge">, Type.TLiteral<"recall">, Type.TLiteral<"createRelationship">, Type.TLiteral<"annotate">, Type.TLiteral<"extractSection">, Type.TLiteral<"reconcileEvidence">, Type.TLiteral<"publishBatch">]>>;
                items: Type.TOptional<Type.TArray<Type.TObject<{
                    key: Type.TString;
                    id: Type.TString;
                    path: Type.TString;
                    revision: Type.TInteger;
                    hash: Type.TString;
                }>>>;
                targetId: Type.TOptional<Type.TString>;
                replacementId: Type.TOptional<Type.TString>;
                reason: Type.TOptional<Type.TString>;
                impact: Type.TOptional<Type.TObject<{
                    items: Type.TArray<Type.TObject<{
                        id: Type.TString;
                        title: Type.TString;
                        kind: Type.TString;
                        direct: Type.TBoolean;
                    }>>;
                    total: Type.TInteger;
                    message: Type.TString;
                }>>;
                ontologyFingerprint: Type.TOptional<Type.TString>;
                indexed: Type.TLiteral<false>;
                git: Type.TOptional<Type.TObject<{
                    state: Type.TUnion<[Type.TLiteral<"pending">, Type.TLiteral<"unavailable">, Type.TLiteral<"committed">]>;
                    commit: Type.TOptional<Type.TString>;
                    message: Type.TString;
                }>>;
                gitToken: Type.TOptional<Type.TString>;
                budget: Type.TOptional<Type.TObject<{
                    limit: Type.TInteger;
                    actual: Type.TInteger;
                    largestSections: Type.TArray<Type.TObject<{
                        heading: Type.TString;
                        chars: Type.TInteger;
                    }>>;
                }>>;
            }>;
        };
        attach: {
            kind: "action";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: true;
                profiles: string[];
            };
            input: Type.TObject<{
                requestId: Type.TString;
                filename: Type.TString;
                mediaType: Type.TOptional<Type.TString>;
                attribution: Type.TString;
                offset: Type.TInteger;
                data: Type.TString;
                final: Type.TBoolean;
                expectedVaultId: Type.TOptional<Type.TString>;
            }>;
            output: Type.TObject<{
                requestId: Type.TString;
                state: Type.TUnion<[Type.TLiteral<"uploading">, Type.TLiteral<"completed">]>;
                receivedBytes: Type.TInteger;
                evidence: Type.TOptional<Type.TObject<{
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
            }>;
        };
        attach_file: {
            kind: "action";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: true;
                profiles: string[];
            };
            input: Type.TObject<{
                requestId: Type.TString;
                filePath: Type.TString;
                sha256: Type.TOptional<Type.TString>;
                filename: Type.TOptional<Type.TString>;
                mediaType: Type.TOptional<Type.TString>;
                attribution: Type.TString;
                expectedVaultId: Type.TOptional<Type.TString>;
            }>;
            output: Type.TObject<{
                requestId: Type.TString;
                state: Type.TUnion<[Type.TLiteral<"uploading">, Type.TLiteral<"completed">]>;
                receivedBytes: Type.TInteger;
                evidence: Type.TOptional<Type.TObject<{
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
            }>;
        };
        evidence_read: {
            kind: "query";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: false;
                profiles: string[];
            };
            input: Type.TObject<{
                id: Type.TString;
                path: Type.TString;
                sha256: Type.TString;
                startLine: Type.TOptional<Type.TInteger>;
                endLine: Type.TOptional<Type.TInteger>;
                offset: Type.TOptional<Type.TInteger>;
                maxChars: Type.TOptional<Type.TInteger>;
            }>;
            output: Type.TObject<{
                record: Type.TObject<{
                    id: Type.TString;
                    revision: Type.TInteger;
                    hash: Type.TString;
                }>;
                source: Type.TObject<{
                    filename: Type.TString;
                    sha256: Type.TString;
                    sourceKind: Type.TUnion<[Type.TLiteral<"vault">, Type.TLiteral<"library">]>;
                }>;
                range: Type.TObject<{
                    startLine: Type.TInteger;
                    endLine: Type.TInteger;
                }>;
                text: Type.TString;
                offset: Type.TInteger;
                verification: Type.TObject<{
                    hashMatches: Type.TBoolean;
                    rangeValid: Type.TBoolean;
                    anchorState: Type.TOptional<Type.TString>;
                    warning: Type.TOptional<Type.TString>;
                }>;
            }>;
        };
        correct: {
            kind: "action";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: true;
                profiles: string[];
            };
            input: Type.TObject<{
                requestId: Type.TString;
                id: Type.TString;
                expectedRevision: Type.TInteger;
                expectedHash: Type.TString;
                expectedVaultId: Type.TOptional<Type.TString>;
                expectedOntologyFingerprint: Type.TOptional<Type.TString>;
                reason: Type.TString;
                replacement: Type.TObject<{
                    kind: Type.TUnion<[Type.TLiteral<"claim">, Type.TLiteral<"relationship">]>;
                    title: Type.TString;
                    body: Type.TString;
                    claim_kind: Type.TOptional<Type.TUnion<[Type.TLiteral<"fact">, Type.TLiteral<"preference">, Type.TLiteral<"decision">, Type.TLiteral<"commitment">, Type.TLiteral<"event">, Type.TLiteral<"belief">]>>;
                    assertion_origin: Type.TOptional<Type.TUnion<[Type.TLiteral<"source">, Type.TLiteral<"user_belief">, Type.TLiteral<"agent_inference">]>>;
                    attribution: Type.TOptional<Type.TString>;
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
                    entities: Type.TOptional<Type.TArray<Type.TString>>;
                    dependencies: Type.TOptional<Type.TArray<Type.TString>>;
                    from: Type.TOptional<Type.TString>;
                    to: Type.TOptional<Type.TString>;
                    label: Type.TOptional<Type.TString>;
                    fields: Type.TOptional<Type.TRecord<"^.*$", Type.TUnknown>>;
                    occurred_at: Type.TOptional<Type.TString>;
                    due_at: Type.TOptional<Type.TString>;
                    valid_from: Type.TOptional<Type.TString>;
                    valid_until: Type.TOptional<Type.TString>;
                    expires_at: Type.TOptional<Type.TString>;
                    owner: Type.TOptional<Type.TString>;
                }>;
            }>;
            output: Type.TObject<{
                requestId: Type.TString;
                state: Type.TUnion<[Type.TLiteral<"accepted">, Type.TLiteral<"published">, Type.TLiteral<"conflict">, Type.TLiteral<"rejected">]>;
                id: Type.TString;
                path: Type.TString;
                revision: Type.TInteger;
                hash: Type.TString;
                at: Type.TString;
                message: Type.TString;
                operation: Type.TOptional<Type.TUnion<[Type.TLiteral<"savePage">, Type.TLiteral<"remember">, Type.TLiteral<"editBody">, Type.TLiteral<"correct">, Type.TLiteral<"withdraw">, Type.TLiteral<"supersede">, Type.TLiteral<"merge">, Type.TLiteral<"unmerge">, Type.TLiteral<"recall">, Type.TLiteral<"createRelationship">, Type.TLiteral<"annotate">, Type.TLiteral<"extractSection">, Type.TLiteral<"reconcileEvidence">, Type.TLiteral<"publishBatch">]>>;
                items: Type.TOptional<Type.TArray<Type.TObject<{
                    key: Type.TString;
                    id: Type.TString;
                    path: Type.TString;
                    revision: Type.TInteger;
                    hash: Type.TString;
                }>>>;
                targetId: Type.TOptional<Type.TString>;
                replacementId: Type.TOptional<Type.TString>;
                reason: Type.TOptional<Type.TString>;
                impact: Type.TOptional<Type.TObject<{
                    items: Type.TArray<Type.TObject<{
                        id: Type.TString;
                        title: Type.TString;
                        kind: Type.TString;
                        direct: Type.TBoolean;
                    }>>;
                    total: Type.TInteger;
                    message: Type.TString;
                }>>;
                ontologyFingerprint: Type.TOptional<Type.TString>;
                indexed: Type.TLiteral<false>;
                git: Type.TOptional<Type.TObject<{
                    state: Type.TUnion<[Type.TLiteral<"pending">, Type.TLiteral<"unavailable">, Type.TLiteral<"committed">]>;
                    commit: Type.TOptional<Type.TString>;
                    message: Type.TString;
                }>>;
                gitToken: Type.TOptional<Type.TString>;
                budget: Type.TOptional<Type.TObject<{
                    limit: Type.TInteger;
                    actual: Type.TInteger;
                    largestSections: Type.TArray<Type.TObject<{
                        heading: Type.TString;
                        chars: Type.TInteger;
                    }>>;
                }>>;
            }>;
        };
        withdraw: {
            kind: "action";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: true;
                profiles: string[];
            };
            input: Type.TObject<{
                requestId: Type.TString;
                id: Type.TString;
                expectedRevision: Type.TOptional<Type.TInteger>;
                expectedHash: Type.TOptional<Type.TString>;
                expectedVaultId: Type.TOptional<Type.TString>;
                reason: Type.TString;
            }>;
            output: Type.TObject<{
                requestId: Type.TString;
                state: Type.TUnion<[Type.TLiteral<"accepted">, Type.TLiteral<"published">, Type.TLiteral<"conflict">, Type.TLiteral<"rejected">]>;
                id: Type.TString;
                path: Type.TString;
                revision: Type.TInteger;
                hash: Type.TString;
                at: Type.TString;
                message: Type.TString;
                operation: Type.TOptional<Type.TUnion<[Type.TLiteral<"savePage">, Type.TLiteral<"remember">, Type.TLiteral<"editBody">, Type.TLiteral<"correct">, Type.TLiteral<"withdraw">, Type.TLiteral<"supersede">, Type.TLiteral<"merge">, Type.TLiteral<"unmerge">, Type.TLiteral<"recall">, Type.TLiteral<"createRelationship">, Type.TLiteral<"annotate">, Type.TLiteral<"extractSection">, Type.TLiteral<"reconcileEvidence">, Type.TLiteral<"publishBatch">]>>;
                items: Type.TOptional<Type.TArray<Type.TObject<{
                    key: Type.TString;
                    id: Type.TString;
                    path: Type.TString;
                    revision: Type.TInteger;
                    hash: Type.TString;
                }>>>;
                targetId: Type.TOptional<Type.TString>;
                replacementId: Type.TOptional<Type.TString>;
                reason: Type.TOptional<Type.TString>;
                impact: Type.TOptional<Type.TObject<{
                    items: Type.TArray<Type.TObject<{
                        id: Type.TString;
                        title: Type.TString;
                        kind: Type.TString;
                        direct: Type.TBoolean;
                    }>>;
                    total: Type.TInteger;
                    message: Type.TString;
                }>>;
                ontologyFingerprint: Type.TOptional<Type.TString>;
                indexed: Type.TLiteral<false>;
                git: Type.TOptional<Type.TObject<{
                    state: Type.TUnion<[Type.TLiteral<"pending">, Type.TLiteral<"unavailable">, Type.TLiteral<"committed">]>;
                    commit: Type.TOptional<Type.TString>;
                    message: Type.TString;
                }>>;
                gitToken: Type.TOptional<Type.TString>;
                budget: Type.TOptional<Type.TObject<{
                    limit: Type.TInteger;
                    actual: Type.TInteger;
                    largestSections: Type.TArray<Type.TObject<{
                        heading: Type.TString;
                        chars: Type.TInteger;
                    }>>;
                }>>;
            }>;
        };
        create_claim: {
            kind: "action";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: true;
                profiles: string[];
            };
            input: Type.TObject<{
                requestId: Type.TString;
                expectedVaultId: Type.TOptional<Type.TString>;
                expectedOntologyFingerprint: Type.TString;
                attribution: Type.TOptional<Type.TString>;
                claim: Type.TObject<{
                    kind: Type.TUnion<[Type.TLiteral<"fact">, Type.TLiteral<"preference">, Type.TLiteral<"decision">, Type.TLiteral<"commitment">, Type.TLiteral<"event">, Type.TLiteral<"belief">]>;
                    text: Type.TString;
                    entities: Type.TOptional<Type.TArray<Type.TString>>;
                    origin: Type.TOptional<Type.TUnion<[Type.TLiteral<"source">, Type.TLiteral<"user_belief">, Type.TLiteral<"agent_inference">]>>;
                    subject: Type.TOptional<Type.TString>;
                    about: Type.TOptional<Type.TString>;
                    inferSubject: Type.TOptional<Type.TBoolean>;
                    occurredAt: Type.TOptional<Type.TString>;
                    dueAt: Type.TOptional<Type.TString>;
                    validFrom: Type.TOptional<Type.TString>;
                    validUntil: Type.TOptional<Type.TString>;
                    expiresAt: Type.TOptional<Type.TString>;
                    owner: Type.TOptional<Type.TString>;
                    attribution: Type.TOptional<Type.TString>;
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
                    dependencies: Type.TOptional<Type.TArray<Type.TString>>;
                }>;
            }>;
            output: Type.TObject<{
                ok: Type.TBoolean;
                receipt: Type.TObject<{
                    requestId: Type.TString;
                    state: Type.TUnion<[Type.TLiteral<"accepted">, Type.TLiteral<"published">, Type.TLiteral<"conflict">, Type.TLiteral<"rejected">]>;
                    id: Type.TString;
                    path: Type.TString;
                    revision: Type.TInteger;
                    hash: Type.TString;
                    at: Type.TString;
                    message: Type.TString;
                    operation: Type.TOptional<Type.TUnion<[Type.TLiteral<"savePage">, Type.TLiteral<"remember">, Type.TLiteral<"editBody">, Type.TLiteral<"correct">, Type.TLiteral<"withdraw">, Type.TLiteral<"supersede">, Type.TLiteral<"merge">, Type.TLiteral<"unmerge">, Type.TLiteral<"recall">, Type.TLiteral<"createRelationship">, Type.TLiteral<"annotate">, Type.TLiteral<"extractSection">, Type.TLiteral<"reconcileEvidence">, Type.TLiteral<"publishBatch">]>>;
                    items: Type.TOptional<Type.TArray<Type.TObject<{
                        key: Type.TString;
                        id: Type.TString;
                        path: Type.TString;
                        revision: Type.TInteger;
                        hash: Type.TString;
                    }>>>;
                    targetId: Type.TOptional<Type.TString>;
                    replacementId: Type.TOptional<Type.TString>;
                    reason: Type.TOptional<Type.TString>;
                    impact: Type.TOptional<Type.TObject<{
                        items: Type.TArray<Type.TObject<{
                            id: Type.TString;
                            title: Type.TString;
                            kind: Type.TString;
                            direct: Type.TBoolean;
                        }>>;
                        total: Type.TInteger;
                        message: Type.TString;
                    }>>;
                    ontologyFingerprint: Type.TOptional<Type.TString>;
                    indexed: Type.TLiteral<false>;
                    git: Type.TOptional<Type.TObject<{
                        state: Type.TUnion<[Type.TLiteral<"pending">, Type.TLiteral<"unavailable">, Type.TLiteral<"committed">]>;
                        commit: Type.TOptional<Type.TString>;
                        message: Type.TString;
                    }>>;
                    gitToken: Type.TOptional<Type.TString>;
                    budget: Type.TOptional<Type.TObject<{
                        limit: Type.TInteger;
                        actual: Type.TInteger;
                        largestSections: Type.TArray<Type.TObject<{
                            heading: Type.TString;
                            chars: Type.TInteger;
                        }>>;
                    }>>;
                }>;
                id: Type.TString;
                recordIds: Type.TArray<Type.TString>;
                decisions: Type.TArray<Type.TObject<{
                    key: Type.TString;
                    id: Type.TString;
                    subject: Type.TUnion<[Type.TLiteral<"attached">, Type.TLiteral<"inferred">, Type.TLiteral<"explicit">, Type.TLiteral<"none">, Type.TLiteral<"ambiguous">, Type.TLiteral<"missing">]>;
                    subjectId: Type.TOptional<Type.TString>;
                    duplicateOf: Type.TOptional<Type.TString>;
                }>>;
            }>;
        };
        create_relationship: {
            kind: "action";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: true;
                profiles: string[];
            };
            input: Type.TObject<{
                requestId: Type.TString;
                expectedVaultId: Type.TOptional<Type.TString>;
                expectedOntologyFingerprint: Type.TString;
                relationship: Type.TObject<{
                    type: Type.TString;
                    label: Type.TString;
                    from: Type.TString;
                    to: Type.TString;
                    fields: Type.TOptional<Type.TRecord<"^.*$", Type.TUnknown>>;
                    validFrom: Type.TOptional<Type.TString>;
                    validUntil: Type.TOptional<Type.TString>;
                    expiresAt: Type.TOptional<Type.TString>;
                    attribution: Type.TString;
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
                }>;
            }>;
            output: Type.TObject<{
                ok: Type.TBoolean;
                receipt: Type.TObject<{
                    requestId: Type.TString;
                    state: Type.TUnion<[Type.TLiteral<"accepted">, Type.TLiteral<"published">, Type.TLiteral<"conflict">, Type.TLiteral<"rejected">]>;
                    id: Type.TString;
                    path: Type.TString;
                    revision: Type.TInteger;
                    hash: Type.TString;
                    at: Type.TString;
                    message: Type.TString;
                    operation: Type.TOptional<Type.TUnion<[Type.TLiteral<"savePage">, Type.TLiteral<"remember">, Type.TLiteral<"editBody">, Type.TLiteral<"correct">, Type.TLiteral<"withdraw">, Type.TLiteral<"supersede">, Type.TLiteral<"merge">, Type.TLiteral<"unmerge">, Type.TLiteral<"recall">, Type.TLiteral<"createRelationship">, Type.TLiteral<"annotate">, Type.TLiteral<"extractSection">, Type.TLiteral<"reconcileEvidence">, Type.TLiteral<"publishBatch">]>>;
                    items: Type.TOptional<Type.TArray<Type.TObject<{
                        key: Type.TString;
                        id: Type.TString;
                        path: Type.TString;
                        revision: Type.TInteger;
                        hash: Type.TString;
                    }>>>;
                    targetId: Type.TOptional<Type.TString>;
                    replacementId: Type.TOptional<Type.TString>;
                    reason: Type.TOptional<Type.TString>;
                    impact: Type.TOptional<Type.TObject<{
                        items: Type.TArray<Type.TObject<{
                            id: Type.TString;
                            title: Type.TString;
                            kind: Type.TString;
                            direct: Type.TBoolean;
                        }>>;
                        total: Type.TInteger;
                        message: Type.TString;
                    }>>;
                    ontologyFingerprint: Type.TOptional<Type.TString>;
                    indexed: Type.TLiteral<false>;
                    git: Type.TOptional<Type.TObject<{
                        state: Type.TUnion<[Type.TLiteral<"pending">, Type.TLiteral<"unavailable">, Type.TLiteral<"committed">]>;
                        commit: Type.TOptional<Type.TString>;
                        message: Type.TString;
                    }>>;
                    gitToken: Type.TOptional<Type.TString>;
                    budget: Type.TOptional<Type.TObject<{
                        limit: Type.TInteger;
                        actual: Type.TInteger;
                        largestSections: Type.TArray<Type.TObject<{
                            heading: Type.TString;
                            chars: Type.TInteger;
                        }>>;
                    }>>;
                }>;
                id: Type.TString;
            }>;
        };
        publish_batch: {
            kind: "action";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: true;
                profiles: string[];
            };
            input: Type.TObject<{
                requestId: Type.TString;
                expectedVaultId: Type.TString;
                expectedOntologyFingerprint: Type.TString;
                source: Type.TOptional<Type.TObject<{
                    provider: Type.TString;
                    key: Type.TString;
                    sha256: Type.TString;
                }>>;
                expectedPreviousRequestId: Type.TOptional<Type.TString>;
                items: Type.TArray<Type.TObject<{
                    key: Type.TString;
                    kind: Type.TUnion<[Type.TLiteral<"page">, Type.TLiteral<"claim">, Type.TLiteral<"relationship">]>;
                    input: Type.TObject<{}>;
                }>>;
            }>;
            output: Type.TObject<{
                ok: Type.TBoolean;
                receipt: Type.TObject<{
                    requestId: Type.TString;
                    state: Type.TUnion<[Type.TLiteral<"accepted">, Type.TLiteral<"published">, Type.TLiteral<"conflict">, Type.TLiteral<"rejected">]>;
                    id: Type.TString;
                    path: Type.TString;
                    revision: Type.TInteger;
                    hash: Type.TString;
                    at: Type.TString;
                    message: Type.TString;
                    operation: Type.TOptional<Type.TUnion<[Type.TLiteral<"savePage">, Type.TLiteral<"remember">, Type.TLiteral<"editBody">, Type.TLiteral<"correct">, Type.TLiteral<"withdraw">, Type.TLiteral<"supersede">, Type.TLiteral<"merge">, Type.TLiteral<"unmerge">, Type.TLiteral<"recall">, Type.TLiteral<"createRelationship">, Type.TLiteral<"annotate">, Type.TLiteral<"extractSection">, Type.TLiteral<"reconcileEvidence">, Type.TLiteral<"publishBatch">]>>;
                    items: Type.TOptional<Type.TArray<Type.TObject<{
                        key: Type.TString;
                        id: Type.TString;
                        path: Type.TString;
                        revision: Type.TInteger;
                        hash: Type.TString;
                    }>>>;
                    targetId: Type.TOptional<Type.TString>;
                    replacementId: Type.TOptional<Type.TString>;
                    reason: Type.TOptional<Type.TString>;
                    impact: Type.TOptional<Type.TObject<{
                        items: Type.TArray<Type.TObject<{
                            id: Type.TString;
                            title: Type.TString;
                            kind: Type.TString;
                            direct: Type.TBoolean;
                        }>>;
                        total: Type.TInteger;
                        message: Type.TString;
                    }>>;
                    ontologyFingerprint: Type.TOptional<Type.TString>;
                    indexed: Type.TLiteral<false>;
                    git: Type.TOptional<Type.TObject<{
                        state: Type.TUnion<[Type.TLiteral<"pending">, Type.TLiteral<"unavailable">, Type.TLiteral<"committed">]>;
                        commit: Type.TOptional<Type.TString>;
                        message: Type.TString;
                    }>>;
                    gitToken: Type.TOptional<Type.TString>;
                    budget: Type.TOptional<Type.TObject<{
                        limit: Type.TInteger;
                        actual: Type.TInteger;
                        largestSections: Type.TArray<Type.TObject<{
                            heading: Type.TString;
                            chars: Type.TInteger;
                        }>>;
                    }>>;
                }>;
                report: Type.TObject<{
                    items: Type.TArray<Type.TObject<{
                        key: Type.TString;
                        kind: Type.TUnion<[Type.TLiteral<"page">, Type.TLiteral<"claim">, Type.TLiteral<"relationship">]>;
                        id: Type.TString;
                        revision: Type.TInteger;
                        hash: Type.TString;
                    }>>;
                    source: Type.TOptional<Type.TObject<{
                        state: Type.TUnion<[Type.TLiteral<"missing">, Type.TLiteral<"unchanged">, Type.TLiteral<"changed">]>;
                        requestId: Type.TString;
                    }>>;
                }>;
            }>;
        };
        source_check: {
            kind: "query";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: false;
                profiles: string[];
            };
            input: Type.TObject<{
                provider: Type.TString;
                key: Type.TString;
                sha256: Type.TString;
            }>;
            output: Type.TObject<{
                state: Type.TUnion<[Type.TLiteral<"missing">, Type.TLiteral<"unchanged">, Type.TLiteral<"changed">]>;
                receipt: Type.TUnion<[Type.TObject<{
                    requestId: Type.TString;
                    state: Type.TUnion<[Type.TLiteral<"accepted">, Type.TLiteral<"published">, Type.TLiteral<"conflict">, Type.TLiteral<"rejected">]>;
                    id: Type.TString;
                    path: Type.TString;
                    revision: Type.TInteger;
                    hash: Type.TString;
                    at: Type.TString;
                    message: Type.TString;
                    operation: Type.TOptional<Type.TUnion<[Type.TLiteral<"savePage">, Type.TLiteral<"remember">, Type.TLiteral<"editBody">, Type.TLiteral<"correct">, Type.TLiteral<"withdraw">, Type.TLiteral<"supersede">, Type.TLiteral<"merge">, Type.TLiteral<"unmerge">, Type.TLiteral<"recall">, Type.TLiteral<"createRelationship">, Type.TLiteral<"annotate">, Type.TLiteral<"extractSection">, Type.TLiteral<"reconcileEvidence">, Type.TLiteral<"publishBatch">]>>;
                    items: Type.TOptional<Type.TArray<Type.TObject<{
                        key: Type.TString;
                        id: Type.TString;
                        path: Type.TString;
                        revision: Type.TInteger;
                        hash: Type.TString;
                    }>>>;
                    targetId: Type.TOptional<Type.TString>;
                    replacementId: Type.TOptional<Type.TString>;
                    reason: Type.TOptional<Type.TString>;
                    impact: Type.TOptional<Type.TObject<{
                        items: Type.TArray<Type.TObject<{
                            id: Type.TString;
                            title: Type.TString;
                            kind: Type.TString;
                            direct: Type.TBoolean;
                        }>>;
                        total: Type.TInteger;
                        message: Type.TString;
                    }>>;
                    ontologyFingerprint: Type.TOptional<Type.TString>;
                    indexed: Type.TLiteral<false>;
                    git: Type.TOptional<Type.TObject<{
                        state: Type.TUnion<[Type.TLiteral<"pending">, Type.TLiteral<"unavailable">, Type.TLiteral<"committed">]>;
                        commit: Type.TOptional<Type.TString>;
                        message: Type.TString;
                    }>>;
                    gitToken: Type.TOptional<Type.TString>;
                    budget: Type.TOptional<Type.TObject<{
                        limit: Type.TInteger;
                        actual: Type.TInteger;
                        largestSections: Type.TArray<Type.TObject<{
                            heading: Type.TString;
                            chars: Type.TInteger;
                        }>>;
                    }>>;
                }>, Type.TNull]>;
                message: Type.TString;
            }>;
        };
        annotate: {
            kind: "action";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: true;
                profiles: string[];
            };
            input: Type.TObject<{
                requestId: Type.TString;
                id: Type.TString;
                expectedRevision: Type.TInteger;
                expectedHash: Type.TString;
                expectedVaultId: Type.TOptional<Type.TString>;
                expectedOntologyFingerprint: Type.TOptional<Type.TString>;
                annotations: Type.TOptional<Type.TObject<{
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
                }>>;
                entities: Type.TOptional<Type.TArray<Type.TString>>;
                addEvidence: Type.TOptional<Type.TArray<Type.TObject<{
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
                aliases: Type.TOptional<Type.TObject<{
                    add: Type.TOptional<Type.TArray<Type.TString>>;
                    remove: Type.TOptional<Type.TArray<Type.TString>>;
                }>>;
                reason: Type.TString;
            }>;
            output: Type.TObject<{
                ok: Type.TBoolean;
                receipt: Type.TObject<{
                    requestId: Type.TString;
                    state: Type.TUnion<[Type.TLiteral<"accepted">, Type.TLiteral<"published">, Type.TLiteral<"conflict">, Type.TLiteral<"rejected">]>;
                    id: Type.TString;
                    path: Type.TString;
                    revision: Type.TInteger;
                    hash: Type.TString;
                    at: Type.TString;
                    message: Type.TString;
                    operation: Type.TOptional<Type.TUnion<[Type.TLiteral<"savePage">, Type.TLiteral<"remember">, Type.TLiteral<"editBody">, Type.TLiteral<"correct">, Type.TLiteral<"withdraw">, Type.TLiteral<"supersede">, Type.TLiteral<"merge">, Type.TLiteral<"unmerge">, Type.TLiteral<"recall">, Type.TLiteral<"createRelationship">, Type.TLiteral<"annotate">, Type.TLiteral<"extractSection">, Type.TLiteral<"reconcileEvidence">, Type.TLiteral<"publishBatch">]>>;
                    items: Type.TOptional<Type.TArray<Type.TObject<{
                        key: Type.TString;
                        id: Type.TString;
                        path: Type.TString;
                        revision: Type.TInteger;
                        hash: Type.TString;
                    }>>>;
                    targetId: Type.TOptional<Type.TString>;
                    replacementId: Type.TOptional<Type.TString>;
                    reason: Type.TOptional<Type.TString>;
                    impact: Type.TOptional<Type.TObject<{
                        items: Type.TArray<Type.TObject<{
                            id: Type.TString;
                            title: Type.TString;
                            kind: Type.TString;
                            direct: Type.TBoolean;
                        }>>;
                        total: Type.TInteger;
                        message: Type.TString;
                    }>>;
                    ontologyFingerprint: Type.TOptional<Type.TString>;
                    indexed: Type.TLiteral<false>;
                    git: Type.TOptional<Type.TObject<{
                        state: Type.TUnion<[Type.TLiteral<"pending">, Type.TLiteral<"unavailable">, Type.TLiteral<"committed">]>;
                        commit: Type.TOptional<Type.TString>;
                        message: Type.TString;
                    }>>;
                    gitToken: Type.TOptional<Type.TString>;
                    budget: Type.TOptional<Type.TObject<{
                        limit: Type.TInteger;
                        actual: Type.TInteger;
                        largestSections: Type.TArray<Type.TObject<{
                            heading: Type.TString;
                            chars: Type.TInteger;
                        }>>;
                    }>>;
                }>;
                id: Type.TString;
            }>;
        };
        extract_section: {
            kind: "action";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: true;
                profiles: string[];
            };
            input: Type.TObject<{
                requestId: Type.TString;
                expectedVaultId: Type.TString;
                expectedOntologyFingerprint: Type.TString;
                source: Type.TObject<{
                    id: Type.TString;
                    expectedRevision: Type.TInteger;
                    expectedHash: Type.TString;
                }>;
                sectionStart: Type.TInteger;
                destination: Type.TUnion<[Type.TObject<{
                    id: Type.TString;
                    expectedRevision: Type.TInteger;
                    expectedHash: Type.TString;
                }>, Type.TObject<{
                    title: Type.TString;
                    type: Type.TString;
                    aliases: Type.TOptional<Type.TArray<Type.TString>>;
                }>]>;
                summary: Type.TString;
                reason: Type.TString;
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
            }>;
            output: Type.TObject<{
                ok: Type.TBoolean;
                receipt: Type.TObject<{
                    requestId: Type.TString;
                    state: Type.TUnion<[Type.TLiteral<"accepted">, Type.TLiteral<"published">, Type.TLiteral<"conflict">, Type.TLiteral<"rejected">]>;
                    id: Type.TString;
                    path: Type.TString;
                    revision: Type.TInteger;
                    hash: Type.TString;
                    at: Type.TString;
                    message: Type.TString;
                    operation: Type.TOptional<Type.TUnion<[Type.TLiteral<"savePage">, Type.TLiteral<"remember">, Type.TLiteral<"editBody">, Type.TLiteral<"correct">, Type.TLiteral<"withdraw">, Type.TLiteral<"supersede">, Type.TLiteral<"merge">, Type.TLiteral<"unmerge">, Type.TLiteral<"recall">, Type.TLiteral<"createRelationship">, Type.TLiteral<"annotate">, Type.TLiteral<"extractSection">, Type.TLiteral<"reconcileEvidence">, Type.TLiteral<"publishBatch">]>>;
                    items: Type.TOptional<Type.TArray<Type.TObject<{
                        key: Type.TString;
                        id: Type.TString;
                        path: Type.TString;
                        revision: Type.TInteger;
                        hash: Type.TString;
                    }>>>;
                    targetId: Type.TOptional<Type.TString>;
                    replacementId: Type.TOptional<Type.TString>;
                    reason: Type.TOptional<Type.TString>;
                    impact: Type.TOptional<Type.TObject<{
                        items: Type.TArray<Type.TObject<{
                            id: Type.TString;
                            title: Type.TString;
                            kind: Type.TString;
                            direct: Type.TBoolean;
                        }>>;
                        total: Type.TInteger;
                        message: Type.TString;
                    }>>;
                    ontologyFingerprint: Type.TOptional<Type.TString>;
                    indexed: Type.TLiteral<false>;
                    git: Type.TOptional<Type.TObject<{
                        state: Type.TUnion<[Type.TLiteral<"pending">, Type.TLiteral<"unavailable">, Type.TLiteral<"committed">]>;
                        commit: Type.TOptional<Type.TString>;
                        message: Type.TString;
                    }>>;
                    gitToken: Type.TOptional<Type.TString>;
                    budget: Type.TOptional<Type.TObject<{
                        limit: Type.TInteger;
                        actual: Type.TInteger;
                        largestSections: Type.TArray<Type.TObject<{
                            heading: Type.TString;
                            chars: Type.TInteger;
                        }>>;
                    }>>;
                }>;
                report: Type.TObject<{
                    sourceId: Type.TString;
                    destinationId: Type.TString;
                    heading: Type.TString;
                    movedChars: Type.TInteger;
                    carriedEvidence: Type.TInteger;
                    relinkedClaims: Type.TInteger;
                }>;
            }>;
        };
        reconcile_evidence: {
            kind: "action";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: true;
                profiles: string[];
            };
            input: Type.TObject<{
                requestId: Type.TString;
                id: Type.TString;
                expectedRevision: Type.TInteger;
                expectedHash: Type.TString;
                expectedVaultId: Type.TString;
                expectedOntologyFingerprint: Type.TString;
                reason: Type.TString;
                dryRun: Type.TBoolean;
                representation: Type.TUnion<[Type.TLiteral<"compact">, Type.TLiteral<"expanded">]>;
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
            }>;
            output: Type.TUnion<[Type.TObject<{
                state: Type.TLiteral<"preview">;
                id: Type.TString;
                revision: Type.TInteger;
                hash: Type.TString;
                beforeBytes: Type.TInteger;
                afterBytes: Type.TInteger;
                descriptors: Type.TInteger;
                beforeEvidence: Type.TInteger;
                afterEvidence: Type.TInteger;
                representation: Type.TUnion<[Type.TLiteral<"compact">, Type.TLiteral<"expanded">]>;
            }>, Type.TObject<{
                ok: Type.TBoolean;
                receipt: Type.TObject<{
                    requestId: Type.TString;
                    state: Type.TUnion<[Type.TLiteral<"accepted">, Type.TLiteral<"published">, Type.TLiteral<"conflict">, Type.TLiteral<"rejected">]>;
                    id: Type.TString;
                    path: Type.TString;
                    revision: Type.TInteger;
                    hash: Type.TString;
                    at: Type.TString;
                    message: Type.TString;
                    operation: Type.TOptional<Type.TUnion<[Type.TLiteral<"savePage">, Type.TLiteral<"remember">, Type.TLiteral<"editBody">, Type.TLiteral<"correct">, Type.TLiteral<"withdraw">, Type.TLiteral<"supersede">, Type.TLiteral<"merge">, Type.TLiteral<"unmerge">, Type.TLiteral<"recall">, Type.TLiteral<"createRelationship">, Type.TLiteral<"annotate">, Type.TLiteral<"extractSection">, Type.TLiteral<"reconcileEvidence">, Type.TLiteral<"publishBatch">]>>;
                    items: Type.TOptional<Type.TArray<Type.TObject<{
                        key: Type.TString;
                        id: Type.TString;
                        path: Type.TString;
                        revision: Type.TInteger;
                        hash: Type.TString;
                    }>>>;
                    targetId: Type.TOptional<Type.TString>;
                    replacementId: Type.TOptional<Type.TString>;
                    reason: Type.TOptional<Type.TString>;
                    impact: Type.TOptional<Type.TObject<{
                        items: Type.TArray<Type.TObject<{
                            id: Type.TString;
                            title: Type.TString;
                            kind: Type.TString;
                            direct: Type.TBoolean;
                        }>>;
                        total: Type.TInteger;
                        message: Type.TString;
                    }>>;
                    ontologyFingerprint: Type.TOptional<Type.TString>;
                    indexed: Type.TLiteral<false>;
                    git: Type.TOptional<Type.TObject<{
                        state: Type.TUnion<[Type.TLiteral<"pending">, Type.TLiteral<"unavailable">, Type.TLiteral<"committed">]>;
                        commit: Type.TOptional<Type.TString>;
                        message: Type.TString;
                    }>>;
                    gitToken: Type.TOptional<Type.TString>;
                    budget: Type.TOptional<Type.TObject<{
                        limit: Type.TInteger;
                        actual: Type.TInteger;
                        largestSections: Type.TArray<Type.TObject<{
                            heading: Type.TString;
                            chars: Type.TInteger;
                        }>>;
                    }>>;
                }>;
                report: Type.TObject<{
                    id: Type.TString;
                    representation: Type.TUnion<[Type.TLiteral<"compact">, Type.TLiteral<"expanded">]>;
                    beforeEvidence: Type.TInteger;
                    afterEvidence: Type.TInteger;
                }>;
            }>]>;
        };
        explore: {
            kind: "query";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: false;
                profiles: string[];
            };
            input: Type.TObject<{
                scope: Type.TOptional<Type.TUnion<[Type.TLiteral<"all">, Type.TLiteral<"vault">, Type.TLiteral<"library">]>>;
                id: Type.TOptional<Type.TString>;
                limit: Type.TOptional<Type.TInteger>;
                minScore: Type.TOptional<Type.TNumber>;
                offset: Type.TOptional<Type.TInteger>;
                view: Type.TOptional<Type.TUnion<[Type.TLiteral<"auto">, Type.TLiteral<"clusters">, Type.TLiteral<"nodes">, Type.TLiteral<"ego">]>>;
                depth: Type.TOptional<Type.TInteger>;
                fromPageId: Type.TOptional<Type.TString>;
                format: Type.TOptional<Type.TUnion<[Type.TLiteral<"full">, Type.TLiteral<"compact">]>>;
                includeLayout: Type.TOptional<Type.TBoolean>;
            }>;
            output: Type.TUnion<[Type.TObject<{
                scope: Type.TUnion<[Type.TLiteral<"all">, Type.TLiteral<"vault">, Type.TLiteral<"library">]>;
                nodes: Type.TArray<Type.TObject<{
                    id: Type.TString;
                    sourceKind: Type.TUnion<[Type.TLiteral<"vault">, Type.TLiteral<"library">]>;
                    title: Type.TString;
                    degree: Type.TInteger;
                    nodeKind: Type.TOptional<Type.TUnion<[Type.TLiteral<"node">, Type.TLiteral<"cluster">]>>;
                    memberCount: Type.TOptional<Type.TInteger>;
                    communityId: Type.TOptional<Type.TString>;
                    topTerms: Type.TOptional<Type.TArray<Type.TString>>;
                    recordKind: Type.TOptional<Type.TUnion<[Type.TLiteral<"page">, Type.TLiteral<"claim">, Type.TLiteral<"library">, Type.TLiteral<"cluster">]>>;
                    recordType: Type.TOptional<Type.TString>;
                    claimCount: Type.TOptional<Type.TInteger>;
                }>>;
                edges: Type.TArray<Type.TObject<{
                    from: Type.TString;
                    to: Type.TString;
                    score: Type.TNumber;
                    terms: Type.TArray<Type.TObject<{
                        term: Type.TString;
                        score: Type.TNumber;
                    }>>;
                    weight: Type.TOptional<Type.TInteger>;
                    edgeKind: Type.TOptional<Type.TUnion<[Type.TLiteral<"shared_claims">, Type.TLiteral<"semantic">, Type.TLiteral<"claim_entity">, Type.TLiteral<"claim_relation">, Type.TLiteral<"shared_pages">]>>;
                    relation: Type.TOptional<Type.TString>;
                }>>;
                total: Type.TInteger;
                offset: Type.TInteger;
                nextOffset: Type.TUnion<[Type.TInteger, Type.TNull]>;
                level: Type.TOptional<Type.TUnion<[Type.TLiteral<"nodes">, Type.TLiteral<"clusters">, Type.TLiteral<"subgraph">, Type.TLiteral<"ego">]>>;
                focusId: Type.TOptional<Type.TString>;
                depth: Type.TOptional<Type.TInteger>;
                returnPageId: Type.TOptional<Type.TString>;
                graphVersion: Type.TOptional<Type.TInteger>;
                totalRecords: Type.TOptional<Type.TInteger>;
                effectiveMinScore: Type.TOptional<Type.TNumber>;
                graphModel: Type.TOptional<Type.TUnion<[Type.TLiteral<"page">, Type.TLiteral<"document">]>>;
                excludedClaimCount: Type.TOptional<Type.TInteger>;
                degraded: Type.TOptional<Type.TBoolean>;
                degradedReason: Type.TOptional<Type.TUnion<[Type.TLiteral<"budget_capped">, Type.TLiteral<"graph_indexing">, Type.TLiteral<"stale_cache">]>>;
                hint: Type.TOptional<Type.TString>;
                layout: Type.TOptional<Type.TObject<{
                    version: Type.TInteger;
                    algoVersion: Type.TInteger;
                    width: Type.TInteger;
                    height: Type.TInteger;
                    cached: Type.TBoolean;
                    coords: Type.TArray<Type.TInteger>;
                }>>;
            }>, Type.TObject<{
                format: Type.TLiteral<"compact">;
                scope: Type.TUnion<[Type.TLiteral<"all">, Type.TLiteral<"vault">, Type.TLiteral<"library">]>;
                nodes: Type.TArray<Type.TUnion<[Type.TTuple<[Type.TString, Type.TUnion<[Type.TLiteral<"vp">, Type.TLiteral<"vc">, Type.TLiteral<"vm">, Type.TLiteral<"ll">, Type.TLiteral<"lc">]>, Type.TString, Type.TInteger]>, Type.TTuple<[Type.TString, Type.TUnion<[Type.TLiteral<"vp">, Type.TLiteral<"vc">, Type.TLiteral<"vm">, Type.TLiteral<"ll">, Type.TLiteral<"lc">]>, Type.TString, Type.TInteger, Type.TUnion<[Type.TInteger, Type.TString]>]>]>>;
                edges: Type.TArray<Type.TUnion<[Type.TTuple<[Type.TInteger, Type.TInteger, Type.TNumber]>, Type.TTuple<[Type.TInteger, Type.TInteger, Type.TNumber, Type.TString]>]>>;
                total: Type.TInteger;
                offset: Type.TInteger;
                nextOffset: Type.TUnion<[Type.TInteger, Type.TNull]>;
                level: Type.TOptional<Type.TUnion<[Type.TLiteral<"nodes">, Type.TLiteral<"clusters">, Type.TLiteral<"subgraph">, Type.TLiteral<"ego">]>>;
                focusId: Type.TOptional<Type.TString>;
                depth: Type.TOptional<Type.TInteger>;
                returnPageId: Type.TOptional<Type.TString>;
                graphVersion: Type.TOptional<Type.TInteger>;
                totalRecords: Type.TOptional<Type.TInteger>;
                effectiveMinScore: Type.TOptional<Type.TNumber>;
                graphModel: Type.TOptional<Type.TUnion<[Type.TLiteral<"page">, Type.TLiteral<"document">]>>;
                excludedClaimCount: Type.TOptional<Type.TInteger>;
                degraded: Type.TOptional<Type.TBoolean>;
                degradedReason: Type.TOptional<Type.TUnion<[Type.TLiteral<"budget_capped">, Type.TLiteral<"graph_indexing">, Type.TLiteral<"stale_cache">]>>;
                hint: Type.TOptional<Type.TString>;
                layout: Type.TOptional<Type.TObject<{
                    version: Type.TInteger;
                    algoVersion: Type.TInteger;
                    width: Type.TInteger;
                    height: Type.TInteger;
                    cached: Type.TBoolean;
                    coords: Type.TArray<Type.TInteger>;
                }>>;
            }>, Type.TObject<{
                scope: Type.TUnion<[Type.TLiteral<"all">, Type.TLiteral<"vault">, Type.TLiteral<"library">]>;
                node: Type.TUnion<[Type.TObject<{
                    id: Type.TString;
                    sourceKind: Type.TUnion<[Type.TLiteral<"vault">, Type.TLiteral<"library">]>;
                    title: Type.TString;
                }>, Type.TNull]>;
                neighbors: Type.TArray<Type.TObject<{
                    id: Type.TString;
                    sourceKind: Type.TUnion<[Type.TLiteral<"vault">, Type.TLiteral<"library">]>;
                    title: Type.TString;
                    score: Type.TNumber;
                    terms: Type.TArray<Type.TObject<{
                        term: Type.TString;
                        score: Type.TNumber;
                    }>>;
                }>>;
            }>]>;
        };
        explore_evidence: {
            kind: "query";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: false;
                profiles: string[];
            };
            input: Type.TObject<{
                fromId: Type.TString;
                toId: Type.TString;
                term: Type.TOptional<Type.TString>;
                limit: Type.TOptional<Type.TInteger>;
            }>;
            output: Type.TObject<{
                term: Type.TString;
                from: Type.TArray<Type.TObject<{
                    chunkId: Type.TString;
                    path: Type.TString;
                    startLine: Type.TInteger;
                    endLine: Type.TInteger;
                    text: Type.TString;
                }>>;
                to: Type.TArray<Type.TObject<{
                    chunkId: Type.TString;
                    path: Type.TString;
                    startLine: Type.TInteger;
                    endLine: Type.TInteger;
                    text: Type.TString;
                }>>;
                edgeKind: Type.TOptional<Type.TUnion<[Type.TLiteral<"shared_claims">, Type.TLiteral<"semantic">, Type.TLiteral<"claim_entity">, Type.TLiteral<"claim_relation">, Type.TLiteral<"shared_pages">]>>;
                terms: Type.TOptional<Type.TArray<Type.TObject<{
                    term: Type.TString;
                    score: Type.TNumber;
                }>>>;
                sharedClaims: Type.TOptional<Type.TArray<Type.TObject<{
                    id: Type.TString;
                    title: Type.TString;
                    claimKind: Type.TOptional<Type.TString>;
                    assertionOrigin: Type.TOptional<Type.TString>;
                    excerpt: Type.TOptional<Type.TString>;
                    updatedAt: Type.TOptional<Type.TString>;
                }>>>;
                totalSharedClaims: Type.TOptional<Type.TInteger>;
            }>;
        };
        ontology: {
            kind: "query";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: false;
                profiles: string[];
            };
            input: Type.TObject<{
                view: Type.TOptional<Type.TUnion<[Type.TLiteral<"catalog">, Type.TLiteral<"definitions">, Type.TLiteral<"sources">, Type.TLiteral<"diagnostics">]>>;
                name: Type.TOptional<Type.TString>;
                includeRecords: Type.TOptional<Type.TBoolean>;
                sourcePath: Type.TOptional<Type.TString>;
                maxChars: Type.TOptional<Type.TInteger>;
                offset: Type.TOptional<Type.TInteger>;
                limit: Type.TOptional<Type.TInteger>;
            }>;
            output: Type.TUnion<[Type.TObject<{
                view: Type.TLiteral<"catalog">;
                fingerprint: Type.TString;
                types: Type.TArray<Type.TObject<{
                    name: Type.TString;
                    kind: Type.TUnion<[Type.TLiteral<"page">, Type.TLiteral<"relationship">]>;
                    description: Type.TOptional<Type.TString>;
                }>>;
                offset: Type.TInteger;
                nextOffset: Type.TUnion<[Type.TInteger, Type.TNull]>;
            }>, Type.TObject<{
                view: Type.TLiteral<"definitions">;
                fingerprint: Type.TString;
                definition: Type.TObject<{
                    name: Type.TString;
                    label: Type.TString;
                    kind: Type.TUnion<[Type.TLiteral<"page">, Type.TLiteral<"relationship">]>;
                    description: Type.TString;
                    directory: Type.TString;
                    fields: Type.TArray<Type.TObject<{
                        name: Type.TString;
                        label: Type.TString;
                        type: Type.TString;
                        required: Type.TBoolean;
                        values: Type.TOptional<Type.TArray<Type.TString>>;
                    }>>;
                    aliases: Type.TArray<Type.TString>;
                    fromTypes: Type.TOptional<Type.TArray<Type.TString>>;
                    toTypes: Type.TOptional<Type.TArray<Type.TString>>;
                    source: Type.TObject<{
                        path: Type.TString;
                        ontology: Type.TString;
                        version: Type.TString;
                    }>;
                    recordCount: Type.TInteger;
                    records: Type.TOptional<Type.TArray<Type.TObject<{
                        id: Type.TString;
                        title: Type.TString;
                    }>>>;
                    recordsTruncated: Type.TOptional<Type.TBoolean>;
                }>;
            }>, Type.TObject<{
                view: Type.TLiteral<"sources">;
                fingerprint: Type.TString;
                sources: Type.TArray<Type.TObject<{
                    path: Type.TString;
                    valid: Type.TBoolean;
                }>>;
                source: Type.TOptional<Type.TObject<{
                    path: Type.TString;
                    raw: Type.TString;
                    totalChars: Type.TInteger;
                }>>;
                offset: Type.TInteger;
                nextOffset: Type.TUnion<[Type.TInteger, Type.TNull]>;
            }>, Type.TObject<{
                view: Type.TLiteral<"diagnostics">;
                fingerprint: Type.TString;
                issues: Type.TArray<Type.TObject<{
                    path: Type.TString;
                    code: Type.TString;
                    message: Type.TString;
                }>>;
                offset: Type.TInteger;
                nextOffset: Type.TUnion<[Type.TInteger, Type.TNull]>;
            }>]>;
        };
        relink: {
            kind: "action";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: true;
                profiles: string[];
            };
            input: Type.TObject<{
                dryRun: Type.TOptional<Type.TBoolean>;
                limit: Type.TOptional<Type.TInteger>;
                include: Type.TOptional<Type.TUnion<[Type.TLiteral<"remembered">, Type.TLiteral<"all">]>>;
                cursor: Type.TOptional<Type.TString>;
            }>;
            output: Type.TObject<{
                dryRun: Type.TBoolean;
                scanned: Type.TInteger;
                linked: Type.TInteger;
                ambiguous: Type.TInteger;
                noSubject: Type.TInteger;
                failed: Type.TInteger;
                examples: Type.TArray<Type.TObject<{
                    id: Type.TString;
                    title: Type.TString;
                    outcome: Type.TUnion<[Type.TLiteral<"linked">, Type.TLiteral<"ambiguous">, Type.TLiteral<"no_subject">]>;
                    tier: Type.TOptional<Type.TUnion<[Type.TLiteral<"page">, Type.TLiteral<"hint">, Type.TLiteral<"mention">]>>;
                    subject: Type.TOptional<Type.TObject<{
                        id: Type.TString;
                        title: Type.TString;
                    }>>;
                    reason: Type.TOptional<Type.TString>;
                }>>;
                nextCursor: Type.TUnion<[Type.TString, Type.TNull]>;
                message: Type.TString;
            }>;
        };
        history: {
            kind: "query";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: false;
                profiles: string[];
            };
            input: Type.TObject<{
                offset: Type.TOptional<Type.TInteger>;
                limit: Type.TOptional<Type.TInteger>;
                id: Type.TOptional<Type.TString>;
            }>;
            output: Type.TObject<{
                git: Type.TObject<{
                    state: Type.TString;
                    pending: Type.TInteger;
                    message: Type.TString;
                }>;
                entries: Type.TArray<Type.TObject<{
                    sequence: Type.TInteger;
                    id: Type.TString;
                    provenance: Type.TString;
                    at: Type.TString;
                    path: Type.TString;
                    revision: Type.TInteger;
                    hash: Type.TString;
                }>>;
                mutations: Type.TArray<Type.TObject<{
                    requestId: Type.TString;
                    state: Type.TUnion<[Type.TLiteral<"accepted">, Type.TLiteral<"published">, Type.TLiteral<"conflict">, Type.TLiteral<"rejected">]>;
                    id: Type.TString;
                    path: Type.TString;
                    revision: Type.TInteger;
                    hash: Type.TString;
                    at: Type.TString;
                    message: Type.TString;
                    operation: Type.TOptional<Type.TUnion<[Type.TLiteral<"savePage">, Type.TLiteral<"remember">, Type.TLiteral<"editBody">, Type.TLiteral<"correct">, Type.TLiteral<"withdraw">, Type.TLiteral<"supersede">, Type.TLiteral<"merge">, Type.TLiteral<"unmerge">, Type.TLiteral<"recall">, Type.TLiteral<"createRelationship">, Type.TLiteral<"annotate">, Type.TLiteral<"extractSection">, Type.TLiteral<"reconcileEvidence">, Type.TLiteral<"publishBatch">]>>;
                    items: Type.TOptional<Type.TArray<Type.TObject<{
                        key: Type.TString;
                        id: Type.TString;
                        path: Type.TString;
                        revision: Type.TInteger;
                        hash: Type.TString;
                    }>>>;
                    targetId: Type.TOptional<Type.TString>;
                    replacementId: Type.TOptional<Type.TString>;
                    reason: Type.TOptional<Type.TString>;
                    impact: Type.TOptional<Type.TObject<{
                        items: Type.TArray<Type.TObject<{
                            id: Type.TString;
                            title: Type.TString;
                            kind: Type.TString;
                            direct: Type.TBoolean;
                        }>>;
                        total: Type.TInteger;
                        message: Type.TString;
                    }>>;
                    ontologyFingerprint: Type.TOptional<Type.TString>;
                    indexed: Type.TLiteral<false>;
                    git: Type.TOptional<Type.TObject<{
                        state: Type.TUnion<[Type.TLiteral<"pending">, Type.TLiteral<"unavailable">, Type.TLiteral<"committed">]>;
                        commit: Type.TOptional<Type.TString>;
                        message: Type.TString;
                    }>>;
                    gitToken: Type.TOptional<Type.TString>;
                    budget: Type.TOptional<Type.TObject<{
                        limit: Type.TInteger;
                        actual: Type.TInteger;
                        largestSections: Type.TArray<Type.TObject<{
                            heading: Type.TString;
                            chars: Type.TInteger;
                        }>>;
                    }>>;
                }>>;
                nextOffset: Type.TUnion<[Type.TInteger, Type.TNull]>;
            }>;
        };
        mutation: {
            kind: "query";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: false;
                profiles: string[];
            };
            input: Type.TObject<{
                requestId: Type.TString;
            }>;
            output: Type.TObject<{
                receipt: Type.TUnion<[Type.TObject<{
                    requestId: Type.TString;
                    state: Type.TUnion<[Type.TLiteral<"accepted">, Type.TLiteral<"published">, Type.TLiteral<"conflict">, Type.TLiteral<"rejected">]>;
                    id: Type.TString;
                    path: Type.TString;
                    revision: Type.TInteger;
                    hash: Type.TString;
                    at: Type.TString;
                    message: Type.TString;
                    operation: Type.TOptional<Type.TUnion<[Type.TLiteral<"savePage">, Type.TLiteral<"remember">, Type.TLiteral<"editBody">, Type.TLiteral<"correct">, Type.TLiteral<"withdraw">, Type.TLiteral<"supersede">, Type.TLiteral<"merge">, Type.TLiteral<"unmerge">, Type.TLiteral<"recall">, Type.TLiteral<"createRelationship">, Type.TLiteral<"annotate">, Type.TLiteral<"extractSection">, Type.TLiteral<"reconcileEvidence">, Type.TLiteral<"publishBatch">]>>;
                    items: Type.TOptional<Type.TArray<Type.TObject<{
                        key: Type.TString;
                        id: Type.TString;
                        path: Type.TString;
                        revision: Type.TInteger;
                        hash: Type.TString;
                    }>>>;
                    targetId: Type.TOptional<Type.TString>;
                    replacementId: Type.TOptional<Type.TString>;
                    reason: Type.TOptional<Type.TString>;
                    impact: Type.TOptional<Type.TObject<{
                        items: Type.TArray<Type.TObject<{
                            id: Type.TString;
                            title: Type.TString;
                            kind: Type.TString;
                            direct: Type.TBoolean;
                        }>>;
                        total: Type.TInteger;
                        message: Type.TString;
                    }>>;
                    ontologyFingerprint: Type.TOptional<Type.TString>;
                    indexed: Type.TLiteral<false>;
                    git: Type.TOptional<Type.TObject<{
                        state: Type.TUnion<[Type.TLiteral<"pending">, Type.TLiteral<"unavailable">, Type.TLiteral<"committed">]>;
                        commit: Type.TOptional<Type.TString>;
                        message: Type.TString;
                    }>>;
                    gitToken: Type.TOptional<Type.TString>;
                    budget: Type.TOptional<Type.TObject<{
                        limit: Type.TInteger;
                        actual: Type.TInteger;
                        largestSections: Type.TArray<Type.TObject<{
                            heading: Type.TString;
                            chars: Type.TInteger;
                        }>>;
                    }>>;
                }>, Type.TNull]>;
                files: Type.TArray<Type.TObject<{
                    path: Type.TString;
                    before: Type.TUnion<[Type.TString, Type.TNull]>;
                    proposed: Type.TString;
                    displaced: Type.TUnion<[Type.TString, Type.TNull]>;
                }>>;
            }>;
        };
        timeline: {
            kind: "query";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: false;
                profiles: string[];
            };
            input: Type.TObject<{
                timeField: Type.TOptional<Type.TUnion<[Type.TLiteral<"occurred_at">, Type.TLiteral<"recorded_at">, Type.TLiteral<"updated_at">, Type.TLiteral<"due_at">]>>;
                since: Type.TOptional<Type.TString>;
                until: Type.TOptional<Type.TString>;
                order: Type.TOptional<Type.TUnion<[Type.TLiteral<"asc">, Type.TLiteral<"desc">]>>;
                entity: Type.TOptional<Type.TString>;
                kind: Type.TOptional<Type.TString>;
                eligibility: Type.TOptional<Type.TUnion<[Type.TLiteral<"current">, Type.TLiteral<"include_inactive">]>>;
                includeSources: Type.TOptional<Type.TBoolean>;
                offset: Type.TOptional<Type.TInteger>;
                limit: Type.TOptional<Type.TInteger>;
                snapshot: Type.TOptional<Type.TString>;
            }>;
            output: Type.TObject<{
                items: Type.TArray<Type.TObject<{
                    record: Type.TObject<{
                        id: Type.TString;
                        title: Type.TString;
                        path: Type.TString;
                        kind: Type.TString;
                        type: Type.TString;
                        revision: Type.TInteger;
                        hash: Type.TString;
                        lifecycle: Type.TString;
                        supersededBy: Type.TOptional<Type.TString>;
                        expiresAt: Type.TOptional<Type.TString>;
                    }>;
                    date: Type.TString;
                    dateField: Type.TUnion<[Type.TLiteral<"occurred_at">, Type.TLiteral<"recorded_at">, Type.TLiteral<"updated_at">, Type.TLiteral<"due_at">]>;
                    precision: Type.TUnion<[Type.TLiteral<"day">, Type.TLiteral<"instant">]>;
                    summary: Type.TString;
                    entities: Type.TArray<Type.TString>;
                    sourcePage: Type.TOptional<Type.TString>;
                    evidenceCount: Type.TInteger;
                }>>;
                total: Type.TInteger;
                offset: Type.TInteger;
                nextOffset: Type.TUnion<[Type.TInteger, Type.TNull]>;
                snapshot: Type.TString;
                freshness: Type.TObject<{
                    state: Type.TLiteral<"fresh">;
                    checkedAt: Type.TString;
                }>;
                sources: Type.TOptional<Type.TArray<Type.TObject<{
                    id: Type.TString;
                    title: Type.TString;
                    path: Type.TString;
                    kind: Type.TString;
                    type: Type.TString;
                    revision: Type.TInteger;
                    hash: Type.TString;
                    lifecycle: Type.TString;
                    supersededBy: Type.TOptional<Type.TString>;
                    expiresAt: Type.TOptional<Type.TString>;
                }>>>;
                coverage: Type.TObject<{
                    complete: Type.TBoolean;
                    message: Type.TString;
                }>;
            }>;
        };
        chronicle_day: {
            kind: "query";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: false;
                profiles: string[];
            };
            input: Type.TObject<{
                date: Type.TString;
                week: Type.TOptional<Type.TBoolean>;
                timezone: Type.TOptional<Type.TString>;
                entity: Type.TOptional<Type.TString>;
                kind: Type.TOptional<Type.TString>;
                eligibility: Type.TOptional<Type.TUnion<[Type.TLiteral<"current">, Type.TLiteral<"include_inactive">]>>;
                includeSources: Type.TOptional<Type.TBoolean>;
                offset: Type.TOptional<Type.TInteger>;
                limit: Type.TOptional<Type.TInteger>;
                snapshot: Type.TOptional<Type.TString>;
            }>;
            output: Type.TObject<{
                items: Type.TArray<Type.TObject<{
                    record: Type.TObject<{
                        id: Type.TString;
                        title: Type.TString;
                        path: Type.TString;
                        kind: Type.TString;
                        type: Type.TString;
                        revision: Type.TInteger;
                        hash: Type.TString;
                        lifecycle: Type.TString;
                        supersededBy: Type.TOptional<Type.TString>;
                        expiresAt: Type.TOptional<Type.TString>;
                    }>;
                    date: Type.TString;
                    dateField: Type.TUnion<[Type.TLiteral<"occurred_at">, Type.TLiteral<"recorded_at">, Type.TLiteral<"updated_at">, Type.TLiteral<"due_at">]>;
                    precision: Type.TUnion<[Type.TLiteral<"day">, Type.TLiteral<"instant">]>;
                    summary: Type.TString;
                    entities: Type.TArray<Type.TString>;
                    sourcePage: Type.TOptional<Type.TString>;
                    evidenceCount: Type.TInteger;
                }>>;
                total: Type.TInteger;
                offset: Type.TInteger;
                nextOffset: Type.TUnion<[Type.TInteger, Type.TNull]>;
                snapshot: Type.TString;
                freshness: Type.TObject<{
                    state: Type.TLiteral<"fresh">;
                    checkedAt: Type.TString;
                }>;
                sources: Type.TOptional<Type.TArray<Type.TObject<{
                    id: Type.TString;
                    title: Type.TString;
                    path: Type.TString;
                    kind: Type.TString;
                    type: Type.TString;
                    revision: Type.TInteger;
                    hash: Type.TString;
                    lifecycle: Type.TString;
                    supersededBy: Type.TOptional<Type.TString>;
                    expiresAt: Type.TOptional<Type.TString>;
                }>>>;
                coverage: Type.TObject<{
                    complete: Type.TBoolean;
                    message: Type.TString;
                }>;
            }>;
        };
        chronicle_since: {
            kind: "query";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: false;
                profiles: string[];
            };
            input: Type.TObject<{
                since: Type.TString;
                until: Type.TOptional<Type.TString>;
                entity: Type.TOptional<Type.TString>;
                kind: Type.TOptional<Type.TString>;
                eligibility: Type.TOptional<Type.TUnion<[Type.TLiteral<"current">, Type.TLiteral<"include_inactive">]>>;
                includeSources: Type.TOptional<Type.TBoolean>;
                offset: Type.TOptional<Type.TInteger>;
                limit: Type.TOptional<Type.TInteger>;
                snapshot: Type.TOptional<Type.TString>;
            }>;
            output: Type.TObject<{
                items: Type.TArray<Type.TObject<{
                    record: Type.TObject<{
                        id: Type.TString;
                        title: Type.TString;
                        path: Type.TString;
                        kind: Type.TString;
                        type: Type.TString;
                        revision: Type.TInteger;
                        hash: Type.TString;
                        lifecycle: Type.TString;
                        supersededBy: Type.TOptional<Type.TString>;
                        expiresAt: Type.TOptional<Type.TString>;
                    }>;
                    date: Type.TString;
                    dateField: Type.TUnion<[Type.TLiteral<"occurred_at">, Type.TLiteral<"recorded_at">, Type.TLiteral<"updated_at">, Type.TLiteral<"due_at">]>;
                    precision: Type.TUnion<[Type.TLiteral<"day">, Type.TLiteral<"instant">]>;
                    summary: Type.TString;
                    entities: Type.TArray<Type.TString>;
                    sourcePage: Type.TOptional<Type.TString>;
                    evidenceCount: Type.TInteger;
                }>>;
                total: Type.TInteger;
                offset: Type.TInteger;
                nextOffset: Type.TUnion<[Type.TInteger, Type.TNull]>;
                snapshot: Type.TString;
                freshness: Type.TObject<{
                    state: Type.TLiteral<"fresh">;
                    checkedAt: Type.TString;
                }>;
                sources: Type.TOptional<Type.TArray<Type.TObject<{
                    id: Type.TString;
                    title: Type.TString;
                    path: Type.TString;
                    kind: Type.TString;
                    type: Type.TString;
                    revision: Type.TInteger;
                    hash: Type.TString;
                    lifecycle: Type.TString;
                    supersededBy: Type.TOptional<Type.TString>;
                    expiresAt: Type.TOptional<Type.TString>;
                }>>>;
                coverage: Type.TObject<{
                    complete: Type.TBoolean;
                    message: Type.TString;
                }>;
            }>;
        };
        chronicle_last_seen: {
            kind: "query";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: false;
                profiles: string[];
            };
            input: Type.TObject<{
                entity: Type.TString;
                occurredOnOrBefore: Type.TOptional<Type.TString>;
                eligibility: Type.TOptional<Type.TUnion<[Type.TLiteral<"current">, Type.TLiteral<"include_inactive">]>>;
                includeSources: Type.TOptional<Type.TBoolean>;
            }>;
            output: Type.TObject<{
                entity: Type.TString;
                selection: Type.TObject<{
                    timeField: Type.TLiteral<"occurred_at">;
                    onOrBefore: Type.TString;
                    eligibility: Type.TUnion<[Type.TLiteral<"current">, Type.TLiteral<"include_inactive">]>;
                }>;
                last: Type.TUnion<[Type.TObject<{
                    record: Type.TObject<{
                        id: Type.TString;
                        title: Type.TString;
                        path: Type.TString;
                        kind: Type.TString;
                        type: Type.TString;
                        revision: Type.TInteger;
                        hash: Type.TString;
                        lifecycle: Type.TString;
                        supersededBy: Type.TOptional<Type.TString>;
                        expiresAt: Type.TOptional<Type.TString>;
                    }>;
                    date: Type.TString;
                    dateField: Type.TUnion<[Type.TLiteral<"occurred_at">, Type.TLiteral<"recorded_at">, Type.TLiteral<"updated_at">, Type.TLiteral<"due_at">]>;
                    precision: Type.TUnion<[Type.TLiteral<"day">, Type.TLiteral<"instant">]>;
                    summary: Type.TString;
                    entities: Type.TArray<Type.TString>;
                    sourcePage: Type.TOptional<Type.TString>;
                    evidenceCount: Type.TInteger;
                }>, Type.TNull]>;
                message: Type.TString;
                snapshot: Type.TString;
                freshness: Type.TObject<{
                    state: Type.TLiteral<"fresh">;
                    checkedAt: Type.TString;
                }>;
                sources: Type.TOptional<Type.TArray<Type.TObject<{
                    id: Type.TString;
                    title: Type.TString;
                    path: Type.TString;
                    kind: Type.TString;
                    type: Type.TString;
                    revision: Type.TInteger;
                    hash: Type.TString;
                    lifecycle: Type.TString;
                    supersededBy: Type.TOptional<Type.TString>;
                    expiresAt: Type.TOptional<Type.TString>;
                }>>>;
            }>;
        };
        lifecycle: {
            kind: "action";
            description: string;
            tool: {
                name: string;
                description: string;
                sideEffecting: true;
                profiles: string[];
            };
            input: Type.TUnion<[Type.TObject<{
                action: Type.TLiteral<"supersede">;
                requestId: Type.TString;
                expectedVaultId: Type.TOptional<Type.TString>;
                expectedOntologyFingerprint: Type.TOptional<Type.TString>;
                by: Type.TObject<{
                    id: Type.TString;
                    expectedRevision: Type.TInteger;
                    expectedHash: Type.TString;
                }>;
                superseded: Type.TArray<Type.TObject<{
                    id: Type.TString;
                    expectedRevision: Type.TInteger;
                    expectedHash: Type.TString;
                }>>;
                undo: Type.TOptional<Type.TBoolean>;
                reason: Type.TString;
            }>, Type.TObject<{
                action: Type.TLiteral<"merge">;
                requestId: Type.TString;
                expectedVaultId: Type.TOptional<Type.TString>;
                expectedOntologyFingerprint: Type.TOptional<Type.TString>;
                survivor: Type.TObject<{
                    id: Type.TString;
                    expectedRevision: Type.TInteger;
                    expectedHash: Type.TString;
                }>;
                absorbed: Type.TObject<{
                    id: Type.TString;
                    expectedRevision: Type.TInteger;
                    expectedHash: Type.TString;
                }>;
                title: Type.TOptional<Type.TString>;
                body: Type.TOptional<Type.TString>;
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
                reason: Type.TString;
            }>, Type.TObject<{
                action: Type.TLiteral<"unmerge">;
                requestId: Type.TString;
                expectedVaultId: Type.TOptional<Type.TString>;
                merged: Type.TObject<{
                    id: Type.TString;
                    expectedRevision: Type.TInteger;
                    expectedHash: Type.TString;
                }>;
                survivor: Type.TObject<{
                    id: Type.TString;
                    expectedRevision: Type.TInteger;
                    expectedHash: Type.TString;
                }>;
                reason: Type.TString;
            }>, Type.TUnion<[Type.TObject<{
                set: Type.TObject<{
                    summary: Type.TString;
                    triggers: Type.TOptional<Type.TArray<Type.TString>>;
                    importance: Type.TOptional<Type.TUnion<[Type.TLiteral<"low">, Type.TLiteral<"normal">, Type.TLiteral<"high">]>>;
                    projects: Type.TOptional<Type.TArray<Type.TString>>;
                }>;
                action: Type.TLiteral<"recall">;
                requestId: Type.TString;
                expectedVaultId: Type.TOptional<Type.TString>;
                id: Type.TString;
                expectedRevision: Type.TInteger;
                expectedHash: Type.TString;
            }>, Type.TObject<{
                clear: Type.TLiteral<true>;
                action: Type.TLiteral<"recall">;
                requestId: Type.TString;
                expectedVaultId: Type.TOptional<Type.TString>;
                id: Type.TString;
                expectedRevision: Type.TInteger;
                expectedHash: Type.TString;
            }>]>, Type.TObject<{
                action: Type.TLiteral<"verify">;
                requestId: Type.TOptional<Type.TString>;
                expectedVaultId: Type.TOptional<Type.TString>;
                records: Type.TArray<Type.TObject<{
                    id: Type.TString;
                    expectedRevision: Type.TOptional<Type.TInteger>;
                    expectedHash: Type.TOptional<Type.TString>;
                    expectedLifecycle: Type.TOptional<Type.TUnion<[Type.TLiteral<"active">, Type.TLiteral<"superseded">, Type.TLiteral<"withdrawn">, Type.TLiteral<"merged">]>>;
                    expectedOwner: Type.TOptional<Type.TUnion<[Type.TString, Type.TNull]>>;
                    expectedOccurredAt: Type.TOptional<Type.TUnion<[Type.TString, Type.TNull]>>;
                    expectedSourcePage: Type.TOptional<Type.TUnion<[Type.TString, Type.TNull]>>;
                    expectedFrom: Type.TOptional<Type.TUnion<[Type.TString, Type.TNull]>>;
                    expectedTo: Type.TOptional<Type.TUnion<[Type.TString, Type.TNull]>>;
                    expectedLabel: Type.TOptional<Type.TUnion<[Type.TString, Type.TNull]>>;
                    expectedEntities: Type.TOptional<Type.TArray<Type.TString>>;
                    expectedDependencies: Type.TOptional<Type.TArray<Type.TString>>;
                }>>;
                offset: Type.TOptional<Type.TInteger>;
                limit: Type.TOptional<Type.TInteger>;
                snapshot: Type.TOptional<Type.TString>;
            }>]>;
            output: Type.TUnion<[Type.TObject<{
                ok: Type.TLiteral<true>;
                action: Type.TLiteral<"supersede">;
                receipt: Type.TObject<{
                    requestId: Type.TString;
                    state: Type.TUnion<[Type.TLiteral<"accepted">, Type.TLiteral<"published">, Type.TLiteral<"conflict">, Type.TLiteral<"rejected">]>;
                    id: Type.TString;
                    path: Type.TString;
                    revision: Type.TInteger;
                    hash: Type.TString;
                    at: Type.TString;
                    message: Type.TString;
                    operation: Type.TOptional<Type.TUnion<[Type.TLiteral<"savePage">, Type.TLiteral<"remember">, Type.TLiteral<"editBody">, Type.TLiteral<"correct">, Type.TLiteral<"withdraw">, Type.TLiteral<"supersede">, Type.TLiteral<"merge">, Type.TLiteral<"unmerge">, Type.TLiteral<"recall">, Type.TLiteral<"createRelationship">, Type.TLiteral<"annotate">, Type.TLiteral<"extractSection">, Type.TLiteral<"reconcileEvidence">, Type.TLiteral<"publishBatch">]>>;
                    items: Type.TOptional<Type.TArray<Type.TObject<{
                        key: Type.TString;
                        id: Type.TString;
                        path: Type.TString;
                        revision: Type.TInteger;
                        hash: Type.TString;
                    }>>>;
                    targetId: Type.TOptional<Type.TString>;
                    replacementId: Type.TOptional<Type.TString>;
                    reason: Type.TOptional<Type.TString>;
                    impact: Type.TOptional<Type.TObject<{
                        items: Type.TArray<Type.TObject<{
                            id: Type.TString;
                            title: Type.TString;
                            kind: Type.TString;
                            direct: Type.TBoolean;
                        }>>;
                        total: Type.TInteger;
                        message: Type.TString;
                    }>>;
                    ontologyFingerprint: Type.TOptional<Type.TString>;
                    indexed: Type.TLiteral<false>;
                    git: Type.TOptional<Type.TObject<{
                        state: Type.TUnion<[Type.TLiteral<"pending">, Type.TLiteral<"unavailable">, Type.TLiteral<"committed">]>;
                        commit: Type.TOptional<Type.TString>;
                        message: Type.TString;
                    }>>;
                    gitToken: Type.TOptional<Type.TString>;
                    budget: Type.TOptional<Type.TObject<{
                        limit: Type.TInteger;
                        actual: Type.TInteger;
                        largestSections: Type.TArray<Type.TObject<{
                            heading: Type.TString;
                            chars: Type.TInteger;
                        }>>;
                    }>>;
                }>;
                report: Type.TObject<{
                    byId: Type.TString;
                    supersededIds: Type.TArray<Type.TString>;
                    restoredIds: Type.TOptional<Type.TArray<Type.TString>>;
                    impact: Type.TObject<{
                        items: Type.TArray<Type.TObject<{
                            id: Type.TString;
                            title: Type.TString;
                            kind: Type.TString;
                            direct: Type.TBoolean;
                        }>>;
                        total: Type.TInteger;
                        message: Type.TString;
                    }>;
                }>;
            }>, Type.TObject<{
                ok: Type.TLiteral<true>;
                action: Type.TUnion<[Type.TLiteral<"merge">, Type.TLiteral<"unmerge">]>;
                receipt: Type.TObject<{
                    requestId: Type.TString;
                    state: Type.TUnion<[Type.TLiteral<"accepted">, Type.TLiteral<"published">, Type.TLiteral<"conflict">, Type.TLiteral<"rejected">]>;
                    id: Type.TString;
                    path: Type.TString;
                    revision: Type.TInteger;
                    hash: Type.TString;
                    at: Type.TString;
                    message: Type.TString;
                    operation: Type.TOptional<Type.TUnion<[Type.TLiteral<"savePage">, Type.TLiteral<"remember">, Type.TLiteral<"editBody">, Type.TLiteral<"correct">, Type.TLiteral<"withdraw">, Type.TLiteral<"supersede">, Type.TLiteral<"merge">, Type.TLiteral<"unmerge">, Type.TLiteral<"recall">, Type.TLiteral<"createRelationship">, Type.TLiteral<"annotate">, Type.TLiteral<"extractSection">, Type.TLiteral<"reconcileEvidence">, Type.TLiteral<"publishBatch">]>>;
                    items: Type.TOptional<Type.TArray<Type.TObject<{
                        key: Type.TString;
                        id: Type.TString;
                        path: Type.TString;
                        revision: Type.TInteger;
                        hash: Type.TString;
                    }>>>;
                    targetId: Type.TOptional<Type.TString>;
                    replacementId: Type.TOptional<Type.TString>;
                    reason: Type.TOptional<Type.TString>;
                    impact: Type.TOptional<Type.TObject<{
                        items: Type.TArray<Type.TObject<{
                            id: Type.TString;
                            title: Type.TString;
                            kind: Type.TString;
                            direct: Type.TBoolean;
                        }>>;
                        total: Type.TInteger;
                        message: Type.TString;
                    }>>;
                    ontologyFingerprint: Type.TOptional<Type.TString>;
                    indexed: Type.TLiteral<false>;
                    git: Type.TOptional<Type.TObject<{
                        state: Type.TUnion<[Type.TLiteral<"pending">, Type.TLiteral<"unavailable">, Type.TLiteral<"committed">]>;
                        commit: Type.TOptional<Type.TString>;
                        message: Type.TString;
                    }>>;
                    gitToken: Type.TOptional<Type.TString>;
                    budget: Type.TOptional<Type.TObject<{
                        limit: Type.TInteger;
                        actual: Type.TInteger;
                        largestSections: Type.TArray<Type.TObject<{
                            heading: Type.TString;
                            chars: Type.TInteger;
                        }>>;
                    }>>;
                }>;
                report: Type.TObject<{
                    survivorId: Type.TString;
                    absorbedId: Type.TString;
                    aliases: Type.TArray<Type.TString>;
                    fieldConflicts: Type.TArray<Type.TString>;
                    redirectedRecords: Type.TInteger;
                }>;
            }>, Type.TObject<{
                ok: Type.TLiteral<true>;
                action: Type.TLiteral<"recall">;
                receipt: Type.TObject<{
                    requestId: Type.TString;
                    state: Type.TUnion<[Type.TLiteral<"accepted">, Type.TLiteral<"published">, Type.TLiteral<"conflict">, Type.TLiteral<"rejected">]>;
                    id: Type.TString;
                    path: Type.TString;
                    revision: Type.TInteger;
                    hash: Type.TString;
                    at: Type.TString;
                    message: Type.TString;
                    operation: Type.TOptional<Type.TUnion<[Type.TLiteral<"savePage">, Type.TLiteral<"remember">, Type.TLiteral<"editBody">, Type.TLiteral<"correct">, Type.TLiteral<"withdraw">, Type.TLiteral<"supersede">, Type.TLiteral<"merge">, Type.TLiteral<"unmerge">, Type.TLiteral<"recall">, Type.TLiteral<"createRelationship">, Type.TLiteral<"annotate">, Type.TLiteral<"extractSection">, Type.TLiteral<"reconcileEvidence">, Type.TLiteral<"publishBatch">]>>;
                    items: Type.TOptional<Type.TArray<Type.TObject<{
                        key: Type.TString;
                        id: Type.TString;
                        path: Type.TString;
                        revision: Type.TInteger;
                        hash: Type.TString;
                    }>>>;
                    targetId: Type.TOptional<Type.TString>;
                    replacementId: Type.TOptional<Type.TString>;
                    reason: Type.TOptional<Type.TString>;
                    impact: Type.TOptional<Type.TObject<{
                        items: Type.TArray<Type.TObject<{
                            id: Type.TString;
                            title: Type.TString;
                            kind: Type.TString;
                            direct: Type.TBoolean;
                        }>>;
                        total: Type.TInteger;
                        message: Type.TString;
                    }>>;
                    ontologyFingerprint: Type.TOptional<Type.TString>;
                    indexed: Type.TLiteral<false>;
                    git: Type.TOptional<Type.TObject<{
                        state: Type.TUnion<[Type.TLiteral<"pending">, Type.TLiteral<"unavailable">, Type.TLiteral<"committed">]>;
                        commit: Type.TOptional<Type.TString>;
                        message: Type.TString;
                    }>>;
                    gitToken: Type.TOptional<Type.TString>;
                    budget: Type.TOptional<Type.TObject<{
                        limit: Type.TInteger;
                        actual: Type.TInteger;
                        largestSections: Type.TArray<Type.TObject<{
                            heading: Type.TString;
                            chars: Type.TInteger;
                        }>>;
                    }>>;
                }>;
                report: Type.TObject<{
                    id: Type.TString;
                    cleared: Type.TBoolean;
                }>;
            }>, Type.TObject<{
                ok: Type.TLiteral<true>;
                action: Type.TLiteral<"verify">;
                checked: Type.TInteger;
                passed: Type.TInteger;
                failed: Type.TInteger;
                exceptions: Type.TArray<Type.TObject<{
                    id: Type.TString;
                    issues: Type.TArray<Type.TString>;
                }>>;
                offset: Type.TInteger;
                nextOffset: Type.TUnion<[Type.TInteger, Type.TNull]>;
                snapshot: Type.TString;
            }>]>;
        };
        recent: {
            kind: "query";
            description: string;
            input: Type.TObject<{
                agentId: Type.TOptional<Type.TString>;
                cursor: Type.TOptional<Type.TString>;
                offset: Type.TOptional<Type.TInteger>;
                limit: Type.TOptional<Type.TInteger>;
                includeLibrary: Type.TOptional<Type.TBoolean>;
            }>;
            output: Type.TObject<{
                initialized: Type.TBoolean;
                vaultId: Type.TUnion<[Type.TString, Type.TNull]>;
                items: Type.TArray<Type.TObject<{
                    id: Type.TString;
                    sourceKind: Type.TUnion<[Type.TLiteral<"vault">, Type.TLiteral<"library">]>;
                    kind: Type.TOptional<Type.TString>;
                    type: Type.TOptional<Type.TString>;
                    title: Type.TString;
                    action: Type.TOptional<Type.TString>;
                    summary: Type.TOptional<Type.TString>;
                    at: Type.TString;
                    path: Type.TString;
                    revision: Type.TOptional<Type.TInteger>;
                    sha256: Type.TOptional<Type.TString>;
                    parseStatus: Type.TOptional<Type.TString>;
                    hasEvidenceWarning: Type.TOptional<Type.TBoolean>;
                }>>;
                total: Type.TInteger;
                offset: Type.TInteger;
                nextOffset: Type.TUnion<[Type.TInteger, Type.TNull]>;
                nextCursor: Type.TUnion<[Type.TString, Type.TNull]>;
            }>;
        };
        records_detail: {
            kind: "query";
            description: string;
            input: Type.TObject<{
                agentId: Type.TOptional<Type.TString>;
                kind: Type.TOptional<Type.TUnion<[Type.TLiteral<"page">, Type.TLiteral<"claim">, Type.TLiteral<"relationship">]>>;
                type: Type.TOptional<Type.TString>;
                primitive: Type.TOptional<Type.TString>;
                tag: Type.TOptional<Type.TString>;
                query: Type.TOptional<Type.TString>;
                assertionOrigin: Type.TOptional<Type.TUnion<[Type.TLiteral<"source">, Type.TLiteral<"user_belief">, Type.TLiteral<"agent_inference">]>>;
                lifecycle: Type.TOptional<Type.TUnion<[Type.TLiteral<"active">, Type.TLiteral<"all">]>>;
                historical: Type.TOptional<Type.TBoolean>;
                offset: Type.TOptional<Type.TInteger>;
                limit: Type.TOptional<Type.TInteger>;
            }>;
            output: Type.TObject<{
                initialized: Type.TBoolean;
                vaultId: Type.TUnion<[Type.TString, Type.TNull]>;
                records: Type.TArray<Type.TObject<{
                    id: Type.TString;
                    title: Type.TString;
                    kind: Type.TUnion<[Type.TLiteral<"page">, Type.TLiteral<"claim">, Type.TLiteral<"relationship">]>;
                    type: Type.TString;
                    primitive: Type.TOptional<Type.TString>;
                    path: Type.TString;
                    lifecycle: Type.TString;
                    revision: Type.TInteger;
                    hash: Type.TString;
                    updatedAt: Type.TString;
                    recordedAt: Type.TString;
                    aliases: Type.TArray<Type.TString>;
                    tags: Type.TArray<Type.TString>;
                    claimKind: Type.TOptional<Type.TString>;
                    assertionOrigin: Type.TOptional<Type.TString>;
                    occurredAt: Type.TOptional<Type.TString>;
                    dueAt: Type.TOptional<Type.TString>;
                    body: Type.TString;
                    hasEvidenceWarning: Type.TOptional<Type.TBoolean>;
                    anchorWarnings: Type.TOptional<Type.TArray<Type.TObject<{
                        anchorId: Type.TString;
                        recordId: Type.TString;
                        sourceKind: Type.TUnion<[Type.TLiteral<"vault">, Type.TLiteral<"library">]>;
                        sourceId: Type.TString;
                        path: Type.TString;
                        state: Type.TUnion<[Type.TLiteral<"missing">, Type.TLiteral<"unverified">]>;
                        quote: Type.TString;
                        label: Type.TString;
                    }>>>;
                    supersededBy: Type.TOptional<Type.TString>;
                    mergedInto: Type.TOptional<Type.TString>;
                    mergedFrom: Type.TOptional<Type.TArray<Type.TString>>;
                }>>;
                total: Type.TInteger;
                offset: Type.TInteger;
                nextOffset: Type.TUnion<[Type.TInteger, Type.TNull]>;
                facets: Type.TObject<{
                    kinds: Type.TRecord<"^.*$", Type.TInteger>;
                    origins: Type.TRecord<"^.*$", Type.TInteger>;
                    primitives: Type.TRecord<"^.*$", Type.TInteger>;
                }>;
                issues: Type.TArray<Type.TObject<{
                    path: Type.TString;
                    code: Type.TString;
                    message: Type.TString;
                }>>;
            }>;
        };
        record_detail: {
            kind: "query";
            description: string;
            input: Type.TObject<{
                agentId: Type.TOptional<Type.TString>;
                id: Type.TString;
                historical: Type.TOptional<Type.TBoolean>;
            }>;
            output: Type.TObject<{
                initialized: Type.TBoolean;
                vaultId: Type.TUnion<[Type.TString, Type.TNull]>;
                found: Type.TBoolean;
                record: Type.TUnion<[Type.TObject<{
                    id: Type.TString;
                    title: Type.TString;
                    kind: Type.TUnion<[Type.TLiteral<"page">, Type.TLiteral<"claim">, Type.TLiteral<"relationship">]>;
                    type: Type.TString;
                    path: Type.TString;
                    lifecycle: Type.TString;
                    revision: Type.TInteger;
                    hash: Type.TString;
                    metadata: Type.TRecord<"^.*$", Type.TUnknown>;
                    body: Type.TString;
                }>, Type.TNull]>;
                connections: Type.TArray<Type.TObject<{
                    direction: Type.TString;
                    id: Type.TString;
                    kind: Type.TUnion<[Type.TLiteral<"page">, Type.TLiteral<"claim">, Type.TLiteral<"relationship">]>;
                    type: Type.TString;
                    title: Type.TString;
                    label: Type.TOptional<Type.TString>;
                }>>;
                evidenceAnchors: Type.TArray<Type.TObject<{
                    anchorId: Type.TString;
                    recordId: Type.TOptional<Type.TString>;
                    partition: Type.TOptional<Type.TString>;
                    sourceKind: Type.TUnion<[Type.TLiteral<"vault">, Type.TLiteral<"library">]>;
                    sourceId: Type.TString;
                    path: Type.TString;
                    sha256: Type.TString;
                    startByte: Type.TInteger;
                    endByte: Type.TInteger;
                    startLine: Type.TInteger;
                    endLine: Type.TInteger;
                    quote: Type.TString;
                    state: Type.TOptional<Type.TUnion<[Type.TLiteral<"intact">, Type.TLiteral<"moved">, Type.TLiteral<"changed">, Type.TLiteral<"missing">, Type.TLiteral<"unverified">]>>;
                    similarity: Type.TOptional<Type.TUnion<[Type.TNumber, Type.TNull]>>;
                    relocatedStartByte: Type.TOptional<Type.TUnion<[Type.TInteger, Type.TNull]>>;
                    relocatedEndByte: Type.TOptional<Type.TUnion<[Type.TInteger, Type.TNull]>>;
                    relocatedStartLine: Type.TOptional<Type.TUnion<[Type.TInteger, Type.TNull]>>;
                    relocatedEndLine: Type.TOptional<Type.TUnion<[Type.TInteger, Type.TNull]>>;
                    checkedAt: Type.TOptional<Type.TUnion<[Type.TString, Type.TNull]>>;
                }>>;
                evidenceWarnings: Type.TArray<Type.TObject<{
                    anchorId: Type.TString;
                    recordId: Type.TString;
                    sourceKind: Type.TUnion<[Type.TLiteral<"vault">, Type.TLiteral<"library">]>;
                    sourceId: Type.TString;
                    path: Type.TString;
                    state: Type.TUnion<[Type.TLiteral<"missing">, Type.TLiteral<"unverified">]>;
                    quote: Type.TString;
                    label: Type.TString;
                }>>;
                wikilinkTargets: Type.TRecord<"^.*$", Type.TObject<{
                    status: Type.TUnion<[Type.TLiteral<"resolved">, Type.TLiteral<"missing">]>;
                    targetId: Type.TOptional<Type.TString>;
                    title: Type.TOptional<Type.TString>;
                }>>;
                history: Type.TArray<Type.TObject<{
                    sequence: Type.TInteger;
                    provenance: Type.TString;
                    at: Type.TString;
                    revision: Type.TInteger;
                    hash: Type.TString;
                }>>;
                issues: Type.TArray<Type.TObject<{
                    path: Type.TString;
                    code: Type.TString;
                    message: Type.TString;
                }>>;
            }>;
        };
        session_activity: {
            kind: "query";
            description: string;
            input: Type.TObject<{
                agentId: Type.TOptional<Type.TString>;
                sessionKey: Type.TOptional<Type.TString>;
                limit: Type.TOptional<Type.TInteger>;
                offset: Type.TOptional<Type.TInteger>;
            }>;
            output: Type.TObject<{
                initialized: Type.TBoolean;
                vaultId: Type.TUnion<[Type.TString, Type.TNull]>;
                activities: Type.TArray<Type.TObject<{
                    id: Type.TInteger;
                    partition: Type.TString;
                    agentId: Type.TString;
                    sessionId: Type.TOptional<Type.TString>;
                    sessionKey: Type.TOptional<Type.TString>;
                    source: Type.TString;
                    action: Type.TString;
                    summary: Type.TString;
                    detail: Type.TOptional<Type.TUnknown>;
                    createdAt: Type.TString;
                }>>;
                total: Type.TInteger;
                offset: Type.TInteger;
                nextOffset: Type.TUnion<[Type.TInteger, Type.TNull]>;
            }>;
        };
        stores_snapshot: {
            kind: "query";
            description: string;
            input: Type.TObject<{}>;
            output: Type.TObject<{
                initialized: Type.TBoolean;
                registryId: Type.TUnion<[Type.TString, Type.TNull]>;
                generation: Type.TInteger;
                defaultAgent: Type.TString;
                stores: Type.TArray<Type.TObject<{
                    storeKey: Type.TString;
                    vaultId: Type.TString;
                    label: Type.TOptional<Type.TString>;
                    status: Type.TUnion<[Type.TLiteral<"active">, Type.TLiteral<"retiring">, Type.TLiteral<"retired">]>;
                    agents: Type.TArray<Type.TString>;
                    createdAt: Type.TString;
                    updatedAt: Type.TString;
                }>>;
                grants: Type.TArray<Type.TObject<{
                    sessionKey: Type.TString;
                    access: Type.TUnion<[Type.TLiteral<"read">, Type.TLiteral<"read-write">]>;
                    grantedBy: Type.TString;
                    note: Type.TOptional<Type.TString>;
                    createdAt: Type.TString;
                    updatedAt: Type.TString;
                }>>;
                activeCutover: Type.TUnion<[Type.TUnknown, Type.TNull]>;
                agentBindings: Type.TRecord<"^.*$", Type.TString>;
                configuredStores: Type.TRecord<"^.*$", Type.TObject<{
                    label: Type.TOptional<Type.TString>;
                    agents: Type.TArray<Type.TString>;
                }>>;
            }>;
        };
        stores_change: {
            kind: "action";
            description: string;
            input: Type.TObject<{
                stores: Type.TRecord<"^.*$", Type.TObject<{
                    label: Type.TOptional<Type.TString>;
                    agents: Type.TArray<Type.TString>;
                }>>;
                reason: Type.TOptional<Type.TString>;
                retireUnused: Type.TOptional<Type.TBoolean>;
            }>;
            output: Type.TObject<{
                cutoverId: Type.TString;
                generation: Type.TInteger;
                retiredStoreKeys: Type.TArray<Type.TString>;
                stores: Type.TArray<Type.TObject<{
                    storeKey: Type.TString;
                    vaultId: Type.TString;
                    label: Type.TOptional<Type.TString>;
                    status: Type.TUnion<[Type.TLiteral<"active">, Type.TLiteral<"retiring">, Type.TLiteral<"retired">]>;
                    agents: Type.TArray<Type.TString>;
                    createdAt: Type.TString;
                    updatedAt: Type.TString;
                }>>;
            }>;
        };
        stores_grant: {
            kind: "action";
            description: string;
            input: Type.TObject<{
                action: Type.TUnion<[Type.TLiteral<"set">, Type.TLiteral<"remove">]>;
                sessionKey: Type.TString;
                access: Type.TOptional<Type.TUnion<[Type.TLiteral<"read">, Type.TLiteral<"read-write">]>>;
                note: Type.TOptional<Type.TString>;
            }>;
            output: Type.TObject<{
                ok: Type.TBoolean;
                removed: Type.TOptional<Type.TBoolean>;
                grant: Type.TOptional<Type.TObject<{
                    sessionKey: Type.TString;
                    access: Type.TUnion<[Type.TLiteral<"read">, Type.TLiteral<"read-write">]>;
                    grantedBy: Type.TString;
                    note: Type.TOptional<Type.TString>;
                    createdAt: Type.TString;
                    updatedAt: Type.TString;
                }>>;
                grants: Type.TArray<Type.TObject<{
                    sessionKey: Type.TString;
                    access: Type.TUnion<[Type.TLiteral<"read">, Type.TLiteral<"read-write">]>;
                    grantedBy: Type.TString;
                    note: Type.TOptional<Type.TString>;
                    createdAt: Type.TString;
                    updatedAt: Type.TString;
                }>>;
            }>;
        };
        library_upload: {
            kind: "action";
            description: string;
            input: Type.TObject<{
                requestId: Type.TString;
                filename: Type.TString;
                mediaType: Type.TOptional<Type.TString>;
                offset: Type.TInteger;
                data: Type.TString;
                final: Type.TBoolean;
                stores: Type.TOptional<Type.TArray<Type.TString>>;
                agents: Type.TOptional<Type.TArray<Type.TString>>;
            }>;
            output: Type.TObject<{
                requestId: Type.TString;
                state: Type.TUnion<[Type.TLiteral<"uploading">, Type.TLiteral<"completed">]>;
                receivedBytes: Type.TInteger;
                file: Type.TOptional<Type.TObject<{
                    fileId: Type.TString;
                    origin: Type.TUnion<[Type.TLiteral<"upload">, Type.TLiteral<"mounted">]>;
                    rootId: Type.TString;
                    path: Type.TString;
                    relPath: Type.TString;
                    absPath: Type.TOptional<Type.TString>;
                    filename: Type.TString;
                    mediaType: Type.TString;
                    format: Type.TString;
                    sizeBytes: Type.TInteger;
                    mtimeMs: Type.TNumber;
                    sha256: Type.TString;
                    stores: Type.TArray<Type.TString>;
                    agents: Type.TArray<Type.TString>;
                    parseStatus: Type.TUnion<[Type.TLiteral<"ready">, Type.TLiteral<"needs_ocr">, Type.TLiteral<"error">, Type.TLiteral<"pending">]>;
                    pageCount: Type.TOptional<Type.TInteger>;
                    issue: Type.TOptional<Type.TString>;
                    dirty: Type.TBoolean;
                    firstChunkId: Type.TUnion<[Type.TString, Type.TNull]>;
                    uploadedBy: Type.TOptional<Type.TString>;
                    uploadedAt: Type.TOptional<Type.TString>;
                    indexedAt: Type.TOptional<Type.TString>;
                }>>;
            }>;
        };
        library_delete: {
            kind: "action";
            description: string;
            input: Type.TObject<{
                fileId: Type.TString;
            }>;
            output: Type.TObject<{
                deleted: Type.TBoolean;
            }>;
        };
        library_rescan: {
            kind: "action";
            description: string;
            input: Type.TObject<{
                rootId: Type.TOptional<Type.TString>;
            }>;
            output: Type.TObject<{
                scannedRoots: Type.TInteger;
                indexedFiles: Type.TInteger;
                removedFiles: Type.TInteger;
            }>;
        };
        settings_snapshot: {
            kind: "query";
            description: string;
            input: Type.TObject<{
                agentId: Type.TOptional<Type.TString>;
            }>;
            output: Type.TObject<{
                config: Type.TObject<{
                    operatorRead: Type.TBoolean;
                    writesEnabled: Type.TBoolean;
                    stores: Type.TRecord<"^.*$", Type.TObject<{
                        label: Type.TOptional<Type.TString>;
                        agents: Type.TArray<Type.TString>;
                    }>>;
                    scoring: Type.TObject<{
                        provider: Type.TUnion<[Type.TLiteral<"auto">, Type.TLiteral<"host-decisions">, Type.TLiteral<"rerank-http">, Type.TLiteral<"jev-http">, Type.TLiteral<"bm25-only">]>;
                        baseUrl: Type.TOptional<Type.TString>;
                        path: Type.TOptional<Type.TString>;
                        model: Type.TOptional<Type.TString>;
                        allowPrivateNetwork: Type.TBoolean;
                        timeoutMs: Type.TInteger;
                        maxConcurrency: Type.TInteger;
                        batchTokenBudget: Type.TInteger;
                        hasApiKey: Type.TBoolean;
                    }>;
                    library: Type.TObject<{
                        maxUploadBytes: Type.TInteger;
                        chunkChars: Type.TInteger;
                        overlapChars: Type.TInteger;
                        maxParsedTextBytes: Type.TInteger;
                        prepareBudgetBytes: Type.TInteger;
                        allowedMountBases: Type.TArray<Type.TString>;
                        mountedRoots: Type.TArray<Type.TObject<{
                            id: Type.TString;
                            path: Type.TString;
                            label: Type.TOptional<Type.TString>;
                            stores: Type.TOptional<Type.TArray<Type.TString>>;
                            agents: Type.TOptional<Type.TArray<Type.TString>>;
                            excludeGlobs: Type.TArray<Type.TString>;
                            enabled: Type.TBoolean;
                        }>>;
                        ocr: Type.TObject<{
                            enabled: Type.TBoolean;
                            provider: Type.TUnion<[Type.TLiteral<"none">, Type.TLiteral<"vlm-http">, Type.TLiteral<"ocr-http">]>;
                            baseUrl: Type.TOptional<Type.TString>;
                            model: Type.TOptional<Type.TString>;
                            hasApiKey: Type.TBoolean;
                        }>;
                    }>;
                    recallGate: Type.TObject<{
                        mode: Type.TUnion<[Type.TLiteral<"off">, Type.TLiteral<"shadow">, Type.TLiteral<"live">]>;
                        includeLibrary: Type.TBoolean;
                        candidates: Type.TUnion<[Type.TLiteral<"keyword">, Type.TLiteral<"model">]>;
                        highThreshold: Type.TNumber;
                        mediumThreshold: Type.TOptional<Type.TNumber>;
                        skipHintBelow: Type.TOptional<Type.TNumber>;
                        excerpts: Type.TOptional<Type.TInteger>;
                        excerptChars: Type.TOptional<Type.TInteger>;
                        pageChars: Type.TOptional<Type.TInteger>;
                        timeoutMs: Type.TInteger;
                        maxIndexChars: Type.TOptional<Type.TInteger>;
                        maxCandidates: Type.TInteger;
                    }>;
                    pageBudgets: Type.TObject<{
                        hubPercentile: Type.TNumber;
                    }>;
                    maintenance: Type.TObject<{
                        enabled: Type.TBoolean;
                        schedule: Type.TString;
                        timezone: Type.TString;
                    }>;
                }>;
                scoringStatus: Type.TObject<{
                    provider: Type.TString;
                    backend: Type.TUnion<[Type.TLiteral<"host-decisions">, Type.TLiteral<"rerank-http">, Type.TLiteral<"jev-http">, Type.TLiteral<"bm25-only">]>;
                    degraded: Type.TBoolean;
                    degradedReason: Type.TOptional<Type.TString>;
                }>;
                libraryStats: Type.TObject<{
                    fileCount: Type.TInteger;
                    readyCount: Type.TInteger;
                    needsOcrCount: Type.TInteger;
                    errorCount: Type.TInteger;
                    mountedRootCount: Type.TInteger;
                }>;
            }>;
        };
        settings_update: {
            kind: "action";
            description: string;
            input: Type.TObject<{
                stores: Type.TOptional<Type.TRecord<"^.*$", Type.TObject<{
                    label: Type.TOptional<Type.TString>;
                    agents: Type.TArray<Type.TString>;
                }>>>;
                scoring: Type.TOptional<Type.TObject<{
                    provider: Type.TOptional<Type.TUnion<[Type.TLiteral<"auto">, Type.TLiteral<"host-decisions">, Type.TLiteral<"rerank-http">, Type.TLiteral<"jev-http">, Type.TLiteral<"bm25-only">]>>;
                    baseUrl: Type.TOptional<Type.TString>;
                    path: Type.TOptional<Type.TString>;
                    apiKey: Type.TOptional<Type.TString>;
                    clearApiKey: Type.TOptional<Type.TBoolean>;
                    model: Type.TOptional<Type.TString>;
                    allowPrivateNetwork: Type.TOptional<Type.TBoolean>;
                    timeoutMs: Type.TOptional<Type.TInteger>;
                    maxConcurrency: Type.TOptional<Type.TInteger>;
                    batchTokenBudget: Type.TOptional<Type.TInteger>;
                }>>;
                library: Type.TOptional<Type.TObject<{
                    maxUploadBytes: Type.TOptional<Type.TInteger>;
                    chunkChars: Type.TOptional<Type.TInteger>;
                    overlapChars: Type.TOptional<Type.TInteger>;
                    maxParsedTextBytes: Type.TOptional<Type.TInteger>;
                    prepareBudgetBytes: Type.TOptional<Type.TInteger>;
                    mountedRoots: Type.TOptional<Type.TArray<Type.TObject<{
                        id: Type.TString;
                        path: Type.TString;
                        label: Type.TOptional<Type.TString>;
                        stores: Type.TOptional<Type.TArray<Type.TString>>;
                        agents: Type.TOptional<Type.TArray<Type.TString>>;
                        excludeGlobs: Type.TOptional<Type.TArray<Type.TString>>;
                        enabled: Type.TOptional<Type.TBoolean>;
                    }>>>;
                }>>;
                maintenance: Type.TOptional<Type.TObject<{
                    enabled: Type.TOptional<Type.TBoolean>;
                    schedule: Type.TOptional<Type.TString>;
                    timezone: Type.TOptional<Type.TString>;
                }>>;
                reason: Type.TOptional<Type.TString>;
            }>;
            output: Type.TObject<{
                ok: Type.TBoolean;
                config: Type.TObject<{
                    operatorRead: Type.TBoolean;
                    writesEnabled: Type.TBoolean;
                    stores: Type.TRecord<"^.*$", Type.TObject<{
                        label: Type.TOptional<Type.TString>;
                        agents: Type.TArray<Type.TString>;
                    }>>;
                    scoring: Type.TObject<{
                        provider: Type.TUnion<[Type.TLiteral<"auto">, Type.TLiteral<"host-decisions">, Type.TLiteral<"rerank-http">, Type.TLiteral<"jev-http">, Type.TLiteral<"bm25-only">]>;
                        baseUrl: Type.TOptional<Type.TString>;
                        path: Type.TOptional<Type.TString>;
                        model: Type.TOptional<Type.TString>;
                        allowPrivateNetwork: Type.TBoolean;
                        timeoutMs: Type.TInteger;
                        maxConcurrency: Type.TInteger;
                        batchTokenBudget: Type.TInteger;
                        hasApiKey: Type.TBoolean;
                    }>;
                    library: Type.TObject<{
                        maxUploadBytes: Type.TInteger;
                        chunkChars: Type.TInteger;
                        overlapChars: Type.TInteger;
                        maxParsedTextBytes: Type.TInteger;
                        prepareBudgetBytes: Type.TInteger;
                        allowedMountBases: Type.TArray<Type.TString>;
                        mountedRoots: Type.TArray<Type.TObject<{
                            id: Type.TString;
                            path: Type.TString;
                            label: Type.TOptional<Type.TString>;
                            stores: Type.TOptional<Type.TArray<Type.TString>>;
                            agents: Type.TOptional<Type.TArray<Type.TString>>;
                            excludeGlobs: Type.TArray<Type.TString>;
                            enabled: Type.TBoolean;
                        }>>;
                        ocr: Type.TObject<{
                            enabled: Type.TBoolean;
                            provider: Type.TUnion<[Type.TLiteral<"none">, Type.TLiteral<"vlm-http">, Type.TLiteral<"ocr-http">]>;
                            baseUrl: Type.TOptional<Type.TString>;
                            model: Type.TOptional<Type.TString>;
                            hasApiKey: Type.TBoolean;
                        }>;
                    }>;
                    recallGate: Type.TObject<{
                        mode: Type.TUnion<[Type.TLiteral<"off">, Type.TLiteral<"shadow">, Type.TLiteral<"live">]>;
                        includeLibrary: Type.TBoolean;
                        candidates: Type.TUnion<[Type.TLiteral<"keyword">, Type.TLiteral<"model">]>;
                        highThreshold: Type.TNumber;
                        mediumThreshold: Type.TOptional<Type.TNumber>;
                        skipHintBelow: Type.TOptional<Type.TNumber>;
                        excerpts: Type.TOptional<Type.TInteger>;
                        excerptChars: Type.TOptional<Type.TInteger>;
                        pageChars: Type.TOptional<Type.TInteger>;
                        timeoutMs: Type.TInteger;
                        maxIndexChars: Type.TOptional<Type.TInteger>;
                        maxCandidates: Type.TInteger;
                    }>;
                    pageBudgets: Type.TObject<{
                        hubPercentile: Type.TNumber;
                    }>;
                    maintenance: Type.TObject<{
                        enabled: Type.TBoolean;
                        schedule: Type.TString;
                        timezone: Type.TString;
                    }>;
                }>;
                scoringStatus: Type.TObject<{
                    provider: Type.TString;
                    backend: Type.TUnion<[Type.TLiteral<"host-decisions">, Type.TLiteral<"rerank-http">, Type.TLiteral<"jev-http">, Type.TLiteral<"bm25-only">]>;
                    degraded: Type.TBoolean;
                    degradedReason: Type.TOptional<Type.TString>;
                }>;
            }>;
        };
        scorer_test: {
            kind: "action";
            description: string;
            input: Type.TObject<{
                scoring: Type.TOptional<Type.TObject<{
                    provider: Type.TOptional<Type.TUnion<[Type.TLiteral<"auto">, Type.TLiteral<"host-decisions">, Type.TLiteral<"rerank-http">, Type.TLiteral<"jev-http">, Type.TLiteral<"bm25-only">]>>;
                    baseUrl: Type.TOptional<Type.TString>;
                    path: Type.TOptional<Type.TString>;
                    apiKey: Type.TOptional<Type.TString>;
                    clearApiKey: Type.TOptional<Type.TBoolean>;
                    model: Type.TOptional<Type.TString>;
                    allowPrivateNetwork: Type.TOptional<Type.TBoolean>;
                    timeoutMs: Type.TOptional<Type.TInteger>;
                }>>;
                query: Type.TOptional<Type.TString>;
            }>;
            output: Type.TObject<{
                ok: Type.TBoolean;
                backend: Type.TUnion<[Type.TLiteral<"host-decisions">, Type.TLiteral<"rerank-http">, Type.TLiteral<"jev-http">, Type.TLiteral<"bm25-only">]>;
                degraded: Type.TBoolean;
                degradedReason: Type.TOptional<Type.TString>;
                latencyMs: Type.TNumber;
            }>;
        };
        agent_query: {
            kind: "query";
            description: string;
            input: Type.TObject<{
                agentId: Type.TOptional<Type.TString>;
                query: Type.TOptional<Type.TString>;
                includeLibrary: Type.TOptional<Type.TBoolean>;
            }>;
            output: Type.TObject<{
                agentId: Type.TString;
                name: Type.TOptional<Type.TString>;
                storeKey: Type.TString;
                initialized: Type.TBoolean;
                writesEnabled: Type.TBoolean;
                canReadLibrary: Type.TBoolean;
                recordCount: Type.TInteger;
                libraryFileCount: Type.TInteger;
                suggestions: Type.TOptional<Type.TArray<Type.TObject<{
                    id: Type.TString;
                    sourceKind: Type.TUnion<[Type.TLiteral<"vault">, Type.TLiteral<"library">]>;
                    title: Type.TString;
                    path: Type.TString;
                }>>>;
            }>;
        };
        agent_action: {
            kind: "action";
            description: string;
            input: Type.TObject<{
                agentId: Type.TOptional<Type.TString>;
                action: Type.TUnion<[Type.TLiteral<"sync_index">, Type.TLiteral<"reconcile_anchors">, Type.TLiteral<"rescan_library">, Type.TLiteral<"ask_handoff">]>;
                prompt: Type.TOptional<Type.TString>;
                recordId: Type.TOptional<Type.TString>;
                fileId: Type.TOptional<Type.TString>;
                context: Type.TOptional<Type.TRecord<"^.*$", Type.TUnknown>>;
            }>;
            output: Type.TObject<{
                ok: Type.TBoolean;
                action: Type.TString;
                agentId: Type.TString;
                storeKey: Type.TString;
                detail: Type.TOptional<Type.TUnknown>;
            }>;
        };
        maintenance_status: {
            kind: "query";
            description: string;
            input: Type.TObject<{}>;
            output: Type.TObject<{
                enabled: Type.TBoolean;
                writesEnabled: Type.TBoolean;
                schedule: Type.TString;
                timezone: Type.TString;
                configError: Type.TOptional<Type.TString>;
                running: Type.TBoolean;
                nextRunAt: Type.TUnion<[Type.TString, Type.TNull]>;
                lastRun: Type.TUnion<[Type.TObject<{
                    trigger: Type.TUnion<[Type.TLiteral<"scheduled">, Type.TLiteral<"manual">]>;
                    slot: Type.TString;
                    startedAt: Type.TString;
                    finishedAt: Type.TString;
                    linked: Type.TInteger;
                    vaults: Type.TArray<Type.TObject<{
                        binding: Type.TString;
                        label: Type.TString;
                        outcome: Type.TUnion<[Type.TLiteral<"ok">, Type.TLiteral<"failed">, Type.TLiteral<"skipped">]>;
                        partitions: Type.TInteger;
                        scanned: Type.TInteger;
                        linked: Type.TInteger;
                        ambiguous: Type.TInteger;
                        noSubject: Type.TInteger;
                        failed: Type.TInteger;
                        message: Type.TOptional<Type.TString>;
                    }>>;
                }>, Type.TNull]>;
                jobs: Type.TArray<Type.TString>;
            }>;
        };
        maintenance_run: {
            kind: "action";
            description: string;
            input: Type.TObject<{}>;
            output: Type.TObject<{
                ok: Type.TBoolean;
                run: Type.TUnion<[Type.TObject<{
                    trigger: Type.TUnion<[Type.TLiteral<"scheduled">, Type.TLiteral<"manual">]>;
                    slot: Type.TString;
                    startedAt: Type.TString;
                    finishedAt: Type.TString;
                    linked: Type.TInteger;
                    vaults: Type.TArray<Type.TObject<{
                        binding: Type.TString;
                        label: Type.TString;
                        outcome: Type.TUnion<[Type.TLiteral<"ok">, Type.TLiteral<"failed">, Type.TLiteral<"skipped">]>;
                        partitions: Type.TInteger;
                        scanned: Type.TInteger;
                        linked: Type.TInteger;
                        ambiguous: Type.TInteger;
                        noSubject: Type.TInteger;
                        failed: Type.TInteger;
                        message: Type.TOptional<Type.TString>;
                    }>>;
                }>, Type.TNull]>;
                message: Type.TOptional<Type.TString>;
            }>;
        };
    };
};
export type FullOutputContract = typeof contract;
export type ContractOperationName = keyof FullOutputContract["operations"];
export type ContractInput<K extends ContractOperationName> = FeatureInput<FullOutputContract, K>;
export type ContractOutput<K extends ContractOperationName> = FeatureOutput<FullOutputContract, K>;
export type SearchHitOutput = Static<typeof SearchHitSchema>;
export type AnchorWarningBadgeOutput = Static<typeof AnchorWarningBadgeSchema>;
export {};
//# sourceMappingURL=contract.d.ts.map