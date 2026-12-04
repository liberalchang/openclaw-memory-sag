import type { FeatureInvocationContext, FeatureSessionClient } from "openclaw/plugin-sdk/feature-plugin";
import { normalizeAgentId } from "./host-compat/openclaw-sdk.js";

/** Physical storage partition inside a Vault store. */
export type Partition =
  | { visibility: "private" }
  | { visibility: "conversation"; sessionId: string };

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
export class AccessDeniedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AccessDeniedError";
  }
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

const SAFE_AGENT_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const SAFE_SESSION_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:@-]{0,127}$/;

/** Convert a Vault partition descriptor to its relative directory key. */
export function partitionKey(partition: Partition): string {
  return partition.visibility === "private"
    ? "private"
    : `conversations/${partition.sessionId}`;
}

function requireNormalizedAgentId(rawAgentId: string | undefined): string {
  if (!rawAgentId || typeof rawAgentId !== "string") {
    throw new AccessDeniedError("Missing agentId for access resolution.");
  }
  const normalized = normalizeAgentId(rawAgentId);
  if (!SAFE_AGENT_PATTERN.test(normalized)) {
    throw new AccessDeniedError(`Invalid agentId "${rawAgentId}".`);
  }
  return normalized;
}

function validateSessionId(rawSessionId: string | undefined): string {
  if (!rawSessionId || typeof rawSessionId !== "string") {
    throw new AccessDeniedError("Missing sessionId for conversation audience.");
  }
  const trimmed = rawSessionId.trim();
  if (
    !SAFE_SESSION_PATTERN.test(trimmed) ||
    trimmed.includes("..") ||
    trimmed.includes("/") ||
    trimmed.includes("\\")
  ) {
    throw new AccessDeniedError(`Invalid conversation sessionId "${rawSessionId}".`);
  }
  return trimmed;
}

function parseAudience(raw: unknown): MemoryAudience {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new AccessDeniedError("Missing memory audience for invocation.");
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.kind !== "string" || !obj.kind) {
    throw new AccessDeniedError("Memory audience is missing kind.");
  }
  return {
    kind: obj.kind,
    ...(typeof obj.sessionId === "string" ? { sessionId: obj.sessionId } : {}),
    ...(typeof obj.sessionKey === "string" ? { sessionKey: obj.sessionKey } : {}),
  };
}

function resolveSessionAudience(params: {
  agentId: string;
  source: ActivityOrigin["source"];
  audience: MemoryAudience;
  fallbackSessionKey?: string;
  grantLookup?: GrantLookupFn;
  storeKey: string;
  write: boolean;
  writesEnabled: boolean;
  assertCurrent?: () => void;
}): VaultAccess {
  const {
    agentId,
    source,
    audience,
    fallbackSessionKey,
    grantLookup,
    storeKey,
    write,
    writesEnabled,
    assertCurrent,
  } = params;

  if (audience.kind === "owner-private") {
    if (write && !writesEnabled) {
      throw new AccessDeniedError("Memory writes are disabled by configuration (writesEnabled=false).");
    }
    return {
      agentId,
      scope: { visibility: "private" },
      readOnly: !writesEnabled,
      fromConversation: false,
      storeKey,
      canReadLibrary: true,
      assertCurrent: assertCurrent ?? (() => {}),
      activity: {
        source,
        agentId,
        ...(audience.sessionId ? { sessionId: audience.sessionId } : {}),
        ...(audience.sessionKey ?? fallbackSessionKey
          ? { sessionKey: audience.sessionKey ?? fallbackSessionKey }
          : {}),
      },
    };
  }

  if (audience.kind === "conversation") {
    const sessionId = validateSessionId(audience.sessionId);
    const sessionKey = audience.sessionKey ?? fallbackSessionKey;
    const grant = sessionKey && grantLookup ? grantLookup(sessionKey) : undefined;

    if (grant === "read") {
      if (write) {
        throw new AccessDeniedError("Conversation grant is read-only; write operations are denied.");
      }
      return {
        agentId,
        scope: { visibility: "private" },
        readOnly: true,
        grant,
        fromConversation: true,
        sessionId,
        ...(sessionKey ? { sessionKey } : {}),
        storeKey,
        canReadLibrary: true,
        assertCurrent: assertCurrent ?? (() => {}),
        activity: { source, agentId, sessionId, ...(sessionKey ? { sessionKey } : {}) },
      };
    }

    if (grant === "read-write") {
      if (write && !writesEnabled) {
        throw new AccessDeniedError("Memory writes are disabled by configuration (writesEnabled=false).");
      }
      return {
        agentId,
        scope: { visibility: "private" },
        readOnly: !writesEnabled,
        grant,
        fromConversation: true,
        sessionId,
        ...(sessionKey ? { sessionKey } : {}),
        storeKey,
        canReadLibrary: true,
        assertCurrent: assertCurrent ?? (() => {}),
        activity: { source, agentId, sessionId, ...(sessionKey ? { sessionKey } : {}) },
      };
    }

    if (write && !writesEnabled) {
      throw new AccessDeniedError("Memory writes are disabled by configuration (writesEnabled=false).");
    }

    return {
      agentId,
      scope: { visibility: "conversation", sessionId },
      readOnly: !writesEnabled,
      fromConversation: true,
      sessionId,
      ...(sessionKey ? { sessionKey } : {}),
      storeKey,
      canReadLibrary: false,
      assertCurrent: assertCurrent ?? (() => {}),
      activity: { source, agentId, sessionId, ...(sessionKey ? { sessionKey } : {}) },
    };
  }

  throw new AccessDeniedError(`Unsupported memory audience kind "${audience.kind}".`);
}

