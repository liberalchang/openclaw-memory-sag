import { AsyncLocalStorage } from "node:async_hooks";
import { resolveAuthoritySharedBuffer, SAB_SIGNAL_BYTES } from "./protocol.js";

export type StoreChangedEvent = {
  type: string;
  storeKey?: string;
  scope?: string;
  reason?: string;
  payload?: unknown;
};

/** Structural interface implemented by Task 5's `StorageClient` (or test stubs). */
export interface StoreClientLike {
  dispose(): Promise<void> | void;
  onChanged?(listener: (event: StoreChangedEvent) => void): () => void;
  [key: string]: unknown;
}

export type StoreRuntimeOptions = {
  storeKey: string;
  vaultId: string;
  storeDir: string;
  stateDbPath: string;
  vaultDir: string;
  client?: StoreClientLike;
};

const authorityAssertStorage = new AsyncLocalStorage<() => void>();

/** Run `fn` with `assertCurrent` bound in `AsyncLocalStorage` for downstream SAB worker callbacks. */
export function runWithAuthoritySnapshot<T>(
  assertCurrent: (() => void) | undefined,
  fn: () => T,
): T {
  if (!assertCurrent) {
    return fn();
  }
  return authorityAssertStorage.run(assertCurrent, fn);
}

/**
 * Capture the caller's `AsyncLocalStorage.snapshot()` and authority assertion so a worker
 * thread's `SharedArrayBuffer` `assert` check runs inside the original caller context.
 */
export function captureWorkerAuthorityHandler(
  explicitAssert?: () => void,
): (signal: Int32Array) => void {
  const snapshot = AsyncLocalStorage.snapshot();
  const ambientAssert = authorityAssertStorage.getStore();
  return (signal: Int32Array) => {
    let allowed = false;
    try {
      snapshot(() => {
        ambientAssert?.();
        explicitAssert?.();
      });
      allowed = true;
    } catch {
      allowed = false;
    }
    resolveAuthoritySharedBuffer(signal, allowed);
  };
}

/**
 * Main-thread `SharedArrayBuffer` bridge pairing per-request `AsyncLocalStorage.snapshot()`
 * authority checks with a worker thread's synchronous `Atomics.wait` signal.
 */
export class WorkerAuthorityBridge {
  readonly sab = new SharedArrayBuffer(SAB_SIGNAL_BYTES);
  readonly signal = new Int32Array(this.sab);
  private handlers = new Map<string, (signal: Int32Array) => void>();

  /** Register a caller-context-bound assertion callback for an in-flight worker request. */
  register(requestId: string, assertCurrent?: () => void): () => void {
    const handler = captureWorkerAuthorityHandler(assertCurrent);
    this.handlers.set(requestId, handler);
    return () => {
      this.handlers.delete(requestId);
    };
  }

  /** Resolve a worker's `assert` request fail-closed unless registered and still valid. */
  handleAssert(requestId?: string): void {
    const handler = requestId ? this.handlers.get(requestId) : undefined;
    if (!handler) {
      resolveAuthoritySharedBuffer(this.signal, false);
      return;
    }
    handler(this.signal);
  }
}

/**
 * Per-Store serialized execution queue and lifecycle container shared across all Agents
 * assigned to the same physical Store.
 */
export class StoreRuntime {
  readonly storeKey: string;
  readonly vaultId: string;
  readonly storeDir: string;
  readonly stateDbPath: string;
  readonly vaultDir: string;

  private _client: StoreClientLike | undefined;
  private clientChangedUnsub: (() => void) | undefined;
  private changeListeners = new Set<(event: StoreChangedEvent) => void>();
  private tail: Promise<void> = Promise.resolve();
  private fenced = false;
  private disposed = false;

  constructor(options: StoreRuntimeOptions) {
    this.storeKey = options.storeKey;
    this.vaultId = options.vaultId;
    this.storeDir = options.storeDir;
    this.stateDbPath = options.stateDbPath;
    this.vaultDir = options.vaultDir;
    if (options.client) {
      this.attachClient(options.client);
    }
  }

  get client(): StoreClientLike | undefined {
    return this._client;
  }

  get isFenced(): boolean {
    return this.fenced;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  /** Attach or replace the backing Vault `StorageClient` implementation. */
  attachClient(client: StoreClientLike): void {
    this.clientChangedUnsub?.();
    this.clientChangedUnsub = undefined;
    this._client = client;
    if (typeof client.onChanged === "function") {
      this.clientChangedUnsub = client.onChanged((event) => {
        for (const listener of this.changeListeners) {
          listener({ ...event, storeKey: event.storeKey ?? this.storeKey });
        }
      });
    }
  }

  /** Subscribe to change notifications emitted by this Store runtime. */
  onChanged(listener: (event: StoreChangedEvent) => void): () => void {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  /** Fence new operations prior to draining during a Store cutover. */
  fence(): void {
    this.fenced = true;
  }

  /** Lift a cutover fence when the Store remains active post-cutover. */
  unfence(): void {
    if (!this.disposed) {
      this.fenced = false;
    }
  }

  /**
   * Enqueue an operation on this Store's single serialized FIFO queue, preserving the caller's
   * `AsyncLocalStorage` context across async queue hops.
   */
  enqueue<T>(
    fn: () => Promise<T> | T,
    options?: { assertCurrent?: () => void; allowDuringFence?: boolean },
  ): Promise<T> {
    if (this.disposed) {
      return Promise.reject(new Error(`StoreRuntime "${this.storeKey}" has been disposed.`));
    }
    if (this.fenced && !options?.allowDuringFence) {
      return Promise.reject(new Error(`StoreRuntime "${this.storeKey}" is fenced for cutover.`));
    }

    const callerSnapshot = AsyncLocalStorage.snapshot();
    const runTask = async (): Promise<T> => {
      if (this.disposed) {
        throw new Error(`StoreRuntime "${this.storeKey}" has been disposed.`);
      }
      return callerSnapshot(() =>
        runWithAuthoritySnapshot(options?.assertCurrent, () => fn()),
      );
    };

    const next = this.tail.then(runTask, runTask);
    this.tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  /** Wait until all operations currently queued in this Store runtime settle. */
  async drain(): Promise<void> {
    await this.tail;
  }

  /** Drain pending tasks and dispose the backing client cleanly. */
  async dispose(): Promise<void> {
    if (this.disposed) {
      return;
    }
    this.fenced = true;
    await this.drain();
    this.disposed = true;
    this.clientChangedUnsub?.();
    this.clientChangedUnsub = undefined;
    this.changeListeners.clear();
    if (this._client) {
      await this._client.dispose();
    }
  }
}
