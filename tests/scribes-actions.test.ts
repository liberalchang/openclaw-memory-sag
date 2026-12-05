import { beforeEach, describe, expect, it, vi } from "vitest";
import { bindLocale } from "../src/control-ui/i18n/index.js";
import { createScribeHost, SCRIBE_RPC } from "../src/control-ui/host-rpc.js";
import {
  needsUpdate,
  needsUpgrade,
  repairScribe,
  replacesTurnCreated,
  runScribeNow,
  ScribeActionError,
  setScribePaused,
  startScribe,
  turnOffScribe,
  updateScribe,
} from "../src/scribes/actions.js";
import {
  CONVERSATIONS_SCHEDULE,
  REVIEW_NIGHTLY_SCHEDULE,
  REVIEW_WEEKLY_SCHEDULE,
  runPrompt,
  scribeAutomationName,
  scribeById,
  scribeLabel,
  scribeSetup,
  setupIdempotencyKey,
} from "../src/scribes/catalog.js";
import type { ScribeHost } from "../src/scribes/host.js";
import { resetScribeSchedulerForTests, scribeRunHistory } from "../src/scribes/scheduler.js";
import type { ScribeJob, ScribeSnapshot } from "../src/scribes/state.js";

const conversations = scribeById("conversations")!;
const label = scribeLabel(conversations);

const job = (over: Partial<ScribeJob> = {}): ScribeJob => ({
  id: "job-1",
  enabled: true,
  sessionTarget: "current",
  sessionKey: "s-1",
  schedule: { kind: "cron", expr: CONVERSATIONS_SCHEDULE, tz: "UTC" },
  payload: { kind: "agentTurn", message: "RUN MESSAGE" },
  state: {},
  ...over,
});

const snapshot = (over: Partial<ScribeSnapshot> = {}): ScribeSnapshot => ({
  scribe: conversations,
  status: "available",
  jobs: [],
  ...over,
});

type Call = { method: string; params?: Record<string, unknown> };

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function recorder(answer: (method: string, params?: Record<string, unknown>) => unknown) {
  const calls: Call[] = [];
  const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    calls.push({ method, params });
    return answer(method, params);
  });
  return { request, calls };
}

function hostWith(
  request: ScribeHost["request"],
  create: ScribeHost["sessions"]["create"] = vi.fn(async () => "s-1"),
): ScribeHost {
  return { request, sessions: { create }, checkScribeSkill: vi.fn(async () => {}) };
}

beforeEach(() => {
  bindLocale({ locale: "en" });
  resetScribeSchedulerForTests();
});

