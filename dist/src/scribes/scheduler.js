/** How long after module/plugin start automatic runs are held back. */
export const SCRIBE_STARTUP_GRACE_MS = 90_000;
/** Most requests allowed to wait behind the active run. */
export const SCRIBE_QUEUE_LIMIT = 4;
/** Raised when a request would exceed the queue limit. */
export class ScribeQueueFullError extends Error {
    queueLimit;
    constructor(queueLimit) {
        super(`The scribe queue is full (${queueLimit}). Wait for the running scribe to finish before starting another.`);
        this.name = "ScribeQueueFullError";
        this.queueLimit = queueLimit;
    }
}
function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}
let runSequence = 0;
const newRunId = (nowMs) => `scribe-run-${nowMs.toString(36)}-${(++runSequence).toString(36)}`;
/**
 * A small FIFO scheduler with one active slot. Tasks run detached: `submit` never waits for them,
 * so the UI stays responsive and queued work can drain after the active run settles.
 */
export class ScribeScheduler {
    now;
    graceMs;
    queueLimit;
    historyLimit;
    startedAt;
    entries = [];
    queue = [];
    activeRun;
    constructor(options = {}) {
        this.now = options.now ?? Date.now;
        this.startedAt = options.startedAt ?? this.now();
        this.graceMs = options.graceMs ?? SCRIBE_STARTUP_GRACE_MS;
        this.queueLimit = options.queueLimit ?? SCRIBE_QUEUE_LIMIT;
        this.historyLimit = options.historyLimit ?? 100;
    }
    /** The run holding the slot, if any. */
    get active() {
        return this.activeRun?.item.entry;
    }
    /** Requests waiting, oldest first. */
    get queued() {
        return this.queue.map((item) => item.entry);
    }
    /** Remember when the plugin started; used by hosts that load this module early. */
    markStartedAt(startedAt) {
        this.startedAt = startedAt;
    }
    /**
     * Admit one run. A started run's task is invoked synchronously; a queued run waits for the
     * active one and is started by the scheduler. An automatic request inside the grace window, or a
     * duplicate of an already running/queued scribe, is recorded as skipped and returned.
     */
    submit(input) {
        const nowMs = this.now();
        const { scribeId, agentId, trigger } = input;
        const sameRun = (entry) => entry.scribeId === scribeId && entry.agentId === agentId;
        if (trigger === "automatic" && nowMs - this.startedAt < this.graceMs) {
            return this.recordSkip(scribeId, agentId, trigger, nowMs, {
                kind: "startup-grace",
                graceMs: this.graceMs,
            });
        }
        const active = this.activeRun?.item.entry;
        if (active && sameRun(active)) {
            return this.recordSkip(scribeId, agentId, trigger, nowMs, {
                kind: "same-scribe-running",
                scribeId,
            });
        }
        if (this.queue.some((item) => sameRun(item.entry))) {
            return this.recordSkip(scribeId, agentId, trigger, nowMs, {
                kind: "same-scribe-queued",
                scribeId,
            });
        }
        if (this.queue.length >= this.queueLimit) {
            throw new ScribeQueueFullError(this.queueLimit);
        }
        const entry = {
            id: newRunId(nowMs),
            scribeId,
            agentId,
            trigger,
            state: "queued",
            queuedAt: nowMs,
        };
        this.remember(entry);
        const item = { entry, task: input.task };
        if (!active) {
            const dispatch = this.start(item);
            return { entry, dispatched: dispatch.promise };
        }
        entry.queuedBehind = active.scribeId;
        entry.reason = `another scribe is running: ${active.scribeId}`;
        this.queue.push(item);
        return { entry, position: this.queue.length };
    }
    /** History newest first, optionally for one scribe. */
    history(scribeId, agentId) {
        return this.entries
            .filter((entry) => (scribeId === undefined || entry.scribeId === scribeId) &&
            (agentId === undefined || entry.agentId === agentId))
            .slice()
            .reverse()
            .map((entry) => ({ ...entry }));
    }
    /** Clear scheduling state. In-flight tasks are not cancelled; tests should settle them. */
    reset(options = {}) {
        this.entries.length = 0;
        this.queue.length = 0;
        this.activeRun = undefined;
        if (options.startedAt !== undefined) {
            this.startedAt = options.startedAt;
        }
        if (options.queueLimit !== undefined) {
            this.queueLimit = options.queueLimit;
        }
    }
    recordSkip(scribeId, agentId, trigger, nowMs, skipReason) {
        const entry = {
            id: newRunId(nowMs),
            scribeId,
            agentId,
            trigger,
            state: "skipped",
            queuedAt: nowMs,
            finishedAt: nowMs,
            skipReason,
            reason: skipReasonText(skipReason),
        };
        this.remember(entry);
        return { entry, skipped: skipReason };
    }
    remember(entry) {
        this.entries.push(entry);
        if (this.entries.length > this.historyLimit) {
            this.entries.splice(0, this.entries.length - this.historyLimit);
        }
    }
    start(item) {
        const entry = item.entry;
        entry.state = "running";
        entry.startedAt = this.now();
        entry.queuedBehind = undefined;
        entry.reason = undefined;
        const dispatch = deferred();
        // A run started by drain() has no caller to observe dispatch failures; keep Node quiet while
        // still letting an awaiting caller receive the rejection.
        void dispatch.promise.catch(() => { });
        const active = { item, dispatch, dispatched: false };
        this.activeRun = active;
        void this.run(active).finally(() => {
            if (this.activeRun === active) {
                this.activeRun = undefined;
            }
            this.drain();
        });
        return dispatch;
    }
    async run(active) {
        const { entry, task } = active.item;
        try {
            await task({
                dispatched: () => {
                    if (!active.dispatched) {
                        active.dispatched = true;
                        active.dispatch.resolve();
                    }
                },
                entry,
            });
            entry.state = "succeeded";
        }
        catch (error) {
            entry.state = "failed";
            entry.error = error instanceof Error ? error.message : String(error);
            if (!active.dispatched) {
                active.dispatched = true;
                active.dispatch.reject(error);
            }
        }
        finally {
            entry.finishedAt = this.now();
        }
    }
    drain() {
        if (this.activeRun) {
            return;
        }
        const next = this.queue.shift();
        if (next) {
            this.start(next);
        }
    }
}
/** Human-readable skip reason stored on skipped history entries. */
export function skipReasonText(reason) {
    switch (reason.kind) {
        case "startup-grace":
            return `startup grace period: automatic runs wait ${reason.graceMs / 1000}s after the plugin starts`;
        case "other-scribe-running":
            return `another scribe is running: ${reason.scribeId}`;
        case "same-scribe-running":
            return `another run of this scribe is running: ${reason.scribeId}`;
        case "same-scribe-queued":
            return `another run of this scribe is already queued: ${reason.scribeId}`;
    }
}
/**
 * The module-level scheduler shared by the Scribes page and its actions. Tests replace it with
 * `resetScribeSchedulerForTests`.
 */
let current = new ScribeScheduler();
export const submitScribeRun = (input) => current.submit(input);
export const scribeRunHistory = (scribeId, agentId) => current.history(scribeId, agentId);
export const activeScribeRun = () => current.active;
export const queuedScribeRuns = () => current.queued;
/** Replace the singleton for an isolated test; `startedAt: 0` disables the startup grace. */
export function resetScribeSchedulerForTests(options = {}) {
    current = new ScribeScheduler({ startedAt: 0, ...options });
}
//# sourceMappingURL=scheduler.js.map