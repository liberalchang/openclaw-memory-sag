import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Check } from "typebox/value";
import { afterEach, describe, expect, it } from "vitest";
import { dateInterval, timeBounds } from "../src/chronicle/temporal-query.js";
import { contract } from "../src/contract.js";
import { createMemorySagService, type MemorySagService } from "../src/service.js";

type Context = Parameters<MemorySagService["handlers"]["status"]>[1];

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()!;
    await cleanup();
  }
});

function setup(): {
  service: MemorySagService;
  priv: Context;
  conv: Context;
  admin: Context;
  remember: (
    ctx: Context,
    text: string,
    more?: Record<string, unknown>,
  ) => Promise<string>;
  savePage: (ctx: Context, input: Record<string, unknown>) => Promise<string>;
} {
  const dir = mkdtempSync(path.join(tmpdir(), "sag-chronicle-"));
  const stateDir = path.join(dir, "state");
  const workspaceDir = path.join(dir, "workspace");
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(workspaceDir, { recursive: true });

  const mockApi = {
    id: "memory-sag",
    pluginConfig: {
      operatorRead: true,
      writesEnabled: true,
      scoring: { provider: "bm25-only" },
    },
    runtime: { stateDir },
    lifecycle: { onDispose: () => {} },
    session: { controls: { registerSessionAction: () => {} } },
    registerTool: () => {},
    registerMemoryCapability: () => {},
    registerLearnContribution: () => {},
    registerService: () => {},
    on: () => {},
  };

  const service = createMemorySagService(mockApi as never);
  cleanups.push(async () => {
    await service.dispose();
    rmSync(dir, { recursive: true, force: true });
  });

  const toolContext = (sessionKey: string, audience: unknown): Context => ({
    source: "tool",
    toolCallId: randomUUID(),
    tool: {
      agentId: "main",
      sessionKey,
      workspaceDir,
      sandboxed: false,
      memoryAudience: audience,
    },
  });

  const priv = toolContext("priv:main", { kind: "owner-private", sessionKey: "priv:main" });
  const conv = toolContext("tg:group:99", {
    kind: "conversation",
    sessionId: "conv-99",
    sessionKey: "tg:group:99",
  });
  const admin: Context = {
    source: "session-action",
    action: { client: { scopes: ["operator.admin"] } },
  };

  const remember = async (ctx: Context, text: string, more: Record<string, unknown> = {}) => {
    const out = await service.handlers.remember(
      {
        requestId: randomUUID(),
        items: [{ kind: "event", text, infer_subject: false, ...more }],
      },
      ctx,
    );
    return out.recordIds[0]!;
  };

  const savePage = async (ctx: Context, input: Record<string, unknown>) => {
    const out = await service.handlers.save_page(
      { requestId: randomUUID(), body: "", ...input } as never,
      ctx,
    );
    return out.id;
  };

  return { service, priv, conv, admin, remember, savePage };
}

const ids = (result: { items: Array<{ record: { id: string } }> }) =>
  result.items.map((item) => item.record.id);

