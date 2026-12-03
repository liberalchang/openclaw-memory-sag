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
/**
 * Coalesced `fs.watch` listener (`150 ms` debounce window) shared by `StorageWorker`
 * and `LibraryWorker` to batch bursty filesystem edits into single serialized rescans.
 */
export declare class LiveState {
    private readonly coalesceMs;
    private readonly ignorePath?;
    private watchers;
    private listeners;
    private pendingPaths;
    private pendingRoots;
    private timer;
    private flushChain;
    private closed;
    constructor(options?: LiveStateOptions);
    /** Register a flush callback notified after each coalesced quiet window. */
    onFlush(listener: (event: LiveStateFlushEvent) => Promise<void> | void): () => void;
    /** Replace the watched root directory set cleanly. */
    setRoots(roots: readonly LiveWatchRoot[]): Promise<void>;
    private openWatcher;
    private scheduleFlush;
    /** Immediately drain and dispatch any coalesced pending filesystem events. */
    flush(): Promise<void>;
    /** Stop all `fs.watch` handles, cancel pending debounce timers, and await active flushes. */
    close(): Promise<void>;
}
//# sourceMappingURL=live-state.d.ts.map