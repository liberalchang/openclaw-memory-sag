/* @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import controlUiPlugin from "../src/control-ui/control-ui.js";
import { enMessages } from "../src/control-ui/i18n/en.js";
import { zhCnMessages } from "../src/control-ui/i18n/zh-CN.js";
import { resetScribeSchedulerForTests, scribeRunHistory, submitScribeRun } from "../src/scribes/scheduler.js";
import { SCRIBE_SKILL_RPC } from "../src/scribes/skills.js";
import {
  CONVERSATIONS_SCHEDULE,
  defaultOptions,
  GRANOLA_SCHEDULE,
  REVIEW_NIGHTLY_SCHEDULE,
  REVIEW_WEEKLY_SCHEDULE,
  runPrompt,
  SCRIBES,
  scribeSetup,
  type ScribeId,
} from "../src/scribes/catalog.js";
import type { ScribeJob, ScribeSession, ScribeSnapshot } from "../src/scribes/state.js";

type Call = { method: string; params: Record<string, unknown> };

type World = {
  jobs?: ScribeJob[];
  sessions?: Record<string, ScribeSession>;
  messages?: Record<string, unknown[]>;
  pluginAnswers?: Record<string, unknown>;
  runs?: Array<Record<string, unknown>>;
  runsByJob?: Record<string, Array<Record<string, unknown>>>;
  cronHistory?: Record<string, unknown[]>;
  cronListFailures?: number;
  cronRunsFail?: boolean;
  cronUpdateFails?: boolean;
  cronRunAnswer?: unknown;
  cronRunHandler?: (params: Record<string, unknown>) => Promise<unknown> | unknown;
  cronUpdateHandler?: (params: Record<string, unknown>) => Promise<unknown> | unknown;
  canWrite?: boolean;
  writesEnabled?: boolean;
  readOnly?: boolean;
  locale?: string;
  /** Total records the plugin's recordTotal RPC answers with. */
  recordTotal?: number;
};

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const assistant = (text: string) => ({ role: "assistant", content: [{ type: "text", text }] });
const user = (text: string) => ({ role: "user", content: text });
const generated = (id: ScribeId) =>
  runPrompt(
    scribeSetup(id, "ongoing", defaultOptions(id) as never, "America/Los_Angeles"),
  );

function defaultJob(id: ScribeId, over: Partial<ScribeJob> = {}): ScribeJob {
  const key =
    id === "claim-consolidation" ? "s-review" : id === "conversations" ? "s-conv" : `s-${id}`;
  return {
    id: `job-${id}`,
    declarationKey: `knowledge:scribe:${id}`,
    enabled: true,
    sessionTarget: id === "claim-consolidation" ? `session:${key}` : "current",
    sessionKey: key,
    schedule: {
      kind: "cron",
      expr: id === "claim-consolidation" ? REVIEW_WEEKLY_SCHEDULE : CONVERSATIONS_SCHEDULE,
      tz: "America/Los_Angeles",
    },
    payload: { kind: "agentTurn", message: generated(id) },
    state: {},
    ...over,
  };
}

function createScribesHost(world: World = {}) {
  const requests: Call[] = [];
  const openedSessions: Array<{ sessionKey: string; agentId?: string }> = [];
  const localeListeners = new Set<(locale: string) => void>();
  let locale = world.locale ?? "en";
  let cronListFailures = world.cronListFailures ?? 0;

  const jobs = world.jobs ?? [defaultJob("claim-consolidation"), defaultJob("conversations")];
  const sessions = world.sessions ?? {
    "s-review": { key: "s-review", displayName: "Scribe · Knowledge Consolidation" },
    "s-conv": { key: "s-conv", displayName: "Scribe · Learn from conversations" },
    "s-memory": { key: "s-memory", displayName: "Scribe · Learn from Memory" },
  };
  const messages = world.messages ?? {
    "s-memory": [
      user("Import what Memory knows."),
      assistant("Saved what Memory knew.\nScribe status: done — Saved 4"),
    ],
  };

  function pluginAnswer(pluginId: string): unknown {
    const override = world.pluginAnswers?.[pluginId];
    if (override !== undefined) {
      return override;
    }
    return {
      plugin: { installed: true, enabled: true },
      mcpAuth: [{ serverName: pluginId, state: "authorized" }],
    };
  }

  const host = {
    get locale() {
      return locale;
    },
    connection: { connected: true, canRead: true, canWrite: world.canWrite ?? true },
    agents: { rows: [{ id: "main", name: "Main" }] },
    sessions: {
      rows: [],
      normalizeKey: (k?: string) => k ?? "",
      open: vi.fn((opts: { sessionKey: string; agentId?: string }) => {
        openedSessions.push(opts);
      }),
      refresh: vi.fn(async () => {}),
    },
    navigation: {
      openPage: vi.fn(),
      pageHref: (target: { id: string }) => `#${target.id}`,
    },
    redact: (text: string) => text,
    request: vi.fn(async (method: string, params: Record<string, unknown> = {}) => {
      requests.push({ method, params });
      if (method === "plugins.sessionAction") {
        const op = String(params.actionId ?? "");
        if (op === "stores_snapshot") {
          return {
            ok: true,
            result: {
              initialized: true,
              registryId: "reg-1",
              generation: 1,
              defaultAgent: "main",
              stores: [
                {
                  storeKey: "default",
                  vaultId: "v1",
                  label: "Default Store",
                  status: "active",
                  agents: ["main"],
                  createdAt: "2026-12-03T00:00:00.000Z",
                  updatedAt: "2026-12-03T00:00:00.000Z",
                },
              ],
              grants: [],
              activeCutover: null,
              agentBindings: { main: "default" },
              configuredStores: {},
            },
          };
        }
        if (op === "status") {
          return {
            ok: true,
            result: {
              initialized: true,
              storeKey: "default",
              vaultId: "v1",
              scope: "private",
              writesEnabled: world.writesEnabled ?? true,
              readOnly: world.readOnly ?? false,
              canReadLibrary: true,
              pendingMutations: 0,
              conflictMutations: 0,
              ontologyFingerprint: "a".repeat(64),
              git: { state: "committed", pending: 0, message: "Clean" },
              recordCounts: { total: 3, active: 3 },
              issues: [],
              library: {
                available: true,
                fileCount: 0,
                readyCount: 0,
                needsOcrCount: 0,
                errorCount: 0,
                mountedRootCount: 0,
              },
              scoring: { provider: "auto", backend: "bm25-only", degraded: true },
            },
          };
        }
        return { ok: false, error: `Unknown op ${op}` };
      }
      if (method === "memory-sag.scribes.recordTotal") {
        return { total: world.recordTotal ?? 3 };
      }
      if (method === "cron.list") {
        if (cronListFailures > 0) {
          cronListFailures -= 1;
          throw new Error("Gateway unavailable");
        }
        return { jobs, hasMore: false, nextOffset: null };
      }
      if (method === "sessions.list") {
        const search = params.search;
        return typeof search === "string"
          ? { sessions: Object.values(sessions).filter((row) => row.displayName === search) }
          : { sessions: [], totalCount: 0 };
      }
      if (method === "sessions.describe") {
        return { session: sessions[String(params.key)] ?? null };
      }
      if (method === "chat.history") {
        return { messages: messages[String(params.sessionKey)] ?? [] };
      }
      if (method === "cron.runs") {
        if (world.cronRunsFail) {
          throw new Error("Run history unavailable");
        }
        const byJob = world.runsByJob?.[String(params.id)];
        return {
          entries: byJob ?? world.runs ?? [
            {
              ts: 1_793_000_200_000,
              runAtMs: 1_793_000_200_000,
              status: "ok",
              summary: "Scribe status: on — 4 saved",
            },
            { ts: 1_793_000_100_000, runAtMs: 1_793_000_100_000, status: "error", error: "boom" },
          ],
        };
      }
      if (method === "cron.history") {
        return { messages: world.cronHistory?.[String(params.runId)] ?? [] };
      }
      if (method === "plugins.inspect") {
        return pluginAnswer(String(params.pluginId));
      }
      if (method === SCRIBE_SKILL_RPC) {
        return { available: true, missingSkills: [], problems: [] };
      }
      if (method === "channels.status") {
        return {
          channelAccounts: {
            slack: [
              {
                accountId: "default",
                enabled: true,
                configured: true,
                running: true,
                botTokenStatus: "available",
                userTokenStatus: "missing",
              },
            ],
          },
          channelDefaultAccountId: { slack: "default" },
        };
      }
      if (method === "agents.files.list") {
        return { files: [{ name: "MEMORY.md", missing: false, size: 4096 }] };
      }
      if (method === "sessions.create") {
        return { key: "s-new" };
      }
      if (method === "sessions.patch" || method === "chat.send" || method === "cron.remove") {
        return {};
      }
      if (method === "cron.update") {
        if (world.cronUpdateHandler) {
          return await world.cronUpdateHandler(params);
        }
        if (world.cronUpdateFails) {
          throw new Error("Update refused");
        }
        return { id: params.id, enabled: true };
      }
      if (method === "cron.add") {
        return { created: true, job: { id: "job-new", enabled: true } };
      }
      if (method === "cron.run") {
        if (world.cronRunHandler) {
          return await world.cronRunHandler(params);
        }
        return world.cronRunAnswer ?? { enqueued: true };
      }
      throw new Error(`unexpected ${method}`);
    }),
    onEvent: () => () => {},
    subscribe: () => () => {},
    ui: {
      registerNavigation: () => () => {},
      registerPage: (page: { id: string; mount: (el: HTMLElement, ctx: unknown) => unknown }) => {
        registeredPage = page as typeof registeredPage;
        return () => {};
      },
      registerSessionPanel: () => () => {},
      onLocaleChange: (cb: (nextLocale: string) => void) => {
        localeListeners.add(cb);
        return () => localeListeners.delete(cb);
      },
    },
  };

  let registeredPage:
    | { id: string; mount: (el: HTMLElement, ctx: unknown) => { dispose?: () => void } | void }
    | undefined;

  return {
    host,
    requests,
    openedSessions,
    getRegisteredPage: () => registeredPage,
    setLocale: (next: string) => {
      locale = next;
      for (const cb of localeListeners) cb(next);
    },
  };
}