describe("start scribe", () => {
  it("sends a once run to a new conversation with the per-attempt idempotency key", async () => {
    const create = vi.fn(async () => "s-new");
    const { request, calls } = recorder(() => ({}));
    const snap = snapshot();
    const setup = scribeSetup("conversations", "once", { scope: "active", since: "30d" }, "UTC");
    await startScribe(hostWith(request, create), snap, "main", setup, "PROMPT", "a1");

    expect(create).toHaveBeenCalledWith({
      agentId: "main",
      displayName: label,
      surface: "plugin-dock",
    });
    expect(calls).toEqual([
      { method: "memory-sag.scribes.recordTotal", params: { agentId: "main" } },
      {
        method: "chat.send",
        params: {
          sessionKey: "s-new",
          agentId: "main",
          message: "PROMPT",
          idempotencyKey: setupIdempotencyKey("conversations", "s-new", "a1"),
        },
      },
    ]);
    expect(snap.session).toEqual({ key: "s-new", displayName: label });
  });

  it("queues a second start instead of spawning two agent turns at once", async () => {
    const firstSend = deferred<unknown>();
    const firstHost: ScribeHost = {
      request: vi.fn(async (method: string) => {
        if (method === "chat.send") {
          return firstSend.promise;
        }
        return {};
      }),
      sessions: { create: vi.fn(async () => "s-first") },
      checkScribeSkill: vi.fn(async () => {}),
    };
    const secondCalls: Call[] = [];
    const secondHost = hostWith(
      vi.fn(async (method: string, params?: Record<string, unknown>) => {
        secondCalls.push({ method, params });
        return {};
      }),
      vi.fn(async () => "s-second"),
    );
    const memory = scribeById("memory")!;

    const first = startScribe(
      firstHost,
      snapshot(),
      "main",
      scribeSetup("conversations", "once", { scope: "active", since: "30d" }, "UTC"),
      "FIRST",
      "a-first",
    );
    const second = await startScribe(
      secondHost,
      snapshot({ scribe: memory }),
      "main",
      scribeSetup("memory", "once", { sources: ["memory-md"] }, "UTC"),
      "SECOND",
      "a-second",
    );

    // The second start was admitted to the queue and has not touched the Gateway.
    expect(first).toBeInstanceOf(Promise);
    expect(second?.entry.state).toBe("queued");
    expect(second?.position).toBe(1);
    expect(second?.entry.reason).toBe("another scribe is running: conversations");
    expect(secondCalls).toEqual([]);

    firstSend.resolve({});
    await first;
    await vi.waitFor(() => {
      expect(secondCalls.some((call) => call.method === "chat.send")).toBe(true);
    });
  });

  it("reuses an existing conversation and restores an archived one", async () => {
    const create = vi.fn(async () => "unused");
    const { request, calls } = recorder(() => ({}));
    const memory = scribeById("memory")!;
    const archived = snapshot({
      scribe: memory,
      session: {
        key: "s-old",
        displayName: scribeLabel(memory),
        archived: true,
        sessionId: "sid-1",
      },
    });
    const setup = scribeSetup("memory", "once", { sources: ["memory-md"] }, "UTC");
    await startScribe(hostWith(request, create), archived, "main", setup, "IMPORT", "a2");

    expect(create).not.toHaveBeenCalled();
    expect(calls[0]).toEqual({
      method: "sessions.patch",
      params: {
        key: "s-old",
        agentId: "main",
        archived: false,
        expectedSessionId: "sid-1",
      },
    });
    expect(calls[1]).toEqual({
      method: "memory-sag.scribes.recordTotal",
      params: { agentId: "main" },
    });
    expect(calls[2]).toEqual({
      method: "chat.send",
      params: {
        sessionKey: "s-old",
        agentId: "main",
        message: "IMPORT",
        idempotencyKey: setupIdempotencyKey("memory", "s-old", "a2"),
      },
    });
  });

  it("declares a new automation and requests its first run", async () => {
    const { request, calls } = recorder((method) => {
      if (method === "sessions.create") {
        return { key: "s-1" };
      }
      if (method === "cron.add") {
        return { created: true, job: { id: "job-1", enabled: true } };
      }
      return { enqueued: true };
    });
    const setup = scribeSetup(
      "conversations",
      "ongoing",
      { scope: "active", since: "30d", schedule: CONVERSATIONS_SCHEDULE },
      "UTC",
    );
    await startScribe(hostWith(request, vi.fn(async () => "s-1")), snapshot(), "main", setup, "RUN MESSAGE", "a3");

    expect(calls.map((call) => call.method)).toEqual([
      "cron.add",
      "memory-sag.scribes.recordTotal",
      "cron.run",
    ]);
    expect(calls[0]!.params).toEqual({
      delivery: { mode: "none" },
      failureAlert: { after: 2 },
      name: scribeAutomationName(conversations),
      sessionKey: "s-1",
      sessionTarget: "current",
      enabled: true,
      idleOnly: true,
      schedule: { kind: "cron", expr: CONVERSATIONS_SCHEDULE, tz: "UTC" },
      agentId: "main",
      declarationKey: "knowledge:scribe:conversations",
      payload: { toolsAllow: ["*"], kind: "agentTurn", message: "RUN MESSAGE" },
    });
    expect(calls[1]).toEqual({
      method: "memory-sag.scribes.recordTotal",
      params: { agentId: "main" },
    });
    expect(calls[2]).toEqual({ method: "cron.run", params: { id: "job-1", mode: "force" } });
  });

  it("updates the conversation's existing automation instead of creating another", async () => {
    const existing = job({ id: "job-2", configRevision: "rev-2" });
    const { request, calls } = recorder((method) => {
      if (method === "cron.update") {
        return { id: "job-2", enabled: true };
      }
      return { enqueued: true };
    });
    const setup = scribeSetup(
      "conversations",
      "ongoing",
      { scope: "all", since: "90d", schedule: CONVERSATIONS_SCHEDULE },
      "Europe/Paris",
    );
    const snap = snapshot({
      status: "on",
      session: { key: "s-1", displayName: label },
      jobs: [existing],
    });
    await startScribe(hostWith(request), snap, "main", setup, "NEW MESSAGE", "a4");

    expect(calls.some((call) => call.method === "cron.add")).toBe(false);
    expect(calls[0]).toEqual({
      method: "cron.update",
      params: {
        id: "job-2",
        patch: {
          name: scribeAutomationName(conversations),
          sessionKey: "s-1",
          sessionTarget: "current",
          enabled: true,
          schedule: { kind: "cron", expr: CONVERSATIONS_SCHEDULE, tz: "Europe/Paris" },
          idleOnly: true,
          payload: { kind: "agentTurn", message: "NEW MESSAGE" },
        },
        expectedConfigRevision: "rev-2",
      },
    });
    expect(calls[1]).toEqual({
      method: "memory-sag.scribes.recordTotal",
      params: { agentId: "main" },
    });
    expect(calls[2]).toEqual({ method: "cron.run", params: { id: "job-2", mode: "force" } });
  });

  it("rejects an ongoing start without a schedule before writing anything", async () => {
    const { request, calls } = recorder(() => ({}));
    const setup = scribeSetup("conversations", "ongoing", { scope: "active", since: "30d" }, "UTC");
    await expect(
      startScribe(hostWith(request), snapshot(), "main", setup, "P", "a5"),
    ).rejects.toThrow(new ScribeActionError("An ongoing scribe needs a schedule."));
    expect(calls).toEqual([]);
  });

  it("classifies a refused first run and keeps the automation", async () => {
    const { request, calls } = recorder((method) => {
      if (method === "cron.add") {
        return { created: true, job: { id: "job-1", enabled: true } };
      }
      return { ok: true };
    });
    const setup = scribeSetup(
      "conversations",
      "ongoing",
      { scope: "active", since: "30d", schedule: CONVERSATIONS_SCHEDULE },
      "UTC",
    );
    await expect(
      startScribe(hostWith(request, vi.fn(async () => "s-1")), snapshot(), "main", setup, "P", "a6"),
    ).rejects.toThrow(/first run wasn’t confirmed/);
    expect(calls.map((call) => call.method)).toEqual([
      "cron.add",
      "memory-sag.scribes.recordTotal",
      "cron.run",
    ]);
  });

  it("classifies a missing conversation key", async () => {
    const { request } = recorder(() => ({}));
    const setup = scribeSetup("memory", "once", { sources: ["memory-md"] }, "UTC");
    await expect(
      startScribe(hostWith(request, vi.fn(async () => undefined)), snapshot(), "main", setup, "P", "a7"),
    ).rejects.toThrow(new ScribeActionError("Couldn’t create the scribe’s session."));
  });
});

