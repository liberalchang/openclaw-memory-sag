import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { PluginServiceSchedulerV1 } from "openclaw/plugin-sdk/plugin-entry";
import type { MemorySagConfig } from "../src/config/schema.js";
import type { RegistryStatusSnapshot, StoreRecord } from "../src/registry/schema.js";
import type { VaultAccess } from "../src/access.js";
import { StorageHost } from "../src/storage/host.js";
import type { RelinkOutput, VaultStorageAccess } from "../src/vault/storage.js";
import {
  Maintenance,
  MAINTENANCE_JOBS,
  type MaintenanceStoreClient,
} from "../src/maintenance/index.js";

type Scheduler = Required<Pick<PluginServiceSchedulerV1, "scheduleCron" | "cancel">>;

function baseConfig(overrides: Partial<MemorySagConfig> = {}): MemorySagConfig {
  return {
    operatorRead: true,
    writesEnabled: true,
    stores: {},
    scoring: {} as never,
    library: {} as never,
    recallGate: {} as never,
    pageBudgets: {} as never,
    maintenance: { enabled: true, schedule: "0 3 * * *", timezone: "UTC" },
    ...overrides,
  } as MemorySagConfig;
}

function store(overrides: Partial<StoreRecord> = {}): StoreRecord {
  const storeKey = overrides.storeKey ?? "default";
  return {
    storeKey,
    vaultId: `vault-${storeKey}`,
    status: "active",
    storeDir: `/tmp/${storeKey}`,
    stateDbPath: `/tmp/${storeKey}/state.sqlite`,
    vaultDir: `/tmp/${storeKey}/vault`,
    agents: ["main"],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function snapshot(stores: StoreRecord[]): RegistryStatusSnapshot {
  return {
    initialized: true,
    registryId: "registry-1",
    generation: 1,
    defaultAgent: "main",
    stores,
    grants: [],
    activeCutover: null,
    agentBindings: {},
  };
}

function readTree(root: string): Record<string, string> {
  const files: Record<string, string> = {};
  if (!existsSync(root)) {
    return files;
  }
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        files[path.relative(root, full).replace(/\\/g, "/")] = readFileSync(full, "utf8");
      }
    }
  };
  walk(root);
  return files;
}

function relinkOutput(linked: number): RelinkOutput {
  return {
    dryRun: false,
    scanned: linked + 3,
    linked,
    ambiguous: 1,
    noSubject: 2,
    failed: 0,
    examples: [],
    nextCursor: null,
    message: "ok",
  };
}

function fakeScheduler(): Scheduler & {
  scheduled: Array<{
    id: string;
    schedule: string;
    timezone?: string;
    run: () => Promise<void> | void;
  }>;
  cancelled: string[];
} {
  const scheduled: Array<{
    id: string;
    schedule: string;
    timezone?: string;
    run: () => Promise<void> | void;
  }> = [];
  const cancelled: string[] = [];
  return {
    scheduled,
    cancelled,
    scheduleCron: (spec) => {
      scheduled.push(spec);
    },
    cancel: (id) => {
      cancelled.push(id);
    },
  };
}

type FixtureOptions = {
  config?: MemorySagConfig;
  stores?: StoreRecord[];
  rescan?: () => Promise<unknown>;
  failStore?: string;
  defer?: { promise: Promise<void> };
  relinkCursors?: Array<string | null>;
};

