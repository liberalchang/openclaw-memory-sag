import { resolveFeaturePrincipal } from "../access.js";
import { truncateUtf16Safe } from "../host-compat/text.js";
import { isSchedulable, nextRun, parseCron } from "../scribes/cron.js";
export const MAINTENANCE_JOB_ID = "memory-sag:maintenance";
/** Jobs in one pass, in order. Every job is zero-LLM and bounded per Store. */
export const MAINTENANCE_JOBS = [
    "library-rescan",
    "sync-index",
    "relink",
    "anchor-reconcile",
    "chronicle-reconcile",
    "explore-reconcile",
];
/** Relink page size per Store per pass. */
const RELINK_PAGE = 500;
/** Bounded relink pages per Store per pass; remaining backlog drains next night. */
const MAX_RELINK_PAGES = 20;
const MAX_VAULTS = 500;
/**
 * Plugin-owned nightly maintenance (zero LLM). One pass visits every registered
 * Store; one failing Store never stops the others. Manual and scheduled passes
 * share one mutex. `lastRun` is process memory only: a restart reports `null`.
 */
export class Maintenance {
    deps;
    cron;
    configError;
    nextRunAtMs;
    started = false;
    lastRun;
    passError;
    scheduler;
    running;
    /** Bumped whenever the armed schedule changes; stale passes must not re-arm it. */
    scheduleVersion = 0;
    constructor(deps) {
        this.deps = deps;
        this.reloadCron();
    }
    get config() {
        return this.deps.getConfig();
    }
    get active() {
        return (this.config.maintenance.enabled && this.config.writesEnabled && Boolean(this.cron));
    }
    reloadCron() {
        const { schedule, timezone } = this.config.maintenance;
        try {
            this.cron = parseCron(schedule, timezone);
            this.configError = undefined;
        }
        catch (err) {
            this.cron = undefined;
            this.configError = err instanceof Error ? err.message : String(err);
        }
    }
    /**
     * Arm this service lifetime's schedule; no-op unless enabled, writable, and
     * parseable. A host registration failure is recorded in `configError` and
     * returned so a hot configuration update can roll back atomically.
     */
    start(scheduler) {
        this.scheduleVersion += 1;
        const previousScheduler = this.scheduler;
        if (previousScheduler && previousScheduler !== scheduler) {
            previousScheduler.cancel?.(MAINTENANCE_JOB_ID);
        }
        this.scheduler = scheduler;
        scheduler?.cancel?.(MAINTENANCE_JOB_ID);
        this.started = false;
        this.nextRunAtMs = undefined;
        if (!scheduler?.scheduleCron) {
            return { ok: true };
        }
        if (this.configError) {
            this.deps.log?.warn?.(`Memory SAG maintenance is not scheduled: ${this.configError}`);
            return { ok: false, error: this.configError };
        }
        if (!this.active || !this.cron) {
            return { ok: true };
        }
        if (!isSchedulable(this.cron)) {
            this.configError = `Cron schedule "${this.cron.expr}" never fires.`;
            this.deps.log?.warn?.(`Memory SAG maintenance is not scheduled: ${this.configError}`);
            return { ok: false, error: this.configError };
        }
        let slot;
        try {
            slot = nextRun(this.cron, Date.now());
        }
        catch (err) {
            this.configError = err instanceof Error ? err.message : String(err);
            this.deps.log?.warn?.(`Memory SAG maintenance is not scheduled: ${this.configError}`);
            return { ok: false, error: this.configError };
        }
        const { schedule, timezone } = this.config.maintenance;
        try {
            scheduler.scheduleCron({
                id: MAINTENANCE_JOB_ID,
                schedule,
                timezone,
                // Record the computed cron slot, not the delayed fire time.
                run: () => this.pass("scheduled", this.nextRunAtMs ?? slot).then(() => undefined),
            });
        }
        catch (err) {
            this.configError = err instanceof Error ? err.message : String(err);
            this.deps.log?.warn?.(`Memory SAG maintenance is not scheduled: ${this.configError}`);
            return { ok: false, error: this.configError };
        }
        // Only advertise a next run once the host accepted the registration.
        this.nextRunAtMs = slot;
        this.started = true;
        return { ok: true };
    }
    /**
     * Apply a hot config change: re-read the cron and timezone, cancel the old
     * registration, and arm the new schedule. In-flight passes are unaffected
     * and must not re-arm the schedule once it has changed.
     */
    reconfigure() {
        this.scheduleVersion += 1;
        this.reloadCron();
        if (!this.scheduler) {
            // Nothing is armed in this lifetime; status still reports any config error.
            this.started = false;
            this.nextRunAtMs = undefined;
            return { ok: true };
        }
        return this.start(this.scheduler);
    }
    /** Cancel the schedule and wait for any in-flight pass. */
    async stop() {
        this.scheduler?.cancel?.(MAINTENANCE_JOB_ID);
        this.scheduler = undefined;
        this.started = false;
        this.nextRunAtMs = undefined;
        await this.running?.catch(() => { });
    }
    /** Snapshot of the schedule and last pass without touching storage. */
    status() {
        const { enabled, schedule, timezone } = this.config.maintenance;
        return {
            enabled,
            writesEnabled: this.config.writesEnabled,
            schedule,
            timezone,
            ...(this.configError ? { configError: this.configError } : {}),
            running: Boolean(this.running),
            nextRunAt: this.started && this.active && this.nextRunAtMs !== undefined
                ? new Date(this.nextRunAtMs).toISOString()
                : null,
            lastRun: this.lastRun ?? null,
            jobs: [...MAINTENANCE_JOBS],
        };
    }
    /** Run one manual pass. Refuses while another pass runs or when writes are disabled. */
    async runNow() {
        if (!this.config.writesEnabled) {
            return {
                ok: false,
                run: null,
                message: "Memory writes are disabled by configuration (writesEnabled=false).",
            };
        }
        if (this.running) {
            return { ok: false, run: null, message: "Maintenance is already running." };
        }
        const run = await this.pass("manual", Date.now());
        if (!run) {
            return {
                ok: false,
                run: null,
                message: this.passError
                    ? `Maintenance pass failed: ${this.passError}`
                    : "Maintenance pass failed.",
            };
        }
        return { ok: true, run };
    }
    /** One pass for one trigger. Concurrent callers join the in-flight pass. */
    pass(trigger, slot) {
        if (this.running) {
            return this.running;
        }
        this.passError = undefined;
        const version = this.scheduleVersion;
        const running = this.execute(trigger, slot)
            .catch((err) => {
            this.passError = err instanceof Error ? err.message : String(err);
            this.deps.log?.warn?.(`Memory SAG maintenance pass failed: ${this.passError}`);
            return undefined;
        })
            .finally(() => {
            this.armNext(slot, version);
            this.running = undefined;
        });
        this.running = running;
        return running;
    }
    armNext(after, version) {
        // A reconfigure already armed the new schedule; never overwrite it from a
        // pass that started under the previous configuration.
        if (version !== this.scheduleVersion) {
            return;
        }
        if (!this.started || !this.active || !this.cron) {
            this.nextRunAtMs = undefined;
            return;
        }
        try {
            this.nextRunAtMs = nextRun(this.cron, Math.max(after, Date.now()));
        }
        catch (err) {
            this.nextRunAtMs = undefined;
            this.deps.log?.warn?.(`Memory SAG maintenance next run could not be computed: ${err instanceof Error ? err.message : String(err)}`);
        }
    }
    async execute(trigger, slot) {
        const startedAt = new Date().toISOString();
        const vaults = [];
        // The Library is one shared resource: rescan once per pass. Its failure is
        // recorded but never blocks Vault maintenance.
        try {
            await this.deps.library.rescan();
        }
        catch (err) {
            this.deps.log?.warn?.(`Memory SAG maintenance library rescan failed: ${err instanceof Error ? err.message : String(err)}`);
        }
        // Refresh the shared Library community projection once per pass; its failure
        // is logged but never blocks Vault maintenance.
        if (this.deps.library.reconcileExploreGraph) {
            try {
                await this.deps.library.reconcileExploreGraph();
            }
            catch (err) {
                this.deps.log?.warn?.(`Memory SAG maintenance library explore reconcile failed: ${err instanceof Error ? err.message : String(err)}`);
            }
        }
        let snapshot = null;
        try {
            snapshot = await this.deps.snapshot();
        }
        catch (err) {
            this.deps.log?.warn?.(`Memory SAG maintenance Store snapshot failed: ${err instanceof Error ? err.message : String(err)}`);
        }
        for (const target of snapshot?.stores ?? []) {
            const result = {
                binding: target.storeKey,
                label: truncateUtf16Safe(target.label ?? target.storeKey, 160),
                outcome: "skipped",
                partitions: 0,
                scanned: 0,
                linked: 0,
                ambiguous: 0,
                noSubject: 0,
                failed: 0,
            };
            vaults.push(result);
            if (target.status !== "active") {
                result.message = `Store is ${target.status}.`;
                continue;
            }
            const agentId = target.agents[0];
            if (!agentId) {
                result.message = "Store has no agents.";
                continue;
            }
            try {
                const access = resolveFeaturePrincipal({
                    source: "service",
                    agentId,
                    storeKey: target.storeKey,
                    write: true,
                    writesEnabled: this.config.writesEnabled,
                });
                await this.deps.runOnStore(access, async (client, pinned) => {
                    result.partitions = 1;
                    await client.syncIndex(pinned);
                    // Drain the relink backlog in bounded pages so a large backlog is
                    // worked down across nights instead of one unbounded pass.
                    let cursor;
                    let pages = 0;
                    do {
                        const relink = await client.relink(pinned, {
                            dryRun: false,
                            limit: RELINK_PAGE,
                            ...(cursor ? { cursor } : {}),
                        });
                        result.scanned += relink.scanned;
                        result.linked += relink.linked;
                        result.ambiguous += relink.ambiguous;
                        result.noSubject += relink.noSubject;
                        result.failed += relink.failed;
                        cursor = relink.nextCursor ?? undefined;
                        pages++;
                    } while (cursor && pages < MAX_RELINK_PAGES);
                    if (cursor) {
                        result.message = `Relink backlog remains after ${MAX_RELINK_PAGES} pages; the next pass continues.`;
                    }
                    await client.reconcileAnchors(pinned, this.anchorResolver());
                    await client.reconcileChronicle(pinned);
                    await client.reconcileExploreGraph(pinned);
                });
                result.outcome = "ok";
            }
            catch (err) {
                // One Store's failure is reported and the next Store still runs.
                result.outcome = "failed";
                result.message = truncateUtf16Safe(err instanceof Error ? err.message : String(err), 1000);
            }
        }
        const run = {
            trigger,
            slot: new Date(slot).toISOString(),
            startedAt,
            finishedAt: new Date().toISOString(),
            linked: vaults.reduce((total, vault) => total + vault.linked, 0),
            vaults: vaults.slice(0, MAX_VAULTS),
        };
        this.lastRun = run;
        const failed = vaults.filter((vault) => vault.outcome === "failed");
        const message = `Memory SAG maintenance (${trigger}): ${run.linked} linked across ${vaults.filter((vault) => vault.outcome === "ok").length} stores${failed.length ? `; ${failed.length} failed: ${failed.map((vault) => `${vault.label}: ${vault.message}`).join("; ")}` : ""}.`;
        if (failed.length) {
            this.deps.log?.warn?.(message);
        }
        else {
            this.deps.log?.info?.(message);
        }
        return run;
    }
    anchorResolver() {
        const library = this.deps.library;
        return library.checkAnchorTarget ? library : undefined;
    }
}
//# sourceMappingURL=index.js.map