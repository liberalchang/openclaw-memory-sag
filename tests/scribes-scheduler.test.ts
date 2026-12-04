import { describe, expect, it, vi } from "vitest";
import {
  SCRIBE_QUEUE_LIMIT,
  SCRIBE_STARTUP_GRACE_MS,
  ScribeQueueFullError,
  ScribeScheduler,
} from "../src/scribes/scheduler.js";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const task = (log: string[], name: string, done?: Promise<void>) => ({
  dispatched: () => {},
  run: () => {
    log.push(name);
    return done ?? Promise.resolve();
  },
});

describe("scribe run scheduler", () => {
  it("starts one scribe and queues a second until the first finishes", async () => {
    const scheduler = new ScribeScheduler({ startedAt: 0 });
    const started: string[] = [];
    const firstDone = deferred();
    const first = scheduler.submit({
      scribeId: "conversations",
      trigger: "manual",
      task: () => {
        started.push("conversations");
        return firstDone.promise;
      },
    });
    const secondTask = task(started, "granola");
    const second = scheduler.submit({
      scribeId: "granola",
      trigger: "manual",
      task: async () => {
        secondTask.run();
      },
    });

    // Only the first task actually starts; the second is queued with its reason recorded.
    expect(started).toEqual(["conversations"]);
    expect(first.entry.state).toBe("running");
    expect(second.entry.state).toBe("queued");
    expect(second.position).toBe(1);
    expect(second.entry.reason).toBe("another scribe is running: conversations");
    expect(scheduler.active?.scribeId).toBe("conversations");
    expect(scheduler.queued.map((entry) => entry.scribeId)).toEqual(["granola"]);

    firstDone.resolve();
    await vi.waitFor(() => {
      expect(started).toEqual(["conversations", "granola"]);
    });
    await vi.waitFor(() => {
      expect(scheduler.history("granola")[0]?.state).toBe("succeeded");
    });
    expect(scheduler.active).toBeUndefined();
  });

  it("refuses a request when the queue is full", () => {
    const scheduler = new ScribeScheduler({ startedAt: 0, queueLimit: 2 });
    const blocked = deferred();
    scheduler.submit({
      scribeId: "conversations",
      trigger: "manual",
      task: () => blocked.promise,
    });
    scheduler.submit({ scribeId: "granola", trigger: "manual", task: async () => {} });
    scheduler.submit({ scribeId: "mail", trigger: "manual", task: async () => {} });

    expect(() =>
      scheduler.submit({ scribeId: "slack", trigger: "manual", task: async () => {} }),
    ).toThrow(ScribeQueueFullError);
    try {
      scheduler.submit({ scribeId: "slack", trigger: "manual", task: async () => {} });
    } catch (error) {
      expect(error).toBeInstanceOf(ScribeQueueFullError);
      expect((error as ScribeQueueFullError).queueLimit).toBe(2);
      expect((error as Error).message).toContain("queue is full (2)");
    }
    blocked.resolve();
  });

  it("does not start automatic runs inside the startup grace window", async () => {
    let now = 1_000_000;
    const scheduler = new ScribeScheduler({
      now: () => now,
      startedAt: now,
      graceMs: SCRIBE_STARTUP_GRACE_MS,
    });
    const started: string[] = [];
    const skipped = scheduler.submit({
      scribeId: "conversations",
      trigger: "automatic",
      task: () => {
        started.push("conversations");
        return Promise.resolve();
      },
    });

    expect(started).toEqual([]);
    expect(skipped.entry.state).toBe("skipped");
    expect(skipped.skipped).toEqual({
      kind: "startup-grace",
      graceMs: SCRIBE_STARTUP_GRACE_MS,
    });
    expect(skipped.entry.reason).toContain("startup grace period");

    // Run now is exempt from the grace window (and still takes the single slot).
    const manual = scheduler.submit({
      scribeId: "memory",
      trigger: "manual",
      task: () => {
        started.push("memory");
        return Promise.resolve();
      },
    });
    expect(manual.entry.state).toBe("running");
    expect(started).toEqual(["memory"]);

    // Once the window has passed, an automatic request starts normally.
    now += SCRIBE_STARTUP_GRACE_MS;
    const later = scheduler.submit({
      scribeId: "granola",
      trigger: "automatic",
      task: () => {
        started.push("granola");
        return Promise.resolve();
      },
    });
    expect(later.entry.state).toBe("queued");
    expect(later.skipped).toBeUndefined();
  });

  it("skips a duplicate request for the running or queued scribe", () => {
    const scheduler = new ScribeScheduler({ startedAt: 0 });
    const blocked = deferred();
    scheduler.submit({
      scribeId: "conversations",
      trigger: "manual",
      task: () => blocked.promise,
    });
    const runningDuplicate = scheduler.submit({
      scribeId: "conversations",
      trigger: "manual",
      task: async () => {},
    });
    expect(runningDuplicate.entry.state).toBe("skipped");
    expect(runningDuplicate.skipped).toMatchObject({
      kind: "same-scribe-running",
      scribeId: "conversations",
    });

    scheduler.submit({ scribeId: "granola", trigger: "manual", task: async () => {} });
    const queuedDuplicate = scheduler.submit({
      scribeId: "granola",
      trigger: "manual",
      task: async () => {},
    });
    expect(queuedDuplicate.entry.state).toBe("skipped");
    expect(queuedDuplicate.skipped).toMatchObject({ kind: "same-scribe-queued" });
    blocked.resolve();
  });

  it("records a task failure and still drains the next request", async () => {
    const scheduler = new ScribeScheduler({ startedAt: 0 });
    const started: string[] = [];
    scheduler.submit({
      scribeId: "conversations",
      trigger: "manual",
      task: async () => {
        throw new Error("gateway refused");
      },
    });
    scheduler.submit({
      scribeId: "granola",
      trigger: "manual",
      task: () => {
        started.push("granola");
        return Promise.resolve();
      },
    });

    await vi.waitFor(() => {
      expect(started).toEqual(["granola"]);
    });
    expect(scheduler.history("conversations")[0]?.state).toBe("failed");
    expect(scheduler.history("conversations")[0]?.error).toBe("gateway refused");
    expect(scheduler.history("granola")[0]?.state).toBe("succeeded");
  });

  it("exposes the configured queue limit", () => {
    expect(SCRIBE_QUEUE_LIMIT).toBe(4);
    expect(SCRIBE_STARTUP_GRACE_MS).toBe(90_000);
  });
});
