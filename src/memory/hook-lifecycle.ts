/**
 * Tiny lifecycle bridge shared by the `before_prompt_build` hooks and the
 * service lifecycle controller.
 *
 * The host may keep invoking hooks registered by a plugin generation that has
 * already been stopped or retired (hot reload). This module stays
 * dependency-free so both hook modules and `service.ts` can use it without
 * import cycles.
 */
export type LifecyclePhase =
  | "registered"
  | "starting"
  | "running"
  | "stopping"
  | "stopped"
  | "disposing"
  | "disposed";

export type HookLifecycle = {
  /** True once the plugin registration has entered permanent retirement. */
  disposed: boolean;
  /** Optional detailed phase from the unified service lifecycle controller. */
  phase?: LifecyclePhase;
  /** Optional unified admission check shared with tools, provider, and session actions. */
  canServe?: () => boolean;
  /** Optional monotonic runtime epoch incremented on each stop -> start rebuild. */
  getRuntimeEpoch?: () => number;
  /** Optional diagnostic callback when a hook stands down due to lifecycle state. */
  onStandDown?: (entrypoint: string, reason: "disposed" | "temporarily_unavailable") => void;
  /** Optional in-flight operation tracker so stop/dispose drains active hook work. */
  runOperation?: <T>(entrypoint: string, fn: () => Promise<T>) => Promise<T>;
};

const DISPOSED_MESSAGE_RE = /\bdisposed\b/i;

/** True only for errors that mean "this object was torn down". */
export function isDisposedError(err: unknown): boolean {
  return err instanceof Error && DISPOSED_MESSAGE_RE.test(err.message);
}

/**
 * Evaluate whether a hook may execute under the shared lifecycle contract.
 * Keeps full compatibility with lightweight `{ disposed: boolean }` callers.
 */
export function checkHookLifecycle(
  life?: HookLifecycle,
): { active: true } | { active: false; reason: "disposed" | "temporarily_unavailable" } {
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
