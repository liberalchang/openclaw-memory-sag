import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { bindLocale } from "../src/control-ui/i18n/index.js";
import {
  checkRunMessage,
  defaultOptions,
  MEMORY_SCHEDULE,
  rescheduledRunMessage,
  REVIEW_NIGHTLY_SCHEDULE,
  REVIEW_WEEKLY_SCHEDULE,
  RUN_WORDINGS,
  runPrompt,
  SCHEDULE_CHOICES,
  scheduleWords,
  SCRIBES,
  scribeById,
  scribeLabel,
  scribeSetup,
  setupIdempotencyKey,
  setupPrompt,
} from "../src/scribes/catalog.js";
import { resultSummary, runText, runsSummary } from "../src/scribes/run-history.js";
import { detectSources, loadScribes, statusFromText, type ScribeJob } from "../src/scribes/state.js";

const job = (overrides: Partial<ScribeJob> = {}): ScribeJob => ({
  id: "job-review",
  declarationKey: "knowledge:scribe:claim-consolidation",
  enabled: true,
  configRevision: "rev-1",
  sessionTarget: "session:agent:main:dock:1",
  schedule: { kind: "cron", expr: "45 3 * * *", tz: "America/Los_Angeles" },
  state: { lastRunStatus: "ok", lastRunAtMs: 1_793_000_000_000 },
  ...overrides,
});
const assistant = (text: string) => ({ role: "assistant", content: [{ type: "text", text }] });
const user = (text: string) => ({ role: "user", content: text });

