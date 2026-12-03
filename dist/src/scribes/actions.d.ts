import { type ScribeSetup } from "./catalog.js";
import type { ScribeHost } from "./host.js";
import { type ScribeJob, type ScribeSnapshot } from "./state.js";
/** Reader-safe failure from a classified scribe action, not a raw Gateway exception. */
export declare class ScribeActionError extends Error {
}
/**
 * Whether the scribe still runs on an automation an agent turn created, which the administrator
 * upgrades by choice: the replacement can't carry over the model account recorded on it (the page
 * can't read it), so its runs use the upgrading administrator's, and a rejected replacement leaves
 * no automation. The page never replaces one on its own.
 */
export declare const needsUpgrade: (snapshot: ScribeSnapshot) => boolean;
/** Whether declaring the scribe again replaces an automation an agent turn created. */
export declare const replacesTurnCreated: (snapshot: ScribeSnapshot) => boolean;
/**
 * Start a scribe. A once scribe gets the prompt the start dialog shows, as generated or as the
 * operator edited it, in its conversation; `attempt` identifies one start so a retried send is
 * not delivered twice. An ongoing scribe gets its automation, with the run message shown, and its
 * first run is requested unless the automation stays disabled.
 */
export declare function startScribe(host: ScribeHost, snapshot: ScribeSnapshot, agentId: string, setup: ScribeSetup, text: string, attempt: string): Promise<void>;
/**
 * Repair a scribe so its automation runs again in its own conversation, turned on.
 * - Archived conversation: restore it and turn the automation back on. Archiving turned the
 *   automation off; one paused before archiving also comes back on, a visible change Disable
 *   undoes.
 * - Otherwise its automation is declared again in its conversation (a new one when the old one
 *   was deleted), keeping its schedule, run message and options.
 */
export declare function repairScribe(host: ScribeHost, snapshot: ScribeSnapshot, job: ScribeJob, agentId: string): Promise<void>;
/**
 * Run the scribe's automation now, even when it is not due. Rejects unless the scheduler queued
 * or ran it (or one is already running): it can answer `ok` without running.
 */
export declare function runScribeNow(host: ScribeHost, job: ScribeJob): Promise<void>;
/** Disable or enable the automation; rejected if it changed since it was read. */
export declare const setScribePaused: (host: ScribeHost, job: ScribeJob, paused: boolean) => Promise<unknown>;
/**
 * Whether the page brings this scribe's automation up to date on its own, in place:
 * - more than one automation of this agent has its declaration key,
 * - it runs in its conversation's own session instead of a fresh child session per run (only the
 *   shape earlier setups generated, its own creating conversation, counts), or
 * - its run message is an unedited one an earlier version generated. An edited one never counts;
 *   the page offers it as an update instead.
 * Missing or running scribes wait: an update must not race a repair or a run in progress. A
 * turn-created automation waits for the administrator's upgrade (`needsUpgrade`).
 */
export declare function needsUpdate(snapshot: ScribeSnapshot): boolean;
/**
 * Bring the scribe's automation up to date: an administrator's automation in its conversation,
 * each run in a fresh session, with `runMessage` (the job's own message by default, an unedited
 * earlier one becoming the current one), or moved to `schedule` with the run message that
 * schedule takes. A disabled automation stays disabled.
 */
export declare function updateScribe(host: ScribeHost, snapshot: ScribeSnapshot, job: ScribeJob, agentId: string, change?: {
    runMessage?: string;
    schedule?: ScribeJob["schedule"];
}): Promise<void>;
/** Turn the scribe off: remove its automation and keep its conversation. */
export declare const turnOffScribe: (host: ScribeHost, job: ScribeJob) => Promise<unknown>;
//# sourceMappingURL=actions.d.ts.map