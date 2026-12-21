import { randomUUID } from "node:crypto";
import type { Worker } from "node:worker_threads";
import type { GrantAccess } from "../access.js";
import { getResourceProfile } from "../host-compat/openclaw-sdk.js";
import { resolvePluginWorkerSdkUrls, spawnTrackedWorker } from "../host-compat/worker.js";
import type { HostMessage, WorkerMessage } from "../stores/protocol.js";
import type { BeginCutoverInput, SetGrantInput } from "./host.js";
import type {
  ConversationGrant,
  CutoverFinishResult,
  CutoverRecord,
  RegistryStatusSnapshot,
  StoreRecord,
} from "./schema.js";

const DEFAULT_LEAN_IDLE_TIMEOUT_MS = 60_000;
const SHUTDOWN_GRACE_MS = 2000;
const REGISTRY_WORKER_ENTRY = "./dist/src/registry/worker.js";

export type RegistryClientOptions = {
  stateDir: string;
  idleTimeoutMs?: number;
  sdkUrls?: Record<string, string>;
};

type PendingCall = {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
};

/**
 * Main-thread RPC client for the dedicated `Registry Worker`.
 * Manages lazy worker spawn, `ref()`/`unref()` lifecycle, and idle termination.
 */
export class RegistryClient {
  private readonly stateDir: string;
  private readonly idleTimeoutMs: number | undefined;
  private readonly sdkUrls: Record<string, string>;

  private worker: Worker | null = null;
  private pending = new Map<string, PendingCall>();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private shuttingDownWorker: Promise<void> | null = null;
  private disposed = false;

  constructor(options: RegistryClientOptions) {
    this.stateDir = options.stateDir;
    this.idleTimeoutMs =
      options.idleTimeoutMs ??
      (getResourceProfile() === "lean" ? DEFAULT_LEAN_IDLE_TIMEOUT_MS : undefined);
    this.sdkUrls = options.sdkUrls ?? resolvePluginWorkerSdkUrls(import.meta.url);
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private scheduleIdleCheck(): void {
    this.clearIdleTimer();
    if (!this.worker || this.pending.size > 0 || this.disposed) {
      return;
    }
    this.worker.unref();
    if (this.idleTimeoutMs !== undefined && this.idleTimeoutMs > 0) {
      this.idleTimer = setTimeout(() => {
        if (this.pending.size === 0 && this.worker && !this.disposed) {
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

  private ensureWorker(): Worker {
    if (this.disposed) {
      throw new Error("RegistryClient has been disposed.");
    }
    if (this.worker) {
      return this.worker;
    }

    const worker = spawnTrackedWorker(REGISTRY_WORKER_ENTRY, {
      stateDir: this.stateDir,
      sdkUrls: this.sdkUrls,
    });

    worker.on("message", (msg: WorkerMessage) => {
      if (msg.type === "rpc-result") {
        const entry = this.pending.get(msg.id);
        if (!entry) {
          return;
        }
        this.pending.delete(msg.id);
        if (msg.ok) {
          entry.resolve(msg.result);
        } else {
          const err = new Error(msg.error.message);
          if (msg.error.name) {
            err.name = msg.error.name;
          }
          entry.reject(err);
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
        this.rejectAllPending(new Error(`Registry worker exited unexpectedly with code ${code}.`));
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

  private async call<T>(method: string, params?: unknown): Promise<T> {
    if (this.shuttingDownWorker) {
      await this.shuttingDownWorker;
    }
    const worker = this.ensureWorker();
    const id = randomUUID();
    this.clearIdleTimer();
    worker.ref();

    return new Promise<T>((resolve, reject) => {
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
  }

  /** Inspect registry status without creating any Store on disk. */
  inspectStatus(opts?: { defaultAgent?: string }): Promise<RegistryStatusSnapshot> {
    return this.call("inspectStatus", opts);
  }

  /** Capture a read-only registry snapshot without creating any Store on disk. */
  snapshot(opts?: { defaultAgent?: string }): Promise<RegistryStatusSnapshot> {
    return this.call("snapshot", opts);
  }

  /** Lazily allocate or look up a physical Store for `agentId` + `storeKey`. */
  ensureStore(agentId: string, storeKey: string, opts?: { label?: string }): Promise<StoreRecord> {
    return this.call("ensureStore", { agentId, storeKey, opts });
  }

  /** List provisioned stores. */
  listStores(opts?: { includeRetired?: boolean }): Promise<StoreRecord[]> {
    return this.call("listStores", opts);
  }

  /** Create or update an external conversation elevation grant. */
  setGrant(input: SetGrantInput): Promise<ConversationGrant> {
    return this.call("setGrant", input);
  }

  /** Remove an existing conversation grant by `sessionKey`. */
  removeGrant(sessionKey: string): Promise<{ removed: boolean }> {
    return this.call("removeGrant", { sessionKey });
  }

  /** List all conversation grants. */
  listGrants(): Promise<ConversationGrant[]> {
    return this.call("listGrants");
  }

  /** Look up a conversation grant by `sessionKey`. */
  grantFor(sessionKey: string): Promise<GrantAccess | undefined> {
    return this.call("grantFor", { sessionKey });
  }

  /** Record a fenced cutover transaction in `registry.sqlite`. */
  beginCutover(input: BeginCutoverInput): Promise<CutoverRecord> {
    return this.call("beginCutover", input);
  }

  /** Apply a fenced cutover and retire unused stores. */
  finishCutover(cutoverId: string, opts?: { retireUnused?: boolean }): Promise<CutoverFinishResult> {
    return this.call("finishCutover", { cutoverId, opts });
  }

  /** Abort an in-progress cutover without applying target mappings. */
  abortCutover(cutoverId: string, reason?: string): Promise<null> {
    return this.call("abortCutover", { cutoverId, reason });
  }

  /** Dispose the Registry worker and wait for SQLite file locks to release. */
  async dispose(): Promise<void> {
    this.disposed = true;
    this.rejectAllPending(new Error("RegistryClient disposed."));
    await this.stopWorker(true);
  }
}