describe("scribes catalog", () => {
  it("builds the approved per-attempt setup idempotency key", () => {
    expect(setupIdempotencyKey("memory", "agent:main:dock:1", "a1")).toBe(
      "knowledge:scribe:memory:agent:main:dock:1:a1",
    );
  });

  it("writes an ongoing scribe's run message as settings and numbered steps", () => {
    const setup = scribeSetup(
      "conversations",
      "ongoing",
      { scope: "all", since: "90d", schedule: "0 4 * * *" },
      "America/Los_Angeles",
    );
    const runMessage = runPrompt(setup);
    expect(runMessage).toMatch(
      /^Scheduled run of the Knowledge scribe "Learn from conversations"\./,
    );
    expect(runMessage).toContain(
      ["Settings:", "- Conversations: active and archived, from the last 90 days."].join("\n"),
    );
    expect(runMessage).toContain("This run can't change automations");
    expect(runMessage).not.toContain("With the automations tool");
    expect(runMessage, "no JSON in the run message").not.toMatch(/[{}]|```json|SCRIBE_RESULT/);
  });

  it("keeps the default conversation scope and selected Memory sources", () => {
    const once = scribeSetup("conversations", "once", defaultOptions("conversations"), "UTC");
    expect(once.options).toEqual({ scope: "active", since: "30d" });
    const memory = setupPrompt(
      scribeSetup("memory", "once", { sources: ["memory-md", "dreams"] }, "UTC"),
    );
    expect(memory).toContain("- Memory files: MEMORY.md and the Dreaming diary (DREAMS.md).");
    expect(memory).toContain("`Scribe status: done — <one sentence with counts");
    expect(memory).not.toMatch(/Run message|automations tool/);
  });

  it("schedules the Memory scribe for ongoing incremental sync", () => {
    const memory = scribeById("memory")!;
    expect(memory.modes).toEqual(["once", "ongoing"]);
    expect(defaultOptions("memory")).toEqual({
      sources: ["memory-md", "daily-notes"],
      schedule: MEMORY_SCHEDULE,
    });
    expect(MEMORY_SCHEDULE).toBe("15 4 * * *");
    expect(SCHEDULE_CHOICES.memory).toEqual([MEMORY_SCHEDULE]);
    expect(scheduleWords(MEMORY_SCHEDULE)).toBe("daily at 4:15 AM");

    const ongoing = runPrompt(
      scribeSetup("memory", "ongoing", defaultOptions("memory"), "UTC"),
    );
    expect(ongoing).toContain("Each scheduled run re-reads these files");
    expect(ongoing).toContain("sag_search");
    expect(ongoing).toMatch(/idempotent/i);
    expect(ongoing).toMatch(/saved and how many were skipped/i);
    expect(checkRunMessage("memory", ongoing)).toEqual({
      state: "current",
      options: defaultOptions("memory"),
    });

    const once = setupPrompt(scribeSetup("memory", "once", defaultOptions("memory"), "UTC"));
    expect(once).toContain("sag_search");
    expect(once).toMatch(/idempotent/i);
    expect(once).toContain("Never change Memory files.");
  });

  it("moves a generated consolidation run message to the new schedule's run amounts", () => {
    const generated = (schedule: typeof REVIEW_WEEKLY_SCHEDULE | typeof REVIEW_NIGHTLY_SCHEDULE) =>
      runPrompt(scribeSetup("claim-consolidation", "ongoing", { schedule }, "UTC"));
    const weekly = { kind: "cron", expr: REVIEW_WEEKLY_SCHEDULE };
    const nightly = { kind: "cron", expr: REVIEW_NIGHTLY_SCHEDULE };
    const custom = { kind: "cron", expr: "0 6 * * 1" };
    const move = (message: string, from: typeof weekly, to: typeof weekly) =>
      rescheduledRunMessage("claim-consolidation", message, from, to);
    expect(move(generated(REVIEW_WEEKLY_SCHEDULE), weekly, nightly)).toBe(
      generated(REVIEW_NIGHTLY_SCHEDULE),
    );
    // A custom schedule leaves the amounts to the skill, and an offered one brings them back.
    const onCustom = move(generated(REVIEW_WEEKLY_SCHEDULE), weekly, custom);
    expect(onCustom).not.toContain("- Each run:");
    expect(move(onCustom, custom, weekly)).toBe(generated(REVIEW_WEEKLY_SCHEDULE));
    // An edited message, or another scribe's, is kept as it is.
    const edited = `${generated(REVIEW_WEEKLY_SCHEDULE)}\nAlso tidy page titles.`;
    expect(move(edited, weekly, nightly)).toBe(edited);
    expect(rescheduledRunMessage("granola", "Granola message", weekly, nightly)).toBe(
      "Granola message",
    );
  });

  it("writes a Granola prompt that names the meetings and the meeting-ingest work", () => {
    const runMessage = runPrompt(
      scribeSetup("granola", "ongoing", defaultOptions("granola"), "America/Los_Angeles"),
    );
    expect(runMessage).toContain(
      "- Granola meetings: the owner's (recorded by them or with them invited), from the last 7 days.",
    );
    expect(runMessage).toContain(
      'Follow "Learn from Granola" in the "Scribe runs" section of the sag-meeting-ingest skill',
    );
    const once = setupPrompt(
      scribeSetup("granola", "once", { meetings: "all", since: "30d" }, "UTC"),
    );
    expect(once).toContain("Runs once, now, in this turn.");
    expect(once).toContain("including notes others shared, from the last 30 days.");
  });

  it("writes a Slack prompt that names the channels, the opt-ins and the source-ingest work", () => {
    const runMessage = runPrompt(
      scribeSetup("slack", "ongoing", defaultOptions("slack"), "America/Los_Angeles"),
    );
    expect(runMessage).toContain(
      [
        "- Slack channels: every channel the Slack bot is a member of, from the last 7 days.",
        "- Slack user token: not used; read only channels the Slack bot is a member of.",
        "- Direct messages and group DMs: skipped.",
        "- Each run: ingest 6 channels with new messages.",
      ].join("\n"),
    );
    expect(runMessage).toContain(
      'Follow "Learn from Slack" in the "Scribe runs" section of the sag-source-ingest skill',
    );
    expect(checkRunMessage("slack", runMessage)).toEqual({
      state: "current",
      options: { since: "7d", userToken: false, dms: false },
    });
    const opted = { since: "30d", userToken: true, dms: true } as const;
    const once = setupPrompt(scribeSetup("slack", "once", opted, "UTC"));
    expect(once).toContain("Runs once, now, in this turn.");
    expect(once).toContain("- Slack user token: also read every channel the owner's Slack user");
    expect(once).toContain("- Direct messages and group DMs: included.");
    expect(once).not.toContain("Each run:");
    // Every choice the dialog offers is recognized, and an edited one keeps its settings.
    const optedRun = runPrompt(scribeSetup("slack", "ongoing", opted, "UTC"));
    expect(checkRunMessage("slack", optedRun)).toEqual({ state: "current", options: opted });
    expect(checkRunMessage("slack", `${optedRun}\nSkip #random.`)).toEqual({ state: "custom" });
  });

  it("writes a Mail prompt that names the account, sent mail, run amounts and the read-only reader", () => {
    const runMessage = runPrompt(
      scribeSetup("mail", "ongoing", defaultOptions("mail"), "America/Los_Angeles"),
    );
    expect(runMessage).toContain(
      [
        "- Gmail threads: the Gmail account linked in Composio, from the last 7 days, leaving out promotions, social and forums mail.",
        "- Sent mail: also list threads with mail the owner sent, so their own requests and promises are read.",
        "- Each run: ingest 10 threads, triaging at most 80.",
      ].join("\n"),
    );
    expect(runMessage).toContain(
      'Follow "Learn from Mail" in the "Scribe runs" section of the sag-source-ingest skill',
    );
    expect(runMessage).toContain("Read Gmail only through the skill's gmail-read.mjs script");
    expect(runMessage).toContain("never send, draft, label, archive or delete mail.");
    expect(checkRunMessage("mail", runMessage)).toEqual({
      state: "current",
      options: { since: "7d", sent: true },
    });
    const once = setupPrompt(scribeSetup("mail", "once", { since: "today", sent: false }, "UTC"));
    expect(once).toContain("Runs once, now, in this turn.");
    expect(once).toContain("from today on (new mail only)");
    expect(once).toContain("- Sent mail: list only threads with mail the owner received;");
    expect(once).not.toContain("Each run:");
    expect(scribeById("mail")!.plugin).toMatchObject({
      id: "composio",
      catalogPath: "composio/composio",
    });
  });

  // Every choice of each scribe with editable settings, as the start dialog offers them.
  const editableChoices = [
    ...(["active", "all"] as const).flatMap((scope) =>
      (["30d", "90d", "all", "today"] as const).map((since) => ({
        id: "conversations" as const,
        options: { scope, since },
      })),
    ),
    ...(["mine", "all"] as const).flatMap((meetings) =>
      (["7d", "30d", "today"] as const).map((since) => ({
        id: "granola" as const,
        options: { meetings, since },
      })),
    ),
    ...(["7d", "30d", "today"] as const).flatMap((since) =>
      [true, false].map((sent) => ({ id: "mail" as const, options: { since, sent } })),
    ),
    ...(["7d", "30d", "today"] as const).flatMap((since) =>
      [false, true].flatMap((userToken) =>
        [false, true].map((dms) => ({ id: "slack" as const, options: { since, userToken, dms } })),
      ),
    ),
  ];

  it("reads back the settings of every run message it generates", () => {
    for (const { id, options } of editableChoices) {
      const message = runPrompt(scribeSetup(id, "ongoing", options as never, "America/New_York"));
      expect(checkRunMessage(id, message)).toEqual({ state: "current", options });
    }
  });

  it("changes generated run messages only together with RUN_WORDINGS", () => {
    const messages = [
      ...editableChoices.map(({ id, options }) =>
        runPrompt(scribeSetup(id, "ongoing", options as never, "UTC")),
      ),
      ...([REVIEW_WEEKLY_SCHEDULE, REVIEW_NIGHTLY_SCHEDULE] as const).map((schedule) =>
        runPrompt(scribeSetup("claim-consolidation", "ongoing", { schedule }, "UTC")),
      ),
    ];
    const digest = createHash("sha256").update(messages.join("\n\u0000\n")).digest("hex");
    // A changed digest means existing scribes' run messages no longer read as generated, so the
    // Scribes page can't read or change their settings. Add the replaced wording to RUN_WORDINGS
    // in src/scribes/catalog.ts (unless only new choices were added), then update this digest.
    expect(digest).toBe("8b937fcfeb61a19c93452467f2682fd95d64f7a3c66e669a5a82385437db31c0");
  });

  it("sends every scribe to a skill this plugin ships", () => {
    const expected: Record<
      string,
      { skill: string; step: string }
    > = {
      "claim-consolidation": {
        skill: "sag-claim-consolidation",
        step: 'the "Scribe runs" section of the sag-claim-consolidation skill',
      },
      conversations: {
        skill: "sag-ingest",
        step: 'Follow "Learn from conversations" in the "Scribe runs" section of the sag-ingest skill',
      },
      granola: {
        skill: "sag-meeting-ingest",
        step: 'Follow "Learn from Granola" in the "Scribe runs" section of the sag-meeting-ingest skill',
      },
      mail: {
        skill: "sag-source-ingest",
        step: 'Follow "Learn from Mail" in the "Scribe runs" section of the sag-source-ingest skill',
      },
      memory: {
        skill: "sag-ingest",
        step: 'Follow "Learn from Memory" in the "Scribe runs" section of the sag-ingest skill',
      },
      slack: {
        skill: "sag-source-ingest",
        step: 'Follow "Learn from Slack" in the "Scribe runs" section of the sag-source-ingest skill',
      },
    };
    for (const scribe of SCRIBES) {
      const setup = setupPrompt(
        scribeSetup(scribe.id, "once", defaultOptions(scribe.id), "UTC"),
      );
      const prompts = [setup];
      if (scribe.modes.includes("ongoing")) {
        prompts.push(
          runPrompt(scribeSetup(scribe.id, "ongoing", defaultOptions(scribe.id), "UTC")),
        );
      }
      for (const prompt of prompts) {
        // The prompt names this plugin's skill, never a host plugin's skill or tools.
        expect(prompt).toContain(expected[scribe.id]!.step);
        expect(prompt).not.toMatch(/knowledge[_-]/i);
        expect(prompt).not.toContain("skills_read");
        expect(prompt).not.toContain("missing plugin");
      }
      expect(setup).toContain(`The ${expected[scribe.id]!.skill} skill does the work`);
    }
  });

  it("keeps only the source constraints in the conversations and memory work steps", () => {
    const memory = setupPrompt(
      scribeSetup("memory", "once", { sources: ["memory-md", "daily-notes"] }, "UTC"),
    );
    expect(memory).toContain("MEMORY.md");
    expect(memory).toContain("memory/YYYY-MM-DD.md");
    expect(memory).toContain("Never change Memory files.");
    expect(memory).toContain("0 files");
    expect(memory).toContain("never invent content");

    const conversations = runPrompt(
      scribeSetup("conversations", "ongoing", defaultOptions("conversations"), "UTC"),
    );
    expect(conversations).toContain("Settings scope and time range");
    expect(conversations).toContain("from the last 30 days");
    expect(conversations).toContain("0 conversations");
    expect(conversations).toContain("never invent content");
  });

  it("recognizes run messages earlier wordings generated and keeps edited ones", () => {
    const cron = (expr: string) => ({ kind: "cron", expr });
    const runMessage = (id: "claim-consolidation" | "granola", options: object) =>
      runPrompt(scribeSetup(id, "ongoing", options as never, "UTC"));
    const generated = (
      id: "claim-consolidation" | "granola",
      options: object,
      wording: (typeof RUN_WORDINGS)[number],
      amounts = true,
    ) => runPrompt(scribeSetup(id, "ongoing", options as never, "UTC"), wording, amounts);
    const weekly = defaultOptions("claim-consolidation");
    const current = runMessage("claim-consolidation", weekly);
    const nightly = runMessage("claim-consolidation", { schedule: REVIEW_NIGHTLY_SCHEDULE });
    expect(current).toContain("Timelines retired and left; pages reviewed, changed");
    expect(current).toContain("- Each run: retire 15 written Timelines and review 6 pages.");
    expect(nightly).toContain("- Each run: retire 10 written Timelines and review 5 pages.");

    // Every wording a released message was generated from still reads as generated.
    for (const wording of RUN_WORDINGS.slice(0, -1)) {
      const message = generated("claim-consolidation", weekly, wording);
      expect(message).not.toBe(current);
      expect(checkRunMessage("claim-consolidation", message)).toEqual({
        state: "outdated",
        current,
        options: weekly,
      });
    }

    // The 0.2.4 wording is frozen: it names the host skills and carries the missing-skill guard.
    const legacyWording = RUN_WORDINGS.at(-2)!;
    const legacy = generated("claim-consolidation", weekly, legacyWording);
    expect(legacy).toContain("knowledge-claim-consolidation");
    expect(legacy).toContain("missing plugin: Knowledge");
    expect(legacy).not.toContain("sag-claim-consolidation");
    expect(checkRunMessage("claim-consolidation", legacy)).toEqual({
      state: "outdated",
      current,
      options: weekly,
    });

    // Consolidation before run amounts named took them from the schedule it ran on.
    const beforeAmountsWording = RUN_WORDINGS.find(
      (wording) => !wording.amounts && wording.rules !== undefined,
    )!;
    const beforeAmounts = generated("claim-consolidation", weekly, beforeAmountsWording);
    expect(beforeAmounts).not.toContain("Each run:");
    expect(
      checkRunMessage("claim-consolidation", beforeAmounts, cron(REVIEW_NIGHTLY_SCHEDULE)),
    ).toMatchObject({ state: "outdated", current: nightly });
    expect(
      checkRunMessage("claim-consolidation", beforeAmounts, cron(REVIEW_WEEKLY_SCHEDULE)),
    ).toMatchObject({ state: "outdated", current });
    // A custom schedule gets no amounts: a message generated for one is already current.
    const onCustom = runPrompt(
      scribeSetup("claim-consolidation", "ongoing", weekly, "UTC"),
      undefined,
      false,
    );
    expect(onCustom).not.toContain("Each run:");
    expect(checkRunMessage("claim-consolidation", onCustom, { kind: "every" })).toMatchObject({
      state: "current",
    });

    // An edited message from an earlier wording is offered the current one, keeping its settings.
    expect(checkRunMessage("claim-consolidation", `${legacy}\nTidy titles.`)).toEqual({
      state: "differs",
      current,
    });
    expect(checkRunMessage("claim-consolidation", `${current}\nTidy titles.`)).toEqual({
      state: "custom",
    });
    expect(
      checkRunMessage(
        "claim-consolidation",
        current.replace("retire 15 written Timelines", "retire 3 written Timelines"),
      ),
    ).toEqual({ state: "custom" });

    const granola = runMessage("granola", { meetings: "all", since: "today" });
    expect(granola).toContain("- Each run: ingest 4 meetings.");
    // A Granola message from before run amounts upgrades unedited, keeping its meeting settings.
    const granolaBeforeAmounts = generated(
      "granola",
      { meetings: "all", since: "today" },
      beforeAmountsWording,
    );
    expect(granolaBeforeAmounts).not.toContain("Each run:");
    expect(checkRunMessage("granola", granolaBeforeAmounts)).toEqual({
      state: "outdated",
      current: granola,
      options: { meetings: "all", since: "today" },
    });
    // A once run ingests everything pending; only scheduled runs carry a target.
    expect(
      setupPrompt(scribeSetup("granola", "once", defaultOptions("granola"), "UTC")),
    ).not.toContain("Each run:");
    // Granola runs gained the needs-attention rule; a message from before it is upgraded.
    expect(granola).toContain("end with `Scribe status: needs attention — <why>` instead.");
    const beforeAttentionWording = RUN_WORDINGS.find(
      (wording) => !wording.amounts && !wording.rules && !wording.work,
    )!;
    const beforeAttention = generated(
      "granola",
      { meetings: "all", since: "today" },
      beforeAttentionWording,
    );
    expect(checkRunMessage("granola", beforeAttention)).toEqual({
      state: "outdated",
      current: granola,
      options: { meetings: "all", since: "today" },
    });
    expect(checkRunMessage("granola", `${granola}\nAlso tag speakers.`)).toEqual({
      state: "custom",
    });
    expect(checkRunMessage("granola", `${granolaBeforeAmounts}\nAlso tag speakers.`)).toEqual({
      state: "differs",
      current: granola,
    });
    expect(
      checkRunMessage(
        "granola",
        granola.replace("ingest 4 meetings", "ingest 2 meetings") + "\nAlso tag speakers.",
      ),
    ).toEqual({ state: "custom" });
  });

  it("reads a status line tolerantly", () => {
    const cases: [string, string?, string?][] = [
      ["Filed.\nScribe status: on — 9 filed, 2 left", "on", "9 filed, 2 left"],
      ["**Scribe status:** Done – 12 saved", "done", "12 saved"],
      ["`Scribe status: failed - not writable`", "failed", "not writable"],
      ["_Scribe status: on — next run America/Los_Angeles_", "on", "next run America/Los_Angeles"],
      ["scribe status: on", "on", ""],
      ["Scribe status: needs attention — 3 left pending", "needs-attention", "3 left pending"],
      ["Scribe status: maybe — x"],
      ["All done."],
    ];
    for (const [text, state, summary] of cases) {
      expect(statusFromText(text), text).toEqual(state ? { state, summary } : undefined);
    }
  });
});

describe("scribes state", () => {
  // One conversations scribe loaded through fake Gateway reads.
  async function conversationsScribe(world: {
    session?: { key: string; displayName: string; archived?: boolean; status?: string };
    job?: ScribeJob;
    messages?: unknown[];
  }) {
    const label = "Scribe · Learn from conversations";
    const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      if (method === "cron.list") {
        return {
          jobs: world.job
            ? [{ ...world.job, declarationKey: "knowledge:scribe:conversations" }]
            : [],
        };
      }
      if (method === "sessions.list") {
        return { sessions: params?.search === label && world.session ? [world.session] : [] };
      }
      if (method === "sessions.describe") {
        return { session: world.session?.key === params?.key ? world.session : null };
      }
      return { messages: world.messages ?? [] };
    });
    const snapshots = await loadScribes({ request } as never, "main");
    return snapshots.find((snapshot) => snapshot.scribe.id === "conversations")!;
  }
  const session = { key: "agent:main:dock:1", displayName: "Scribe · Learn from conversations" };
  const result = (state: string) => assistant(`Scribe status: ${state} — x`);
  const start = user("Set up the Knowledge scribe, as edited by hand.");

  it("reads the newest status line from assistant messages", async () => {
    const snapshot = await conversationsScribe({
      session,
      messages: [
        assistant("Scribe status: on — old"),
        user("Scribe status: failed — quoted"),
        assistant("Read 12 conversations.\n**Scribe status:** done — 12 saved"),
        assistant("No status here."),
      ],
    });
    expect(snapshot.result).toEqual({ state: "done", summary: "12 saved" });
    expect(
      (await conversationsScribe({ session, messages: [assistant("none")] })).result,
    ).toBeUndefined();
  });

  it("derives Available, Starting, On, Paused, Failing, Done and Missing", async () => {
    const archived = { ...session, archived: true };
    const cases: [Parameters<typeof conversationsScribe>[0], string][] = [
      [{}, "available"],
      [{ session }, "available"],
      [{ session, messages: [start] }, "starting"],
      [{ session: { ...session, status: "interrupted" }, messages: [start] }, "failing"],
      [{ session, job: job() }, "on"],
      [{ session, job: job({ enabled: false }) }, "paused"],
      [{ session, job: job(), messages: [result("failed")] }, "failing"],
      [{ session, job: job(), messages: [result("needs attention")] }, "attention"],
      [{ session, messages: [result("needs attention")] }, "failing"],
      [{ session, job: job({ enabled: false }), messages: [result("failed")] }, "paused"],
      [{ session, job: job({ state: { consecutiveErrors: 2 } }) }, "failing"],
      [
        {
          session,
          job: job({ enabled: false, state: { autoDisabled: { reason: "consecutive-failures" } } }),
        },
        "failing",
      ],
      [{ session, messages: [result("done")] }, "done"],
      [{ session, messages: [result("failed")] }, "failing"],
      [{ session, messages: [result("on")] }, "available"],
      [{ session: archived, job: job() }, "missing"],
      [{ job: job() }, "missing"],
      [{ session: archived }, "available"],
      [{ session, messages: [result("on"), start] }, "starting"],
    ];
    for (const [world, status] of cases) {
      expect((await conversationsScribe(world)).status, JSON.stringify(world)).toBe(status);
    }
  });

  it("finds an automated scribe's conversation by key and others by display name", async () => {
    const review = scribeById("claim-consolidation")!,
      memory = scribeById("memory")!;
    const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      if (method === "cron.list") {
        return {
          jobs: [
            job({ sessionTarget: "session:s-review" }),
            { id: "other", declarationKey: "something:else", enabled: true },
          ],
          hasMore: false,
          nextOffset: null,
        };
      }
      if (method === "sessions.list") {
        const rows: Record<string, unknown[]> = {
          [scribeLabel(review)]: [{ key: "s-review", displayName: scribeLabel(review) }],
          [scribeLabel(memory)]: [
            { key: "s-memory-old", displayName: scribeLabel(memory), archived: true },
            { key: "s-memory", displayName: scribeLabel(memory) },
          ],
        };
        return { sessions: typeof params?.search === "string" ? (rows[params.search] ?? []) : [] };
      }
      if (method === "sessions.describe") {
        const row = { key: "s-review", displayName: scribeLabel(review) };
        return { session: params?.key === "s-review" ? row : null };
      }
      if (method === "chat.history") {
        return params?.sessionKey === "s-memory"
          ? {
              messages: [
                user(setupPrompt(scribeSetup("memory", "once", { sources: ["memory-md"] }, "UTC"))),
                assistant("Saved what Memory knew.\nScribe status: done — Saved 4"),
              ],
            }
          : { messages: [] };
      }
      throw new Error(`unexpected ${method}`);
    });
    const snapshots = await loadScribes({ request } as never, "main");
    expect(snapshots.map((s) => [s.scribe.id, s.status, s.session?.key, s.job?.id])).toEqual([
      ["claim-consolidation", "on", "s-review", "job-review"],
      ["conversations", "available", undefined, undefined],
      ["granola", "available", undefined, undefined],
      ["mail", "available", undefined, undefined],
      ["memory", "done", "s-memory", undefined],
      ["slack", "available", undefined, undefined],
    ]);
    expect(snapshots.find((s) => s.scribe.id === "memory")!.result).toEqual({
      state: "done",
      summary: "Saved 4",
    });
    // This plugin cannot project the run's writes, so the snapshot says so explicitly.
    expect(
      snapshots.find((s) => s.scribe.id === "memory")!.savedRecordsUnavailable,
    ).toBe(true);
    expect(
      snapshots.find((s) => s.scribe.id === "claim-consolidation")!.savedRecordsUnavailable,
    ).toBeUndefined();
    expect(request).toHaveBeenCalledWith("sessions.list", {
      agentId: "main",
      search: scribeLabel(memory),
      archived: "all",
      limit: 20,
    });
    expect(request).toHaveBeenCalledWith("cron.list", {
      agentId: "main",
      includeDisabled: true,
      limit: 200,
      offset: 0,
    });
  });

  it("pairs an automated scribe with its target conversation by key, even renamed", async () => {
    const label = "Scribe · Learn from conversations";
    const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      if (method === "cron.list") {
        const key = "knowledge:scribe:conversations";
        return {
          jobs: [
            {
              ...job({ id: "old", enabled: false }),
              declarationKey: key,
              sessionTarget: "session:s-old",
            },
            { ...job({ id: "mine" }), declarationKey: key, sessionTarget: "session:s-owner" },
          ],
        };
      }
      if (method === "sessions.list") {
        return {
          sessions: params?.search === label ? [{ key: "s-newer", displayName: label }] : [],
        };
      }
      if (method === "sessions.describe") {
        return {
          session: params?.key === "s-owner" ? { key: "s-owner", displayName: "renamed" } : null,
        };
      }
      return { messages: [] };
    });
    const snapshots = await loadScribes({ request } as never, "main");
    const conversations = snapshots.find((snapshot) => snapshot.scribe.id === "conversations")!;
    expect([conversations.session?.key, conversations.job?.id, conversations.status]).toEqual([
      "s-owner",
      "mine",
      "on",
    ]);
  });

  it("walks every page of cron.list", async () => {
    const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      if (method === "cron.list") {
        return params?.offset === 0
          ? {
              jobs: [{ ...job({ sessionTarget: "session:s-review" }) }],
              hasMore: true,
              nextOffset: 100,
            }
          : {
              jobs: [
                {
                  id: "job-conv",
                  declarationKey: "knowledge:scribe:conversations",
                  enabled: true,
                  sessionTarget: "session:s-conv",
                  schedule: { kind: "cron", expr: "0 4 * * *" },
                  state: {},
                },
              ],
              hasMore: false,
              nextOffset: null,
            };
      }
      if (method === "sessions.describe") {
        const rows: Record<string, { key: string; displayName: string }> = {
          "s-review": {
            key: "s-review",
            displayName: scribeLabel(scribeById("claim-consolidation")!),
          },
          "s-conv": {
            key: "s-conv",
            displayName: scribeLabel(scribeById("conversations")!),
          },
        };
        return { session: rows[String(params?.key)] ?? null };
      }
      return { messages: [], sessions: [] };
    });
    const snapshots = await loadScribes({ request } as never, "main");
    expect(request).toHaveBeenCalledWith("cron.list", {
      agentId: "main",
      includeDisabled: true,
      limit: 200,
      offset: 0,
    });
    expect(request).toHaveBeenCalledWith("cron.list", {
      agentId: "main",
      includeDisabled: true,
      limit: 200,
      offset: 100,
    });
    const review = snapshots.find((snapshot) => snapshot.scribe.id === "claim-consolidation")!;
    const conversations = snapshots.find((snapshot) => snapshot.scribe.id === "conversations")!;
    expect([review.session?.key, review.job?.id, review.status]).toEqual([
      "s-review",
      "job-review",
      "on",
    ]);
    expect([conversations.session?.key, conversations.job?.id]).toEqual(["s-conv", "job-conv"]);
  });

  it("reads a fresh-session job's status from its latest run unless a later turn answered", async () => {
    const label = "Scribe · Learn from conversations";
    const load = async (conversation: unknown[]) => {
      const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
        if (method === "cron.list") {
          const current = { sessionTarget: "current", sessionKey: "s-owner" };
          return { jobs: [{ ...job(current), declarationKey: "knowledge:scribe:conversations" }] };
        }
        if (method === "sessions.describe") {
          return {
            session: params?.key === "s-owner" ? { key: "s-owner", displayName: label } : null,
          };
        }
        if (method === "sessions.list") {
          return { sessions: [] };
        }
        if (method === "cron.runs") {
          const run = { ts: 2_000, runAtMs: 1_000, runId: "r1", sessionKey: "s-run" };
          return { entries: [run] };
        }
        // The run's transcript, kept after its session is cleaned up.
        if (method === "cron.history" && params?.runId === "r1") {
          return { messages: [assistant("Scribe status: failed — store is read-only")] };
        }
        if (method === "chat.history") {
          return { messages: params?.sessionKey === "s-owner" ? conversation : [] };
        }
        throw new Error(`unexpected ${method}`);
      });
      const snapshots = await loadScribes({ request } as never, "main");
      return snapshots.find((snapshot) => snapshot.scribe.id === "conversations")!;
    };
    const setup = { ...user("Set up"), timestamp: 500 };
    const failed = await load([setup, assistant("Scribe status: on — set up")]);
    expect([failed.session?.key, failed.status, failed.result?.summary]).toEqual([
      "s-owner",
      "failing",
      "store is read-only",
    ]);
    const repair = { ...user("Repair the Knowledge scribe"), timestamp: 1_500 };
    const repaired = await load([repair, assistant("Scribe status: on — repaired")]);
    // The repair decides the state; the shown result stays the run's.
    expect([repaired.status, repaired.result?.summary]).toEqual(["on", "store is read-only"]);
  });

  it("detects conversation counts and MEMORY.md, omitting what it cannot read", async () => {
    const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      if (method === "sessions.list") {
        return params?.archived
          ? { sessions: [], count: 1 }
          : { sessions: [], count: 1, totalCount: 148 };
      }
      if (method === "plugins.inspect") {
        return { plugin: { installed: true, enabled: true }, mcpAuth: [{ state: "authorized" }] };
      }
      if (method === "channels.status") {
        throw new Error("missing scope");
      }
      return { files: [{ name: "MEMORY.md", missing: false, size: 4096 }] };
    });
    expect(await detectSources({ request } as never, "main")).toEqual({
      activeConversations: 148,
      memoryFile: { size: 4096 },
      // Composio declares no sign-in the page can read: installed and on is ready.
      plugins: { composio: "ready", granola: "ready" },
    });
    const failing = vi.fn(async () => {
      throw new Error("missing scope");
    });
    expect(await detectSources({ request: failing } as never, "main")).toEqual({});
  });
});

