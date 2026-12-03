import type { DatabaseSync } from "node:sqlite";
import type { GrantAccess } from "../access.js";
import type { NamedStoreConfig } from "../config/schema.js";
import { type SchemaDefinition } from "../host-compat/sqlite.js";
/** Persisted physical Store allocation record in `registry.sqlite`. */
export type StoreRecord = {
    storeKey: string;
    vaultId: string;
    label?: string;
    status: "active" | "retiring" | "retired";
    storeDir: string;
    stateDbPath: string;
    vaultDir: string;
    agents: string[];
    createdAt: string;
    updatedAt: string;
};
/** Conversation elevation grant record in `registry.sqlite`. */
export type ConversationGrant = {
    sessionKey: string;
    access: GrantAccess;
    grantedBy: string;
    note?: string;
    createdAt: string;
    updatedAt: string;
};
export type CutoverPhase = "fenced" | "draining" | "applying" | "retiring" | "completed" | "aborted";
/** Transactional cutover audit row tracking `Fence -> Drain -> Apply -> RetireUnused`. */
export type CutoverRecord = {
    cutoverId: string;
    phase: CutoverPhase;
    generation: number;
    targetStores: Record<string, NamedStoreConfig>;
    retiredStoreKeys: string[];
    reason?: string;
    startedAt: string;
    finishedAt?: string;
    error?: string;
};
export type CutoverFinishResult = {
    cutoverId: string;
    generation: number;
    retiredStoreKeys: string[];
    stores: StoreRecord[];
};
/** Read-only status snapshot returned by `RegistryClient.inspectStatus` and `snapshot`. */
export type RegistryStatusSnapshot = {
    initialized: boolean;
    registryId: string | null;
    generation: number;
    defaultAgent: string;
    stores: StoreRecord[];
    grants: ConversationGrant[];
    activeCutover: CutoverRecord | null;
    agentBindings: Record<string, string>;
};
export declare const REGISTRY_SCHEMA: SchemaDefinition;
/** Apply versioned migrations to `registry.sqlite`. */
export declare function ensureRegistrySchema(db: DatabaseSync): void;
//# sourceMappingURL=schema.d.ts.map