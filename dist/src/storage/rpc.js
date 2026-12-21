import { randomUUID } from "node:crypto";
import { getResourceProfile } from "../host-compat/openclaw-sdk.js";
import { resolvePluginWorkerSdkUrls, spawnTrackedWorker } from "../host-compat/worker.js";
import { AuthorityRevokedError } from "../stores/protocol.js";
import { WorkerAuthorityBridge } from "../stores/runtime.js";
const DEFAULT_LEAN_IDLE_TIMEOUT_MS = 60_000;
const SHUTDOWN_GRACE_MS = 2000;
/** Strip non-cloneable callback functions before posting `VaultAccess` to a worker thread. */
export function serializeVaultAccess(access) {
    return {
        agentId: access.agentId,
        scope: access.scope,
        readOnly: access.readOnly ?? false,
        ...(access.grant !== undefined ? { grant: access.grant } : {}),
        ...(access.fromConversation !== undefined ? { fromConversation: access.fromConversation } : {}),
        ...(access.sessionId !== undefined ? { sessionId: access.sessionId } : {}),
        ...(access.sessionKey !== undefined ? { sessionKey: access.sessionKey } : {}),
        storeKey: access.storeKey,
        canReadLibrary: access.canReadLibrary,
        ...(access.activity !== undefined ? { activity: access.activity } : {}),
    };
}
/** Rehydrate a worker-side `VaultAccess` bound to a synchronous `SharedArrayBuffer` assertion. */
export function hydrateWorkerAccess(raw, assertCurrent) {
    return {
        ...raw,
        assertCurrent,
    };
}
/**
 * Shared main-thread RPC + `SharedArrayBuffer` authority + `ref()`/`unref()` + idle-timeout
 * transport used by `StorageClient` and `LibraryClient`.
 */
