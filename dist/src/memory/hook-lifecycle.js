const DISPOSED_MESSAGE_RE = /\bdisposed\b/i;
/** True only for errors that mean "this object was torn down". */
export function isDisposedError(err) {
    return err instanceof Error && DISPOSED_MESSAGE_RE.test(err.message);
}
//# sourceMappingURL=hook-lifecycle.js.map