describe("Temporal chronicle: date parsing, day boundaries, and timezones", () => {
  it("parses inclusive intervals and rejects invalid or timezone-less values", () => {
    expect(() => dateInterval("2025-02-29")).toThrow(/real/);
    expect(() => dateInterval("2026-10-04T12:00:00")).toThrow(/timezone/);
    expect(() => timeBounds({ since: "2026-10-05", until: "2026-10-04" })).toThrow(/since/);
    expect(dateInterval("2026-10-04").end).toBe(Date.parse("2026-10-04T23:59:59.999Z"));
    expect(dateInterval("2026-10-04T12:00:00-07:00").start).toBe(
      Date.parse("2026-10-04T19:00:00Z"),
    );
    for (const name of ["timeline", "chronicle_day", "chronicle_since"] as const) {
      expect(contract.operations[name]).toBeDefined();
      expect(contract.operations[name].tool?.name).toMatch(/^sag_/);
      expect(
        (contract.operations[name].input as never as { properties: Record<string, unknown> })
          .properties.kind,
      ).toBeDefined();
    }
    expect(contract.operations.chronicle_last_seen.tool?.name).toBe("sag_chronicle_last_seen");
  });

  it("places instants in the requested IANA day and literal date-only dates in their own day", async () => {
    const f = setup();
    const before = await f.remember(f.priv, "Cross midnight before", {
      occurred_at: "2026-12-01T23:59:59+08:00",
    });
    const after = await f.remember(f.priv, "Cross midnight after", {
      occurred_at: "2026-12-02T00:00:01+08:00",
    });
    const calendar = await f.remember(f.priv, "Literal calendar date", {
      occurred_at: "2026-12-02",
    });

    const shanghaiFirst = await f.service.handlers.chronicle_day(
      { date: "2026-12-01", timezone: "Asia/Shanghai" },
      f.priv,
    );
    expect(ids(shanghaiFirst)).toStrictEqual([before]);

    const shanghaiSecond = await f.service.handlers.chronicle_day(
      { date: "2026-12-02", timezone: "Asia/Shanghai" },
      f.priv,
    );
    expect(ids(shanghaiSecond).toSorted()).toStrictEqual([after, calendar].toSorted());

    const utcFirst = await f.service.handlers.chronicle_day({ date: "2026-12-01" }, f.priv);
    expect(ids(utcFirst).toSorted()).toStrictEqual([before, after].toSorted());

    await expect(
      f.service.handlers.chronicle_day({ date: "2026-02-30" }, f.priv),
    ).rejects.toThrow();
    await expect(
      f.service.handlers.chronicle_day({ date: "2026-12-01", timezone: "Not/AZone" }, f.priv),
    ).rejects.toThrow();
  });

  it("starts weeks on Monday and excludes the adjacent Sunday and Monday", async () => {
    const f = setup();
    const monday = await f.remember(f.priv, "Week monday", { occurred_at: "2026-11-30" });
    const sunday = await f.remember(f.priv, "Week sunday", { occurred_at: "2026-12-06" });
    const previousSunday = await f.remember(f.priv, "Previous sunday", {
      occurred_at: "2026-11-29",
    });
    const nextMonday = await f.remember(f.priv, "Next monday", { occurred_at: "2026-12-07" });

    const week = await f.service.handlers.chronicle_day(
      { date: "2026-12-03", week: true },
      f.priv,
    );
    expect(ids(week).toSorted()).toStrictEqual([monday, sunday].toSorted());
    expect(ids(week)).not.toContain(previousSunday);
    expect(ids(week)).not.toContain(nextMonday);
    const fullWeek = await f.service.handlers.chronicle_day(
      { date: "2026-12-03", week: true },
      f.admin,
    );
    expect(Check(contract.operations.chronicle_day.output, fullWeek)).toBe(true);
  });
});

