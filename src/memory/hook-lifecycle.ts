/**
 * Tiny lifecycle bridge shared by the `before_prompt_build` hooks.
 *
 * The host may keep invoking hooks registered by a plugin generation that has
 * already been stopped (hot reload). This module stays dependency-free so both
 * hook modules and `service.ts` can use it without import cycles.
 */
export type HookLifecycle = { disposed: boolean };

const DISPOSED_MESSAGE_RE = /\bdisposed\b/i;

/** True only for errors that mean "this object was torn down". */
export function isDisposedError(err: unknown): boolean {
  return err instanceof Error && DISPOSED_MESSAGE_RE.test(err.message);
}
