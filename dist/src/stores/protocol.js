/** Error code/message thrown synchronously in workers when authority is revoked. */
export const AUTHORITY_REVOKED = "AUTHORITY_REVOKED";
export const SAB_SIGNAL_BYTES = 8;
export const SAB_INDEX_STATUS = 0;
export const SAB_INDEX_VERDICT = 1;
export const SAB_STATUS_PENDING = 0;
export const SAB_STATUS_READY = 1;
export const SAB_VERDICT_PENDING = 0;
export const SAB_VERDICT_ALLOWED = 1;
export const SAB_VERDICT_REVOKED = 2;
export const DEFAULT_AUTHORITY_WAIT_MS = 120_000;
/** Error raised in workers when cross-thread authority verification rejects or times out. */
export class AuthorityRevokedError extends Error {
    code = AUTHORITY_REVOKED;
    constructor(message = AUTHORITY_REVOKED) {
        super(message);
        this.name = "AuthorityRevokedError";
    }
}
/**
 * Worker-side synchronous authority verification using an 8-byte `SharedArrayBuffer`.
 * Clears the signal buffer, posts an `assert` notification via `postAssert()`, blocks via
 * `Atomics.wait`, and throws `AUTHORITY_REVOKED` unless the main thread confirms validity.
 */
export function assertAuthorityViaSharedBuffer(signal, postAssert, timeoutMs = DEFAULT_AUTHORITY_WAIT_MS) {
    if (!(signal.buffer instanceof SharedArrayBuffer) || signal.length < 2) {
        throw new TypeError("Authority signal must be an Int32Array backed by at least 8 bytes of SharedArrayBuffer.");
    }
    Atomics.store(signal, SAB_INDEX_VERDICT, SAB_VERDICT_PENDING);
    Atomics.store(signal, SAB_INDEX_STATUS, SAB_STATUS_PENDING);
    postAssert();
    const deadline = Date.now() + Math.max(1, timeoutMs);
    while (Atomics.load(signal, SAB_INDEX_STATUS) === SAB_STATUS_PENDING) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
            throw new AuthorityRevokedError(`${AUTHORITY_REVOKED}: authority verification timed out.`);
        }
        const waitResult = Atomics.wait(signal, SAB_INDEX_STATUS, SAB_STATUS_PENDING, remaining);
        if (waitResult === "timed-out") {
            throw new AuthorityRevokedError(`${AUTHORITY_REVOKED}: authority verification timed out.`);
        }
    }
    const verdict = Atomics.load(signal, SAB_INDEX_VERDICT);
    if (verdict !== SAB_VERDICT_ALLOWED) {
        throw new AuthorityRevokedError(AUTHORITY_REVOKED);
    }
}
/**
 * Main-thread companion to `assertAuthorityViaSharedBuffer`: writes the verification
 * verdict (`1 = allowed`, `2 = revoked`), marks status ready (`1`), and wakes the worker.
 */
export function resolveAuthoritySharedBuffer(signal, allowed) {
    Atomics.store(signal, SAB_INDEX_VERDICT, allowed ? SAB_VERDICT_ALLOWED : SAB_VERDICT_REVOKED);
    Atomics.store(signal, SAB_INDEX_STATUS, SAB_STATUS_READY);
    Atomics.notify(signal, SAB_INDEX_STATUS);
}
//# sourceMappingURL=protocol.js.map