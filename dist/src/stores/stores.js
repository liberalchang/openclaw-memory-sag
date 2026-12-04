import { pinPrincipal } from "../access.js";
import { AGENT_ID_PATTERN, STORE_KEY_PATTERN, } from "../config/schema.js";
import { normalizeAgentId } from "../host-compat/openclaw-sdk.js";
import { resolvePluginWorkerSdkUrls } from "../host-compat/worker.js";
import { RegistryClient } from "../registry/client.js";
import { AUTHORITY_REVOKED, AuthorityRevokedError } from "./protocol.js";
import { StoreRuntime } from "./runtime.js";
const STORE_KEY_RE = new RegExp(STORE_KEY_PATTERN);
const AGENT_ID_RE = new RegExp(AGENT_ID_PATTERN);
function buildAgentStoreMap(stores) {
    const agentToStore = new Map();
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
                throw new Error(`Agent "${agentId}" cannot belong to multiple stores ("${existing}" and "${storeKey}").`);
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
    stateDir;
    defaultAgent;
    registry;
    config;
    agentToStore;
    runtimes = new Map();
    pendingRuntimes = new Map();
    inFlightForPrincipal = new Set();
    grantsCache = new Map();
    grantsSynced = false;
    _libraryClient;
    libraryChangedUnsub;
    createStoreClient;
    changeListeners = new Set();
    onChangeListenerError;
    cutoverGate = null;
    cutoverMutex = Promise.resolve();
    disposed = false;
    constructor(options) {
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
    get libraryClient() {
        return this._libraryClient;
    }
    get currentConfig() {
        return this.config;
    }
    /** Attach or replace the user-level shared `LibraryClient`. */
    attachLibraryClient(client) {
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
    onChanged(listener) {
        this.changeListeners.add(listener);
        return () => {
            this.changeListeners.delete(listener);
        };
    }
    emitChanged(event) {
        for (const listener of this.changeListeners) {
            try {
                listener(event);
            }
            catch (error) {
                // Service-worker message handlers call this synchronously; an exception here
                // would become an uncaught exception and kill the gateway process.
                try {
                    this.onChangeListenerError?.(error, event);
                }
                catch {
                    /* Diagnostics must never escape a worker message handler. */
                }
            }
        }
    }
    /** Resolve the configured `storeKey` for an `agentId`, defaulting to `"default"`. */
    resolveStore(agentId) {
        const normalized = normalizeAgentId(agentId);
        if (!normalized) {
            throw new Error("Cannot resolve store for empty agentId.");
        }
        return this.agentToStore.get(normalized) ?? "default";
    }
    /** Read the cached synchronous elevation grant for `sessionKey` (used by `grantLookup`). */
    getCachedGrant(sessionKey) {
        return this.grantsCache.get(sessionKey);
    }
    /** Query `registry.sqlite` for `sessionKey` grant and refresh the local cache. */
    async grantFor(sessionKey) {
        const access = await this.registry.grantFor(sessionKey);
        if (access) {
            this.grantsCache.set(sessionKey, access);
        }
        else {
            this.grantsCache.delete(sessionKey);
        }
        return access;
    }
    /** Persist a conversation grant and update synchronous revocation state immediately. */
    async setGrant(input) {
        const saved = await this.registry.setGrant(input);
        this.grantsCache.set(saved.sessionKey, saved.access);
        this.emitChanged({ type: "grant", sessionKey: saved.sessionKey, access: saved.access });
        return saved;
    }
    /** Remove a conversation grant, immediately invalidating pinned sessions holding it. */
    async removeGrant(sessionKey) {
        this.grantsCache.delete(sessionKey);
        const result = await this.registry.removeGrant(sessionKey);
        this.emitChanged({ type: "grant", sessionKey });
        return result;
    }
    /** List all persisted conversation grants and synchronize local cache. */
    async listGrants() {
        const grants = await this.registry.listGrants();
        this.syncGrantsCache(grants);
        return grants;
    }
    syncGrantsCache(grants) {
        this.grantsCache.clear();
        for (const grant of grants) {
            this.grantsCache.set(grant.sessionKey, grant.access);
        }
        this.grantsSynced = true;
    }
    async ensureGrantsSynced() {
        if (this.grantsSynced) {
            return;
        }
        await this.listGrants();
    }
    async ensureRuntimeForRecord(record) {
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
            const createPromise = (async () => {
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
                }
                catch (err) {
                    unsubscribe();
                    await runtime.dispose().catch(() => { });
                    throw err;
                }
            })();
            this.pendingRuntimes.set(record.storeKey, createPromise);
            try {
                return await createPromise;
            }
            finally {
                if (this.pendingRuntimes.get(record.storeKey) === createPromise) {
                    this.pendingRuntimes.delete(record.storeKey);
                }
            }
        }
    }
    async resolvePrincipalAttempt(principal) {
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
        const isConversationGrantPrincipal = Boolean(principal.fromConversation ||
            principal.grant !== undefined ||
            principal.scope.visibility === "conversation");
        if (isConversationGrantPrincipal && principal.sessionKey) {
            const liveGrant = await this.grantFor(principal.sessionKey);
            if (this.cutoverGate) {
                return null;
            }
            if (principal.grant !== liveGrant) {
                throw new AuthorityRevokedError(`${AUTHORITY_REVOKED}: conversation grant for "${principal.sessionKey}" changed.`);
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
        if (this.cutoverGate ||
            this.resolveStore(agentId) !== storeKey ||
            store.isFenced ||
            store.isDisposed ||
            store.vaultId !== record.vaultId) {
            return null;
        }
        const expectedVaultId = record.vaultId;
        const expectedGrant = principal.grant;
        const expectedSessionKey = isConversationGrantPrincipal ? principal.sessionKey : undefined;
        const assertCurrent = () => {
            if (this.disposed) {
                throw new AuthorityRevokedError(`${AUTHORITY_REVOKED}: stores manager disposed.`);
            }
            if (this.resolveStore(agentId) !== storeKey) {
                throw new AuthorityRevokedError(`${AUTHORITY_REVOKED}: agent "${agentId}" moved away from store "${storeKey}".`);
            }
            const activeRuntime = this.runtimes.get(storeKey);
            if (!activeRuntime || activeRuntime.isDisposed || activeRuntime.vaultId !== expectedVaultId) {
                throw new AuthorityRevokedError(`${AUTHORITY_REVOKED}: store "${storeKey}" (${expectedVaultId}) is no longer active.`);
            }
            if (expectedSessionKey) {
                const currentGrant = this.grantsCache.get(expectedSessionKey);
                if (currentGrant !== expectedGrant) {
                    throw new AuthorityRevokedError(`${AUTHORITY_REVOKED}: grant for "${expectedSessionKey}" was modified or revoked.`);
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
    async forPrincipal(principal) {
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
            }
            finally {
                this.inFlightForPrincipal.delete(attempt);
            }
        }
    }
    /** Inspect Registry and grant state without creating any physical Store on disk. */
    async snapshot() {
        const snap = await this.registry.snapshot({ defaultAgent: this.defaultAgent });
        this.syncGrantsCache(snap.grants);
        return snap;
    }
    /**
     * Execute an atomic zero-restart Store cutover following `Fence -> Drain -> Apply -> RetireUnused`.
     */
    cutover(input) {
        const run = this.cutoverMutex.then(() => this.executeCutover(input));
        this.cutoverMutex = run.then(() => undefined, () => undefined);
        return run;
    }
    async executeCutover(input) {
        if (this.disposed) {
            throw new Error("Cannot execute cutover on disposed Stores manager.");
        }
        const nextAgentToStore = buildAgentStoreMap(input.stores);
        let releaseGate;
        this.cutoverGate = new Promise((resolve) => {
            releaseGate = resolve;
        });
        // Stage 1: Fence new forPrincipal entries and existing runtimes, then drain in-flight resolutions.
        for (const runtime of this.runtimes.values()) {
            runtime.fence();
        }
        let cutoverId = null;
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
                }
                else {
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
        }
        catch (err) {
            if (cutoverId) {
                try {
                    await this.registry.abortCutover(cutoverId, err instanceof Error ? err.message : String(err));
                }
                catch {
                    /* Preserve original cutover failure. */
                }
            }
            for (const runtime of this.runtimes.values()) {
                runtime.unfence();
            }
            throw err;
        }
        finally {
            this.cutoverGate = null;
            releaseGate();
        }
    }
    /**
     * Apply in-process configuration updates aligned with `reload.noopPrefixes`
     * (`stores`, `scoring`, `library`), running `cutover()` if Store bindings changed.
     */
    async reconfigure(next) {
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
    async dispose() {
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
//# sourceMappingURL=stores.js.map