function fixture(options: FixtureOptions = {}) {
  const calls: string[] = [];
  const config = options.config ?? baseConfig();
  const cursors = [...(options.relinkCursors ?? [])];
  let rescanCalls = 0;
  const runOnStore = async <T>(
    access: VaultAccess,
    fn: (client: MaintenanceStoreClient, pinned: VaultAccess) => Promise<T> | T,
  ): Promise<T> => {
    calls.push(`store:${access.storeKey}`);
    if (options.defer) {
      await options.defer.promise;
    }
    if (options.failStore === access.storeKey) {
      throw new Error(`store ${access.storeKey} exploded`);
    }
    const client: MaintenanceStoreClient = {
      async syncIndex() {
        calls.push(`sync-index:${access.storeKey}`);
        return { indexedRecords: 1, removedRecords: 0 };
      },
      async relink() {
        calls.push(`relink:${access.storeKey}`);
        const nextCursor = cursors.length > 0 ? cursors.shift()! : null;
        return {
          ...relinkOutput(access.storeKey === "default" ? 4 : 5),
          nextCursor,
        };
      },
      async reconcileAnchors() {
        calls.push(`anchors:${access.storeKey}`);
        return [];
      },
      async reconcileChronicle() {
        calls.push(`chronicle:${access.storeKey}`);
        return { reconciled: 1, snapshot: `snap-${access.storeKey}` };
      },
      async reconcileExploreGraph() {
        calls.push(`explore:${access.storeKey}`);
        return {
          graphVersion: 1,
          nodeCount: 1,
          edgeCount: 0,
          communityCount: 1,
          mode: "full",
          summaryFingerprint: "fp",
          summaryCount: 1,
        };
      },
    };
    return fn(client, access);
  };

  const maintenance = new Maintenance({
    getConfig: () => config,
    snapshot: async () => snapshot(options.stores ?? []),
    library: {
      rescan: async () => {
        rescanCalls++;
        if (options.rescan) {
          return options.rescan();
        }
        calls.push("library-rescan");
        return { scannedRoots: 0, indexedFiles: 0, removedFiles: 0 };
      },
      reconcileExploreGraph: async () => {
        calls.push("library-explore");
        return {
          graphVersion: 1,
          nodeCount: 0,
          edgeCount: 0,
          communityCount: 0,
          mode: "full",
          summaryFingerprint: "fp",
          summaryCount: 0,
        };
      },
    },
    runOnStore,
    log: { info: () => {}, warn: () => {} },
  });

  return {
    maintenance,
    config,
    calls,
    get rescanCalls() {
      return rescanCalls;
    },
  };
}

