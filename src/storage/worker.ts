import { randomUUID } from "node:crypto";
import { parentPort, workerData } from "node:worker_threads";
import { installWorkerSdkImportHook } from "../host-compat/worker.js";
import type { HostMessage, WorkerMessage } from "../stores/protocol.js";
import type { AnchorTargetInfo, EvidenceAnchorRow } from "../evidence/anchor.js";
import type {
  AnnotateInput,
  AttachFileInput,
  AttachInput,
  ConnectionsQueryInput,
  ConversationPlanInput,
  CorrectInput,
  CreateRelationshipInput,
  EditBodyInput,
  EvidenceReadInput,
  ExtractSectionInput,
  FinishConversationInput,
  MergeInput,
  PublishBatchInput,
  RecallInput,
  ReconcileEvidenceInput,
  RecordsQueryInput,
  RelinkInput,
  RememberInput,
  SavePageInput,
  SourceCheckInput,
  SupersedeInput,
  UnmergeInput,
  VerifyInput,
  WithdrawInput,
} from "../vault/storage.js";
import type { OntologyViewInput } from "../ontology/view.js";
import type { StorageHost, VaultFtsSearchInput } from "./host.js";
import type { VaultBrowseQueryInput, VaultRecentQueryInput } from "./browse-store.js";
import type { DayQueryInput, TimelineQueryInput } from "../chronicle/contract-types.js";
import type { LayoutCacheRequest } from "../explore/layout-cache.js";
import type { SerializableVaultAccess } from "./rpc.js";

type StorageWorkerData = {
  storeKey: string;
  vaultId: string;
  storeDir: string;
  stateDbPath: string;
  vaultDir: string;
  sab: SharedArrayBuffer;
  writesEnabled?: boolean;
  hubPercentile?: number;
  chunkChars?: number;
  overlapChars?: number;
  gitExecutable?: string;
  sdkUrls?: Record<string, string>;
};

if (!parentPort) {
  throw new Error("Storage worker must be launched as a node:worker_threads Worker.");
}

const port = parentPort;
const data = (workerData ?? {}) as StorageWorkerData;

// Install forwarded OpenClaw SDK import hooks BEFORE importing any module that touches openclaw/plugin-sdk/*.
if (data.sdkUrls) {
  installWorkerSdkImportHook(data.sdkUrls);
}

const bufferedMessages: HostMessage[] = [];
let host: StorageHost | null = null;
let assertAuthorityFn: ((signal: Int32Array, postAssert: () => void) => void) | null = null;
let hydrateAccessFn:
  | ((raw: SerializableVaultAccess, assertCurrent: () => void) => ReturnType<typeof import("./rpc.js").hydrateWorkerAccess>)
  | null = null;
let chain: Promise<void> = Promise.resolve();
let closing = false;

function sendMessage(msg: WorkerMessage): void {
  port.postMessage(msg);
}

