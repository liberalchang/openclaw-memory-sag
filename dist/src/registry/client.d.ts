import type { GrantAccess } from "../access.js";
import type { BeginCutoverInput, SetGrantInput } from "./host.js";
import type { ConversationGrant, CutoverFinishResult, CutoverRecord, RegistryStatusSnapshot, StoreRecord } from "./schema.js";
export type RegistryClientOptions = {
    stateDir: string;
    idleTimeoutMs?: number;
    sdkUrls?: Record<string, string>;
};
/**
 * Main-thread RPC client for the dedicated `Registry Worker`.
 * Manages lazy worker spawn, `ref()`/`unref()` lifecycle, and idle termination.
 */
export declare class RegistryClient {
    private readonly stateDir;
    private readonly idleTimeoutMs;
    private readonly sdkUrls;
    private worker;
    private pending;
    private idleTimer;
    private shuttingDownWorker;
    private disposed;
    constructor(options: RegistryClientOptions);
    private clearIdleTimer;
    private scheduleIdleCheck;
    private rejectAllPending;
    private ensureWorker;
    private stopWorker;
    private call;
    /** Inspect registry status without creating any Store on disk. */
    inspectStatus(opts?: {
        defaultAgent?: string;
    }): Promise<RegistryStatusSnapshot>;
    /** Capture a read-only registry snapshot without creating any Store on disk. */
    snapshot(opts?: {
        defaultAgent?: string;
    }): Promise<RegistryStatusSnapshot>;
    /** Lazily allocate or look up a physical Store for `agentId` + `storeKey`. */
    ensureStore(agentId: string, storeKey: string, opts?: {
        label?: string;
    }): Promise<StoreRecord>;
    /** List provisioned stores. */
    listStores(opts?: {
        includeRetired?: boolean;
    }): Promise<StoreRecord[]>;
    /** Create or update an external conversation elevation grant. */
    setGrant(input: SetGrantInput): Promise<ConversationGrant>;
    /** Remove an existing conversation grant by `sessionKey`. */
    removeGrant(sessionKey: string): Promise<{
        removed: boolean;
    }>;
    /** List all conversation grants. */
    listGrants(): Promise<ConversationGrant[]>;
    /** Look up a conversation grant by `sessionKey`. */
    grantFor(sessionKey: string): Promise<GrantAccess | undefined>;
    /** Record a fenced cutover transaction in `registry.sqlite`. */
    beginCutover(input: BeginCutoverInput): Promise<CutoverRecord>;
    /** Apply a fenced cutover and retire unused stores. */
    finishCutover(cutoverId: string, opts?: {
        retireUnused?: boolean;
    }): Promise<CutoverFinishResult>;
    /** Abort an in-progress cutover without applying target mappings. */
    abortCutover(cutoverId: string, reason?: string): Promise<null>;
    /** Dispose the Registry worker and wait for SQLite file locks to release. */
    dispose(): Promise<void>;
}
//# sourceMappingURL=client.d.ts.map