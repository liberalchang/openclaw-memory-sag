import { mkdirSync } from "node:fs";
import path from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { installWorkerSdkImportHook } from "../host-compat/worker.js";
if (!parentPort) {
    throw new Error("Library worker must be launched as a node:worker_threads Worker.");
}
const port = parentPort;
const data = (workerData ?? {});
// Install forwarded OpenClaw SDK import hooks BEFORE importing any module touching SDK subpaths.
if (data.sdkUrls) {
    installWorkerSdkImportHook(data.sdkUrls);
}
const bufferedMessages = [];
let storage = null;
let chain = Promise.resolve();
let closing = false;
function sendMessage(msg) {
    port.postMessage(msg);
}
async function dispatchRpc(activeStorage, method, params) {
    const args = (params ?? {});
    switch (method) {
        case "reconfigure":
            await activeStorage.reconfigure((args.config ?? args));
            return null;
        case "rescan":
            return activeStorage.rescan(args);
        case "uploadChunk":
            return activeStorage.uploadChunk(args);
        case "uploadBuffer": {
            const base64 = args.dataBase64;
            return activeStorage.uploadBuffer({
                filename: args.filename,
                buffer: Buffer.from(base64, "base64"),
                mediaType: args.mediaType,
                stores: args.stores,
                agents: args.agents,
                uploadedBy: args.uploadedBy,
                requestId: args.requestId,
                canReadLibrary: args.canReadLibrary,
            });
        }
        case "attachWorkspaceFile":
            return activeStorage.attachWorkspaceFile(args);
        case "deleteUpload":
            return activeStorage.deleteUpload(args.fileId, {
                canReadLibrary: args.canReadLibrary,
            });
        case "listFiles":
            return activeStorage.listFiles(args);
        case "listFilesPage":
            return activeStorage.listFilesPage(args);
        case "readFileWindow":
            return activeStorage.readFileWindow(args);
        case "hydrateChunks":
            return activeStorage.hydrateChunks(args.items, args.opts);
        case "searchFts":
            return activeStorage.searchFts(args);
        case "getVocabulary":
            return activeStorage.getVocabulary(args);
        case "getExploreSummaries":
            return activeStorage.getExploreSummaries(args);
        case "reconcileExploreGraph":
            return activeStorage.reconcileExploreGraph(args);
        case "exploreLayout":
            return activeStorage.exploreLayout(args);
        case "exploreOverview":
            return activeStorage.exploreOverview(args);
        case "exploreExpand":
            return activeStorage.exploreExpand(args);
        case "exploreEdgeSummary":
            return activeStorage.exploreEdgeSummary(args);
        case "listReadableTargets":
            return activeStorage.listReadableTargets(args);
        case "exploreSnippets":
            return activeStorage.exploreSnippets(args);
        case "checkAnchorTarget":
            return activeStorage.checkAnchorTargetAsync(args);
        default:
            throw new Error(`Unknown library worker RPC method "${method}".`);
    }
}
function enqueueMessage(activeStorage, msg) {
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
            }
            catch (err) {
                const errorObj = err instanceof Error ? err : new Error(String(err));
                const code = err?.code;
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
port.on("message", (msg) => {
    if (!storage) {
        bufferedMessages.push(msg);
        return;
    }
    enqueueMessage(storage, msg);
});
async function startWorker() {
    const [{ openVerifiedDatabase }, { ensureLibrarySchema }, { LibraryStorage: LibraryStorageCtor }] = await Promise.all([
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
        const queued = bufferedMessages.shift();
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
//# sourceMappingURL=worker.js.map