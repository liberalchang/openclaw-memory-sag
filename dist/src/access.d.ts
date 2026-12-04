import type { FeatureInvocationContext, FeatureSessionClient } from "openclaw/plugin-sdk/feature-plugin";
/** Physical storage partition inside a Vault store. */
export type Partition = {
    visibility: "private";
} | {
    visibility: "conversation";
    sessionId: string;
};
/** Elevation grant assigned to an external conversation session. */
export type GrantAccess = "read" | "read-write";
/** Origin metadata attached to Vault audit and session activity logs. */
export type ActivityOrigin = {
    source: "memory" | "tool" | "session-action" | "cli" | "service" | "internal";
    agentId: string;
    sessionId?: string;
    sessionKey?: string;
    connId?: string;
    actor?: string;
};
/** Audience descriptor forwarded by OpenClaw host memory/tool contexts. */
export type MemoryAudience = {
    kind: "owner-private" | "conversation" | string;
    sessionId?: string;
    sessionKey?: string;
};
/** Resolved caller principal prior to store pinning. */
export type Principal = {
    agentId: string;
    scope: Partition;
    readOnly: boolean;
    grant?: GrantAccess;
    fromConversation?: boolean;
    sessionId?: string;
    sessionKey?: string;
    assertCurrent?: () => void;
    activity?: ActivityOrigin;
};
/** Store-pinned access token passed into Vault and Library operations. */
export type VaultAccess = Principal & {
    storeKey: string;
    canReadLibrary: boolean;
    assertCurrent: () => void;
    activity?: ActivityOrigin;
};
/** Error raised when caller identity, scope, or permissions fail validation. */
export declare class AccessDeniedError extends Error {
    constructor(message: string);
}
export type GrantLookupFn = (sessionKey: string) => GrantAccess | undefined;
export type ResolveMemoryPrincipalInput = {
    agentId: string;
    authority?: {
        kind: string;
        audience?: MemoryAudience;
        [key: string]: unknown;
    };
    purpose?: string;
    grantLookup?: GrantLookupFn;
    storeKey?: string;
    write?: boolean;
    writesEnabled?: boolean;
    sandboxed?: boolean;
    assertCurrent?: () => void;
};
export type ResolveFeaturePrincipalInput = {
    source: "tool" | "session-action" | "cli" | "service" | "internal";
    agentId?: string;
    audience?: MemoryAudience;
    grantLookup?: GrantLookupFn;
    storeKey?: string;
    write?: boolean;
    writesEnabled?: boolean;
    operatorRead?: boolean;
    sandboxed?: boolean;
    client?: FeatureSessionClient;
    requireAdmin?: boolean;
    sessionId?: string;
    sessionKey?: string;
    assertCurrent?: () => void;
    tool?: {
        agentId?: string;
        sessionKey?: string;
        sessionId?: string;
        sandboxed?: boolean;
        memoryAudience?: unknown;
        assertMemoryAudienceCurrent?: () => void;
    };
    action?: {
        client?: FeatureSessionClient;
        sessionKey?: string;
    };
};
/** Convert a Vault partition descriptor to its relative directory key. */
export declare function partitionKey(partition: Partition): string;
/**
 * Resolve a caller principal from OpenClaw's `memory-host-core` provider authority.
 * Fails closed when sandboxed, missing session authority, or missing audience.
 */
/**
 * Resolve a content-free principal for host `purpose: "status"` opens.
 * The provider contract requires `health()` to work for every authenticated
 * caller, including host/operator authority that carries no session audience.
 * This principal can read nothing; it exists so status probes succeed.
 */
export declare function resolveStatusPrincipal(input: {
    agentId: string;
    storeKey: string;
    sandboxed?: boolean;
}): VaultAccess;
export declare function resolveMemoryPrincipal(input: ResolveMemoryPrincipalInput): VaultAccess;
/**
 * Resolve and enforce ACL boundaries for feature tools, session actions, CLI, and internal callers.
 */
export declare function resolveFeaturePrincipal(input: ResolveFeaturePrincipalInput | FeatureInvocationContext, extraOpts?: Partial<ResolveFeaturePrincipalInput>): VaultAccess;
/**
 * Bind an already-resolved principal to a concrete Store key and live authority check.
 */
export declare function pinPrincipal(principal: Principal, options: {
    storeKey: string;
    assertCurrent: () => void;
    canReadLibrary?: boolean;
    activity?: ActivityOrigin;
}): VaultAccess;
//# sourceMappingURL=access.d.ts.map