describe("Temporal chronicle: since ranges, eligibility, and withdrawal", () => {
  it("includes endpoints, covers a whole date-only upper day, and hides withdrawn records", async () => {
    const f = setup();
    const personX = await f.savePage(f.priv, { type: "person", title: "person_x" });
    const day = await f.remember(f.priv, "Event on a calendar day", {
      occurred_at: "2020-05-10",
      entities: [personX],
    });
    const instant = await f.remember(f.priv, "Event at an instant", {
      occurred_at: "2020-05-11T12:00:00Z",
      entities: [personX],
    });

    const sameDay = await f.service.handlers.timeline(
      { since: "2020-05-10", until: "2020-05-10" },
      f.priv,
    );
    expect(ids(sameDay)).toStrictEqual([day]);

    const throughNextDay = await f.service.handlers.timeline(
      { since: "2020-05-10", until: "2020-05-11" },
      f.priv,
    );
    expect(ids(throughNextDay).toSorted()).toStrictEqual([day, instant].toSorted());

    const exactInstant = await f.service.handlers.timeline(
      { since: "2020-05-11T12:00:00Z", until: "2020-05-11T12:00:00Z" },
      f.priv,
    );
    expect(ids(exactInstant)).toStrictEqual([instant]);

    const fromInstantDay = await f.service.handlers.timeline(
      { since: "2020-05-11" },
      f.priv,
    );
    expect(ids(fromInstantDay)).toStrictEqual([instant]);

    await expect(
      f.service.handlers.timeline({ since: "2020-05-12", until: "2020-05-11" }, f.priv),
    ).rejects.toThrow(/since/);

    const current = await f.service.handlers.record({ id: day }, f.priv);
    const corrected = await f.service.handlers.correct(
      {
        requestId: randomUUID(),
        id: day,
        expectedRevision: current.record!.revision,
        expectedHash: current.record!.hash,
        reason: "re-state event",
        replacement: {
          kind: "claim",
          title: "Corrected event",
          body: "Corrected event body",
          claim_kind: "event",
          entities: [personX],
          occurred_at: "2020-05-10",
        },
      },
      f.priv,
    );
    expect(corrected.state).toBe("published");
    expect(corrected.replacementId).toBeTruthy();

    const active = await f.service.handlers.timeline(
      { since: "2020-05-10", until: "2020-05-10" },
      f.priv,
    );
    expect(ids(active)).toStrictEqual([corrected.replacementId]);

    const inactive = await f.service.handlers.timeline(
      { since: "2020-05-10", until: "2020-05-10", eligibility: "include_inactive" },
      f.priv,
    );
    expect(ids(inactive).toSorted()).toStrictEqual([day, corrected.replacementId!].toSorted());

    const withdrawn = await f.remember(f.priv, "Record to withdraw", {
      occurred_at: "2020-05-12",
    });
    const withdrawnRec = await f.service.handlers.record({ id: withdrawn }, f.priv);
    await f.service.handlers.withdraw(
      {
        requestId: randomUUID(),
        id: withdrawn,
        expectedRevision: withdrawnRec.record!.revision,
        expectedHash: withdrawnRec.record!.hash,
        reason: "withdraw it",
      },
      f.priv,
    );
    const historical = await f.service.handlers.timeline(
      { since: "2020-05-10", eligibility: "include_inactive" },
      f.priv,
    );
    expect(ids(historical)).not.toContain(withdrawn);
  });

  it("filters by exact record.type and paginates with a snapshot fence", async () => {
    const f = setup();
    const meetingOne = await f.savePage(f.priv, {
      type: "meeting",
      title: "Meeting one",
      fields: { occurred_at: "2020-05-10" },
    });
    const first = await f.remember(f.priv, "First event", { occurred_at: "2020-05-10" });
    const second = await f.remember(f.priv, "Second event", { occurred_at: "2020-05-11" });

    const meetings = await f.service.handlers.timeline(
      { kind: "meeting", since: "2020-05-01" },
      f.priv,
    );
    expect(ids(meetings)).toStrictEqual([meetingOne]);

    const page = await f.service.handlers.timeline(
      { order: "asc", since: "2020-05-10", limit: 1 },
      f.priv,
    );
    expect(page.total).toBe(3);
    expect(page.nextOffset).toBe(1);
    expect(page.items).toHaveLength(1);

    const next = await f.service.handlers.timeline(
      {
        order: "asc",
        since: "2020-05-10",
        offset: page.nextOffset!,
        snapshot: page.snapshot,
        limit: 1,
      },
      f.priv,
    );
    expect(next.items).toHaveLength(1);
    expect(ids(next)[0]).not.toBe(ids(page)[0]);

    await f.remember(f.priv, "Third event", { occurred_at: "2020-05-12" });
    await expect(
      f.service.handlers.timeline(
        {
          order: "asc",
          since: "2020-05-10",
          offset: page.nextOffset!,
          snapshot: page.snapshot,
        },
        f.priv,
      ),
    ).rejects.toThrow(/changed/);

    const refreshed = await f.service.handlers.timeline(
      { order: "asc", since: "2020-05-10" },
      f.priv,
    );
    expect(refreshed.total).toBe(4);
    expect(ids(refreshed)).toContain(first);
    expect(ids(refreshed)).toContain(second);
  });
});

