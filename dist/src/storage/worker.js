import { randomUUID } from "node:crypto";
import { parentPort, workerData } from "node:worker_threads";
import { installWorkerSdkImportHook } from "../host-compat/worker.js";
if (!parentPort) {
    throw new Error("Storage worker must be launched as a node:worker_threads Worker.");
}
const port = parentPort;
const data = (workerData ?? {});
// Install forwarded OpenClaw SDK import hooks BEFORE importing any module that touches openclaw/plugin-sdk/*.
if (data.sdkUrls) {
    installWorkerSdkImportHook(data.sdkUrls);
}
const bufferedMessages = [];
let host = null;
let assertAuthorityFn = null;
let hydrateAccessFn = null;
let chain = Promise.resolve();
let closing = false;
function sendMessage(msg) {
    port.postMessage(msg);
}
async function dispatchRpc(activeHost, requestId, method, params) {
    const args = (params ?? {});
    const signal = new Int32Array(data.sab);
    const rawAccess = args.access;
    const assertCurrent = () => {
        assertAuthorityFn(signal, () => {
            sendMessage({ type: "assert", id: randomUUID(), requestId });
        });
    };
    const access = rawAccess ? hydrateAccessFn(rawAccess, assertCurrent) : undefined;
    switch (method) {
        case "status":
            return activeHost.status(access);
        case "savePage":
            return activeHost.savePage(access, args.input);
        case "remember":
            return activeHost.remember(access, args.input);
        case "scribeStatus":
            return activeHost.scribeStatus(access);
        case "planConversations":
            return activeHost.planConversations(access, args.input);
        case "finishConversation":
            return activeHost.finishConversation(access, args.input);
        case "createRelationship":
            return activeHost.createRelationship(access, args.input);
        case "publishBatch":
            return activeHost.publishBatch(access, args.input);
        case "sourceCheck":
            return activeHost.sourceCheck(access, args.input);
        case "annotate":
            return activeHost.annotate(access, args.input);
        case "extractSection":
            return activeHost.extractSection(access, args.input);
        case "reconcileEvidence":
            return activeHost.reconcileEvidence(access, args.input);
        case "relink":
            return activeHost.relink(access, args.input);
        case "ontologyView":
            return activeHost.ontologyView(access, args.input);
        case "editBody":
            return activeHost.editBody(access, args.input);
        case "correct":
            return activeHost.correct(access, args.input);
        case "withdraw":
            return activeHost.withdraw(access, args.input);
        case "supersede":
            return activeHost.supersede(access, args.input);
        case "mergePages":
            return activeHost.mergePages(access, args.input);
        case "unmergePages":
            return activeHost.unmergePages(access, args.input);
        case "setRecall":
            return activeHost.setRecall(access, args.input);
        case "verifyRecords":
            return activeHost.verifyRecords(access, args.input);
        case "history":
            return activeHost.history(access, args.input);
        case "mutation":
            return activeHost.mutation(access, args.requestId);
        case "record":
            return activeHost.record(access, args.input);
        case "records":
            return activeHost.records(access, args.input);
        case "browseRecords":
            return activeHost.browseRecords(access, args.input);
        case "listRecentRecords":
            return activeHost.listRecentRecords(access, args.input);
        case "connections":
            return activeHost.connections(access, args.input);
        case "attach":
            return activeHost.attach(access, args.input);
        case "attachFile":
            return activeHost.attachFile(access, args.input);
        case "evidenceRead":
            return activeHost.evidenceRead(access, args.input);
        case "readRawFile":
            return activeHost.readRawFile(access, args.relPath);
        case "syncIndex":
            return activeHost.syncIndex(access);
        case "reconcileChronicle":
            return activeHost.reconcileChronicle(access);
        case "searchFts":
            return activeHost.searchFts(access, args.input);
        case "chronicle":
            return activeHost.chronicle(access, args.input, args.day);
        case "hydrateChunks":
            return activeHost.hydrateChunks(access, args.items);
        case "getVocabulary":
            return activeHost.getVocabulary(access, args.opts);
        case "getExploreSummaries":
            return activeHost.getExploreSummaries(access, args.opts);
        case "reconcileExploreGraph":
            return activeHost.reconcileExploreGraph(access, args.opts);
        case "exploreOverview":
            return activeHost.exploreOverview(access, args.opts);
        case "exploreLayout":
            return activeHost.exploreLayout(access, args.request);
        case "exploreExpand":
            return activeHost.exploreExpand(access, args.opts);
        case "exploreEdgeSummary":
            return activeHost.exploreEdgeSummary(access, args.fromId, args.toId);
        case "exploreNodesPage":
            return activeHost.exploreNodesPage(access, args.opts);
        case "exploreClaimEgo":
            return activeHost.exploreClaimEgo(access, args.opts);
        case "exploreSharedClaims":
            return activeHost.exploreSharedClaims(access, args.fromId, args.toId, args.limit);
        case "exploreSnippets":
            return activeHost.exploreSnippets(access, args.sourceId, args.term, args.limit);
        case "listReadableTargets":
            return activeHost.listReadableTargets(access);
        case "listEvidenceAnchors":
            return activeHost.listEvidenceAnchors(access, args.opts);
        case "upsertEvidenceAnchors":
            activeHost.upsertEvidenceAnchors(access, args.anchors);
            return null;
        case "reconcileAnchors":
            return activeHost.reconcileAnchors(access, args.libraryTargets ?? {}, args.opts);
        case "logActivity":
            activeHost.logActivity(access, args.input);
            return null;
        case "listActivity":
            return activeHost.listActivity(access, args.opts);
        default:
            throw new Error(`Unknown storage worker RPC method "${method}".`);
    }
}
function enqueueMessage(activeHost, msg) {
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
    if (!host) {
        bufferedMessages.push(msg);
        return;
    }
    enqueueMessage(host, msg);
});
async function startWorker() {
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
        const queued = bufferedMessages.shift();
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
//# sourceMappingURL=worker.js.map