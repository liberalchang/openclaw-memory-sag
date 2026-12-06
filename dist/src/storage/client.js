import { serializeVaultAccess, WorkerRpcTransport } from "./rpc.js";
const STORAGE_WORKER_ENTRY = "./dist/src/storage/worker.js";
/**
 * Main-thread RPC client for a Store's dedicated `Storage Worker`, bridging `VaultStorage`,
 * per-partition Contentless FTS5, `evidence_anchors`, `session_activity`, and `LiveState`.
 */
export class StorageClient {
    storeKey;
    vaultId;
    transport;
    constructor(options) {
        this.storeKey = options.storeKey;
        this.vaultId = options.vaultId;
        this.transport = new WorkerRpcTransport({
            name: `StorageClient(${options.storeKey})`,
            workerEntry: STORAGE_WORKER_ENTRY,
            idleTimeoutMs: options.idleTimeoutMs,
            sdkUrls: options.sdkUrls,
            buildWorkerData: (sab, sdkUrls) => ({
                storeKey: options.storeKey,
                vaultId: options.vaultId,
                storeDir: options.storeDir,
                stateDbPath: options.stateDbPath,
                vaultDir: options.vaultDir,
                sab,
                writesEnabled: options.writesEnabled,
                hubPercentile: options.hubPercentile,
                chunkChars: options.chunkChars,
                overlapChars: options.overlapChars,
                gitExecutable: options.gitExecutable,
                sdkUrls,
            }),
        });
    }
    /** Subscribe to worker `changed` notifications. */
    onChanged(listener) {
        return this.transport.onChanged(listener);
    }
    callWithAccess(method, access, extra = {}) {
        return this.transport.call(method, { access: serializeVaultAccess(access), ...extra }, access.assertCurrent);
    }
    status(access) {
        return this.callWithAccess("status", access);
    }
    savePage(access, input) {
        return this.callWithAccess("savePage", access, { input });
    }
    remember(access, input) {
        return this.callWithAccess("remember", access, { input });
    }
    scribeStatus(access) {
        return this.callWithAccess("scribeStatus", access);
    }
    planConversations(access, input) {
        return this.callWithAccess("planConversations", access, { input });
    }
    finishConversation(access, input) {
        return this.callWithAccess("finishConversation", access, { input });
    }
    createRelationship(access, input) {
        return this.callWithAccess("createRelationship", access, { input });
    }
    publishBatch(access, input) {
        return this.callWithAccess("publishBatch", access, { input });
    }
    sourceCheck(access, input) {
        return this.callWithAccess("sourceCheck", access, { input });
    }
    annotate(access, input) {
        return this.callWithAccess("annotate", access, { input });
    }
    relink(access, input) {
        return this.callWithAccess("relink", access, { input });
    }
    extractSection(access, input) {
        return this.callWithAccess("extractSection", access, { input });
    }
    reconcileEvidence(access, input) {
        return this.callWithAccess("reconcileEvidence", access, { input });
    }
    ontologyView(access, input) {
        return this.callWithAccess("ontologyView", access, { input });
    }
    editBody(access, input) {
        return this.callWithAccess("editBody", access, { input });
    }
    correct(access, input) {
        return this.callWithAccess("correct", access, { input });
    }
    withdraw(access, input) {
        return this.callWithAccess("withdraw", access, { input });
    }
    supersede(access, input) {
        return this.callWithAccess("supersede", access, { input });
    }
    mergePages(access, input) {
        return this.callWithAccess("mergePages", access, { input });
    }
    unmergePages(access, input) {
        return this.callWithAccess("unmergePages", access, { input });
    }
    setRecall(access, input) {
        return this.callWithAccess("setRecall", access, { input });
    }
    verifyRecords(access, input) {
        return this.callWithAccess("verifyRecords", access, { input });
    }
    history(access, input) {
        return this.callWithAccess("history", access, { input });
    }
    mutation(access, requestId) {
        return this.callWithAccess("mutation", access, { requestId });
    }
    record(access, input) {
        return this.callWithAccess("record", access, { input });
    }
    records(access, input) {
        return this.callWithAccess("records", access, { input });
    }
    browseRecords(access, input) {
        return this.callWithAccess("browseRecords", access, { input });
    }
    listRecentRecords(access, input) {
        return this.callWithAccess("listRecentRecords", access, { input });
    }
    connections(access, input) {
        return this.callWithAccess("connections", access, { input });
    }
    attach(access, input) {
        return this.callWithAccess("attach", access, { input });
    }
    attachFile(access, input) {
        return this.callWithAccess("attachFile", access, { input });
    }
    evidenceRead(access, input) {
        return this.callWithAccess("evidenceRead", access, { input });
    }
    readRawFile(access, relPath) {
        return this.callWithAccess("readRawFile", access, { relPath });
    }
    syncIndex(access) {
        return this.callWithAccess("syncIndex", access);
    }
    /** Reconcile the rebuildable temporal chronicle projection for `access.scope`. */
    reconcileChronicle(access) {
        return this.callWithAccess("reconcileChronicle", access);
    }
    searchFts(access, input) {
        return this.callWithAccess("searchFts", access, { input });
    }
    chronicle(access, input, day) {
        return this.callWithAccess("chronicle", access, {
            input,
            ...(day ? { day } : {}),
        });
    }
    hydrateChunks(access, items) {
        return this.callWithAccess("hydrateChunks", access, { items });
    }
    getVocabulary(access, opts) {
        return this.callWithAccess("getVocabulary", access, { opts });
    }
    getExploreSummaries(access, opts) {
        return this.callWithAccess("getExploreSummaries", access, { opts });
    }
    reconcileExploreGraph(access, opts) {
        return this.callWithAccess("reconcileExploreGraph", access, { opts });
    }
    exploreOverview(access, opts) {
        return this.callWithAccess("exploreOverview", access, { opts });
    }
    exploreLayout(access, request) {
        return this.callWithAccess("exploreLayout", access, { request });
    }
    exploreExpand(access, opts) {
        return this.callWithAccess("exploreExpand", access, { opts });
    }
    exploreEdgeSummary(access, fromId, toId) {
        return this.callWithAccess("exploreEdgeSummary", access, { fromId, toId });
    }
    exploreNodesPage(access, opts) {
        return this.callWithAccess("exploreNodesPage", access, { opts });
    }
    exploreClaimEgo(access, opts) {
        return this.callWithAccess("exploreClaimEgo", access, { opts });
    }
    exploreSharedClaims(access, fromId, toId, limit) {
        return this.callWithAccess("exploreSharedClaims", access, { fromId, toId, limit });
    }
    exploreSnippets(access, sourceId, term, limit) {
        return this.callWithAccess("exploreSnippets", access, { sourceId, term, limit });
    }
    listReadableTargets(access) {
        return this.callWithAccess("listReadableTargets", access);
    }
    listEvidenceAnchors(access, opts) {
        return this.callWithAccess("listEvidenceAnchors", access, { opts });
    }
    upsertEvidenceAnchors(access, anchors) {
        return this.callWithAccess("upsertEvidenceAnchors", access, { anchors }).then(() => undefined);
    }
    /**
     * Reconcile `evidence_anchors` in `state.sqlite`, resolving any `"library"` citations
     * through `libraryClient` (deduplicated per source) while `"vault"` anchors resolve in worker.
     */
    async reconcileAnchors(access, libraryClient, opts) {
        const anchors = await this.listEvidenceAnchors(access, opts);
        const libTargets = {};
        const cache = new Map();
        for (const anchor of anchors) {
            if (anchor.sourceKind !== "library") {
                continue;
            }
            const key = `${anchor.sourceId}|${anchor.path}`;
            let resolved = cache.get(key);
            if (!resolved) {
                if (typeof libraryClient === "function") {
                    resolved = await libraryClient(anchor);
                }
                else if (libraryClient?.checkAnchorTarget && access.canReadLibrary === true) {
                    resolved = await libraryClient.checkAnchorTarget({
                        sourceKind: "library",
                        sourceId: anchor.sourceId,
                        path: anchor.path,
                        sha256: anchor.sha256,
                        storeKey: access.storeKey,
                        agentId: access.agentId,
                        canReadLibrary: true,
                    }, access.assertCurrent);
                }
                else {
                    resolved = { reachable: false, exists: false, text: null, sha256: null };
                }
                cache.set(key, resolved);
            }
            libTargets[key] = resolved;
        }
        return this.callWithAccess("reconcileAnchors", access, {
            libraryTargets: libTargets,
            opts,
        });
    }
    logActivity(access, input) {
        return this.callWithAccess("logActivity", access, { input }).then(() => undefined);
    }
    listActivity(access, opts) {
        return this.callWithAccess("listActivity", access, { opts });
    }
    dispose() {
        return this.transport.dispose();
    }
}
//# sourceMappingURL=client.js.map