describe("Temporal chronicle: entity timelines and last seen", () => {
  it("filters by entity and returns the latest eligible dated context", async () => {
    const f = setup();
    const personA = await f.savePage(f.priv, { type: "person", title: "person_a" });
    const personB = await f.savePage(f.priv, { type: "person", title: "person_b" });
    const a1 = await f.remember(f.priv, "Alice first", {
      occurred_at: "2020-05-10",
      entities: [personA],
    });
    const a2 = await f.remember(f.priv, "Alice second", {
      occurred_at: "2020-05-11",
      entities: [personA],
    });
    const b1 = await f.remember(f.priv, "Bobby only", {
      occurred_at: "2020-05-12",
      entities: [personB],
    });

    const alice = await f.service.handlers.timeline({ entity: personA }, f.priv);
    expect(ids(alice).toSorted()).toStrictEqual([a1, a2].toSorted());
    const fullAlice = await f.service.handlers.timeline({ entity: personA }, f.admin);
    expect(Check(contract.operations.timeline.output, fullAlice)).toBe(true);

    const lastBefore = await f.service.handlers.chronicle_last_seen(
      { entity: personA, occurredOnOrBefore: "2020-05-10" },
      f.priv,
    );
    expect(lastBefore.last?.record.id).toBe(a1);
    expect(lastBefore.selection).toStrictEqual({
      timeField: "occurred_at",
      onOrBefore: "2020-05-10",
      eligibility: "current",
    });
    const fullLastBefore = await f.service.handlers.chronicle_last_seen(
      { entity: personA, occurredOnOrBefore: "2020-05-10" },
      f.admin,
    );
    expect(Check(contract.operations.chronicle_last_seen.output, fullLastBefore)).toBe(true);

    const lastAlice = await f.service.handlers.chronicle_last_seen(
      { entity: personA },
      f.priv,
    );
    expect(lastAlice.last?.record.id).toBe(a2);

    const bobbyBefore = await f.service.handlers.chronicle_last_seen(
      { entity: personB, occurredOnOrBefore: "2020-05-11" },
      f.priv,
    );
    expect(bobbyBefore.last).toBeNull();
    expect(bobbyBefore.message).toMatch(/does not establish absence/i);

    const missing = await f.service.handlers.chronicle_last_seen(
      { entity: "missing_entity" },
      f.priv,
    );
    expect(missing.last).toBeNull();
    expect(ids(await f.service.handlers.timeline({ entity: personB }, f.priv))).toStrictEqual([
      b1,
    ]);
  });

  it("keeps occurrence, recording, update, and due dates independent and omits undated records", async () => {
    const f = setup();
    const meeting = await f.savePage(f.priv, {
      type: "meeting",
      title: "Recorded meeting",
      fields: { occurred_at: "2020-05-10" },
    });
    const claim = await f.remember(f.priv, "Occurred claim", { occurred_at: "2020-05-10" });
    const commitment = await f.remember(f.priv, "Commitment task", {
      kind: "commitment",
      occurred_at: "2020-05-10",
      due_at: "2026-10-05",
    });
    const undatedNote = await f.savePage(f.priv, {
      type: "note",
      title: "Undated note",
      body: "No authored occurrence date",
    });

    const occurred = await f.service.handlers.timeline(
      { since: "2020-05-10", until: "2020-05-10" },
      f.priv,
    );
    expect(ids(occurred).toSorted()).toStrictEqual([meeting, claim, commitment].toSorted());
    expect(occurred.items.every((row) => row.date === "2020-05-10")).toBe(true);
    expect(occurred.items.every((row) => row.dateField === "occurred_at")).toBe(true);

    const due = await f.service.handlers.timeline(
      { timeField: "due_at", since: "2026-10-05", until: "2026-10-05" },
      f.priv,
    );
    expect(ids(due)).toStrictEqual([commitment]);

    const all = await f.service.handlers.records({ limit: 100 }, f.admin);
    const recordedAt = all.records.find((r) => r.id === claim)!.recordedAt;
    const recordedDay = recordedAt.slice(0, 10);
    const recorded = await f.service.handlers.timeline(
      { timeField: "recorded_at", since: recordedDay, until: recordedDay },
      f.priv,
    );
    expect(ids(recorded)).toContain(claim);
    expect(ids(recorded)).toContain(undatedNote);

    const notDated = await f.service.handlers.timeline(
      { since: "2000-01-01", until: "2000-01-01" },
      f.priv,
    );
    expect(ids(notDated)).not.toContain(undatedNote);
  });
});