describe("Maintenance", () => {
  it("reports disabled, writes-disabled, invalid cron, and idle/running status", async () => {
    const disabled = fixture({
      config: baseConfig({ maintenance: { enabled: false, schedule: "0 3 * * *", timezone: "UTC" } }),
    });
    const scheduler = fakeScheduler();
    await disabled.maintenance.start(scheduler);
    const disabledStatus = disabled.maintenance.status();
    expect(disabledStatus.enabled).toBe(false);
    expect(disabledStatus.writesEnabled).toBe(true);
    expect(disabledStatus.nextRunAt).toBeNull();
    expect(disabledStatus.running).toBe(false);
    expect(disabledStatus.lastRun).toBeNull();
    expect(disabledStatus.jobs).toEqual([...MAINTENANCE_JOBS]);
    expect(scheduler.scheduled).toHaveLength(0);

    const noWrites = fixture({ config: baseConfig({ writesEnabled: false }) });
    await noWrites.maintenance.start(fakeScheduler());
    const noWritesStatus = noWrites.maintenance.status();
    expect(noWritesStatus.writesEnabled).toBe(false);
    expect(noWritesStatus.nextRunAt).toBeNull();
    await expect(noWrites.maintenance.runNow()).resolves.toMatchObject({
      ok: false,
      run: null,
    });

    const badCron = fixture({
      config: baseConfig({
        maintenance: { enabled: true, schedule: "not a cron", timezone: "UTC" },
      }),
    });
    expect(badCron.maintenance.status().configError).toContain("five fields");
    expect(badCron.maintenance.status().nextRunAt).toBeNull();

    const good = fixture();
    const goodScheduler = fakeScheduler();
    await good.maintenance.start(goodScheduler);
    const goodStatus = good.maintenance.status();
    expect(goodStatus.nextRunAt).not.toBeNull();
    expect(Date.parse(goodStatus.nextRunAt!)).toBeGreaterThan(Date.now());
    expect(goodScheduler.scheduled).toHaveLength(1);
    expect(goodScheduler.scheduled[0]).toMatchObject({
      id: "memory-sag:maintenance",
      schedule: "0 3 * * *",
      timezone: "UTC",
    });

    await good.maintenance.stop();
    expect(goodScheduler.cancelled).toContain("memory-sag:maintenance");
    expect(good.maintenance.status().nextRunAt).toBeNull();
  });

  it("isolates a failing Store, continues others, and aggregates relink counts", async () => {
    const target = fixture({
      stores: [
        store({ storeKey: "default", agents: ["main"] }),
        store({ storeKey: "team", vaultId: "vault-team", agents: ["team"] }),
        store({ storeKey: "empty", vaultId: "vault-empty", agents: [] }),
        store({ storeKey: "retired", vaultId: "vault-retired", status: "retired" }),
      ],
      failStore: "team",
    });

    const run = await target.maintenance.runNow();
    expect(run.ok).toBe(true);
    expect(run.run).not.toBeNull();
    expect(run.run!.trigger).toBe("manual");
    expect(run.run!.linked).toBe(4);
    expect(run.run!.vaults).toHaveLength(4);

    const skippedEmpty = run.run!.vaults.find((v) => v.binding === "empty")!;
    expect(skippedEmpty.outcome).toBe("skipped");
    expect(skippedEmpty.message).toContain("no agents");
    const skippedRetired = run.run!.vaults.find((v) => v.binding === "retired")!;
    expect(skippedRetired.outcome).toBe("skipped");
    expect(skippedRetired.message).toContain("retired");

    const ok = run.run!.vaults.find((v) => v.binding === "default")!;
    expect(ok.outcome).toBe("ok");
    expect(ok.linked).toBe(4);
    expect(ok.ambiguous).toBe(1);
    expect(ok.noSubject).toBe(2);
    expect(ok.partitions).toBe(1);

    const failed = run.run!.vaults.find((v) => v.binding === "team")!;
    expect(failed.outcome).toBe("failed");
    expect(failed.message).toContain("exploded");

    // Skipped stores never enter the queue.
    expect(target.calls).not.toContain("store:empty");
    expect(target.calls).not.toContain("store:retired");
    expect(target.calls).toContain("library-rescan");

    // One store's failure does not stop the second store's jobs.
    expect(target.calls).toContain("sync-index:default");
    expect(target.calls).toContain("relink:default");
    expect(target.calls).toContain("anchors:default");
    expect(target.calls).toContain("chronicle:default");
  });

  it("keeps Vault jobs running when the Library rescan fails", async () => {
    const target = fixture({
      stores: [store({ storeKey: "default", agents: ["main"] })],
      rescan: async () => {
        throw new Error("library unavailable");
      },
    });

    const run = await target.maintenance.runNow();
    expect(run.ok).toBe(true);
    expect(run.run!.vaults[0]!.outcome).toBe("ok");
    expect(run.run!.linked).toBe(4);
    expect(target.rescanCalls).toBe(1);
    expect(target.calls).toContain("relink:default");
  });

  it("never overlaps a manual and a scheduled pass", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const target = fixture({
      stores: [store({ storeKey: "default", agents: ["main"] })],
      defer: { promise: gate },
    });

    const first = target.maintenance.pass("scheduled", Date.now());
    await Promise.resolve();
    const second = await target.maintenance.runNow();
    expect(second.ok).toBe(false);
    expect(second.run).toBeNull();
    expect(second.message).toContain("already running");
    expect(target.maintenance.status().running).toBe(true);

    release();
    const run = await first;
    expect(run?.trigger).toBe("scheduled");
    expect(target.maintenance.status().running).toBe(false);
  });

  it("schedules with the configured cron and records a scheduled lastRun", async () => {
    const target = fixture({
      stores: [store({ storeKey: "default", agents: ["main"] })],
    });
    const scheduler = fakeScheduler();
    await target.maintenance.start(scheduler);

    await scheduler.scheduled[0]!.run();
    const status = target.maintenance.status();
    expect(status.lastRun?.trigger).toBe("scheduled");
    expect(status.lastRun?.vaults[0]?.outcome).toBe("ok");
    expect(status.nextRunAt).not.toBeNull();
  });

  it("records the computed cron slot instead of the delayed fire time", async () => {
    const target = fixture({
      stores: [store({ storeKey: "default", agents: ["main"] })],
    });
    const scheduler = fakeScheduler();
    await target.maintenance.start(scheduler);
    const armedSlot = target.maintenance.status().nextRunAt;
    expect(armedSlot).not.toBeNull();

    // Fire late: the pass must still record the slot it was armed for.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await scheduler.scheduled[0]!.run();
    expect(target.maintenance.status().lastRun?.slot).toBe(armedSlot);
  });

  it("does not advertise nextRunAt when the host has no scheduleCron or registration throws", async () => {
    const missing = fixture();
    missing.maintenance.start({ cancel: () => {} });
    expect(missing.maintenance.status().nextRunAt).toBeNull();

    const throwing = fixture();
    throwing.maintenance.start({
      scheduleCron: () => {
        throw new Error("host rejected schedule");
      },
      cancel: () => {},
    });
    expect(throwing.maintenance.status().nextRunAt).toBeNull();
  });

  it("runs jobs in order: library rescan, then sync-index, relink, anchors, chronicle", async () => {
    const target = fixture({
      stores: [store({ storeKey: "default", agents: ["main"] })],
    });
    await target.maintenance.runNow();
    expect(target.calls).toEqual([
      "library-rescan",
      "library-explore",
      "store:default",
      "sync-index:default",
      "relink:default",
      "anchors:default",
      "chronicle:default",
      "explore:default",
    ]);
  });

  it("drains relink cursor pages so a backlog is not limited to one page", async () => {
    const target = fixture({
      stores: [store({ storeKey: "default", agents: ["main"] })],
      relinkCursors: ["cursor-1", "cursor-2", null],
    });
    const run = await target.maintenance.runNow();
    expect(target.calls.filter((call) => call === "relink:default")).toHaveLength(3);
    expect(run.run?.linked).toBe(12);
  });

  it("reports a host registration failure and records it as a config error", () => {
    const target = fixture();
    const scheduler = fakeScheduler();
    const scheduleCron = scheduler.scheduleCron;
    scheduler.scheduleCron = () => {
      throw new Error("host rejected schedule");
    };
    const res = target.maintenance.start(scheduler);
    expect(res.ok).toBe(false);
    expect(res.error).toContain("host rejected schedule");
    const status = target.maintenance.status();
    expect(status.configError).toContain("host rejected schedule");
    expect(status.nextRunAt).toBeNull();

    // Restoring a valid registration clears the recorded error.
    scheduler.scheduleCron = scheduleCron;
    expect(target.maintenance.reconfigure().ok).toBe(true);
    expect(target.maintenance.status().configError).toBeUndefined();
    expect(target.maintenance.status().nextRunAt).not.toBeNull();
  });

  it("rejects an impossible day/month schedule without scanning the calendar", () => {
    const target = fixture({
      config: baseConfig({
        maintenance: { enabled: true, schedule: "0 0 31 2 *", timezone: "UTC" },
      }),
    });
    const scheduler = fakeScheduler();
    const started = Date.now();
    const res = target.maintenance.start(scheduler);
    expect(Date.now() - started).toBeLessThan(500);
    expect(res.ok).toBe(false);
    expect(res.error).toContain("never fires");
    expect(scheduler.scheduled).toHaveLength(0);
    const status = target.maintenance.status();
    expect(status.configError).toContain("never fires");
    expect(status.nextRunAt).toBeNull();
  });

  it("does not let an in-flight pass overwrite a reconfigured next run", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const target = fixture({
      stores: [store({ storeKey: "default", agents: ["main"] })],
      defer: { promise: gate },
    });
    const scheduler = fakeScheduler();
    target.maintenance.start(scheduler);
    const firstNext = target.maintenance.status().nextRunAt;

    const pass = target.maintenance.pass("manual", Date.now());
    await Promise.resolve();
    expect(target.maintenance.status().running).toBe(true);

    target.config.maintenance = {
      enabled: true,
      schedule: "0 5 * * *",
      timezone: "Asia/Shanghai",
    };
    expect(target.maintenance.reconfigure().ok).toBe(true);
    const armed = target.maintenance.status().nextRunAt;
    expect(armed).not.toBeNull();
    expect(armed).not.toBe(firstNext);

    release();
    await pass;
    expect(target.maintenance.status().running).toBe(false);
    // The pass that began under the old schedule must not recompute nextRunAt.
    expect(target.maintenance.status().nextRunAt).toBe(armed);
  });

  it("reconfigure cancels and re-arms with the updated schedule and supports disable", async () => {
    const target = fixture();
    const scheduler = fakeScheduler();
    target.maintenance.start(scheduler);
    expect(scheduler.scheduled).toHaveLength(1);
    expect(target.maintenance.status().nextRunAt).not.toBeNull();

    target.config.maintenance = {
      enabled: true,
      schedule: "0 5 * * *",
      timezone: "Asia/Shanghai",
    };
    target.maintenance.reconfigure();
    expect(scheduler.cancelled).toContain("memory-sag:maintenance");
    expect(scheduler.scheduled).toHaveLength(2);
    expect(scheduler.scheduled[1]).toMatchObject({
      id: "memory-sag:maintenance",
      schedule: "0 5 * * *",
      timezone: "Asia/Shanghai",
    });
    const armed = target.maintenance.status();
    expect(armed.schedule).toBe("0 5 * * *");
    expect(armed.timezone).toBe("Asia/Shanghai");
    expect(armed.nextRunAt).not.toBeNull();

    target.config.maintenance = { ...target.config.maintenance, enabled: false };
    target.maintenance.reconfigure();
    expect(target.maintenance.status().enabled).toBe(false);
    expect(target.maintenance.status().nextRunAt).toBeNull();
  });

  it("joins an in-flight pass on stop and clears nextRunAt", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const target = fixture({
      stores: [store({ storeKey: "default", agents: ["main"] })],
      defer: { promise: gate },
    });
    const scheduler = fakeScheduler();
    await target.maintenance.start(scheduler);
    expect(target.maintenance.status().nextRunAt).not.toBeNull();

    const pass = target.maintenance.pass("manual", Date.now());
    await Promise.resolve();
    const stopping = target.maintenance.stop();
    release();
    await stopping;
    const run = await pass;

    expect(run?.trigger).toBe("manual");
    expect(scheduler.cancelled).toContain("memory-sag:maintenance");
    const status = target.maintenance.status();
    expect(status.running).toBe(false);
    expect(status.nextRunAt).toBeNull();
  });
});

