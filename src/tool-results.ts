import type { ContractOperationName, ContractOutput } from "./contract.js";
import { truncateUtf16Safe } from "./host-compat/text.js";

const LEAN_HIT_TEXT_MAX_CHARS = 1200;
const LEAN_RECORD_BODY_MAX_CHARS = 12_000;

type ContractReceipt = ContractOutput<"create_claim">["receipt"];
type LibraryFile = ContractOutput<"library_list">["files"][number];
type Chronicle = ContractOutput<"timeline">;
type ChronicleItem = Chronicle["items"][number];
type TemporalReference = ChronicleItem["record"];

function stripUndefined<T extends Record<string, unknown>>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      out[k] = v;
    }
  }
  return out as T;
}

function trimVaultReceipt(receipt: ContractReceipt): ContractReceipt {
  return stripUndefined({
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
    gitToken: receipt.gitToken,
    budget: receipt.budget,
  }) as ContractReceipt;
}

function trimSearchHit(hit: ContractOutput<"search">["hits"][number]) {
  return stripUndefined({
    chunkId: hit.chunkId,
    sourceKind: hit.sourceKind,
    sourceId: hit.sourceId,
    title: hit.title,
    heading: hit.heading,
    path: hit.path,
    startLine: hit.startLine,
    endLine: hit.endLine,
    sha256: hit.sha256,
    filename: hit.filename,
    page: hit.page,
    sheet: hit.sheet,
    text: truncateUtf16Safe(hit.text, LEAN_HIT_TEXT_MAX_CHARS),
    score: hit.score,
    supersededBy: hit.supersededBy,
    via: hit.via,
    hopFound: hit.hopFound,
    viaTerms: hit.viaTerms,
    contextBefore: hit.contextBefore,
    contextAfter: hit.contextAfter,
    hasEvidenceWarning: hit.hasEvidenceWarning,
    anchorWarnings: hit.anchorWarnings,
  });
}

function trimLibraryFile(file: LibraryFile): LibraryFile {
  return stripUndefined({
    fileId: file.fileId,
    origin: file.origin,
    rootId: file.rootId,
    path: file.path,
    relPath: file.relPath,
    absPath: file.absPath,
    filename: file.filename,
    mediaType: file.mediaType,
    format: file.format,
    sizeBytes: file.sizeBytes,
    mtimeMs: file.mtimeMs,
    sha256: file.sha256,
    stores: file.stores,
    agents: file.agents,
    parseStatus: file.parseStatus,
    pageCount: file.pageCount,
    issue: file.issue,
    dirty: file.dirty,
    firstChunkId: file.firstChunkId,
    uploadedBy: file.uploadedBy,
    uploadedAt: file.uploadedAt,
    indexedAt: file.indexedAt,
  }) as LibraryFile;
}

function trimTemporalReference(ref: TemporalReference): TemporalReference {
  return stripUndefined({
    id: ref.id,
    title: ref.title,
    path: ref.path,
    kind: ref.kind,
    type: ref.type,
    revision: ref.revision,
    hash: ref.hash,
    lifecycle: ref.lifecycle,
    supersededBy: ref.supersededBy,
    expiresAt: ref.expiresAt,
  }) as TemporalReference;
}

function trimChronicleItem(item: ChronicleItem): ChronicleItem {
  return stripUndefined({
    record: trimTemporalReference(item.record),
    date: item.date,
    dateField: item.dateField,
    precision: item.precision,
    summary: item.summary,
    entities: item.entities,
    sourcePage: item.sourcePage,
    evidenceCount: item.evidenceCount,
  }) as ChronicleItem;
}