describe("action failure classification", () => {
  it("wraps a raw transport rejection and preserves its gateway code", async () => {
    const conflict = Object.assign(new Error("revision changed"), { gatewayCode: "CONFLICT" });
    const request = vi.fn(async () => {
      throw conflict;
    });
    const error = await setScribePaused(hostWith(request), job(), true).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ScribeActionError);
    expect((error as ScribeActionError).message).toBe("Couldn’t complete this action.");
    expect((error as ScribeActionError).gatewayCode).toBe("CONFLICT");
    expect((error as ScribeActionError).cause).toBe(conflict);
  });

  it("classifies a raw rejection while restoring a conversation for a once run", async () => {
    const memory = scribeById("memory")!;
    const request = vi.fn(async () => {
      throw new Error("gateway unavailable");
    });
    const snap = snapshot({
      scribe: memory,
      session: { key: "s-old", displayName: scribeLabel(memory), archived: true },
    });
    const setup = scribeSetup("memory", "once", { sources: ["memory-md"] }, "UTC");
    const error = await startScribe(hostWith(request), snap, "main", setup, "P", "a-reset").catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ScribeActionError);
    expect((error as ScribeActionError).message).toBe("Couldn’t complete this action.");
    expect((error as ScribeActionError).gatewayCode).toBeUndefined();
  });

  it("keeps actions' own classified failures unchanged", async () => {
    const request = vi.fn(async () => {
      throw new ScribeActionError("own failure");
    });
    const error = await turnOffScribe(hostWith(request), job()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ScribeActionError);
    expect((error as ScribeActionError).message).toBe("own failure");
  });
});

