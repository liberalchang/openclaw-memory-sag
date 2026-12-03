import { describe, expect, it } from "vitest";
import type { PluginServiceSchedulerV1 } from "openclaw/plugin-sdk/plugin-entry";
import type { MemorySagConfig } from "../src/config/schema.js";
import type { RegistryStatusSnapshot, StoreRecord } from "../src/registry/schema.js";
import type { VaultAccess } from "../src/access.js";
import type { RelinkOutput } from "../src/vault/storage.js";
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
};

function fixture(options: FixtureOptions = {}) {
  const calls: string[] = [];
  const config = options.config ?? baseConfig();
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
        return relinkOutput(access.storeKey === "default" ? 4 : 5);
      },
      async reconcileAnchors() {
        calls.push(`anchors:${access.storeKey}`);
        return [];
      },
      async reconcileChronicle() {
        calls.push(`chronicle:${access.storeKey}`);
        return { reconciled: 1, snapshot: `snap-${access.storeKey}` };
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
    },
    runOnStore,
    log: { info: () => {}, warn: () => {} },
  });

  return {
    maintenance,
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
});
