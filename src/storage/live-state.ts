import { existsSync, watch, type FSWatcher } from "node:fs";
import path from "node:path";

export type LiveWatchRoot = {
  id: string;
  path: string;
};

export type LiveStateFlushEvent = {
  rootIds: string[];
  paths: string[];
  at: string;
};

export type LiveStateOptions = {
  coalesceMs?: number;
  ignorePath?: (relPath: string) => boolean;
};

const DEFAULT_COALESCE_MS = 150;
const NOISY_SEGMENT_RE = /(?:^|[\\/])(?:\.git|\.knowledge-history|node_modules)(?:$|[\\/])/i;
const NOISY_SUFFIX_RE = /(?:-wal|-shm|-journal|\.tmp|\.stage)$/i;

function isNoisyWatchPath(relPath: string): boolean {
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
  private readonly coalesceMs: number;
  private readonly ignorePath?: (relPath: string) => boolean;

  private watchers = new Map<string, { path: string; watcher: FSWatcher }>();
  private listeners = new Set<(event: LiveStateFlushEvent) => Promise<void> | void>();
  private pendingPaths = new Set<string>();
  private pendingRoots = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private flushChain: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(options?: LiveStateOptions) {
    this.coalesceMs = Math.max(10, Math.floor(options?.coalesceMs ?? DEFAULT_COALESCE_MS));
    this.ignorePath = options?.ignorePath;
  }

  /** Register a flush callback notified after each coalesced quiet window. */
  onFlush(listener: (event: LiveStateFlushEvent) => Promise<void> | void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Replace the watched root directory set cleanly. */
  async setRoots(roots: readonly LiveWatchRoot[]): Promise<void> {
    if (this.closed) {
      return;
    }

    const desired = new Map<string, string>();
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

  private openWatcher(rootId: string, dirPath: string): FSWatcher | null {
    const onEvent = (_eventType: string, filename: string | Buffer | null): void => {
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
    } catch {
      try {
        const watcher = watch(dirPath, { recursive: false, persistent: false }, onEvent);
        watcher.on("error", () => {});
        return watcher;
      } catch {
        return null;
      }
    }
  }

  private scheduleFlush(): void {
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
  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.closed || (this.pendingPaths.size === 0 && this.pendingRoots.size === 0)) {
      return this.flushChain;
    }

    const batch: LiveStateFlushEvent = {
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
    this.flushChain = run.catch(() => {});
    return run;
  }

  /** Stop all `fs.watch` handles, cancel pending debounce timers, and await active flushes. */
  async close(): Promise<void> {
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
      } catch {
        /* ignore */
      }
    }
    this.watchers.clear();
    await this.flushChain;
    this.listeners.clear();
  }
}
