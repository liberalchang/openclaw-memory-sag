/**
 * What one scribe run saved, for the Scribes page.
 *
 * The primary projection reads the run's `session_activity` rows through the plugin's own
 * `session_activity` operation (an existing `plugins.sessionAction` RPC). A host that cannot
 * answer it (older Gateway, closed session, operator scope) leaves the count unknown; when the
 * page captured the store's record total before dispatch, the record-total difference is then
 * reported as an "at least" count instead.
 */
import type { ScribeReader } from "./state.js";
import { SCRIBE_RECORD_TOTAL_RPC, SCRIBE_RPC } from "./rpc.js";
import { isRecord } from "./util.js";

/** A saved-record count the Scribes page can show. */
export type SavedRecords = {
  count: number;
  kind: "claims" | "records";
  /** True for a lower bound (a before/after total difference), false for an exact count. */
  morePossible: boolean;
};

/** What a count needs: the run's activity session/window, and the optional fallback total. */
export type SavedRecordsInput = {
  agentId?: string;
  /** The session the run executed in; activity rows from that session belong to the run. */
  activitySessionKey?: string;
  /** The run's start and end, for sessions that carry more than one run. */
  activitySinceMs?: number;
  activityUntilMs?: number;
  /** The store's record total read just before the run was dispatched. */
  recordTotalBefore?: number;
  /** The total read when the run completed; when absent, the current total is read instead. */
  recordTotalAfter?: number;
};

/** Unwrap the Gateway's feature-action envelope; a refused action throws. */
function unwrapActionAnswer(answer: unknown): unknown {
  if (!isRecord(answer) || !("ok" in answer)) {
    return answer;
  }
  if (answer.ok === false) {
    const error = answer.error;
    const message =
      typeof error === "string"
        ? error
        : isRecord(error) && typeof error.message === "string"
          ? error.message
          : "Feature action failed";
    throw new Error(message);
  }
  return "result" in answer ? answer.result : answer.data;
}

async function invokeSessionAction(
  host: ScribeReader,
  actionId: string,
  payload: Record<string, unknown>,
): Promise<unknown> {
  const answer = await host.request(SCRIBE_RPC.pluginsSessionAction, {
    pluginId: "memory-sag",
    actionId,
    payload,
  });
  return unwrapActionAnswer(answer);
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

/** Newly created record IDs from one activity row's detail, when the row records any. */
function activitySavedIds(detail: Record<string, unknown>): string[] | undefined {
  // `savedRecordIds` excludes items that already existed (a rerun's skipped items).
  if (Array.isArray(detail.savedRecordIds)) {
    return stringList(detail.savedRecordIds);
  }
  if (Array.isArray(detail.recordIds)) {
    return stringList(detail.recordIds);
  }
  return undefined;
}

/**
 * Count the records newly saved by the write rows in a run's activity window. Rows for other
 * actions (lane checks, recalls, edits, withdrawals) are not saves. A `session_activity` row
 * without record IDs (an older plugin version) is counted as unknown for that row: the caller
 * then falls back to the record-total difference rather than claiming an exact count.
 */
export function countSavedActivity(
  activities: readonly unknown[],
  window: { sinceMs?: number; untilMs?: number } = {},
): { count: number; complete: boolean } {
  let count = 0;
  let complete = true;
  for (const row of activities) {
    if (!isRecord(row)) {
      continue;
    }
    if (window.sinceMs !== undefined || window.untilMs !== undefined) {
      const at = typeof row.createdAt === "string" ? Date.parse(row.createdAt) : Number.NaN;
      if (
        !Number.isFinite(at) ||
        (window.sinceMs !== undefined && at < window.sinceMs) ||
        (window.untilMs !== undefined && at > window.untilMs)
      ) {
        continue;
      }
    }
    const action = row.action;
    const detail = isRecord(row.detail) ? row.detail : {};
    switch (action) {
      case "remember":
      case "finishConversation": {
        const ids = activitySavedIds(detail);
        if (ids) {
          count += ids.length;
        } else {
          complete = false;
        }
        break;
      }
      case "publishBatch": {
        const ids = stringList(detail.ids);
        count += ids.length;
        break;
      }
      case "savePage":
      case "createRelationship":
        count += 1;
        break;
      default:
        break;
    }
  }
  return { count, complete };
}

/** Count one run's saves from `session_activity`; throws when the host cannot answer. */
export async function countRunSaves(
  host: ScribeReader,
  input: SavedRecordsInput & { activitySessionKey: string },
): Promise<SavedRecords | undefined> {
  const answer = await invokeSessionAction(host, "session_activity", {
    ...(input.agentId ? { agentId: input.agentId } : {}),
    sessionKey: input.activitySessionKey,
    limit: 500,
  });
  if (!isRecord(answer) || !Array.isArray(answer.activities)) {
    return undefined;
  }
  const { count, complete } = countSavedActivity(answer.activities, {
    sinceMs: input.activitySinceMs,
    untilMs: input.activityUntilMs,
  });
  if (!complete) {
    return undefined;
  }
  return { count, kind: "records", morePossible: false };
}

/** Read the store's total record count; undefined when the host cannot answer. */
export async function readRecordTotal(
  host: ScribeReader,
  agentId?: string,
): Promise<number | undefined> {
  try {
    const answer = await host.request(SCRIBE_RECORD_TOTAL_RPC, {
      ...(agentId ? { agentId } : {}),
    });
    const data = isRecord(answer) && "result" in answer ? answer.result : answer;
    return isRecord(data) && typeof data.total === "number" ? data.total : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The run's saved-record count: the exact `session_activity` projection when it answers, else
 * the record-total difference since dispatch (reported as an "at least" count).
 */
export async function resolveSavedRecords(
  host: ScribeReader,
  input: SavedRecordsInput,
): Promise<SavedRecords | undefined> {
  let exact: SavedRecords | undefined;
  if (
    input.activitySessionKey &&
    (input.activitySinceMs !== undefined || input.activityUntilMs !== undefined)
  ) {
    try {
      exact = await countRunSaves(host, {
        ...input,
        activitySessionKey: input.activitySessionKey,
      });
    } catch {
      exact = undefined;
    }
  }
  // An exact zero can mean every item was already stored, but it can also mean this run's
  // activity is unreadable through a path the row projection does not cover. With a total
  // captured before dispatch, a positive difference is the safer lower bound.
  if (exact && (exact.count > 0 || input.recordTotalBefore === undefined)) {
    return exact;
  }
  if (input.recordTotalBefore !== undefined) {
    const after = input.recordTotalAfter ?? (await readRecordTotal(host, input.agentId));
    if (after !== undefined) {
      const count = Math.max(0, after - input.recordTotalBefore);
      // Zero is not a lower bound worth "at least": it reads as no saves.
      return { count, kind: "records", morePossible: count > 0 };
    }
  }
  return exact;
}
