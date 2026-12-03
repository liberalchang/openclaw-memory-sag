import { existsSync, watch } from "node:fs";
import path from "node:path";
const DEFAULT_COALESCE_MS = 150;
const NOISY_SEGMENT_RE = /(?:^|[\\/])(?:\.git|\.knowledge-history|node_modules)(?:$|[\\/])/i;
const NOISY_SUFFIX_RE = /(?:-wal|-shm|-journal|\.tmp|\.stage)$/i;
function isNoisyWatchPath(relPath) {
    const normalized = relPath.replace(/\\/g, "/");
    if (!normalized) {
        return false;
    }
    return NOISY_SEGMENT_RE.test(normalized) || NOISY_SUFFIX_RE.test(normalized);
}
/**
 * Coalesced `fs.watch` listener (`150 ms` debounce window) shared by `StorageWorker`
 * and `LibraryWorker` to batch bursty filesystem edits into single serialized rescans.
 */
export class LiveState {
    coalesceMs;
    ignorePath;
    watchers = new Map();
    listeners = new Set();
    pendingPaths = new Set();
    pendingRoots = new Set();
    timer = null;
    flushChain = Promise.resolve();
    closed = false;
    constructor(options) {
        this.coalesceMs = Math.max(10, Math.floor(options?.coalesceMs ?? DEFAULT_COALESCE_MS));
        this.ignorePath = options?.ignorePath;
    }
    /** Register a flush callback notified after each coalesced quiet window. */
    onFlush(listener) {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }
    /** Replace the watched root directory set cleanly. */
    async setRoots(roots) {
        if (this.closed) {
            return;
        }
        const desired = new Map();
        for (const root of roots) {
            if (root.path && existsSync(root.path)) {
                desired.set(root.id, path.resolve(root.path));
            }
        }
        for (const [id, active] of this.watchers.entries()) {
            if (desired.get(id) !== active.path) {
                active.watcher.close();
                this.watchers.delete(id);
            }
        }
        for (const [id, dirPath] of desired.entries()) {
            if (this.watchers.has(id)) {
                continue;
            }
            const watcher = this.openWatcher(id, dirPath);
            if (watcher) {
                this.watchers.set(id, { path: dirPath, watcher });
            }
        }
    }
    openWatcher(rootId, dirPath) {
        const onEvent = (_eventType, filename) => {
            if (this.closed) {
                return;
            }
            const rel = filename ? String(filename).replace(/\\/g, "/") : ".";
            if (isNoisyWatchPath(rel) || (rel !== "." && this.ignorePath?.(rel))) {
                return;
            }
            this.pendingRoots.add(rootId);
            this.pendingPaths.add(rel === "." ? dirPath : path.join(dirPath, rel));
            this.scheduleFlush();
        };
        try {
            const watcher = watch(dirPath, { recursive: true, persistent: false }, onEvent);
            watcher.on("error", () => {
                /* Swallow transient watcher errors on deleted directories; rescan handles reachability. */
            });
            return watcher;
        }
        catch {
            try {
                const watcher = watch(dirPath, { recursive: false, persistent: false }, onEvent);
                watcher.on("error", () => { });
                return watcher;
            }
            catch {
                return null;
            }
        }
    }
    scheduleFlush() {
        if (this.closed) {
            return;
        }
        if (this.timer) {
            clearTimeout(this.timer);
        }
        this.timer = setTimeout(() => {
            this.timer = null;
            void this.flush();
        }, this.coalesceMs);
        this.timer.unref?.();
    }
    /** Immediately drain and dispatch any coalesced pending filesystem events. */
    async flush() {
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        if (this.closed || (this.pendingPaths.size === 0 && this.pendingRoots.size === 0)) {
            return this.flushChain;
        }
        const batch = {
            rootIds: [...this.pendingRoots],
            paths: [...this.pendingPaths],
            at: new Date().toISOString(),
        };
        this.pendingRoots.clear();
        this.pendingPaths.clear();
        const run = this.flushChain.then(async () => {
            if (this.closed) {
                return;
            }
            for (const listener of this.listeners) {
                await listener(batch);
            }
        });
        this.flushChain = run.catch(() => { });
        return run;
    }
    /** Stop all `fs.watch` handles, cancel pending debounce timers, and await active flushes. */
    async close() {
        if (this.closed) {
            return;
        }
        this.closed = true;
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        this.pendingPaths.clear();
        this.pendingRoots.clear();
        for (const active of this.watchers.values()) {
            try {
                active.watcher.close();
            }
            catch {
                /* ignore */
            }
        }
        this.watchers.clear();
        await this.flushChain;
        this.listeners.clear();
    }
}
//# sourceMappingURL=live-state.js.map