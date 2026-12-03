import type { VaultAccess } from "../access.js";
import { type StoreChangedEvent } from "../stores/runtime.js";
import type { VaultStorageAccess } from "../vault/storage.js";
/** Plain-data `VaultAccess` projection safe to pass across `worker_threads` `postMessage`. */
export type SerializableVaultAccess = Omit<VaultStorageAccess, "assertCurrent" | "readOnly"> & {
    readOnly: boolean;
};
/** Strip non-cloneable callback functions before posting `VaultAccess` to a worker thread. */
export declare function serializeVaultAccess(access: VaultStorageAccess): SerializableVaultAccess;
/** Rehydrate a worker-side `VaultAccess` bound to a synchronous `SharedArrayBuffer` assertion. */
export declare function hydrateWorkerAccess(raw: SerializableVaultAccess, assertCurrent: () => void): VaultAccess;
export type WorkerRpcTransportOptions = {
    name: string;
    workerEntry: string;
    buildWorkerData: (sab: SharedArrayBuffer, sdkUrls: Record<string, string>) => unknown;
    idleTimeoutMs?: number;
    sdkUrls?: Record<string, string>;
};
/**
 * Shared main-thread RPC + `SharedArrayBuffer` authority + `ref()`/`unref()` + idle-timeout
 * transport used by `StorageClient` and `LibraryClient`.
 */
export declare class WorkerRpcTransport {
    private readonly name;
    private readonly workerEntry;
    private readonly buildWorkerData;
    private readonly idleTimeoutMs;
    private readonly sdkUrls;
    private readonly bridge;
    private worker;
    private pending;
    private changeListeners;
    private idleTimer;
    private shuttingDownWorker;
    private disposed;
    constructor(options: WorkerRpcTransportOptions);
    /** Subscribe to worker `changed` notifications. */
    onChanged(listener: (event: StoreChangedEvent) => void): () => void;
    private clearIdleTimer;
    private scheduleIdleCheck;
    private rejectAllPending;
    private reconstructError;
    private ensureWorker;
    private stopWorker;
    /** Invoke a worker RPC method with optional `SharedArrayBuffer` authority checking. */
    call<T>(method: string, params?: unknown, assertCurrent?: () => void): Promise<T>;
    /** Gracefully stop the worker thread and wait for SQLite/watcher handles to release. */
    dispose(): Promise<void>;
}
//# sourceMappingURL=rpc.d.ts.map