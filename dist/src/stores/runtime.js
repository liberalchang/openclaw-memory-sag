import { AsyncLocalStorage } from "node:async_hooks";
import { resolveAuthoritySharedBuffer, SAB_SIGNAL_BYTES } from "./protocol.js";
const authorityAssertStorage = new AsyncLocalStorage();
/** Run `fn` with `assertCurrent` bound in `AsyncLocalStorage` for downstream SAB worker callbacks. */
export function runWithAuthoritySnapshot(assertCurrent, fn) {
    if (!assertCurrent) {
        return fn();
    }
    return authorityAssertStorage.run(assertCurrent, fn);
}
/**
 * Capture the caller's `AsyncLocalStorage.snapshot()` and authority assertion so a worker
 * thread's `SharedArrayBuffer` `assert` check runs inside the original caller context.
 */
export function captureWorkerAuthorityHandler(explicitAssert) {
    const snapshot = AsyncLocalStorage.snapshot();
    const ambientAssert = authorityAssertStorage.getStore();
    return (signal) => {
        let allowed = false;
        try {
            snapshot(() => {
                ambientAssert?.();
                explicitAssert?.();
            });
            allowed = true;
        }
        catch {
            allowed = false;
        }
        resolveAuthoritySharedBuffer(signal, allowed);
    };
}
/**
 * Main-thread `SharedArrayBuffer` bridge pairing per-request `AsyncLocalStorage.snapshot()`
 * authority checks with a worker thread's synchronous `Atomics.wait` signal.
 */
export class WorkerAuthorityBridge {
    sab = new SharedArrayBuffer(SAB_SIGNAL_BYTES);
    signal = new Int32Array(this.sab);
    handlers = new Map();
    /** Register a caller-context-bound assertion callback for an in-flight worker request. */
    register(requestId, assertCurrent) {
        const handler = captureWorkerAuthorityHandler(assertCurrent);
        this.handlers.set(requestId, handler);
        return () => {
            this.handlers.delete(requestId);
        };
    }
    /** Resolve a worker's `assert` request fail-closed unless registered and still valid. */
    handleAssert(requestId) {
        const handler = requestId ? this.handlers.get(requestId) : undefined;
        if (!handler) {
            resolveAuthoritySharedBuffer(this.signal, false);
            return;
        }
        handler(this.signal);
    }
}
/**
 * Per-Store serialized execution queue and lifecycle container shared across all Agents
 * assigned to the same physical Store.
 */
export class StoreRuntime {
    storeKey;
    vaultId;
    storeDir;
    stateDbPath;
    vaultDir;
    _client;
    clientChangedUnsub;
    changeListeners = new Set();
    tail = Promise.resolve();
    fenced = false;
    disposed = false;
    constructor(options) {
        this.storeKey = options.storeKey;
        this.vaultId = options.vaultId;
        this.storeDir = options.storeDir;
        this.stateDbPath = options.stateDbPath;
        this.vaultDir = options.vaultDir;
        if (options.client) {
            this.attachClient(options.client);
        }
    }
    get client() {
        return this._client;
    }
    get isFenced() {
        return this.fenced;
    }
    get isDisposed() {
        return this.disposed;
    }
    /** Attach or replace the backing Vault `StorageClient` implementation. */
    attachClient(client) {
        this.clientChangedUnsub?.();
        this.clientChangedUnsub = undefined;
        this._client = client;
        if (typeof client.onChanged === "function") {
            this.clientChangedUnsub = client.onChanged((event) => {
                for (const listener of this.changeListeners) {
                    listener({ ...event, storeKey: event.storeKey ?? this.storeKey });
                }
            });
        }
    }
    /** Subscribe to change notifications emitted by this Store runtime. */
    onChanged(listener) {
        this.changeListeners.add(listener);
        return () => {
            this.changeListeners.delete(listener);
        };
    }
    /** Fence new operations prior to draining during a Store cutover. */
    fence() {
        this.fenced = true;
    }
    /** Lift a cutover fence when the Store remains active post-cutover. */
    unfence() {
        if (!this.disposed) {
            this.fenced = false;
        }
    }
    /**
     * Enqueue an operation on this Store's single serialized FIFO queue, preserving the caller's
     * `AsyncLocalStorage` context across async queue hops.
     */
    enqueue(fn, options) {
        if (this.disposed) {
            return Promise.reject(new Error(`StoreRuntime "${this.storeKey}" has been disposed.`));
        }
        if (this.fenced && !options?.allowDuringFence) {
            return Promise.reject(new Error(`StoreRuntime "${this.storeKey}" is fenced for cutover.`));
        }
        const callerSnapshot = AsyncLocalStorage.snapshot();
        const runTask = async () => {
            if (this.disposed) {
                throw new Error(`StoreRuntime "${this.storeKey}" has been disposed.`);
            }
            return callerSnapshot(() => runWithAuthoritySnapshot(options?.assertCurrent, () => fn()));
        };
        const next = this.tail.then(runTask, runTask);
        this.tail = next.then(() => undefined, () => undefined);
        return next;
    }
    /** Wait until all operations currently queued in this Store runtime settle. */
    async drain() {
        await this.tail;
    }
    /** Drain pending tasks and dispose the backing client cleanly. */
    async dispose() {
        if (this.disposed) {
            return;
        }
        this.fenced = true;
        await this.drain();
        this.disposed = true;
        this.clientChangedUnsub?.();
        this.clientChangedUnsub = undefined;
        this.changeListeners.clear();
        if (this._client) {
            await this._client.dispose();
        }
    }
}
//# sourceMappingURL=runtime.js.map