describe("run now", () => {
  it.each([[{ enqueued: true }], [{ ran: true }], [{ reason: "already-running" }]])(
    "accepts a queued, run or already-running answer %j",
    async (answer) => {
      const { request } = recorder(() => answer);
      await expect(runScribeNow(hostWith(request), job())).resolves.toHaveProperty(
        "entry.id",
        expect.any(String),
      );
    },
  );

  it.each([
    [{ reason: "stopped" }, /scheduler is stopped/],
    [{ reason: "disabled" }, /automation is disabled/],
    [{ reason: "ownerless" }, /no longer has an owner/],
    [{ reason: "invalid-spec" }, /schedule isn’t valid/],
    [{ reason: "something-new" }, /Couldn’t start the run\.$/],
    [{ ok: true }, /Couldn’t start the run\.$/],
  ])("classifies the refusal %j", async (answer, message) => {
    const { request } = recorder(() => answer);
    await expect(runScribeNow(hostWith(request), job())).rejects.toThrow(ScribeActionError);
    await expect(runScribeNow(hostWith(request), job())).rejects.toThrow(message);
  });

  it("sends force mode with the job id", async () => {
    const { request, calls } = recorder(() => ({ enqueued: true }));
    await runScribeNow(hostWith(request), job({ id: "job-9" }));
    expect(calls).toEqual([
      { method: "memory-sag.scribes.recordTotal", params: {} },
      { method: "cron.run", params: { id: "job-9", mode: "force" } },
    ]);
  });
});

describe("manual vs automatic idle-only gating", () => {
  it("falls back to chat.send when a manual run is refused as not-idle", async () => {
    const { request, calls } = recorder((method) => {
      if (method === "cron.run") {
        return { ok: true, ran: false, reason: "not-idle" };
      }
      if (method === "chat.send") {
        return { runId: "run-fallback" };
      }
      if (method === "agent.wait") {
        return { status: "completed" };
      }
      return {};
    });
    const admission = await runScribeNow(
      hostWith(request),
      job({ id: "job-manual", sessionKey: "s-manual", agentId: "main" }),
    );

    expect(admission.entry.degraded).toEqual({
      kind: "idle-only-chat-fallback",
      hostReason: "not-idle",
    });
    const chatSend = calls.find((call) => call.method === "chat.send");
    expect(chatSend?.params).toMatchObject({
      sessionKey: "s-manual",
      agentId: "main",
      message: "RUN MESSAGE",
    });
    expect(String(chatSend?.params?.idempotencyKey)).toContain("manual");
    expect(calls.some((call) => call.method === "cron.update")).toBe(false);
    await vi.waitFor(() => {
      expect(calls.some((call) => call.method === "agent.wait")).toBe(true);
    });
  });

  it("never falls back to chat.send for an automatic run refused as not-idle", async () => {
    const { request, calls } = recorder((method) => {
      if (method === "cron.add") {
        return { created: true, job: { id: "job-auto", enabled: true } };
      }
      if (method === "cron.run") {
        return { reason: "not-idle" };
      }
      return {};
    });
    const setup = scribeSetup(
      "conversations",
      "ongoing",
      { scope: "active", since: "30d", schedule: CONVERSATIONS_SCHEDULE },
      "UTC",
    );
    await expect(
      startScribe(hostWith(request), snapshot(), "main", setup, "RUN MESSAGE", "a-auto"),
    ).rejects.toThrow(ScribeActionError);

    expect(calls.some((call) => call.method === "chat.send")).toBe(false);
    expect(calls.some((call) => call.method === "cron.update")).toBe(false);
    const entry = scribeRunHistory("conversations", "main")[0]!;
    expect(entry.trigger).toBe("automatic");
    expect(entry.degraded).toEqual({
      kind: "idle-only-blocked",
      hostReason: "not-idle",
    });
  });

  it("classifies a manual idle-only refusal without a session as not-idle", async () => {
    const { request, calls } = recorder((method) =>
      method === "cron.run" ? { ok: true, ran: false, reason: "not-idle" } : {},
    );
    await expect(
      runScribeNow(
        hostWith(request),
        job({ id: "job-no-session", sessionKey: undefined }),
      ),
    ).rejects.toThrow(/idle|busy|gateway/i);

    expect(calls.some((call) => call.method === "chat.send")).toBe(false);
    const entry = scribeRunHistory("job-no-session")[0]!;
    expect(entry.degraded).toEqual({
      kind: "idle-only-blocked",
      hostReason: "not-idle",
    });
  });
});