export class WorkerRpcTransport {
    name;
    workerEntry;
    buildWorkerData;
    idleTimeoutMs;
    sdkUrls;
    bridge = new WorkerAuthorityBridge();
    worker = null;
    pending = new Map();
    changeListeners = new Set();
    idleTimer = null;
    shuttingDownWorker = null;
    disposed = false;
    constructor(options) {
        this.name = options.name;
        this.workerEntry = options.workerEntry;
        this.buildWorkerData = options.buildWorkerData;
        this.idleTimeoutMs =
            options.idleTimeoutMs ??
                (getResourceProfile() === "lean" ? DEFAULT_LEAN_IDLE_TIMEOUT_MS : undefined);
        this.sdkUrls = options.sdkUrls ?? resolvePluginWorkerSdkUrls(import.meta.url);
    }
    /** Subscribe to worker `changed` notifications. */
    onChanged(listener) {
        this.changeListeners.add(listener);
        this.clearIdleTimer();
        return () => {
            this.changeListeners.delete(listener);
            this.scheduleIdleCheck();
        };
    }
    clearIdleTimer() {
        if (this.idleTimer) {
            clearTimeout(this.idleTimer);
            this.idleTimer = null;
        }
    }
    scheduleIdleCheck() {
        this.clearIdleTimer();
        if (!this.worker || this.pending.size > 0 || this.changeListeners.size > 0 || this.disposed) {
            return;
        }
        this.worker.unref();
        if (this.idleTimeoutMs !== undefined && this.idleTimeoutMs > 0) {
            this.idleTimer = setTimeout(() => {
                if (this.pending.size === 0 &&
                    this.changeListeners.size === 0 &&
                    this.worker &&
                    !this.disposed) {
                    void this.stopWorker();
                }
            }, this.idleTimeoutMs);
            this.idleTimer.unref?.();
        }
    }
    rejectAllPending(err) {
        for (const entry of this.pending.values()) {
            entry.reject(err);
        }
        this.pending.clear();
    }
    reconstructError(payload) {
        if (payload.code === "AUTHORITY_REVOKED" || payload.name === "AuthorityRevokedError") {
            return new AuthorityRevokedError(payload.message);
        }
        const err = new Error(payload.message);
        if (payload.name) {
            err.name = payload.name;
        }
        if (payload.code) {
            err.code = payload.code;
        }
        return err;
    }
    ensureWorker() {
        if (this.disposed) {
            throw new Error(`${this.name} has been disposed.`);
        }
        if (this.worker) {
            return this.worker;
        }
        const worker = spawnTrackedWorker(this.workerEntry, this.buildWorkerData(this.bridge.sab, this.sdkUrls));
        worker.on("message", (msg) => {
            if (msg.type === "assert") {
                this.bridge.handleAssert(msg.requestId);
                return;
            }
            if (msg.type === "changed") {
                const event = {
                    type: "changed",
                    ...(msg.storeKey !== undefined ? { storeKey: msg.storeKey } : {}),
                    ...(msg.scope !== undefined ? { scope: msg.scope } : {}),
                    ...(msg.reason !== undefined ? { reason: msg.reason } : {}),
                    ...(msg.payload !== undefined ? { payload: msg.payload } : {}),
                };
                for (const listener of this.changeListeners) {
                    try {
                        listener(event);
                    }
                    catch {
                        // Worker `message` handlers run on the main thread event loop: letting a
                        // change listener throw here would surface as an uncaught exception and
                        // terminate the gateway. Upper layers log delivery failures.
                    }
                }
                return;
            }
            if (msg.type === "rpc-result") {
                const entry = this.pending.get(msg.id);
                if (!entry) {
                    return;
                }
                this.pending.delete(msg.id);
                if (msg.ok) {
                    entry.resolve(msg.result);
                }
                else {
                    entry.reject(this.reconstructError(msg.error));
                }
                this.scheduleIdleCheck();
            }
        });
        worker.on("error", (err) => {
            if (this.worker === worker) {
                this.worker = null;
            }
            this.clearIdleTimer();
            this.rejectAllPending(err instanceof Error ? err : new Error(String(err)));
        });
        worker.on("exit", (code) => {
            if (this.worker === worker) {
                this.worker = null;
            }
            this.clearIdleTimer();
            if (this.pending.size > 0) {
                this.rejectAllPending(new Error(`${this.name} worker exited unexpectedly with code ${code}.`));
            }
        });
        worker.unref();
        this.worker = worker;
        return worker;
    }
    async stopWorker(keepEventLoopAlive = false) {
        if (this.shuttingDownWorker) {
            return this.shuttingDownWorker;
        }
        const active = this.worker;
        if (!active) {
            return;
        }
        this.clearIdleTimer();
        this.worker = null;
        if (keepEventLoopAlive) {
            active.ref();
        }
        this.shuttingDownWorker = new Promise((resolve) => {
            let settled = false;
            const done = () => {
                if (!settled) {
                    settled = true;
                    clearTimeout(forceTimer);
                    resolve();
                }
            };
            const forceTimer = setTimeout(() => {
                void active.terminate().finally(done);
            }, SHUTDOWN_GRACE_MS);
            forceTimer.unref?.();
            active.once("exit", done);
            try {
                active.postMessage({ type: "shutdown" });
            }
            catch {
                void active.terminate().finally(done);
            }
        }).finally(() => {
            this.shuttingDownWorker = null;
        });
        return this.shuttingDownWorker;
    }
    /** Invoke a worker RPC method with optional `SharedArrayBuffer` authority checking. */
    async call(method, params, assertCurrent) {
        assertCurrent?.();
        if (this.shuttingDownWorker) {
            await this.shuttingDownWorker;
        }
        const worker = this.ensureWorker();
        const id = randomUUID();
        const unregister = this.bridge.register(id, assertCurrent);
        this.clearIdleTimer();
        worker.ref();
        try {
            return await new Promise((resolve, reject) => {
                this.pending.set(id, {
                    resolve: resolve,
                    reject,
                });
                try {
                    worker.postMessage({ type: "rpc", id, method, params });
                }
                catch (err) {
                    this.pending.delete(id);
                    this.scheduleIdleCheck();
                    reject(err instanceof Error ? err : new Error(String(err)));
                }
            });
        }
        finally {
            unregister();
        }
    }
    /** Gracefully stop the worker thread and wait for SQLite/watcher handles to release. */
    async dispose() {
        this.disposed = true;
        this.changeListeners.clear();
        this.rejectAllPending(new Error(`${this.name} disposed.`));
        await this.stopWorker(true);
    }
}
//# sourceMappingURL=rpc.js.map