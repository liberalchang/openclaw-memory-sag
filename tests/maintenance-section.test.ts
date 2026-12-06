/* @vitest-environment jsdom */

import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import controlUiPlugin from "../src/control-ui/control-ui.js";
import { readLocation } from "../src/control-ui/location.js";

type Answer = unknown | ((payload: Record<string, unknown>) => unknown);

type World = {
  answers?: Record<string, Answer>;
};

type Status = {
  enabled: boolean;
  writesEnabled: boolean;
  schedule: string;
  timezone: string;
  configError?: string;
  running: boolean;
  nextRunAt: string | null;
  lastRun: unknown;
  jobs: string[];
};

const emptyVault = {
  binding: "default",
  label: "Default Store",
  outcome: "ok",
  partitions: 1,
  scanned: 12,
  linked: 4,
  ambiguous: 1,
  noSubject: 2,
  failed: 0,
};

const defaultStatus: Status = {
  enabled: true,
  writesEnabled: true,
  schedule: "30 3 * * *",
  timezone: "UTC",
  running: false,
  nextRunAt: "2026-12-05T03:30:00.000Z",
  lastRun: null,
  jobs: [
    "library-rescan",
    "sync-index",
    "relink",
    "anchor-reconcile",
    "chronicle-reconcile",
    "explore-reconcile",
  ],
};