async function dispatchRpc(
  activeHost: StorageHost,
  requestId: string,
  method: string,
  params: unknown,
): Promise<unknown> {
  const args = (params ?? {}) as Record<string, unknown>;
  const signal = new Int32Array(data.sab);
  const rawAccess = args.access as SerializableVaultAccess | undefined;
  const assertCurrent = (): void => {
    assertAuthorityFn!(signal, () => {
      sendMessage({ type: "assert", id: randomUUID(), requestId });
    });
  };
  const access = rawAccess ? hydrateAccessFn!(rawAccess, assertCurrent) : undefined;

  switch (method) {
    case "status":
      return activeHost.status(access!);
    case "savePage":
      return activeHost.savePage(access!, args.input as SavePageInput);
    case "remember":
      return activeHost.remember(access!, args.input as RememberInput);
    case "scribeStatus":
      return activeHost.scribeStatus(access!);
    case "planConversations":
      return activeHost.planConversations(access!, args.input as ConversationPlanInput);
    case "finishConversation":
      return activeHost.finishConversation(access!, args.input as FinishConversationInput);
    case "createRelationship":
      return activeHost.createRelationship(access!, args.input as CreateRelationshipInput);
    case "publishBatch":
      return activeHost.publishBatch(access!, args.input as PublishBatchInput);
    case "sourceCheck":
      return activeHost.sourceCheck(access!, args.input as SourceCheckInput);
    case "annotate":
      return activeHost.annotate(access!, args.input as AnnotateInput);
    case "extractSection":
      return activeHost.extractSection(access!, args.input as ExtractSectionInput);
    case "reconcileEvidence":
      return activeHost.reconcileEvidence(access!, args.input as ReconcileEvidenceInput);
    case "relink":
      return activeHost.relink(access!, args.input as RelinkInput);
    case "ontologyView":
      return activeHost.ontologyView(access!, args.input as OntologyViewInput);
    case "editBody":
      return activeHost.editBody(access!, args.input as EditBodyInput);
    case "correct":
      return activeHost.correct(access!, args.input as CorrectInput);
    case "withdraw":
      return activeHost.withdraw(access!, args.input as WithdrawInput);
    case "supersede":
      return activeHost.supersede(access!, args.input as SupersedeInput);
    case "mergePages":
      return activeHost.mergePages(access!, args.input as MergeInput);
    case "unmergePages":
      return activeHost.unmergePages(access!, args.input as UnmergeInput);
    case "setRecall":
      return activeHost.setRecall(access!, args.input as RecallInput);
    case "verifyRecords":
      return activeHost.verifyRecords(access!, args.input as VerifyInput);
    case "history":
      return activeHost.history(
        access!,
        args.input as { offset?: number; limit?: number; id?: string } | undefined,
      );
    case "mutation":
      return activeHost.mutation(access!, args.requestId as string);
    case "record":
      return activeHost.record(access!, args.input as { id: string; historical?: boolean });
    case "records":
      return activeHost.records(access!, args.input as RecordsQueryInput | undefined);
    case "browseRecords":
      return activeHost.browseRecords(access!, args.input as VaultBrowseQueryInput | undefined);
    case "listRecentRecords":
      return activeHost.listRecentRecords(access!, args.input as VaultRecentQueryInput);
    case "connections":
      return activeHost.connections(access!, args.input as ConnectionsQueryInput);
    case "attach":
      return activeHost.attach(access!, args.input as AttachInput);
    case "attachFile":
      return activeHost.attachFile(access!, args.input as AttachFileInput);
    case "evidenceRead":
      return activeHost.evidenceRead(access!, args.input as EvidenceReadInput);
    case "readRawFile":
      return activeHost.readRawFile(access!, args.relPath as string);
    case "syncIndex":
      return activeHost.syncIndex(access!);
    case "reconcileChronicle":
      return activeHost.reconcileChronicle(access!);
    case "searchFts":
      return activeHost.searchFts(access!, args.input as VaultFtsSearchInput);
    case "chronicle":
      return activeHost.chronicle(
        access!,
        args.input as TimelineQueryInput,
        args.day as DayQueryInput | undefined,
      );
    case "hydrateChunks":
      return activeHost.hydrateChunks(
        access!,
        args.items as Array<{ chunkId: string; expectedHash?: string }>,
      );
    case "getVocabulary":
      return activeHost.getVocabulary(
        access!,
        args.opts as { prefix?: string; folded?: string; limit?: number } | undefined,
      );
    case "getExploreSummaries":
      return activeHost.getExploreSummaries(
        access!,
        args.opts as { ids?: string[]; limit?: number; recordKind?: "page" } | undefined,
      );
    case "reconcileExploreGraph":
      return activeHost.reconcileExploreGraph(
        access!,
        args.opts as { minScore?: number; forceFull?: boolean } | undefined,
      );
    case "exploreOverview":
      return activeHost.exploreOverview(
        access!,
        args.opts as { limit?: number; maxEdges?: number } | undefined,
      );
    case "exploreLayout":
      return activeHost.exploreLayout(access!, args.request as LayoutCacheRequest);
    case "exploreExpand":
      return activeHost.exploreExpand(
        access!,
        args.opts as { id: string; depth?: number; limit?: number; maxEdges?: number },
      );
    case "exploreEdgeSummary":
      return activeHost.exploreEdgeSummary(
        access!,
        args.fromId as string,
        args.toId as string,
      );
    case "exploreNodesPage":
      return activeHost.exploreNodesPage(
        access!,
        args.opts as
          | {
              offset?: number;
              limit?: number;
              minScore?: number;
              maxEdges?: number;
              liveMinScore?: number;
            }
          | undefined,
      );
    case "exploreClaimEgo":
      return activeHost.exploreClaimEgo(
        access!,
        args.opts as { claimId: string; limit?: number; fromPageId?: string },
      );
    case "exploreSharedClaims":
      return activeHost.exploreSharedClaims(
        access!,
        args.fromId as string,
        args.toId as string,
        args.limit as number | undefined,
      );
    case "exploreSnippets":
      return activeHost.exploreSnippets(
        access!,
        args.sourceId as string,
        args.term as string,
        args.limit as number | undefined,
      );
    case "listReadableTargets":
      return activeHost.listReadableTargets(access!);
    case "listEvidenceAnchors":
      return activeHost.listEvidenceAnchors(
        access!,
        args.opts as { recordId?: string; recordIds?: string[] } | undefined,
      );
    case "upsertEvidenceAnchors":
      activeHost.upsertEvidenceAnchors(access!, args.anchors as EvidenceAnchorRow[]);
      return null;
    case "reconcileAnchors":
      return activeHost.reconcileAnchors(
        access!,
        (args.libraryTargets as Record<string, AnchorTargetInfo> | undefined) ?? {},
        args.opts as { recordId?: string } | undefined,
      );
    case "logActivity":
      activeHost.logActivity(
        access!,
        args.input as { action: string; summary: string; detail?: unknown },
      );
      return null;
    case "listActivity":
      return activeHost.listActivity(
        access!,
        args.opts as { limit?: number; offset?: number } | undefined,
      );
    default:
      throw new Error(`Unknown storage worker RPC method "${method}".`);
  }
}