describe("three-scribe concurrent stress (actions + fake host)", () => {
  it("serializes once, ongoing and run-now scribes and isolates record totals", async () => {
    const releases = [deferred(), deferred(), deferred()];
    let activeTurns = 0;
    let maxActiveTurns = 0;
    let total = 0;
    let createCount = 0;
    let waitIndex = 0;
    const calls: Call[] = [];
    const beginTurn = () => {
      activeTurns += 1;
      maxActiveTurns = Math.max(maxActiveTurns, activeTurns);
    };
    const endTurn = () => {
      activeTurns -= 1;
    };

    const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      calls.push({ method, params });
      switch (method) {
        case "sessions.create":
          return `s-${++createCount}`;
        case "cron.add":
          return { created: true, job: { id: "job-memory", enabled: true } };
        case "memory-sag.scribes.recordTotal":
          return { total: total++ };
        case "chat.send":
          beginTurn();
          return { runId: "run-once" };
        case "agent.wait":
          await releases[waitIndex++].promise;
          endTurn();
          return { status: "completed" };
        case "cron.run":
          beginTurn();
          return {
            enqueued: true,
            runId: params?.id === "job-memory" ? "run-memory" : "run-consolidation",
          };
        case "cron.runs": {
          const index = params?.runId === "run-memory" ? 1 : 2;
          await releases[index].promise;
          endTurn();
          return { entries: [{ status: "ok" }] };
        }
        default:
          return {};
      }
    });
    const host = hostWith(request);

    const onceSetup = scribeSetup(
      "conversations",
      "once",
      { scope: "active", since: "30d" },
      "UTC",
    );
    const onceAdmission = await startScribe(host, snapshot(), "main", onceSetup, "ONCE", "a-once");

    const memory = scribeById("memory")!;
    const ongoingSetup = scribeSetup(
      "memory",
      "ongoing",
      { schedule: CONVERSATIONS_SCHEDULE },
      "UTC",
    );
    const ongoingAdmission = await startScribe(
      host,
      snapshot({ scribe: memory, status: "available", jobs: [] }),
      "main",
      ongoingSetup,
      "ONGOING",
      "a-ongoing",
    );

    const runNowAdmission = await runScribeNow(
      host,
      job({
        id: "job-cons",
        declarationKey: "knowledge:scribe:claim-consolidation",
        sessionKey: "s-cons",
        payload: { kind: "agentTurn", message: "CONS" },
      }),
      { agentId: "main" },
    );

    expect(activeTurns).toBe(1);
    expect(maxActiveTurns).toBe(1);
    expect(calls.filter((call) => call.method === "chat.send")).toHaveLength(1);
    expect(calls.filter((call) => call.method === "cron.run")).toHaveLength(0);
    expect(ongoingAdmission!.entry.state).toBe("queued");
    expect(runNowAdmission.entry.state).toBe("queued");

    releases[0]!.resolve();
    await vi.waitFor(() => {
      expect(calls.some((call) => call.method === "cron.run" && call.params?.id === "job-memory")).toBe(
        true,
      );
      expect(activeTurns).toBe(1);
    });
    expect(calls.some((call) => call.method === "cron.run" && call.params?.id === "job-cons")).toBe(
      false,
    );

    releases[1]!.resolve();
    await vi.waitFor(() => {
      expect(calls.some((call) => call.method === "cron.run" && call.params?.id === "job-cons")).toBe(
        true,
      );
      expect(activeTurns).toBe(1);
    });

    releases[2]!.resolve();
    await vi.waitFor(() => {
      expect(onceAdmission.entry.state).toBe("succeeded");
      expect(ongoingAdmission!.entry.state).toBe("succeeded");
      expect(runNowAdmission.entry.state).toBe("succeeded");
      expect(activeTurns).toBe(0);
    });

    expect(maxActiveTurns).toBe(1);
    expect(onceAdmission.entry.recordTotalBefore).toBe(0);
    expect(onceAdmission.entry.recordTotalAfter).toBe(1);
    expect(ongoingAdmission!.entry.recordTotalBefore).toBe(2);
    expect(ongoingAdmission!.entry.recordTotalAfter).toBe(3);
    expect(runNowAdmission.entry.recordTotalBefore).toBe(4);
    expect(runNowAdmission.entry.recordTotalAfter).toBe(5);
    expect(calls.filter((call) => call.method === "chat.send")).toHaveLength(1);
  });
});

