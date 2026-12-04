import { type GrantAccess, type Principal, type VaultAccess } from "../access.js";
import { type LibraryConfig, type MaintenanceConfig, type MemorySagConfig, type NamedStoreConfig, type ScoringConfig } from "../config/schema.js";
import type { SetGrantInput } from "../registry/host.js";
import { RegistryClient } from "../registry/client.js";
import type { ConversationGrant, CutoverFinishResult, RegistryStatusSnapshot, StoreRecord } from "../registry/schema.js";
import { StoreRuntime, type StoreChangedEvent, type StoreClientLike } from "./runtime.js";
/** Structural interface implemented by Task 5's shared `LibraryClient` (or test stubs). */
export interface LibraryClientLike {
    reconfigure?(config: Partial<LibraryConfig>): Promise<void> | void;
    dispose(): Promise<void> | void;
    onChanged?(listener: (event: StoreChangedEvent) => void): () => void;
    [key: string]: unknown;
}
export type StoresChangedEvent = {
    type: "grant";
    sessionKey: string;
    access?: GrantAccess;
} | {
    type: "cutover";
    cutoverId: string;
    generation: number;
    retiredStoreKeys: string[];
} | {
    type: "config";
    reason?: string;
} | {
    type: "store";
    storeKey: string;
    payload?: unknown;
} | {
    type: "library";
    payload?: unknown;
};
export type StoreClientFactory = (record: StoreRecord, runtime: StoreRuntime) => StoreClientLike | Promise<StoreClientLike>;
export type StoresOptions = {
    stateDir: string;
    config: MemorySagConfig;
    defaultAgent?: string;
    idleTimeoutMs?: number;
    sdkUrls?: Record<string, string>;
    registry?: RegistryClient;
    createStoreClient?: StoreClientFactory;
    libraryClient?: LibraryClientLike;
    /**
     * Diagnostic hook for a subscriber that throws. Change events are delivered from
     * worker `message` handlers, so listener failures must never escape `emitChanged`.
     */
    onChangeListenerError?: (error: unknown, event: StoresChangedEvent) => void;
};
export type CutoverInput = {
    stores: Record<string, NamedStoreConfig>;
    scoring?: ScoringConfig;
    library?: LibraryConfig;
    maintenance?: MaintenanceConfig;
    reason?: string;
    retireUnused?: boolean;
};
/**
 * Multi-Store coordinator managing `RegistryClient`, per-Store `StoreRuntime` queues,
 * live `ConversationGrant` cache, shared `LibraryClient`, and zero-restart `cutover()`.
 */
export declare class Stores {
    readonly stateDir: string;
    readonly defaultAgent: string;
    readonly registry: RegistryClient;
    private config;
    private agentToStore;
    private runtimes;
    private pendingRuntimes;
    private inFlightForPrincipal;
    private grantsCache;
    private grantsSynced;
    private _libraryClient;
    private libraryChangedUnsub;
    private createStoreClient;
    private changeListeners;
    private readonly onChangeListenerError;
    private cutoverGate;
    private cutoverMutex;
    private disposed;
    constructor(options: StoresOptions);
    get libraryClient(): LibraryClientLike | undefined;
    get currentConfig(): MemorySagConfig;
    /** Attach or replace the user-level shared `LibraryClient`. */
    attachLibraryClient(client: LibraryClientLike): void;
    /** Subscribe to Store, grant, cutover, config, and Library change events. */
    onChanged(listener: (event: StoresChangedEvent) => void): () => void;
    private emitChanged;
    /** Resolve the configured `storeKey` for an `agentId`, defaulting to `"default"`. */
    resolveStore(agentId: string): string;
    /** Read the cached synchronous elevation grant for `sessionKey` (used by `grantLookup`). */
    getCachedGrant(sessionKey: string): GrantAccess | undefined;
    /** Query `registry.sqlite` for `sessionKey` grant and refresh the local cache. */
    grantFor(sessionKey: string): Promise<GrantAccess | undefined>;
    /** Persist a conversation grant and update synchronous revocation state immediately. */
    setGrant(input: SetGrantInput): Promise<ConversationGrant>;
    /** Remove a conversation grant, immediately invalidating pinned sessions holding it. */
    removeGrant(sessionKey: string): Promise<{
        removed: boolean;
    }>;
    /** List all persisted conversation grants and synchronize local cache. */
    listGrants(): Promise<ConversationGrant[]>;
    private syncGrantsCache;
    private ensureGrantsSynced;
    private ensureRuntimeForRecord;
    private resolvePrincipalAttempt;
    /**
     * Lazily provision/resolve the target Store for `principal` and return a pinned
     * `VaultAccess` whose `assertCurrent()` fails synchronously upon revocation or cutover.
     */
    forPrincipal(principal: Principal): Promise<{
        store: StoreRuntime;
        access: VaultAccess;
    }>;
    /** Inspect Registry and grant state without creating any physical Store on disk. */
    snapshot(): Promise<RegistryStatusSnapshot>;
    /**
     * Execute an atomic zero-restart Store cutover following `Fence -> Drain -> Apply -> RetireUnused`.
     */
    cutover(input: CutoverInput): Promise<CutoverFinishResult>;
    private executeCutover;
    /**
     * Apply in-process configuration updates aligned with `reload.noopPrefixes`
     * (`stores`, `scoring`, `library`), running `cutover()` if Store bindings changed.
     */
    reconfigure(next: {
        stores?: Record<string, NamedStoreConfig>;
        scoring?: ScoringConfig;
        library?: LibraryConfig;
        maintenance?: MaintenanceConfig;
        reason?: string;
    }): Promise<void>;
    /** Dispose all Store runtimes, the shared Library client, and the Registry worker. */
    dispose(): Promise<void>;
}
//# sourceMappingURL=stores.d.ts.map