import { randomUUID } from "node:crypto";
import { getResourceProfile } from "../host-compat/openclaw-sdk.js";
import { resolvePluginWorkerSdkUrls, spawnTrackedWorker } from "../host-compat/worker.js";
const DEFAULT_LEAN_IDLE_TIMEOUT_MS = 60_000;
const SHUTDOWN_GRACE_MS = 2000;
const REGISTRY_WORKER_ENTRY = "./dist/src/registry/worker.js";
/**
 * Main-thread RPC client for the dedicated `Registry Worker`.
 * Manages lazy worker spawn, `ref()`/`unref()` lifecycle, and idle termination.
 */
export class RegistryClient {
    stateDir;
    idleTimeoutMs;
    sdkUrls;
    worker = null;
    pending = new Map();
    idleTimer = null;
    shuttingDownWorker = null;
    disposed = false;
    constructor(options) {
        this.stateDir = options.stateDir;
        this.idleTimeoutMs =
            options.idleTimeoutMs ??
                (getResourceProfile() === "lean" ? DEFAULT_LEAN_IDLE_TIMEOUT_MS : undefined);
        this.sdkUrls = options.sdkUrls ?? resolvePluginWorkerSdkUrls(import.meta.url);
    }
    clearIdleTimer() {
        if (this.idleTimer) {
            clearTimeout(this.idleTimer);
            this.idleTimer = null;
        }
    }
    scheduleIdleCheck() {
        this.clearIdleTimer();
        if (!this.worker || this.pending.size > 0 || this.disposed) {
            return;
        }
        this.worker.unref();
        if (this.idleTimeoutMs !== undefined && this.idleTimeoutMs > 0) {
            this.idleTimer = setTimeout(() => {
                if (this.pending.size === 0 && this.worker && !this.disposed) {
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
    ensureWorker() {
        if (this.disposed) {
            throw new Error("RegistryClient has been disposed.");
        }
        if (this.worker) {
            return this.worker;
        }
        const worker = spawnTrackedWorker(REGISTRY_WORKER_ENTRY, {
            stateDir: this.stateDir,
            sdkUrls: this.sdkUrls,
        });
        worker.on("message", (msg) => {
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
                    const err = new Error(msg.error.message);
                    if (msg.error.name) {
                        err.name = msg.error.name;
                    }
                    entry.reject(err);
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
                this.rejectAllPending(new Error(`Registry worker exited unexpectedly with code ${code}.`));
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
    async call(method, params) {
        if (this.shuttingDownWorker) {
            await this.shuttingDownWorker;
        }
        const worker = this.ensureWorker();
        const id = randomUUID();
        this.clearIdleTimer();
        worker.ref();
        return new Promise((resolve, reject) => {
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
    /** Inspect registry status without creating any Store on disk. */
    inspectStatus(opts) {
        return this.call("inspectStatus", opts);
    }
    /** Capture a read-only registry snapshot without creating any Store on disk. */
    snapshot(opts) {
        return this.call("snapshot", opts);
    }
    /** Lazily allocate or look up a physical Store for `agentId` + `storeKey`. */
    ensureStore(agentId, storeKey, opts) {
        return this.call("ensureStore", { agentId, storeKey, opts });
    }
    /** List provisioned stores. */
    listStores(opts) {
        return this.call("listStores", opts);
    }
    /** Create or update an external conversation elevation grant. */
    setGrant(input) {
        return this.call("setGrant", input);
    }
    /** Remove an existing conversation grant by `sessionKey`. */
    removeGrant(sessionKey) {
        return this.call("removeGrant", { sessionKey });
    }
    /** List all conversation grants. */
    listGrants() {
        return this.call("listGrants");
    }
    /** Look up a conversation grant by `sessionKey`. */
    grantFor(sessionKey) {
        return this.call("grantFor", { sessionKey });
    }
    /** Record a fenced cutover transaction in `registry.sqlite`. */
    beginCutover(input) {
        return this.call("beginCutover", input);
    }
    /** Apply a fenced cutover and retire unused stores. */
    finishCutover(cutoverId, opts) {
        return this.call("finishCutover", { cutoverId, opts });
    }
    /** Abort an in-progress cutover without applying target mappings. */
    abortCutover(cutoverId, reason) {
        return this.call("abortCutover", { cutoverId, reason });
    }
    /** Dispose the Registry worker and wait for SQLite file locks to release. */
    async dispose() {
        this.disposed = true;
        this.rejectAllPending(new Error("RegistryClient disposed."));
        await this.stopWorker(true);
    }
}
//# sourceMappingURL=client.js.map