import { pinPrincipal, type GrantAccess, type Principal, type VaultAccess } from "../access.js";
import {
  AGENT_ID_PATTERN,
  STORE_KEY_PATTERN,
  type LibraryConfig,
  type MaintenanceConfig,
  type MemorySagConfig,
  type NamedStoreConfig,
  type ScoringConfig,
} from "../config/schema.js";
import { normalizeAgentId } from "../host-compat/openclaw-sdk.js";
import { resolvePluginWorkerSdkUrls } from "../host-compat/worker.js";
import type { SetGrantInput } from "../registry/host.js";
import { RegistryClient } from "../registry/client.js";
import type {
  ConversationGrant,
  CutoverFinishResult,
  RegistryStatusSnapshot,
  StoreRecord,
} from "../registry/schema.js";
import { AUTHORITY_REVOKED, AuthorityRevokedError } from "./protocol.js";
import { StoreRuntime, type StoreChangedEvent, type StoreClientLike } from "./runtime.js";

const STORE_KEY_RE = new RegExp(STORE_KEY_PATTERN);
const AGENT_ID_RE = new RegExp(AGENT_ID_PATTERN);

/** Structural interface implemented by Task 5's shared `LibraryClient` (or test stubs). */
export interface LibraryClientLike {
  reconfigure?(config: Partial<LibraryConfig>): Promise<void> | void;
  dispose(): Promise<void> | void;
  onChanged?(listener: (event: StoreChangedEvent) => void): () => void;
  [key: string]: unknown;
}

export type StoresChangedEvent =
  | { type: "grant"; sessionKey: string; access?: GrantAccess }
  | { type: "cutover"; cutoverId: string; generation: number; retiredStoreKeys: string[] }
  | { type: "config"; reason?: string }
  | { type: "store"; storeKey: string; payload?: unknown }
  | { type: "library"; payload?: unknown };

export type StoreClientFactory = (
  record: StoreRecord,
  runtime: StoreRuntime,
) => StoreClientLike | Promise<StoreClientLike>;

export type StoresOptions = {
  stateDir: string;
  config: MemorySagConfig;
  defaultAgent?: string;
  idleTimeoutMs?: number;
  sdkUrls?: Record<string, string>;
  registry?: RegistryClient;
  createStoreClient?: StoreClientFactory;
  libraryClient?: LibraryClientLike;
  /**
   * Diagnostic hook for a subscriber that throws. Change events are delivered from
   * worker `message` handlers, so listener failures must never escape `emitChanged`.
   */
  onChangeListenerError?: (error: unknown, event: StoresChangedEvent) => void;
};

export type CutoverInput = {
  stores: Record<string, NamedStoreConfig>;
  scoring?: ScoringConfig;
  library?: LibraryConfig;
  maintenance?: MaintenanceConfig;
  reason?: string;
  retireUnused?: boolean;
};

function buildAgentStoreMap(stores: Record<string, NamedStoreConfig>): Map<string, string> {
  const agentToStore = new Map<string, string>();
  for (const [rawKey, entry] of Object.entries(stores)) {
    const storeKey = rawKey.trim();
    if (!STORE_KEY_RE.test(storeKey)) {
      throw new Error(`Invalid storeKey "${rawKey}".`);
    }
    for (const rawAgent of entry.agents ?? []) {
      const agentId = normalizeAgentId(rawAgent);
      if (!AGENT_ID_RE.test(agentId)) {
        throw new Error(`Invalid agentId "${rawAgent}" in store "${storeKey}".`);
      }
      const existing = agentToStore.get(agentId);
      if (existing && existing !== storeKey) {
        throw new Error(
          `Agent "${agentId}" cannot belong to multiple stores ("${existing}" and "${storeKey}").`,
        );
      }
      agentToStore.set(agentId, storeKey);
    }
  }
  return agentToStore;
}

/**
 * Multi-Store coordinator managing `RegistryClient`, per-Store `StoreRuntime` queues,
 * live `ConversationGrant` cache, shared `LibraryClient`, and zero-restart `cutover()`.
 */
export class Stores {
  readonly stateDir: string;
  readonly defaultAgent: string;
  readonly registry: RegistryClient;

