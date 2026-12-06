import type { ContractOperationName, ContractOutput } from "./contract.js";
import { truncateUtf16Safe } from "./host-compat/text.js";

const LEAN_HIT_TEXT_MAX_CHARS = 1200;
const LEAN_RECORD_BODY_MAX_CHARS = 12_000;

type ContractReceipt = ContractOutput<"create_claim">["receipt"];
type LibraryFile = ContractOutput<"library_list">["files"][number];
type ChronicleOutput = ContractOutput<"timeline">;
type ChronicleItem = ChronicleOutput["items"][number];
type TemporalReference = ChronicleItem["record"];

function trimVaultReceipt(receipt: ContractReceipt): ContractReceipt {
  return {
    requestId: receipt.requestId,
    state: receipt.state,
    id: receipt.id,
    path: receipt.path,
    revision: receipt.revision,
    hash: receipt.hash,
    at: receipt.at,
    message: receipt.message,
    operation: receipt.operation,
    items: receipt.items,
    targetId: receipt.targetId,
    replacementId: receipt.replacementId,
    reason: receipt.reason,
    impact: receipt.impact,
    ontologyFingerprint: receipt.ontologyFingerprint,
    indexed: receipt.indexed,
    git: receipt.git,
    budget: receipt.budget,
  };
}

function trimSearchHit(hit: ContractOutput<"search">["hits"][number]) {
  return {
    chunkId: hit.chunkId,
    sourceKind: hit.sourceKind,
    sourceId: hit.sourceId,
    title: hit.title,
    heading: hit.heading,
    path: hit.path,
    startLine: hit.startLine,
    endLine: hit.endLine,
    ...(hit.sha256 !== undefined ? { sha256: hit.sha256 } : {}),
    ...(hit.filename !== undefined ? { filename: hit.filename } : {}),
    ...(hit.page !== undefined ? { page: hit.page } : {}),
    ...(hit.sheet !== undefined ? { sheet: hit.sheet } : {}),
    text: truncateUtf16Safe(hit.text, LEAN_HIT_TEXT_MAX_CHARS),
    score: hit.score,
    ...(hit.supersededBy !== undefined ? { supersededBy: hit.supersededBy } : {}),
    ...(hit.via !== undefined ? { via: hit.via } : {}),
    ...(hit.hopFound !== undefined ? { hopFound: hit.hopFound } : {}),
    ...(hit.viaTerms !== undefined ? { viaTerms: hit.viaTerms } : {}),
    ...(hit.contextBefore !== undefined ? { contextBefore: hit.contextBefore } : {}),
    ...(hit.contextAfter !== undefined ? { contextAfter: hit.contextAfter } : {}),
    ...(hit.hasEvidenceWarning !== undefined
      ? { hasEvidenceWarning: hit.hasEvidenceWarning }
      : {}),
    ...(hit.anchorWarnings !== undefined ? { anchorWarnings: hit.anchorWarnings } : {}),
  };
}

function trimLibraryFile(file: LibraryFile): LibraryFile {
  return {
    fileId: file.fileId,
    origin: file.origin,
    rootId: file.rootId,
    path: file.path,
    relPath: file.relPath,
    filename: file.filename,
    mediaType: file.mediaType,
    format: file.format,
    sizeBytes: file.sizeBytes,
    mtimeMs: file.mtimeMs,
    sha256: file.sha256,
    stores: file.stores,
    agents: file.agents,
    parseStatus: file.parseStatus,
    ...(file.pageCount !== undefined ? { pageCount: file.pageCount } : {}),
    ...(file.issue !== undefined ? { issue: file.issue } : {}),
    dirty: file.dirty,
    firstChunkId: file.firstChunkId,
    ...(file.uploadedBy !== undefined ? { uploadedBy: file.uploadedBy } : {}),
    ...(file.uploadedAt !== undefined ? { uploadedAt: file.uploadedAt } : {}),
    ...(file.indexedAt !== undefined ? { indexedAt: file.indexedAt } : {}),
  };
}

function trimTemporalReference(ref: TemporalReference): TemporalReference {
  return {
    id: ref.id,
    title: ref.title,
    path: ref.path,
    kind: ref.kind,
    type: ref.type,
    revision: ref.revision,
    hash: ref.hash,
    lifecycle: ref.lifecycle,
    ...(ref.supersededBy !== undefined ? { supersededBy: ref.supersededBy } : {}),
    ...(ref.expiresAt !== undefined ? { expiresAt: ref.expiresAt } : {}),
  };
}