function resolveOperatorAccess(params: {
  agentId: string;
  client: FeatureSessionClient | undefined;
  sessionKey?: string;
  storeKey: string;
  write: boolean;
  writesEnabled: boolean;
  operatorRead: boolean;
  requireAdmin: boolean;
  assertCurrent?: () => void;
}): VaultAccess {
  const {
    agentId,
    client,
    sessionKey,
    storeKey,
    write,
    writesEnabled,
    operatorRead,
    requireAdmin,
    assertCurrent,
  } = params;

  if (!client) {
    throw new AccessDeniedError("Missing operator session client.");
  }
  const scopes = new Set(client.scopes ?? []);
  const hasAdmin = scopes.has("operator.admin");
  const hasRead = hasAdmin || scopes.has("operator.read");

  if (client.isSharedGateway?.() && !hasAdmin) {
    throw new AccessDeniedError("Shared gateway requires operator.admin scope.");
  }
  if (requireAdmin && !hasAdmin) {
    throw new AccessDeniedError("Operation requires operator.admin scope.");
  }
  if (write && !hasAdmin) {
    throw new AccessDeniedError("Operator write mutations require operator.admin scope.");
  }
  if (!write && !operatorRead) {
    throw new AccessDeniedError("Operator read access is disabled by operatorRead=false.");
  }
  if (!hasRead) {
    throw new AccessDeniedError("Operator session lacks operator.read scope.");
  }
  if (typeof client.allowsAgent === "function" && !client.allowsAgent(agentId)) {
    throw new AccessDeniedError(`Operator client is not allowed to access agent "${agentId}".`);
  }
  if (write && !writesEnabled) {
    throw new AccessDeniedError("Memory writes are disabled by configuration (writesEnabled=false).");
  }

  return {
    agentId,
    scope: { visibility: "private" },
    readOnly: !hasAdmin || !writesEnabled,
    fromConversation: false,
    ...(sessionKey ? { sessionKey } : {}),
    storeKey,
    canReadLibrary: true,
    assertCurrent: assertCurrent ?? (() => {}),
    activity: {
      source: "session-action",
      agentId,
      ...(sessionKey ? { sessionKey } : {}),
      ...(client.connId ? { connId: client.connId } : {}),
    },
  };
}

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
export function resolveStatusPrincipal(input: {
  agentId: string;
  storeKey: string;
  sandboxed?: boolean;
}): VaultAccess {
  if (input.sandboxed) {
    throw new AccessDeniedError("Sandboxed callers cannot access memory-sag.");
  }
  const agentId = requireNormalizedAgentId(input.agentId);
  return {
    agentId,
    scope: { visibility: "private" },
    readOnly: true,
    fromConversation: false,
    storeKey: input.storeKey,
    canReadLibrary: false,
    assertCurrent: () => { },
    activity: { source: "service", agentId },
  } as VaultAccess;
}

export function resolveMemoryPrincipal(input: ResolveMemoryPrincipalInput): VaultAccess {
  if (input.sandboxed) {
    throw new AccessDeniedError("Sandboxed callers cannot access memory-sag.");
  }
  const agentId = requireNormalizedAgentId(input.agentId);
  if (!input.authority || input.authority.kind !== "session") {
    throw new AccessDeniedError("Missing or unsupported memory authority.");
  }
  const audience = parseAudience(input.authority.audience);
  return resolveSessionAudience({
    agentId,
    source: "memory",
    audience,
    grantLookup: input.grantLookup,
    storeKey: input.storeKey ?? "default",
    write: input.write ?? false,
    writesEnabled: input.writesEnabled ?? true,
    assertCurrent: input.assertCurrent,
  });
}

/**
 * Resolve and enforce ACL boundaries for feature tools, session actions, CLI, and internal callers.
 */
