import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { Type } from "typebox";
import { Check } from "typebox/value";
import { AccessDeniedError, partitionKey, type Partition, type VaultAccess } from "../access.js";
import { DEFAULT_HUB_PERCENTILE } from "../config/defaults.js";
import { runImmediateTx } from "../host-compat/sqlite.js";
import { truncateUtf16Safe } from "../host-compat/text.js";
import { ensureStateSchema } from "../storage/state-schema.js";
import {
  assignBatchIds,
  planBatchRecords,
  resolveBatchRefs,
  validateBatchInput,
  type PublishBatchInput,
  type PublishBatchOutput,
  type PublishBatchReport,
  type PublishBatchReportItem,
  type SourceCheckInput,
  type SourceCheckOutput,
  type SourceIdentity,
} from "./batch.js";
import { GitHistory, buildGitCheckpointToken, type GitBatch, type GitChange, type GitStatusSnapshot } from "./git-history.js";
import {
  applyLifecycleGuards,
  buildLifecycleRevision,
  buildPageLinkGraph,
  checkPageBodyBudget,
  computeEligibleVaultRecords,
  computeLifecycleImpact,
  mergeRedirects,
  observeWithdrawalsAndGuards,
  pageSections,
  readWithdrawnIds,
  referenceIds,
  releaseSupersessionGuards,
  resolveBodyLinkIds,
} from "./lifecycle.js";
import {
  buildEvidenceRevision,
  descriptorCount,
  type EvidencePreview,
  type ReconcileEvidenceInput,
} from "./evidence-reconcile.js";
import {
  carryLinks,
  linkTargets,
  relinkClaim,
  sectionEvidence,
  verifyMovedLinks,
} from "./page-extract.js";
import {
  RECORD_FORMAT,
  RECORD_MAX_BYTES,
  canonicalJson,
  digest,
  hashMatches,
  parseMarkdownRecord,
  serializeMarkdownRecord,
  updateFrontmatterYaml,
  type AssertionOrigin,
  type ClaimKind,
  type LoadedRecord,
  type RecordEnvelope,
  type RecordKind,
  type RecordMetadata,
  type VaultEvidence,
} from "./model.js";
import {
  applyRecall,
  assertLifecycleRequestId,
  assertRecordFence,
  planMerge,
  planSupersede,
  planUnmerge,
  verifyRecords as verifyRecordsPure,
  type LifecycleChange,
  type MergeInput,
  type RecallInput,
  type SupersedeInput,
  type UnmergeInput,
  type VerifyInput,
  type VerifyOutput,
} from "./lifecycle-ops.js";

export type {
  MergeInput,
  RecallInput,
  RecallSet,
  RecordFence,
  SupersedeInput,
  UnmergeInput,
  VerifyInput,
  VerifyOutput,
  VerifyRecordExpectation,
} from "./lifecycle-ops.js";
export type {
  PublishBatchInput,
  PublishBatchOutput,
  PublishBatchReport,
  PublishBatchReportItem,
  SourceCheckInput,
  SourceCheckOutput,
  SourceIdentity,
} from "./batch.js";
import {
  collectPartitionOntologySources,
  expandTypes,
  resolveOntologySources,
  type Ontology,
  type OntologyIssue,
  type OntologySource,
} from "./ontology.js";
import {
  buildAnnotationRevision,
  evidenceKey,
  hasEffectiveAnnotationChanges,
  isIdentityAlias,
  mergeEvidence,
  planRelink,
  relinkRequestId,
  type AnnotationChanges,
} from "./structured-ops.js";
import {
  projectOntologyView,
  type OntologyViewInput,
  type OntologyViewOutput,
} from "../ontology/view.js";
import {
  ARTIFACT_MAX_BYTES,
  PublicationFiles,
  publishNonOverwriting,
  type ConflictArtifact,
  type FileWriteOp,
} from "./publication-files.js";
import { VaultScanner, type ScanIssue, type ScanResult } from "./scanner.js";
import {
  assertFinishConversationInput,
  conversationWindowRequestId,
  finishConversationPayloadIntent,
  planConversations as planConversationsPure,
  type ConversationCheckpoint,
  type ConversationPlanInput,
  type ConversationPlanOutput,
  type FinishConversationInput,
  type FinishLessonInput,
  type ScribeCheckpoint,
  type ScribeStatusOutput,
} from "./conversations.js";

export type {
  ConversationCheckpoint,
  ConversationPlanInput,
  ConversationPlanOutput,
  FinishConversationInput,
  FinishLessonInput,
  ScribeCheckpoint,
  ScribeStatusOutput,
} from "./conversations.js";

/** Result of finishing one conversation window (receipt is a full Vault receipt). */
export type FinishConversationOutput = {
  ok: boolean;
  receipt: VaultReceipt;
  alreadyPublished?: true;
  sessionKey: string;
  through: number;
};

