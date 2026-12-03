/**
 * Coalesce burst `changed` notifications into one trailing refresh per quiet period
 * (`quietMs = 750`) capped at `maxWaitMs = 3000`. Suspends refreshes while hidden/not
 * presented and replays once upon `resume()` or `visibilitychange`.
 */
export function coalesceChanges(
  refresh: () => void,
  presented: () => boolean,
  { quietMs = 750, maxWaitMs = 3000 }: { quietMs?: number; maxWaitMs?: number } = {},
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let first = 0;
  let missed = false;

  const isVisible = () => typeof document === "undefined" || !document.hidden;
  const active = () => isVisible() && presented();

  const run = () => {
    timer = undefined;
    first = 0;
    refresh();
  };

  const resume = () => {
    if (active() && missed) {
      missed = false;
      run();
    }
  };

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", resume);
  }

  return {
    active,
    changed: () => {
      if (!active()) {
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
        }
        first = 0;
        missed = true;
        return;
      }
      const now = Date.now();
      if (!first) {
        first = now;
      }
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      const delay = Math.max(0, Math.min(quietMs, first + maxWaitMs - now));
      timer = setTimeout(() => {
        if (active()) {
          run();
        } else {
          timer = undefined;
          first = 0;
          missed = true;
        }
      }, delay);
    },
    resume,
    dispose: () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", resume);
      }
    },
  };
}