function defaultAnswers(status: Status = defaultStatus): Record<string, Answer> {
  return {
    stores_snapshot: {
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
    status: {
      initialized: true,
      storeKey: "default",
      vaultId: "v1",
      scope: "private",
      writesEnabled: true,
      readOnly: false,
      canReadLibrary: true,
      pendingMutations: 0,
      conflictMutations: 0,
      ontologyFingerprint: "a".repeat(64),
      git: { state: "committed", pending: 0, message: "Clean" },
      recordCounts: { total: 0, active: 0 },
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
    settings_snapshot: {
      config: { maintenance: { enabled: true, schedule: "30 3 * * *", timezone: "UTC" } },
      scoringStatus: { provider: "auto", backend: "bm25-only", degraded: true },
      libraryStats: {
        fileCount: 0,
        readyCount: 0,
        needsOcrCount: 0,
        errorCount: 0,
        mountedRootCount: 0,
      },
    },
    maintenance_status: status,
    maintenance_run: {
      ok: true,
      run: {
        trigger: "manual",
        slot: "2026-12-04T12:00:00.000Z",
        startedAt: "2026-12-04T12:00:00.000Z",
        finishedAt: "2026-12-04T12:00:01.000Z",
        linked: 4,
        vaults: [emptyVault],
      },
    },
    settings_update: { ok: true, config: {}, scoringStatus: {} },
  };
}

function createMockHost(world: World = {}) {
  const requests: Array<{ actionId: string; payload: Record<string, unknown> }> = [];
  const localeListeners = new Set<(locale: string) => void>();
  const answers = defaultAnswers();
  let locale = "en";
  let registeredPage:
    | { id: string; mount: (el: HTMLElement, ctx: unknown) => { dispose?: () => void } | void }
    | undefined;

  const host = {
    get locale() {
      return locale;
    },
    connection: { connected: true, canRead: true, canWrite: true },
    agents: { rows: [{ id: "main", name: "Main" }] },
    sessions: {
      rows: [],
      normalizeKey: (k?: string) => k ?? "",
      open: vi.fn(),
      refresh: vi.fn(async () => {}),
    },
    navigation: {
      openPage: vi.fn(),
      pageHref: (target: { id: string }) => `#${target.id}`,
    },
    redact: (text: string) => text,
    request: vi.fn(async (method: string, params: Record<string, unknown> = {}) => {
      if (method !== "plugins.sessionAction") {
        return {};
      }
      const actionId = String(params.actionId ?? "");
      requests.push({ actionId, payload: (params.payload ?? {}) as Record<string, unknown> });
      const answer =
        world.answers && actionId in world.answers ? world.answers[actionId] : answers[actionId];
      if (answer === undefined) {
        return { ok: false, error: `Unknown op ${actionId}` };
      }
      if (typeof answer === "function") {
        return {
          ok: true,
          result: await (answer as (p: Record<string, unknown>) => unknown)(
            (params.payload ?? {}) as Record<string, unknown>,
          ),
        };
      }
      return { ok: true, result: answer };
    }),
    onEvent: () => () => {},
    subscribe: () => () => {},
    ui: {
      registerNavigation: () => () => {},
      registerPage: (page: {
        id: string;
        mount: (el: HTMLElement, ctx: unknown) => { dispose?: () => void } | void;
      }) => {
        registeredPage = page;
        return () => {};
      },
      registerSessionPanel: () => () => {},
      onLocaleChange: (cb: (nextLocale: string) => void) => {
        localeListeners.add(cb);
        return () => localeListeners.delete(cb);
      },
    },
  };

  return {
    host,
    requests,
    getRegisteredPage: () => registeredPage,
    setLocale: (next: string) => {
      locale = next;
      for (const cb of localeListeners) cb(next);
    },
  };
}

function mountSettings(mock: ReturnType<typeof createMockHost>) {
  const deactivate = controlUiPlugin.activate(mock.host as never);
  const controller = new AbortController();
  const root = document.createElement("div");
  document.body.append(root);
  const view = mock.getRegisteredPage()!.mount(root, {
    host: mock.host,
    props: { "p.view": "settings", "p.section": "maintenance" },
    signal: controller.signal,
    presented: true,
  });
  onTestFinished(() => {
    controller.abort();
    (view as { dispose?: () => void } | undefined)?.dispose?.();
    (deactivate as (() => void) | undefined)?.();
  });
  return { root };
}

function findAction(root: HTMLElement, name: string): HTMLButtonElement | null {
  return root.querySelector<HTMLButtonElement>(`[data-action='${name}']`);
}

async function waitForMaintenance(root: HTMLElement): Promise<void> {
  await vi.waitFor(() => {
    expect(root.querySelector(".sag-maintenance")).not.toBeNull();
  });
}

describe("Settings → Maintenance section", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("adds the Maintenance section to navigation routing and keeps existing sections", async () => {
    expect(readLocation({ "p.section": "maintenance" }).section).toBe("maintenance");

    const mock = createMockHost();
    const { root } = mountSettings(mock);
    await waitForMaintenance(root);

    const nav = root.querySelector(".sag-settings-nav")!;
    expect(nav.querySelector("[data-section='maintenance']")).not.toBeNull();
    expect(nav.querySelector("[data-section='stores']")).not.toBeNull();
    expect(nav.querySelector("[data-section='scoring']")).not.toBeNull();
    expect(nav.querySelector("[data-section='vocab']")).not.toBeNull();
    expect(nav.querySelector("[data-section='status']")).not.toBeNull();
    expect(nav.textContent).toContain("Maintenance");
  });

  it("renders enabled, writes-disabled, config error, running, schedule, timezone, next run, and jobs", async () => {
    const status: Status = {
      ...defaultStatus,
      enabled: false,
      writesEnabled: false,
      configError: "Cron schedule \"bad\" must have five fields.",
      running: true,
      nextRunAt: null,
    };
    const mock = createMockHost({ answers: { maintenance_status: status } });
    const { root } = mountSettings(mock);
    await waitForMaintenance(root);

    const text = root.textContent ?? "";
    expect(text).toContain("Disabled");
    expect(text.toLowerCase()).toContain("writes are disabled");
    expect(text).toContain("must have five fields");
    expect(text).toContain("running");
    expect(text).toContain("30 3 * * *");
    expect(text).toContain("UTC");
    expect(text).toContain("No next run");
    expect(text).toContain("library-rescan");
    expect(text).toContain("chronicle-reconcile");

    const live = root.querySelector<HTMLElement>(
      ".sag-maintenance-status [role='status'][aria-live='polite']",
    )!;
    expect(live.hidden).toBe(false);
    expect(live.textContent).toContain("Maintenance is running");
  });

  it("renders the last-run task table and toggles the log", async () => {
    const status: Status = {
      ...defaultStatus,
      lastRun: {
        trigger: "scheduled",
        slot: "2026-12-04T03:30:00.000Z",
        startedAt: "2026-12-04T03:30:00.000Z",
        finishedAt: "2026-12-04T03:30:02.000Z",
        linked: 5,
        vaults: [
          emptyVault,
          {
            binding: "team",
            label: "Team Store",
            outcome: "failed",
            partitions: 1,
            scanned: 3,
            linked: 1,
            ambiguous: 0,
            noSubject: 0,
            failed: 2,
            message: "store exploded",
          },
        ],
      },
    };
    const mock = createMockHost({ answers: { maintenance_status: status } });
    const { root } = mountSettings(mock);
    await waitForMaintenance(root);

    const log = root.querySelector<HTMLElement>(".sag-maintenance-log")!;
    expect(log.hidden).toBe(true);
    const toggle = findAction(root, "maintenance-toggle-log")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    toggle.click();
    expect(log.hidden).toBe(false);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    const rows = log.querySelectorAll("tbody tr");
    expect(rows).toHaveLength(2);
    expect(log.textContent).toContain("Default Store");
    expect(log.textContent).toContain("Team Store");
    expect(log.textContent).toContain("store exploded");
    expect(log.textContent).toContain("Scheduled");
    expect(log.textContent).toContain("5");

    toggle.click();
    expect(log.hidden).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });

  it("shows empty states for no last run and no registered Store", async () => {
    const mock = createMockHost();
    const { root } = mountSettings(mock);
    await waitForMaintenance(root);
    expect(root.textContent).toContain("has not run yet");

    const noStores = createMockHost({
      answers: {
        stores_snapshot: {
          initialized: false,
          registryId: "reg-1",
          generation: 0,
          defaultAgent: "main",
          stores: [],
          grants: [],
          activeCutover: null,
          agentBindings: {},
          configuredStores: {},
        },
      },
    });
    document.body.innerHTML = "";
    const second = mountSettings(noStores);
    await waitForMaintenance(second.root);
    expect(second.root.textContent).toContain("No Store is registered yet");
  });

  it("submits enabled/schedule/timezone through settings_update", async () => {
    const mock = createMockHost();
    const { root } = mountSettings(mock);
    await waitForMaintenance(root);

    const enabled = root.querySelector<HTMLInputElement>("input[name='maintenanceEnabled']")!;
    const schedule = root.querySelector<HTMLInputElement>("input[name='maintenanceSchedule']")!;
    const timezone = root.querySelector<HTMLInputElement>("input[name='maintenanceTimezone']")!;
    enabled.checked = false;
    schedule.value = "15 4 * * *";
    timezone.value = "Asia/Shanghai";

    findAction(root, "maintenance-save")!.click();
    await vi.waitFor(() => {
      expect(
        mock.requests.some(
          (r) => r.actionId === "settings_update" && r.payload.maintenance !== undefined,
        ),
      ).toBe(true);
    });
    const call = mock.requests.find(
      (r) => r.actionId === "settings_update" && r.payload.maintenance !== undefined,
    )!;
    expect(call.payload).toMatchObject({
      maintenance: { enabled: false, schedule: "15 4 * * *", timezone: "Asia/Shanghai" },
      reason: "control-ui-maintenance-update",
    });
  });

  it("keeps the draft input and shows the server error when cron is invalid", async () => {
    const mock = createMockHost({
      answers: {
        settings_update: () => {
          throw new Error('Cron schedule "not a cron" must have five fields.');
        },
      },
    });
    const { root } = mountSettings(mock);
    await waitForMaintenance(root);

    const schedule = root.querySelector<HTMLInputElement>("input[name='maintenanceSchedule']")!;
    schedule.value = "not a cron";
    findAction(root, "maintenance-save")!.click();

    await vi.waitFor(() => {
      expect(root.querySelector(".sag-error")?.textContent).toContain("must have five fields");
    });
    expect(
      root.querySelector<HTMLInputElement>("input[name='maintenanceSchedule']")!.value,
    ).toBe("not a cron");
  });

  it("runs maintenance only after confirmation, and cancel does not invoke it", async () => {
    const mock = createMockHost();
    const { root } = mountSettings(mock);
    await waitForMaintenance(root);

    findAction(root, "maintenance-run-now")!.click();
    const dialog = root.querySelector<HTMLDialogElement>("dialog.sag-confirm-dialog")!;
    expect(dialog).not.toBeNull();
    dialog.querySelector<HTMLButtonElement>("[data-action='confirm-accept']")!.click();
    await vi.waitFor(() => {
      expect(mock.requests.some((r) => r.actionId === "maintenance_run")).toBe(true);
    });

    const callsAfterConfirm = mock.requests.filter((r) => r.actionId === "maintenance_run").length;
    findAction(root, "maintenance-run-now")!.click();
    const cancelDialog = root.querySelector<HTMLDialogElement>("dialog.sag-confirm-dialog")!;
    cancelDialog.parentElement
      ?.querySelector("dialog.sag-confirm-dialog button.sag-quiet")
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await Promise.resolve();
    expect(mock.requests.filter((r) => r.actionId === "maintenance_run")).toHaveLength(
      callsAfterConfirm,
    );
  });

  it("disables manual run and gives a reason when running or writes are disabled", async () => {
    const running = createMockHost({
      answers: { maintenance_status: { ...defaultStatus, running: true } },
    });
    const first = mountSettings(running);
    await waitForMaintenance(first.root);
    const runningBtn = findAction(first.root, "maintenance-run-now") as HTMLButtonElement;
    expect(runningBtn.disabled).toBe(true);
    expect(first.root.textContent).toContain("already running");

    document.body.innerHTML = "";
    const readOnly = createMockHost({
      answers: { maintenance_status: { ...defaultStatus, writesEnabled: false } },
    });
    const second = mountSettings(readOnly);
    await waitForMaintenance(second.root);
    const readOnlyBtn = findAction(second.root, "maintenance-run-now") as HTMLButtonElement;
    expect(readOnlyBtn.disabled).toBe(true);
    expect(second.root.textContent?.toLowerCase()).toContain("writes are disabled");
  });

  it("shows a load error with retry and recovers", async () => {
    let attempts = 0;
    const mock = createMockHost({
      answers: {
        maintenance_status: () => {
          attempts += 1;
          if (attempts === 1) {
            throw new Error("Gateway unavailable");
          }
          return defaultStatus;
        },
      },
    });
    const { root } = mountSettings(mock);

    await vi.waitFor(() => {
      expect(root.textContent).toContain("Gateway unavailable");
    });
    const retry = [...root.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
      btn.textContent?.toLowerCase().includes("retry"),
    );
    expect(retry).not.toBeNull();
    retry!.click();
    await waitForMaintenance(root);
    expect(attempts).toBeGreaterThanOrEqual(2);
  });

  it("renders Chinese copy and switches to English on locale change", async () => {
    const mock = createMockHost();
    mock.setLocale("zh-CN");
    const { root } = mountSettings(mock);
    await waitForMaintenance(root);
    expect(root.querySelector("[data-section='maintenance']")?.textContent).toContain("维护");
    expect(root.textContent).toContain("维护状态");

    mock.setLocale("en");
    await vi.waitFor(() => {
      expect(root.querySelector("[data-section='maintenance']")?.textContent).toContain(
        "Maintenance",
      );
    });
  });

  it("keeps the confirmation dialog keyboard accessible and restores focus on cancel", async () => {
    const mock = createMockHost();
    const { root } = mountSettings(mock);
    await waitForMaintenance(root);

    const runBtn = findAction(root, "maintenance-run-now")!;
    runBtn.focus();
    runBtn.click();
    const dialog = root.querySelector<HTMLDialogElement>("dialog.sag-confirm-dialog")!;
    const confirm = dialog.querySelector<HTMLButtonElement>("[data-action='confirm-accept']")!;
    expect(confirm.type).toBe("button");
    expect(dialog.getAttribute("aria-label")).toBeTruthy();

    dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
    expect(root.querySelector("dialog.sag-confirm-dialog")).toBeNull();
    expect(document.activeElement).toBe(runBtn);
    expect(mock.requests.some((r) => r.actionId === "maintenance_run")).toBe(false);
  });
});