  private config: MemorySagConfig;
  private agentToStore: Map<string, string>;
  private runtimes = new Map<string, StoreRuntime>();
  private pendingRuntimes = new Map<string, Promise<StoreRuntime>>();
  private inFlightForPrincipal = new Set<Promise<unknown>>();
  private grantsCache = new Map<string, GrantAccess>();
  private grantsSynced = false;
  private _libraryClient: LibraryClientLike | undefined;
  private libraryChangedUnsub: (() => void) | undefined;
  private createStoreClient: StoreClientFactory | undefined;
  private changeListeners = new Set<(event: StoresChangedEvent) => void>();
  private readonly onChangeListenerError:
    | ((error: unknown, event: StoresChangedEvent) => void)
    | undefined;

  private cutoverGate: Promise<void> | null = null;
  private cutoverMutex: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(options: StoresOptions) {
    this.stateDir = options.stateDir;
    this.defaultAgent = normalizeAgentId(options.defaultAgent ?? "main");
    this.config = options.config;
    this.agentToStore = buildAgentStoreMap(options.config.stores);
    this.createStoreClient = options.createStoreClient;
    this.onChangeListenerError = options.onChangeListenerError;

    const sdkUrls = options.sdkUrls ?? resolvePluginWorkerSdkUrls(import.meta.url);
    this.registry =
      options.registry ??
      new RegistryClient({
        stateDir: options.stateDir,
        idleTimeoutMs: options.idleTimeoutMs,
        sdkUrls,
      });

    if (options.libraryClient) {
      this.attachLibraryClient(options.libraryClient);
    }
  }

  get libraryClient(): LibraryClientLike | undefined {
    return this._libraryClient;
  }

  get currentConfig(): MemorySagConfig {
    return this.config;
  }

  /** Attach or replace the user-level shared `LibraryClient`. */
  attachLibraryClient(client: LibraryClientLike): void {
    this.libraryChangedUnsub?.();
    this.libraryChangedUnsub = undefined;
    this._libraryClient = client;
    if (typeof client.onChanged === "function") {
      this.libraryChangedUnsub = client.onChanged((event) => {
        this.emitChanged({ type: "library", payload: event });
      });
    }
  }

