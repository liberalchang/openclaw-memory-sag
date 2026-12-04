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

describe("three-scribe concurrent stress (scheduler)", () => {
  it("runs three scribes strictly FIFO with one in flight", async () => {
    const scheduler = new ScribeScheduler({ startedAt: 0 });
    const order: string[] = [];
    const gates = [deferred(), deferred(), deferred()];
    let inFlight = 0;
    let maxInFlight = 0;
    const ids = ["conversations", "memory", "claim-consolidation"] as const;

    const admissions = ids.map((scribeId, index) =>
      scheduler.submit({
        scribeId,
        trigger: "manual",
        task: async () => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          order.push(scribeId);
          await gates[index]!.promise;
          inFlight -= 1;
        },
      }),
    );

    expect(order).toEqual(["conversations"]);
    expect(admissions[0]!.entry.state).toBe("running");
    expect(admissions[1]!.entry.state).toBe("queued");
    expect(admissions[1]!.position).toBe(1);
    expect(admissions[1]!.entry.queuedBehind).toBe("conversations");
    expect(admissions[2]!.entry.state).toBe("queued");
    expect(admissions[2]!.position).toBe(2);
    expect(scheduler.active?.scribeId).toBe("conversations");
    expect(scheduler.queued.map((entry) => entry.scribeId)).toEqual([
      "memory",
      "claim-consolidation",
    ]);
    expect(inFlight).toBe(1);

    gates[0]!.resolve();
    await vi.waitFor(() => {
      expect(order).toEqual(["conversations", "memory"]);
    });
    expect(scheduler.active?.scribeId).toBe("memory");

    gates[1]!.resolve();
    await vi.waitFor(() => {
      expect(order).toEqual(["conversations", "memory", "claim-consolidation"]);
    });

    gates[2]!.resolve();
    await vi.waitFor(() => {
      expect(scheduler.active).toBeUndefined();
      expect(scheduler.queued).toHaveLength(0);
    });
    expect(maxInFlight).toBe(1);
    expect(ids.map((scribeId) => scheduler.history(scribeId)[0]?.state)).toEqual([
      "succeeded",
      "succeeded",
      "succeeded",
    ]);
  });

  it("keeps draining after the middle of three runs fails", async () => {
    const scheduler = new ScribeScheduler({ startedAt: 0 });
    const order: string[] = [];
    const first = deferred();
    let inFlight = 0;
    let maxInFlight = 0;
    const track = (name: string, gate?: Promise<void>) => async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      order.push(name);
      if (gate) {
        await gate;
      }
      inFlight -= 1;
    };

    scheduler.submit({
      scribeId: "conversations",
      trigger: "manual",
      task: track("conversations", first.promise),
    });
    scheduler.submit({
      scribeId: "memory",
      trigger: "manual",
      task: async () => {
        order.push("memory");
        throw new Error("gateway refused");
      },
    });
    scheduler.submit({
      scribeId: "claim-consolidation",
      trigger: "manual",
      task: track("claim-consolidation"),
    });

    first.resolve();
    await vi.waitFor(() => {
      expect(order).toEqual(["conversations", "memory", "claim-consolidation"]);
      expect(scheduler.active).toBeUndefined();
    });
    expect(maxInFlight).toBe(1);
    expect(scheduler.history("conversations")[0]?.state).toBe("succeeded");
    expect(scheduler.history("memory")[0]?.state).toBe("failed");
    expect(scheduler.history("memory")[0]?.error).toBe("gateway refused");
    expect(scheduler.history("claim-consolidation")[0]?.state).toBe("succeeded");
  });

  it("skips running and queued duplicates and rejects overflow without disturbing the queue", async () => {
    const scheduler = new ScribeScheduler({ startedAt: 0, queueLimit: 2 });
    const order: string[] = [];
    const first = deferred();
    const gateFor = (name: string, gate?: Promise<void>) => async () => {
      order.push(name);
      if (gate) {
        await gate;
      }
    };

    scheduler.submit({
      scribeId: "conversations",
      trigger: "manual",
      task: gateFor("conversations", first.promise),
    });
    scheduler.submit({ scribeId: "memory", trigger: "manual", task: gateFor("memory") });
    scheduler.submit({
      scribeId: "claim-consolidation",
      trigger: "manual",
      task: gateFor("claim-consolidation"),
    });

    const runningDuplicate = scheduler.submit({
      scribeId: "conversations",
      trigger: "manual",
      task: async () => {},
    });
    expect(runningDuplicate.entry.state).toBe("skipped");
    expect(runningDuplicate.skipped).toMatchObject({ kind: "same-scribe-running" });

    const queuedDuplicate = scheduler.submit({
      scribeId: "memory",
      trigger: "manual",
      task: async () => {},
    });
    expect(queuedDuplicate.entry.state).toBe("skipped");
    expect(queuedDuplicate.skipped).toMatchObject({ kind: "same-scribe-queued" });

    expect(() =>
      scheduler.submit({ scribeId: "granola", trigger: "manual", task: async () => {} }),
    ).toThrow(ScribeQueueFullError);
    expect(scheduler.queued.map((entry) => entry.scribeId)).toEqual([
      "memory",
      "claim-consolidation",
    ]);

    first.resolve();
    await vi.waitFor(() => {
      expect(order).toEqual(["conversations", "memory", "claim-consolidation"]);
      expect(scheduler.active).toBeUndefined();
      expect(scheduler.queued).toHaveLength(0);
    });
    expect(scheduler.history("granola")).toHaveLength(0);
    expect(scheduler.history("memory").some((entry) => entry.state === "succeeded")).toBe(true);
    expect(scheduler.history("claim-consolidation")[0]?.state).toBe("succeeded");
  });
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
