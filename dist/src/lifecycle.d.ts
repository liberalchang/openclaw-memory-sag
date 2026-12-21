import type { LifecyclePhase } from "./memory/hook-lifecycle.js";
export type MemorySagLifecycleErrorCode = "INSTANCE_DISPOSED" | "SERVICE_UNAVAILABLE";
export type LifecycleActionHint = "re-resolve-tool" | "retry-after-start" | "inspect-resource-recovery";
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
export declare class MemorySagLifecycleError extends Error {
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
    });
}
export declare function isMemorySagLifecycleError(err: unknown): err is MemorySagLifecycleError;
/**
 * Extract host-provided generation or incarnation identifiers when present on
 * `api` or service lifecycle contexts. Strictly reads bounded metadata fields.
 */
export declare function extractHostGeneration(source: unknown): string | undefined;
/**
 * Format a single-line structured lifecycle diagnostic log entry containing
 * only lifecycle metadata (never memory bodies, queries, prompts, or secrets).
 */
export declare function formatLifecycleLog(entry: LifecycleLogEvent): string;
//# sourceMappingURL=lifecycle.d.ts.map