  /** Subscribe to Store, grant, cutover, config, and Library change events. */
  onChanged(listener: (event: StoresChangedEvent) => void): () => void {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  private emitChanged(event: StoresChangedEvent): void {
    for (const listener of this.changeListeners) {
      try {
        listener(event);
      } catch (error) {
        // Service-worker message handlers call this synchronously; an exception here
        // would become an uncaught exception and kill the gateway process.
        try {
          this.onChangeListenerError?.(error, event);
        } catch {
          /* Diagnostics must never escape a worker message handler. */
        }
      }
    }
  }

  /** Resolve the configured `storeKey` for an `agentId`, defaulting to `"default"`. */
  resolveStore(agentId: string): string {
    const normalized = normalizeAgentId(agentId);
    if (!normalized) {
      throw new Error("Cannot resolve store for empty agentId.");
    }
    return this.agentToStore.get(normalized) ?? "default";
  }

  /** Read the cached synchronous elevation grant for `sessionKey` (used by `grantLookup`). */
  getCachedGrant(sessionKey: string): GrantAccess | undefined {
    return this.grantsCache.get(sessionKey);
  }

  /** Query `registry.sqlite` for `sessionKey` grant and refresh the local cache. */
  async grantFor(sessionKey: string): Promise<GrantAccess | undefined> {
    const access = await this.registry.grantFor(sessionKey);
    if (access) {
      this.grantsCache.set(sessionKey, access);
    } else {
      this.grantsCache.delete(sessionKey);
    }
    return access;
  }

  /** Persist a conversation grant and update synchronous revocation state immediately. */
  async setGrant(input: SetGrantInput): Promise<ConversationGrant> {
    const saved = await this.registry.setGrant(input);
    this.grantsCache.set(saved.sessionKey, saved.access);
    this.emitChanged({ type: "grant", sessionKey: saved.sessionKey, access: saved.access });
    return saved;
  }

  /** Remove a conversation grant, immediately invalidating pinned sessions holding it. */
  async removeGrant(sessionKey: string): Promise<{ removed: boolean }> {
    this.grantsCache.delete(sessionKey);
    const result = await this.registry.removeGrant(sessionKey);
    this.emitChanged({ type: "grant", sessionKey });
    return result;
  }

  /** List all persisted conversation grants and synchronize local cache. */
  async listGrants(): Promise<ConversationGrant[]> {
    const grants = await this.registry.listGrants();
    this.syncGrantsCache(grants);
    return grants;
  }

  private syncGrantsCache(grants: ConversationGrant[]): void {
    this.grantsCache.clear();
    for (const grant of grants) {
      this.grantsCache.set(grant.sessionKey, grant.access);
    }
    this.grantsSynced = true;
  }

  private async ensureGrantsSynced(): Promise<void> {
    if (this.grantsSynced) {
      return;
    }
    await this.listGrants();
  }

  private async ensureRuntimeForRecord(record: StoreRecord): Promise<StoreRuntime> {
    while (true) {
      const existing = this.runtimes.get(record.storeKey);
      if (existing && existing.vaultId === record.vaultId && !existing.isDisposed) {
        return existing;
      }

      const inFlight = this.pendingRuntimes.get(record.storeKey);
      if (inFlight) {
        const pendingRuntime = await inFlight.catch(() => undefined);
        if (pendingRuntime && pendingRuntime.vaultId === record.vaultId && !pendingRuntime.isDisposed) {
          return pendingRuntime;
        }
        continue;
      }

      const createPromise = (async (): Promise<StoreRuntime> => {
        const stale = this.runtimes.get(record.storeKey);
        if (stale && !stale.isDisposed) {
          await stale.dispose();
        }

        const runtime = new StoreRuntime({
          storeKey: record.storeKey,
          vaultId: record.vaultId,
          storeDir: record.storeDir,
          stateDbPath: record.stateDbPath,
          vaultDir: record.vaultDir,
        });
        const unsubscribe = runtime.onChanged((event) => {
          this.emitChanged({ type: "store", storeKey: record.storeKey, payload: event });
        });

        try {
          if (this.createStoreClient) {
            const client = await this.createStoreClient(record, runtime);
            runtime.attachClient(client);
          }
          this.runtimes.set(record.storeKey, runtime);
          return runtime;
        } catch (err) {
          unsubscribe();
          await runtime.dispose().catch(() => {});
          throw err;
        }
      })();

      this.pendingRuntimes.set(record.storeKey, createPromise);
      try {
        return await createPromise;
      } finally {
        if (this.pendingRuntimes.get(record.storeKey) === createPromise) {
          this.pendingRuntimes.delete(record.storeKey);
        }
      }
    }
  }

  private async resolvePrincipalAttempt(
    principal: Principal,
  ): Promise<{ store: StoreRuntime; access: VaultAccess } | null> {
    if (this.disposed) {
      throw new Error("Stores manager has been disposed.");
    }
    if (this.cutoverGate) {
      return null;
    }

    await this.ensureGrantsSynced();
    if (this.disposed) {
      throw new Error("Stores manager has been disposed.");
    }
    if (this.cutoverGate) {
      return null;
    }

    const isConversationGrantPrincipal = Boolean(
      principal.fromConversation ||
        principal.grant !== undefined ||
        principal.scope.visibility === "conversation",
    );

    if (isConversationGrantPrincipal && principal.sessionKey) {
      const liveGrant = await this.grantFor(principal.sessionKey);
      if (this.cutoverGate) {
        return null;
      }
      if (principal.grant !== liveGrant) {
        throw new AuthorityRevokedError(
          `${AUTHORITY_REVOKED}: conversation grant for "${principal.sessionKey}" changed.`,
        );
      }
    }

    const agentId = normalizeAgentId(principal.agentId);
    const storeKey = this.resolveStore(agentId);
    const record = await this.registry.ensureStore(agentId, storeKey, {
      label: this.config.stores[storeKey]?.label,
    });
    if (this.disposed) {
      throw new Error("Stores manager has been disposed.");
    }
    if (this.cutoverGate || this.resolveStore(agentId) !== storeKey) {
      return null;
    }

    const store = await this.ensureRuntimeForRecord(record);
    if (this.disposed) {
      throw new Error("Stores manager has been disposed.");
    }
    if (
      this.cutoverGate ||
      this.resolveStore(agentId) !== storeKey ||
      store.isFenced ||
      store.isDisposed ||
      store.vaultId !== record.vaultId
    ) {
      return null;
    }

    const expectedVaultId = record.vaultId;
    const expectedGrant = principal.grant;
    const expectedSessionKey = isConversationGrantPrincipal ? principal.sessionKey : undefined;

    const assertCurrent = (): void => {
      if (this.disposed) {
        throw new AuthorityRevokedError(`${AUTHORITY_REVOKED}: stores manager disposed.`);
      }
      if (this.resolveStore(agentId) !== storeKey) {
        throw new AuthorityRevokedError(
          `${AUTHORITY_REVOKED}: agent "${agentId}" moved away from store "${storeKey}".`,
        );
      }
      const activeRuntime = this.runtimes.get(storeKey);
      if (!activeRuntime || activeRuntime.isDisposed || activeRuntime.vaultId !== expectedVaultId) {
        throw new AuthorityRevokedError(
          `${AUTHORITY_REVOKED}: store "${storeKey}" (${expectedVaultId}) is no longer active.`,
        );
      }
      if (expectedSessionKey) {
        const currentGrant = this.grantsCache.get(expectedSessionKey);
        if (currentGrant !== expectedGrant) {
          throw new AuthorityRevokedError(
            `${AUTHORITY_REVOKED}: grant for "${expectedSessionKey}" was modified or revoked.`,
          );
        }
      }
    };

    const access = pinPrincipal(principal, {
      storeKey,
      assertCurrent,
    });

    return { store, access };
  }

  /**
   * Lazily provision/resolve the target Store for `principal` and return a pinned
   * `VaultAccess` whose `assertCurrent()` fails synchronously upon revocation or cutover.
   */
  async forPrincipal(
    principal: Principal,
  ): Promise<{ store: StoreRuntime; access: VaultAccess }> {
    while (true) {
      if (this.disposed) {
        throw new Error("Stores manager has been disposed.");
      }
      while (this.cutoverGate) {
        await this.cutoverGate;
        if (this.disposed) {
          throw new Error("Stores manager has been disposed.");
        }
      }

      const attempt = this.resolvePrincipalAttempt(principal);
      this.inFlightForPrincipal.add(attempt);
      try {
        const result = await attempt;
        if (result !== null) {
          return result;
        }
      } finally {
        this.inFlightForPrincipal.delete(attempt);
      }
    }
  }

  /** Inspect Registry and grant state without creating any physical Store on disk. */
  async snapshot(): Promise<RegistryStatusSnapshot> {
    const snap = await this.registry.snapshot({ defaultAgent: this.defaultAgent });
    this.syncGrantsCache(snap.grants);
    return snap;
  }

  /**
   * Execute an atomic zero-restart Store cutover following `Fence -> Drain -> Apply -> RetireUnused`.
   */
  cutover(input: CutoverInput): Promise<CutoverFinishResult> {
    const run = this.cutoverMutex.then(() => this.executeCutover(input));
    this.cutoverMutex = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async executeCutover(input: CutoverInput): Promise<CutoverFinishResult> {
    if (this.disposed) {
      throw new Error("Cannot execute cutover on disposed Stores manager.");
    }

    const nextAgentToStore = buildAgentStoreMap(input.stores);

    let releaseGate!: () => void;
    this.cutoverGate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });

    // Stage 1: Fence new forPrincipal entries and existing runtimes, then drain in-flight resolutions.
    for (const runtime of this.runtimes.values()) {
      runtime.fence();
    }

    let cutoverId: string | null = null;
    try {
      while (this.inFlightForPrincipal.size > 0 || this.pendingRuntimes.size > 0) {
        await Promise.allSettled([
          ...this.inFlightForPrincipal,
          ...this.pendingRuntimes.values(),
        ]);
      }
      for (const runtime of this.runtimes.values()) {
        runtime.fence();
      }

      const begun = await this.registry.beginCutover({
        stores: input.stores,
        defaultAgent: this.defaultAgent,
        reason: input.reason,
      });
      cutoverId = begun.cutoverId;

      // Stage 2: Drain
      await Promise.all([...this.runtimes.values()].map((runtime) => runtime.drain()));

      // Stage 3: Apply
      const finished = await this.registry.finishCutover(cutoverId, {
        retireUnused: input.retireUnused ?? true,
      });

      this.config = {
        ...this.config,
        stores: input.stores,
        ...(input.scoring ? { scoring: input.scoring } : {}),
        ...(input.library ? { library: input.library } : {}),
        ...(input.maintenance ? { maintenance: input.maintenance } : {}),
      };
      this.agentToStore = nextAgentToStore;

      if (input.library && this._libraryClient?.reconfigure) {
        await this._libraryClient.reconfigure(this.config.library);
      }

      // Stage 4: RetireUnused
      const activeByStore = new Map(finished.stores.map((s) => [s.storeKey, s]));
      const retiredSet = new Set(finished.retiredStoreKeys);

      for (const [storeKey, runtime] of [...this.runtimes.entries()]) {
        const currentRecord = activeByStore.get(storeKey);
        if (retiredSet.has(storeKey) || (currentRecord && currentRecord.vaultId !== runtime.vaultId)) {
          this.runtimes.delete(storeKey);
          await runtime.dispose();
        } else {
          runtime.unfence();
        }
      }

      this.emitChanged({
        type: "cutover",
        cutoverId: finished.cutoverId,
        generation: finished.generation,
        retiredStoreKeys: finished.retiredStoreKeys,
      });
      return finished;
    } catch (err) {
      if (cutoverId) {
        try {
          await this.registry.abortCutover(
            cutoverId,
            err instanceof Error ? err.message : String(err),
          );
        } catch {
          /* Preserve original cutover failure. */
        }
      }
      for (const runtime of this.runtimes.values()) {
        runtime.unfence();
      }
      throw err;
    } finally {
      this.cutoverGate = null;
      releaseGate();
    }
  }

