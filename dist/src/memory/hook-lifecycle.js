const DISPOSED_MESSAGE_RE = /\bdisposed\b/i;
/** True only for errors that mean "this object was torn down". */
export function isDisposedError(err) {
    return err instanceof Error && DISPOSED_MESSAGE_RE.test(err.message);
}
/**
 * Evaluate whether a hook may execute under the shared lifecycle contract.
 * Keeps full compatibility with lightweight `{ disposed: boolean }` callers.
 */
export function checkHookLifecycle(life) {
    if (!life) {
        return { active: true };
    }
    if (life.disposed === true || life.phase === "disposing" || life.phase === "disposed") {
        return { active: false, reason: "disposed" };
    }
    if (life.canServe && !life.canServe()) {
        return { active: false, reason: "temporarily_unavailable" };
    }
    return { active: true };
}
//# sourceMappingURL=hook-lifecycle.js.map