export function resolveFeaturePrincipal(
  input: ResolveFeaturePrincipalInput | FeatureInvocationContext,
  extraOpts?: Partial<ResolveFeaturePrincipalInput>,
): VaultAccess {
  const merged: ResolveFeaturePrincipalInput = {
    ...(input as ResolveFeaturePrincipalInput),
    ...(extraOpts ?? {}),
  };

  const sandboxed = merged.sandboxed ?? merged.tool?.sandboxed ?? false;
  if (sandboxed) {
    throw new AccessDeniedError("Sandboxed callers cannot invoke memory-sag operations.");
  }

  const write = merged.write ?? false;
  const writesEnabled = merged.writesEnabled ?? true;
  const operatorRead = merged.operatorRead ?? true;
  const storeKey = merged.storeKey ?? "default";
  const assertCurrent =
    merged.assertCurrent ?? merged.tool?.assertMemoryAudienceCurrent;

  const agentId = requireNormalizedAgentId(merged.agentId ?? merged.tool?.agentId);

  if (merged.source === "tool") {
    if (merged.requireAdmin) {
      throw new AccessDeniedError("Administrative operations cannot be invoked from a tool context.");
    }
    const rawAudience = merged.tool ? merged.tool.memoryAudience ?? merged.audience : merged.audience;
    const audience = parseAudience(rawAudience);
    return resolveSessionAudience({
      agentId,
      source: "tool",
      audience,
      fallbackSessionKey: merged.sessionKey ?? merged.tool?.sessionKey,
      grantLookup: merged.grantLookup,
      storeKey,
      write,
      writesEnabled,
      assertCurrent,
    });
  }

  if (merged.source === "session-action") {
    const client = merged.client ?? merged.action?.client;
    const sessionKey = merged.sessionKey ?? merged.action?.sessionKey;
    return resolveOperatorAccess({
      agentId,
      client,
      sessionKey,
      storeKey,
      write,
      writesEnabled,
      operatorRead,
      requireAdmin: merged.requireAdmin ?? false,
      assertCurrent,
    });
  }

  if (merged.source !== "cli" && merged.source !== "service" && merged.source !== "internal") {
    throw new AccessDeniedError(`Unsupported feature invocation source "${String(merged.source)}".`);
  }

  // Trusted host callers: "cli" | "service" | "internal"
  if (merged.requireAdmin) {
    const extra = merged as ResolveFeaturePrincipalInput & {
      scopes?: readonly string[];
      action?: { client?: FeatureSessionClient };
    };
    const client = extra.client ?? extra.action?.client;
    const directScopes = Array.isArray(extra.scopes) ? extra.scopes : [];
    const clientScopes = Array.isArray(client?.scopes) ? client.scopes : [];
    const hasAdmin =
      directScopes.includes("operator.admin") || clientScopes.includes("operator.admin");
    if (!hasAdmin) {
      throw new AccessDeniedError(
        `Operation requires operator.admin scope (caller source "${merged.source}").`,
      );
    }
    if (typeof client?.allowsAgent === "function" && !client.allowsAgent(agentId)) {
      throw new AccessDeniedError(`Client is not allowed to access agent "${agentId}".`);
    }
    if (merged.audience && parseAudience(merged.audience).kind !== "owner-private") {
      throw new AccessDeniedError("Administrative operations cannot run in a conversation audience.");
    }
  }

  if (merged.audience) {
    const audience = parseAudience(merged.audience);
    return resolveSessionAudience({
      agentId,
      source: merged.source,
      audience,
      fallbackSessionKey: merged.sessionKey,
      grantLookup: merged.grantLookup,
      storeKey,
      write,
      writesEnabled,
      assertCurrent,
    });
  }

  if (write && !writesEnabled) {
    throw new AccessDeniedError("Memory writes are disabled by configuration (writesEnabled=false).");
  }

  return {
    agentId,
    scope: { visibility: "private" },
    readOnly: !writesEnabled,
    fromConversation: false,
    ...(merged.sessionId ? { sessionId: merged.sessionId } : {}),
    ...(merged.sessionKey ? { sessionKey: merged.sessionKey } : {}),
    storeKey,
    canReadLibrary: true,
    assertCurrent: assertCurrent ?? (() => {}),
    activity: {
      source: merged.source,
      agentId,
      ...(merged.sessionId ? { sessionId: merged.sessionId } : {}),
      ...(merged.sessionKey ? { sessionKey: merged.sessionKey } : {}),
    },
  };
}

/**
 * Bind an already-resolved principal to a concrete Store key and live authority check.
 */
export function pinPrincipal(
  principal: Principal,
  options: {
    storeKey: string;
    assertCurrent: () => void;
    canReadLibrary?: boolean;
    activity?: ActivityOrigin;
  },
): VaultAccess {
  const prevAssert = principal.assertCurrent;
  const nextAssert = options.assertCurrent;
  const isPrivate = principal.scope.visibility === "private";
  const canReadLibrary =
    options.canReadLibrary !== undefined
      ? Boolean(options.canReadLibrary && isPrivate)
      : isPrivate;
  const activity = options.activity ?? principal.activity;

  return {
    ...principal,
    storeKey: options.storeKey,
    canReadLibrary,
    assertCurrent: () => {
      prevAssert?.();
      nextAssert();
    },
    ...(activity ? { activity } : {}),
  };
}
