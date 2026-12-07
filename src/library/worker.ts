import { mkdirSync } from "node:fs";
import path from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import type { LibraryConfig } from "../config/schema.js";
import { installWorkerSdkImportHook } from "../host-compat/worker.js";
import type { HostMessage, WorkerMessage } from "../stores/protocol.js";
import type { FtsMatchMode } from "../storage/fts-utils.js";
import type {
  LibraryAttachWorkspaceInput,
  LibraryFilesPageFilter,
  LibraryStorage,
  LibraryUploadChunkInput,
} from "./storage.js";

type LibraryWorkerData = {
  stateDir: string;
  libraryRoot: string;
  libraryDbPath: string;
  config?: Partial<LibraryConfig>;
  sdkUrls?: Record<string, string>;
};

if (!parentPort) {
  throw new Error("Library worker must be launched as a node:worker_threads Worker.");
}

const port = parentPort;
const data = (workerData ?? {}) as LibraryWorkerData;

// Install forwarded OpenClaw SDK import hooks BEFORE importing any module touching SDK subpaths.
if (data.sdkUrls) {
  installWorkerSdkImportHook(data.sdkUrls);
}

const bufferedMessages: HostMessage[] = [];
let storage: LibraryStorage | null = null;
let chain: Promise<void> = Promise.resolve();
let closing = false;

function sendMessage(msg: WorkerMessage): void {
  port.postMessage(msg);
}

async function dispatchRpc(
  activeStorage: LibraryStorage,
  method: string,
  params: unknown,
): Promise<unknown> {
  const args = (params ?? {}) as Record<string, unknown>;
  switch (method) {
    case "reconfigure":
      await activeStorage.reconfigure((args.config ?? args) as Partial<LibraryConfig>);
      return null;
    case "rescan":
      return activeStorage.rescan(args as { rootId?: string });
    case "uploadChunk":
      return activeStorage.uploadChunk(args as unknown as LibraryUploadChunkInput);
    case "uploadBuffer": {
      const base64 = args.dataBase64 as string;
      return activeStorage.uploadBuffer({
        filename: args.filename as string,
        buffer: Buffer.from(base64, "base64"),
        mediaType: args.mediaType as string | undefined,
        stores: args.stores as string[] | undefined,
        agents: args.agents as string[] | undefined,
        uploadedBy: args.uploadedBy as string | undefined,
        requestId: args.requestId as string | undefined,
        canReadLibrary: args.canReadLibrary as boolean | undefined,
      });
    }
    case "attachWorkspaceFile":
      return activeStorage.attachWorkspaceFile(args as unknown as LibraryAttachWorkspaceInput);
    case "deleteUpload":
      return activeStorage.deleteUpload(args.fileId as string, {
        canReadLibrary: args.canReadLibrary as boolean | undefined,
      });
    case "listFiles":
      return activeStorage.listFiles(
        args as {
          storeKey?: string;
          agentId?: string;
          origin?: "upload" | "mounted";
          parseStatus?: string;
          rootId?: string;
          canReadLibrary?: boolean;
        },
      );
    case "listFilesPage":
      return activeStorage.listFilesPage(args as LibraryFilesPageFilter);
    case "readFileWindow":
      return activeStorage.readFileWindow(
        args as {
          fileId: string;
          startLine?: number;
          endLine?: number;
          page?: number;
          maxChars?: number;
          storeKey?: string;
          agentId?: string;
          canReadLibrary?: boolean;
        },
      );
    case "hydrateChunks":
      return activeStorage.hydrateChunks(
        args.items as Array<{ chunkId: string; expectedHash?: string }>,
        args.opts as { storeKey?: string; agentId?: string; canReadLibrary?: boolean } | undefined,
      );
    case "searchFts":
      return activeStorage.searchFts(
        args as {
          query: string;
          storeKey?: string;
          agentId?: string;
          mode?: FtsMatchMode;
          limit?: number;
          offset?: number;
          updatedAfterMs?: number;
          updatedBeforeMs?: number;
          canReadLibrary?: boolean;
        },
      );
    case "getVocabulary":
      return activeStorage.getVocabulary(
        args as {
          prefix?: string;
          folded?: string;
          limit?: number;
          canReadLibrary?: boolean;
          storeKey?: string;
          agentId?: string;
        },
      );
    case "getExploreSummaries":
      return activeStorage.getExploreSummaries(
        args as {
          storeKey?: string;
          agentId?: string;
          canReadLibrary?: boolean;
          ids?: string[];
          limit?: number;
        },
      );
    case "reconcileExploreGraph":
      return activeStorage.reconcileExploreGraph(
        args as { canReadLibrary?: boolean },
      );
    case "exploreLayout":
      return activeStorage.exploreLayout(
        args as {
          viewKey: string;
          graphVersion: number;
          auxVersion?: number;
          nodes: ReadonlyArray<{ id: string; degree: number }>;
          edges: ReadonlyArray<{ from: string; to: string; score: number }>;
          storeKey?: string;
          agentId?: string;
          canReadLibrary?: boolean;
        },
      );
    case "exploreOverview":
      return activeStorage.exploreOverview(
        args as {
          storeKey?: string;
          agentId?: string;
          canReadLibrary?: boolean;
          maxEdges?: number;
        },
      );
    case "exploreExpand":
      return activeStorage.exploreExpand(
        args as {
          id: string;
          depth?: number;
          limit?: number;
          maxEdges?: number;
          storeKey?: string;
          agentId?: string;
          canReadLibrary?: boolean;
        },
      );
    case "exploreEdgeSummary":
      return activeStorage.exploreEdgeSummary(
        args as {
          fromId: string;
          toId: string;
          storeKey?: string;
          agentId?: string;
          canReadLibrary?: boolean;
        },
      );
    case "listReadableTargets":
      return activeStorage.listReadableTargets(
        args as { storeKey?: string; agentId?: string; canReadLibrary?: boolean },
      );
    case "exploreSnippets":
      return activeStorage.exploreSnippets(
        args as {
          fileId: string;
          term: string;
          limit?: number;
          storeKey?: string;
          agentId?: string;
          canReadLibrary?: boolean;
        },
      );
    case "checkAnchorTarget":
      return activeStorage.checkAnchorTargetAsync(
        args as {
          sourceKind?: "vault" | "library";
          sourceId: string;
          path?: string;
          sha256?: string;
          storeKey?: string;
          agentId?: string;
          canReadLibrary?: boolean;
        },
      );
    default:
      throw new Error(`Unknown library worker RPC method "${method}".`);
  }
}