function trimChronicleOutput(res: Chronicle): Chronicle {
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
 * Project full operation outputs to concise agent-friendly payloads (`leanToolResults`),
 * stripping verbose UI-only trace/byte/raw fields while preserving every contract-required
 * field, citations, anchor warnings, receipts and Scorer degradation notices.
 */
export function projectLeanToolResult<K extends ContractOperationName>(
  operation: K,
  fullResult: ContractOutput<K>,
): ContractOutput<K> {
  const project = (): unknown => {
    switch (operation) {
      case "search": {
        const res = fullResult as ContractOutput<"search">;
        return stripUndefined({
          hits: res.hits.map(trimSearchHit),
          mode: res.mode,
          scope: res.scope,
          backend: res.backend,
          degraded: res.degraded,
          degradedReason: res.degradedReason,
          total: res.total,
          offset: res.offset,
          nextOffset: res.nextOffset,
        });
      }

      case "record": {
        const res = fullResult as ContractOutput<"record">;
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
      }

      case "records": {
        const res = fullResult as ContractOutput<"records">;
        return {
          records: res.records.map((r) =>
            stripUndefined({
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
              assertionOrigin: r.assertionOrigin,
              aliases: r.aliases,
              tags: r.tags,
              claimKind: r.claimKind,
              occurredAt: r.occurredAt,
              dueAt: r.dueAt,
              excerpt: r.excerpt,
              hasEvidenceWarning: r.hasEvidenceWarning,
              anchorWarnings: r.anchorWarnings,
              supersededBy: r.supersededBy,
              mergedInto: r.mergedInto,
              mergedFrom: r.mergedFrom,
            }),
          ),
          total: res.total,
          offset: res.offset,
          nextOffset: res.nextOffset,
          facets: res.facets,
          issues: res.issues,
        };
      }

      case "library_list": {
        const res = fullResult as ContractOutput<"library_list">;
        return {
          files: res.files.map(trimLibraryFile),
          mountedRoots: res.mountedRoots,
          total: res.total,
          offset: res.offset,
          nextOffset: res.nextOffset,
        };
      }

      case "library_attach_file": {
        return trimLibraryFile(fullResult as ContractOutput<"library_attach_file">);
      }

      case "library_attach": {
        const res = fullResult as ContractOutput<"library_attach">;
        return stripUndefined({
          requestId: res.requestId,
          state: res.state,
          receivedBytes: res.receivedBytes,
          file: res.file ? projectLeanToolResult("library_attach_file", res.file) : undefined,
        });
      }

      case "remember": {
        const res = fullResult as ContractOutput<"remember">;
        return stripUndefined({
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
        });
      }

      case "create_claim": {
        const res = fullResult as ContractOutput<"create_claim">;
        return stripUndefined({
          ok: res.ok,
          receipt: trimVaultReceipt(res.receipt),
          id: res.id,
          recordIds: res.recordIds,
          decisions: res.decisions,
        });
      }

      case "create_relationship":
      case "annotate": {
        const res = fullResult as
          | ContractOutput<"create_relationship">
          | ContractOutput<"annotate">;
        return stripUndefined({
          ok: res.ok,
          receipt: trimVaultReceipt(res.receipt),
          id: res.id,
        });
      }

      case "save_page":
      case "edit_body":
      case "correct":
      case "withdraw": {
        return trimVaultReceipt(fullResult as ContractOutput<"save_page">);
      }

      case "timeline":
      case "chronicle_day":
      case "chronicle_since": {
        return trimChronicleOutput(fullResult as Chronicle);
      }

      case "chronicle_last_seen": {
        const res = fullResult as ContractOutput<"chronicle_last_seen">;
        return {
          entity: res.entity,
          selection: res.selection,
          last: res.last ? trimChronicleItem(res.last) : null,
          message: res.message,
          snapshot: res.snapshot,
          freshness: res.freshness,
          ...(res.sources ? { sources: res.sources.map(trimTemporalReference) } : {}),
        };
      }

      case "lifecycle": {
        const res = fullResult as ContractOutput<"lifecycle">;
        if (res.action === "verify") {
          return {
            ok: res.ok,
            action: res.action,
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
        }
        return {
          ok: res.ok,
          action: res.action,
          receipt: trimVaultReceipt(res.receipt),
          report: res.report,
        };
      }

      case "extract_section":
      case "publish_batch": {
        const res = fullResult as
          | ContractOutput<"extract_section">
          | ContractOutput<"publish_batch">;
        return stripUndefined({
          ok: res.ok,
          receipt: trimVaultReceipt(res.receipt),
          report: res.report,
        });
      }

      case "reconcile_evidence": {
        const res = fullResult as ContractOutput<"reconcile_evidence">;
        if ("state" in res) {
          return res;
        }
        return stripUndefined({
          ok: res.ok,
          receipt: trimVaultReceipt(res.receipt),
          report: res.report,
        });
      }

      case "source_check":
      case "explore":
      case "explore_evidence":
      case "scribe_status":
      case "scribe_plan_conversations":
        return fullResult;

      case "scribe_finish_conversation": {
        const res = fullResult as ContractOutput<"scribe_finish_conversation">;
        return stripUndefined({
          ok: res.ok,
          receipt: trimVaultReceipt(res.receipt),
          alreadyPublished: res.alreadyPublished,
          sessionKey: res.sessionKey,
          through: res.through,
        });
      }

      default:
        return fullResult;
    }
  };

  return project() as ContractOutput<K>;
}

export const leanToolResults = {
  project: projectLeanToolResult,
} as const;