function mountScribes(
  mock: ReturnType<typeof createScribesHost>,
  props: Record<string, string | undefined> = { "p.view": "scribes" },
) {
  const deactivate = controlUiPlugin.activate(mock.host as never);
  const controller = new AbortController();
  const root = document.createElement("div");
  document.body.append(root);
  const view = mock.getRegisteredPage()!.mount(root, {
    host: mock.host,
    props,
    signal: controller.signal,
    presented: true,
  });
  onTestFinished(() => {
    controller.abort();
    (view as { dispose?: () => void } | undefined)?.dispose?.();
    (deactivate as (() => void) | undefined)?.();
  });
  return { root, view };
}

function card(root: HTMLElement, id: string): HTMLElement {
  return root.querySelector<HTMLElement>(`.sag-scribe-card[data-scribe='${id}']`)!;
}

function action(root: HTMLElement, id: string, name: string): HTMLButtonElement | null {
  return root.querySelector<HTMLButtonElement>(
    `.sag-scribe-card[data-scribe='${id}'] [data-action='${name}']`,
  );
}

function press(node: HTMLElement, key: string): void {
  node.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
}

async function waitForCards(root: HTMLElement): Promise<void> {
  await vi.waitFor(() => {
    expect(root.querySelectorAll(".sag-scribe-card").length).toBe(6);
  });
}