  /**
   * Apply in-process configuration updates aligned with `reload.noopPrefixes`
   * (`stores`, `scoring`, `library`), running `cutover()` if Store bindings changed.
   */
  async reconfigure(next: {
    stores?: Record<string, NamedStoreConfig>;
    scoring?: ScoringConfig;
    library?: LibraryConfig;
    maintenance?: MaintenanceConfig;
    reason?: string;
  }): Promise<void> {
    if (next.stores && JSON.stringify(next.stores) !== JSON.stringify(this.config.stores)) {
      await this.cutover({
        stores: next.stores,
        scoring: next.scoring,
        library: next.library,
        maintenance: next.maintenance,
        reason: next.reason ?? "noop-prefix-hot-reload",
      });
      return;
    }

    this.config = {
      ...this.config,
      ...(next.scoring ? { scoring: next.scoring } : {}),
      ...(next.library ? { library: next.library } : {}),
      ...(next.maintenance ? { maintenance: next.maintenance } : {}),
    };
    if (next.library && this._libraryClient?.reconfigure) {
      await this._libraryClient.reconfigure(this.config.library);
    }
    this.emitChanged({ type: "config", ...(next.reason ? { reason: next.reason } : {}) });
  }

  /** Dispose all Store runtimes, the shared Library client, and the Registry worker. */
  async dispose(): Promise<void> {
    if (this.disposed) {
      return;
    }
    this.disposed = true;

    if (this.pendingRuntimes.size > 0) {
      await Promise.allSettled([...this.pendingRuntimes.values()]);
    }

    const runtimes = [...this.runtimes.values()];
    this.runtimes.clear();
    await Promise.all(runtimes.map((rt) => rt.dispose()));

    this.libraryChangedUnsub?.();
    this.libraryChangedUnsub = undefined;
    if (this._libraryClient) {
      await this._libraryClient.dispose();
    }

    this.grantsCache.clear();
    this.changeListeners.clear();
    await this.registry.dispose();
  }
}
