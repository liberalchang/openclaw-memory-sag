export type StoreChangedEvent = {
    type: string;
    storeKey?: string;
    scope?: string;
    reason?: string;
    payload?: unknown;
};
/** Structural interface implemented by Task 5's `StorageClient` (or test stubs). */
export interface StoreClientLike {
    dispose(): Promise<void> | void;
    onChanged?(listener: (event: StoreChangedEvent) => void): () => void;
    [key: string]: unknown;
}
export type StoreRuntimeOptions = {
    storeKey: string;
    vaultId: string;
    storeDir: string;
    stateDbPath: string;
    vaultDir: string;
    client?: StoreClientLike;
};
/** Run `fn` with `assertCurrent` bound in `AsyncLocalStorage` for downstream SAB worker callbacks. */
export declare function runWithAuthoritySnapshot<T>(assertCurrent: (() => void) | undefined, fn: () => T): T;
/**
 * Capture the caller's `AsyncLocalStorage.snapshot()` and authority assertion so a worker
 * thread's `SharedArrayBuffer` `assert` check runs inside the original caller context.
 */
export declare function captureWorkerAuthorityHandler(explicitAssert?: () => void): (signal: Int32Array) => void;
/**
 * Main-thread `SharedArrayBuffer` bridge pairing per-request `AsyncLocalStorage.snapshot()`
 * authority checks with a worker thread's synchronous `Atomics.wait` signal.
 */
export declare class WorkerAuthorityBridge {
    readonly sab: SharedArrayBuffer;
    readonly signal: Int32Array<SharedArrayBuffer>;
    private handlers;
    /** Register a caller-context-bound assertion callback for an in-flight worker request. */
    register(requestId: string, assertCurrent?: () => void): () => void;
    /** Resolve a worker's `assert` request fail-closed unless registered and still valid. */
    handleAssert(requestId?: string): void;
}
/**
 * Per-Store serialized execution queue and lifecycle container shared across all Agents
 * assigned to the same physical Store.
 */
export declare class StoreRuntime {
    readonly storeKey: string;
    readonly vaultId: string;
    readonly storeDir: string;
    readonly stateDbPath: string;
    readonly vaultDir: string;
    private _client;
    private clientChangedUnsub;
    private changeListeners;
    private tail;
    private fenced;
    private disposed;
    constructor(options: StoreRuntimeOptions);
    get client(): StoreClientLike | undefined;
    get isFenced(): boolean;
    get isDisposed(): boolean;
    /** Attach or replace the backing Vault `StorageClient` implementation. */
    attachClient(client: StoreClientLike): void;
    /** Subscribe to change notifications emitted by this Store runtime. */
    onChanged(listener: (event: StoreChangedEvent) => void): () => void;
    /** Fence new operations prior to draining during a Store cutover. */
    fence(): void;
    /** Lift a cutover fence when the Store remains active post-cutover. */
    unfence(): void;
    /**
     * Enqueue an operation on this Store's single serialized FIFO queue, preserving the caller's
     * `AsyncLocalStorage` context across async queue hops.
     */
    enqueue<T>(fn: () => Promise<T> | T, options?: {
        assertCurrent?: () => void;
        allowDuringFence?: boolean;
    }): Promise<T>;
    /** Wait until all operations currently queued in this Store runtime settle. */
    drain(): Promise<void>;
    /** Drain pending tasks and dispose the backing client cleanly. */
    dispose(): Promise<void>;
}
//# sourceMappingURL=runtime.d.ts.map