import type { DatabaseSync } from "node:sqlite";
import { type VaultAccess } from "../access.js";
import { type PublishBatchInput, type PublishBatchOutput, type SourceCheckInput, type SourceCheckOutput } from "./batch.js";
import { type GitStatusSnapshot } from "./git-history.js";
import { computeLifecycleImpact } from "./lifecycle.js";
import { type EvidencePreview, type ReconcileEvidenceInput } from "./evidence-reconcile.js";
import { type AssertionOrigin, type ClaimKind, type LoadedRecord, type RecordKind, type VaultEvidence } from "./model.js";
import { type MergeInput, type RecallInput, type SupersedeInput, type UnmergeInput, type VerifyInput, type VerifyOutput } from "./lifecycle-ops.js";
export type { MergeInput, RecallInput, RecallSet, RecordFence, SupersedeInput, UnmergeInput, VerifyInput, VerifyOutput, VerifyRecordExpectation, } from "./lifecycle-ops.js";
export type { PublishBatchInput, PublishBatchOutput, PublishBatchReport, PublishBatchReportItem, SourceCheckInput, SourceCheckOutput, SourceIdentity, } from "./batch.js";
import { type AnnotationChanges } from "./structured-ops.js";
import { type OntologyViewInput, type OntologyViewOutput } from "../ontology/view.js";
import { type ScanIssue } from "./scanner.js";
import { type ConversationPlanInput, type ConversationPlanOutput, type FinishConversationInput, type ScribeStatusOutput } from "./conversations.js";
export type { ConversationCheckpoint, ConversationPlanInput, ConversationPlanOutput, FinishConversationInput, FinishLessonInput, ScribeCheckpoint, ScribeStatusOutput, } from "./conversations.js";
/** Result of finishing one conversation window (receipt is a full Vault receipt). */
export type FinishConversationOutput = {
    ok: boolean;
    receipt: VaultReceipt;
    alreadyPublished?: true;
    sessionKey: string;
    through: number;
};
/** Flexible caller access token compatible with `VaultAccess` (defaulting `readOnly` to `false`). */
export type VaultStorageAccess = Omit<VaultAccess, "readOnly"> & {
    readOnly?: boolean;
};
export type VaultStorageOptions = {
    vaultRoot: string;
    db: DatabaseSync;
    vaultId?: string;
    writesEnabled?: boolean;
    hubPercentile?: number;
    gitExecutable?: string;
    hook?: (stage: string) => void;
};
export type PageBudgetRejection = {
    limit: number;
    actual: number;
    largestSections: Array<{
        heading: string;
        chars: number;
    }>;
};
export type VaultReceipt = {
    requestId: string;
    state: "accepted" | "published" | "conflict" | "rejected";
    id: string;
    path: string;
    revision: number;
    hash: string;
    at: string;
    message: string;
    operation?: "savePage" | "remember" | "editBody" | "correct" | "withdraw" | "supersede" | "merge" | "unmerge" | "recall" | "createRelationship" | "annotate" | "extractSection" | "reconcileEvidence" | "publishBatch";
    items?: Array<{
        key: string;
        id: string;
        path: string;
        revision: number;
        hash: string;
    }>;
    targetId?: string;
    replacementId?: string;
    reason?: string;
    impact?: ReturnType<typeof computeLifecycleImpact>;
    ontologyFingerprint?: string;
    indexed: false;
    git?: {
        state: "pending" | "unavailable" | "committed";
        commit?: string;
        message: string;
    };
    gitToken?: string;
    budget?: PageBudgetRejection;
    /** Lifecycle action report persisted so an idempotent replay returns identical output. */
    report?: unknown;
};
export type SupersedeReport = {
    byId: string;
    supersededIds: string[];
    restoredIds?: string[];
    impact: ReturnType<typeof computeLifecycleImpact>;
};
export type SupersedeOutput = {
    ok: true;
    action: "supersede";
    receipt: VaultReceipt;
    report: SupersedeReport;
};
export type MergeReport = {
    survivorId: string;
    absorbedId: string;
    aliases: string[];
    fieldConflicts: string[];
    redirectedRecords: number;
};
export type MergeOutput = {
    ok: true;
    action: "merge" | "unmerge";
    receipt: VaultReceipt;
    report: MergeReport;
};
export type RecallOutput = {
    ok: true;
    action: "recall";
    receipt: VaultReceipt;
    report: {
        id: string;
        cleared: boolean;
    };
};
export type SavePageInput = {
    requestId: string;
    expectedVaultId?: string;
    expectedOntologyFingerprint?: string;
    id?: string;
    expectedRevision?: number;
    expectedHash?: string;
    type?: string;
    title: string;
    body: string;
    aliases?: string[];
    tags?: string[];
    fields?: Record<string, unknown>;
    dependencies?: string[];
    evidence?: VaultEvidence[];
    attachments?: VaultEvidence[];
    attribution?: string;
    source?: {
        text: string;
        attribution: string;
    };
    record_class?: "production" | "fixture";
};
export type RememberItemInput = {
    kind: ClaimKind;
    text: string;
    entities?: string[];
    subject?: string;
    about?: string;
    infer_subject?: boolean;
    origin?: AssertionOrigin;
    occurred_at?: string;
    due_at?: string;
    valid_from?: string;
    valid_until?: string;
    expires_at?: string;
    owner?: string;
    attribution?: string;
    evidence?: VaultEvidence[];
    dependencies?: string[];
};
export type RememberInput = {
    requestId: string;
    expectedVaultId?: string;
    expectedOntologyFingerprint?: string;
    excerpt?: string;
    attribution?: string;
    items: RememberItemInput[];
};
export type RememberItemDecision = {
    key: string;
    id: string;
    subject: "attached" | "inferred" | "explicit" | "none" | "ambiguous" | "missing";
    subjectId?: string;
    duplicateOf?: string;
};
export type RememberOutput = VaultReceipt & {
    recordIds: string[];
    rememberItems: RememberItemDecision[];
    receipt: VaultReceipt;
};
export type EditBodyInput = {
    requestId: string;
    id: string;
    expectedRevision: number;
    expectedHash: string;
    expectedVaultId?: string;
    expectedOntologyFingerprint?: string;
    reason: string;
    body?: string;
    oldText?: string;
    newText?: string;
    replacements?: Array<{
        oldText: string;
        newText: string;
    }>;
    append?: string;
    prepend?: string;
};
export type ExtractSectionInput = {
    requestId: string;
    expectedVaultId: string;
    expectedOntologyFingerprint: string;
    source: {
        id: string;
        expectedRevision: number;
        expectedHash: string;
    };
    sectionStart: number;
    destination: {
        id: string;
        expectedRevision: number;
        expectedHash: string;
    } | {
        title: string;
        type: string;
        aliases?: string[];
    };
    summary: string;
    reason: string;
    evidence?: VaultEvidence[];
};
export type ExtractSectionReport = {
    sourceId: string;
    destinationId: string;
    heading: string;
    movedChars: number;
    carriedEvidence: number;
    relinkedClaims: number;
};
export type ExtractSectionOutput = {
    ok: boolean;
    receipt: VaultReceipt;
    report: ExtractSectionReport;
};
export type ReconcileEvidenceReport = {
    id: string;
    representation: "compact" | "expanded";
    beforeEvidence: number;
    afterEvidence: number;
};
export type ReconcileEvidenceOutput = EvidencePreview | {
    ok: boolean;
    receipt: VaultReceipt;
    report: ReconcileEvidenceReport;
};
export type { EvidencePreview, ReconcileEvidenceInput };
export type CorrectInput = {
    requestId: string;
    id: string;
    expectedRevision: number;
    expectedHash: string;
    expectedVaultId?: string;
    expectedOntologyFingerprint?: string;
    reason: string;
    replacement: {
        kind: "claim" | "relationship";
        title: string;
        body: string;
        claim_kind?: ClaimKind;
        assertion_origin?: AssertionOrigin;
        attribution?: string;
        evidence?: VaultEvidence[];
        entities?: string[];
        dependencies?: string[];
        from?: string;
        to?: string;
        label?: string;
        fields?: Record<string, unknown>;
        occurred_at?: string;
        due_at?: string;
        valid_from?: string;
        valid_until?: string;
        expires_at?: string;
        owner?: string;
    };
};
export type CreateRelationshipInput = {
    requestId: string;
    expectedVaultId?: string;
    expectedOntologyFingerprint: string;
    relationship: {
        type: string;
        label: string;
        from: string;
        to: string;
        fields?: Record<string, unknown>;
        validFrom?: string;
        validUntil?: string;
        expiresAt?: string;
        attribution: string;
        evidence: VaultEvidence[];
    };
};
export type CreateRelationshipOutput = {
    ok: boolean;
    receipt: VaultReceipt;
    id: string;
};
export type AnnotateInput = {
    requestId: string;
    id: string;
    expectedRevision: number;
    expectedHash: string;
    expectedVaultId?: string;
    expectedOntologyFingerprint?: string;
    annotations?: AnnotationChanges["annotations"];
    entities?: string[];
    addEvidence?: VaultEvidence[];
    aliases?: {
        add?: string[];
        remove?: string[];
    };
    reason: string;
};
export type AnnotateOutput = {
    ok: boolean;
    receipt: VaultReceipt;
    id: string;
};
export type RelinkInput = {
    dryRun?: boolean;
    limit?: number;
    include?: "remembered" | "all";
    cursor?: string;
};
export type RelinkExample = {
    id: string;
    title: string;
    outcome: "linked" | "ambiguous" | "no_subject";
    tier?: "page" | "hint" | "mention";
    subject?: {
        id: string;
        title: string;
    };
    reason?: string;
};
export type RelinkOutput = {
    dryRun: boolean;
    scanned: number;
    linked: number;
    ambiguous: number;
    noSubject: number;
    failed: number;
    examples: RelinkExample[];
    nextCursor: string | null;
    message: string;
};
export type WithdrawInput = {
    requestId: string;
    id: string;
    expectedRevision?: number;
    expectedHash?: string;
    expectedVaultId?: string;
    reason: string;
};
export type AttachInput = {
    requestId: string;
    filename: string;
    mediaType?: string;
    attribution: string;
    offset: number;
    data: string;
    final: boolean;
    expectedVaultId?: string;
};
export type AttachFileInput = {
    requestId: string;
    filePath: string;
    workspaceDir: string;
    sha256?: string;
    filename?: string;
    mediaType?: string;
    attribution: string;
    expectedVaultId?: string;
    sandboxed?: boolean;
};
export type AttachOutput = {
    requestId: string;
    state: "uploading" | "completed";
    receivedBytes: number;
    evidence?: VaultEvidence;
};
export type EvidenceReadInput = {
    id: string;
    path: string;
    sha256: string;
    startLine?: number;
    endLine?: number;
    offset?: number;
    maxChars?: number;
};
export type RecordsQueryInput = {
    kind?: RecordKind;
    type?: string;
    tag?: string;
    query?: string;
    assertionOrigin?: string;
    lifecycle?: "active" | "all";
    historical?: boolean;
    offset?: number;
    limit?: number;
};
export type ConnectionsQueryInput = {
    id: string;
    direction?: "outgoing" | "incoming" | "dependents" | "claims" | "links" | "backlinks";
    historical?: boolean;
    offset?: number;
    limit?: number;
};
/**
 * Structured Markdown Vault storage engine implementing ontology validation, two-level
 * incremental scanning, lifecycle guards (`withdraw` tombstone, transitive pruning, `correct`),
 * Hub/normal body budgets, 5-stage non-overwriting atomic publication, and isolated Git history.
 */
