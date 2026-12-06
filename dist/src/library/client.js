import path from "node:path";
import { AccessDeniedError } from "../access.js";
import { WorkerRpcTransport } from "../storage/rpc.js";
const LIBRARY_WORKER_ENTRY = "./dist/src/library/worker.js";
function assertClientLibraryAccess(canReadLibrary) {
    if (canReadLibrary !== true) {
        throw new AccessDeniedError("Library access denied: caller lacks canReadLibrary=true authorization.");
    }
}
/**
 * Main-thread RPC client for the single-instance user-level shared `Library Worker`.
 * Implements `LibraryClientLike` for `Stores` hot reconfiguration and shutdown.
 */
export class LibraryClient {
    libraryRoot;
    libraryDbPath;
    transport;
    constructor(options) {
        this.libraryRoot = path.join(options.stateDir, "memory-sag", "library");
        this.libraryDbPath = path.join(this.libraryRoot, "library.sqlite");
        this.transport = new WorkerRpcTransport({
            name: "LibraryClient",
            workerEntry: LIBRARY_WORKER_ENTRY,
            idleTimeoutMs: options.idleTimeoutMs,
            sdkUrls: options.sdkUrls,
            buildWorkerData: (_sab, sdkUrls) => ({
                stateDir: options.stateDir,
                libraryRoot: this.libraryRoot,
                libraryDbPath: this.libraryDbPath,
                config: options.config,
                sdkUrls,
            }),
        });
    }
    /** Subscribe to worker `changed` notifications. */
    onChanged(listener) {
        return this.transport.onChanged(listener);
    }
    async uploadChunk(input, assertCurrent) {
        assertClientLibraryAccess(input.canReadLibrary);
        return this.transport.call("uploadChunk", input, assertCurrent);
    }
    async uploadBuffer(input, assertCurrent) {
        assertClientLibraryAccess(input.canReadLibrary);
        return this.transport.call("uploadBuffer", {
            filename: input.filename,
            dataBase64: input.buffer.toString("base64"),
            mediaType: input.mediaType,
            stores: input.stores,
            agents: input.agents,
            uploadedBy: input.uploadedBy,
            requestId: input.requestId,
            canReadLibrary: input.canReadLibrary,
        }, assertCurrent);
    }
    async attachWorkspaceFile(input, assertCurrent) {
        assertClientLibraryAccess(input.canReadLibrary);
        return this.transport.call("attachWorkspaceFile", input, assertCurrent);
    }
    async deleteUpload(fileId, opts, assertCurrent) {
        assertClientLibraryAccess(opts?.canReadLibrary);
        return this.transport.call("deleteUpload", { fileId, canReadLibrary: opts?.canReadLibrary }, assertCurrent);
    }
    async listFiles(filter, assertCurrent) {
        assertClientLibraryAccess(filter?.canReadLibrary);
        return this.transport.call("listFiles", filter ?? {}, assertCurrent);
    }
    async listFilesPage(filter, assertCurrent) {
        assertClientLibraryAccess(filter?.canReadLibrary);
        return this.transport.call("listFilesPage", filter ?? {}, assertCurrent);
    }
    async readFileWindow(input, assertCurrent) {
        assertClientLibraryAccess(input.canReadLibrary);
        return this.transport.call("readFileWindow", input, assertCurrent);
    }
    rescan(opts) {
        return this.transport.call("rescan", opts ?? {});
    }
    reconfigure(config) {
        return this.transport.call("reconfigure", { config }).then(() => undefined);
    }
    async hydrateChunks(items, opts, assertCurrent) {
        assertClientLibraryAccess(opts?.canReadLibrary);
        return this.transport.call("hydrateChunks", { items, opts }, assertCurrent);
    }
    async searchFts(input, assertCurrent) {
        assertClientLibraryAccess(input.canReadLibrary);
        return this.transport.call("searchFts", input, assertCurrent);
    }
    async getVocabulary(opts, assertCurrent) {
        assertClientLibraryAccess(opts?.canReadLibrary);
        return this.transport.call("getVocabulary", opts ?? {}, assertCurrent);
    }
    async getExploreSummaries(opts, assertCurrent) {
        assertClientLibraryAccess(opts?.canReadLibrary);
        return this.transport.call("getExploreSummaries", opts ?? {}, assertCurrent);
    }
    async reconcileExploreGraph(opts, assertCurrent) {
        assertClientLibraryAccess(opts?.canReadLibrary);
        return this.transport.call("reconcileExploreGraph", opts ?? {}, assertCurrent);
    }
    async exploreLayout(input, assertCurrent) {
        assertClientLibraryAccess(input.canReadLibrary);
        return this.transport.call("exploreLayout", input, assertCurrent);
    }
    async exploreOverview(opts, assertCurrent) {
        assertClientLibraryAccess(opts?.canReadLibrary);
        return this.transport.call("exploreOverview", opts ?? {}, assertCurrent);
    }
    async exploreExpand(opts, assertCurrent) {
        assertClientLibraryAccess(opts.canReadLibrary);
        return this.transport.call("exploreExpand", opts, assertCurrent);
    }
    async exploreEdgeSummary(opts, assertCurrent) {
        assertClientLibraryAccess(opts.canReadLibrary);
        return this.transport.call("exploreEdgeSummary", opts, assertCurrent);
    }
    async listReadableTargets(opts, assertCurrent) {
        assertClientLibraryAccess(opts?.canReadLibrary);
        return this.transport.call("listReadableTargets", opts ?? {}, assertCurrent);
    }
    async exploreSnippets(input, assertCurrent) {
        assertClientLibraryAccess(input.canReadLibrary);
        return this.transport.call("exploreSnippets", input, assertCurrent);
    }
    async checkAnchorTarget(input, assertCurrent) {
        assertClientLibraryAccess(input.canReadLibrary);
        return this.transport.call("checkAnchorTarget", input, assertCurrent);
    }
    dispose() {
        return this.transport.dispose();
    }
}
//# sourceMappingURL=client.js.map