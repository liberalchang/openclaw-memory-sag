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
export type ScribeSkipReason =
  | { kind: "startup-grace"; graceMs: number }
  | { kind: "other-scribe-running"; scribeId: string }
  | { kind: "same-scribe-running"; scribeId: string }
  | { kind: "same-scribe-queued"; scribeId: string };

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
export type ScribeRunDispatch = { dispatched: () => void };
/** The task also gets its own history entry, so it can record run-time facts such as a count. */
export type ScribeRunTaskContext = ScribeRunDispatch & { entry: ScribeQueueEntry };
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
export const SCRIBE_STARTUP_GRACE_MS = 90_000;
/** Most requests allowed to wait behind the active run. */
export const SCRIBE_QUEUE_LIMIT = 4;

/** Raised when a request would exceed the queue limit. */
export class ScribeQueueFullError extends Error {
  readonly queueLimit: number;

  constructor(queueLimit: number) {
    super(
      `The scribe queue is full (${queueLimit}). Wait for the running scribe to finish before starting another.`,
    );
    this.name = "ScribeQueueFullError";
    this.queueLimit = queueLimit;
  }
}

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type QueueItem = { entry: ScribeQueueEntry; task: ScribeRunTask };
type ActiveRun = {
  item: QueueItem;
  dispatch: Deferred<void>;
  /** Kept synchronous so the task can call it at any point. */
  dispatched: boolean;
};

export type ScribeSchedulerOptions = {
  now?: () => number;
  /** When the plugin/module started; automatic runs wait `graceMs` after it. */
  startedAt?: number;
  graceMs?: number;
  queueLimit?: number;
  historyLimit?: number;
};

let runSequence = 0;

const newRunId = (nowMs: number) =>
  `scribe-run-${nowMs.toString(36)}-${(++runSequence).toString(36)}`;

/**
 * A small FIFO scheduler with one active slot. Tasks run detached: `submit` never waits for them,
 * so the UI stays responsive and queued work can drain after the active run settles.
 */
export class ScribeScheduler {
  private readonly now: () => number;
  private readonly graceMs: number;
  private queueLimit: number;
  private readonly historyLimit: number;
  private startedAt: number;
  private readonly entries: ScribeQueueEntry[] = [];
  private readonly queue: QueueItem[] = [];
  private activeRun?: ActiveRun;

  constructor(options: ScribeSchedulerOptions = {}) {
    this.now = options.now ?? Date.now;
    this.startedAt = options.startedAt ?? this.now();
    this.graceMs = options.graceMs ?? SCRIBE_STARTUP_GRACE_MS;
    this.queueLimit = options.queueLimit ?? SCRIBE_QUEUE_LIMIT;
    this.historyLimit = options.historyLimit ?? 100;
  }

  /** The run holding the slot, if any. */
  get active(): ScribeQueueEntry | undefined {
    return this.activeRun?.item.entry;
  }

  /** Requests waiting, oldest first. */
  get queued(): readonly ScribeQueueEntry[] {
    return this.queue.map((item) => item.entry);
  }

  /** Remember when the plugin started; used by hosts that load this module early. */
  markStartedAt(startedAt: number): void {
    this.startedAt = startedAt;
  }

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
  }): ScribeRunAdmission {
    const nowMs = this.now();
    const { scribeId, agentId, trigger } = input;
    const sameRun = (entry: ScribeQueueEntry) =>
      entry.scribeId === scribeId && entry.agentId === agentId;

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

    const entry: ScribeQueueEntry = {
      id: newRunId(nowMs),
      scribeId,
      agentId,
      trigger,
      state: "queued",
      queuedAt: nowMs,
    };
    this.remember(entry);
    const item: QueueItem = { entry, task: input.task };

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
  history(scribeId?: string, agentId?: string): readonly ScribeQueueEntry[] {
    return this.entries
      .filter(
        (entry) =>
          (scribeId === undefined || entry.scribeId === scribeId) &&
          (agentId === undefined || entry.agentId === agentId),
      )
      .slice()
      .reverse()
      .map((entry) => ({ ...entry }));
  }

  /** Clear scheduling state. In-flight tasks are not cancelled; tests should settle them. */
  reset(options: ScribeSchedulerOptions = {}): void {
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

  private recordSkip(
    scribeId: string,
    agentId: string | undefined,
    trigger: ScribeRunTrigger,
    nowMs: number,
    skipReason: ScribeSkipReason,
  ): ScribeRunAdmission {
    const entry: ScribeQueueEntry = {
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

  private remember(entry: ScribeQueueEntry): void {
    this.entries.push(entry);
    if (this.entries.length > this.historyLimit) {
      this.entries.splice(0, this.entries.length - this.historyLimit);
    }
  }

  private start(item: QueueItem): Deferred<void> {
    const entry = item.entry;
    entry.state = "running";
    entry.startedAt = this.now();
    entry.queuedBehind = undefined;
    entry.reason = undefined;

    const dispatch = deferred<void>();
    // A run started by drain() has no caller to observe dispatch failures; keep Node quiet while
    // still letting an awaiting caller receive the rejection.
    void dispatch.promise.catch(() => {});
    const active: ActiveRun = { item, dispatch, dispatched: false };
    this.activeRun = active;

    void this.run(active).finally(() => {
      if (this.activeRun === active) {
        this.activeRun = undefined;
      }
      this.drain();
    });
    return dispatch;
  }

  private async run(active: ActiveRun): Promise<void> {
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
    } catch (error) {
      entry.state = "failed";
      entry.error = error instanceof Error ? error.message : String(error);
      if (!active.dispatched) {
        active.dispatched = true;
        active.dispatch.reject(error);
      }
    } finally {
      entry.finishedAt = this.now();
    }
  }

  private drain(): void {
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
export function skipReasonText(reason: ScribeSkipReason): string {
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

export const submitScribeRun = (input: {
  scribeId: ScribeId | string;
  agentId?: string;
  trigger: ScribeRunTrigger;
  task: ScribeRunTask;
}): ScribeRunAdmission => current.submit(input);

export const scribeRunHistory = (
  scribeId?: string,
  agentId?: string,
): readonly ScribeQueueEntry[] => current.history(scribeId, agentId);

export const activeScribeRun = (): ScribeQueueEntry | undefined => current.active;

export const queuedScribeRuns = (): readonly ScribeQueueEntry[] => current.queued;

/** Replace the singleton for an isolated test; `startedAt: 0` disables the startup grace. */
export function resetScribeSchedulerForTests(options: ScribeSchedulerOptions = {}): void {
  current = new ScribeScheduler({ startedAt: 0, ...options });
}