describe("run history projections", () => {
  beforeEach(() => {
    bindLocale({ locale: "en" });
  });

  const snapshot = (over: Record<string, unknown> = {}) =>
    ({
      scribe: scribeById("conversations")!,
      status: "on",
      jobs: [],
      ...over,
    }) as never;

  it("summarizes recent runs by failure, skip and success", () => {
    expect(runsSummary([])).toBe("");
    expect(runsSummary([{ ts: 1 }, { ts: 2 }])).toBe("2 recent runs, all succeeded");
    expect(runsSummary([{ ts: 1 }])).toBe("1 recent run, all succeeded");
    expect(runsSummary([{ ts: 1, status: "error" }, { ts: 2 }])).toBe(
      "1 of 2 recent runs failed",
    );
    expect(runsSummary([{ ts: 1, status: "skipped" }, { ts: 2 }])).toBe(
      "1 of 2 recent runs skipped",
    );
    // An error outranks a skip in the headline.
    expect(
      runsSummary([
        { ts: 1, status: "skipped" },
        { ts: 2, status: "error" },
        { ts: 3, completionStatus: "failed" },
        { ts: 4 },
      ]),
    ).toBe("2 of 4 recent runs failed");
    // A scheduler-ok turn whose reported status line failed counts as failed, not all succeeded.
    expect(
      runsSummary([
        {
          ts: 1,
          status: "ok",
          summary: "Scribe status: failed — sag_status → RegistryClient has been disposed",
        },
      ]),
    ).toBe("1 of 1 recent run failed");
  });

  it("shows saved counts, unknown saves and the reported summary", () => {
    expect(resultSummary(snapshot({ result: { state: "done", summary: "x" } }))).toBe(
      "Couldn’t check what was saved",
    );
    expect(
      resultSummary(
        snapshot({
          result: { state: "done", summary: "x" },
          savedRecords: { count: 0, kind: "claims", morePossible: false },
        }),
      ),
    ).toBe("No saves found for this run");
    expect(
      resultSummary(
        snapshot({
          result: { state: "on", summary: "x" },
          savedRecords: { count: 3, kind: "claims", morePossible: false },
        }),
      ),
    ).toBe("3 claims saved");
    expect(
      resultSummary(
        snapshot({
          result: { state: "done", summary: "x" },
          savedRecords: { count: 1, kind: "records", morePossible: true },
        }),
      ),
    ).toBe("At least 1 record saved");
    expect(
      resultSummary(snapshot({ result: { state: "failed", summary: "broke" } })),
    ).toBe("broke");
  });

  it("renders run text from the status line and failures", () => {
    expect(runText({ ts: 1, status: "skipped" })).toBe("Skipped");
    expect(runText({ ts: 1, summary: "Scribe status: on — 4 saved" })).toBe(
      "Scribe reported: 4 saved",
    );
    expect(runText({ ts: 1, summary: "All good." })).toBe("Scribe reported: All good.");
    expect(runText({ ts: 1 })).toBe("Finished");
  });

  it("renders the run copy in zh-CN", () => {
    bindLocale({ locale: "zh-CN" });
    try {
      expect(runsSummary([{ ts: 1 }])).toBe("最近 1 次运行全部成功");
      expect(runsSummary([{ ts: 1, status: "error" }, { ts: 2 }])).toBe(
        "最近 2 次运行中 1 次失败",
      );
      expect(
        resultSummary(
          snapshot({
            result: { state: "done", summary: "x" },
            savedRecords: { count: 3, kind: "claims", morePossible: false },
          }),
        ),
      ).toBe("已保存 3 条断言");
      expect(resultSummary(snapshot({ result: { state: "done", summary: "x" } }))).toBe(
        "无法确认已保存的内容",
      );
      expect(runText({ ts: 1, status: "skipped" })).toBe("已跳过");
    } finally {
      bindLocale({ locale: "en" });
    }
  });
});

