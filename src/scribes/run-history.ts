/** Projections of a scribe's run history and last result into locale-aware text. */
import { t } from "../control-ui/i18n/index.js";
import type { ScribeQueueEntry, ScribeSkipReason } from "./scheduler.js";
import { statusFromText, type ScribeRun, type ScribeSnapshot } from "./state.js";

/** A run that errored, was skipped because it could not complete, or reported a business failure. */
export const runFailed = (run: ScribeRun) =>
  run.status === "error" ||
  run.completionStatus === "failed" ||
  (run.summary ? statusFromText(run.summary)?.state === "failed" : false);

// Count copy with one and other forms under `key`.
export const plural = (key: string, n: number) =>
  t(`${key}.${n === 1 ? "one" : "other"}`, { count: n.toLocaleString() });

// "3 recent runs, all succeeded" / "1 of 3 recent runs failed" from run history.
export function runsSummary(runs: ScribeRun[]) {
  if (!runs.length) {
    return "";
  }
  const failed = runs.filter(runFailed).length,
    skipped = runs.filter((run) => run.status === "skipped" && !runFailed(run)).length;
  if (failed) {
    return t(
      runs.length === 1 ? "sag.scribes.runs.failedOne" : "sag.scribes.runs.failed",
      { count: String(failed), total: runs.length.toLocaleString() },
    );
  }
  return skipped
    ? t(
        runs.length === 1 ? "sag.scribes.runs.skippedOne" : "sag.scribes.runs.skipped",
        { count: String(skipped), total: runs.length.toLocaleString() },
      )
    : plural("sag.scribes.runs.succeeded", runs.length);
}

/** The one-line result the detail shows, or the reported summary when saves cannot be counted. */
export function resultSummary(snapshot: ScribeSnapshot) {
  const { result, savedRecords } = snapshot;
  if (result?.state !== "done" && result?.state !== "on") {
    return result?.summary ?? "";
  }
  if (!savedRecords) {
    return t("sag.scribes.savesUnknown");
  }
  if (!savedRecords.count) {
    return t("sag.scribes.noSaves");
  }
  const key = savedRecords.morePossible ? "atLeastSaved" : "saved";
  return plural(`sag.scribes.${key}.${savedRecords.kind}`, savedRecords.count);
}

/** The page's words for why the scheduler skipped a request. */
export function queueSkipReasonText(reason: ScribeSkipReason | undefined): string {
  if (!reason) {
    return "";
  }
  switch (reason.kind) {
    case "startup-grace":
      return t("sag.scribes.queue.skipStartupGrace", {
        seconds: String(Math.round(reason.graceMs / 1000)),
      });
    case "other-scribe-running":
      return t("sag.scribes.queue.skipOtherRunning", { scribe: reason.scribeId });
    case "same-scribe-running":
      return t("sag.scribes.queue.skipSameRunning");
    case "same-scribe-queued":
      return t("sag.scribes.queue.skipSameQueued");
  }
}

/** One scheduler-history line: running, queued, skipped or a dispatch failure. */
export function queueEntryText(entry: ScribeQueueEntry): string {
  const degraded = entry.degraded
    ? entry.degraded.kind === "idle-only-chat-fallback"
      ? t("sag.scribes.queue.idleOnlyFallback")
      : t("sag.scribes.queue.idleOnlyBlocked", { reason: entry.degraded.hostReason })
    : "";
  switch (entry.state) {
    case "running":
      return degraded
        ? `${t("sag.scribes.queue.startedText")} ${degraded}`
        : t("sag.scribes.queue.startedText");
    case "queued":
      return t("sag.scribes.queue.queuedText", { scribe: entry.queuedBehind ?? "" });
    case "skipped":
      return t("sag.scribes.queue.skippedText", {
        reason: queueSkipReasonText(entry.skipReason),
      });
    case "failed": {
      const failed = t("sag.scribes.queue.failedText", { error: entry.error ?? "" });
      return degraded ? `${failed} ${degraded}` : failed;
    }
    default:
      return "";
  }
}

/** The scheduler entries worth showing above the Gateway's run history. */
export const visibleQueueEntries = (entries: readonly ScribeQueueEntry[]) =>
  entries.filter((entry) => entry.state !== "succeeded").slice(0, 5);

// Keep diagnostic failure details in the run's own view.
export function runText(run: ScribeRun) {
  if (run.status === "skipped") {
    return t("sag.scribes.runs.skippedRun");
  }
  // A scribe run's summary is its final reply; its status line holds the one-sentence summary.
  return run.summary
    ? t("sag.scribes.reported", {
        summary: statusFromText(run.summary)?.summary || run.summary,
      })
    : t("sag.scribes.runs.finished");
}
