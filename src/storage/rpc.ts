import { randomUUID } from "node:crypto";
import type { Worker } from "node:worker_threads";
import type { VaultAccess } from "../access.js";
import { getResourceProfile } from "../host-compat/openclaw-sdk.js";
import { resolvePluginWorkerSdkUrls, spawnTrackedWorker } from "../host-compat/worker.js";
import { AuthorityRevokedError, type HostMessage, type WorkerMessage } from "../stores/protocol.js";
import { WorkerAuthorityBridge, type StoreChangedEvent } from "../stores/runtime.js";
import type { VaultStorageAccess } from "../vault/storage.js";

const DEFAULT_LEAN_IDLE_TIMEOUT_MS = 60_000;
const SHUTDOWN_GRACE_MS = 2000;

/** Plain-data `VaultAccess` projection safe to pass across `worker_threads` `postMessage`. */
export type SerializableVaultAccess = Omit<VaultStorageAccess, "assertCurrent" | "readOnly"> & {
  readOnly: boolean;
};

/** Strip non-cloneable callback functions before posting `VaultAccess` to a worker thread. */
export function serializeVaultAccess(access: VaultStorageAccess): SerializableVaultAccess {
  return {
    agentId: access.agentId,
    scope: access.scope,
    readOnly: access.readOnly ?? false,
    ...(access.grant !== undefined ? { grant: access.grant } : {}),
    ...(access.fromConversation !== undefined ? { fromConversation: access.fromConversation } : {}),
    ...(access.sessionId !== undefined ? { sessionId: access.sessionId } : {}),
    ...(access.sessionKey !== undefined ? { sessionKey: access.sessionKey } : {}),
    storeKey: access.storeKey,
    canReadLibrary: access.canReadLibrary,
    ...(access.activity !== undefined ? { activity: access.activity } : {}),
  };
}

/** Rehydrate a worker-side `VaultAccess` bound to a synchronous `SharedArrayBuffer` assertion. */
export function hydrateWorkerAccess(
  raw: SerializableVaultAccess,
  assertCurrent: () => void,
): VaultAccess {
  return {
    ...raw,
    assertCurrent,
  };
}

export type WorkerRpcTransportOptions = {
  name: string;
  workerEntry: string;
  buildWorkerData: (sab: SharedArrayBuffer, sdkUrls: Record<string, string>) => unknown;
  idleTimeoutMs?: number;
  sdkUrls?: Record<string, string>;
};

type PendingCall = {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
};

/**
 * Shared main-thread RPC + `SharedArrayBuffer` authority + `ref()`/`unref()` + idle-timeout
 * transport used by `StorageClient` and `LibraryClient`.
 */
export class WorkerRpcTransport {
  private readonly name: string;
  private readonly workerEntry: string;
  private readonly buildWorkerData: (
    sab: SharedArrayBuffer,
    sdkUrls: Record<string, string>,
  ) => unknown;
  private readonly idleTimeoutMs: number | undefined;
  private readonly sdkUrls: Record<string, string>;
  private readonly bridge = new WorkerAuthorityBridge();

  private worker: Worker | null = null;
  private pending = new Map<string, PendingCall>();
  private changeListeners = new Set<(event: StoreChangedEvent) => void>();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private shuttingDownWorker: Promise<void> | null = null;
  private disposed = false;

  constructor(options: WorkerRpcTransportOptions) {
    this.name = options.name;
    this.workerEntry = options.workerEntry;
    this.buildWorkerData = options.buildWorkerData;
    this.idleTimeoutMs =
      options.idleTimeoutMs ??
      (getResourceProfile() === "lean" ? DEFAULT_LEAN_IDLE_TIMEOUT_MS : undefined);
    this.sdkUrls = options.sdkUrls ?? resolvePluginWorkerSdkUrls(import.meta.url);
  }

