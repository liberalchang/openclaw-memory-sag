/**
 * Serialize scribe agent turns.
 *
 * Starting several scribes used to spawn several agent turns at once, which could exhaust the
 * gateway process. This module keeps at most one scribe run active, queues a small number of
 * further requests in FIFO order and drains the queue when the active run settles. Automatic
 * requests are skipped during a startup grace window so a gateway restart cannot stampede the
 * scheduler; explicit Run now requests are exempt but still wait in the same queue.
 *
 * The scheduler is intentionally transport-free: a run is a task that resolves when the run is
 * over. `src/scribes/actions.ts` supplies tasks that dispatch a chat turn or an automation run and
 * wait for its gateway-reported completion.
 */
import type { ScribeId } from "./catalog.js";
export type ScribeRunTrigger = "automatic" | "manual";
export type ScribeRunState = "queued" | "running" | "succeeded" | "failed" | "skipped";
/** Why a request never reached the gateway. */
export type ScribeSkipReason = {
    kind: "startup-grace";
    graceMs: number;
} | {
    kind: "other-scribe-running";
    scribeId: string;
} | {
    kind: "same-scribe-running";
    scribeId: string;
} | {
    kind: "same-scribe-queued";
    scribeId: string;
};
/** A dispatch that had to change course because the host's idle-only gate refused the run. */
export type ScribeDegradedReason = {
    kind: "idle-only-chat-fallback" | "idle-only-blocked";
    hostReason: string;
};
/** One requested or completed scribe run, as the Scribes page reads it. */
export type ScribeQueueEntry = {
    id: string;
    scribeId: string;
    /** The agent whose store the scribe serves; the page filters its history by agent. */
    agentId?: string;
    trigger: ScribeRunTrigger;
    state: ScribeRunState;
    queuedAt: number;
    startedAt?: number;
    finishedAt?: number;
    /** Set when the request was skipped instead of started or queued. */
    skipReason?: ScribeSkipReason;
    /** Set when the host idle-only gate refused the slot and dispatch changed course. */
    degraded?: ScribeDegradedReason;
    /** The run this request queued behind, when it waited. */
    queuedBehind?: string;
    /** Human-readable reason, for run history and diagnostics. */
    reason?: string;
    /** A dispatch or task failure. */
    error?: string;
    /**
     * The store's record total read just before dispatch, and again after the run completed. When
     * the run's own writes cannot be counted, the difference is reported as an "at least" count.
     */
    recordTotalBefore?: number;
    recordTotalAfter?: number;
};
/** The task calls `dispatched()` once the gateway accepted the run, before it waits for the end. */
export type ScribeRunDispatch = {
    dispatched: () => void;
};
/** The task also gets its own history entry, so it can record run-time facts such as a count. */
export type ScribeRunTaskContext = ScribeRunDispatch & {
    entry: ScribeQueueEntry;
};
export type ScribeRunTask = (context: ScribeRunTaskContext) => Promise<void>;
/** What `submit` decided: started now, queued, or skipped. */
export type ScribeRunAdmission = {
    entry: ScribeQueueEntry;
    /** Present for a started run: settles when dispatch succeeds or fails (not when the run ends). */
    dispatched?: Promise<void>;
    /** 1-based position when the request was queued. */
    position?: number;
    skipped?: ScribeSkipReason;
};
/** How long after module/plugin start automatic runs are held back. */
export declare const SCRIBE_STARTUP_GRACE_MS = 90000;
/** Most requests allowed to wait behind the active run. */
export declare const SCRIBE_QUEUE_LIMIT = 4;
/** Raised when a request would exceed the queue limit. */
export declare class ScribeQueueFullError extends Error {
    readonly queueLimit: number;
    constructor(queueLimit: number);
}
export type ScribeSchedulerOptions = {
    now?: () => number;
    /** When the plugin/module started; automatic runs wait `graceMs` after it. */
    startedAt?: number;
    graceMs?: number;
    queueLimit?: number;
    historyLimit?: number;
};
/**
 * A small FIFO scheduler with one active slot. Tasks run detached: `submit` never waits for them,
 * so the UI stays responsive and queued work can drain after the active run settles.
 */
export declare class ScribeScheduler {
    private readonly now;
    private readonly graceMs;
    private queueLimit;
    private readonly historyLimit;
    private startedAt;
    private readonly entries;
    private readonly queue;
    private activeRun?;
    constructor(options?: ScribeSchedulerOptions);
    /** The run holding the slot, if any. */
    get active(): ScribeQueueEntry | undefined;
    /** Requests waiting, oldest first. */
    get queued(): readonly ScribeQueueEntry[];
    /** Remember when the plugin started; used by hosts that load this module early. */
    markStartedAt(startedAt: number): void;
    /**
     * Admit one run. A started run's task is invoked synchronously; a queued run waits for the
     * active one and is started by the scheduler. An automatic request inside the grace window, or a
     * duplicate of an already running/queued scribe, is recorded as skipped and returned.
     */
    submit(input: {
        scribeId: ScribeId | string;
        agentId?: string;
        trigger: ScribeRunTrigger;
        task: ScribeRunTask;
    }): ScribeRunAdmission;
    /** History newest first, optionally for one scribe. */
    history(scribeId?: string, agentId?: string): readonly ScribeQueueEntry[];
    /** Clear scheduling state. In-flight tasks are not cancelled; tests should settle them. */
    reset(options?: ScribeSchedulerOptions): void;
    private recordSkip;
    private remember;
    private start;
    private run;
    private drain;
}
/** Human-readable skip reason stored on skipped history entries. */
export declare function skipReasonText(reason: ScribeSkipReason): string;
export declare const submitScribeRun: (input: {
    scribeId: ScribeId | string;
    agentId?: string;
    trigger: ScribeRunTrigger;
    task: ScribeRunTask;
}) => ScribeRunAdmission;
export declare const scribeRunHistory: (scribeId?: string, agentId?: string) => readonly ScribeQueueEntry[];
export declare const activeScribeRun: () => ScribeQueueEntry | undefined;
export declare const queuedScribeRuns: () => readonly ScribeQueueEntry[];
/** Replace the singleton for an isolated test; `startedAt: 0` disables the startup grace. */
export declare function resetScribeSchedulerForTests(options?: ScribeSchedulerOptions): void;
//# sourceMappingURL=scheduler.d.ts.map