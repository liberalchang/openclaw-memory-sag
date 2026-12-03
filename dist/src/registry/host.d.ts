import type { GrantAccess } from "../access.js";
import { type NamedStoreConfig } from "../config/schema.js";
import { type ConversationGrant, type CutoverFinishResult, type CutoverRecord, type RegistryStatusSnapshot, type StoreRecord } from "./schema.js";
/** Error raised when `registry.id` sentinel and `registry.sqlite` diverge or indicate an external wipe. */
export declare class RegistrySentinelError extends Error {
    constructor(message: string);
}
export type SetGrantInput = {
    sessionKey: string;
    access: GrantAccess;
    grantedBy: string;
    note?: string;
};
export type BeginCutoverInput = {
    stores: Record<string, NamedStoreConfig>;
    defaultAgent?: string;
    reason?: string;
};
/**
 * Synchronous Registry SQLite + `registry.id` sentinel manager running inside the Registry Worker.
 */
export declare class RegistryHost {
    readonly stateDir: string;
    readonly memorySagDir: string;
    readonly registryDbPath: string;
    readonly registryIdPath: string;
    readonly storesRootDir: string;
    private db;
    private dbReadonly;
    constructor(stateDir: string);
    private buildStorePaths;
    private checkUnopenedSentinelConsistency;
    private verifyDbMatchesSentinel;
    private openExistingDatabase;
    private openOrInitializeWritableDatabase;
    private readGeneration;
    private readStoresFromDb;
    private readGrantsFromDb;
    private mapCutoverRow;
    /** Inspect registry status without creating any database, sentinel, or Store directory. */
    inspectStatus(opts?: {
        defaultAgent?: string;
    }): RegistryStatusSnapshot;
    /** Alias for `inspectStatus` matching Control UI & Stores snapshot shape. */
    snapshot(opts?: {
        defaultAgent?: string;
    }): RegistryStatusSnapshot;
    /** Lazily allocate or look up a physical Store for `agentId` + `storeKey`. */
    ensureStore(agentIdInput: string, storeKeyInput: string, opts?: {
        label?: string;
    }): StoreRecord;
    /** List provisioned stores without auto-creating any store. */
    listStores(opts?: {
        includeRetired?: boolean;
    }): StoreRecord[];
    /** Create or update an external conversation elevation grant. */
    setGrant(input: SetGrantInput): ConversationGrant;
    /** Remove an existing conversation grant by `sessionKey`. */
    removeGrant(sessionKey: string): {
        removed: boolean;
    };
    /** List all persisted conversation grants without creating any store. */
    listGrants(): ConversationGrant[];
    /** Look up a single conversation grant access level by `sessionKey`. */
    grantFor(sessionKey: string): GrantAccess | undefined;
    /** Begin a transactional Store cutover (`Fence -> Drain -> Apply -> RetireUnused`). */
    beginCutover(input: BeginCutoverInput): CutoverRecord;
    /** Apply an active fenced cutover and mark unused non-default stores retired. */
    finishCutover(cutoverId: string, opts?: {
        retireUnused?: boolean;
    }): CutoverFinishResult;
    /** Abort an in-progress cutover without applying changes. */
    abortCutover(cutoverId: string, reason?: string): void;
    /** Close the underlying SQLite connection cleanly. */
    close(): void;
}
//# sourceMappingURL=host.d.ts.map