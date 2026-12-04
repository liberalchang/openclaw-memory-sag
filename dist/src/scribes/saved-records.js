import { SCRIBE_RECORD_TOTAL_RPC, SCRIBE_RPC } from "./rpc.js";
import { isRecord } from "./util.js";
/** Unwrap the Gateway's feature-action envelope; a refused action throws. */
function unwrapActionAnswer(answer) {
    if (!isRecord(answer) || !("ok" in answer)) {
        return answer;
    }
    if (answer.ok === false) {
        const error = answer.error;
        const message = typeof error === "string"
            ? error
            : isRecord(error) && typeof error.message === "string"
                ? error.message
                : "Feature action failed";
        throw new Error(message);
    }
    return "result" in answer ? answer.result : answer.data;
}
async function invokeSessionAction(host, actionId, payload) {
    const answer = await host.request(SCRIBE_RPC.pluginsSessionAction, {
        pluginId: "memory-sag",
        actionId,
        payload,
    });
    return unwrapActionAnswer(answer);
}
function stringList(value) {
    return Array.isArray(value)
        ? value.filter((entry) => typeof entry === "string")
        : [];
}
/** Newly created record IDs from one activity row's detail, when the row records any. */
function activitySavedIds(detail) {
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
export function countSavedActivity(activities, window = {}) {
    let count = 0;
    let complete = true;
    for (const row of activities) {
        if (!isRecord(row)) {
            continue;
        }
        if (window.sinceMs !== undefined || window.untilMs !== undefined) {
            const at = typeof row.createdAt === "string" ? Date.parse(row.createdAt) : Number.NaN;
            if (!Number.isFinite(at) ||
                (window.sinceMs !== undefined && at < window.sinceMs) ||
                (window.untilMs !== undefined && at > window.untilMs)) {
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
                }
                else {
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
export async function countRunSaves(host, input) {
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
export async function readRecordTotal(host, agentId) {
    try {
        const answer = await host.request(SCRIBE_RECORD_TOTAL_RPC, {
            ...(agentId ? { agentId } : {}),
        });
        const data = isRecord(answer) && "result" in answer ? answer.result : answer;
        return isRecord(data) && typeof data.total === "number" ? data.total : undefined;
    }
    catch {
        return undefined;
    }
}
/**
 * The run's saved-record count: the exact `session_activity` projection when it answers, else
 * the record-total difference since dispatch (reported as an "at least" count).
 */
export async function resolveSavedRecords(host, input) {
    let exact;
    if (input.activitySessionKey &&
        (input.activitySinceMs !== undefined || input.activityUntilMs !== undefined)) {
        try {
            exact = await countRunSaves(host, {
                ...input,
                activitySessionKey: input.activitySessionKey,
            });
        }
        catch {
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
//# sourceMappingURL=saved-records.js.map