function enqueueMessage(activeStorage: LibraryStorage, msg: HostMessage): void {
  chain = chain.then(async () => {
    if (closing) {
      return;
    }
    if (msg.type === "shutdown") {
      closing = true;
      await activeStorage.close();
      port.close();
      return;
    }
    if (msg.type === "rpc") {
      try {
        const result = await dispatchRpc(activeStorage, msg.method, msg.params);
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
  if (!storage) {
    bufferedMessages.push(msg);
    return;
  }
  enqueueMessage(storage, msg);
});

async function startWorker(): Promise<void> {
  const [{ openVerifiedDatabase }, { ensureLibrarySchema }, { LibraryStorage: LibraryStorageCtor }] =
    await Promise.all([
      import("../host-compat/sqlite.js"),
      import("./schema.js"),
      import("./storage.js"),
    ]);

  mkdirSync(path.dirname(data.libraryDbPath), { recursive: true });
  const db = openVerifiedDatabase(data.libraryDbPath);
  ensureLibrarySchema(db);

  storage = new LibraryStorageCtor({
    libraryRoot: data.libraryRoot,
    db,
    stateDir: data.stateDir,
    allowedMountBases: data.config?.allowedMountBases,
    maxUploadBytes: data.config?.maxUploadBytes,
    chunkChars: data.config?.chunkChars,
    overlapChars: data.config?.overlapChars,
    maxParsedTextBytes: data.config?.maxParsedTextBytes,
    prepareBudgetBytes: data.config?.prepareBudgetBytes,
    mountedRoots: data.config?.mountedRoots,
    watch: true,
    onChanged: (ev) => {
      if (!closing) {
        sendMessage({
          type: "changed",
          reason: ev.reason,
          ...(ev.payload !== undefined ? { payload: ev.payload } : {}),
        });
      }
    },
  });

  if (data.config) {
    await storage.reconfigure(data.config);
  }

  while (bufferedMessages.length > 0) {
    const queued = bufferedMessages.shift()!;
    enqueueMessage(storage, queued);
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