function trimChronicleItem(item: ChronicleItem): ChronicleItem {
  return {
    record: trimTemporalReference(item.record),
    date: item.date,
    dateField: item.dateField,
    precision: item.precision,
    summary: item.summary,
    entities: item.entities,
    ...(item.sourcePage !== undefined ? { sourcePage: item.sourcePage } : {}),
    evidenceCount: item.evidenceCount,
  };
}

function trimChronicleOutput(res: ChronicleOutput): ChronicleOutput {
  return {
    items: res.items.map(trimChronicleItem),
    total: res.total,
    offset: res.offset,
    nextOffset: res.nextOffset,
    snapshot: res.snapshot,
    freshness: res.freshness,
    ...(res.sources ? { sources: res.sources.map(trimTemporalReference) } : {}),
    coverage: res.coverage,
  };
}

/**
 * Per-operation projectors. Each entry is checked against its operation's declared output, so a
 * missing or mistyped required field fails at construction instead of being cast away.
 */
type Projectors = {
  [K in ContractOperationName]?: (res: ContractOutput<K>) => ContractOutput<K>;
};

const projectors: Projectors = {
  search: (res) => ({
    hits: res.hits.map(trimSearchHit),
    mode: res.mode,
    scope: res.scope,
    backend: res.backend,
    degraded: res.degraded,
    ...(res.degradedReason !== undefined ? { degradedReason: res.degradedReason } : {}),
    total: res.total,
    offset: res.offset,
    nextOffset: res.nextOffset,
  }),

  record: (res) => {
    if (!res.record) {
      return { found: false, record: null, issues: res.issues };
    }
    const { raw: _raw, evidenceAnchors: _anchors, ...rest } = res.record;
    return {
      found: true,
      record: {
        ...rest,
        body: truncateUtf16Safe(res.record.body, LEAN_RECORD_BODY_MAX_CHARS),
      },
      issues: res.issues,
    };
  },

  records: (res) => ({
    records: res.records.map((r) => ({
      id: r.id,
      title: r.title,
      kind: r.kind,
      type: r.type,
      path: r.path,
      lifecycle: r.lifecycle,
      revision: r.revision,
      hash: r.hash,
      updatedAt: r.updatedAt,
      recordedAt: r.recordedAt,
      aliases: r.aliases,
      tags: r.tags,
      ...(r.claimKind !== undefined ? { claimKind: r.claimKind } : {}),
      ...(r.assertionOrigin !== undefined ? { assertionOrigin: r.assertionOrigin } : {}),
      ...(r.occurredAt !== undefined ? { occurredAt: r.occurredAt } : {}),
      ...(r.dueAt !== undefined ? { dueAt: r.dueAt } : {}),
      ...(r.excerpt !== undefined ? { excerpt: r.excerpt } : {}),
      ...(r.hasEvidenceWarning !== undefined
        ? { hasEvidenceWarning: r.hasEvidenceWarning }
        : {}),
      ...(r.anchorWarnings !== undefined ? { anchorWarnings: r.anchorWarnings } : {}),
      ...(r.supersededBy !== undefined ? { supersededBy: r.supersededBy } : {}),
      ...(r.mergedInto !== undefined ? { mergedInto: r.mergedInto } : {}),
      ...(r.mergedFrom !== undefined ? { mergedFrom: r.mergedFrom } : {}),
    })),
    total: res.total,
    offset: res.offset,
    nextOffset: res.nextOffset,
    facets: res.facets,
    issues: res.issues,
  }),

  library_list: (res) => ({
    files: res.files.map(trimLibraryFile),
    mountedRoots: res.mountedRoots,
    total: res.total,
    offset: res.offset,
    nextOffset: res.nextOffset,
  }),

  library_attach_file: (res) => trimLibraryFile(res),

  library_attach: (res) => ({
    requestId: res.requestId,
    state: res.state,
    receivedBytes: res.receivedBytes,
    file: res.file ? trimLibraryFile(res.file) : undefined,
  }),

  remember: (res) => ({
    requestId: res.requestId,
    state: res.state,
    id: res.id,
    path: res.path,
    revision: res.revision,
    hash: res.hash,
    at: res.at,
    message: res.message,
    recordIds: res.recordIds,
    rememberItems: res.rememberItems,
    ontologyFingerprint: res.ontologyFingerprint,
    git: res.git,
    receipt: trimVaultReceipt(res.receipt),
  }),

  create_claim: (res) => ({
    ok: res.ok,
    receipt: trimVaultReceipt(res.receipt),
    id: res.id,
    recordIds: res.recordIds,
    decisions: res.decisions,
  }),

  create_relationship: (res) => ({
    ok: res.ok,
    receipt: trimVaultReceipt(res.receipt),
    id: res.id,
  }),

  annotate: (res) => ({
    ok: res.ok,
    receipt: trimVaultReceipt(res.receipt),
    id: res.id,
  }),

  save_page: (res) => trimVaultReceipt(res),
  edit_body: (res) => trimVaultReceipt(res),
  correct: (res) => trimVaultReceipt(res),
  withdraw: (res) => trimVaultReceipt(res),

  timeline: (res) => trimChronicleOutput(res),
  chronicle_day: (res) => trimChronicleOutput(res),
  chronicle_since: (res) => trimChronicleOutput(res),

  chronicle_last_seen: (res) => ({
    entity: res.entity,
    selection: res.selection,
    last: res.last ? trimChronicleItem(res.last) : null,
    message: res.message,
    snapshot: res.snapshot,
    freshness: res.freshness,
    ...(res.sources ? { sources: res.sources.map(trimTemporalReference) } : {}),
  }),

  lifecycle: (res) => {
    switch (res.action) {
      case "verify":
        return {
          ok: res.ok,
          action: "verify",
          checked: res.checked,
          passed: res.passed,
          failed: res.failed,
          exceptions: res.exceptions.map((exception) => ({
            id: exception.id,
            issues: exception.issues,
          })),
          offset: res.offset,
          nextOffset: res.nextOffset,
          snapshot: res.snapshot,
        };
      case "supersede":
        return {
          ok: res.ok,
          action: "supersede",
          receipt: trimVaultReceipt(res.receipt),
          report: res.report,
        };
      case "merge":
        return {
          ok: res.ok,
          action: "merge",
          receipt: trimVaultReceipt(res.receipt),
          report: res.report,
        };
      case "unmerge":
        return {
          ok: res.ok,
          action: "unmerge",
          receipt: trimVaultReceipt(res.receipt),
          report: res.report,
        };
      case "recall":
        return {
          ok: res.ok,
          action: "recall",
          receipt: trimVaultReceipt(res.receipt),
          report: res.report,
        };
    }
  },

  extract_section: (res) => ({
    ok: res.ok,
    receipt: trimVaultReceipt(res.receipt),
    report: res.report,
  }),

  publish_batch: (res) => ({
    ok: res.ok,
    receipt: trimVaultReceipt(res.receipt),
    report: res.report,
  }),

  reconcile_evidence: (res) => {
    if ("state" in res) {
      return res;
    }
    return {
      ok: res.ok,
      receipt: trimVaultReceipt(res.receipt),
      report: res.report,
    };
  },

  scribe_finish_conversation: (res) => ({
    ok: res.ok,
    receipt: trimVaultReceipt(res.receipt),
    alreadyPublished: res.alreadyPublished,
    sessionKey: res.sessionKey,
    through: res.through,
  }),
};