describe("plugin readiness", () => {
  // Slack is installed with no readable account state, and Composio is installed and on (its
  // sign-in is checked by runs), so only Granola's readiness varies.
  const read = async (answer: () => unknown) => {
    const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      if (method === "plugins.inspect") {
        return params?.pluginId === "slack" || params?.pluginId === "composio"
          ? { plugin: { installed: true, enabled: true } }
          : answer();
      }
      if (method === "sessions.list") {
        return { sessions: [], count: 0 };
      }
      if (method === "agents.files.list") {
        return { files: [] };
      }
      throw new Error(`unexpected ${method}`);
    });
    const detection = await detectSources({ request } as never, "main");
    expect(request).toHaveBeenCalledWith("plugins.inspect", {
      pluginId: scribeById("granola")!.plugin!.id,
    });
    const { composio, ...others } = detection.plugins ?? {};
    expect(composio).toBe("ready");
    return Object.keys(others).length ? others : undefined;
  };

  it("maps plugins.inspect to missing, disabled, needs sign-in and ready", async () => {
    const plugin = (installed: boolean, enabled: boolean) => ({ installed, enabled });
    expect(await read(() => ({ plugin: plugin(false, false) }))).toEqual({ granola: "missing" });
    expect(await read(() => ({ plugin: plugin(true, false) }))).toEqual({ granola: "disabled" });
    expect(
      await read(() => ({
        plugin: plugin(true, true),
        mcpAuth: [{ serverName: "granola", state: "requires-authorization" }],
      })),
    ).toEqual({ granola: "needs-sign-in" });
    expect(
      await read(() => ({
        plugin: plugin(true, true),
        mcpAuth: [{ serverName: "granola", state: "authorized" }],
      })),
    ).toEqual({ granola: "ready" });
  });

  it("reads an unknown plugin as missing and any other failure as unknown", async () => {
    expect(
      await read(() => {
        throw Object.assign(new Error('Plugin "granola" not found.'), {
          gatewayCode: "INVALID_REQUEST",
        });
      }),
    ).toEqual({ granola: "missing" });
    expect(
      await read(() => {
        throw Object.assign(new Error("missing scope"), { gatewayCode: "UNAUTHORIZED" });
      }),
    ).toBeUndefined();
  });
});