describe("Scribes Control UI page", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    resetScribeSchedulerForTests();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("registers a Scribes tab and renders the six cards in catalog order", async () => {
    const mock = createScribesHost();
    const { root } = mountScribes(mock, {});

    await vi.waitFor(() => {
      expect(root.querySelector("[data-tab='scribes']")).not.toBeNull();
    });
    root.querySelector<HTMLButtonElement>("[data-tab='scribes']")!.click();
    await waitForCards(root);

    expect(root.querySelector("[data-tab='scribes']")!.getAttribute("aria-pressed")).toBe("true");
    const ids = [...root.querySelectorAll<HTMLElement>(".sag-scribe-card")].map(
      (node) => node.dataset.scribe,
    );
    expect(ids).toEqual(SCRIBES.map((scribe) => scribe.id));
    expect(card(root, "conversations").dataset.status).toBe("on");
    expect(card(root, "claim-consolidation").dataset.status).toBe("on");
    expect(card(root, "memory").dataset.status).toBe("done");
    expect(card(root, "granola").dataset.status).toBe("available");
    expect(mock.host.navigation.openPage).toHaveBeenCalledWith(
      expect.objectContaining({ params: expect.objectContaining({ "p.view": "scribes" }) }),
      expect.anything(),
    );
  });

  it("marks running and queued scribes and shows the queue in run history", async () => {
    const blocker = deferred();
    submitScribeRun({
      scribeId: "conversations",
      agentId: "main",
      trigger: "manual",
      task: () => blocker.promise,
    });
    submitScribeRun({
      scribeId: "granola",
      agentId: "main",
      trigger: "manual",
      task: async () => {},
    });
    const mock = createScribesHost();
    const { root } = mountScribes(mock);
    await waitForCards(root);

    expect(
      card(root, "conversations").querySelector(".sag-scribe-queue")?.textContent,
    ).toBe("Running");
    expect(card(root, "granola").querySelector(".sag-scribe-queue")?.textContent).toBe(
      "Queued",
    );

    root
      .querySelector<HTMLButtonElement>(
        ".sag-scribe-card[data-scribe='granola'] [data-action='scribe-select']",
      )!
      .click();
    await vi.waitFor(() => {
      expect(
        root.querySelector(".sag-scribe-run-queue[data-queue-state='queued']"),
      ).not.toBeNull();
    });
    expect(root.querySelector(".sag-scribe-run-queue")!.textContent).toContain(
      "Queued behind conversations",
    );
    blocker.resolve();
  });

  it("shows the actions each status offers", async () => {
    const mock = createScribesHost();
    const { root } = mountScribes(mock);
    await waitForCards(root);

    for (const name of ["scribe-pause", "scribe-run", "scribe-settings", "scribe-conversation"]) {
      expect(action(root, "conversations", name), name).not.toBeNull();
    }
    for (const name of ["scribe-start", "scribe-settings"]) {
      expect(action(root, "granola", name), name).not.toBeNull();
    }
    expect(action(root, "granola", "scribe-pause")).toBeNull();
    expect(action(root, "memory", "scribe-start")).not.toBeNull();
  });

  it("disables a card whose plugin is missing without affecting the others", async () => {
    const mock = createScribesHost({
      pluginAnswers: { granola: { plugin: { installed: false, enabled: false } } },
    });
    const { root } = mountScribes(mock);
    await waitForCards(root);

    const granola = card(root, "granola");
    expect(granola.classList.contains("sag-scribe-card-disabled")).toBe(true);
    expect(granola.textContent).toContain("Granola");
    expect(action(root, "granola", "scribe-start")!.disabled).toBe(true);
    expect(action(root, "granola", "scribe-settings")!.disabled).toBe(true);
    expect(action(root, "granola", "scribe-deps")!.disabled).toBe(false);
    expect(
      root.querySelector<HTMLButtonElement>(
        ".sag-scribe-card[data-scribe='granola'] [data-action='scribe-select']",
      )!.disabled,
    ).toBe(false);
    expect(action(root, "conversations", "scribe-pause")!.disabled).toBe(false);
  });

  it("confirms a start, sends the once prompt, and does nothing when cancelled", async () => {
    const mock = createScribesHost();
    const { root } = mountScribes(mock);
    await waitForCards(root);

    action(root, "granola", "scribe-start")!.click();
    const dialog = root.querySelector<HTMLDialogElement>(".sag-scribe-dialog")!;
    expect(dialog).not.toBeNull();
    const mode = dialog.querySelector<HTMLSelectElement>("[data-field='mode']")!;
    mode.value = "once";
    mode.dispatchEvent(new Event("change", { bubbles: true }));
    dialog.querySelector<HTMLButtonElement>("[data-action='scribe-save']")!.click();

    const confirm = root.querySelector<HTMLElement>(".sag-confirm-dialog")!;
    expect(confirm.textContent).toContain("agent");
    confirm.querySelector<HTMLButtonElement>("[data-action='confirm-accept']")!.click();

    await vi.waitFor(() => {
      expect(
        mock.requests.some(
          (call) => call.method === "chat.send" && String(call.params.message).includes("Learn from Granola"),
        ),
      ).toBe(true);
    });

    const before = mock.requests.filter((call) => call.method === "chat.send").length;
    action(root, "granola", "scribe-start")!.click();
    const second = root.querySelector<HTMLDialogElement>(".sag-scribe-dialog")!;
    second.querySelector<HTMLButtonElement>("[data-action='scribe-save']")!.click();
    const cancelConfirm = root.querySelector<HTMLElement>(".sag-confirm-dialog")!;
    const cancel = [...cancelConfirm.querySelectorAll<HTMLButtonElement>("button")].find(
      (node) => node.textContent === "Cancel",
    )!;
    cancel.click();
    expect(mock.requests.filter((call) => call.method === "chat.send").length).toBe(before);
  });

  it("confirms Run now and only calls cron.run when confirmed", async () => {
    const mock = createScribesHost();
    const { root } = mountScribes(mock);
    await waitForCards(root);

    action(root, "conversations", "scribe-run")!.click();
    const confirm = root.querySelector<HTMLElement>(".sag-confirm-dialog")!;
    expect(confirm.textContent).toContain("agent");
    [...confirm.querySelectorAll<HTMLButtonElement>("button")]
      .find((node) => node.textContent === "Cancel")!
      .click();
    expect(mock.requests.some((call) => call.method === "cron.run")).toBe(false);

    action(root, "conversations", "scribe-run")!.click();
    root
      .querySelector<HTMLElement>(".sag-confirm-dialog")!
      .querySelector<HTMLButtonElement>("[data-action='confirm-accept']")!
      .click();
    await vi.waitFor(() => {
      expect(mock.requests.some((call) => call.method === "cron.run")).toBe(true);
    });
    expect(
      mock.requests.find((call) => call.method === "cron.run")!.params,
    ).toEqual({ id: "job-conversations", mode: "force" });
  });

  it("pauses, resumes and repairs through the Task 4a actions", async () => {
    const mock = createScribesHost();
    const { root } = mountScribes(mock);
    await waitForCards(root);

    action(root, "conversations", "scribe-pause")!.click();
    await vi.waitFor(() => {
      expect(
        mock.requests.some(
          (call) =>
            call.method === "cron.update" &&
            (call.params.patch as { enabled?: boolean } | undefined)?.enabled === false,
        ),
      ).toBe(true);
    });

    const paused = createScribesHost({
      jobs: [defaultJob("conversations", { enabled: false })],
    });
    const pausedMount = mountScribes(paused);
    await waitForCards(pausedMount.root);
    expect(card(pausedMount.root, "conversations").dataset.status).toBe("paused");
    action(pausedMount.root, "conversations", "scribe-resume")!.click();
    await vi.waitFor(() => {
      expect(
        paused.requests.some(
          (call) =>
            call.method === "cron.update" &&
            (call.params.patch as { enabled?: boolean } | undefined)?.enabled === true,
        ),
      ).toBe(true);
    });

    const failing = createScribesHost({
      jobs: [defaultJob("conversations", { state: { consecutiveErrors: 2 } })],
    });
    const failingMount = mountScribes(failing);
    await waitForCards(failingMount.root);
    expect(card(failingMount.root, "conversations").dataset.status).toBe("failing");
    // Repair now requires explicit confirmation before updating the automation.
    action(failingMount.root, "conversations", "scribe-repair")!.click();
    expect(failing.requests.some((call) => call.method === "cron.update")).toBe(false);
    failingMount.root
      .querySelector<HTMLElement>(".sag-confirm-dialog")!
      .querySelector<HTMLButtonElement>("[data-action='confirm-accept']")!
      .click();
    await vi.waitFor(() => {
      expect(failing.requests.some((call) => call.method === "cron.update")).toBe(true);
    });
  });

  it("submits settings changes as an update with a regenerated run message", async () => {
    const mock = createScribesHost();
    const { root } = mountScribes(mock);
    await waitForCards(root);

    const trigger = action(root, "conversations", "scribe-settings")!;
    trigger.focus();
    trigger.click();
    const dialog = root.querySelector<HTMLDialogElement>(".sag-scribe-dialog")!;
    const scope = dialog.querySelector<HTMLSelectElement>("[data-field='scope']")!;
    scope.value = "all";
    scope.dispatchEvent(new Event("change", { bubbles: true }));
    const preview = dialog.querySelector<HTMLTextAreaElement>("[data-field='runMessage']")!;
    expect(preview.value).toContain("active and archived");
    dialog.querySelector<HTMLButtonElement>("[data-action='scribe-save']")!.click();

    await vi.waitFor(() => {
      expect(
        mock.requests.some(
          (call) =>
            call.method === "cron.update" &&
            String((call.params.patch as { payload?: { message?: string } }).payload?.message).includes(
              "active and archived",
            ),
        ),
      ).toBe(true);
    });
    expect(mock.requests.some((call) => call.method === "chat.send")).toBe(false);
    expect(root.querySelector(".sag-scribe-dialog")).toBeNull();
  });

  it("closes the settings dialog with Escape and restores focus", async () => {
    const mock = createScribesHost();
    const { root } = mountScribes(mock);
    await waitForCards(root);

    const trigger = action(root, "conversations", "scribe-settings")!;
    trigger.focus();
    trigger.click();
    const dialog = root.querySelector<HTMLDialogElement>(".sag-scribe-dialog")!;
    press(dialog, "Escape");
    expect(root.querySelector(".sag-scribe-dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("selects a card with its view-runs button and renders its recent runs", async () => {
    const mock = createScribesHost();
    const { root } = mountScribes(mock);
    await waitForCards(root);

    const viewRuns = root.querySelector<HTMLButtonElement>(
      ".sag-scribe-card[data-scribe='conversations'] [data-action='scribe-select']",
    )!;
    expect(viewRuns.getAttribute("aria-pressed")).toBe("false");
    viewRuns.focus();
    expect(document.activeElement).toBe(viewRuns);
    viewRuns.click();

    await vi.waitFor(() => {
      expect(root.querySelectorAll(".sag-scribe-run").length).toBe(2);
    });
    expect(
      root.querySelector("[data-scribe='conversations'] [data-action='scribe-select']")!
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(root.querySelector(".sag-scribe-runs")!.textContent).toContain("4 saved");
    expect(root.querySelector(".sag-scribe-runs")!.textContent).toContain("1 of 2 recent runs failed");
    expect(root.querySelector(".sag-scribe-runs")!.textContent).toContain("boom");
    expect(mock.requests.find((call) => call.method === "cron.runs")!.params).toEqual({
      agentId: "main",
      scope: "job",
      id: "job-conversations",
      limit: 10,
      sortDir: "desc",
      view: "summary",
    });

    action(root, "conversations", "scribe-conversation")!.click();
    expect(mock.openedSessions).toEqual([{ sessionKey: "s-conv", agentId: "main" }]);
  });

  it("shows an at-least saved count when the activity query fails but totals are readable", async () => {
    const mock = createScribesHost({ jobs: [defaultJob("claim-consolidation")] });
    submitScribeRun({
      scribeId: "memory",
      agentId: "main",
      trigger: "manual",
      task: async ({ entry }) => {
        entry.recordTotalBefore = 0;
      },
    });
    await vi.waitFor(() => {
      expect(scribeRunHistory("memory", "main")[0]?.state).toBe("succeeded");
    });

    const { root } = mountScribes(mock);
    await waitForCards(root);

    await vi.waitFor(() => {
      expect(card(root, "memory").textContent).toContain("At least 3 records saved");
    });
    expect(mock.requests.some((call) => call.method === "memory-sag.scribes.recordTotal")).toBe(
      true,
    );
  });

  it("does not claim saved counts it cannot read and shows an empty history without a job", async () => {
    const mock = createScribesHost({
      jobs: [defaultJob("claim-consolidation")],
    });
    const { root } = mountScribes(mock);
    await waitForCards(root);

    expect(card(root, "memory").textContent).toContain("Couldn’t check what was saved");

    root
      .querySelector<HTMLButtonElement>(
        ".sag-scribe-card[data-scribe='granola'] [data-action='scribe-select']",
      )!
      .click();
    await vi.waitFor(() => {
      expect(root.querySelector(".sag-scribe-runs")).not.toBeNull();
    });
    expect(root.querySelector(".sag-scribe-runs")!.textContent).toContain("No runs yet");
    expect(mock.requests.some((call) => call.method === "cron.runs")).toBe(false);
  });

  it("shows a retryable error when loading fails and recovers", async () => {
    const mock = createScribesHost({ cronListFailures: 1 });
    const { root } = mountScribes(mock);

    await vi.waitFor(() => {
      expect(root.textContent).toContain("Gateway unavailable");
    });
    const retry = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
      (node) => node.textContent === "Retry",
    )!;
    retry.click();
    await waitForCards(root);
  });

  it("ships zh-CN copy and rerenders on locale change", async () => {
    expect(enMessages.sag.scribes.heading).toBeTruthy();
    expect(zhCnMessages.sag.scribes.heading).toBeTruthy();
    expect(enMessages.sag.page.tabs.scribes).toBeTruthy();
    expect(zhCnMessages.sag.page.tabs.scribes).toBeTruthy();

    const mock = createScribesHost();
    const { root } = mountScribes(mock);
    await waitForCards(root);
    expect(root.querySelector(".sag-scribes-heading")?.textContent).toBe("Scribes");

    mock.setLocale("zh-CN");
    await vi.waitFor(() => {
      expect(root.querySelector(".sag-scribes-heading")?.textContent).toBe("知识抄写员");
    });
    expect(root.querySelector("[data-tab='scribes']")?.textContent).toContain("知识抄写员");
  });

  it("declares an ongoing start with the selected timezone, then requests the first run", async () => {
    const mock = createScribesHost();
    const { root } = mountScribes(mock);
    await waitForCards(root);

    action(root, "granola", "scribe-start")!.click();
    const dialog = root.querySelector<HTMLDialogElement>(".sag-scribe-dialog")!;
    expect(dialog.querySelector<HTMLSelectElement>("[data-field='mode']")!.value).toBe("ongoing");
    const timezone = dialog.querySelector<HTMLInputElement>("[data-field='timezone']")!;
    timezone.value = "Europe/Paris";
    timezone.dispatchEvent(new Event("input", { bubbles: true }));
    dialog.querySelector<HTMLButtonElement>("[data-action='scribe-save']")!.click();
    root
      .querySelector<HTMLElement>(".sag-confirm-dialog")!
      .querySelector<HTMLButtonElement>("[data-action='confirm-accept']")!
      .click();

    await vi.waitFor(() => {
      expect(mock.requests.some((call) => call.method === "cron.add")).toBe(true);
    });
    const add = mock.requests.find((call) => call.method === "cron.add")!;
    expect(add.params.schedule).toEqual({
      kind: "cron",
      expr: GRANOLA_SCHEDULE,
      tz: "Europe/Paris",
    });
    expect(mock.requests.find((call) => call.method === "cron.run")!.params).toEqual({
      id: "job-new",
      mode: "force",
    });
  });

  it("moves a claim-consolidation schedule between weekly and nightly", async () => {
    const mock = createScribesHost({ jobs: [defaultJob("claim-consolidation")] });
    const { root } = mountScribes(mock);
    await waitForCards(root);

    action(root, "claim-consolidation", "scribe-settings")!.click();
    const dialog = root.querySelector<HTMLDialogElement>(".sag-scribe-dialog")!;
    const schedule = dialog.querySelector<HTMLSelectElement>("[data-field='schedule']")!;
    expect(schedule.value).toBe(REVIEW_WEEKLY_SCHEDULE);
    schedule.value = REVIEW_NIGHTLY_SCHEDULE;
    schedule.dispatchEvent(new Event("change", { bubbles: true }));
    const preview = dialog.querySelector<HTMLTextAreaElement>("[data-field='runMessage']")!;
    expect(preview.value).toContain("retire 10 written Timelines and review 5 pages");
    dialog.querySelector<HTMLButtonElement>("[data-action='scribe-save']")!.click();

    await vi.waitFor(() => {
      expect(mock.requests.some((call) => call.method === "cron.update")).toBe(true);
    });
    const patch = mock.requests.find((call) => call.method === "cron.update")!.params
      .patch as { schedule: { expr: string }; payload: { message: string } };
    expect(patch.schedule.expr).toBe(REVIEW_NIGHTLY_SCHEDULE);
    expect(patch.payload.message).toContain("retire 10 written Timelines and review 5 pages");
  });

  it("keeps a hand-edited consolidation message and its nightly schedule", async () => {
    const customMessage = `${generated("claim-consolidation")}\nTidy titles.`;
    const mock = createScribesHost({
      jobs: [
        defaultJob("claim-consolidation", {
          id: "job-custom",
          schedule: { kind: "cron", expr: REVIEW_NIGHTLY_SCHEDULE, tz: "UTC" },
          payload: { kind: "agentTurn", message: customMessage },
        }),
      ],
    });
    const { root } = mountScribes(mock);
    await waitForCards(root);

    action(root, "claim-consolidation", "scribe-settings")!.click();
    const dialog = root.querySelector<HTMLDialogElement>(".sag-scribe-dialog")!;
    const schedule = dialog.querySelector<HTMLSelectElement>("[data-field='schedule']")!;
    expect(schedule.value).toBe(REVIEW_NIGHTLY_SCHEDULE);
    expect(schedule.disabled).toBe(true);
    expect(dialog.textContent).toContain("edited");
    dialog.querySelector<HTMLButtonElement>("[data-action='scribe-save']")!.click();

    await vi.waitFor(() => {
      expect(mock.requests.some((call) => call.method === "cron.update")).toBe(true);
    });
    const patch = mock.requests.find((call) => call.method === "cron.update")!.params
      .patch as { schedule: { expr: string }; payload: { message: string } };
    expect(patch.schedule.expr).toBe(REVIEW_NIGHTLY_SCHEDULE);
    expect(patch.payload.message).toBe(customMessage);
  });

  it("surfaces a classified refusal when Run now is refused", async () => {
    const mock = createScribesHost({ cronRunAnswer: { reason: "disabled" } });
    const { root } = mountScribes(mock);
    await waitForCards(root);

    action(root, "conversations", "scribe-run")!.click();
    root
      .querySelector<HTMLElement>(".sag-confirm-dialog")!
      .querySelector<HTMLButtonElement>("[data-action='confirm-accept']")!
      .click();

    await vi.waitFor(() => {
      expect(
        root.querySelector<HTMLElement>(".sag-confirm-dialog")!.textContent,
      ).toContain("automation is disabled");
    });
    expect(root.querySelector<HTMLElement>(".sag-confirm-dialog")!.textContent).toContain(
      "Couldn’t start the run",
    );
  });

  it("reports update, pause and repair failures without losing the page", async () => {
    const updateMock = createScribesHost({ cronUpdateFails: true });
    const updateMount = mountScribes(updateMock);
    await waitForCards(updateMount.root);
    action(updateMount.root, "conversations", "scribe-settings")!.click();
    updateMount.root
      .querySelector<HTMLElement>(".sag-scribe-dialog")!
      .querySelector<HTMLButtonElement>("[data-action='scribe-save']")!
      .click();
    await vi.waitFor(() => {
      expect(
        updateMount.root.querySelector<HTMLElement>(".sag-scribe-dialog .sag-error")!.textContent,
      ).toContain("Couldn’t complete this action.");
    });

    const pauseMock = createScribesHost({ cronUpdateFails: true });
    const pauseMount = mountScribes(pauseMock);
    await waitForCards(pauseMount.root);
    action(pauseMount.root, "conversations", "scribe-pause")!.click();
    await vi.waitFor(() => {
      expect(
        pauseMount.root.querySelector<HTMLElement>("[data-testid='sag-action-notice']")!
          .textContent,
      ).toContain("Couldn’t complete this action.");
    });

    const repairMock = createScribesHost({
      cronUpdateFails: true,
      jobs: [defaultJob("conversations", { state: { consecutiveErrors: 2 } })],
    });
    const repairMount = mountScribes(repairMock);
    await waitForCards(repairMount.root);
    action(repairMount.root, "conversations", "scribe-repair")!.click();
    expect(repairMock.requests.some((call) => call.method === "cron.update")).toBe(false);
    repairMount.root
      .querySelector<HTMLElement>(".sag-confirm-dialog")!
      .querySelector<HTMLButtonElement>("[data-action='confirm-accept']")!
      .click();
    await vi.waitFor(() => {
      expect(
        repairMount.root.querySelector<HTMLElement>("[data-testid='sag-action-notice']")!
          .textContent,
      ).toContain("Couldn’t complete this action.");
    });
    expect(repairMount.root.querySelectorAll(".sag-scribe-card").length).toBe(6);
  });

  it("keeps cards visible and reports an inline error when run history fails", async () => {
    const mock = createScribesHost({ cronRunsFail: true });
    const { root } = mountScribes(mock);
    await waitForCards(root);

    root
      .querySelector<HTMLButtonElement>(
        ".sag-scribe-card[data-scribe='conversations'] [data-action='scribe-select']",
      )!
      .click();

    await vi.waitFor(() => {
      expect(root.querySelector(".sag-scribe-runs-error")?.textContent).toContain(
        "Run history unavailable",
      );
    });
    expect(root.querySelectorAll(".sag-scribe-card").length).toBe(6);
  });

  it("traps Tab focus inside the settings dialog", async () => {
    const mock = createScribesHost();
    const { root } = mountScribes(mock);
    await waitForCards(root);

    action(root, "conversations", "scribe-settings")!.click();
    const dialog = root.querySelector<HTMLDialogElement>(".sag-scribe-dialog")!;
    const focusable = [
      ...dialog.querySelectorAll<HTMLElement>(
        "button:not([disabled]), select:not([disabled]), input:not([disabled]), textarea:not([disabled]), a[href]",
      ),
    ];
    const first = focusable[0]!;
    const last = focusable.at(-1)!;
    last.focus();
    dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    expect(document.activeElement).toBe(first);
    first.focus();
    dialog.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true }),
    );
    expect(document.activeElement).toBe(last);
  });

  it("shows the automation's fixed schedule only while the mode is ongoing", async () => {
    const mock = createScribesHost();
    const { root } = mountScribes(mock);
    await waitForCards(root);

    action(root, "granola", "scribe-start")!.click();
    const dialog = root.querySelector<HTMLDialogElement>(".sag-scribe-dialog")!;
    const scheduleLine = [...dialog.querySelectorAll<HTMLElement>("p")].find((node) =>
      node.textContent?.includes(GRANOLA_SCHEDULE),
    )!;
    expect(scheduleLine.hidden).toBe(false);
    const mode = dialog.querySelector<HTMLSelectElement>("[data-field='mode']")!;
    mode.value = "once";
    mode.dispatchEvent(new Event("change", { bubbles: true }));
    expect(scheduleLine.hidden).toBe(true);
  });

  it("shows an existing automation's own fixed schedule", async () => {
    const mock = createScribesHost({
      jobs: [
        defaultJob("conversations", {
          id: "job-custom-schedule",
          schedule: { kind: "cron", expr: "0 5 * * *", tz: "UTC" },
        }),
      ],
    });
    const { root } = mountScribes(mock);
    await waitForCards(root);

    action(root, "conversations", "scribe-settings")!.click();
    const dialog = root.querySelector<HTMLDialogElement>(".sag-scribe-dialog")!;
    expect(dialog.textContent).toContain("0 5 * * *");
    expect(dialog.textContent).not.toContain(CONVERSATIONS_SCHEDULE);
  });

  it("persists a timezone-only change with a non-claim automation's own expr", async () => {
    const mock = createScribesHost();
    const { root } = mountScribes(mock);
    await waitForCards(root);

    action(root, "conversations", "scribe-settings")!.click();
    const dialog = root.querySelector<HTMLDialogElement>(".sag-scribe-dialog")!;
    const timezone = dialog.querySelector<HTMLInputElement>("[data-field='timezone']")!;
    expect(timezone.value).toBe("America/Los_Angeles");
    timezone.value = "Europe/Paris";
    timezone.dispatchEvent(new Event("input", { bubbles: true }));
    dialog.querySelector<HTMLButtonElement>("[data-action='scribe-save']")!.click();

    await vi.waitFor(() => {
      expect(mock.requests.some((call) => call.method === "cron.update")).toBe(true);
    });
    const updates = mock.requests.filter((call) => call.method === "cron.update");
    expect(updates).toHaveLength(1);
    expect((updates[0]!.params.patch as { schedule: unknown }).schedule).toEqual({
      kind: "cron",
      expr: CONVERSATIONS_SCHEDULE,
      tz: "Europe/Paris",
    });
  });

  it("persists a timezone-only change on a claim-consolidation automation", async () => {
    const mock = createScribesHost({ jobs: [defaultJob("claim-consolidation")] });
    const { root } = mountScribes(mock);
    await waitForCards(root);

    action(root, "claim-consolidation", "scribe-settings")!.click();
    const dialog = root.querySelector<HTMLDialogElement>(".sag-scribe-dialog")!;
    const timezone = dialog.querySelector<HTMLInputElement>("[data-field='timezone']")!;
    timezone.value = "Europe/Paris";
    timezone.dispatchEvent(new Event("input", { bubbles: true }));
    dialog.querySelector<HTMLButtonElement>("[data-action='scribe-save']")!.click();

    await vi.waitFor(() => {
      expect(mock.requests.some((call) => call.method === "cron.update")).toBe(true);
    });
    const updates = mock.requests.filter((call) => call.method === "cron.update");
    expect(updates).toHaveLength(1);
    expect((updates[0]!.params.patch as { schedule: unknown }).schedule).toEqual({
      kind: "cron",
      expr: REVIEW_WEEKLY_SCHEDULE,
      tz: "Europe/Paris",
    });
  });

  it("writes one schedule update when both the select and timezone change", async () => {
    const mock = createScribesHost({ jobs: [defaultJob("claim-consolidation")] });
    const { root } = mountScribes(mock);
    await waitForCards(root);

    action(root, "claim-consolidation", "scribe-settings")!.click();
    const dialog = root.querySelector<HTMLDialogElement>(".sag-scribe-dialog")!;
    const schedule = dialog.querySelector<HTMLSelectElement>("[data-field='schedule']")!;
    schedule.value = REVIEW_NIGHTLY_SCHEDULE;
    schedule.dispatchEvent(new Event("change", { bubbles: true }));
    const timezone = dialog.querySelector<HTMLInputElement>("[data-field='timezone']")!;
    timezone.value = "Europe/Paris";
    timezone.dispatchEvent(new Event("input", { bubbles: true }));
    dialog.querySelector<HTMLButtonElement>("[data-action='scribe-save']")!.click();

    await vi.waitFor(() => {
      expect(mock.requests.some((call) => call.method === "cron.update")).toBe(true);
    });
    const updates = mock.requests.filter((call) => call.method === "cron.update");
    expect(updates).toHaveLength(1);
    expect((updates[0]!.params.patch as { schedule: unknown }).schedule).toEqual({
      kind: "cron",
      expr: REVIEW_NIGHTLY_SCHEDULE,
      tz: "Europe/Paris",
    });
  });

  it("keeps every Scribe snapshot type covered by the view helpers", () => {
    // Type-level guard: the view consumes the Task 4a snapshot fields by name.
    const snapshot: ScribeSnapshot = {
      scribe: SCRIBES[0]!,
      status: "available",
      jobs: [],
      savedRecordsUnavailable: true,
    };
    expect(snapshot.savedRecordsUnavailable).toBe(true);
  });

  it("reproduces scheduler-ok + failed-result cards (conversations & memory), retries once on the original job, and recovers after success", async () => {
    const failedSummary = "Scribe status: failed — sag_status → RegistryClient has been disposed";
    const world: World = {
      jobs: [
        defaultJob("conversations", {
          id: "job-conv-live",
          state: { lastRunStatus: "ok", lastRunAtMs: 1_793_000_200_000 },
        }),
        defaultJob("memory", {
          id: "job-mem-live",
          sessionKey: "s-memory",
          state: { lastRunStatus: "ok", lastRunAtMs: 1_793_000_200_000 },
        }),
      ],
      sessions: {
        "s-conv": { key: "s-conv", displayName: "Scribe · Learn from conversations" },
        "s-memory": { key: "s-memory", displayName: "Scribe · Learn from Memory" },
      },
      runsByJob: {
        "job-conv-live": [
          {
            ts: 1_793_000_200_000,
            runAtMs: 1_793_000_200_000,
            status: "ok",
            runId: "run-conv-fail",
            sessionKey: "s-run-conv-1",
            summary: failedSummary,
          },
        ],
        "job-mem-live": [
          {
            ts: 1_793_000_200_000,
            runAtMs: 1_793_000_200_000,
            status: "ok",
            runId: "run-mem-fail",
            sessionKey: "s-run-mem-1",
            summary: failedSummary,
          },
        ],
      },
      locale: "zh-CN",
    };
    const mock = createScribesHost(world);
    const { root } = mountScribes(mock);
    await waitForCards(root);

    // Both screenshot cards show separated schedule (定时已启用, NOT 运行中) and result (上次失败) badges.
    for (const id of ["conversations", "memory"] as const) {
      const c = card(root, id);
      expect(c.dataset.status).toBe("failing");
      expect(c.dataset.scheduleState).toBe("enabled");
      expect(c.dataset.resultState).toBe("failed");
      expect(c.dataset.executionState).toBe("idle");
      expect(c.querySelector("[data-schedule-state='enabled']")?.textContent).toBe("定时已启用");
      expect(c.querySelector("[data-schedule-state='enabled']")?.textContent).not.toContain("运行中");
      expect(c.querySelector("[data-result-state='failed']")?.textContent).toBe("上次失败");
      expect(c.querySelector(".sag-scribe-queue")).toBeNull();
      expect(c.textContent).toContain("sag_status → RegistryClient has been disposed");

      expect(action(root, id, "scribe-pause")?.disabled).toBe(false);
      const retryBtn = action(root, id, "scribe-run")!;
      expect(retryBtn.textContent).toBe("重试一次");
      expect(retryBtn.dataset.retry).toBe("true");
      expect(retryBtn.disabled).toBe(false);
      expect(action(root, id, "scribe-settings")?.disabled).toBe(false);
      expect(action(root, id, "scribe-conversation")?.disabled).toBe(false);
      const secondaryRepair = c.querySelector<HTMLButtonElement>(
        ".sag-scribe-secondary-actions [data-action='scribe-repair']",
      );
      expect(secondaryRepair).not.toBeNull();
      expect(secondaryRepair!.textContent).toBe("修复调度");
    }

    // Run history distinguishes scheduler ok from business failure and does not label it ingestion success.
    root
      .querySelector<HTMLButtonElement>(
        ".sag-scribe-card[data-scribe='conversations'] [data-action='scribe-select']",
      )!
      .click();
    await vi.waitFor(() => {
      expect(root.querySelector(".sag-scribe-run[data-run-kind='businessFailed']")).not.toBeNull();
    });
    const runRow = root.querySelector(".sag-scribe-run[data-run-kind='businessFailed']")!;
    expect(runRow.textContent).toContain("上次业务失败");
    expect(runRow.textContent).not.toContain("采集成功");

    // Cancel on Retry once produces zero side-effect RPCs and restores focus.
    const retryTrigger = action(root, "conversations", "scribe-run")!;
    retryTrigger.focus();
    retryTrigger.click();
    const confirmCancel = root.querySelector<HTMLDialogElement>(".sag-confirm-dialog")!;
    expect(confirmCancel.textContent).toContain("实际读取所选来源并可能写入记忆");
    expect(confirmCancel.textContent).toContain("不会重建会话、重置检查点或修改计划");
    const countBeforeCancel = mock.requests.length;
    press(confirmCancel, "Escape");
    expect(root.querySelector(".sag-confirm-dialog")).toBeNull();
    expect(document.activeElement).toBe(retryTrigger);
    expect(mock.requests.length).toBe(countBeforeCancel);

    // Confirm Retry once: exactly one cron.run(force) on original job; no add/update/remove/session rebuild.
    retryTrigger.click();
    const confirmAccept = root.querySelector<HTMLDialogElement>(".sag-confirm-dialog")!;
    confirmAccept.querySelector<HTMLButtonElement>("[data-action='confirm-accept']")!.click();
    await vi.waitFor(() => {
      expect(mock.requests.filter((call) => call.method === "cron.run")).toHaveLength(1);
    });
    expect(mock.requests.find((call) => call.method === "cron.run")!.params).toEqual({
      id: "job-conv-live",
      mode: "force",
    });
    for (const forbidden of [
      "cron.add",
      "cron.update",
      "cron.remove",
      "sessions.create",
      "sessions.patch",
      "chat.send",
    ]) {
      expect(
        mock.requests.some((call) => call.method === forbidden),
        `must not call ${forbidden}`,
      ).toBe(false);
    }
    const notice = root.querySelector<HTMLElement>("[data-testid='sag-action-notice']")!;
    expect(notice.textContent).toContain("已受理重试请求");
    expect(notice.textContent).not.toContain("已保存");

    // When a subsequent run succeeds and page refreshes, card returns to normal enabled state.
    world.runsByJob!["job-conv-live"] = [
      {
        ts: 1_793_000_300_000,
        runAtMs: 1_793_000_300_000,
        status: "ok",
        runId: "run-conv-ok",
        sessionKey: "s-run-conv-2",
        summary: "Scribe status: on — 2 saved",
      },
    ];
    root.querySelector<HTMLButtonElement>("[data-action='scribes-refresh']")!.click();
    await vi.waitFor(() => {
      expect(card(root, "conversations").dataset.status).toBe("on");
    });
    expect(card(root, "conversations").dataset.scheduleState).toBe("enabled");
    expect(card(root, "conversations").dataset.resultState).toBe("ok");
    expect(card(root, "conversations").querySelector("[data-result-state]")).toBeNull();
    expect(action(root, "conversations", "scribe-run")!.textContent).toBe("立即运行");
    expect(action(root, "conversations", "scribe-run")!.dataset.retry).toBeUndefined();
    expect(action(root, "conversations", "scribe-repair")).toBeNull();
    // Run history marks scheduler ok honestly as Turn completed (调度已完成), never 采集成功.
    const okRow = root.querySelector(".sag-scribe-run[data-run-kind='ok']")!;
    expect(okRow.textContent).toContain("调度已完成");
    expect(okRow.textContent).not.toContain("采集成功");
  });

  it("handles needs-attention and scheduler error states with Retry once and secondary repair", async () => {
    const mock = createScribesHost({
      jobs: [
        defaultJob("conversations", {
          id: "job-attn",
          state: { lastRunStatus: "ok", lastRunAtMs: 1_793_000_200_000 },
        }),
        defaultJob("claim-consolidation", {
          id: "job-sched-err",
          state: {
            consecutiveErrors: 2,
            lastRunStatus: "error",
            lastError: "gateway timeout",
          },
        }),
      ],
      runsByJob: {
        "job-attn": [
          {
            ts: 1_793_000_200_000,
            runAtMs: 1_793_000_200_000,
            status: "ok",
            runId: "r-attn",
            sessionKey: "s-run-attn",
            summary: "Scribe status: needs attention — 3 items left pending",
          },
        ],
      },
    });
    const { root } = mountScribes(mock);
    await waitForCards(root);

    // needs-attention card
    const attnCard = card(root, "conversations");
    expect(attnCard.dataset.status).toBe("attention");
    expect(attnCard.dataset.scheduleState).toBe("enabled");
    expect(attnCard.dataset.resultState).toBe("attention");
    expect(attnCard.querySelector("[data-schedule-state='enabled']")?.textContent).toBe("Scheduled");
    expect(attnCard.querySelector("[data-result-state='attention']")?.textContent).toBe(
      "Needs attention",
    );
    expect(action(root, "conversations", "scribe-run")!.textContent).toBe("Retry once");
    expect(action(root, "conversations", "scribe-pause")).not.toBeNull();
    expect(action(root, "conversations", "scribe-repair")).not.toBeNull();

    // Retry once on needs-attention invokes cron.run(force)
    action(root, "conversations", "scribe-run")!.click();
    root
      .querySelector<HTMLElement>(".sag-confirm-dialog")!
      .querySelector<HTMLButtonElement>("[data-action='confirm-accept']")!
      .click();
    await vi.waitFor(() => {
      expect(mock.requests.some((call) => call.method === "cron.run")).toBe(true);
    });
    expect(mock.requests.find((call) => call.method === "cron.run")!.params).toEqual({
      id: "job-attn",
      mode: "force",
    });

    // scheduler error card
    const errCard = card(root, "claim-consolidation");
    expect(errCard.dataset.status).toBe("failing");
    expect(errCard.dataset.scheduleState).toBe("enabled");
    expect(errCard.dataset.resultState).toBe("schedule-error");
    expect(errCard.querySelector("[data-result-state='schedule-error']")?.textContent).toBe(
      "Schedule error",
    );
    expect(errCard.textContent).toContain("gateway timeout");
    expect(action(root, "claim-consolidation", "scribe-run")!.textContent).toBe("Retry once");
    expect(action(root, "claim-consolidation", "scribe-repair")).not.toBeNull();
  });

  it("offers enabled Restart (with once mode & settings) on no-job failures and waits on starting", async () => {
    const mock = createScribesHost({
      jobs: [],
      sessions: {
        "s-conv": { key: "s-conv", displayName: "Scribe · Learn from conversations" },
        "s-memory": {
          key: "s-memory",
          displayName: "Scribe · Learn from Memory",
          status: "interrupted",
        },
        "s-granola": { key: "s-granola", displayName: "Scribe · Learn from Granola" },
      },
      messages: {
        "s-conv": [
          user("Set up once."),
          assistant("Scribe status: failed — temporary error"),
        ],
        "s-memory": [user("Start memory sync.")],
        "s-granola": [user("Start granola.")],
      },
    });
    const { root } = mountScribes(mock);
    await waitForCards(root);

    // Failed once-run without job: enabled Restart, Settings, View conversation; NO disabled repair.
    const conv = card(root, "conversations");
    expect(conv.dataset.status).toBe("failing");
    expect(conv.dataset.scheduleState).toBe("none");
    expect(conv.dataset.resultState).toBe("failed");
    expect(action(root, "conversations", "scribe-repair")).toBeNull();
    const restartBtn = action(root, "conversations", "scribe-start")!;
    expect(restartBtn.textContent).toBe("Restart");
    expect(restartBtn.disabled).toBe(false);
    expect(action(root, "conversations", "scribe-settings")!.disabled).toBe(false);
    expect(action(root, "conversations", "scribe-conversation")!.disabled).toBe(false);

    // Opening Restart keeps optional once mode and settings editable.
    restartBtn.click();
    const dialog = root.querySelector<HTMLDialogElement>(".sag-scribe-dialog")!;
    const modeSelect = dialog.querySelector<HTMLSelectElement>("[data-field='mode']")!;
    expect(modeSelect.disabled).toBe(false);
    expect([...modeSelect.options].map((o) => o.value)).toContain("once");
    press(dialog, "Escape");

    // Interrupted start without job: enabled Restart, no disabled repair.
    const mem = card(root, "memory");
    expect(mem.dataset.status).toBe("failing");
    expect(mem.dataset.scheduleState).toBe("none");
    expect(mem.dataset.resultState).toBe("interrupted");
    expect(mem.querySelector("[data-result-state='interrupted']")?.textContent).toBe(
      "Start interrupted",
    );
    expect(action(root, "memory", "scribe-repair")).toBeNull();
    expect(action(root, "memory", "scribe-start")!.disabled).toBe(false);

    // Starting still waits: only View conversation (+ View runs, View dependency).
    const granola = card(root, "granola");
    expect(granola.dataset.status).toBe("starting");
    expect(granola.dataset.scheduleState).toBe("starting");
    expect(granola.dataset.executionState).toBe("starting");
    expect(action(root, "granola", "scribe-start")).toBeNull();
    expect(action(root, "granola", "scribe-run")).toBeNull();
    expect(action(root, "granola", "scribe-repair")).toBeNull();
    expect(action(root, "granola", "scribe-conversation")!.disabled).toBe(false);
  });

  it("identifies auto-disabled scribes, blocks retry bypass, and requires confirmation to repair and enable", async () => {
    const mock = createScribesHost({
      jobs: [
        defaultJob("conversations", {
          id: "job-auto-off",
          enabled: false,
          state: {
            consecutiveErrors: 3,
            autoDisabled: { reason: "consecutive-failures" },
          },
        }),
      ],
    });
    const { root } = mountScribes(mock);
    await waitForCards(root);

    const conv = card(root, "conversations");
    expect(conv.dataset.status).toBe("failing");
    expect(conv.dataset.scheduleState).toBe("auto-disabled");
    expect(conv.querySelector("[data-schedule-state='auto-disabled']")?.textContent).toBe(
      "Auto-disabled",
    );
    expect(conv.textContent).toContain("consecutive-failures");
    // Must NOT offer Retry / Run now to bypass auto-disable protection.
    expect(action(root, "conversations", "scribe-run")).toBeNull();
    expect(action(root, "conversations", "scribe-pause")).toBeNull();

    const repairBtn = action(root, "conversations", "scribe-repair")!;
    expect(repairBtn.textContent).toBe("Repair and enable");
    expect(repairBtn.disabled).toBe(false);

    // Cancel has zero side effects.
    repairBtn.click();
    const cancelDialog = root.querySelector<HTMLDialogElement>(".sag-confirm-dialog")!;
    expect(cancelDialog.textContent).toContain("does not start a run immediately");
    expect(cancelDialog.textContent).toContain("preserved");
    const before = mock.requests.length;
    cancelDialog.querySelector<HTMLButtonElement>("[data-action='confirm-cancel']")!.click();
    expect(mock.requests.length).toBe(before);

    // Confirm repairs and enables WITHOUT starting an immediate run.
    repairBtn.click();
    root
      .querySelector<HTMLElement>(".sag-confirm-dialog")!
      .querySelector<HTMLButtonElement>("[data-action='confirm-accept']")!
      .click();
    await vi.waitFor(() => {
      expect(mock.requests.some((call) => call.method === "cron.update")).toBe(true);
    });
    const updateCall = mock.requests.find((call) => call.method === "cron.update")!;
    expect((updateCall.params.patch as { enabled?: boolean }).enabled).toBe(true);
    expect(mock.requests.some((call) => call.method === "cron.run")).toBe(false);
  });

  it("preserves manual pause semantics without implicitly enabling on Run now", async () => {
    const mock = createScribesHost({
      jobs: [
        defaultJob("conversations", {
          id: "job-paused",
          enabled: false,
          state: { lastRunStatus: "ok", lastRunAtMs: 1_793_000_200_000 },
        }),
      ],
      runsByJob: {
        "job-paused": [
          {
            ts: 1_793_000_200_000,
            runAtMs: 1_793_000_200_000,
            status: "ok",
            runId: "r-paused-fail",
            sessionKey: "s-run-p",
            summary: "Scribe status: failed — transient error",
          },
        ],
      },
    });
    const { root } = mountScribes(mock);
    await waitForCards(root);

    const conv = card(root, "conversations");
    expect(conv.dataset.status).toBe("paused");
    expect(conv.dataset.scheduleState).toBe("paused");
    expect(conv.dataset.resultState).toBe("failed");
    expect(action(root, "conversations", "scribe-resume")!.disabled).toBe(false);
    expect(action(root, "conversations", "scribe-run")!.textContent).toBe("Run now");

    action(root, "conversations", "scribe-run")!.click();
    root
      .querySelector<HTMLElement>(".sag-confirm-dialog")!
      .querySelector<HTMLButtonElement>("[data-action='confirm-accept']")!
      .click();
    await vi.waitFor(() => {
      expect(mock.requests.some((call) => call.method === "cron.run")).toBe(true);
    });
    // Does not implicitly enable the paused job.
    expect(mock.requests.some((call) => call.method === "cron.update")).toBe(false);
  });

  it("repairs archived and deleted sessions with confirmation, preserving saved config without creating duplicate jobs blindly", async () => {
    // 1. Archived session: restores session and re-enables job without cron.add or cron.run.
    const archivedMock = createScribesHost({
      jobs: [
        defaultJob("conversations", {
          id: "job-arch",
          enabled: false,
          configRevision: "rev-a",
          sessionKey: "s-conv",
        }),
      ],
      sessions: {
        "s-conv": {
          key: "s-conv",
          displayName: "Scribe · Learn from conversations",
          archived: true,
          sessionId: "sid-arch",
        },
      },
    });
    const archivedMount = mountScribes(archivedMock);
    await waitForCards(archivedMount.root);

    const archCard = card(archivedMount.root, "conversations");
    expect(archCard.dataset.status).toBe("missing");
    expect(archCard.dataset.scheduleState).toBe("session-missing");
    expect(archCard.querySelector("[data-schedule-state='session-missing']")?.textContent).toBe(
      "Session archived",
    );
    expect(action(archivedMount.root, "conversations", "scribe-start")).toBeNull();
    expect(action(archivedMount.root, "conversations", "scribe-run")).toBeNull();
    const archRepair = action(archivedMount.root, "conversations", "scribe-repair")!;
    expect(archRepair.textContent).toBe("Repair schedule");

    archRepair.click();
    archivedMount.root
      .querySelector<HTMLElement>(".sag-confirm-dialog")!
      .querySelector<HTMLButtonElement>("[data-action='confirm-accept']")!
      .click();
    await vi.waitFor(() => {
      expect(archivedMock.requests.some((call) => call.method === "cron.update")).toBe(true);
    });
    expect(archivedMock.requests.find((call) => call.method === "sessions.patch")!.params).toEqual({
      key: "s-conv",
      agentId: "main",
      archived: false,
      expectedSessionId: "sid-arch",
    });
    expect(archivedMock.requests.some((call) => call.method === "cron.add")).toBe(false);
    expect(archivedMock.requests.some((call) => call.method === "cron.run")).toBe(false);

    // 2. Deleted/missing session: recreates binding while preserving custom schedule, message, options & tool limits.
    const customMsg = `${generated("conversations")}\nKeep custom note.`;
    const deletedMock = createScribesHost({
      jobs: [
        defaultJob("conversations", {
          id: "job-deleted-sess",
          enabled: true,
          configRevision: "rev-d",
          sessionKey: "s-gone",
          schedule: { kind: "cron", expr: "15 5 * * *", tz: "Asia/Shanghai" },
          idleOnly: false,
          failureAlert: { after: 5 },
          activeHours: { start: "09:00", end: "18:00" },
          payload: {
            kind: "agentTurn",
            message: customMsg,
            toolsAllow: ["sag_search", "sag_remember"],
          },
        }),
      ],
      sessions: {},
    });
    const deletedMount = mountScribes(deletedMock);
    await waitForCards(deletedMount.root);

    const delCard = card(deletedMount.root, "conversations");
    expect(delCard.dataset.status).toBe("missing");
    expect(delCard.dataset.scheduleState).toBe("session-missing");
    expect(delCard.querySelector("[data-schedule-state='session-missing']")?.textContent).toBe(
      "Session missing",
    );
    expect(action(deletedMount.root, "conversations", "scribe-start")).toBeNull();

    action(deletedMount.root, "conversations", "scribe-repair")!.click();
    deletedMount.root
      .querySelector<HTMLElement>(".sag-confirm-dialog")!
      .querySelector<HTMLButtonElement>("[data-action='confirm-accept']")!
      .click();
    await vi.waitFor(() => {
      expect(deletedMock.requests.some((call) => call.method === "cron.add")).toBe(true);
    });
    expect(deletedMock.requests.some((call) => call.method === "sessions.create")).toBe(true);
    expect(deletedMock.requests.some((call) => call.method === "cron.remove")).toBe(true);
    expect(deletedMock.requests.find((call) => call.method === "cron.add")!.params).toMatchObject({
      sessionKey: "s-new",
      enabled: true,
      idleOnly: false,
      failureAlert: { after: 5 },
      activeHours: { start: "09:00", end: "18:00" },
      schedule: { kind: "cron", expr: "15 5 * * *", tz: "Asia/Shanghai" },
      payload: {
        kind: "agentTurn",
        message: customMsg,
        toolsAllow: ["sag_search", "sag_remember"],
      },
    });
    expect(deletedMock.requests.some((call) => call.method === "cron.run")).toBe(false);
  });

  it("enforces dependency, permission, running/queued, and double-click guards while distinguishing queued, running, refused, and business-failed states", async () => {
    // 1. Dependency blocked on a failing scribe keeps View dependency & View runs enabled, disables mutations.
    const depMock = createScribesHost({
      jobs: [
        defaultJob("granola", {
          id: "job-granola",
          sessionKey: "s-granola",
          state: { consecutiveErrors: 2 },
        }),
      ],
      sessions: {
        "s-granola": { key: "s-granola", displayName: "Scribe · Learn from Granola" },
      },
      pluginAnswers: { granola: { plugin: { installed: false, enabled: false } } },
    });
    const depMount = mountScribes(depMock);
    await waitForCards(depMount.root);
    expect(action(depMount.root, "granola", "scribe-run")!.disabled).toBe(true);
    expect(action(depMount.root, "granola", "scribe-pause")!.disabled).toBe(true);
    expect(action(depMount.root, "granola", "scribe-repair")!.disabled).toBe(true);
    expect(action(depMount.root, "granola", "scribe-settings")!.disabled).toBe(true);
    expect(action(depMount.root, "granola", "scribe-deps")!.disabled).toBe(false);
    expect(
      depMount.root.querySelector<HTMLButtonElement>(
        ".sag-scribe-card[data-scribe='granola'] [data-action='scribe-select']",
      )!.disabled,
    ).toBe(false);

    // 2. No write permission (canWrite: false) disables write/run actions while keeping read-only entries enabled.
    const roMock = createScribesHost({
      canWrite: false,
      jobs: [defaultJob("conversations", { state: { consecutiveErrors: 1 } })],
    });
    const roMount = mountScribes(roMock);
    await waitForCards(roMount.root);
    expect(roMount.root.querySelector("[data-testid='sag-scribes-readonly']")).not.toBeNull();
    expect(action(roMount.root, "conversations", "scribe-run")!.disabled).toBe(true);
    expect(action(roMount.root, "conversations", "scribe-pause")!.disabled).toBe(true);
    expect(action(roMount.root, "conversations", "scribe-repair")!.disabled).toBe(true);
    expect(action(roMount.root, "conversations", "scribe-settings")!.disabled).toBe(true);
    expect(action(roMount.root, "conversations", "scribe-conversation")!.disabled).toBe(false);
    expect(
      roMount.root.querySelector<HTMLButtonElement>(
        ".sag-scribe-card[data-scribe='conversations'] [data-action='scribe-select']",
      )!.disabled,
    ).toBe(false);

    // 3. Gateway runningAtMs disables Retry/Repair and shows Running badge.
    const runningMock = createScribesHost({
      jobs: [
        defaultJob("conversations", {
          state: { consecutiveErrors: 1, runningAtMs: 1_793_000_500_000 },
        }),
      ],
    });
    const runningMount = mountScribes(runningMock);
    await waitForCards(runningMount.root);
    expect(card(runningMount.root, "conversations").dataset.executionState).toBe("running");
    expect(
      card(runningMount.root, "conversations").querySelector(".sag-scribe-queue")?.textContent,
    ).toBe("Running");
    expect(action(runningMount.root, "conversations", "scribe-run")!.disabled).toBe(true);
    expect(action(runningMount.root, "conversations", "scribe-repair")!.disabled).toBe(true);

    // 4. Double-clicking confirm-accept and pause fires each RPC only once.
    const runGate = deferred<unknown>();
    const pauseGate = deferred<unknown>();
    const dblMock = createScribesHost({
      jobs: [defaultJob("conversations", { state: { consecutiveErrors: 1 } })],
      cronRunHandler: () => runGate.promise,
      cronUpdateHandler: () => pauseGate.promise,
    });
    const dblMount = mountScribes(dblMock);
    await waitForCards(dblMount.root);

    action(dblMount.root, "conversations", "scribe-run")!.click();
    const acceptBtn = dblMount.root
      .querySelector<HTMLElement>(".sag-confirm-dialog")!
      .querySelector<HTMLButtonElement>("[data-action='confirm-accept']")!;
    acceptBtn.click();
    acceptBtn.click();
    runGate.resolve({ enqueued: true });
    await vi.waitFor(() => {
      expect(dblMock.requests.filter((call) => call.method === "cron.run")).toHaveLength(1);
    });

    const pauseBtn = action(dblMount.root, "conversations", "scribe-pause")!;
    pauseBtn.click();
    pauseBtn.click();
    pauseGate.resolve({ id: "job-conversations", enabled: false });
    await vi.waitFor(() => {
      expect(dblMock.requests.filter((call) => call.method === "cron.update")).toHaveLength(1);
    });

    // 5. Queue admission (queued behind running scribe) + refused history entry are visually distinct.
    resetScribeSchedulerForTests();
    const activeBlocker = deferred();
    submitScribeRun({
      scribeId: "claim-consolidation",
      agentId: "main",
      trigger: "manual",
      task: () => activeBlocker.promise,
    });
    const qMock = createScribesHost({
      jobs: [
        defaultJob("claim-consolidation"),
        defaultJob("conversations", { state: { consecutiveErrors: 1 } }),
      ],
    });
    const qMount = mountScribes(qMock);
    await waitForCards(qMount.root);

    // Running scribe cannot be run again; failing second scribe can retry and gets queued.
    expect(action(qMount.root, "claim-consolidation", "scribe-run")!.disabled).toBe(true);
    action(qMount.root, "conversations", "scribe-run")!.click();
    qMount.root
      .querySelector<HTMLElement>(".sag-confirm-dialog")!
      .querySelector<HTMLButtonElement>("[data-action='confirm-accept']")!
      .click();
    await vi.waitFor(() => {
      const notice = qMount.root.querySelector<HTMLElement>("[data-testid='sag-action-notice']")!;
      expect(notice.textContent).toContain("Queued behind claim-consolidation");
      expect(notice.textContent).not.toContain("saved.");
    });
    await vi.waitFor(() => {
      expect(
        card(qMount.root, "conversations").querySelector(".sag-scribe-queue")?.textContent,
      ).toBe("Queued");
      expect(action(qMount.root, "conversations", "scribe-run")!.disabled).toBe(true);
    });
    activeBlocker.resolve();

    // Verify a refused/failed queue entry renders with Refused chip in run history.
    resetScribeSchedulerForTests();
    const refusedAdmission = submitScribeRun({
      scribeId: "conversations",
      agentId: "main",
      trigger: "manual",
      task: async () => {
        throw new Error("scheduler is stopped");
      },
    });
    await refusedAdmission.dispatched?.catch(() => {});
    const refMock = createScribesHost({
      jobs: [defaultJob("conversations")],
    });
    const refMount = mountScribes(refMock);
    await waitForCards(refMount.root);
    refMount.root
      .querySelector<HTMLButtonElement>(
        ".sag-scribe-card[data-scribe='conversations'] [data-action='scribe-select']",
      )!
      .click();
    await vi.waitFor(() => {
      expect(
        refMount.root.querySelector(".sag-scribe-run-queue[data-queue-state='failed']"),
      ).not.toBeNull();
    });
    const refusedRow = refMount.root.querySelector(
      ".sag-scribe-run-queue[data-queue-state='failed']",
    )!;
    expect(refusedRow.textContent).toContain("Refused");
    expect(refusedRow.textContent).toContain("scheduler is stopped");
  });

  it("traps Tab focus and closes confirm dialogs with Escape", async () => {
    const mock = createScribesHost({
      jobs: [defaultJob("conversations", { state: { consecutiveErrors: 1 } })],
    });
    const { root } = mountScribes(mock);
    await waitForCards(root);

    const trigger = action(root, "conversations", "scribe-run")!;
    trigger.focus();
    trigger.click();
    const dialog = root.querySelector<HTMLDialogElement>(".sag-confirm-dialog")!;
    const cancelBtn = dialog.querySelector<HTMLButtonElement>("[data-action='confirm-cancel']")!;
    const acceptBtn = dialog.querySelector<HTMLButtonElement>("[data-action='confirm-accept']")!;
    expect(document.activeElement).toBe(acceptBtn);

    dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    expect(document.activeElement).toBe(cancelBtn);
    dialog.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true }),
    );
    expect(document.activeElement).toBe(acceptBtn);

    press(dialog, "Escape");
    expect(root.querySelector(".sag-confirm-dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});