/**
 * Project full operation outputs to concise agent-friendly payloads (`leanToolResults`),
 * stripping verbose UI-only trace/byte/raw fields while preserving every contract-required
 * field, citations, anchor warnings, receipts and Scorer degradation notices.
 */
/**
 * Host JSON validation rejects \`undefined\` anywhere in a feature output, and hand-written
 * projectors keep regressing by writing optional keys unconditionally. Normalise once at the
 * boundary instead of relying on every projector to remember conditional spreads.
 */
export function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.flatMap((item) => {
      const next = stripUndefined(item);
      return next === undefined ? [] : [next];
    }) as T;
  }
  if (typeof value === "number" && !Number.isFinite(value)) {
    return null as T;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (item === undefined) {
        continue;
      }
      out[key] = stripUndefined(item);
    }
    return out as T;
  }
  return value;
}

/** Final JSON-safe normalisation: drops undefined, bigint and prototypes the host rejects. */
export function toHostJson<T>(value: T): T {
  try {
    return JSON.parse(
      JSON.stringify(value, (_key, item) =>
        typeof item === "bigint" ? item.toString() : item,
      ),
    ) as T;
  } catch {
    return value;
  }
}

export function projectLeanToolResult<K extends ContractOperationName>(
  operation: K,
  fullResult: ContractOutput<K>,
): ContractOutput<K> {
  const projector = projectors[operation];
  return stripUndefined(projector ? projector(fullResult) : fullResult);
}

export const leanToolResults = {
  project: projectLeanToolResult,
} as const;