export declare class VaultStorage {
    readonly vaultRoot: string;
    readonly db: DatabaseSync;
    readonly vaultId: string;
    readonly writesEnabled: boolean;
    readonly hubPercentile: number;
    private readonly scanner;
    private readonly git;
    private readonly hook;
    constructor(options: VaultStorageOptions);
    private checkpointKey;
    private bootstrapIdentity;
    private verifyIdentityFence;
    private assertReadable;
    private assertWritable;
    private scopeDir;
    private bindingKey;
    private readSourceReceiptRow;
    private writeSourceReceiptRow;
    /** Reject a batch accept when the source receipt moved after validation. */
    private assertSourceFence;
    private readConversationCheckpointRow;
    private listConversationCheckpointRows;
    private writeConversationCheckpointRow;
    /**
     * Publish a conversation checkpoint without new records in one DB transaction:
     * a published mutation journal row plus the checkpoint row, so replay recovers it.
     */
    private settleConversationCheckpointOnly;
    /**
     * Refresh the listing observation on an existing published checkpoint without
     * changing its `through`, request id, or receipt (and without touching mutations).
     */
    private refreshConversationCheckpointListedAt;
    private conversationIntentBaseOf;
    private findMutationRow;
    private enqueueGitChanges;
    private recordHistoryAndObservation;
    private observeScan;
    private scanPartition;
    private recordConflictMutation;
    private acceptAndSettle;
    private resumeMutation;
    private replayIfExisting;
    /** Create or update a structured Vault Page with optimistic locking, body budget check, and 5-stage publish. */
    savePage(access: VaultStorageAccess, input: SavePageInput): Promise<VaultReceipt>;
    /** Atomically capture 1-20 atomic Claims (`remember`), resolving subjects and deduplicating repeats. */
    remember(access: VaultStorageAccess, input: RememberInput): Promise<RememberOutput>;
    /**
     * Build and publish remember lessons. Shared by `remember` and
     * `finishConversation`; optionally publishes a conversation checkpoint in the
     * same settlement transaction.
     */
    private publishRemember;
    /** List conversation-scribe checkpoints for the current private scope. */
    scribeStatus(access: VaultStorageAccess): Promise<ScribeStatusOutput>;
    /** Compare in-scope conversation sources against saved checkpoints without writing. */
    planConversations(access: VaultStorageAccess, input: ConversationPlanInput): Promise<ConversationPlanOutput>;
    /**
     * Finish one fully read conversation window. Lessons and the checkpoint publish
     * together; an empty lesson list records only the checkpoint with a replayable
     * receipt. The window-derived request id makes replays idempotent.
     */
    finishConversation(access: VaultStorageAccess, input: FinishConversationInput): Promise<FinishConversationOutput>;
    /**
     * Publish 1-25 page/claim/relationship creates atomically. Every item is validated and
     * built against one scan before a single `acceptAndSettle`; any failure writes nothing.
     */
    publishBatch(access: VaultStorageAccess, input: PublishBatchInput): Promise<PublishBatchOutput>;
    private batchReport;
    /** Read the latest batch receipt for a source identity, or report `missing`. */
    sourceCheck(access: VaultStorageAccess, input: SourceCheckInput): Promise<SourceCheckOutput>;
    /** Perform a targeted body edit on an existing active Page via optimistic lock and 5-stage publish. */
    editBody(access: VaultStorageAccess, input: EditBodyInput): Promise<VaultReceipt>;
    /**
     * Move one body section to a new or connected page in one publication: the destination gains
     * the section verbatim (links carried, cited evidence copied), the source keeps its heading
     * with a one-line summary and link, and claims the section cites move their primary subject
     * to the destination. Every record is validated together before acceptance.
     */
    extractSection(access: VaultStorageAccess, input: ExtractSectionInput): Promise<ExtractSectionOutput>;
    /**
     * Preview or publish one explicit support-set/representation revision without source deletion.
     * Annotation support evidence stays attached; body, title, lifecycle, and other metadata are
     * unchanged.
     */
    reconcileEvidence(access: VaultStorageAccess, input: ReconcileEvidenceInput): Promise<ReconcileEvidenceOutput>;
    /** Atomically publish a replacement Claim or Relationship and mark the superseded original inactive. */
    correct(access: VaultStorageAccess, input: CorrectInput): Promise<VaultReceipt>;
    /**
     * Publish one directed, evidenced Relationship between two active Pages in this scope.
     * The ontology label and endpoint constraints are validated before acceptance.
     */
    createRelationship(access: VaultStorageAccess, input: CreateRelationshipInput): Promise<CreateRelationshipOutput>;
    /**
     * Revise annotations, entity links, evidence, or aliases under a revision/hash fence.
     * Body, title, and lifecycle are preserved.
     */
    annotate(access: VaultStorageAccess, input: AnnotateInput): Promise<AnnotateOutput>;
    /**
     * Zero-model relink of unlinked Claims to the one page they name. `dryRun` only plans;
     * otherwise each link is published as an entities-only annotation.
     */
    relink(access: VaultStorageAccess, input?: RelinkInput): Promise<RelinkOutput>;
    /** Read-only ontology projection (catalog / definitions / sources / diagnostics). */
    ontologyView(access: VaultStorageAccess, input?: OntologyViewInput): Promise<OntologyViewOutput>;
    /** Irreversibly withdraw a record, writing a durable tombstone to block disk resurrection. */
    withdraw(access: VaultStorageAccess, input: WithdrawInput): Promise<VaultReceipt>;
    /**
     * Supersede 1-25 active Claims with one existing Claim, or undo a supersession previously
     * performed by this tool. The superseding Claim is never rewritten.
     */
    supersede(access: VaultStorageAccess, input: SupersedeInput): Promise<SupersedeOutput>;
    /** Merge an absorbed page into a same-type survivor and redirect the absorbed ID. */
    mergePages(access: VaultStorageAccess, input: MergeInput): Promise<MergeOutput>;
    /** Restore a merged page, removing only what its merge added to the survivor. */
    unmergePages(access: VaultStorageAccess, input: UnmergeInput): Promise<MergeOutput>;
    /** Set or clear automatic-recall metadata on one active record. */
    setRecall(access: VaultStorageAccess, input: RecallInput): Promise<RecallOutput>;
    /** Read-only structural verification for up to 100 record expectations. */
    verifyRecords(access: VaultStorageAccess, input: VerifyInput): Promise<VerifyOutput>;
    /** Inspect journal history, mutation receipts, and Git status (available even during conflicts). */
    history(access: VaultStorageAccess, input?: {
        offset?: number;
        limit?: number;
        id?: string;
    }): {
        git: GitStatusSnapshot;
        entries: Array<{
            sequence: number;
            id: string;
            provenance: string;
            at: string;
            path: string;
            revision: number;
            hash: string;
        }>;
        mutations: VaultReceipt[];
        nextOffset: number | null;
    };
    /** Inspect one mutation receipt and its recovery material (`before`, `proposed`, `displaced`). */
    mutation(access: VaultStorageAccess, requestId: string): {
        receipt: VaultReceipt | null;
        files: Array<{
            path: string;
            before: string | null;
            proposed: string;
            displaced: string | null;
        }>;
    };
    /** Read one eligible record by ID (honoring withdrawal tombstones and merge redirects). */
    record(access: VaultStorageAccess, input: {
        id: string;
        historical?: boolean;
    }): Promise<{
        record: LoadedRecord | null;
        issues: ScanIssue[];
    }>;
    /** Query eligible records in the caller's authorized Vault partition. */
    records(access: VaultStorageAccess, input?: RecordsQueryInput): Promise<{
        records: LoadedRecord[];
        total: number;
        offset: number;
        nextOffset: number | null;
        facets: {
            kinds: Record<string, number>;
            origins: Record<string, number>;
        };
        issues: ScanIssue[];
    }>;
    /** Traverse relationships, claims, dependents, and body links connected to `input.id`. */
    connections(access: VaultStorageAccess, input: ConnectionsQueryInput): Promise<{
        connections: Array<{
            direction: string;
            id: string;
            kind: RecordKind;
            type: string;
            title: string;
            label?: string;
        }>;
        total: number;
        offset: number;
        nextOffset: number | null;
    }>;
    /** Upload a retained evidence artifact in sequential 48 KiB base64 chunks into `<partition>/artifacts/`. */
    attach(access: VaultStorageAccess, input: AttachInput): Promise<AttachOutput>;
    /** Stream a host workspace file safely (no symlinks/hardlinks/escapes) into `attach()`. */
    attachFile(access: VaultStorageAccess, input: AttachFileInput): Promise<AttachOutput>;
    /** Read and SHA-256-verify a cited evidence passage attached to an eligible record. */
    evidenceRead(access: VaultStorageAccess, input: EvidenceReadInput): Promise<{
        record: {
            id: string;
            revision: number;
            hash: string;
        };
        source: {
            filename: string;
            sha256: string;
            sourceKind: "vault" | "library";
        };
        range: {
            startLine: number;
            endLine: number;
        };
        text: string;
        offset: number;
        verification: {
            hashMatches: boolean;
            rangeValid: boolean;
        };
    }>;
    /** Return partition health, record counts, pending/conflict mutations, and Git outbox status. */
    status(access: VaultStorageAccess): Promise<{
        vaultId: string;
        scope: string;
        writesEnabled: boolean;
        pendingMutations: number;
        conflictMutations: number;
        ontologyFingerprint: string;
        git: GitStatusSnapshot;
        recordCounts: {
            total: number;
            active: number;
        };
        issues: ScanIssue[];
    }>;
    /** Safely read raw UTF-8 contents of a file inside the caller's authorized Vault partition. */
    readRawFile(access: VaultStorageAccess, relPath: string): Promise<string>;
    private computeGitStatus;
}
//# sourceMappingURL=storage.d.ts.map