describe("pause, turn off and repair", () => {
  it("patch-disables an automation, fenced by its revision", async () => {
    const { request, calls } = recorder(() => ({}));
    await setScribePaused(hostWith(request), job({ id: "job-1", configRevision: "rev-1" }), true);
    expect(calls).toEqual([
      {
        method: "cron.update",
        params: { id: "job-1", patch: { enabled: false }, expectedConfigRevision: "rev-1" },
      },
    ]);
    await setScribePaused(hostWith(request), job({ id: "job-1" }), false);
    expect(calls[1]).toEqual({
      method: "cron.update",
      params: { id: "job-1", patch: { enabled: true } },
    });
  });

  it("removes the automation but keeps the conversation", async () => {
    const { request, calls } = recorder(() => ({}));
    await turnOffScribe(hostWith(request), job({ id: "job-4", configRevision: "rev-4" }));
    expect(calls).toEqual([
      {
        method: "cron.remove",
        params: { id: "job-4", expectedConfigRevision: "rev-4" },
      },
    ]);
  });

  it("restores an archived conversation and turns a paused automation back on", async () => {
    const { request, calls } = recorder((method) => (method === "sessions.patch" ? {} : {}));
    const snap = snapshot({
      status: "missing",
      session: { key: "s-arch", displayName: label, archived: true, sessionId: "sid-9" },
      jobs: [job({ id: "job-5", enabled: false, configRevision: "rev-5" })],
    });
    await repairScribe(hostWith(request), snap, snap.jobs[0]!, "main");
    expect(calls).toEqual([
      {
        method: "sessions.patch",
        params: {
          key: "s-arch",
          agentId: "main",
          archived: false,
          expectedSessionId: "sid-9",
        },
      },
      {
        method: "cron.update",
        params: { id: "job-5", patch: { enabled: true }, expectedConfigRevision: "rev-5" },
      },
    ]);
  });

  it("repairs a lost automation in place, keeping its run message", async () => {
    const { request, calls } = recorder(() => ({ id: "job-6", enabled: true }));
    const snap = snapshot({
      status: "on",
      session: { key: "s-1", displayName: label },
      jobs: [job({ id: "job-6", configRevision: "rev-6" })],
    });
    await repairScribe(hostWith(request), snap, snap.jobs[0]!, "main");
    expect(calls[0]!.method).toBe("cron.update");
    expect(calls[0]!.params).toMatchObject({
      id: "job-6",
      patch: {
        enabled: true,
        payload: { kind: "agentTurn", message: "RUN MESSAGE" },
      },
    });
  });
});