const VAULT_MANIFEST_FORMAT = "memory-sag-vault-v1" as const;
const ATTACHMENT_CHUNK_BYTES = 48 * 1024;
const O_NOFOLLOW_SAFE = (fs.constants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;

const VaultManifestSchema = Type.Object(
  {
    format: Type.Literal(VAULT_MANIFEST_FORMAT),
    vaultId: Type.String({ minLength: 1, maxLength: 128 }),
    generation: Type.Integer({ minimum: 0 }),
    publicationId: Type.String({ minLength: 1, maxLength: 128 }),
  },
  { additionalProperties: false },
);

type VaultManifest = {
  format: typeof VAULT_MANIFEST_FORMAT;
  vaultId: string;
  generation: number;
  publicationId: string;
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
  largestSections: Array<{ heading: string; chars: number }>;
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
  operation?:
    | "savePage"
    | "remember"
    | "editBody"
    | "correct"
    | "withdraw"
    | "supersede"
    | "merge"
    | "unmerge"
    | "recall"
    | "createRelationship"
    | "annotate"
    | "extractSection"
    | "reconcileEvidence"
    | "publishBatch";
  items?: Array<{ key: string; id: string; path: string; revision: number; hash: string }>;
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
  report: { id: string; cleared: boolean };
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
  source?: { text: string; attribution: string };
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
  replacements?: Array<{ oldText: string; newText: string }>;
  append?: string;
  prepend?: string;
};

export type ExtractSectionInput = {
  requestId: string;
  expectedVaultId: string;
  expectedOntologyFingerprint: string;
  source: { id: string; expectedRevision: number; expectedHash: string };
  sectionStart: number;
  destination:
    | { id: string; expectedRevision: number; expectedHash: string }
    | { title: string; type: string; aliases?: string[] };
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

export type ReconcileEvidenceOutput =
  | EvidencePreview
  | { ok: boolean; receipt: VaultReceipt; report: ReconcileEvidenceReport };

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
  aliases?: { add?: string[]; remove?: string[] };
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
  subject?: { id: string; title: string };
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

type StoredPlan = {
  scope: string;
  beforeManifest: VaultManifest;
  afterManifest: VaultManifest;
  ops: FileWriteOp[];
  records: LoadedRecord[];
  actor: string;
  agentId?: string;
  conflict?: ConflictArtifact;
  recordIds?: string[];
  rememberItems?: RememberItemDecision[];
  /** Supersession guards to lift inside the settlement transaction (journalled undo only). */
  releaseGuards?: string[];
  /** Batch source receipt to upsert inside the settlement transaction after publication. */
  sourceReceipt?: {
    binding: string;
    source: SourceIdentity;
    requestId: string;
    payloadHash: string;
  };
  /** Conversation checkpoint to upsert inside the settlement transaction after publication. */
  conversationCheckpoint?: {
    binding: string;
    sessionKey: string;
    through: number;
    listedAt?: number;
    requestId: string;
  };
  /** Payload intent excluding `listedAt`, so a later listing observation can refresh. */
  conversationIntentBase?: string;
};

type ConversationCheckpointRow = {
  binding: string;
  session_key: string;
  through: number;
  listed_at: number | null;
  request_id: string;
  receipt_json: string;
  updated_at: number;
};

type SourceReceiptRow = {
  provider: string;
  key: string;
  sha256: string;
  request_id: string;
  receipt_json: string;
  payload_hash: string;
  at: string;
};

const normalizeQueryText = (v: string): string =>
  v.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();

function buildSlugPath(
  directory: string,
  title: string,
  id: string,
  isOccupied: (rel: string) => boolean,
): string {
  let slug =
    title
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 100)
      .replace(/-$/g, "") || "untitled";
  while (Buffer.byteLength(slug, "utf8") > 180) {
    slug = Array.from(slug).slice(0, -1).join("");
  }
  const base = `${directory}${slug}`;
  if (!isOccupied(`${base}.md`)) {
    return `${base}.md`;
  }
  for (let len = 8; len <= id.length; len += 4) {
    const candidate = `${base}-${id.slice(0, len)}.md`;
    if (!isOccupied(candidate)) {
      return candidate;
    }
  }
  throw new Error(`Unable to allocate unique filename under "${directory}"`);
}

function summarizeClaimTitle(text: string): string {
  const clean = text.trim().replace(/\s+/gu, " ");
  if (clean.length <= 200) {
    return clean;
  }
  const cut = truncateUtf16Safe(clean, 199);
  const space = cut.lastIndexOf(" ");
  return `${(space > 100 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

function applyBodyEdit(previousBody: string, input: EditBodyInput): string {
  if (input.body !== undefined) {
    return input.body;
  }
  let next = previousBody;
  if (input.replacements && input.replacements.length > 0) {
    for (const rep of input.replacements) {
      if (!rep.oldText || !next.includes(rep.oldText)) {
        throw new Error(`Target text not found for body replacement.`);
      }
      next = next.replace(rep.oldText, rep.newText);
    }
    return next;
  }
  if (input.oldText !== undefined && input.newText !== undefined) {
    if (!next.includes(input.oldText)) {
      throw new Error(`Target text not found for body edit.`);
    }
    return next.replace(input.oldText, input.newText);
  }
  if (input.prepend !== undefined) {
    next = input.prepend + next;
  }
  if (input.append !== undefined) {
    next = next + input.append;
  }
  if (next === previousBody && input.prepend === undefined && input.append === undefined) {
    throw new Error("editBody requires body, replacements, oldText/newText, prepend, or append.");
  }
  return next;
}

function sameJsonValue(a: unknown, b: unknown): boolean {
  return canonicalJson(a) === canonicalJson(b);
}

/**
 * Count eligible records whose authored references (dependencies, entities, from/to/owner,
 * or source_page) name `targetId`, resolving intermediate merge redirects.
 */
function countRedirectedReferences(
  records: readonly LoadedRecord[],
  eligible: readonly LoadedRecord[],
  targetId: string,
  exclude: ReadonlySet<string>,
): number {
  const redirects = mergeRedirects(records);
  const eligibleIds = new Set(eligible.map((record) => record.id));
  let count = 0;
  for (const record of records) {
    if (
      exclude.has(record.id) ||
      !record.valid ||
      record.lifecycle !== "active" ||
      !eligibleIds.has(record.id)
    ) {
      continue;
    }
    const refs = [
      ...referenceIds(record.metadata),
      ...(record.metadata.source_page ? [record.metadata.source_page] : []),
    ];
    if (refs.some((id) => id === targetId || redirects.get(id) === targetId)) {
      count += 1;
    }
  }
  return count;
}

/** Reconstruct a merge/unmerge report from current records when no persisted report exists. */
function replayMergeReport(
  records: readonly LoadedRecord[],
  eligible: readonly LoadedRecord[],
  survivorId: string,
  absorbedId: string,
): MergeReport {
  const survivor = records.find((record) => record.id === survivorId);
  const absorbed = records.find((record) => record.id === absorbedId);
  const entry = survivor?.metadata.merged_from?.find((candidate) => candidate.id === absorbedId);
  const fieldConflicts =
    survivor && absorbed
      ? Object.keys(absorbed.metadata.fields ?? {}).filter(
          (key) =>
            Object.hasOwn(survivor.metadata.fields ?? {}, key) &&
            !sameJsonValue(survivor.metadata.fields![key], absorbed.metadata.fields![key]),
        )
      : [];
  return {
    survivorId,
    absorbedId,
    aliases: entry?.added.aliases ?? [],
    fieldConflicts,
    redirectedRecords: countRedirectedReferences(
      records,
      eligible,
      absorbedId,
      new Set([survivorId, absorbedId]),
    ),
  };
}

/** Resolve the records required to reconstruct a merge report during replay. */
function scanEligibility(
  records: LoadedRecord[],
  withdrawn: ReadonlySet<string>,
): LoadedRecord[] {
  return computeEligibleVaultRecords(records, new Set(withdrawn), false);
}

/**
 * Structured Markdown Vault storage engine implementing ontology validation, two-level
 * incremental scanning, lifecycle guards (`withdraw` tombstone, transitive pruning, `correct`),
 * Hub/normal body budgets, 5-stage non-overwriting atomic publication, and isolated Git history.
 */
export class VaultStorage {
  readonly vaultRoot: string;
  readonly db: DatabaseSync;
  readonly vaultId: string;
  readonly writesEnabled: boolean;
  readonly hubPercentile: number;

  private readonly scanner = new VaultScanner();
  private readonly git: GitHistory;
  private readonly hook: (stage: string) => void;

  constructor(options: VaultStorageOptions) {
    this.db = options.db;
    this.writesEnabled = options.writesEnabled ?? true;
    this.hubPercentile = options.hubPercentile ?? DEFAULT_HUB_PERCENTILE;
    this.hook = options.hook ?? (() => {});

    ensureStateSchema(this.db);
    fs.mkdirSync(options.vaultRoot, { recursive: true });
    const rootStat = fs.lstatSync(options.vaultRoot);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      throw new Error(`Unsafe vaultRoot: ${options.vaultRoot}`);
    }
    this.vaultRoot = fs.realpathSync(options.vaultRoot);
    this.git = new GitHistory(this.vaultRoot, options.gitExecutable ?? "git");
    this.vaultId = this.bootstrapIdentity(options.vaultId);
  }

  private checkpointKey(vaultId: string): string {
    return `vault:${vaultId}`;
  }

  private bootstrapIdentity(requestedVaultId?: string): string {
    const files = new PublicationFiles(this.vaultRoot);
    const existingRaw = files.read("vault.json");
    const existingRows = this.db
      .prepare("SELECT agent_key, manifest FROM identities")
      .all() as Array<{ agent_key: string; manifest: string }>;

    let resolvedVaultId = requestedVaultId;
    if (!resolvedVaultId && existingRows.length > 0) {
      const parsed = JSON.parse(existingRows[0]!.manifest) as Partial<VaultManifest>;
      if (typeof parsed.vaultId === "string" && parsed.vaultId) {
        resolvedVaultId = parsed.vaultId;
      }
    }
    if (!resolvedVaultId && existingRaw !== null) {
      const parsed = JSON.parse(existingRaw) as Partial<VaultManifest>;
      if (typeof parsed.vaultId === "string" && parsed.vaultId) {
        resolvedVaultId = parsed.vaultId;
      }
    }
    resolvedVaultId ??= "default";

    const key = this.checkpointKey(resolvedVaultId);
    const checkpointRow = this.db
      .prepare("SELECT manifest FROM identities WHERE agent_key = ?")
      .get(key) as { manifest: string } | undefined;

    if (!checkpointRow && existingRaw === null) {
      const initial: VaultManifest = {
        format: VAULT_MANIFEST_FORMAT,
        vaultId: resolvedVaultId,
        generation: 0,
        publicationId: randomUUID(),
      };
      const serialized = JSON.stringify(initial) + "\n";
      files.exclusive("vault.json", serialized, "auxiliary");
      this.db
        .prepare("INSERT INTO identities (agent_key, manifest) VALUES (?, ?)")
        .run(key, JSON.stringify(initial));
      return resolvedVaultId;
    }

    if (!checkpointRow && existingRaw !== null) {
      const disk = JSON.parse(existingRaw) as unknown;
      if (!Check(VaultManifestSchema, disk) || disk.vaultId !== resolvedVaultId || disk.generation !== 0) {
        throw new Error("Vault identity checkpoint missing or mismatched; recovery review required.");
      }
      this.db
        .prepare("INSERT INTO identities (agent_key, manifest) VALUES (?, ?)")
        .run(key, JSON.stringify(disk));
      return resolvedVaultId;
    }

    if (checkpointRow && existingRaw === null) {
      throw new Error("Vault identity file vault.json is missing; recovery review required.");
    }

    const disk = JSON.parse(existingRaw!) as unknown;
    const expected = JSON.parse(checkpointRow!.manifest) as unknown;
    if (
      !Check(VaultManifestSchema, disk) ||
      disk.vaultId !== resolvedVaultId ||
      !sameJsonValue(disk, expected)
    ) {
      throw new Error("Vault identity mismatch between vault.json and state.sqlite.");
    }

    return resolvedVaultId;
  }

  private verifyIdentityFence(
    allowed?: VaultManifest,
    fallbackRaw?: string | null,
  ): VaultManifest {
    const files = new PublicationFiles(this.vaultRoot);
    const raw = files.read("vault.json") ?? fallbackRaw ?? null;
    if (raw === null) {
      throw new Error("Vault identity mismatch: vault.json missing.");
    }
    let disk: unknown;
    try {
      disk = JSON.parse(raw);
    } catch {
      throw new Error("Vault identity mismatch: vault.json is corrupted.");
    }
    const row = this.db
      .prepare("SELECT manifest FROM identities WHERE agent_key = ?")
      .get(this.checkpointKey(this.vaultId)) as { manifest: string } | undefined;
    if (
      !row ||
      !Check(VaultManifestSchema, disk) ||
      disk.vaultId !== this.vaultId ||
      (!sameJsonValue(disk, JSON.parse(row.manifest)) &&
        (!allowed || !sameJsonValue(disk, allowed)))
    ) {
      throw new Error("Vault identity mismatch; recovery review required.");
    }
    return disk;
  }

  private assertReadable(): void {
    const blocking = this.db
      .prepare("SELECT state FROM mutations WHERE state != 'published' LIMIT 1")
      .get() as { state?: string } | undefined;
    if (blocking) {
      throw new Error(
        `Vault has ${blocking.state ?? "pending"} mutation(s); read blocked until conflict/pending state is resolved.`,
      );
    }
  }

  private assertWritable(access: VaultStorageAccess): void {
    access.assertCurrent();
    if (!this.writesEnabled || access.readOnly) {
      throw new AccessDeniedError("Vault writes are disabled or caller access is read-only.");
    }
  }

  private scopeDir(scope: Partition): string {
    return path.join(this.vaultRoot, partitionKey(scope));
  }

  private bindingKey(scope: Partition): string {
    return `${this.vaultId}:${partitionKey(scope)}`;
  }

  private readSourceReceiptRow(
    binding: string,
    provider: string,
    key: string,
  ): SourceReceiptRow | undefined {
    return this.db
      .prepare(
        "SELECT provider, key, sha256, request_id, receipt_json, payload_hash, at FROM source_receipts_v1 WHERE binding = ? AND provider = ? AND key = ?",
      )
      .get(binding, provider, key) as SourceReceiptRow | undefined;
  }

  private writeSourceReceiptRow(
    binding: string,
    source: SourceIdentity,
    requestId: string,
    payloadHash: string,
    receipt: VaultReceipt,
  ): void {
    this.db
      .prepare(
        `INSERT INTO source_receipts_v1 (binding, provider, key, sha256, request_id, receipt_json, payload_hash, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(binding, provider, key) DO UPDATE SET
           sha256 = excluded.sha256,
           request_id = excluded.request_id,
           receipt_json = excluded.receipt_json,
           payload_hash = excluded.payload_hash,
           at = excluded.at`,
      )
      .run(
        binding,
        source.provider,
        source.key,
        source.sha256,
        requestId,
        JSON.stringify(receipt),
        payloadHash,
        new Date().toISOString(),
      );
  }

  /** Reject a batch accept when the source receipt moved after validation. */
  private assertSourceFence(fence: {
    binding: string;
    provider: string;
    key: string;
    expectedPreviousRequestId?: string;
  }): void {
    const row = this.readSourceReceiptRow(fence.binding, fence.provider, fence.key);
    if (fence.expectedPreviousRequestId !== undefined) {
      if (!row || row.request_id !== fence.expectedPreviousRequestId) {
        throw new Error("Source changed during validation; no batch accepted.");
      }
    } else if (row) {
      throw new Error("Source changed during validation; no batch accepted.");
    }
  }

  private readConversationCheckpointRow(
    binding: string,
    sessionKey: string,
  ): ConversationCheckpointRow | undefined {
    return this.db
      .prepare(
        "SELECT binding, session_key, through, listed_at, request_id, receipt_json, updated_at FROM conversation_checkpoints_v1 WHERE binding = ? AND session_key = ?",
      )
      .get(binding, sessionKey) as ConversationCheckpointRow | undefined;
  }

  private listConversationCheckpointRows(binding: string): ConversationCheckpointRow[] {
    return this.db
      .prepare(
        "SELECT binding, session_key, through, listed_at, request_id, receipt_json, updated_at FROM conversation_checkpoints_v1 WHERE binding = ? ORDER BY updated_at DESC, session_key ASC",
      )
      .all(binding) as ConversationCheckpointRow[];
  }

  private writeConversationCheckpointRow(
    checkpoint: {
      binding: string;
      sessionKey: string;
      through: number;
      listedAt?: number;
      requestId: string;
    },
    receipt: VaultReceipt,
  ): void {
    this.db
      .prepare(
        `INSERT INTO conversation_checkpoints_v1
           (binding, session_key, through, listed_at, request_id, receipt_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(binding, session_key) DO UPDATE SET
           through = excluded.through,
           listed_at = excluded.listed_at,
           request_id = excluded.request_id,
           receipt_json = excluded.receipt_json,
           updated_at = excluded.updated_at
         WHERE excluded.through > conversation_checkpoints_v1.through`,
      )
      .run(
        checkpoint.binding,
        checkpoint.sessionKey,
        checkpoint.through,
        checkpoint.listedAt ?? null,
        checkpoint.requestId,
        JSON.stringify(receipt),
        Date.now(),
      );
  }

  /**
   * Publish a conversation checkpoint without new records in one DB transaction:
   * a published mutation journal row plus the checkpoint row, so replay recovers it.
   */
  private settleConversationCheckpointOnly(params: {
    access: VaultStorageAccess;
    requestId: string;
    intent: string;
    binding: string;
    sessionKey: string;
    through: number;
    listedAt?: number;
    message: string;
    receiptId?: string;
    conversationIntentBase?: string;
  }): VaultReceipt {
    const scope = partitionKey(params.access.scope);
    let settled: VaultReceipt | undefined;
    runImmediateTx(this.db, () => {
      this.assertReadable();
      const existing = this.findMutationRow(scope, params.requestId);
      if (existing) {
        if (existing.intent !== params.intent) {
          throw new Error(
            `Request ID "${params.requestId}" already belongs to a different payload.`,
          );
        }
        if (existing.state !== "published") {
          throw new Error("Conversation checkpoint publication is already in progress; retry.");
        }
        settled = JSON.parse(existing.receipt) as VaultReceipt;
      } else {
        const manifest = this.verifyIdentityFence();
        const receipt: VaultReceipt = {
          requestId: params.requestId,
          state: "published",
          id: params.receiptId ?? "",
          path: "",
          revision: 0,
          hash: "",
          at: new Date().toISOString(),
          message: params.message,
          operation: "remember",
          items: [],
          indexed: false,
        };
        const conversationCheckpoint = {
          binding: params.binding,
          sessionKey: params.sessionKey,
          through: params.through,
          ...(params.listedAt !== undefined ? { listedAt: params.listedAt } : {}),
          requestId: params.requestId,
        };
        const plan: StoredPlan = {
          scope,
          beforeManifest: manifest,
          afterManifest: manifest,
          ops: [],
          records: [],
          actor: "agent",
          agentId: params.access.agentId,
          conversationCheckpoint,
          ...(params.conversationIntentBase
            ? { conversationIntentBase: params.conversationIntentBase }
            : {}),
        };
        this.db
          .prepare(
            "INSERT INTO mutations (scope, request, intent, state, plan, receipt) VALUES (?, ?, ?, 'published', ?, ?)",
          )
          .run(
            scope,
            params.requestId,
            params.intent,
            JSON.stringify(plan),
            JSON.stringify(receipt),
          );
        settled = receipt;
      }
      this.writeConversationCheckpointRow(
        {
          binding: params.binding,
          sessionKey: params.sessionKey,
          through: params.through,
          ...(params.listedAt !== undefined ? { listedAt: params.listedAt } : {}),
          requestId: params.requestId,
        },
        settled,
      );
    });
    return settled!;
  }

  /**
   * Refresh the listing observation on an existing published checkpoint without
   * changing its `through`, request id, or receipt (and without touching mutations).
   */
  private refreshConversationCheckpointListedAt(params: {
    binding: string;
    sessionKey: string;
    requestId: string;
    listedAt: number;
  }): void {
    runImmediateTx(this.db, () => {
      this.db
        .prepare(
          "UPDATE conversation_checkpoints_v1 SET listed_at = ?, updated_at = ? WHERE binding = ? AND session_key = ? AND request_id = ?",
        )
        .run(
          params.listedAt,
          Date.now(),
          params.binding,
          params.sessionKey,
          params.requestId,
        );
    });
  }

  private conversationIntentBaseOf(row: { plan: string }): string | undefined {
    return (JSON.parse(row.plan) as StoredPlan).conversationIntentBase;
  }

  private findMutationRow(scope: string, requestId: string):
    | { scope: string; request: string; intent: string; state: string; plan: string; receipt: string }
    | undefined {
    return this.db
      .prepare("SELECT scope, request, intent, state, plan, receipt FROM mutations WHERE scope = ? AND request = ?")
      .get(scope, requestId) as
      | { scope: string; request: string; intent: string; state: string; plan: string; receipt: string }
      | undefined;
  }
  private enqueueGitChanges(
    scope: string,
    changes: GitChange[],
    actor: string,
    token = digest(randomUUID()),
  ): void {
    if (changes.length === 0 || !this.writesEnabled) {
      return;
    }
    const batch: GitBatch = { token, changes, actor, at: new Date().toISOString() };
    this.db
      .prepare(
        "INSERT INTO git_jobs (scope, token, batch, state, message) VALUES (?, ?, ?, 'pending', 'Local Git checkpoint pending.') ON CONFLICT(token) DO NOTHING",
      )
      .run(scope, token, JSON.stringify(batch));

    const deleteFile = this.db.prepare("DELETE FROM git_files WHERE scope = ? AND path = ?");
    const upsertFile = this.db.prepare(
      "INSERT INTO git_files (scope, path, hash) VALUES (?, ?, ?) ON CONFLICT(scope, path) DO UPDATE SET hash = excluded.hash",
    );
    for (const c of changes) {
      if (c.raw === null && !c.fileHash) {
        deleteFile.run(scope, c.path);
      } else {
        upsertFile.run(scope, c.path, c.fileHash ?? digest(c.raw!));
      }
    }
  }

  private recordHistoryAndObservation(
    scope: string,
    record: LoadedRecord,
    provenance: string,
    agentId?: string,
  ): void {
    this.db
      .prepare(
        "INSERT INTO history (scope, id, provenance, at, path, revision, hash, raw, agent_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        scope,
        record.id,
        provenance,
        new Date().toISOString(),
        record.path,
        record.revision,
        record.hash,
        record.raw,
        agentId ?? null,
      );

    this.db
      .prepare(
        `INSERT INTO observations (scope, id, path, hash, revision, raw)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(scope, id) DO UPDATE SET
           path = excluded.path,
           hash = excluded.hash,
           revision = excluded.revision,
           raw = excluded.raw`,
      )
      .run(scope, record.id, record.path, record.hash, record.revision, record.raw);
  }

  private observeScan(
    access: VaultStorageAccess,
    records: LoadedRecord[],
    manifestBefore: VaultManifest,
  ): boolean {
    access.assertCurrent();
    const currentManifest = this.verifyIdentityFence();
    if (!sameJsonValue(currentManifest, manifestBefore)) {
      throw new Error("Vault identity changed during scan; retry read.");
    }
    this.assertReadable();

    const scope = partitionKey(access.scope);
    const binding = this.bindingKey(access.scope);
    const files = new PublicationFiles(this.vaultRoot);

    const priorGitFiles = new Map(
      (
        this.db
          .prepare("SELECT path, hash FROM git_files WHERE scope = ?")
          .all(scope) as Array<{ path: string; hash: string }>
      ).map((r) => [String(r.path), String(r.hash)]),
    );

    const diskContents = new Map<string, string>();
    const snapshotEntries = JSON.parse(files.snapshot(scope, true)) as Array<[string, string]>;
    for (const [relPath, stamp] of snapshotEntries) {
      if (stamp === "directory") {
        continue;
      }
      const raw = files.read(relPath);
      if (raw !== null) {
        diskContents.set(relPath, raw);
      }
    }

    const gitChanges: GitChange[] = [];
    for (const [relPath, raw] of diskContents) {
      const h = digest(raw);
      if (priorGitFiles.get(relPath) !== h) {
        gitChanges.push({ path: relPath, raw });
      }
    }
    for (const oldPath of priorGitFiles.keys()) {
      if (!diskContents.has(oldPath) && !oldPath.startsWith(`${scope}/artifacts/`)) {
        gitChanges.push({ path: oldPath, raw: null });
      }
    }

    let enqueuedGit = false;
    runImmediateTx(this.db, () => {
      this.assertReadable();
      observeWithdrawalsAndGuards(this.db, records, binding);
      if (gitChanges.length > 0 && this.writesEnabled) {
        this.enqueueGitChanges(scope, gitChanges, "external observation");
        enqueuedGit = true;
      }

      const idCounts = new Map<string, number>();
      for (const r of records) {
        idCounts.set(r.id, (idCounts.get(r.id) ?? 0) + 1);
      }

      const obsRows = new Map(
        (
          this.db
            .prepare("SELECT id, path, hash, revision FROM observations WHERE scope = ?")
            .all(scope) as Array<{ id: string; path: string; hash: string; revision: number }>
        ).map((row) => [String(row.id), row]),
      );

      for (const r of records) {
        if (!r.valid || idCounts.get(r.id) !== 1) {
          continue;
        }
        const prior = obsRows.get(r.id);
        if (prior && (prior.hash !== r.hash || prior.path !== r.path)) {
          r.revision = Math.max(r.revision, Number(prior.revision) + 1);
          this.recordHistoryAndObservation(scope, r, "external-edit");
        } else if (!prior) {
          this.recordHistoryAndObservation(scope, r, "observed");
        } else {
          r.revision = Math.max(r.revision, Number(prior.revision));
        }
      }

      for (const prior of obsRows.values()) {
        if (prior.hash !== "" && !idCounts.has(prior.id)) {
          const nextRev = Number(prior.revision) + 1;
          this.db
            .prepare(
              "INSERT INTO history (scope, id, provenance, at, path, revision, hash, raw, agent_id) VALUES (?, ?, 'external-unavailable', ?, ?, ?, '', '', NULL)",
            )
            .run(scope, prior.id, new Date().toISOString(), prior.path, nextRev);
          this.db
            .prepare("UPDATE observations SET hash = '', revision = ? WHERE scope = ? AND id = ?")
            .run(nextRev, scope, prior.id);
        }
      }
    });

    applyLifecycleGuards(this.db, records, binding);
    return enqueuedGit;
  }

  private async scanPartition(
    access: VaultStorageAccess,
    opts?: { overlayRecords?: LoadedRecord[]; overlayArtifacts?: Record<string, string>; skipObserve?: boolean },
  ): Promise<ScanResult> {
    access.assertCurrent();
    const manifestBefore = this.verifyIdentityFence();
    this.assertReadable();

    let needsGitFlush = false;
    const result = await this.scanner.scan(this.scopeDir(access.scope), {
      expectedScope: access.scope,
      overlayRecords: opts?.overlayRecords,
      overlayArtifacts: opts?.overlayArtifacts,
      observe: opts?.skipObserve
        ? undefined
        : (records) => {
            needsGitFlush = this.observeScan(access, records, manifestBefore);
          },
    });

    if (needsGitFlush && this.writesEnabled) {
      await this.git.commitOutbox(this.db, partitionKey(access.scope), this.hook);
    }
    this.verifyIdentityFence();
    access.assertCurrent();
    return result;
  }

  private recordConflictMutation(params: {
    scope: string;
    requestId: string;
    intent: string;
    operation: VaultReceipt["operation"];
    targetId: string;
    relPath: string;
    expectedRevision: number;
    expectedHash: string;
    proposedRaw: string;
    displacedRaw: string;
    reason: string;
  }): VaultReceipt {
    const priorObs = this.db
      .prepare(
        "SELECT raw FROM history WHERE scope = ? AND id = ? AND hash = ? ORDER BY sequence DESC LIMIT 1",
      )
      .get(params.scope, params.targetId, params.expectedHash) as { raw: string } | undefined;
    const beforeRaw = priorObs?.raw ?? null;

    const files = new PublicationFiles(this.vaultRoot);
    const beforeManifest = this.verifyIdentityFence();
    const afterManifest: VaultManifest = {
      ...beforeManifest,
      generation: beforeManifest.generation + 1,
      publicationId: randomUUID(),
    };
    const conflict: ConflictArtifact = {
      path: `${params.scope}/${params.relPath}`,
      reason: params.reason,
      before: beforeRaw,
      proposed: params.proposedRaw,
      displaced: params.displacedRaw,
      files: [
        {
          path: `${params.scope}/${params.relPath}`,
          before: beforeRaw,
          proposed: params.proposedRaw,
          displaced: params.displacedRaw,
        },
      ],
    };

    const plan: StoredPlan = {
      scope: params.scope,
      beforeManifest,
      afterManifest,
      ops: [
        {
          path: `${params.scope}/${params.relPath}`,
          before: beforeRaw,
          after: params.proposedRaw,
        },
      ],
      records: [],
      actor: "agent",
      conflict,
    };

    const receipt: VaultReceipt = {
      requestId: params.requestId,
      state: "conflict",
      id: params.targetId,
      path: params.relPath,
      revision: params.expectedRevision,
      hash: params.expectedHash,
      at: new Date().toISOString(),
      message:
        "Concurrent filesystem edit detected; existing disk content preserved without overwrite. Inspect mutation recovery material.",
      operation: params.operation,
      indexed: false,
    };

    runImmediateTx(this.db, () => {
      const existing = this.findMutationRow(params.scope, params.requestId);
      if (existing) {
        if (existing.intent !== params.intent) {
          throw new Error("Request ID already belongs to a different payload.");
        }
        return;
      }
      this.assertReadable();
      void files;
      this.db
        .prepare("INSERT INTO mutations (scope, request, intent, state, plan, receipt) VALUES (?, ?, ?, 'conflict', ?, ?)")
        .run(params.scope, params.requestId, params.intent, JSON.stringify(plan), JSON.stringify(receipt));
    });

    return receipt;
  }

  private async acceptAndSettle(params: {
    access: VaultStorageAccess;
    requestId: string;
    intent: string;
    operation: VaultReceipt["operation"];
    primaryRecord: LoadedRecord;
    allRecords: LoadedRecord[];
    ops: FileWriteOp[];
    ontologyFingerprint?: string;
    targetId?: string;
    replacementId?: string;
    reason?: string;
    impact?: ReturnType<typeof computeLifecycleImpact>;
    recordIds?: string[];
    rememberItems?: RememberItemDecision[];
    report?: unknown;
    releaseGuards?: string[];
    sourceFence?: {
      binding: string;
      provider: string;
      key: string;
      expectedPreviousRequestId?: string;
    };
    sourceReceipt?: {
      binding: string;
      source: SourceIdentity;
      requestId: string;
      payloadHash: string;
    };
    conversationCheckpoint?: {
      binding: string;
      sessionKey: string;
      through: number;
      listedAt?: number;
      requestId: string;
    };
    conversationIntentBase?: string;
  }): Promise<VaultReceipt> {
    const scope = partitionKey(params.access.scope);
    const binding = this.bindingKey(params.access.scope);
    const beforeManifest = this.verifyIdentityFence();
    const afterManifest: VaultManifest = {
      ...beforeManifest,
      generation: beforeManifest.generation + 1,
      publicationId: randomUUID(),
    };

    const files = new PublicationFiles(this.vaultRoot);
    const rawOps: FileWriteOp[] = [
      ...params.ops,
      {
        path: "vault.json",
        before: files.read("vault.json"),
        after: JSON.stringify(afterManifest) + "\n",
        role: "auxiliary",
      },
    ];
    const allOps: FileWriteOp[] = rawOps.map((op, index) => {
      const historyPrefix = op.path.startsWith(`${scope}/`)
        ? `${scope}/.knowledge-history`
        : ".knowledge-history";
      return {
        ...op,
        backupPath: op.backupPath ?? `${historyPrefix}/${params.requestId}/${index}.before`,
        stagePath: op.stagePath ?? `${historyPrefix}/${params.requestId}/${index}.stage`,
      };
    });

    const gitToken = buildGitCheckpointToken(this.vaultId, scope, params.requestId);
    const receipt: VaultReceipt = {
      requestId: params.requestId,
      state: "accepted",
      id: params.primaryRecord.id,
      path: params.primaryRecord.path,
      revision: params.primaryRecord.revision,
      hash: params.primaryRecord.hash,
      at: new Date().toISOString(),
      message: "Mutation accepted; publishing files.",
      operation: params.operation,
      items: params.allRecords.map((r, idx) => ({
        key: `i${idx}`,
        id: r.id,
        path: r.path,
        revision: r.revision,
        hash: r.hash,
      })),
      ...(params.targetId ? { targetId: params.targetId } : {}),
      ...(params.replacementId ? { replacementId: params.replacementId } : {}),
      ...(params.reason ? { reason: params.reason } : {}),
      ...(params.impact ? { impact: params.impact } : {}),
      ...(params.ontologyFingerprint ? { ontologyFingerprint: params.ontologyFingerprint } : {}),
      ...(params.report !== undefined ? { report: params.report } : {}),
      indexed: false,
      gitToken,
    };

    const plan: StoredPlan = {
      scope,
      beforeManifest,
      afterManifest,
      ops: allOps,
      records: params.allRecords,
      actor: "agent",
      agentId: params.access.agentId,
      ...(params.recordIds ? { recordIds: params.recordIds } : {}),
      ...(params.rememberItems ? { rememberItems: params.rememberItems } : {}),
      ...(params.releaseGuards?.length ? { releaseGuards: params.releaseGuards } : {}),
      ...(params.sourceReceipt ? { sourceReceipt: params.sourceReceipt } : {}),
      ...(params.conversationCheckpoint
        ? { conversationCheckpoint: params.conversationCheckpoint }
        : {}),
      ...(params.conversationIntentBase
        ? { conversationIntentBase: params.conversationIntentBase }
        : {}),
    };

    this.hook("before-accept");
    params.access.assertCurrent();

    runImmediateTx(this.db, () => {
      const rival = this.findMutationRow(scope, params.requestId);
      if (rival) {
        if (rival.intent !== params.intent) {
          throw new Error("Request ID already belongs to a different payload.");
        }
        return;
      }
      this.assertReadable();
      this.verifyIdentityFence();
      if (params.sourceFence) {
        this.assertSourceFence(params.sourceFence);
      }
      this.db
        .prepare("INSERT INTO mutations (scope, request, intent, state, plan, receipt) VALUES (?, ?, ?, 'accepted', ?, ?)")
        .run(scope, params.requestId, params.intent, JSON.stringify(plan), JSON.stringify(receipt));
    });

    this.hook("after-accept");
    return this.resumeMutation(params.access, params.requestId, binding);
  }

  private async resumeMutation(
    access: VaultStorageAccess,
    requestId: string,
    binding = this.bindingKey(access.scope),
  ): Promise<VaultReceipt> {
    access.assertCurrent();
    const scope = partitionKey(access.scope);
    const row = this.findMutationRow(scope, requestId);
    if (!row) {
      throw new Error(`Mutation "${requestId}" not found in scope "${scope}".`);
    }
    const plan = JSON.parse(row.plan) as StoredPlan;
    const receipt = JSON.parse(row.receipt) as VaultReceipt;

    const manifestChange = plan.ops.at(-1);
    const filesApi = new PublicationFiles(this.vaultRoot);
    const fallbackManifest =
      row.state !== "published" &&
      manifestChange?.path === "vault.json" &&
      manifestChange.backupPath &&
      filesApi.read(manifestChange.backupPath, true, "auxiliary") === manifestChange.before
        ? manifestChange.before
        : undefined;
    this.verifyIdentityFence(row.state !== "published" ? plan.afterManifest : undefined, fallbackManifest);

    if (row.state !== "accepted") {
      access.assertCurrent();
      return receipt;
    }

    const publishRes = await publishNonOverwriting(this.vaultRoot, plan.ops, {
      requestId,
      checkpoint: (stage) => {
        access.assertCurrent();
        this.hook(stage);
      },
    });

    if (publishRes.ok) {
      receipt.state = "published";
      receipt.message = "Published atomically without overwriting concurrent disk edits.";
      receipt.git = { state: "pending", message: "Published; local Git checkpoint pending." };
    } else {
      receipt.state = "conflict";
      receipt.message =
        "Concurrent filesystem change preserved. Publication blocked; retained before/proposed/displaced material requires recovery review.";
      plan.conflict = publishRes.conflict;
    }
    receipt.at = new Date().toISOString();

    this.hook("before-settlement");
    access.assertCurrent();

    runImmediateTx(this.db, () => {
      const current = this.findMutationRow(scope, requestId);
      if (!current || current.state !== "accepted") {
        return;
      }
      if (receipt.state === "published") {
        this.db
          .prepare("UPDATE identities SET manifest = ? WHERE agent_key = ?")
          .run(JSON.stringify(plan.afterManifest), this.checkpointKey(this.vaultId));

        observeWithdrawalsAndGuards(this.db, plan.records, binding);
        if (plan.releaseGuards?.length) {
          releaseSupersessionGuards(this.db, plan.releaseGuards, binding);
        }
        for (const rec of plan.records) {
          this.recordHistoryAndObservation(scope, rec, "agent", plan.agentId);
        }
        if (plan.sourceReceipt) {
          this.writeSourceReceiptRow(
            plan.sourceReceipt.binding,
            plan.sourceReceipt.source,
            plan.sourceReceipt.requestId,
            plan.sourceReceipt.payloadHash,
            receipt,
          );
        }
        if (plan.conversationCheckpoint) {
          this.writeConversationCheckpointRow(plan.conversationCheckpoint, receipt);
        }

        const gitChanges: GitChange[] = plan.ops
          .filter((op) => op.path !== "vault.json")
          .map((op) => ({ path: op.path, raw: op.after }));
        this.enqueueGitChanges(
          scope,
          gitChanges,
          plan.actor,
          receipt.gitToken ?? buildGitCheckpointToken(this.vaultId, scope, requestId),
        );
      }

      this.db
        .prepare("UPDATE mutations SET state = ?, plan = ?, receipt = ? WHERE scope = ? AND request = ?")
        .run(receipt.state, JSON.stringify(plan), JSON.stringify(receipt), scope, requestId);
    });

    this.hook("after-settlement");

    if (receipt.state === "published") {
      await this.git.commitOutbox(this.db, scope, this.hook);
    }

    this.verifyIdentityFence();
    access.assertCurrent();
    const settled = this.findMutationRow(scope, requestId);
    return settled ? (JSON.parse(settled.receipt) as VaultReceipt) : receipt;
  }

  private replayIfExisting(
    access: VaultStorageAccess,
    requestId: string,
    intent: string,
  ): Promise<VaultReceipt> | null {
    const scope = partitionKey(access.scope);
    const prior = this.findMutationRow(scope, requestId);
    if (!prior) {
      return null;
    }
    if (prior.intent !== intent) {
      throw new Error(
        `Request ID "${requestId}" already belongs to a different payload; reuse only the identical payload.`,
      );
    }
    return this.resumeMutation(access, requestId);
  }

  /** Create or update a structured Vault Page with optimistic locking, body budget check, and 5-stage publish. */
  async savePage(access: VaultStorageAccess, input: SavePageInput): Promise<VaultReceipt> {
    this.assertWritable(access);
    if (input.expectedVaultId && input.expectedVaultId !== this.vaultId) {
      throw new Error(`Connected vault changed (${this.vaultId} !== ${input.expectedVaultId}).`);
    }
    if (
      Boolean(input.id) !== Boolean(input.expectedRevision && input.expectedHash) ||
      (!input.id && (input.expectedRevision !== undefined || input.expectedHash !== undefined))
    ) {
      throw new Error("Creates must omit id/expectedRevision/expectedHash; edits must supply all three.");
    }

    const scope = partitionKey(access.scope);
    const intent = digest(canonicalJson({ operation: "savePage", input }));
    const replay = this.replayIfExisting(access, input.requestId, intent);
    if (replay) {
      return replay;
    }

    const scan = await this.scanPartition(access);
    if (
      input.expectedOntologyFingerprint &&
      input.expectedOntologyFingerprint !== scan.ontologyFingerprint
    ) {
      throw new Error("Ontology changed; inspect effective ontology before retrying.");
    }

    const existing = input.id ? scan.records.find((r) => r.id === input.id) : undefined;
    if (input.id) {
      if (!existing) {
        throw new Error(`Target page "${input.id}" not found in scope "${scope}".`);
      }
      if (existing.kind !== "page") {
        throw new Error(`Record "${input.id}" is not a page.`);
      }
      if (existing.lifecycle === "merged") {
        throw new Error(`Page "${input.id}" was merged into "${existing.metadata.merged_into}".`);
      }
      if (existing.lifecycle === "withdrawn") {
        throw new Error(`Page "${input.id}" was withdrawn and cannot be modified.`);
      }
      if (
        existing.revision !== input.expectedRevision ||
        !hashMatches(existing.hash, input.expectedHash!)
      ) {
        const now = new Date().toISOString();
        const proposedRaw = updateFrontmatterYaml(
          existing.raw,
          {
            title: input.title,
            revision: input.expectedRevision! + 1,
            updated_at: now,
            ...(input.aliases ? { aliases: input.aliases } : {}),
            ...(input.tags ? { tags: input.tags } : {}),
            ...(input.fields ? { fields: input.fields } : {}),
          },
          [],
          input.body,
        );
        return this.recordConflictMutation({
          scope,
          requestId: input.requestId,
          intent,
          operation: "savePage",
          targetId: existing.id,
          relPath: existing.path,
          expectedRevision: input.expectedRevision!,
          expectedHash: input.expectedHash!,
          proposedRaw,
          displacedRaw: existing.raw,
          reason: "Stale expectedRevision/expectedHash against disk content.",
        });
      }
    }

    const targetType = input.type ?? existing?.type;
    const def = scan.ontology.definitions.find(
      (d) => d.kind === "page" && d.name === targetType,
    );
    if (!def) {
      throw new Error(`Unknown page type "${String(targetType)}" in effective ontology.`);
    }
    if (existing && targetType !== existing.type) {
      throw new Error("Changing page type is not supported via savePage.");
    }

    const targetId = existing?.id ?? randomUUID();
    const eligibleRecords = computeEligibleVaultRecords(
      scan.records,
      readWithdrawnIds(this.db, this.bindingKey(access.scope)),
      false,
    );
    const budget = checkPageBodyBudget(eligibleRecords, targetId, input.body, this.hubPercentile);
    if (!budget.ok) {
      return {
        requestId: input.requestId,
        state: "rejected",
        id: existing?.id ?? "",
        path: existing?.path ?? "",
        revision: existing?.revision ?? 0,
        hash: existing?.hash ?? "",
        at: new Date().toISOString(),
        message: `Page body (${budget.actual} chars) exceeds budget (${budget.limit} chars). Extract large sections before expanding.`,
        operation: "savePage",
        indexed: false,
        ontologyFingerprint: scan.ontologyFingerprint,
        budget: {
          limit: budget.limit,
          actual: budget.actual,
          largestSections: budget.largestSections,
        },
      };
    }

    const redirects = mergeRedirects(scan.records);
    const refs = input.dependencies ?? [];
    for (const ref of refs) {
      if (redirects.has(ref)) {
        throw new Error(`Dependency "${ref}" was merged into "${redirects.get(ref)}".`);
      }
      if (!eligibleRecords.some((r) => r.id === ref)) {
        throw new Error(`Referenced dependency "${ref}" is inactive or missing.`);
      }
    }

    const relPath =
      existing?.path ??
      buildSlugPath(def.directory, input.title, targetId, (rel) =>
        fs.existsSync(path.join(this.scopeDir(access.scope), rel)),
      );
    const now = new Date().toISOString();
    const revision = (existing?.revision ?? 0) + 1;

    const evidenceList: VaultEvidence[] = [
      ...(existing?.metadata.evidence ?? []),
      ...(input.evidence ?? []),
      ...(input.attachments ?? []),
    ];
    const extraOps: FileWriteOp[] = [];
    const overlayArtifacts: Record<string, string> = {};

    if (input.source) {
      const artifactRel = `artifacts/${input.requestId}.txt`;
      overlayArtifacts[artifactRel] = input.source.text;
      extraOps.push({
        path: `${scope}/${artifactRel}`,
        before: null,
        after: input.source.text,
        role: "artifact",
      });
      evidenceList.push({
        sourceKind: "vault",
        path: artifactRel,
        sha256: digest(input.source.text),
        attribution: input.source.attribution,
        start_line: 1,
        end_line: input.source.text.replace(/\r\n/g, "\n").split("\n").length,
      });
    }

    const envelope: RecordEnvelope = {
      ...(existing?.metadata ?? {}),
      format: RECORD_FORMAT,
      id: targetId,
      revision,
      kind: "page",
      type: targetType,
      title: input.title,
      scope: access.scope,
      recorded_at: existing?.metadata.recorded_at ?? now,
      updated_at: now,
      lifecycle: "active",
      fields: input.fields ?? existing?.metadata.fields ?? {},
      ...(input.aliases !== undefined ? { aliases: input.aliases } : {}),
      ...(input.tags !== undefined ? { tags: input.tags } : {}),
      ...(input.dependencies !== undefined ? { dependencies: input.dependencies } : {}),
      ...(input.attribution ?? input.source?.attribution
        ? { attribution: input.attribution ?? input.source?.attribution }
        : {}),
      ...(evidenceList.length > 0 ? { evidence: evidenceList } : {}),
      ...(input.record_class !== undefined ? { record_class: input.record_class } : {}),
      body: input.body,
    };

    const raw = existing
      ? updateFrontmatterYaml(
          existing.raw,
          {
            title: input.title,
            revision,
            updated_at: now,
            ...(input.aliases !== undefined ? { aliases: input.aliases } : {}),
            ...(input.tags !== undefined ? { tags: input.tags } : {}),
            ...(input.fields !== undefined ? { fields: input.fields } : {}),
            ...(input.dependencies !== undefined ? { dependencies: input.dependencies } : {}),
            ...(evidenceList.length > 0 ? { evidence: evidenceList } : {}),
            ...(envelope.attribution ? { attribution: envelope.attribution } : {}),
          },
          [],
          input.body,
        )
      : serializeMarkdownRecord(envelope);

    const record = parseMarkdownRecord(raw, relPath);
    const preview = await this.scanPartition(access, {
      overlayRecords: [record],
      overlayArtifacts,
      skipObserve: true,
    });
    const validated = preview.records.find((r) => r.path === relPath);
    if (!validated || !validated.valid) {
      const errs = preview.issues
        .filter((i) => i.path === relPath)
        .map((i) => `${i.code}: ${i.message}`)
        .join("; ");
      throw new Error(`Page validation failed: ${errs || "unknown validation error"}`);
    }

    const ops: FileWriteOp[] = [
      ...extraOps,
      {
        path: `${scope}/${relPath}`,
        before: existing?.raw ?? null,
        after: raw,
        role: "record",
      },
    ];

    return this.acceptAndSettle({
      access,
      requestId: input.requestId,
      intent,
      operation: "savePage",
      primaryRecord: validated,
      allRecords: [validated],
      ops,
      ontologyFingerprint: scan.ontologyFingerprint,
    });
  }

  /** Atomically capture 1-20 atomic Claims (`remember`), resolving subjects and deduplicating repeats. */
  async remember(access: VaultStorageAccess, input: RememberInput): Promise<RememberOutput> {
    this.assertWritable(access);
    if (input.expectedVaultId && input.expectedVaultId !== this.vaultId) {
      throw new Error(`Connected vault changed (${this.vaultId} !== ${input.expectedVaultId}).`);
    }
    if (!input.items.length || input.items.length > 20 || input.items.some((i) => !i.text.trim())) {
      throw new Error("remember requires 1 to 20 non-empty items.");
    }

    const scope = partitionKey(access.scope);
    const intent = digest(canonicalJson({ operation: "remember", input }));
    const existingRow = this.findMutationRow(scope, input.requestId);
    if (existingRow) {
      if (existingRow.intent !== intent) {
        throw new Error(`Request ID "${input.requestId}" already belongs to a different payload.`);
      }
      const settled = await this.resumeMutation(access, input.requestId);
      const storedPlan = JSON.parse(existingRow.plan) as StoredPlan;
      return {
        ...settled,
        recordIds: storedPlan.recordIds ?? settled.items?.map((i) => i.id) ?? [],
        rememberItems: storedPlan.rememberItems ?? [],
        receipt: settled,
      };
    }

    return this.publishRemember(access, input, intent);
  }

  /**
   * Build and publish remember lessons. Shared by `remember` and
   * `finishConversation`; optionally publishes a conversation checkpoint in the
   * same settlement transaction.
   */
  private async publishRemember(
    access: VaultStorageAccess,
    input: RememberInput,
    intent: string,
    opts?: {
      extraOps?: FileWriteOp[];
      extraOverlayArtifacts?: Record<string, string>;
      conversationCheckpoint?: {
        binding: string;
        sessionKey: string;
        through: number;
        listedAt?: number;
        requestId: string;
      };
      conversationIntentBase?: string;
    },
  ): Promise<RememberOutput> {
    const scope = partitionKey(access.scope);
    const scan = await this.scanPartition(access);
    if (
      input.expectedOntologyFingerprint &&
      input.expectedOntologyFingerprint !== scan.ontologyFingerprint
    ) {
      throw new Error("Ontology changed; inspect effective ontology before remembering.");
    }

    const withdrawn = readWithdrawnIds(this.db, this.bindingKey(access.scope));
    const eligibleRecords = computeEligibleVaultRecords(scan.records, withdrawn, false);
    const activePages = eligibleRecords.filter((r) => r.kind === "page" && r.lifecycle === "active");
    const activeClaims = eligibleRecords.filter((r) => r.kind === "claim" && r.lifecycle === "active");

    const excerptText = input.excerpt ?? input.items.map((item) => item.text).join("\n");
    const defaultAttribution = input.attribution?.trim() || `Conversation memory (${access.agentId})`;
    const excerptRel = `artifacts/${input.requestId}/excerpt.txt`;
    const needsDefaultExcerpt = input.items.some((item) => !item.evidence?.length);
    const defaultEvidence: VaultEvidence = {
      sourceKind: "vault",
      path: excerptRel,
      sha256: digest(excerptText),
      filename: "excerpt.txt",
      mediaType: "text/plain",
      size: Buffer.byteLength(excerptText, "utf8"),
      attribution: defaultAttribution,
      start_line: 1,
      end_line: excerptText.replace(/\r\n/g, "\n").split("\n").length,
    };

    const resolveSubjectEntities = (item: RememberItemInput): {
      entities: string[];
      subject: RememberItemDecision["subject"];
      subjectId?: string;
    } => {
      if (item.entities && item.entities.length > 0) {
        for (const entityId of item.entities) {
          if (!activePages.some((p) => p.id === entityId)) {
            throw new Error(`Referenced entity "${entityId}" is not an active page in scope.`);
          }
        }
        return { entities: [...item.entities], subject: "explicit", subjectId: item.entities[0] };
      }
      if (item.subject?.trim()) {
        const needle = normalizeQueryText(item.subject);
        const matches = activePages.filter(
          (p) =>
            p.id === item.subject!.trim() ||
            normalizeQueryText(p.title) === needle ||
            (p.metadata.aliases ?? []).some((a) => normalizeQueryText(a) === needle),
        );
        if (matches.length === 1) {
          return { entities: [matches[0]!.id], subject: "attached", subjectId: matches[0]!.id };
        }
        return { entities: [], subject: matches.length > 1 ? "ambiguous" : "missing" };
      }
      if (item.infer_subject === false) {
        return { entities: [], subject: "none" };
      }
      const haystack = normalizeQueryText(item.about ?? item.text);
      const matchedPages = activePages.filter((p) => {
        const names = [p.title, ...(p.metadata.aliases ?? [])]
          .map(normalizeQueryText)
          .filter((n) => n.length >= 2);
        return names.some((n) => haystack.includes(n));
      });
      if (matchedPages.length === 1) {
        return {
          entities: [matchedPages[0]!.id],
          subject: "inferred",
          subjectId: matchedPages[0]!.id,
        };
      }
      return { entities: [], subject: "none" };
    };

    const ops: FileWriteOp[] = [...(opts?.extraOps ?? [])];
    const createdRecords: LoadedRecord[] = [];
    const overlayArtifacts: Record<string, string> = {
      ...(opts?.extraOverlayArtifacts ?? {}),
    };
    if (needsDefaultExcerpt) {
      overlayArtifacts[excerptRel] = excerptText;
      ops.push({
        path: `${scope}/${excerptRel}`,
        before: null,
        after: excerptText,
        role: "artifact",
      });
    }

    const occupied = new Set<string>();
    const decisions: RememberItemDecision[] = [];
    const recordIds: string[] = [];
    const now = new Date().toISOString();

    for (let idx = 0; idx < input.items.length; idx += 1) {
      const item = input.items[idx]!;
      const resolved = resolveSubjectEntities(item);
      const normText = normalizeQueryText(item.text);
      const duplicate = activeClaims.find(
        (c) =>
          c.metadata.claim_kind === item.kind &&
          normalizeQueryText(c.body) === normText &&
          canonicalJson([...(c.metadata.entities ?? [])].sort()) ===
            canonicalJson([...resolved.entities].sort()),
      );
      if (duplicate) {
        recordIds.push(duplicate.id);
        decisions.push({
          key: `i${idx}`,
          id: duplicate.id,
          subject: resolved.subject,
          subjectId: resolved.subjectId,
          duplicateOf: duplicate.id,
        });
        continue;
      }

      const id = randomUUID();
      const title = summarizeClaimTitle(item.text);
      const relPath = buildSlugPath(
        "claims/",
        title,
        id,
        (candidate) =>
          occupied.has(candidate) || fs.existsSync(path.join(this.scopeDir(access.scope), candidate)),
      );
      occupied.add(relPath);

      const evidence = item.evidence?.length ? item.evidence : [defaultEvidence];
      const envelope: RecordEnvelope = {
        format: RECORD_FORMAT,
        id,
        revision: 1,
        kind: "claim",
        title,
        scope: access.scope,
        recorded_at: now,
        updated_at: now,
        lifecycle: "active",
        claim_kind: item.kind,
        assertion_origin: item.origin ?? "source",
        attribution: item.attribution?.trim() || defaultAttribution,
        evidence,
        ...(resolved.entities.length > 0 ? { entities: resolved.entities } : {}),
        ...(item.about?.trim() ? { subject_hint: item.about.trim() } : {}),
        ...(item.occurred_at ? { occurred_at: item.occurred_at } : {}),
        ...(item.due_at ? { due_at: item.due_at } : {}),
        ...(item.valid_from ? { valid_from: item.valid_from } : {}),
        ...(item.valid_until ? { valid_until: item.valid_until } : {}),
        ...(item.expires_at ? { expires_at: item.expires_at } : {}),
        ...(item.owner ? { owner: item.owner } : {}),
        ...(item.dependencies ? { dependencies: item.dependencies } : {}),
        body: item.text,
      };
      const raw = serializeMarkdownRecord(envelope);
      const rec = parseMarkdownRecord(raw, relPath);
      createdRecords.push(rec);
      ops.push({
        path: `${scope}/${relPath}`,
        before: null,
        after: raw,
        role: "record",
      });
      recordIds.push(id);
      decisions.push({
        key: `i${idx}`,
        id,
        subject: resolved.subject,
        subjectId: resolved.subjectId,
      });
    }

    if (createdRecords.length === 0) {
      const checkpoint = opts?.conversationCheckpoint;
      const receipt: VaultReceipt = checkpoint
        ? this.settleConversationCheckpointOnly({
            access,
            requestId: input.requestId,
            intent,
            binding: checkpoint.binding,
            sessionKey: checkpoint.sessionKey,
            through: checkpoint.through,
            ...(checkpoint.listedAt !== undefined ? { listedAt: checkpoint.listedAt } : {}),
            ...(opts?.conversationIntentBase
              ? { conversationIntentBase: opts.conversationIntentBase }
              : {}),
            message: "Read the conversation window; all learned claims already exist.",
            receiptId: recordIds[0] ?? "",
          })
        : {
            requestId: input.requestId,
            state: "published",
            id: recordIds[0] ?? "",
            path: "",
            revision: 0,
            hash: "",
            at: now,
            message: "All remembered claims already exist in active memory.",
            operation: "remember",
            items: [],
            indexed: false,
            ontologyFingerprint: scan.ontologyFingerprint,
          };
      return {
        ...receipt,
        recordIds,
        rememberItems: decisions,
        receipt,
      };
    }

    const preview = await this.scanPartition(access, {
      overlayRecords: createdRecords,
      overlayArtifacts,
      skipObserve: true,
    });
    for (const rec of createdRecords) {
      const checked = preview.records.find((r) => r.path === rec.path);
      if (!checked || !checked.valid) {
        const errs = preview.issues
          .filter((i) => i.path === rec.path)
          .map((i) => `${i.code}: ${i.message}`)
          .join("; ");
        throw new Error(`Claim validation failed: ${errs || rec.path}`);
      }
    }

    const receipt = await this.acceptAndSettle({
      access,
      requestId: input.requestId,
      intent,
      operation: "remember",
      primaryRecord: createdRecords[0]!,
      allRecords: createdRecords,
      ops,
      ontologyFingerprint: scan.ontologyFingerprint,
      recordIds,
      rememberItems: decisions,
      ...(opts?.conversationCheckpoint
        ? { conversationCheckpoint: opts.conversationCheckpoint }
        : {}),
      ...(opts?.conversationIntentBase
        ? { conversationIntentBase: opts.conversationIntentBase }
        : {}),
    });

    return {
      ...receipt,
      recordIds,
      rememberItems: decisions,
      receipt,
    };
  }

  /** List conversation-scribe checkpoints for the current private scope. */
  async scribeStatus(access: VaultStorageAccess): Promise<ScribeStatusOutput> {
    access.assertCurrent();
    if (access.scope.visibility !== "private") {
      throw new Error("Conversation scribe status is only available in the private scope.");
    }
    const binding = this.bindingKey(access.scope);
    const checkpoints: ScribeCheckpoint[] = this.listConversationCheckpointRows(binding).map(
      (row) => ({
        sessionKey: row.session_key,
        through: row.through,
        updatedAt: row.updated_at,
        ...(row.listed_at !== null ? { listedAt: row.listed_at } : {}),
        requestId: row.request_id,
      }),
    );
    return { checkpoints };
  }

  /** Compare in-scope conversation sources against saved checkpoints without writing. */
  async planConversations(
    access: VaultStorageAccess,
    input: ConversationPlanInput,
  ): Promise<ConversationPlanOutput> {
    access.assertCurrent();
    if (access.scope.visibility !== "private") {
      throw new Error("Conversation planning is only available in the private scope.");
    }
    if (!Array.isArray(input.sources) || input.sources.length > 200) {
      throw new Error("Conversation planning accepts at most 200 sources.");
    }
    for (const source of input.sources) {
      if (
        !source ||
        typeof source.sessionKey !== "string" ||
        !Number.isSafeInteger(source.updatedAt) ||
        source.updatedAt < 0
      ) {
        throw new Error("Conversation sources require a sessionKey and non-negative updatedAt.");
      }
    }
    const binding = this.bindingKey(access.scope);
    const checkpoints: ConversationCheckpoint[] = this.listConversationCheckpointRows(
      binding,
    ).map((row) => ({
      sessionKey: row.session_key,
      through: row.through,
      updatedAt: row.updated_at,
      ...(row.listed_at !== null ? { listedAt: row.listed_at } : {}),
      requestId: row.request_id,
    }));
    return planConversationsPure(input, checkpoints, access.agentId);
  }

  /**
   * Finish one fully read conversation window. Lessons and the checkpoint publish
   * together; an empty lesson list records only the checkpoint with a replayable
   * receipt. The window-derived request id makes replays idempotent.
   */
  async finishConversation(
    access: VaultStorageAccess,
    input: FinishConversationInput,
  ): Promise<FinishConversationOutput> {
    this.assertWritable(access);
    if (access.scope.visibility !== "private") {
      throw new Error("Conversation finish is only available in the private scope.");
    }
    assertFinishConversationInput(input, access.agentId);

    const scope = partitionKey(access.scope);
    const binding = this.bindingKey(access.scope);
    const requestId = conversationWindowRequestId(
      this.vaultId,
      access.agentId,
      input.sessionKey,
      input.through,
    );
    const intent = digest(canonicalJson({ operation: "finishConversation", input }));
    const baseIntent = finishConversationPayloadIntent(input);

    const existing = this.readConversationCheckpointRow(binding, input.sessionKey);
    if (existing) {
      if (existing.request_id === requestId) {
        const prior = this.findMutationRow(scope, requestId);
        if (prior) {
          const priorBase = this.conversationIntentBaseOf(prior);
          // Compare the window payload without `listedAt`; only the listing
          // observation may change after publication.
          if (priorBase !== undefined ? priorBase !== baseIntent : prior.intent !== intent) {
            throw new Error(
              `Request ID "${requestId}" already belongs to a different payload.`,
            );
          }
          if (input.listedAt !== undefined && existing.listed_at !== input.listedAt) {
            this.refreshConversationCheckpointListedAt({
              binding,
              sessionKey: input.sessionKey,
              requestId,
              listedAt: input.listedAt,
            });
            existing.listed_at = input.listedAt;
          }
        }
        const receipt = JSON.parse(existing.receipt_json) as VaultReceipt;
        return {
          ok: receipt.state === "published",
          receipt,
          alreadyPublished: true,
          sessionKey: input.sessionKey,
          through: input.through,
        };
      }
      // An older published window still replays from its original mutation receipt
      // after a newer window has advanced the checkpoint cursor.
      const stalePrior = this.findMutationRow(scope, requestId);
      if (stalePrior) {
        const staleBase = this.conversationIntentBaseOf(stalePrior);
        // A changed listing observation does not make an old window a different payload.
        if (
          staleBase !== undefined ? staleBase !== baseIntent : stalePrior.intent !== intent
        ) {
          throw new Error(
            `Request ID "${requestId}" already belongs to a different payload.`,
          );
        }
        if (stalePrior.state === "published") {
          const receipt = JSON.parse(stalePrior.receipt) as VaultReceipt;
          return {
            ok: receipt.state === "published",
            receipt,
            alreadyPublished: true,
            sessionKey: input.sessionKey,
            through: input.through,
          };
        }
      }
      if (existing.through >= input.through) {
        throw new Error("The conversation checkpoint already covers a newer source window.");
      }
    }

    const priorMutation = this.findMutationRow(scope, requestId);
    if (priorMutation) {
      const priorBase = this.conversationIntentBaseOf(priorMutation);
      if (
        priorBase !== undefined ? priorBase !== baseIntent : priorMutation.intent !== intent
      ) {
        throw new Error(`Request ID "${requestId}" already belongs to a different payload.`);
      }
    }

    if (input.lessons.length === 0) {
      const receipt = this.settleConversationCheckpointOnly({
        access,
        requestId,
        intent,
        binding,
        sessionKey: input.sessionKey,
        through: input.through,
        ...(input.listedAt !== undefined ? { listedAt: input.listedAt } : {}),
        conversationIntentBase: baseIntent,
        message: "Read the conversation window; no new lessons were learned.",
      });
      return {
        ok: receipt.state === "published",
        receipt,
        sessionKey: input.sessionKey,
        through: input.through,
      };
    }

    const throughIso = new Date(input.through).toISOString();
    const defaultAttribution = `${input.sessionKey} through ${throughIso}`;
    const extraOps: FileWriteOp[] = [];
    const extraOverlayArtifacts: Record<string, string> = {};
    const items: RememberItemInput[] = input.lessons.map((lesson, index) => {
      const relPath = `artifacts/${requestId}/lesson-${index}.txt`;
      const evidence: VaultEvidence = {
        sourceKind: "vault",
        path: relPath,
        sha256: digest(lesson.excerpt),
        filename: `lesson-${index}.txt`,
        mediaType: "text/plain",
        size: Buffer.byteLength(lesson.excerpt, "utf8"),
        attribution: lesson.attribution?.trim() || defaultAttribution,
        start_line: 1,
        end_line: lesson.excerpt.replace(/\r\n/g, "\n").split("\n").length,
      };
      extraOps.push({
        path: `${scope}/${relPath}`,
        before: null,
        after: lesson.excerpt,
        role: "artifact",
      });
      extraOverlayArtifacts[relPath] = lesson.excerpt;
      const { excerpt: _excerpt, evidence: lessonEvidence, ...rest } = lesson;
      return {
        ...rest,
        evidence: [evidence, ...(lessonEvidence ?? [])],
        attribution: lesson.attribution?.trim() || defaultAttribution,
      };
    });

    const out = await this.publishRemember(
      access,
      { requestId, items, attribution: defaultAttribution },
      intent,
      {
        extraOps,
        extraOverlayArtifacts,
        conversationCheckpoint: {
          binding,
          sessionKey: input.sessionKey,
          through: input.through,
          ...(input.listedAt !== undefined ? { listedAt: input.listedAt } : {}),
          requestId,
        },
        conversationIntentBase: baseIntent,
      },
    );

    return {
      ok: out.receipt.state === "published",
      receipt: out.receipt,
      sessionKey: input.sessionKey,
      through: input.through,
    };
  }

  /**
   * Publish 1-25 page/claim/relationship creates atomically. Every item is validated and
   * built against one scan before a single `acceptAndSettle`; any failure writes nothing.
   */
  async publishBatch(
    access: VaultStorageAccess,
    input: PublishBatchInput,
  ): Promise<PublishBatchOutput> {
    this.assertWritable(access);
    validateBatchInput(input);
    if (input.expectedVaultId !== this.vaultId) {
      throw new Error(`Connected vault changed (${this.vaultId} !== ${input.expectedVaultId}).`);
    }

    const scope = partitionKey(access.scope);
    const binding = this.bindingKey(access.scope);
    const intent = digest(canonicalJson({ operation: "publishBatch", input }));
    const prior = this.findMutationRow(scope, input.requestId);
    if (prior) {
      if (prior.intent !== intent) {
        throw new Error(
          `Request ID "${input.requestId}" already belongs to a different payload; reuse only the identical payload.`,
        );
      }
      const receipt = await this.resumeMutation(access, input.requestId);
      return {
        ok: receipt.state === "published",
        receipt,
        report: this.batchReport(input, receipt),
      };
    }

    const { requestId: _requestId, expectedPreviousRequestId: _previous, ...payload } = input;
    const payloadHash = digest(canonicalJson(payload));

    let sourceState: "missing" | "changed" | "unchanged" | undefined;
    if (input.source) {
      const row = this.readSourceReceiptRow(binding, input.source.provider, input.source.key);
      if (row && row.sha256 === input.source.sha256) {
        if (row.payload_hash !== payloadHash) {
          throw new Error(
            "Source unchanged but the batch payload differs from the prior receipt; supply the identical payload or a changed source sha256.",
          );
        }
        const receipt = JSON.parse(row.receipt_json) as VaultReceipt;
        return {
          ok: true,
          receipt,
          report: this.batchReport(input, receipt, {
            state: "unchanged",
            requestId: row.request_id,
          }),
        };
      }
      if (row) {
        if (input.expectedPreviousRequestId !== row.request_id) {
          throw new Error(
            `Source changed; reconcile the previous receipt and supply its requestId as expectedPreviousRequestId. No batch accepted.`,
          );
        }
        sourceState = "changed";
      } else {
        if (input.expectedPreviousRequestId) {
          throw new Error(
            "expectedPreviousRequestId requires an existing source receipt; no batch accepted.",
          );
        }
        sourceState = "missing";
      }
    } else if (input.expectedPreviousRequestId) {
      throw new Error("expectedPreviousRequestId requires source identity.");
    }

    const scan = await this.scanPartition(access);
    if (input.expectedOntologyFingerprint !== scan.ontologyFingerprint) {
      throw new Error("Ontology changed; inspect effective ontology before publishing a batch.");
    }

    const ids = assignBatchIds(input.items);
    const resolved = input.items.map((item) => ({
      key: item.key,
      kind: item.kind,
      input: resolveBatchRefs(item.kind, item.input, ids),
    }));

    const occupied = new Set<string>();
    const resolvePath = (directory: string, title: string, id: string): string => {
      const rel = buildSlugPath(directory, title, id, (candidate) =>
        occupied.has(candidate) ||
        fs.existsSync(path.join(this.scopeDir(access.scope), candidate)),
      );
      occupied.add(rel);
      return rel;
    };

    const eligible = computeEligibleVaultRecords(
      scan.records,
      readWithdrawnIds(this.db, binding),
      false,
    );
    const now = new Date().toISOString();
    const plan = planBatchRecords(resolved, ids, {
      scope: access.scope,
      now,
      agentId: access.agentId,
      requestId: input.requestId,
      expectedVaultId: input.expectedVaultId,
      expectedOntologyFingerprint: input.expectedOntologyFingerprint,
      ontology: scan.ontology,
      existing: eligible,
      hubPercentile: this.hubPercentile,
      defaultAttribution: `Conversation memory (${access.agentId})`,
      resolvePath,
    });

    if (
      input.source &&
      !plan.records.some((record) =>
        record.metadata.evidence?.some((e) => e.sha256 === input.source!.sha256),
      )
    ) {
      throw new Error(
        "Source sha256 must match retained evidence on a batch record; no batch accepted.",
      );
    }

    if (plan.records.length === 0) {
      const first = plan.items[0]!.record;
      const receipt: VaultReceipt = {
        requestId: input.requestId,
        state: "published",
        id: first.id,
        path: first.path,
        revision: first.revision,
        hash: first.hash,
        at: now,
        message: "All batch items already exist in active memory.",
        operation: "publishBatch",
        items: [],
        indexed: false,
        ontologyFingerprint: scan.ontologyFingerprint,
      };
      return {
        ok: true,
        receipt,
        report: {
          items: plan.items.map(
            (item): PublishBatchReportItem => ({
              key: item.key,
              kind: item.kind,
              id: item.record.id,
              revision: item.record.revision,
              hash: item.record.hash,
            }),
          ),
        },
      };
    }

    const ops: FileWriteOp[] = [];
    for (const [relPath, raw] of Object.entries(plan.artifacts)) {
      ops.push({ path: `${scope}/${relPath}`, before: null, after: raw, role: "artifact" });
    }
    for (const record of plan.records) {
      ops.push({ path: `${scope}/${record.path}`, before: null, after: record.raw, role: "record" });
    }

    const preview = await this.scanPartition(access, {
      overlayRecords: plan.records,
      overlayArtifacts: plan.artifacts,
      skipObserve: true,
    });
    const validated = plan.records.map((record) => {
      const checked = preview.records.find((candidate) => candidate.path === record.path);
      if (!checked || !checked.valid) {
        const errs = preview.issues
          .filter((issue) => issue.path === record.path)
          .map((issue) => `${issue.code}: ${issue.message}`)
          .join("; ");
        throw new Error(`Batch validation failed for "${record.path}": ${errs || "invalid record"}`);
      }
      return checked;
    });
    const validatedByPath = new Map(validated.map((record) => [record.path, record]));

    const report: PublishBatchReport = {
      items: plan.items.map((item): PublishBatchReportItem => {
        const record = validatedByPath.get(item.record.path) ?? item.record;
        return {
          key: item.key,
          kind: item.kind,
          id: record.id,
          revision: record.revision,
          hash: record.hash,
        };
      }),
      ...(input.source ? { source: { state: sourceState!, requestId: input.requestId } } : {}),
    };

    const receipt = await this.acceptAndSettle({
      access,
      requestId: input.requestId,
      intent,
      operation: "publishBatch",
      primaryRecord: validated[0]!,
      allRecords: validated,
      ops,
      ontologyFingerprint: scan.ontologyFingerprint,
      report,
      ...(input.source
        ? {
            sourceFence: {
              binding,
              provider: input.source.provider,
              key: input.source.key,
              ...(input.expectedPreviousRequestId
                ? { expectedPreviousRequestId: input.expectedPreviousRequestId }
                : {}),
            },
            sourceReceipt: {
              binding,
              source: input.source,
              requestId: input.requestId,
              payloadHash,
            },
          }
        : {}),
    });

    return { ok: receipt.state === "published", receipt, report };
  }

  private batchReport(
    input: PublishBatchInput,
    receipt: VaultReceipt,
    source?: { state: "missing" | "unchanged" | "changed"; requestId: string },
  ): PublishBatchReport {
    const stored = receipt.report as PublishBatchReport | undefined;
    if (stored && Array.isArray(stored.items)) {
      return {
        items: stored.items,
        ...(source ? { source } : stored.source ? { source: stored.source } : {}),
      };
    }
    const items = (receipt.items ?? []).map((row, index): PublishBatchReportItem => {
      const item = input.items[index];
      return {
        key: item?.key ?? row.key,
        kind: item?.kind ?? "page",
        id: row.id,
        revision: row.revision,
        hash: row.hash,
      };
    });
    return { items, ...(source ? { source } : {}) };
  }

  /** Read the latest batch receipt for a source identity, or report `missing`. */
  async sourceCheck(
    access: VaultStorageAccess,
    input: SourceCheckInput,
  ): Promise<SourceCheckOutput> {
    access.assertCurrent();
    if (
      !input.provider.trim() ||
      input.provider.length > 80 ||
      !input.key.trim() ||
      input.key.length > 300 ||
      !/^[a-f0-9]{64}$/.test(input.sha256)
    ) {
      throw new Error("Invalid source identity.");
    }
    this.verifyIdentityFence();
    this.assertReadable();
    const row = this.readSourceReceiptRow(
      this.bindingKey(access.scope),
      input.provider,
      input.key,
    );
    access.assertCurrent();
    if (!row) {
      return {
        state: "missing",
        receipt: null,
        message:
          "No batch source receipt in this scope. Legacy individual writes are not registered; resolve existing records before creating anything.",
      };
    }
    return {
      state: row.sha256 === input.sha256 ? "unchanged" : "changed",
      receipt: JSON.parse(row.receipt_json) as VaultReceipt,
      message:
        "Receipt is publication history, not proof outputs remain current. Verify its IDs; never recreate withdrawn or superseded outputs. Changed source bytes require explicit reconciliation.",
    };
  }

  /** Perform a targeted body edit on an existing active Page via optimistic lock and 5-stage publish. */
  async editBody(access: VaultStorageAccess, input: EditBodyInput): Promise<VaultReceipt> {
    this.assertWritable(access);
    if (!input.reason.trim()) {
      throw new Error("editBody requires a non-empty reason.");
    }
    if (input.expectedVaultId && input.expectedVaultId !== this.vaultId) {
      throw new Error(`Connected vault changed (${this.vaultId} !== ${input.expectedVaultId}).`);
    }

    const scope = partitionKey(access.scope);
    const intent = digest(canonicalJson({ operation: "editBody", input }));
    const replay = this.replayIfExisting(access, input.requestId, intent);
    if (replay) {
      return replay;
    }

    const scan = await this.scanPartition(access);
    if (
      input.expectedOntologyFingerprint &&
      input.expectedOntologyFingerprint !== scan.ontologyFingerprint
    ) {
      throw new Error("Ontology changed; inspect effective ontology before editing.");
    }

    const existing = scan.records.find((r) => r.id === input.id);
    if (!existing || existing.kind !== "page" || existing.lifecycle !== "active") {
      throw new Error(`Active page "${input.id}" unavailable for body edit.`);
    }

    const now = new Date().toISOString();

    if (
      existing.revision !== input.expectedRevision ||
      !hashMatches(existing.hash, input.expectedHash)
    ) {
      const priorObs = this.db
        .prepare(
          "SELECT raw FROM history WHERE scope = ? AND id = ? AND hash = ? ORDER BY sequence DESC LIMIT 1",
        )
        .get(scope, existing.id, input.expectedHash) as { raw: string } | undefined;
      const baseRaw = priorObs?.raw ?? existing.raw;
      let baseBody = existing.body;
      if (priorObs?.raw) {
        try {
          baseBody = parseMarkdownRecord(priorObs.raw, existing.path).body;
        } catch {
          baseBody = existing.body;
        }
      }
      let proposedBody: string;
      try {
        proposedBody = applyBodyEdit(baseBody, input);
      } catch {
        proposedBody =
          input.body ??
          input.newText ??
          input.replacements?.map((r) => r.newText).join("\n") ??
          input.append ??
          input.prepend ??
          baseBody;
      }
      const proposedRaw = updateFrontmatterYaml(
        baseRaw,
        {
          revision: input.expectedRevision + 1,
          updated_at: now,
          body_change: { reason: input.reason, request_id: input.requestId, at: now },
        },
        [],
        proposedBody,
      );
      return this.recordConflictMutation({
        scope,
        requestId: input.requestId,
        intent,
        operation: "editBody",
        targetId: existing.id,
        relPath: existing.path,
        expectedRevision: input.expectedRevision,
        expectedHash: input.expectedHash,
        proposedRaw,
        displacedRaw: existing.raw,
        reason: "Stale expectedRevision/expectedHash in editBody.",
      });
    }

    const nextBody = applyBodyEdit(existing.body, input);

    const eligibleRecords = computeEligibleVaultRecords(
      scan.records,
      readWithdrawnIds(this.db, this.bindingKey(access.scope)),
      false,
    );
    const budget = checkPageBodyBudget(eligibleRecords, existing.id, nextBody, this.hubPercentile);
    if (!budget.ok) {
      return {
        requestId: input.requestId,
        state: "rejected",
        id: existing.id,
        path: existing.path,
        revision: existing.revision,
        hash: existing.hash,
        at: now,
        message: `Edited body (${budget.actual} chars) exceeds budget (${budget.limit} chars).`,
        operation: "editBody",
        indexed: false,
        ontologyFingerprint: scan.ontologyFingerprint,
        budget: {
          limit: budget.limit,
          actual: budget.actual,
          largestSections: budget.largestSections,
        },
      };
    }

    const raw = updateFrontmatterYaml(
      existing.raw,
      {
        revision: existing.revision + 1,
        updated_at: now,
        body_change: { reason: input.reason, request_id: input.requestId, at: now },
      },
      [],
      nextBody,
    );
    const updated = parseMarkdownRecord(raw, existing.path);

    return this.acceptAndSettle({
      access,
      requestId: input.requestId,
      intent,
      operation: "editBody",
      primaryRecord: updated,
      allRecords: [updated],
      ops: [
        {
          path: `${scope}/${existing.path}`,
          before: existing.raw,
          after: raw,
          role: "record",
        },
      ],
      ontologyFingerprint: scan.ontologyFingerprint,
    });
  }

  /**
   * Move one body section to a new or connected page in one publication: the destination gains
   * the section verbatim (links carried, cited evidence copied), the source keeps its heading
   * with a one-line summary and link, and claims the section cites move their primary subject
   * to the destination. Every record is validated together before acceptance.
   */
  async extractSection(
    access: VaultStorageAccess,
    input: ExtractSectionInput,
  ): Promise<ExtractSectionOutput> {
    this.assertWritable(access);
    if (!input.reason?.trim()) {
      throw new Error("extractSection requires a non-empty reason.");
    }
    if (input.expectedVaultId !== this.vaultId) {
      throw new Error(`Connected vault changed (${this.vaultId} !== ${input.expectedVaultId}).`);
    }
    const scope = partitionKey(access.scope);
    const intent = digest(canonicalJson({ operation: "extractSection", input }));
    const replay = await this.replayIfExisting(access, input.requestId, intent);
    if (replay) {
      const report = replay.report as ExtractSectionReport | undefined;
      if (!report) {
        throw new Error("Section extraction replay is missing its stored report.");
      }
      return { ok: replay.state === "published", receipt: replay, report };
    }

    const scan = await this.scanPartition(access);
    if (scan.ontologyFingerprint !== input.expectedOntologyFingerprint) {
      throw new Error("Ontology changed; inspect the current definitions before extracting.");
    }
    const withdrawn = readWithdrawnIds(this.db, this.bindingKey(access.scope));
    const current = computeEligibleVaultRecords(scan.records, withdrawn, false);
    const page = (fence: { id: string; expectedRevision: number; expectedHash: string }) => {
      const matches = scan.records.filter((record) => record.id === fence.id);
      const found = matches.length === 1 ? matches[0] : undefined;
      if (
        !found ||
        !found.valid ||
        found.kind !== "page" ||
        found.lifecycle !== "active" ||
        !hashMatches(found.hash, fence.expectedHash) ||
        found.revision !== fence.expectedRevision ||
        !current.some((record) => record.id === found.id)
      ) {
        throw new Error(
          `Extraction conflict: page ${fence.id} is unavailable, inactive or changed. Reread it and retry with a new request. No publication accepted.`,
        );
      }
      return found;
    };
    const source = page(input.source);
    const section = pageSections(source.body).find(
      (candidate) => candidate.start === input.sectionStart,
    );
    if (!section) {
      throw new Error(
        `No section heading starts at offset ${input.sectionStart} of ${source.title}. Use a section start from a fresh full read or a page-budget rejection. No publication accepted.`,
      );
    }
    const graph = buildPageLinkGraph(scan.records);
    const targets = linkTargets(scan.records, current);
    const target = "id" in input.destination ? page(input.destination) : undefined;
    if (target && target.id === source.id) {
      throw new Error("A section cannot be extracted to its own page.");
    }
    const connected = new Set(graph.neighbours.get(source.id) ?? []);
    for (const record of current) {
      if (record.kind !== "relationship" || !record.valid || record.lifecycle !== "active") {
        continue;
      }
      if (record.metadata.from === source.id && record.metadata.to) {
        connected.add(record.metadata.to);
      }
      if (record.metadata.to === source.id && record.metadata.from) {
        connected.add(record.metadata.from);
      }
    }
    if (target && !connected.has(target.id)) {
      throw new Error(
        `${target.title} is not connected to ${source.title} by a body link or typed relationship. Extract to a new page, or to a connected page the section is about. No publication accepted.`,
      );
    }
    const create = "id" in input.destination ? undefined : input.destination;
    const definition = create
      ? scan.ontology.definitions.find(
          (candidate) => candidate.name === create.type && candidate.kind === "page",
        )
      : undefined;
    if (create && !definition) {
      throw new Error("Choose a valid page type from the current ontology.");
    }
    const destinationId = target?.id ?? randomUUID();
    const destinationTitle = target?.title ?? create!.title;
    const destinationPath =
      target?.path ??
      buildSlugPath(definition!.directory, create!.title, destinationId, (candidate) =>
        fs.existsSync(path.join(this.scopeDir(access.scope), candidate)),
      );
    const original = source.body.slice(section.start, section.end);
    const moved = carryLinks(source.body, section, source.path, destinationPath, targets);
    const text = moved.text.endsWith("\n") ? moved.text : moved.text + "\n";
    const join = (body: string) =>
      body + (!body || body.endsWith("\n\n") ? "" : body.endsWith("\n") ? "\n" : "\n\n") + text;
    const carried = mergeEvidence([], [
      ...sectionEvidence(source, original),
      ...(input.evidence ?? []),
    ]);
    const heading = section.heading || "section";
    const now = new Date().toISOString();

    let destinationRecord: LoadedRecord;
    let destinationBefore: string | null;
    if (target) {
      const evidence = mergeEvidence(target.metadata.evidence ?? [], carried);
      const raw = updateFrontmatterYaml(
        target.raw,
        {
          revision: target.revision + 1,
          updated_at: now,
          ...(carried.length ? { evidence } : {}),
          body_change: {
            reason: `Received section "${heading}" from ${source.title} (${source.id}): ${input.reason}`.slice(
              0,
              2000,
            ),
            request_id: input.requestId,
            at: now,
          },
        },
        [],
        join(target.body),
      );
      destinationRecord = parseMarkdownRecord(raw, target.path);
      destinationBefore = target.raw;
    } else {
      const envelope: RecordEnvelope = {
        format: RECORD_FORMAT,
        id: destinationId,
        revision: 1,
        kind: "page",
        type: create!.type,
        title: create!.title,
        scope: access.scope,
        recorded_at: now,
        updated_at: now,
        lifecycle: "active",
        ...(create!.aliases?.length ? { aliases: create!.aliases } : {}),
        ...(carried.length ? { evidence: carried } : {}),
        body: text,
      };
      const raw = serializeMarkdownRecord(envelope);
      destinationRecord = parseMarkdownRecord(raw, destinationPath);
      destinationBefore = null;
    }

    // The heading stays so the outline survives; one summary line links the new home.
    const headingEnd = source.body.indexOf("\n", section.start);
    const headingLine = source.body.slice(
      section.start,
      headingEnd === -1 || headingEnd > section.end ? section.end : headingEnd,
    );
    const label = destinationTitle.replace(/[[\]|\r\n]+/g, " ").trim();
    const stub = `${headingLine}\n\n${input.summary.trim()} See [[${destinationId}|${label}]].${/\n\s*\n$/.test(original) ? "\n\n" : "\n"}`;
    const shrunkRaw = updateFrontmatterYaml(
      source.raw,
      {
        revision: source.revision + 1,
        updated_at: now,
        body_change: {
          reason: `Extracted section "${heading}" to ${destinationTitle} (${destinationId}): ${input.reason}`.slice(
            0,
            2000,
          ),
          request_id: input.requestId,
          at: now,
        },
      },
      [],
      source.body.slice(0, section.start) + stub + source.body.slice(section.end),
    );
    const shrunk = parseMarkdownRecord(shrunkRaw, source.path);

    const destinationBudget = checkPageBodyBudget(
      current,
      destinationId,
      destinationRecord.body,
      this.hubPercentile,
    );
    if (!destinationBudget.ok) {
      throw new Error(
        `Destination page body (${destinationBudget.actual} chars) exceeds budget (${destinationBudget.limit} chars). Extract a smaller section first.`,
      );
    }
    const sourceBudget = checkPageBodyBudget(
      current,
      source.id,
      shrunk.body,
      this.hubPercentile,
    );
    if (!sourceBudget.ok) {
      throw new Error(
        `Source page body (${sourceBudget.actual} chars) exceeds budget (${sourceBudget.limit} chars).`,
      );
    }

    // Claims the section cites that name the source as a subject also belong to the destination.
    const claims = current
      .filter(
        (record) =>
          record.kind === "claim" &&
          moved.linked.has(record.id) &&
          record.metadata.entities?.includes(source.id) &&
          record.metadata.entities[0] !== destinationId,
      )
      .map((before) => ({
        before,
        after: relinkClaim(before, destinationId, {
          reason: `Section "${heading}" moved from ${source.title} to ${destinationTitle}.`,
          actor: "agent",
          requestId: input.requestId,
          at: now,
        }),
      }));

    const records: LoadedRecord[] = [destinationRecord, shrunk, ...claims.map((claim) => claim.after)];
    const preview = await this.scanPartition(access, {
      overlayRecords: records,
      skipObserve: true,
    });
    const active = computeEligibleVaultRecords(preview.records, withdrawn, false);
    for (const record of records) {
      const checked = preview.records.find(
        (candidate) => candidate.id === record.id && candidate.path === record.path,
      );
      const metadata = record.metadata;
      const refs = [
        ...(metadata.dependencies ?? []),
        ...(metadata.entities ?? []),
        ...[metadata.owner, metadata.source_page].filter((value): value is string => Boolean(value)),
      ];
      if (!checked || !checked.valid || refs.some((id) => !active.some((r) => r.id === id))) {
        const issues = preview.issues
          .filter((issue) => issue.path === record.path)
          .map((issue) => issue.code)
          .join(", ");
        throw new Error(
          `Extraction validation failed for ${record.title}: ${
            issues || "inactive or missing references"
          }`,
        );
      }
    }
    const afterLinks = linkTargets(preview.records, active);
    const landed = preview.records.find((record) => record.id === destinationId)!;
    if (
      !landed.body.endsWith(text) ||
      carried.some(
        (citation) =>
          !(landed.metadata.evidence ?? []).some(
            (candidate) => evidenceKey(candidate) === evidenceKey(citation),
          ),
      )
    ) {
      throw new Error("Extraction verification failed; no publication accepted.");
    }
    verifyMovedLinks(
      moved,
      {
        source,
        shrunk,
        ...(target ? { target } : {}),
        landed,
      },
      afterLinks,
      {
        section,
        stubEnd: section.start + stub.length,
        appended: landed.body.length - text.length,
        destinationId,
      },
    );

    const report: ExtractSectionReport = {
      sourceId: source.id,
      destinationId,
      heading: truncateUtf16Safe(heading, 200),
      movedChars: section.end - section.start,
      carriedEvidence: carried.length,
      relinkedClaims: claims.length,
    };
    const ops: FileWriteOp[] = [
      {
        path: `${scope}/${destinationPath}`,
        before: destinationBefore,
        after: destinationRecord.raw,
        role: "record",
      },
      {
        path: `${scope}/${source.path}`,
        before: source.raw,
        after: shrunk.raw,
        role: "record",
      },
      ...claims.map((claim) => ({
        path: `${scope}/${claim.before.path}`,
        before: claim.before.raw,
        after: claim.after.raw,
        role: "record" as const,
      })),
    ];
    const receipt = await this.acceptAndSettle({
      access,
      requestId: input.requestId,
      intent,
      operation: "extractSection",
      primaryRecord: destinationRecord,
      allRecords: records,
      ops,
      ontologyFingerprint: scan.ontologyFingerprint,
      targetId: source.id,
      replacementId: destinationId,
      reason: input.reason,
      report,
    });
    return { ok: receipt.state === "published", receipt, report };
  }

  /**
   * Preview or publish one explicit support-set/representation revision without source deletion.
   * Annotation support evidence stays attached; body, title, lifecycle, and other metadata are
   * unchanged.
   */
  async reconcileEvidence(
    access: VaultStorageAccess,
    input: ReconcileEvidenceInput,
  ): Promise<ReconcileEvidenceOutput> {
    this.assertWritable(access);
    if (!input.reason?.trim()) {
      throw new Error("reconcileEvidence requires a non-empty reason.");
    }
    if (input.expectedVaultId !== this.vaultId) {
      throw new Error(`Connected vault changed (${this.vaultId} !== ${input.expectedVaultId}).`);
    }
    const scope = partitionKey(access.scope);
    const intent = digest(canonicalJson({ operation: "reconcileEvidence", input }));
    const replay = await this.replayIfExisting(access, input.requestId, intent);
    if (replay) {
      const report = replay.report as ReconcileEvidenceReport | undefined;
      return {
        ok: replay.state === "published",
        receipt: replay,
        report: report ?? {
          id: input.id,
          representation: input.representation,
          beforeEvidence: 0,
          afterEvidence: 0,
        },
      };
    }

    const scan = await this.scanPartition(access);
    if (scan.ontologyFingerprint !== input.expectedOntologyFingerprint) {
      throw new Error("Ontology changed; inspect before reconciling evidence.");
    }
    const matches = scan.records.filter((record) => record.id === input.id);
    if (matches.length !== 1) {
      throw new Error("Evidence reconciliation target unavailable or ambiguous.");
    }
    const previous = matches[0]!;
    if (
      !previous.valid ||
      !hashMatches(previous.hash, input.expectedHash) ||
      previous.revision !== input.expectedRevision
    ) {
      throw new Error("Evidence reconciliation conflict: target invalid or changed.");
    }
    if (
      input.evidence !== undefined &&
      (previous.kind !== "page" || previous.lifecycle !== "active")
    ) {
      throw new Error("Current evidence replacement requires an active page.");
    }

    const built = buildEvidenceRevision(previous, input);
    const beforeEvidence = previous.metadata.evidence?.length ?? 0;
    const afterEvidence = built.metadata.evidence?.length ?? 0;

    const preview = await this.scanPartition(access, {
      overlayRecords: [built.record],
      skipObserve: true,
    });
    const checked = preview.records.find(
      (record) => record.id === built.record.id && record.path === built.record.path,
    );
    if (!checked || !checked.valid) {
      const issues = preview.issues
        .filter((issue) => issue.path === previous.path)
        .map((issue) => issue.code)
        .join(", ");
      throw new Error(
        `Evidence reconciliation validation failed: ${issues || "invalid evidence"}`,
      );
    }

    access.assertCurrent();
    if (input.dryRun) {
      return {
        state: "preview",
        id: input.id,
        revision: previous.revision,
        hash: previous.hash,
        beforeBytes: Buffer.byteLength(previous.raw, "utf8"),
        afterBytes: Buffer.byteLength(built.record.raw, "utf8"),
        descriptors: descriptorCount(built.metadata.evidence ?? []),
        beforeEvidence,
        afterEvidence,
        representation: input.representation,
      };
    }

    const report: ReconcileEvidenceReport = {
      id: input.id,
      representation: input.representation,
      beforeEvidence,
      afterEvidence,
    };
    const receipt = await this.acceptAndSettle({
      access,
      requestId: input.requestId,
      intent,
      operation: "reconcileEvidence",
      primaryRecord: built.record,
      allRecords: [built.record],
      ops: [
        {
          path: `${scope}/${previous.path}`,
          before: previous.raw,
          after: built.record.raw,
          role: "record",
        },
      ],
      ontologyFingerprint: scan.ontologyFingerprint,
      targetId: previous.id,
      reason: input.reason,
      report,
    });
    return { ok: receipt.state === "published", receipt, report };
  }

  /** Atomically publish a replacement Claim or Relationship and mark the superseded original inactive. */
  async correct(access: VaultStorageAccess, input: CorrectInput): Promise<VaultReceipt> {
    this.assertWritable(access);
    if (!input.reason.trim()) {
      throw new Error("correct requires a non-empty reason.");
    }
    if (input.expectedVaultId && input.expectedVaultId !== this.vaultId) {
      throw new Error(`Connected vault changed (${this.vaultId} !== ${input.expectedVaultId}).`);
    }

    const scope = partitionKey(access.scope);
    const intent = digest(canonicalJson({ operation: "correct", input }));
    const replay = this.replayIfExisting(access, input.requestId, intent);
    if (replay) {
      return replay;
    }

    const scan = await this.scanPartition(access);
    if (
      input.expectedOntologyFingerprint &&
      input.expectedOntologyFingerprint !== scan.ontologyFingerprint
    ) {
      throw new Error("Ontology changed; inspect effective ontology before correcting.");
    }

    const target = scan.records.find((r) => r.id === input.id);
    if (!target || target.kind === "page" || target.lifecycle !== "active" || !target.valid) {
      throw new Error(`Correction target "${input.id}" is unavailable, inactive, or a page.`);
    }
    if (target.kind !== input.replacement.kind) {
      throw new Error("Replacement record kind must match the corrected target kind.");
    }

    const impact = computeLifecycleImpact(scan.records, target.id);
    const blockedRefs = new Set([target.id, ...impact.items.map((i) => i.id)]);
    const repRefs = [
      ...(input.replacement.dependencies ?? []),
      ...(input.replacement.entities ?? []),
      ...[input.replacement.from, input.replacement.to, input.replacement.owner].filter(
        (v): v is string => Boolean(v),
      ),
    ];
    if (repRefs.some((ref) => blockedRefs.has(ref))) {
      throw new Error("Replacement cannot depend on the superseded record or its dependents.");
    }

    const replacementId = randomUUID();
    const now = new Date().toISOString();
    const evidence = input.replacement.evidence ?? target.metadata.evidence ?? [];
    const attribution =
      input.replacement.attribution?.trim() ||
      target.metadata.attribution ||
      `Corrected by ${access.agentId}`;

    const repDir =
      input.replacement.kind === "claim"
        ? "claims/"
        : (scan.ontology.definitions.find(
            (d) => d.kind === "relationship" && d.name === input.replacement.label,
          )?.directory ?? "relationships/");

    const replacementPath = buildSlugPath(
      repDir,
      input.replacement.title,
      replacementId,
      (candidate) => fs.existsSync(path.join(this.scopeDir(access.scope), candidate)),
    );

    const replacementEnvelope: RecordEnvelope = {
      format: RECORD_FORMAT,
      id: replacementId,
      revision: 1,
      kind: input.replacement.kind,
      title: input.replacement.title,
      scope: access.scope,
      recorded_at: now,
      updated_at: now,
      lifecycle: "active",
      supersedes: target.id,
      lifecycle_change: {
        reason: input.reason,
        at: now,
        actor: access.agentId,
        request_id: input.requestId,
      },
      attribution,
      evidence,
      ...(input.replacement.kind === "claim"
        ? {
            claim_kind: input.replacement.claim_kind ?? target.metadata.claim_kind ?? "fact",
            assertion_origin:
              input.replacement.assertion_origin ?? target.metadata.assertion_origin ?? "source",
            ...(input.replacement.entities ? { entities: input.replacement.entities } : {}),
            ...(input.replacement.occurred_at ? { occurred_at: input.replacement.occurred_at } : {}),
            ...(input.replacement.due_at ? { due_at: input.replacement.due_at } : {}),
            ...(input.replacement.owner ? { owner: input.replacement.owner } : {}),
          }
        : {
            from: input.replacement.from ?? target.metadata.from,
            to: input.replacement.to ?? target.metadata.to,
            label: input.replacement.label ?? target.metadata.label,
            ...(input.replacement.fields ? { fields: input.replacement.fields } : {}),
          }),
      ...(input.replacement.dependencies ? { dependencies: input.replacement.dependencies } : {}),
      ...(input.replacement.valid_from ? { valid_from: input.replacement.valid_from } : {}),
      ...(input.replacement.valid_until ? { valid_until: input.replacement.valid_until } : {}),
      ...(input.replacement.expires_at ? { expires_at: input.replacement.expires_at } : {}),
      body: input.replacement.body,
    };

    const replacementRaw = serializeMarkdownRecord(replacementEnvelope);
    if (
      target.revision !== input.expectedRevision ||
      !hashMatches(target.hash, input.expectedHash)
    ) {
      return this.recordConflictMutation({
        scope,
        requestId: input.requestId,
        intent,
        operation: "correct",
        targetId: target.id,
        relPath: target.path,
        expectedRevision: input.expectedRevision,
        expectedHash: input.expectedHash,
        proposedRaw: replacementRaw,
        displacedRaw: target.raw,
        reason: "Stale expectedRevision/expectedHash on correction target.",
      });
    }

    const supersededTarget = buildLifecycleRevision(
      target,
      "superseded",
      { reason: input.reason, requestId: input.requestId },
      access.agentId,
      replacementId,
    );
    const replacementRecord = parseMarkdownRecord(replacementRaw, replacementPath);

    const preview = await this.scanPartition(access, {
      overlayRecords: [supersededTarget, replacementRecord],
      skipObserve: true,
    });
    const checkedReplacement = preview.records.find((r) => r.id === replacementId);
    if (!checkedReplacement || !checkedReplacement.valid) {
      const errs = preview.issues
        .filter((i) => i.path === replacementPath)
        .map((i) => `${i.code}: ${i.message}`)
        .join("; ");
      throw new Error(`Correction replacement validation failed: ${errs || replacementPath}`);
    }

    return this.acceptAndSettle({
      access,
      requestId: input.requestId,
      intent,
      operation: "correct",
      primaryRecord: replacementRecord,
      allRecords: [replacementRecord, supersededTarget],
      ops: [
        {
          path: `${scope}/${replacementPath}`,
          before: null,
          after: replacementRaw,
          role: "record",
        },
        {
          path: `${scope}/${target.path}`,
          before: target.raw,
          after: supersededTarget.raw,
          role: "record",
        },
      ],
      targetId: target.id,
      replacementId,
      reason: input.reason,
      impact,
      ontologyFingerprint: scan.ontologyFingerprint,
    });
  }

  /**
   * Publish one directed, evidenced Relationship between two active Pages in this scope.
   * The ontology label and endpoint constraints are validated before acceptance.
   */
  async createRelationship(
    access: VaultStorageAccess,
    input: CreateRelationshipInput,
  ): Promise<CreateRelationshipOutput> {
    this.assertWritable(access);
    if (input.expectedVaultId && input.expectedVaultId !== this.vaultId) {
      throw new Error(`Connected vault changed (${this.vaultId} !== ${input.expectedVaultId}).`);
    }
    const rel = input.relationship;
    if (!rel.attribution.trim()) {
      throw new Error("createRelationship requires a non-empty attribution.");
    }
    if (!rel.evidence?.length) {
      throw new Error("createRelationship requires non-empty evidence.");
    }

    const scope = partitionKey(access.scope);
    const intent = digest(canonicalJson({ operation: "createRelationship", input }));
    const replay = await this.replayIfExisting(access, input.requestId, intent);
    if (replay) {
      return { ok: replay.state === "published", receipt: replay, id: replay.id };
    }

    const scan = await this.scanPartition(access);
    if (
      input.expectedOntologyFingerprint &&
      input.expectedOntologyFingerprint !== scan.ontologyFingerprint
    ) {
      throw new Error("Ontology changed; inspect effective ontology before creating a relationship.");
    }

    const withdrawn = readWithdrawnIds(this.db, this.bindingKey(access.scope));
    const eligibleEndpoints = computeEligibleVaultRecords(scan.records, withdrawn, false);
    const from = eligibleEndpoints.find((r) => r.id === rel.from && r.kind === "page");
    const to = eligibleEndpoints.find((r) => r.id === rel.to && r.kind === "page");
    if (!from) {
      throw new Error(`Relationship from endpoint "${rel.from}" is not an active page in scope.`);
    }
    if (!to) {
      throw new Error(`Relationship to endpoint "${rel.to}" is not an active page in scope.`);
    }
    if (from.id === to.id) {
      throw new Error("Relationship endpoints must be different pages; self-loops are not allowed.");
    }

    const definition = scan.ontology.definitions.find(
      (d) => d.kind === "relationship" && d.name === rel.label,
    );
    if (!definition) {
      throw new Error(`Relationship label "${rel.label}" is not declared by the effective ontology.`);
    }
    if (definition.from_types && !definition.from_types.includes(from.type)) {
      throw new Error(
        `Relationship endpoint-type violation: "${rel.label}" does not accept "${from.type}" as from.`,
      );
    }
    if (definition.to_types && !definition.to_types.includes(to.type)) {
      throw new Error(
        `Relationship endpoint-type violation: "${rel.label}" does not accept "${to.type}" as to.`,
      );
    }

    const id = randomUUID();
    const now = new Date().toISOString();
    const title = rel.type.trim() || `${from.title} ${rel.label} ${to.title}`;
    const relPath = buildSlugPath(definition.directory, title, id, (candidate) =>
      fs.existsSync(path.join(this.scopeDir(access.scope), candidate)),
    );
    const envelope: RecordEnvelope = {
      format: RECORD_FORMAT,
      id,
      revision: 1,
      kind: "relationship",
      title,
      scope: access.scope,
      recorded_at: now,
      updated_at: now,
      lifecycle: "active",
      from: from.id,
      to: to.id,
      label: rel.label,
      attribution: rel.attribution.trim(),
      evidence: rel.evidence,
      ...(rel.fields ? { fields: rel.fields } : {}),
      ...(rel.validFrom ? { valid_from: rel.validFrom } : {}),
      ...(rel.validUntil ? { valid_until: rel.validUntil } : {}),
      ...(rel.expiresAt ? { expires_at: rel.expiresAt } : {}),
      body: "",
    };
    const raw = serializeMarkdownRecord(envelope);
    const record = parseMarkdownRecord(raw, relPath);

    const preview = await this.scanPartition(access, {
      overlayRecords: [record],
      skipObserve: true,
    });
    const checked = preview.records.find((r) => r.path === relPath);
    if (!checked || !checked.valid) {
      const errs = preview.issues
        .filter((i) => i.path === relPath)
        .map((i) => `${i.code}: ${i.message}`)
        .join("; ");
      throw new Error(`Relationship validation failed: ${errs || relPath}`);
    }

    const receipt = await this.acceptAndSettle({
      access,
      requestId: input.requestId,
      intent,
      operation: "createRelationship",
      primaryRecord: record,
      allRecords: [record],
      ops: [{ path: `${scope}/${relPath}`, before: null, after: raw, role: "record" }],
      ontologyFingerprint: scan.ontologyFingerprint,
    });
    return { ok: receipt.state === "published", receipt, id };
  }

  /**
   * Revise annotations, entity links, evidence, or aliases under a revision/hash fence.
   * Body, title, and lifecycle are preserved.
   */
  async annotate(access: VaultStorageAccess, input: AnnotateInput): Promise<AnnotateOutput> {
    this.assertWritable(access);
    if (!input.reason.trim()) {
      throw new Error("annotate requires a non-empty reason.");
    }
    if (input.expectedVaultId && input.expectedVaultId !== this.vaultId) {
      throw new Error(`Connected vault changed (${this.vaultId} !== ${input.expectedVaultId}).`);
    }

    const scope = partitionKey(access.scope);
    const intent = digest(canonicalJson({ operation: "annotate", input }));
    const replay = await this.replayIfExisting(access, input.requestId, intent);
    if (replay) {
      return { ok: replay.state === "published", receipt: replay, id: replay.id };
    }

    const scan = await this.scanPartition(access);
    if (
      input.expectedOntologyFingerprint &&
      input.expectedOntologyFingerprint !== scan.ontologyFingerprint
    ) {
      throw new Error("Ontology changed; inspect effective ontology before annotating.");
    }
    const target = scan.records.find((r) => r.id === input.id);
    if (!target || target.lifecycle !== "active" || !target.valid) {
      throw new Error(`Annotation target "${input.id}" is unavailable, inactive, or invalid.`);
    }

    const withdrawn = readWithdrawnIds(this.db, this.bindingKey(access.scope));
    const eligibleRecords = computeEligibleVaultRecords(scan.records, withdrawn, false);
    const activePages = eligibleRecords.filter((r) => r.kind === "page");
    const annotations = input.annotations ?? {};

    const byId = new Map<string, LoadedRecord[]>();
    for (const record of scan.records) {
      byId.set(record.id, [...(byId.get(record.id) ?? []), record]);
    }
    const reference = (id: string, kind: RecordKind, label: string): void => {
      const found = byId.get(id) ?? [];
      if (id === target.id || found.length !== 1 || found[0]!.kind !== kind) {
        throw new Error(`Invalid ${label} annotation reference: ${id}`);
      }
    };

    if (input.entities !== undefined) {
      if (target.kind !== "claim") {
        throw new Error("entities may only annotate a claim.");
      }
      for (const entityId of input.entities) {
        if (!activePages.some((page) => page.id === entityId)) {
          throw new Error(`Referenced entity "${entityId}" is not an active page in scope.`);
        }
      }
    }
    if (input.aliases !== undefined && target.kind !== "page") {
      throw new Error("aliases may only annotate a page.");
    }
    if (input.aliases?.add?.length && input.aliases?.remove?.length) {
      const removeKeys = new Set(input.aliases.remove.map(normalizeQueryText));
      for (const alias of input.aliases.add) {
        if (removeKeys.has(normalizeQueryText(alias))) {
          throw new Error(`Alias "${alias}" cannot be added and removed in the same request.`);
        }
      }
    }
    if (annotations.source_page) {
      reference(annotations.source_page, "page", "source_page");
    }
    if (
      annotations.source_event &&
      (target.kind !== "claim" ||
        target.metadata.claim_kind !== "event" ||
        !(annotations.source_page ?? target.metadata.source_page))
    ) {
      throw new Error("source_event requires an event claim and its source page.");
    }
    if (annotations.identity) {
      if (target.kind !== "page") {
        throw new Error("Identity annotations require a page.");
      }
      if (annotations.identity.status === "resolved" && annotations.identity.candidates?.length) {
        throw new Error("Resolved identity cannot have unresolved candidates.");
      }
      for (const candidate of annotations.identity.candidates ?? []) {
        reference(candidate.id, "page", "identity candidate");
      }
    }
    if (annotations.continuity?.length) {
      if (target.kind !== "claim") {
        throw new Error("Assertion continuity requires a claim.");
      }
      for (const link of annotations.continuity) {
        reference(link.id, "claim", "continuity");
      }
    }
    if (input.aliases?.add?.length && target.kind === "page") {
      for (const alias of input.aliases.add) {
        if (!isIdentityAlias(alias)) {
          continue;
        }
        const key = normalizeQueryText(alias);
        const owner = activePages.find(
          (page) =>
            page.id !== target.id &&
            page.type === target.type &&
            (page.metadata.aliases ?? []).some((existing) => normalizeQueryText(existing) === key),
        );
        if (owner) {
          throw new Error(
            `Identity alias "${alias}" already belongs to active page "${owner.id}"; merge those pages instead.`,
          );
        }
      }
    }

    const now = new Date().toISOString();
    const changes: AnnotationChanges = {
      ...(input.annotations ? { annotations: input.annotations } : {}),
      ...(input.entities !== undefined ? { entities: input.entities } : {}),
      ...(input.addEvidence?.length ? { addEvidence: input.addEvidence } : {}),
      ...(input.aliases ? { aliases: input.aliases } : {}),
    };
    const built = buildAnnotationRevision(target, changes, now);

    if (
      target.revision !== input.expectedRevision ||
      !hashMatches(target.hash, input.expectedHash)
    ) {
      return {
        ok: false,
        receipt: this.recordConflictMutation({
          scope,
          requestId: input.requestId,
          intent,
          operation: "annotate",
          targetId: target.id,
          relPath: target.path,
          expectedRevision: input.expectedRevision,
          expectedHash: input.expectedHash,
          proposedRaw: built.raw,
          displacedRaw: target.raw,
          reason: "Stale expectedRevision/expectedHash on annotation target.",
        }),
        id: target.id,
      };
    }

    if (!hasEffectiveAnnotationChanges(target, changes)) {
      return {
        ok: true,
        receipt: {
          requestId: input.requestId,
          state: "published",
          id: target.id,
          path: target.path,
          revision: target.revision,
          hash: target.hash,
          at: now,
          message: "No annotation changes were applied; revision is unchanged.",
          operation: "annotate",
          indexed: false,
          ontologyFingerprint: scan.ontologyFingerprint,
        },
        id: target.id,
      };
    }

    const preview = await this.scanPartition(access, {
      overlayRecords: [built.record],
      skipObserve: true,
    });
    const checked = preview.records.find((r) => r.id === target.id);
    if (!checked || !checked.valid) {
      const errs = preview.issues
        .filter((i) => i.path === target.path)
        .map((i) => `${i.code}: ${i.message}`)
        .join("; ");
      throw new Error(`Annotation validation failed: ${errs || target.path}`);
    }

    const receipt = await this.acceptAndSettle({
      access,
      requestId: input.requestId,
      intent,
      operation: "annotate",
      primaryRecord: built.record,
      allRecords: [built.record],
      ops: [
        {
          path: `${scope}/${target.path}`,
          before: target.raw,
          after: built.raw,
          role: "record",
        },
      ],
      ontologyFingerprint: scan.ontologyFingerprint,
    });
    return { ok: receipt.state === "published", receipt, id: target.id };
  }

  /**
   * Zero-model relink of unlinked Claims to the one page they name. `dryRun` only plans;
   * otherwise each link is published as an entities-only annotation.
   */
  async relink(access: VaultStorageAccess, input: RelinkInput = {}): Promise<RelinkOutput> {
    const dryRun = input.dryRun !== false;
    if (input.include === "all" && !dryRun) {
      throw new Error('include:"all" requires dryRun:true.');
    }
    if (dryRun) {
      access.assertCurrent();
    } else {
      this.assertWritable(access);
    }

    const limit = Math.min(500, Math.max(1, Math.trunc(input.limit ?? 100)));
    const include = input.include ?? "remembered";
    const scan = await this.scanPartition(access);
    const withdrawn = readWithdrawnIds(this.db, this.bindingKey(access.scope));
    const eligible = computeEligibleVaultRecords(scan.records, withdrawn, false);
    const activePages = eligible.filter((r) => r.kind === "page" && r.lifecycle === "active");
    const entityTypes = new Set(
      scan.ontology.definitions
        .filter((definition) => definition.kind === "page" && definition.primitive === "entity")
        .map((definition) => definition.name),
    );
    const entityPages = activePages.filter((page) => entityTypes.has(page.type));
    const rememberedExcerpt = /^artifacts\/[a-f0-9-]{36}\/excerpt\.txt$/;

    const candidates = eligible
      .filter(
        (r) =>
          r.kind === "claim" &&
          r.lifecycle === "active" &&
          !r.metadata.entities?.length &&
          (include === "all"
            ? !r.metadata.source_page
            : (r.metadata.evidence ?? []).some((evidence) =>
                rememberedExcerpt.test(evidence.path),
              )),
      )
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

    const remaining = input.cursor
      ? candidates.filter((record) => record.id > input.cursor!)
      : candidates;
    const batch = remaining.slice(0, limit);
    const nextCursor = remaining.length > limit ? batch.at(-1)!.id : null;

    const plans = batch.map((record) => planRelink(record, activePages, entityPages));
    let linked = 0;
    let failed = 0;
    const publishedIds = new Set<string>();
    const scope = partitionKey(access.scope);

    if (dryRun) {
      linked = plans.filter((plan) => plan.outcome === "linked").length;
    } else {
      for (const plan of plans) {
        if (plan.outcome !== "linked" || !plan.subject) {
          continue;
        }
        const requestId = relinkRequestId(plan.record, plan.subject.id);
        const built = buildAnnotationRevision(
          plan.record,
          { entities: [plan.subject.id] },
          new Date().toISOString(),
        );
        const intent = digest(
          canonicalJson({
            operation: "relink",
            id: plan.record.id,
            revision: plan.record.revision,
            subjectId: plan.subject.id,
          }),
        );
        try {
          const receipt = await this.acceptAndSettle({
            access,
            requestId,
            intent,
            operation: "annotate",
            primaryRecord: built.record,
            allRecords: [built.record],
            ops: [
              {
                path: `${scope}/${plan.record.path}`,
                before: plan.record.raw,
                after: built.raw,
                role: "record",
              },
            ],
            ontologyFingerprint: scan.ontologyFingerprint,
          });
          if (receipt.state === "published") {
            linked += 1;
            publishedIds.add(plan.record.id);
          } else {
            failed += 1;
          }
        } catch {
          failed += 1;
        }
      }
    }

    const ambiguous = plans.filter((plan) => plan.outcome === "ambiguous").length;
    const noSubject = plans.filter((plan) => plan.outcome === "no_subject").length;
    const examples: RelinkExample[] = plans
      .filter(
        (plan) =>
          dryRun || plan.outcome !== "linked" || publishedIds.has(plan.record.id),
      )
      .slice(0, 40)
      .map((plan) => ({
        id: plan.record.id,
        title: plan.record.title,
        outcome: plan.outcome,
        ...(plan.tier ? { tier: plan.tier } : {}),
        ...(plan.subject
          ? { subject: { id: plan.subject.id, title: plan.subject.title } }
          : {}),
        ...(plan.reason ? { reason: plan.reason } : {}),
      }));

    const message = dryRun
      ? `Examined ${plans.length} unlinked claim(s); ${linked} would link, ${ambiguous} ambiguous, ${noSubject} without a subject.`
      : `Examined ${plans.length} unlinked claim(s); linked ${linked}, ${ambiguous} ambiguous, ${noSubject} without a subject, ${failed} failed.`;

    return {
      dryRun,
      scanned: plans.length,
      linked,
      ambiguous,
      noSubject,
      failed,
      examples,
      nextCursor,
      message,
    };
  }

  /** Read-only ontology projection (catalog / definitions / sources / diagnostics). */
  async ontologyView(
    access: VaultStorageAccess,
    input: OntologyViewInput = {},
  ): Promise<OntologyViewOutput> {
    access.assertCurrent();
    const partitionDir = this.scopeDir(access.scope);
    const issues: OntologyIssue[] = [];
    let ontology: Ontology;
    let sources: OntologySource[];
    let records: LoadedRecord[] = [];

    if (fs.existsSync(partitionDir)) {
      // Use the standard read fence: identity check plus pending/conflict blocking.
      const scan = await this.scanPartition(access);
      ontology = scan.ontology;
      sources = scan.sources ?? [];
      issues.push(...scan.issues);
      records = scan.records;
    } else {
      sources = collectPartitionOntologySources(partitionDir, issues);
      const resolved = resolveOntologySources(sources, issues);
      if (!resolved) {
        throw new Error(
          `Effective ontology unavailable: ${issues.map((i) => i.message).join("; ") || "unknown error"}`,
        );
      }
      ontology = resolved;
    }

    return projectOntologyView({ ontology, sources, issues, records }, input);
  }

  /** Irreversibly withdraw a record, writing a durable tombstone to block disk resurrection. */
  async withdraw(access: VaultStorageAccess, input: WithdrawInput): Promise<VaultReceipt> {
    this.assertWritable(access);
    if (!input.reason.trim()) {
      throw new Error("withdraw requires a non-empty reason.");
    }
    if (input.expectedVaultId && input.expectedVaultId !== this.vaultId) {
      throw new Error(`Connected vault changed (${this.vaultId} !== ${input.expectedVaultId}).`);
    }

    const scope = partitionKey(access.scope);
    const intent = digest(canonicalJson({ operation: "withdraw", input }));
    const replay = this.replayIfExisting(access, input.requestId, intent);
    if (replay) {
      return replay;
    }

    const scan = await this.scanPartition(access);
    const target = scan.records.find((r) => r.id === input.id);
    if (!target || target.lifecycle === "withdrawn") {
      throw new Error(`Withdraw target "${input.id}" is unavailable or already withdrawn.`);
    }

    const withdrawnRecord = buildLifecycleRevision(
      target,
      "withdrawn",
      { reason: input.reason, requestId: input.requestId },
      access.agentId,
    );

    if (
      (input.expectedRevision !== undefined && target.revision !== input.expectedRevision) ||
      (input.expectedHash !== undefined && !hashMatches(target.hash, input.expectedHash))
    ) {
      return this.recordConflictMutation({
        scope,
        requestId: input.requestId,
        intent,
        operation: "withdraw",
        targetId: target.id,
        relPath: target.path,
        expectedRevision: input.expectedRevision ?? target.revision,
        expectedHash: input.expectedHash ?? target.hash,
        proposedRaw: withdrawnRecord.raw,
        displacedRaw: target.raw,
        reason: "Stale expectedRevision/expectedHash on withdraw target.",
      });
    }

    const impact = computeLifecycleImpact(scan.records, target.id);
    return this.acceptAndSettle({
      access,
      requestId: input.requestId,
      intent,
      operation: "withdraw",
      primaryRecord: withdrawnRecord,
      allRecords: [withdrawnRecord],
      ops: [
        {
          path: `${scope}/${target.path}`,
          before: target.raw,
          after: withdrawnRecord.raw,
          role: "record",
        },
      ],
      targetId: target.id,
      reason: input.reason,
      impact,
      ontologyFingerprint: scan.ontologyFingerprint,
    });
  }

  /**
   * Supersede 1-25 active Claims with one existing Claim, or undo a supersession previously
   * performed by this tool. The superseding Claim is never rewritten.
   */
  async supersede(access: VaultStorageAccess, input: SupersedeInput): Promise<SupersedeOutput> {
    this.assertWritable(access);
    if (!input.reason.trim()) {
      throw new Error("supersede requires a non-empty reason.");
    }
    assertLifecycleRequestId(input.requestId);
    if (input.expectedVaultId && input.expectedVaultId !== this.vaultId) {
      throw new Error(`Connected vault changed (${this.vaultId} !== ${input.expectedVaultId}).`);
    }
    const scope = partitionKey(access.scope);
    const intent = digest(canonicalJson({ operation: "supersede", input }));
    const replay = await this.replayIfExisting(access, input.requestId, intent);
    if (replay) {
      const ids = input.superseded.map((fence) => fence.id);
      const fallback: SupersedeReport = {
        byId: input.by.id,
        supersededIds: input.undo ? [] : ids,
        ...(input.undo ? { restoredIds: ids } : {}),
        impact: replay.impact ?? {
          items: [],
          total: 0,
          message: "No dependent records were affected.",
        },
      };
      return {
        ok: true,
        action: "supersede",
        receipt: replay,
        report: (replay.report as SupersedeReport | undefined) ?? fallback,
      };
    }

    const scan = await this.scanPartition(access);
    if (
      input.expectedOntologyFingerprint &&
      input.expectedOntologyFingerprint !== scan.ontologyFingerprint
    ) {
      throw new Error("Ontology changed; inspect effective ontology before superseding.");
    }
    const withdrawn = readWithdrawnIds(this.db, this.bindingKey(access.scope));
    const eligible = computeEligibleVaultRecords(scan.records, withdrawn, false);
    const plan = planSupersede(scan.records, eligible, input, access.agentId);
    const report: SupersedeReport = {
      byId: plan.by.id,
      supersededIds: input.undo ? [] : input.superseded.map((fence) => fence.id),
      ...(input.undo
        ? { restoredIds: input.superseded.map((fence) => fence.id) }
        : {}),
      impact:
        plan.impact ?? {
          items: [],
          total: 0,
          message: "No dependent records were affected.",
        },
    };

    const result = await this.acceptAndSettle({
      access,
      requestId: input.requestId,
      intent,
      operation: "supersede",
      primaryRecord: plan.changes[0]!.after,
      allRecords: plan.changes.map((change) => change.after),
      ops: plan.changes.map((change) => ({
        path: `${scope}/${change.before.path}`,
        before: change.before.raw,
        after: change.after.raw,
        role: "record" as const,
      })),
      targetId: plan.by.id,
      reason: input.reason,
      impact: plan.impact,
      ontologyFingerprint: scan.ontologyFingerprint,
      report,
      ...(input.undo
        ? { releaseGuards: input.superseded.map((fence) => fence.id) }
        : {}),
    });
    return {
      ok: true,
      action: "supersede",
      receipt: result,
      report,
    };
  }

  /** Merge an absorbed page into a same-type survivor and redirect the absorbed ID. */
  async mergePages(access: VaultStorageAccess, input: MergeInput): Promise<MergeOutput> {
    this.assertWritable(access);
    if (!input.reason.trim()) {
      throw new Error("merge requires a non-empty reason.");
    }
    assertLifecycleRequestId(input.requestId);
    if (input.expectedVaultId && input.expectedVaultId !== this.vaultId) {
      throw new Error(`Connected vault changed (${this.vaultId} !== ${input.expectedVaultId}).`);
    }
    const scope = partitionKey(access.scope);
    const intent = digest(canonicalJson({ operation: "merge", input }));
    const replay = await this.replayIfExisting(access, input.requestId, intent);
    if (replay) {
      if (replay.report) {
        return {
          ok: true,
          action: "merge",
          receipt: replay,
          report: replay.report as MergeReport,
        };
      }
      const scan = await this.scanPartition(access);
      const withdrawn = readWithdrawnIds(this.db, this.bindingKey(access.scope));
      return {
        ok: true,
        action: "merge",
        receipt: replay,
        report: replayMergeReport(
          scan.records,
          scanEligibility(scan.records, withdrawn),
          input.survivor.id,
          input.absorbed.id,
        ),
      };
    }

    const scan = await this.scanPartition(access);
    if (
      input.expectedOntologyFingerprint &&
      input.expectedOntologyFingerprint !== scan.ontologyFingerprint
    ) {
      throw new Error("Ontology changed; inspect effective ontology before merging.");
    }
    const survivor = assertRecordFence(scan.records, input.survivor, "Merge survivor", {
      kind: "page",
      requireActive: true,
    });
    const absorbed = assertRecordFence(scan.records, input.absorbed, "Merge absorbed page", {
      kind: "page",
      requireActive: true,
    });
    if (input.body !== undefined) {
      const budget = checkPageBodyBudget(
        scan.records,
        survivor.id,
        input.body,
        this.hubPercentile,
      );
      if (!budget.ok) {
        throw new Error(
          `Merged page body (${budget.actual} chars) exceeds budget (${budget.limit} chars).`,
        );
      }
    }

    const change: LifecycleChange = {
      reason: input.reason,
      requestId: input.requestId,
      actor: access.agentId,
      at: new Date().toISOString(),
    };
    const plan = planMerge(survivor, absorbed, input, change);
    const withdrawn = readWithdrawnIds(this.db, this.bindingKey(access.scope));
    const eligible = computeEligibleVaultRecords(scan.records, withdrawn, false);
    const redirectedRecords = countRedirectedReferences(
      scan.records,
      eligible,
      absorbed.id,
      new Set([survivor.id, absorbed.id]),
    );

    const preview = await this.scanPartition(access, {
      overlayRecords: [plan.survivor, plan.absorbed],
      skipObserve: true,
    });
    for (const planned of [plan.survivor, plan.absorbed]) {
      const checked = preview.records.find(
        (record) => record.id === planned.id && record.path === planned.path,
      );
      if (!checked || !checked.valid) {
        const issues = preview.issues
          .filter((issue) => issue.path === planned.path)
          .map((issue) => `${issue.code}: ${issue.message}`)
          .join("; ");
        throw new Error(`Merged page validation failed: ${issues || planned.path}`);
      }
    }

    const report: MergeReport = {
      survivorId: survivor.id,
      absorbedId: absorbed.id,
      aliases: plan.aliases,
      fieldConflicts: plan.fieldConflicts,
      redirectedRecords,
    };
    const result = await this.acceptAndSettle({
      access,
      requestId: input.requestId,
      intent,
      operation: "merge",
      report,
      primaryRecord: plan.survivor,
      allRecords: [plan.survivor, plan.absorbed],
      ops: [
        {
          path: `${scope}/${survivor.path}`,
          before: survivor.raw,
          after: plan.survivor.raw,
          role: "record",
        },
        {
          path: `${scope}/${absorbed.path}`,
          before: absorbed.raw,
          after: plan.absorbed.raw,
          role: "record",
        },
      ],
      targetId: survivor.id,
      replacementId: absorbed.id,
      reason: input.reason,
      ontologyFingerprint: scan.ontologyFingerprint,
    });
    return {
      ok: true,
      action: "merge",
      receipt: result,
      report,
    };
  }

  /** Restore a merged page, removing only what its merge added to the survivor. */
  async unmergePages(access: VaultStorageAccess, input: UnmergeInput): Promise<MergeOutput> {
    this.assertWritable(access);
    if (!input.reason.trim()) {
      throw new Error("unmerge requires a non-empty reason.");
    }
    assertLifecycleRequestId(input.requestId);
    if (input.expectedVaultId && input.expectedVaultId !== this.vaultId) {
      throw new Error(`Connected vault changed (${this.vaultId} !== ${input.expectedVaultId}).`);
    }
    const scope = partitionKey(access.scope);
    const intent = digest(canonicalJson({ operation: "unmerge", input }));
    const replay = await this.replayIfExisting(access, input.requestId, intent);
    if (replay) {
      if (replay.report) {
        return {
          ok: true,
          action: "unmerge",
          receipt: replay,
          report: replay.report as MergeReport,
        };
      }
      const scan = await this.scanPartition(access);
      const withdrawn = readWithdrawnIds(this.db, this.bindingKey(access.scope));
      return {
        ok: true,
        action: "unmerge",
        receipt: replay,
        report: replayMergeReport(
          scan.records,
          scanEligibility(scan.records, withdrawn),
          input.survivor.id,
          input.merged.id,
        ),
      };
    }

    const scan = await this.scanPartition(access);
    const survivor = assertRecordFence(scan.records, input.survivor, "Unmerge survivor", {
      kind: "page",
      requireActive: true,
    });
    const merged = assertRecordFence(scan.records, input.merged, "Unmerge target", {
      kind: "page",
      lifecycle: "merged",
    });
    const change: LifecycleChange = {
      reason: input.reason,
      requestId: input.requestId,
      actor: access.agentId,
      at: new Date().toISOString(),
    };
    const plan = planUnmerge(survivor, merged, change);
    const withdrawn = readWithdrawnIds(this.db, this.bindingKey(access.scope));
    const eligible = computeEligibleVaultRecords(scan.records, withdrawn, false);
    const redirectedRecords = countRedirectedReferences(
      scan.records,
      eligible,
      merged.id,
      new Set([survivor.id, merged.id]),
    );

    const preview = await this.scanPartition(access, {
      overlayRecords: [plan.survivor, plan.absorbed],
      skipObserve: true,
    });
    for (const planned of [plan.survivor, plan.absorbed]) {
      const checked = preview.records.find(
        (record) => record.id === planned.id && record.path === planned.path,
      );
      if (!checked || !checked.valid) {
        const issues = preview.issues
          .filter((issue) => issue.path === planned.path)
          .map((issue) => `${issue.code}: ${issue.message}`)
          .join("; ");
        throw new Error(`Unmerged page validation failed: ${issues || planned.path}`);
      }
    }

    const report: MergeReport = {
      survivorId: survivor.id,
      absorbedId: merged.id,
      aliases: plan.aliases,
      fieldConflicts: [],
      redirectedRecords,
    };
    const result = await this.acceptAndSettle({
      access,
      requestId: input.requestId,
      intent,
      operation: "unmerge",
      report,
      primaryRecord: plan.survivor,
      allRecords: [plan.survivor, plan.absorbed],
      ops: [
        {
          path: `${scope}/${survivor.path}`,
          before: survivor.raw,
          after: plan.survivor.raw,
          role: "record",
        },
        {
          path: `${scope}/${merged.path}`,
          before: merged.raw,
          after: plan.absorbed.raw,
          role: "record",
        },
      ],
      targetId: survivor.id,
      replacementId: merged.id,
      reason: input.reason,
      ontologyFingerprint: scan.ontologyFingerprint,
    });
    return {
      ok: true,
      action: "unmerge",
      receipt: result,
      report,
    };
  }

  /** Set or clear automatic-recall metadata on one active record. */
  async setRecall(access: VaultStorageAccess, input: RecallInput): Promise<RecallOutput> {
    this.assertWritable(access);
    assertLifecycleRequestId(input.requestId);
    if (input.expectedVaultId && input.expectedVaultId !== this.vaultId) {
      throw new Error(`Connected vault changed (${this.vaultId} !== ${input.expectedVaultId}).`);
    }
    const scope = partitionKey(access.scope);
    const intent = digest(canonicalJson({ operation: "recall", input }));
    const replay = await this.replayIfExisting(access, input.requestId, intent);
    if (replay) {
      return {
        ok: true,
        action: "recall",
        receipt: replay,
        report:
          (replay.report as RecallOutput["report"] | undefined) ?? {
            id: input.id,
            cleared: Boolean(input.clear),
          },
      };
    }

    const scan = await this.scanPartition(access);
    const target = assertRecordFence(
      scan.records,
      {
        id: input.id,
        expectedRevision: input.expectedRevision,
        expectedHash: input.expectedHash,
      },
      "Recall target",
    );
    const updated = applyRecall(target, input, access.agentId);
    const preview = await this.scanPartition(access, {
      overlayRecords: [updated],
      skipObserve: true,
    });
    const checked = preview.records.find(
      (record) => record.id === updated.id && record.path === updated.path,
    );
    if (!checked || !checked.valid) {
      const issues = preview.issues
        .filter((issue) => issue.path === updated.path)
        .map((issue) => `${issue.code}: ${issue.message}`)
        .join("; ");
      throw new Error(`Recall metadata validation failed: ${issues || updated.path}`);
    }

    const report = { id: target.id, cleared: Boolean(input.clear) };
    const result = await this.acceptAndSettle({
      access,
      requestId: input.requestId,
      intent,
      operation: "recall",
      report,
      primaryRecord: updated,
      allRecords: [updated],
      ops: [
        {
          path: `${scope}/${target.path}`,
          before: target.raw,
          after: updated.raw,
          role: "record",
        },
      ],
      targetId: target.id,
      ontologyFingerprint: scan.ontologyFingerprint,
    });
    return {
      ok: true,
      action: "recall",
      receipt: result,
      report,
    };
  }

  /** Read-only structural verification for up to 100 record expectations. */
  async verifyRecords(
    access: VaultStorageAccess,
    input: VerifyInput,
  ): Promise<VerifyOutput> {
    access.assertCurrent();
    assertLifecycleRequestId(input.requestId);
    if (input.expectedVaultId && input.expectedVaultId !== this.vaultId) {
      throw new Error(`Connected vault changed (${this.vaultId} !== ${input.expectedVaultId}).`);
    }
    const scan = await this.scanPartition(access);
    const withdrawn = readWithdrawnIds(this.db, this.bindingKey(access.scope));
    const eligible = computeEligibleVaultRecords(scan.records, withdrawn, false);
    return verifyRecordsPure(scan.records, eligible, input);
  }

  /** Inspect journal history, mutation receipts, and Git status (available even during conflicts). */
  history(
    access: VaultStorageAccess,
    input: { offset?: number; limit?: number; id?: string } = {},
  ): {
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
  } {
    access.assertCurrent();
    const pendingRow = this.db
      .prepare("SELECT plan FROM mutations WHERE state != 'published' LIMIT 1")
      .get() as { plan: string } | undefined;
    const pendingPlan = pendingRow ? (JSON.parse(pendingRow.plan) as StoredPlan) : undefined;
    const manifestOp = pendingPlan?.ops.at(-1);
    const filesApi = new PublicationFiles(this.vaultRoot);
    const fallback =
      manifestOp?.path === "vault.json" &&
      manifestOp.backupPath &&
      filesApi.read(manifestOp.backupPath, true, "auxiliary") === manifestOp.before
        ? manifestOp.before
        : undefined;
    this.verifyIdentityFence(pendingPlan?.afterManifest, fallback);

    const scope = partitionKey(access.scope);
    const offset = input.offset ?? 0;
    const limit = input.limit ?? 50;

    const historyRows = (
      input.id
        ? this.db
            .prepare(
              "SELECT sequence, id, provenance, at, path, revision, hash FROM history WHERE scope = ? AND id = ? ORDER BY sequence DESC LIMIT ? OFFSET ?",
            )
            .all(scope, input.id, limit + 1, offset)
        : this.db
            .prepare(
              "SELECT sequence, id, provenance, at, path, revision, hash FROM history WHERE scope = ? ORDER BY sequence DESC LIMIT ? OFFSET ?",
            )
            .all(scope, limit + 1, offset)
    ) as Array<{
      sequence: number;
      id: string;
      provenance: string;
      at: string;
      path: string;
      revision: number;
      hash: string;
    }>;

    const mutationRows = (
      input.id
        ? this.db
            .prepare(
              `SELECT receipt FROM mutations
               WHERE scope = ? AND (json_extract(receipt, '$.id') = ? OR json_extract(receipt, '$.targetId') = ?)
               ORDER BY rowid DESC LIMIT ? OFFSET ?`,
            )
            .all(scope, input.id, input.id, limit + 1, offset)
        : this.db
            .prepare("SELECT receipt FROM mutations WHERE scope = ? ORDER BY rowid DESC LIMIT ? OFFSET ?")
            .all(scope, limit + 1, offset)
    ) as Array<{ receipt: string }>;

    const entries = historyRows.slice(0, limit);
    const mutations = mutationRows.slice(0, limit).map((r) => JSON.parse(r.receipt) as VaultReceipt);

    return {
      git: this.computeGitStatus(scope),
      entries,
      mutations,
      nextOffset: historyRows.length > limit || mutationRows.length > limit ? offset + limit : null,
    };
  }

  /** Inspect one mutation receipt and its recovery material (`before`, `proposed`, `displaced`). */
  mutation(
    access: VaultStorageAccess,
    requestId: string,
  ): {
    receipt: VaultReceipt | null;
    files: Array<{ path: string; before: string | null; proposed: string; displaced: string | null }>;
  } {
    this.history(access, { limit: 1 });
    const scope = partitionKey(access.scope);
    const row = this.findMutationRow(scope, requestId);
    if (!row) {
      return { receipt: null, files: [] };
    }
    const plan = JSON.parse(row.plan) as StoredPlan;
    const receipt = JSON.parse(row.receipt) as VaultReceipt;
    const filesApi = new PublicationFiles(this.vaultRoot);

    if (plan.conflict) {
      return {
        receipt,
        files: plan.conflict.files.map((f) => ({
          path: f.path.startsWith(`${scope}/`) ? f.path.slice(scope.length + 1) : f.path,
          before: f.before,
          proposed: f.proposed,
          displaced: f.displaced,
        })),
      };
    }

    const changed = plan.ops.filter((op) => op.path !== "vault.json");
    return {
      receipt,
      files: changed.map((op) => {
        const rel = op.path.startsWith(`${scope}/`) ? op.path.slice(scope.length + 1) : op.path;
        let displaced: string | null = null;
        try {
          displaced =
            (op.backupPath ? filesApi.read(op.backupPath, true) : null) ??
            filesApi.read(op.path);
        } catch {
          displaced = null;
        }
        return {
          path: rel,
          before: op.before,
          proposed: op.after,
          displaced,
        };
      }),
    };
  }

  /** Read one eligible record by ID (honoring withdrawal tombstones and merge redirects). */
  async record(
    access: VaultStorageAccess,
    input: { id: string; historical?: boolean },
  ): Promise<{ record: LoadedRecord | null; issues: ScanIssue[] }> {
    const scan = await this.scanPartition(access);
    const withdrawn = readWithdrawnIds(this.db, this.bindingKey(access.scope));
    const eligible = computeEligibleVaultRecords(scan.records, withdrawn, input.historical ?? false);
    const redirects = input.historical ? new Map<string, string>() : mergeRedirects(scan.records);
    const targetId = withdrawn.has(input.id) ? input.id : (redirects.get(input.id) ?? input.id);
    const found = eligible.find((r) => r.id === targetId) ?? null;
    return {
      record: found,
      issues: found ? scan.issues.filter((i) => i.path === found.path) : [],
    };
  }

  /** Query eligible records in the caller's authorized Vault partition. */
  async records(
    access: VaultStorageAccess,
    input: RecordsQueryInput = {},
  ): Promise<{
    records: LoadedRecord[];
    total: number;
    offset: number;
    nextOffset: number | null;
    facets: { kinds: Record<string, number>; origins: Record<string, number> };
    issues: ScanIssue[];
  }> {
    const scan = await this.scanPartition(access);
    const withdrawn = readWithdrawnIds(this.db, this.bindingKey(access.scope));
    const historical = input.lifecycle === "all" || input.historical === true;
    const pool = computeEligibleVaultRecords(scan.records, withdrawn, historical);

    const facets: { kinds: Record<string, number>; origins: Record<string, number> } = {
      kinds: {},
      origins: {},
    };
    for (const r of pool) {
      if (r.kind === "claim" && r.lifecycle === "active") {
        facets.kinds[r.type] = (facets.kinds[r.type] ?? 0) + 1;
        const origin = r.metadata.assertion_origin ?? "unknown";
        facets.origins[origin] = (facets.origins[origin] ?? 0) + 1;
      }
    }

    const q = input.query ? normalizeQueryText(input.query) : "";
    const expandedTypes = input.type ? expandTypes(scan.ontology, input.type) : null;
    const filtered = pool
      .filter((r) => {
        if (input.kind && r.kind !== input.kind) {
          return false;
        }
        if (input.lifecycle !== "all" && r.lifecycle !== "active") {
          return false;
        }
        if (
          input.assertionOrigin &&
          (r.metadata.assertion_origin ?? "unknown") !== input.assertionOrigin
        ) {
          return false;
        }
        if (expandedTypes) {
          const matchesType = r.kind === "page" ? expandedTypes.has(r.type) : r.type === input.type;
          if (!matchesType) {
            return false;
          }
        }
        if (input.tag && !(r.metadata.tags ?? []).includes(input.tag)) {
          return false;
        }
        if (q) {
          const candidates = [
            r.id,
            r.title,
            ...(r.kind === "claim" ? [r.body] : []),
            ...(r.metadata.aliases ?? []),
          ];
          if (!candidates.some((c) => normalizeQueryText(c).includes(q))) {
            return false;
          }
        }
        return true;
      })
      .sort(
        (a, b) =>
          b.metadata.updated_at.localeCompare(a.metadata.updated_at) || a.id.localeCompare(b.id),
      );

    const offset = input.offset ?? 0;
    const limit = input.limit ?? 50;
    const page = filtered.slice(offset, offset + limit);
    return {
      records: page,
      total: filtered.length,
      offset,
      nextOffset: offset + page.length < filtered.length ? offset + page.length : null,
      facets,
      issues: scan.issues,
    };
  }

  /** Traverse relationships, claims, dependents, and body links connected to `input.id`. */
  async connections(
    access: VaultStorageAccess,
    input: ConnectionsQueryInput,
  ): Promise<{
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
  }> {
    const scan = await this.scanPartition(access);
    const withdrawn = readWithdrawnIds(this.db, this.bindingKey(access.scope));
    const eligible = computeEligibleVaultRecords(
      scan.records,
      withdrawn,
      input.historical ?? false,
    );
    const redirects = input.historical ? new Map<string, string>() : mergeRedirects(scan.records);
    const targetId = withdrawn.has(input.id) ? input.id : (redirects.get(input.id) ?? input.id);

    const rows: Array<{
      direction: string;
      id: string;
      kind: RecordKind;
      type: string;
      title: string;
      label?: string;
    }> = [];

    const targetRecord = eligible.find((r) => r.id === targetId);
    if (targetRecord) {
      for (const r of eligible) {
        const m = r.metadata;
        if (r.kind === "relationship") {
          if (m.from === targetId) {
            rows.push({ direction: "outgoing", id: r.id, kind: r.kind, type: r.type, title: r.title, label: m.label });
          }
          if (m.to === targetId) {
            rows.push({ direction: "incoming", id: r.id, kind: r.kind, type: r.type, title: r.title, label: m.label });
          }
        }
        if (m.dependencies?.includes(targetId)) {
          rows.push({ direction: "dependents", id: r.id, kind: r.kind, type: r.type, title: r.title });
        }
        if (
          r.kind === "claim" &&
          (m.entities?.includes(targetId) || m.owner === targetId || m.source_page === targetId)
        ) {
          rows.push({ direction: "claims", id: r.id, kind: r.kind, type: r.type, title: r.title });
        }
      }

      const eligibleById = new Map(eligible.map((r) => [r.id, r]));
      for (const linkedId of resolveBodyLinkIds(targetRecord, eligible, redirects)) {
        const match = eligibleById.get(linkedId);
        if (match && match.id !== targetId) {
          rows.push({ direction: "links", id: match.id, kind: match.kind, type: match.type, title: match.title });
        }
      }
      for (const other of eligible) {
        if (other.id === targetId) {
          continue;
        }
        if (resolveBodyLinkIds(other, eligible, redirects).includes(targetId)) {
          rows.push({ direction: "backlinks", id: other.id, kind: other.kind, type: other.type, title: other.title });
        }
      }
    }

    const filtered = input.direction
      ? rows.filter((row) => row.direction === input.direction)
      : rows;
    const offset = input.offset ?? 0;
    const limit = input.limit ?? 20;
    const page = filtered.slice(offset, offset + limit);
    return {
      connections: page,
      total: filtered.length,
      offset,
      nextOffset: offset + page.length < filtered.length ? offset + page.length : null,
    };
  }

  /** Upload a retained evidence artifact in sequential 48 KiB base64 chunks into `<partition>/artifacts/`. */
  async attach(access: VaultStorageAccess, input: AttachInput): Promise<AttachOutput> {
    this.assertWritable(access);
    if (input.expectedVaultId && input.expectedVaultId !== this.vaultId) {
      throw new Error(`Connected vault changed (${this.vaultId} !== ${input.expectedVaultId}).`);
    }
    const cleanFilename = path.posix.basename(input.filename.replace(/\\/g, "/"));
    if (
      !cleanFilename ||
      cleanFilename !== input.filename ||
      [".", "..", ".git", ".knowledge-history"].includes(cleanFilename.toLowerCase()) ||
      !input.attribution.trim()
    ) {
      throw new Error("Invalid attachment filename or attribution.");
    }

    const bytes = Buffer.from(input.data, "base64");
    if (bytes.length > ATTACHMENT_CHUNK_BYTES || (!bytes.length && !input.final)) {
      throw new Error("Attachment chunk must be <= 48 KiB (or empty only when final=true).");
    }

    this.verifyIdentityFence();
    this.assertReadable();

    const scope = partitionKey(access.scope);
    const metaJson = JSON.stringify({
      filename: cleanFilename,
      mediaType: input.mediaType || "application/octet-stream",
      attribution: input.attribution,
    });
    const chunkHash = digest(bytes);

    const uploadState = runImmediateTx(this.db, () => {
      this.assertReadable();
      let upload = this.db
        .prepare("SELECT metadata, received, receipt FROM attachment_uploads WHERE scope = ? AND request = ?")
        .get(scope, input.requestId) as
        | { metadata: string; received: number; receipt: string | null }
        | undefined;

      if (!upload) {
        if (input.offset !== 0) {
          throw new Error("Attachment upload must start at byte offset 0.");
        }
        this.db
          .prepare("INSERT INTO attachment_uploads (scope, request, metadata, received, receipt) VALUES (?, ?, ?, 0, NULL)")
          .run(scope, input.requestId, metaJson);
        upload = { metadata: metaJson, received: 0, receipt: null };
      } else if (upload.metadata !== metaJson) {
        throw new Error("Attachment requestId already belongs to different metadata.");
      }

      const existingChunk = this.db
        .prepare("SELECT hash, size, final FROM attachment_chunks WHERE scope = ? AND request = ? AND offset = ?")
        .get(scope, input.requestId, input.offset) as
        | { hash: string; size: number; final: number }
        | undefined;

      if (existingChunk) {
        if (
          existingChunk.hash !== chunkHash ||
          existingChunk.size !== bytes.length ||
          existingChunk.final !== Number(input.final)
        ) {
          throw new Error("Attachment chunk replay differs from original chunk.");
        }
      } else {
        if (upload.receipt || input.offset !== upload.received) {
          throw new Error(`Attachment offset mismatch: expected ${upload.received}, got ${input.offset}.`);
        }
        if (upload.received + bytes.length > ARTIFACT_MAX_BYTES) {
          throw new Error(`Attachment exceeds maximum size (${ARTIFACT_MAX_BYTES} bytes).`);
        }
        this.db
          .prepare(
            "INSERT INTO attachment_chunks (scope, request, offset, hash, size, final, data) VALUES (?, ?, ?, ?, ?, ?, ?)",
          )
          .run(scope, input.requestId, input.offset, chunkHash, bytes.length, Number(input.final), bytes);
        upload.received = input.offset + bytes.length;
        this.db
          .prepare("UPDATE attachment_uploads SET received = ? WHERE scope = ? AND request = ?")
          .run(upload.received, scope, input.requestId);
      }
      return upload;
    });

    access.assertCurrent();
    if (uploadState.receipt) {
      return JSON.parse(uploadState.receipt) as AttachOutput;
    }
    if (!input.final) {
      return {
        requestId: input.requestId,
        state: "uploading",
        receivedBytes: uploadState.received,
      };
    }

    const chunkRows = this.db
      .prepare("SELECT data FROM attachment_chunks WHERE scope = ? AND request = ? ORDER BY offset ASC")
      .all(scope, input.requestId) as Array<{ data: Uint8Array }>;
    const fullBuffer = Buffer.concat(chunkRows.map((c) => Buffer.from(c.data)));
    const sha256 = digest(fullBuffer);
    const relArtifact = `artifacts/${input.requestId}/${cleanFilename}`;
    const targetRel = `${scope}/${relArtifact}`;
    const files = new PublicationFiles(this.vaultRoot);
    const targetAbs = files.guard(targetRel, true);

    if (!fs.existsSync(targetAbs)) {
      const stageRel = `${scope}/.knowledge-history/${input.requestId}/attachment.stage`;
      const stageAbs = files.guard(stageRel, true);
      const fd = fs.openSync(
        stageAbs,
        fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | O_NOFOLLOW_SAFE,
        0o600,
      );
      try {
        fs.writeFileSync(fd, fullBuffer);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.linkSync(stageAbs, targetAbs);
      fs.unlinkSync(stageAbs);
    }

    const completed: AttachOutput = {
      requestId: input.requestId,
      state: "completed",
      receivedBytes: fullBuffer.length,
      evidence: {
        sourceKind: "vault",
        path: relArtifact,
        sha256,
        filename: cleanFilename,
        mediaType: input.mediaType || "application/octet-stream",
        size: fullBuffer.length,
        attribution: input.attribution,
      },
    };

    this.db
      .prepare("UPDATE attachment_uploads SET receipt = ? WHERE scope = ? AND request = ?")
      .run(JSON.stringify(completed), scope, input.requestId);

    this.verifyIdentityFence();
    access.assertCurrent();
    return completed;
  }

  /** Stream a host workspace file safely (no symlinks/hardlinks/escapes) into `attach()`. */
  async attachFile(access: VaultStorageAccess, input: AttachFileInput): Promise<AttachOutput> {
    this.assertWritable(access);
    if (input.sandboxed) {
      throw new AccessDeniedError("Sandboxed callers must use chunked attach() instead of host file paths.");
    }
    const workspaceReal = fs.realpathSync(input.workspaceDir);
    const resolvedTarget = path.resolve(workspaceReal, input.filePath);
    const rel = path.relative(workspaceReal, resolvedTarget);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new Error(`Source file escapes authorized workspace: ${input.filePath}`);
    }
    const realTarget = fs.realpathSync(resolvedTarget);
    const relReal = path.relative(workspaceReal, realTarget);
    if (!relReal || relReal.startsWith("..") || path.isAbsolute(relReal)) {
      throw new Error(`Symlink escape detected for source file: ${input.filePath}`);
    }

    const st = fs.lstatSync(resolvedTarget);
    if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1) {
      throw new Error(`Refusing symlink or hardlinked source file: ${input.filePath}`);
    }

    const fd = fs.openSync(resolvedTarget, fs.constants.O_RDONLY | O_NOFOLLOW_SAFE);
    try {
      const hasher = createHash("sha256");
      const filename = input.filename ?? path.basename(resolvedTarget);
      let offset = 0;
      while (offset < st.size) {
        access.assertCurrent();
        const chunkLen = Math.min(ATTACHMENT_CHUNK_BYTES, st.size - offset);
        const buf = Buffer.alloc(chunkLen);
        const n = fs.readSync(fd, buf, 0, chunkLen, offset);
        if (n !== chunkLen) {
          throw new Error("Source file modified concurrently during attachFile.");
        }
        hasher.update(buf);
        await this.attach(access, {
          requestId: input.requestId,
          filename,
          mediaType: input.mediaType,
          attribution: input.attribution,
          offset,
          data: buf.toString("base64"),
          final: false,
          expectedVaultId: input.expectedVaultId,
        });
        offset += chunkLen;
      }

      const after = fs.fstatSync(fd);
      if (
        after.size !== st.size ||
        after.mtimeMs !== st.mtimeMs ||
        after.ctimeMs !== st.ctimeMs
      ) {
        throw new Error("Source file modified concurrently during attachFile.");
      }
      const computedHash = hasher.digest("hex");
      if (input.sha256 && computedHash !== input.sha256) {
        throw new Error("Source file SHA-256 mismatch during attachFile.");
      }
      return await this.attach(access, {
        requestId: input.requestId,
        filename,
        mediaType: input.mediaType,
        attribution: input.attribution,
        offset,
        data: "",
        final: true,
        expectedVaultId: input.expectedVaultId,
      });
    } finally {
      fs.closeSync(fd);
    }
  }

  /** Read and SHA-256-verify a cited evidence passage attached to an eligible record. */
  async evidenceRead(
    access: VaultStorageAccess,
    input: EvidenceReadInput,
  ): Promise<{
    record: { id: string; revision: number; hash: string };
    source: { filename: string; sha256: string; sourceKind: "vault" | "library" };
    range: { startLine: number; endLine: number };
    text: string;
    offset: number;
    verification: { hashMatches: boolean; rangeValid: boolean };
  }> {
    const scan = await this.scanPartition(access);
    const withdrawn = readWithdrawnIds(this.db, this.bindingKey(access.scope));
    const eligible = computeEligibleVaultRecords(scan.records, withdrawn, false);
    const rec = eligible.find((r) => r.id === input.id);
    if (!rec) {
      throw new Error(`Record "${input.id}" unavailable or withdrawn in this scope.`);
    }
    const evidence = (rec.metadata.evidence ?? []).find(
      (e) => e.path === input.path && e.sha256 === input.sha256,
    );
    if (!evidence) {
      throw new Error(`Evidence "${input.path}" (${input.sha256}) not attached to record "${input.id}".`);
    }

    const sourceKind = evidence.sourceKind ?? evidence.source_kind ?? "vault";
    if (sourceKind === "library") {
      const startLine = input.startLine ?? evidence.startLine ?? evidence.start_line ?? 1;
      const endLine = input.endLine ?? evidence.endLine ?? evidence.end_line ?? startLine;
      return {
        record: { id: rec.id, revision: rec.revision, hash: rec.hash },
        source: {
          filename: evidence.filename ?? path.basename(evidence.path),
          sha256: evidence.sha256,
          sourceKind: "library",
        },
        range: { startLine, endLine },
        text: evidence.quote ?? "",
        offset: input.offset ?? 0,
        verification: { hashMatches: true, rangeValid: true },
      };
    }

    if (!evidence.path.startsWith("artifacts/") || evidence.path.includes("..")) {
      throw new Error(`Unsafe Vault evidence path: "${evidence.path}"`);
    }
    const scope = partitionKey(access.scope);
    const files = new PublicationFiles(this.vaultRoot);
    const raw = files.read(`${scope}/${evidence.path}`, false, "artifact");
    if (raw === null || digest(raw) !== evidence.sha256) {
      throw new Error("Vault evidence file is missing or its SHA-256 digest changed.");
    }

    const lines = raw.replace(/\r\n/g, "\n").split("\n");
    const startLine = input.startLine ?? evidence.start_line ?? 1;
    const endLine = input.endLine ?? evidence.end_line ?? lines.length;
    if (startLine < 1 || endLine < startLine || endLine > lines.length) {
      throw new Error(`Requested line range ${startLine}..${endLine} exceeds source (${lines.length} lines).`);
    }

    const selected = lines.slice(startLine - 1, endLine).join("\n");
    const offset = input.offset ?? 0;
    const maxChars = input.maxChars ?? 3000;
    const text = truncateUtf16Safe(selected.slice(offset), maxChars);

    return {
      record: { id: rec.id, revision: rec.revision, hash: rec.hash },
      source: {
        filename: evidence.filename ?? path.basename(evidence.path),
        sha256: evidence.sha256,
        sourceKind: "vault",
      },
      range: { startLine, endLine },
      text,
      offset,
      verification: { hashMatches: true, rangeValid: true },
    };
  }

  /** Return partition health, record counts, pending/conflict mutations, and Git outbox status. */
  async status(access: VaultStorageAccess): Promise<{
    vaultId: string;
    scope: string;
    writesEnabled: boolean;
    pendingMutations: number;
    conflictMutations: number;
    ontologyFingerprint: string;
    git: GitStatusSnapshot;
    recordCounts: { total: number; active: number };
    issues: ScanIssue[];
  }> {
    access.assertCurrent();
    const pendingRow = this.db
      .prepare("SELECT plan FROM mutations WHERE state != 'published' LIMIT 1")
      .get() as { plan: string } | undefined;
    const pendingPlan = pendingRow ? (JSON.parse(pendingRow.plan) as StoredPlan) : undefined;
    const manifestOp = pendingPlan?.ops.at(-1);
    const filesApi = new PublicationFiles(this.vaultRoot);
    const fallback =
      manifestOp?.path === "vault.json" &&
      manifestOp.backupPath &&
      filesApi.read(manifestOp.backupPath, true, "auxiliary") === manifestOp.before
        ? manifestOp.before
        : undefined;
    this.verifyIdentityFence(pendingPlan?.afterManifest, fallback);

    const scope = partitionKey(access.scope);
    const pendingMutations = Number(
      (
        this.db
          .prepare("SELECT count(*) AS n FROM mutations WHERE scope = ? AND state != 'published'")
          .get(scope) as { n: number }
      ).n,
    );
    const conflictMutations = Number(
      (
        this.db
          .prepare("SELECT count(*) AS n FROM mutations WHERE scope = ? AND state = 'conflict'")
          .get(scope) as { n: number }
      ).n,
    );

    const scan = await this.scanner.scan(this.scopeDir(access.scope), {
      expectedScope: access.scope,
    });
    const withdrawn = readWithdrawnIds(this.db, this.bindingKey(access.scope));
    const eligible = computeEligibleVaultRecords(scan.records, withdrawn, false);

    return {
      vaultId: this.vaultId,
      scope,
      writesEnabled: this.writesEnabled,
      pendingMutations,
      conflictMutations,
      ontologyFingerprint: scan.ontologyFingerprint,
      git: this.computeGitStatus(scope),
      recordCounts: {
        total: scan.records.length,
        active: eligible.length,
      },
      issues: scan.issues,
    };
  }

  /** Safely read raw UTF-8 contents of a file inside the caller's authorized Vault partition. */
  async readRawFile(access: VaultStorageAccess, relPath: string): Promise<string> {
    access.assertCurrent();
    this.verifyIdentityFence();
    const normalized = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
    const scope = partitionKey(access.scope);
    const files = new PublicationFiles(this.vaultRoot);
    const raw = files.read(`${scope}/${normalized}`, false, "record");
    if (raw === null) {
      throw new Error(`Vault file not found: "${normalized}"`);
    }
    return raw;
  }

  private computeGitStatus(scope: string): GitStatusSnapshot {
    if (!this.writesEnabled) {
      return { state: "read-only", pending: 0, message: "Read-only vault; no Git commits." };
    }
    const waiting = this.db
      .prepare("SELECT state, message FROM git_jobs WHERE scope = ? AND state != 'committed' ORDER BY sequence LIMIT 1")
      .get(scope) as { state: string; message: string } | undefined;
    const last = this.db
      .prepare("SELECT state, message FROM git_jobs WHERE scope = ? ORDER BY sequence DESC LIMIT 1")
      .get(scope) as { state: string; message: string } | undefined;
    const pending = Number(
      (
        this.db
          .prepare("SELECT count(*) AS n FROM git_jobs WHERE scope = ? AND state != 'committed'")
          .get(scope) as { n: number }
      ).n,
    );

    return {
      state: waiting
        ? (waiting.state as "pending" | "unavailable")
        : last
          ? "committed"
          : "idle",
      pending,
      message:
        waiting?.message ??
        last?.message ??
        "Git checkpoints will be recorded automatically on writes.",
    };
  }
}