describe("Temporal chronicle: ACL isolation and unprovisioned reads", () => {
  it("never lets a conversation partition read private partition records", async () => {
    const f = setup();
    const privateRecord = await f.remember(f.priv, "Private event", {
      occurred_at: "2020-05-10",
    });

    // An ungranted conversation writes into its own partition, never owner-private.
    const sharedRecord = await f.remember(f.conv, "Conversation event", {
      occurred_at: "2020-05-10",
    });

    const asPrivate = await f.service.handlers.timeline(
      { since: "2020-05-10", until: "2020-05-10" },
      f.priv,
    );
    expect(ids(asPrivate)).toStrictEqual([privateRecord]);
    expect(JSON.stringify(asPrivate)).not.toContain(sharedRecord);

    const asConversation = await f.service.handlers.timeline(
      { since: "2020-05-10", until: "2020-05-10" },
      f.conv,
    );
    expect(ids(asConversation)).toStrictEqual([sharedRecord]);
    expect(JSON.stringify(asConversation)).not.toContain(privateRecord);

    const lastSeen = await f.service.handlers.chronicle_last_seen(
      { entity: "person_missing" },
      f.conv,
    );
    expect(lastSeen.last).toBeNull();
  });

  it("returns empty results for all four tools without provisioning a store", async () => {
    const f = setup();
    const cases: Array<[string, Record<string, unknown>, (r: never) => unknown]> = [
      ["timeline", {}, (r: never) => (r as { total: number }).total],
      ["chronicle_day", { date: "2026-12-01" }, (r: never) => (r as { total: number }).total],
      ["chronicle_since", { since: "2026-12-01" }, (r: never) => (r as { total: number }).total],
      [
        "chronicle_last_seen",
        { entity: "person_missing" },
        (r: never) => (r as { last: unknown }).last,
      ],
    ] as never;
    for (const [name, input, select] of cases) {
      const handler = (f.service.handlers as unknown as Record<string, Function>)[name];
      const result = await handler(input, f.admin);
      expect(Check(contract.operations[name as never].output, result)).toBe(true);
      expect(select(result)).toBe(name === "chronicle_last_seen" ? null : 0);
      const toolResult = await handler(input, f.priv);
      expect(select(toolResult)).toBe(name === "chronicle_last_seen" ? null : 0);
    }

    const status = await f.service.handlers.status({}, f.priv);
    expect(status.initialized).toBe(false);
    const snap = await f.service.handlers.stores_snapshot({}, f.admin);
    expect(snap.stores).toHaveLength(0);

    await expect(
      f.service.handlers.chronicle_day({ date: "2026-12-01", timezone: "Not/AZone" }, f.priv),
    ).rejects.toThrow();
    await expect(f.service.handlers.timeline({ since: "2026-02-30" }, f.priv)).rejects.toThrow();
    await expect(
      f.service.handlers.chronicle_since({} as never, f.priv),
    ).rejects.toThrow();
  });
});