describe("update and upgrade", () => {
  it("moves a generated consolidation message to the new schedule's amounts", async () => {
    const consolidation = scribeById("claim-consolidation")!;
    const weekly = runPrompt(
      scribeSetup("claim-consolidation", "ongoing", { schedule: REVIEW_WEEKLY_SCHEDULE }, "UTC"),
    );
    const target = job({
      id: "job-c",
      sessionKey: "s-c",
      sessionTarget: "current",
      schedule: { kind: "cron", expr: REVIEW_WEEKLY_SCHEDULE, tz: "UTC" },
      payload: { kind: "agentTurn", message: weekly },
    });
    const { request, calls } = recorder(() => ({ id: "job-c", enabled: true }));
    const snap = snapshot({
      scribe: consolidation,
      status: "on",
      session: { key: "s-c", displayName: scribeLabel(consolidation) },
      jobs: [target],
    });
    await updateScribe(hostWith(request), snap, target, "main", {
      schedule: { kind: "cron", expr: REVIEW_NIGHTLY_SCHEDULE, tz: "UTC" },
    });
    const patch = calls[0]!.params!.patch as {
      schedule: { expr: string };
      payload: { message: string };
    };
    expect(patch.schedule.expr).toBe(REVIEW_NIGHTLY_SCHEDULE);
    expect(patch.payload.message).toContain("retire 10 written Timelines and review 5 pages");
  });

  it("defaults new automations to idle-only and preserves an owner's explicit false", async () => {
    // Editing a job whose owner turned idle-only off must not put the default back.
    const idleOff = job({ id: "job-idle", idleOnly: false });
    const snap = snapshot({
      status: "on",
      session: { key: "s-1", displayName: label },
      jobs: [idleOff],
    });
    const update = recorder(() => ({ id: "job-idle", enabled: true }));
    await updateScribe(hostWith(update.request), snap, idleOff, "main", {
      runMessage: "EDITED",
    });
    const patch = update.calls[0]!.params!.patch as Record<string, unknown>;
    expect(patch).not.toHaveProperty("idleOnly");
    expect(patch.idleOnly).not.toBe(true);

    // A replacement carries the explicit false into the freshly added automation.
    const turnCreated = job({
      id: "job-turn",
      idleOnly: false,
      sessionKey: "s-other",
      scheduledToolPolicy: { mode: "account" },
    });
    const replaced = snapshot({
      status: "on",
      session: { key: "s-other", displayName: label },
      jobs: [turnCreated],
    });
    const add = recorder((method) =>
      method === "cron.add"
        ? { created: true, job: { id: "job-new", enabled: true } }
        : {},
    );
    await updateScribe(hostWith(add.request), replaced, turnCreated, "main");
    const added = add.calls.find((call) => call.method === "cron.add")!;
    expect(added.params).toMatchObject({ idleOnly: false });
  });

  it("applies an explicit run message override", async () => {
    const target = job({ id: "job-r", sessionKey: "s-1" });
    const snap = snapshot({
      status: "on",
      session: { key: "s-1", displayName: label },
      jobs: [target],
    });
    const { request, calls } = recorder(() => ({ id: "job-r", enabled: true }));
    await updateScribe(hostWith(request), snap, target, "main", { runMessage: "CUSTOM PROMPT" });
    expect(calls[0]!.params).toMatchObject({
      patch: { payload: { kind: "agentTurn", message: "CUSTOM PROMPT" } },
    });
  });

  it("removes replaced automations before adding, carrying saved options and the pause", async () => {
    const turnCreated = job({
      id: "job-turn",
      enabled: false,
      configRevision: "rev-t",
      sessionKey: "s-other",
      scheduledToolPolicy: { mode: "account" },
      failureAlert: { after: 5 },
      activeHours: { start: "09:00", end: "17:00" },
      payload: {
        kind: "agentTurn",
        message: "OLD MESSAGE",
        toolsAllow: ["read"],
        temperature: 0.2,
      },
    });
    const forAnotherConversation = job({
      id: "job-elsewhere",
      sessionTarget: "session:s-gone",
      scheduledToolPolicy: { mode: "trusted" },
    });
    const { request, calls } = recorder((method) => {
      if (method === "cron.add") {
        return { created: true, job: { id: "job-new", enabled: false } };
      }
      return {};
    });
    const snap = snapshot({
      status: "on",
      session: { key: "s-other", displayName: label },
      jobs: [turnCreated, forAnotherConversation],
    });
    await updateScribe(hostWith(request), snap, turnCreated, "main");

    // Every replaced automation is removed before the fresh declaration is added.
    expect(calls.map((call) => call.method)).toEqual([
      "cron.remove",
      "cron.remove",
      "cron.add",
    ]);
    expect(calls[0]!.params).toEqual({
      id: "job-turn",
      expectedConfigRevision: "rev-t",
    });
    expect(calls[1]!.params).toEqual({ id: "job-elsewhere" });
    expect(calls[2]!.params).toMatchObject({
      name: scribeAutomationName(conversations),
      sessionKey: "s-other",
      sessionTarget: "current",
      // A replaced pause carries over when the caller does not force a state.
      enabled: false,
      schedule: turnCreated.schedule,
      failureAlert: { after: 5 },
      activeHours: { start: "09:00", end: "17:00" },
      declarationKey: "knowledge:scribe:conversations",
      payload: {
        toolsAllow: ["read"],
        temperature: 0.2,
        kind: "agentTurn",
        message: "OLD MESSAGE",
      },
    });
  });

  it("flags turn-created automations for an administrator upgrade", () => {
    const trusted = snapshot({ status: "on", jobs: [job()] });
    const turnCreated = snapshot({
      status: "on",
      jobs: [job({ scheduledToolPolicy: { mode: "account" } })],
    });
    expect(replacesTurnCreated(trusted)).toBe(false);
    expect(needsUpgrade(trusted)).toBe(false);
    expect(replacesTurnCreated(turnCreated)).toBe(true);
    expect(needsUpgrade(turnCreated)).toBe(true);
    // A missing session is repaired first, not upgraded.
    expect(needsUpgrade({ ...turnCreated, status: "missing" })).toBe(false);
  });

  it("offers an update for an outdated message, extra jobs or an in-session target", () => {
    const base = {
      status: "on" as const,
      session: { key: "s-1", displayName: label },
    };
    expect(
      needsUpdate(
        snapshot({
          ...base,
          job: job(),
          jobs: [job()],
          runMessage: { state: "outdated", current: "c", options: { scope: "active", since: "30d" } },
        }),
      ),
    ).toBe(true);
    expect(needsUpdate(snapshot({ ...base, job: job(), jobs: [job()] }))).toBe(false);
    expect(
      needsUpdate(snapshot({ ...base, status: "missing", job: job(), jobs: [job()] })),
    ).toBe(false);
    expect(
      needsUpdate(
        snapshot({ ...base, job: job({ state: { runningAtMs: 5 } }), jobs: [job({ state: { runningAtMs: 5 } })] }),
      ),
    ).toBe(false);
    expect(
      needsUpdate(
        snapshot({
          ...base,
          job: job({ sessionTarget: "session:s-1" }),
          jobs: [job({ sessionTarget: "session:s-1" })],
        }),
      ),
    ).toBe(true);
    expect(
      needsUpdate(
        snapshot({
          ...base,
          job: job({ scheduledToolPolicy: { mode: "account" } }),
          jobs: [job({ scheduledToolPolicy: { mode: "account" } })],
        }),
      ),
    ).toBe(false);
    expect(
      needsUpdate(
        snapshot({
          ...base,
          job: job({ payload: { kind: "manual", message: "x" } }),
          jobs: [job({ payload: { kind: "manual", message: "x" } })],
        }),
      ),
    ).toBe(false);
  });
});