describe("StorageHost.reconcileChronicle", () => {
  it("rejects a fenced access and writes only the rebuildable projection", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sag-maint-host-"));
    const vaultDir = path.join(dir, "vault");
    const host = new StorageHost({
      storeKey: "default",
      vaultId: "default-1",
      storeDir: path.join(dir, "store"),
      stateDbPath: path.join(dir, "state.sqlite"),
      vaultDir,
    });
    const access: VaultStorageAccess = {
      agentId: "main",
      storeKey: "default",
      scope: { visibility: "private" as const },
      canReadLibrary: true,
      assertCurrent: () => {},
    };
    try {
      await host.savePage(access, {
        requestId: "req-maint-host-1",
        type: "person",
        title: "Maintenance Host Test",
        body: "Projection-only maintenance.",
      });
      const before = readTree(vaultDir);
      const result = await host.reconcileChronicle(access);
      expect(result.reconciled).toBeGreaterThan(0);
      expect(result.snapshot).toMatch(/^[a-f0-9]{64}$/);
      // Markdown and artifacts are untouched; only state.sqlite projection rows change.
      expect(readTree(vaultDir)).toEqual(before);
      const rows = host.db
        .prepare("SELECT COUNT(*) AS count FROM temporal_records_v1")
        .get() as { count: number };
      expect(Number(rows.count)).toBeGreaterThan(0);

      const fenced: VaultStorageAccess = {
        ...access,
        assertCurrent: () => {
          throw new Error("authority fenced");
        },
      };
      await expect(host.reconcileChronicle(fenced)).rejects.toThrow("authority fenced");
    } finally {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