  /** Subscribe to worker `changed` notifications. */
  onChanged(listener: (event: StoreChangedEvent) => void): () => void {
    this.changeListeners.add(listener);
    this.clearIdleTimer();
    return () => {
      this.changeListeners.delete(listener);
      this.scheduleIdleCheck();
    };
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private scheduleIdleCheck(): void {
    this.clearIdleTimer();
    if (!this.worker || this.pending.size > 0 || this.changeListeners.size > 0 || this.disposed) {
      return;
    }
    this.worker.unref();
    if (this.idleTimeoutMs !== undefined && this.idleTimeoutMs > 0) {
      this.idleTimer = setTimeout(() => {
        if (
          this.pending.size === 0 &&
          this.changeListeners.size === 0 &&
          this.worker &&
          !this.disposed
        ) {
          void this.stopWorker();
        }
      }, this.idleTimeoutMs);
      this.idleTimer.unref?.();
    }
  }

  private rejectAllPending(err: Error): void {
    for (const entry of this.pending.values()) {
      entry.reject(err);
    }
    this.pending.clear();
  }

  private reconstructError(payload: { message: string; name?: string; code?: string }): Error {
    if (payload.code === "AUTHORITY_REVOKED" || payload.name === "AuthorityRevokedError") {
      return new AuthorityRevokedError(payload.message);
    }
    const err = new Error(payload.message) as Error & { code?: string };
    if (payload.name) {
      err.name = payload.name;
    }
    if (payload.code) {
      err.code = payload.code;
    }
    return err;
  }

  private ensureWorker(): Worker {
    if (this.disposed) {
      throw new Error(`${this.name} has been disposed.`);
    }
    if (this.worker) {
      return this.worker;
    }

    const worker = spawnTrackedWorker(
      this.workerEntry,
      this.buildWorkerData(this.bridge.sab, this.sdkUrls),
    );

    worker.on("message", (msg: WorkerMessage) => {
      if (msg.type === "assert") {
        this.bridge.handleAssert(msg.requestId);
        return;
      }
      if (msg.type === "changed") {
        const event: StoreChangedEvent = {
          type: "changed",
          ...(msg.storeKey !== undefined ? { storeKey: msg.storeKey } : {}),
          ...(msg.scope !== undefined ? { scope: msg.scope } : {}),
          ...(msg.reason !== undefined ? { reason: msg.reason } : {}),
          ...(msg.payload !== undefined ? { payload: msg.payload } : {}),
        };
        for (const listener of this.changeListeners) {
          try {
            listener(event);
          } catch {
            // Worker `message` handlers run on the main thread event loop: letting a
            // change listener throw here would surface as an uncaught exception and
            // terminate the gateway. Upper layers log delivery failures.
          }
        }
        return;
      }
      if (msg.type === "rpc-result") {
        const entry = this.pending.get(msg.id);
        if (!entry) {
          return;
        }
        this.pending.delete(msg.id);
        if (msg.ok) {
          entry.resolve(msg.result);
        } else {
          entry.reject(this.reconstructError(msg.error));
        }
        this.scheduleIdleCheck();
      }
    });

    worker.on("error", (err) => {
      if (this.worker === worker) {
        this.worker = null;
      }
      this.clearIdleTimer();
      this.rejectAllPending(err instanceof Error ? err : new Error(String(err)));
    });

    worker.on("exit", (code) => {
      if (this.worker === worker) {
        this.worker = null;
      }
      this.clearIdleTimer();
      if (this.pending.size > 0) {
        this.rejectAllPending(
          new Error(`${this.name} worker exited unexpectedly with code ${code}.`),
        );
      }
    });

    worker.unref();
    this.worker = worker;
    return worker;
  }

  private async stopWorker(keepEventLoopAlive = false): Promise<void> {
    if (this.shuttingDownWorker) {
      return this.shuttingDownWorker;
    }
    const active = this.worker;
    if (!active) {
      return;
    }

    this.clearIdleTimer();
    this.worker = null;
    if (keepEventLoopAlive) {
      active.ref();
    }

    this.shuttingDownWorker = new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          clearTimeout(forceTimer);
          resolve();
        }
      };

      const forceTimer = setTimeout(() => {
        void active.terminate().finally(done);
      }, SHUTDOWN_GRACE_MS);
      forceTimer.unref?.();

      active.once("exit", done);
      try {
        active.postMessage({ type: "shutdown" } satisfies HostMessage);
      } catch {
        void active.terminate().finally(done);
      }
    }).finally(() => {
      this.shuttingDownWorker = null;
    });

    return this.shuttingDownWorker;
  }

  /** Invoke a worker RPC method with optional `SharedArrayBuffer` authority checking. */
  async call<T>(method: string, params?: unknown, assertCurrent?: () => void): Promise<T> {
    assertCurrent?.();
    if (this.shuttingDownWorker) {
      await this.shuttingDownWorker;
    }
    const worker = this.ensureWorker();
    const id = randomUUID();
    const unregister = this.bridge.register(id, assertCurrent);
    this.clearIdleTimer();
    worker.ref();

    try {
      return await new Promise<T>((resolve, reject) => {
        this.pending.set(id, {
          resolve: resolve as (value: unknown) => void,
          reject,
        });
        try {
          worker.postMessage({ type: "rpc", id, method, params } satisfies HostMessage);
        } catch (err) {
          this.pending.delete(id);
          this.scheduleIdleCheck();
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      });
    } finally {
      unregister();
    }
  }

  /** Gracefully stop the worker thread and wait for SQLite/watcher handles to release. */
  async dispose(): Promise<void> {
    this.disposed = true;
    this.changeListeners.clear();
    this.rejectAllPending(new Error(`${this.name} disposed.`));
    await this.stopWorker(true);
  }
}
