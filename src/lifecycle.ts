import type { LifecyclePhase } from "./memory/hook-lifecycle.js";

export type MemorySagLifecycleErrorCode = "INSTANCE_DISPOSED" | "SERVICE_UNAVAILABLE";

export type LifecycleActionHint =
  | "re-resolve-tool"
  | "retry-after-start"
  | "inspect-resource-recovery";

export type LifecycleSnapshot = {
  instanceId: string;
  serviceId: string;
  phase: LifecyclePhase;
  runtimeEpoch: number;
  disposed: boolean;
  transitionAt: string;
  hostGeneration?: string;
  inFlightOperations: number;
};

export type LifecycleLogEvent = {
  event: "register" | "start" | "stop" | "dispose" | "reject" | "runtime_error";
  instanceId: string;
  serviceId: string;
  phase: LifecyclePhase;
  runtimeEpoch: number;
  transitionAt: string;
  entrypoint: string;
  hostGeneration?: string;
  fromPhase?: LifecyclePhase;
  reason?: string;
  actionHint?: LifecycleActionHint;
};

/**
 * Explicit lifecycle error thrown by tools, MemoryProvider, session actions,
 * and gateway RPCs when a plugin registration is either permanently retired
 * (`INSTANCE_DISPOSED`) or temporarily stopped/reloading (`SERVICE_UNAVAILABLE`).
 *
 * Diagnostic metadata only: never carries memory content, query text, or credentials.
 */
export class MemorySagLifecycleError extends Error {
  readonly code: MemorySagLifecycleErrorCode;
  readonly instanceId: string;
  readonly serviceId: string;
  readonly phase: LifecyclePhase;
  readonly entrypoint: string;
  readonly transitionAt: string;
  readonly hostGeneration?: string;
  readonly actionHint: LifecycleActionHint;
  readonly retryable: boolean;

  constructor(params: {
    code: MemorySagLifecycleErrorCode;
    instanceId: string;
    serviceId: string;
    phase: LifecyclePhase;
    entrypoint: string;
    transitionAt: string;
    hostGeneration?: string;
    actionHint: LifecycleActionHint;
    cause?: unknown;
  }) {
    const genSegment = params.hostGeneration ? `, hostGeneration=${params.hostGeneration}` : "";
    const message =
      params.code === "INSTANCE_DISPOSED"
        ? `Memory SAG plugin instance (${params.instanceId}, service=${params.serviceId}${genSegment}, phase=${params.phase}, transitionAt=${params.transitionAt}) has been permanently disposed and cannot serve "${params.entrypoint}". Re-resolve the current tool or provider from the active plugin registration.`
        : `Memory SAG service (${params.serviceId}, instance=${params.instanceId}${genSegment}, phase=${params.phase}, transitionAt=${params.transitionAt}) is temporarily unavailable for "${params.entrypoint}". Retry after the service finishes restarting (writes are not auto-replayed).`;
    super(message, params.cause !== undefined ? { cause: params.cause } : undefined);
    this.name = "MemorySagLifecycleError";
    this.code = params.code;
    this.instanceId = params.instanceId;
    this.serviceId = params.serviceId;
    this.phase = params.phase;
    this.entrypoint = params.entrypoint;
    this.transitionAt = params.transitionAt;
    this.hostGeneration = params.hostGeneration;
    this.actionHint = params.actionHint;
    this.retryable = params.code === "SERVICE_UNAVAILABLE";
  }
}

export function isMemorySagLifecycleError(err: unknown): err is MemorySagLifecycleError {
  return err instanceof MemorySagLifecycleError;
}

function readShortPrimitive(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 && trimmed.length <= 128 ? trimmed : undefined;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
}

/**
 * Extract host-provided generation or incarnation identifiers when present on
 * `api` or service lifecycle contexts. Strictly reads bounded metadata fields.
 */
export function extractHostGeneration(source: unknown): string | undefined {
  if (!source || typeof source !== "object") {
    return undefined;
  }
  const obj = source as Record<string, unknown>;
  const directKeys = [
    "generation",
    "runtimeGeneration",
    "generationId",
    "pluginGeneration",
    "incarnationId",
    "instanceGeneration",
  ];
  for (const key of directKeys) {
    const found = readShortPrimitive(obj[key]);
    if (found !== undefined) {
      return found;
    }
  }
  const lifecycle = obj.lifecycle;
  if (lifecycle && typeof lifecycle === "object") {
    const lc = lifecycle as Record<string, unknown>;
    for (const key of ["generation", "generationId", "incarnationId", "instanceId"]) {
      const found = readShortPrimitive(lc[key]);
      if (found !== undefined) {
        return found;
      }
    }
  }
  return undefined;
}

/**
 * Format a single-line structured lifecycle diagnostic log entry containing
 * only lifecycle metadata (never memory bodies, queries, prompts, or secrets).
 */
export function formatLifecycleLog(entry: LifecycleLogEvent): string {
  const parts = [
    `memory-sag lifecycle`,
    `event=${entry.event}`,
    `instanceId=${entry.instanceId}`,
    `serviceId=${entry.serviceId}`,
    `phase=${entry.phase}`,
    `runtimeEpoch=${entry.runtimeEpoch}`,
    `transitionAt=${entry.transitionAt}`,
    `entrypoint=${entry.entrypoint}`,
  ];
  if (entry.hostGeneration) {
    parts.push(`hostGeneration=${entry.hostGeneration}`);
  }
  if (entry.fromPhase) {
    parts.push(`fromPhase=${entry.fromPhase}`);
  }
  if (entry.reason) {
    parts.push(`reason=${entry.reason}`);
  }
  if (entry.actionHint) {
    parts.push(`actionHint=${entry.actionHint}`);
  }
  return parts.join(" ");
}
