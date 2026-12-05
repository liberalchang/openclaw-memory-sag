import type { PluginServiceSchedulerV1 } from "openclaw/plugin-sdk/plugin-entry";
import { type VaultAccess } from "../access.js";
import type { MemorySagConfig } from "../config/schema.js";
import type { RegistryStatusSnapshot } from "../registry/schema.js";
import type { LibraryAnchorResolverLike } from "../storage/client.js";
import type { RelinkInput, RelinkOutput, VaultStorageAccess } from "../vault/storage.js";
export declare const MAINTENANCE_JOB_ID = "memory-sag:maintenance";
/** Jobs in one pass, in order. Every job is zero-LLM and bounded per Store. */
export declare const MAINTENANCE_JOBS: readonly ["library-rescan", "sync-index", "relink", "anchor-reconcile", "chronicle-reconcile", "explore-reconcile"];
export type MaintenanceTrigger = "scheduled" | "manual";
export type MaintenanceOutcome = "ok" | "failed" | "skipped";
export type MaintenanceVault = {
    binding: string;
    label: string;
    outcome: MaintenanceOutcome;
    partitions: number;
    scanned: number;
    linked: number;
    ambiguous: number;
    noSubject: number;
    failed: number;
    message?: string;
};
export type MaintenanceRun = {
    trigger: MaintenanceTrigger;
    slot: string;
    startedAt: string;
    finishedAt: string;
    linked: number;
    vaults: MaintenanceVault[];
};
export type MaintenanceStatus = {
    enabled: boolean;
    writesEnabled: boolean;
    schedule: string;
    timezone: string;
    configError?: string;
    running: boolean;
    nextRunAt: string | null;
    lastRun: MaintenanceRun | null;
    jobs: string[];
};
export type MaintenanceRunResult = {
    ok: boolean;
    run: MaintenanceRun | null;
    message?: string;
};
/** Minimal zero-LLM storage surface the maintenance pass needs. */
export type MaintenanceStoreClient = {
    syncIndex(access: VaultStorageAccess): Promise<{
        indexedRecords: number;
        removedRecords: number;
    }>;
    relink(access: VaultStorageAccess, input: RelinkInput): Promise<RelinkOutput>;
    reconcileAnchors(access: VaultStorageAccess, library?: LibraryAnchorResolverLike): Promise<unknown>;
    reconcileChronicle(access: VaultStorageAccess): Promise<{
        reconciled: number;
        snapshot: string;
    }>;
    reconcileExploreGraph(access: VaultStorageAccess): Promise<unknown>;
};
export type MaintenanceLibrary = {
    rescan(): Promise<unknown>;
    reconcileExploreGraph?(): Promise<unknown>;
    checkAnchorTarget?: LibraryAnchorResolverLike["checkAnchorTarget"];
    dispose?: LibraryAnchorResolverLike["dispose"];
};
export type MaintenanceLogger = {
    info?(message: string): void;
    warn?(message: string): void;
};
export type MaintenanceOptions = {
    getConfig: () => MemorySagConfig;
    snapshot: () => Promise<RegistryStatusSnapshot>;
    library: MaintenanceLibrary;
    /** Run a job against one Store's pinned storage client. */
    runOnStore: <T>(access: VaultAccess, fn: (client: MaintenanceStoreClient, pinned: VaultAccess) => Promise<T> | T) => Promise<T>;
    log?: MaintenanceLogger;
};
/**
 * Plugin-owned nightly maintenance (zero LLM). One pass visits every registered
 * Store; one failing Store never stops the others. Manual and scheduled passes
 * share one mutex. `lastRun` is process memory only: a restart reports `null`.
 */
export declare class Maintenance {
    private readonly deps;
    private cron?;
    private configError?;
    private nextRunAtMs?;
    private started;
    private lastRun?;
    private passError?;
    private scheduler?;
    private running?;
    /** Bumped whenever the armed schedule changes; stale passes must not re-arm it. */
    private scheduleVersion;
    constructor(deps: MaintenanceOptions);
    private get config();
    private get active();
    private reloadCron;
    /**
     * Arm this service lifetime's schedule; no-op unless enabled, writable, and
     * parseable. A host registration failure is recorded in `configError` and
     * returned so a hot configuration update can roll back atomically.
     */
    start(scheduler?: PluginServiceSchedulerV1): {
        ok: boolean;
        error?: string;
    };
    /**
     * Apply a hot config change: re-read the cron and timezone, cancel the old
     * registration, and arm the new schedule. In-flight passes are unaffected
     * and must not re-arm the schedule once it has changed.
     */
    reconfigure(): {
        ok: boolean;
        error?: string;
    };
    /** Cancel the schedule and wait for any in-flight pass. */
    stop(): Promise<void>;
    /** Snapshot of the schedule and last pass without touching storage. */
    status(): MaintenanceStatus;
    /** Run one manual pass. Refuses while another pass runs or when writes are disabled. */
    runNow(): Promise<MaintenanceRunResult>;
    /** One pass for one trigger. Concurrent callers join the in-flight pass. */
    pass(trigger: MaintenanceTrigger, slot: number): Promise<MaintenanceRun | undefined>;
    private armNext;
    private execute;
    private anchorResolver;
}
//# sourceMappingURL=index.d.ts.map