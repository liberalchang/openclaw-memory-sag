/** Error code/message thrown synchronously in workers when authority is revoked. */
export declare const AUTHORITY_REVOKED = "AUTHORITY_REVOKED";
export declare const SAB_SIGNAL_BYTES = 8;
export declare const SAB_INDEX_STATUS = 0;
export declare const SAB_INDEX_VERDICT = 1;
export declare const SAB_STATUS_PENDING = 0;
export declare const SAB_STATUS_READY = 1;
export declare const SAB_VERDICT_PENDING = 0;
export declare const SAB_VERDICT_ALLOWED = 1;
export declare const SAB_VERDICT_REVOKED = 2;
export declare const DEFAULT_AUTHORITY_WAIT_MS = 120000;
/** Error raised in workers when cross-thread authority verification rejects or times out. */
export declare class AuthorityRevokedError extends Error {
    readonly code = "AUTHORITY_REVOKED";
    constructor(message?: string);
}
export type WorkerRpcErrorPayload = {
    message: string;
    name?: string;
    code?: string;
};
/** Messages sent from the Gateway main thread to a worker thread. */
export type HostMessage = {
    type: "rpc";
    id: string;
    method: string;
    params: unknown;
} | {
    type: "shutdown";
};
/** Messages sent from a worker thread back to the Gateway main thread. */
export type WorkerMessage = {
    type: "ready";
} | {
    type: "rpc-result";
    id: string;
    ok: true;
    result: unknown;
} | {
    type: "rpc-result";
    id: string;
    ok: false;
    error: WorkerRpcErrorPayload;
} | {
    type: "assert";
    id: string;
    requestId?: string;
} | {
    type: "changed";
    storeKey?: string;
    scope?: string;
    reason?: string;
    payload?: unknown;
};
/**
 * Worker-side synchronous authority verification using an 8-byte `SharedArrayBuffer`.
 * Clears the signal buffer, posts an `assert` notification via `postAssert()`, blocks via
 * `Atomics.wait`, and throws `AUTHORITY_REVOKED` unless the main thread confirms validity.
 */
export declare function assertAuthorityViaSharedBuffer(signal: Int32Array, postAssert: () => void, timeoutMs?: number): void;
/**
 * Main-thread companion to `assertAuthorityViaSharedBuffer`: writes the verification
 * verdict (`1 = allowed`, `2 = revoked`), marks status ready (`1`), and wakes the worker.
 */
export declare function resolveAuthoritySharedBuffer(signal: Int32Array, allowed: boolean): void;
//# sourceMappingURL=protocol.d.ts.map