describe("Slack readiness", () => {
  const status = (account?: Record<string, unknown>) => ({
    channelAccounts: { slack: account ? [{ accountId: "default", ...account }] : [] },
    channelDefaultAccountId: { slack: "default" },
  });
  const read = async (channels: () => unknown) => {
    const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      if (method === "plugins.inspect") {
        return { plugin: { installed: true, enabled: true } };
      }
      if (method === "channels.status") {
        expect(params).toEqual({ channel: "slack" });
        return channels();
      }
      return { sessions: [], files: [] };
    });
    const detection = await detectSources({ request } as never, "main");
    return { slack: detection.plugins?.slack, tokens: detection.tokens };
  };
  const running = { enabled: true, configured: true, running: true };

  const has = (bot: boolean, userToken: boolean) => ({
    botTokenStatus: bot ? "available" : "missing",
    userTokenStatus: userToken ? "available" : "missing",
  });
  // A user-only account (no bot token) is ready and says it has no bot token.
  it.each([
    [{ running: false }, "needs-sign-in", undefined],
    [{ configured: false }, "needs-sign-in", undefined],
    [has(true, false), "ready", { bot: true, user: false }],
    [has(true, true), "ready", { bot: true, user: true }],
    [has(false, true), "ready", { bot: false, user: true }],
  ] as const)("reads Slack account %j as %s with tokens %j", async (account, slack, tokens) => {
    expect(await read(() => status({ ...running, ...account }))).toEqual({
      slack,
      tokens: tokens && { slack: tokens },
    });
  });

  it("needs a Slack account, and leaves Slack unknown when channels.status can't be read", async () => {
    expect(await read(() => status())).toEqual({ slack: "needs-sign-in", tokens: undefined });
    const unreadable = () => {
      throw new Error("missing scope");
    };
    expect(await read(unreadable)).toEqual({ slack: undefined, tokens: undefined });
  });
});