function enqueueMessage(activeHost: StorageHost, msg: HostMessage): void {
  chain = chain.then(async () => {
    if (closing) {
      return;
    }
    if (msg.type === "shutdown") {
      closing = true;
      await activeHost.close();
      port.close();
      return;
    }
    if (msg.type === "rpc") {
      try {
        const result = await dispatchRpc(activeHost, msg.id, msg.method, msg.params);
        sendMessage({ type: "rpc-result", id: msg.id, ok: true, result });
      } catch (err) {
        const errorObj = err instanceof Error ? err : new Error(String(err));
        const code = (err as { code?: string } | undefined)?.code;
        sendMessage({
          type: "rpc-result",
          id: msg.id,
          ok: false,
          error: {
            message: errorObj.message,
            name: errorObj.name,
            ...(code ? { code } : {}),
          },
        });
      }
    }
  });
}

port.on("message", (msg: HostMessage) => {
  if (!host) {
    bufferedMessages.push(msg);
    return;
  }
  enqueueMessage(host, msg);
});

async function startWorker(): Promise<void> {
  const [{ StorageHost: StorageHostCtor }, protocolMod, rpcMod] = await Promise.all([
    import("./host.js"),
    import("../stores/protocol.js"),
    import("./rpc.js"),
  ]);
  assertAuthorityFn = protocolMod.assertAuthorityViaSharedBuffer;
  hydrateAccessFn = rpcMod.hydrateWorkerAccess;

  host = new StorageHostCtor({
    storeKey: data.storeKey,
    vaultId: data.vaultId,
    storeDir: data.storeDir,
    stateDbPath: data.stateDbPath,
    vaultDir: data.vaultDir,
    writesEnabled: data.writesEnabled,
    hubPercentile: data.hubPercentile,
    chunkChars: data.chunkChars,
    overlapChars: data.overlapChars,
    gitExecutable: data.gitExecutable,
    onChanged: (ev) => {
      if (!closing) {
        sendMessage({
          type: "changed",
          storeKey: ev.storeKey,
          ...(ev.scope ? { scope: ev.scope } : {}),
          ...(ev.reason ? { reason: ev.reason } : {}),
          ...(ev.payload !== undefined ? { payload: ev.payload } : {}),
        });
      }
    },
  });

  while (bufferedMessages.length > 0) {
    const queued = bufferedMessages.shift()!;
    enqueueMessage(host, queued);
    if (queued.type === "shutdown") {
      return;
    }
  }
  sendMessage({ type: "ready" });
}

startWorker().catch((err) => {
  const errorObj = err instanceof Error ? err : new Error(String(err));
  for (const queued of bufferedMessages) {
    if (queued.type === "rpc") {
      sendMessage({
        type: "rpc-result",
        id: queued.id,
        ok: false,
        error: {
          message: errorObj.message,
          name: errorObj.name,
        },
      });
    }
  }
  bufferedMessages.length = 0;
  throw errorObj;
});