describe("host RPC adapter", () => {
  it("centralizes every Scribes RPC name", () => {
    expect(SCRIBE_RPC).toMatchObject({
      sessionsList: "sessions.list",
      sessionsDescribe: "sessions.describe",
      sessionsCreate: "sessions.create",
      sessionsPatch: "sessions.patch",
      cronList: "cron.list",
      cronAdd: "cron.add",
      cronUpdate: "cron.update",
      cronRemove: "cron.remove",
      cronRun: "cron.run",
    });
  });

  it("fails loudly when the host has no request transport", () => {
    expect(() => createScribeHost({ host: {} } as never)).toThrow(/does not provide request/);
  });

  it("forwards requests and extracts the created session key", async () => {
    const { request, calls } = recorder(() => ({ session: { key: "s-made" } }));
    const host = createScribeHost({ host: { request } } as never);
    await expect(host.sessions.create({ agentId: "main" })).resolves.toBe("s-made");
    expect(calls).toEqual([
      { method: "sessions.create", params: { agentId: "main" } },
    ]);
    expect(SCRIBE_RPC.sessionsCreate).toBe("sessions.create");
  });

  it.each([
    [{ key: "s-key" }, "s-key"],
    ["s-string", "s-string"],
    [{ session: { key: "s-nested" } }, "s-nested"],
    [{ nope: true }, undefined],
    [null, undefined],
  ])("reads a session key from %j", async (answer, expected) => {
    const host = createScribeHost({ host: { request: vi.fn(async () => answer) } } as never);
    await expect(host.sessions.create({})).resolves.toBe(expected);
  });
});
