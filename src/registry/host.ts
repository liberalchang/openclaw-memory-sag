import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { GrantAccess } from "../access.js";
import {
  AGENT_ID_PATTERN,
  STORE_KEY_PATTERN,
  type NamedStoreConfig,
} from "../config/schema.js";
import { normalizeAgentId } from "../host-compat/openclaw-sdk.js";
import { openVerifiedDatabase, runImmediateTx } from "../host-compat/sqlite.js";
import {
  ensureRegistrySchema,
  type ConversationGrant,
  type CutoverFinishResult,
  type CutoverPhase,
  type CutoverRecord,
  type RegistryStatusSnapshot,
  type StoreRecord,
} from "./schema.js";

const STORE_KEY_RE = new RegExp(STORE_KEY_PATTERN);
const AGENT_ID_RE = new RegExp(AGENT_ID_PATTERN);

/** Error raised when `registry.id` sentinel and `registry.sqlite` diverge or indicate an external wipe. */
export class RegistrySentinelError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RegistrySentinelError";
  }
}

export type SetGrantInput = {
  sessionKey: string;
  access: GrantAccess;
  grantedBy: string;
  note?: string;
};

export type BeginCutoverInput = {
  stores: Record<string, NamedStoreConfig>;
  defaultAgent?: string;
  reason?: string;
};

function assertValidStoreKey(storeKey: string): string {
  const trimmed = storeKey.trim();
  if (!STORE_KEY_RE.test(trimmed)) {
    throw new Error(`Invalid storeKey "${storeKey}".`);
  }
  return trimmed;
}

function assertValidAgentId(agentId: string): string {
  const normalized = normalizeAgentId(agentId);
  if (!AGENT_ID_RE.test(normalized)) {
    throw new Error(`Invalid agentId "${agentId}".`);
  }
  return normalized;
}

function validateStoresMap(stores: Record<string, NamedStoreConfig>): Record<string, NamedStoreConfig> {
  const seenAgents = new Map<string, string>();
  const normalized: Record<string, NamedStoreConfig> = {};
  for (const [rawKey, entry] of Object.entries(stores)) {
    const storeKey = assertValidStoreKey(rawKey);
    const agents: string[] = [];
    for (const rawAgent of entry.agents ?? []) {
      const agentId = assertValidAgentId(rawAgent);
      const prevStore = seenAgents.get(agentId);
      if (prevStore && prevStore !== storeKey) {
        throw new Error(
          `Agent "${agentId}" is assigned to multiple stores ("${prevStore}" and "${storeKey}").`,
        );
      }
      if (!prevStore) {
        seenAgents.set(agentId, storeKey);
        agents.push(agentId);
      }
    }
    normalized[storeKey] = {
      ...(entry.label !== undefined ? { label: entry.label } : {}),
      agents,
    };
  }
  return normalized;
}

function readVerifiedSentinelId(idPath: string): string | null {
  if (!existsSync(idPath)) {
    return null;
  }
  const st = lstatSync(idPath);
  if (st.isSymbolicLink() || st.nlink !== 1 || !st.isFile()) {
    throw new RegistrySentinelError(`Refusing symlinked or non-regular registry.id sentinel: ${idPath}`);
  }
  const id = readFileSync(idPath, "utf8").trim();
  if (!id) {
    throw new RegistrySentinelError(`Empty registry.id sentinel file: ${idPath}`);
  }
  return id;
}

function writeNewSentinelId(idPath: string, registryId: string): void {
  const noFollow = (constants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;
  const fd = openSync(
    idPath,
    constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | noFollow,
    0o600,
  );
  try {
    writeSync(fd, `${registryId}\n`, undefined, "utf8");
  } finally {
    closeSync(fd);
  }
}

/**
 * Synchronous Registry SQLite + `registry.id` sentinel manager running inside the Registry Worker.
 */
export class RegistryHost {
  readonly memorySagDir: string;
  readonly registryDbPath: string;
  readonly registryIdPath: string;
  readonly storesRootDir: string;
  private db: DatabaseSync | null = null;
  private dbReadonly = false;

  constructor(readonly stateDir: string) {
    this.memorySagDir = path.join(stateDir, "memory-sag");
    this.registryDbPath = path.join(this.memorySagDir, "registry.sqlite");
    this.registryIdPath = path.join(this.memorySagDir, "registry.id");
    this.storesRootDir = path.join(this.memorySagDir, "stores");
  }

  private buildStorePaths(vaultId: string): {
    storeDir: string;
    stateDbPath: string;
    vaultDir: string;
  } {
    const storeDir = path.join(this.storesRootDir, vaultId);
    return {
      storeDir,
      stateDbPath: path.join(storeDir, "state.sqlite"),
      vaultDir: path.join(storeDir, "vault"),
    };
  }

  private checkUnopenedSentinelConsistency(): "initialized" | "clean" {
    const hasId = existsSync(this.registryIdPath);
    const hasDb = existsSync(this.registryDbPath);

    if (hasId && !hasDb) {
      throw new RegistrySentinelError(
        `Registry sentinel mismatch: "${this.registryIdPath}" exists while "${this.registryDbPath}" is missing (possible external wipe).`,
      );
    }
    if (!hasId && hasDb) {
      throw new RegistrySentinelError(
        `Registry sentinel missing: "${this.registryDbPath}" exists without "${this.registryIdPath}".`,
      );
    }
    if (!hasId && !hasDb) {
      if (existsSync(this.storesRootDir) && readdirSync(this.storesRootDir).length > 0) {
        throw new RegistrySentinelError(
          `Registry sentinel missing: stores directory "${this.storesRootDir}" exists without "${this.registryIdPath}".`,
        );
      }
      return "clean";
    }
    return "initialized";
  }

  private verifyDbMatchesSentinel(db: DatabaseSync, expectedId: string): void {
    const row = db
      .prepare("SELECT value FROM registry_meta WHERE key = 'registry_id'")
      .get() as { value?: string } | undefined;
    if (!row?.value || row.value !== expectedId) {
      throw new RegistrySentinelError(
        `Registry sentinel mismatch: registry.id ("${expectedId}") does not match registry.sqlite ("${row?.value ?? "missing"}").`,
      );
    }
  }

  private openExistingDatabase(readonly: boolean): DatabaseSync | null {
    const state = this.checkUnopenedSentinelConsistency();
    if (state === "clean") {
      return null;
    }

    const sentinelId = readVerifiedSentinelId(this.registryIdPath);
    if (!sentinelId) {
      throw new RegistrySentinelError(`Missing registry.id sentinel at "${this.registryIdPath}".`);
    }

    if (this.db) {
      if (!readonly && this.dbReadonly) {
        this.db.close();
        this.db = null;
      } else {
        this.verifyDbMatchesSentinel(this.db, sentinelId);
        return this.db;
      }
    }

    const db = openVerifiedDatabase(this.registryDbPath, { readonly });
    try {
      if (!readonly) {
        ensureRegistrySchema(db);
      }
      this.verifyDbMatchesSentinel(db, sentinelId);
      this.db = db;
      this.dbReadonly = readonly;
      return db;
    } catch (err) {
      db.close();
      throw err;
    }
  }

  private openOrInitializeWritableDatabase(): DatabaseSync {
    const existing = this.openExistingDatabase(false);
    if (existing) {
      return existing;
    }

    mkdirSync(this.memorySagDir, { recursive: true });
    const registryId = randomUUID();
    writeNewSentinelId(this.registryIdPath, registryId);

    try {
      const db = openVerifiedDatabase(this.registryDbPath, { readonly: false });
      try {
        ensureRegistrySchema(db);
        const now = new Date().toISOString();
        runImmediateTx(db, () => {
          db.prepare("INSERT INTO registry_meta (key, value) VALUES ('registry_id', ?)").run(registryId);
          db.prepare("INSERT INTO registry_meta (key, value) VALUES ('generation', '0')").run();
          db.prepare("INSERT INTO registry_meta (key, value) VALUES ('created_at', ?)").run(now);
        });
        this.db = db;
        this.dbReadonly = false;
        return db;
      } catch (err) {
        db.close();
        throw err;
      }
    } catch (err) {
      try {
        unlinkSync(this.registryIdPath);
      } catch {
        /* Best-effort cleanup of half-initialized sentinel. */
      }
      throw err;
    }
  }

  private readGeneration(db: DatabaseSync): number {
    const row = db
      .prepare("SELECT value FROM registry_meta WHERE key = 'generation'")
      .get() as { value?: string } | undefined;
    const parsed = row?.value ? Number.parseInt(row.value, 10) : 0;
    return Number.isFinite(parsed) ? parsed : 0;
  }

  private readStoresFromDb(db: DatabaseSync, includeRetired = false): StoreRecord[] {
    const sql = includeRetired
      ? "SELECT store_key, vault_id, label, status, created_at, updated_at FROM stores ORDER BY store_key"
      : "SELECT store_key, vault_id, label, status, created_at, updated_at FROM stores WHERE status != 'retired' ORDER BY store_key";
    const rows = db.prepare(sql).all() as Array<{
      store_key: string;
      vault_id: string;
      label: string | null;
      status: StoreRecord["status"];
      created_at: string;
      updated_at: string;
    }>;

    const bindingRows = db
      .prepare("SELECT agent_id, store_key FROM store_agent_bindings ORDER BY agent_id")
      .all() as Array<{ agent_id: string; store_key: string }>;

    const agentsByStore = new Map<string, string[]>();
    for (const binding of bindingRows) {
      const list = agentsByStore.get(binding.store_key) ?? [];
      list.push(binding.agent_id);
      agentsByStore.set(binding.store_key, list);
    }

    return rows.map((row) => ({
      storeKey: row.store_key,
      vaultId: row.vault_id,
      ...(row.label !== null ? { label: row.label } : {}),
      status: row.status,
      ...this.buildStorePaths(row.vault_id),
      agents: agentsByStore.get(row.store_key) ?? [],
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }

  private readGrantsFromDb(db: DatabaseSync): ConversationGrant[] {
    const rows = db
      .prepare(
        "SELECT session_key, access, granted_by, note, created_at, updated_at FROM conversation_grants ORDER BY session_key",
      )
      .all() as Array<{
      session_key: string;
      access: GrantAccess;
      granted_by: string;
      note: string | null;
      created_at: string;
      updated_at: string;
    }>;

    return rows.map((row) => ({
      sessionKey: row.session_key,
      access: row.access,
      grantedBy: row.granted_by,
      ...(row.note !== null ? { note: row.note } : {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }

  private mapCutoverRow(row: {
    cutover_id: string;
    phase: CutoverPhase;
    generation: number;
    target_stores_json: string;
    retired_stores_json: string;
    reason: string | null;
    started_at: string;
    finished_at: string | null;
    error: string | null;
  }): CutoverRecord {
    return {
      cutoverId: row.cutover_id,
      phase: row.phase,
      generation: row.generation,
      targetStores: JSON.parse(row.target_stores_json) as Record<string, NamedStoreConfig>,
      retiredStoreKeys: JSON.parse(row.retired_stores_json) as string[],
      ...(row.reason !== null ? { reason: row.reason } : {}),
      startedAt: row.started_at,
      ...(row.finished_at !== null ? { finishedAt: row.finished_at } : {}),
      ...(row.error !== null ? { error: row.error } : {}),
    };
  }

  /** Inspect registry status without creating any database, sentinel, or Store directory. */
  inspectStatus(opts?: { defaultAgent?: string }): RegistryStatusSnapshot {
    const defaultAgent = assertValidAgentId(opts?.defaultAgent ?? "main");
    const db = this.openExistingDatabase(true);
    if (!db) {
      return {
        initialized: false,
        registryId: null,
        generation: 0,
        defaultAgent,
        stores: [],
        grants: [],
        activeCutover: null,
        agentBindings: {},
      };
    }

    const registryIdRow = db
      .prepare("SELECT value FROM registry_meta WHERE key = 'registry_id'")
      .get() as { value: string };
    const stores = this.readStoresFromDb(db, false);
    const grants = this.readGrantsFromDb(db);
    const activeRow = db
      .prepare(
        "SELECT cutover_id, phase, generation, target_stores_json, retired_stores_json, reason, started_at, finished_at, error FROM cutovers WHERE phase IN ('fenced', 'draining', 'applying', 'retiring') ORDER BY started_at DESC LIMIT 1",
      )
      .get() as Parameters<RegistryHost["mapCutoverRow"]>[0] | undefined;

    const agentBindings: Record<string, string> = {};
    for (const store of stores) {
      for (const agent of store.agents) {
        agentBindings[agent] = store.storeKey;
      }
    }

    return {
      initialized: true,
      registryId: registryIdRow.value,
      generation: this.readGeneration(db),
      defaultAgent,
      stores,
      grants,
      activeCutover: activeRow ? this.mapCutoverRow(activeRow) : null,
      agentBindings,
    };
  }

  /** Alias for `inspectStatus` matching Control UI & Stores snapshot shape. */
  snapshot(opts?: { defaultAgent?: string }): RegistryStatusSnapshot {
    return this.inspectStatus(opts);
  }

  /** Lazily allocate or look up a physical Store for `agentId` + `storeKey`. */
  ensureStore(
    agentIdInput: string,
    storeKeyInput: string,
    opts?: { label?: string },
  ): StoreRecord {
    const agentId = assertValidAgentId(agentIdInput);
    const storeKey = assertValidStoreKey(storeKeyInput);
    const db = this.openOrInitializeWritableDatabase();

    const record = runImmediateTx(db, () => {
      const now = new Date().toISOString();
      const existing = db
        .prepare("SELECT store_key, vault_id, label, status, created_at, updated_at FROM stores WHERE store_key = ?")
        .get(storeKey) as
        | {
            store_key: string;
            vault_id: string;
            label: string | null;
            status: StoreRecord["status"];
            created_at: string;
            updated_at: string;
          }
        | undefined;

      let vaultId: string;
      if (!existing) {
        const shortId = randomUUID().replace(/-/g, "").slice(0, 8);
        vaultId = `${storeKey}-${shortId}`;
        db.prepare(
          "INSERT INTO stores (store_key, vault_id, label, status, created_at, updated_at) VALUES (?, ?, ?, 'active', ?, ?)",
        ).run(storeKey, vaultId, opts?.label ?? null, now, now);
      } else {
        vaultId = existing.vault_id;
        if (existing.status !== "active" || (opts?.label !== undefined && opts.label !== existing.label)) {
          db.prepare("UPDATE stores SET status = 'active', label = COALESCE(?, label), updated_at = ? WHERE store_key = ?").run(
            opts?.label ?? null,
            now,
            storeKey,
          );
        }
      }

      db.prepare(
        `INSERT INTO store_agent_bindings (agent_id, store_key, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(agent_id) DO UPDATE SET store_key = excluded.store_key, updated_at = excluded.updated_at`,
      ).run(agentId, storeKey, now);

      mkdirSync(path.join(this.storesRootDir, vaultId), { recursive: true });
      return this.readStoresFromDb(db, false).find((s) => s.storeKey === storeKey)!;
    });

    return record;
  }

  /** List provisioned stores without auto-creating any store. */
  listStores(opts?: { includeRetired?: boolean }): StoreRecord[] {
    const db = this.openExistingDatabase(true);
    if (!db) {
      return [];
    }
    return this.readStoresFromDb(db, opts?.includeRetired ?? false);
  }

  /** Create or update an external conversation elevation grant. */
  setGrant(input: SetGrantInput): ConversationGrant {
    const sessionKey = input.sessionKey?.trim();
    if (!sessionKey) {
      throw new Error("Conversation grant requires a non-empty sessionKey.");
    }
    if (input.access !== "read" && input.access !== "read-write") {
      throw new Error(`Invalid grant access "${String(input.access)}".`);
    }
    const grantedBy = input.grantedBy?.trim();
    if (!grantedBy) {
      throw new Error("Conversation grant requires grantedBy.");
    }

    const db = this.openOrInitializeWritableDatabase();
    return runImmediateTx(db, () => {
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO conversation_grants (session_key, access, granted_by, note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_key) DO UPDATE SET
           access = excluded.access,
           granted_by = excluded.granted_by,
           note = excluded.note,
           updated_at = excluded.updated_at`,
      ).run(sessionKey, input.access, grantedBy, input.note ?? null, now, now);

      return this.readGrantsFromDb(db).find((g) => g.sessionKey === sessionKey)!;
    });
  }

  /** Remove an existing conversation grant by `sessionKey`. */
  removeGrant(sessionKey: string): { removed: boolean } {
    const trimmed = sessionKey?.trim();
    if (!trimmed) {
      return { removed: false };
    }
    const existing = this.openExistingDatabase(true);
    if (!existing) {
      return { removed: false };
    }
    const db = this.openOrInitializeWritableDatabase();
    return runImmediateTx(db, () => {
      const result = db
        .prepare("DELETE FROM conversation_grants WHERE session_key = ?")
        .run(trimmed);
      return { removed: Number(result.changes) > 0 };
    });
  }

  /** List all persisted conversation grants without creating any store. */
  listGrants(): ConversationGrant[] {
    const db = this.openExistingDatabase(true);
    if (!db) {
      return [];
    }
    return this.readGrantsFromDb(db);
  }

  /** Look up a single conversation grant access level by `sessionKey`. */
  grantFor(sessionKey: string): GrantAccess | undefined {
    const trimmed = sessionKey?.trim();
    if (!trimmed) {
      return undefined;
    }
    const db = this.openExistingDatabase(true);
    if (!db) {
      return undefined;
    }
    const row = db
      .prepare("SELECT access FROM conversation_grants WHERE session_key = ?")
      .get(trimmed) as { access?: GrantAccess } | undefined;
    return row?.access;
  }

  /** Begin a transactional Store cutover (`Fence -> Drain -> Apply -> RetireUnused`). */
  beginCutover(input: BeginCutoverInput): CutoverRecord {
    const normalizedStores = validateStoresMap(input.stores);
    if (input.defaultAgent) {
      assertValidAgentId(input.defaultAgent);
    }
    const db = this.openOrInitializeWritableDatabase();

    return runImmediateTx(db, () => {
      const inFlight = db
        .prepare(
          "SELECT cutover_id FROM cutovers WHERE phase IN ('fenced', 'draining', 'applying', 'retiring') LIMIT 1",
        )
        .get() as { cutover_id: string } | undefined;
      if (inFlight) {
        throw new Error(`Cutover "${inFlight.cutover_id}" is already in progress.`);
      }

      const nextGen = this.readGeneration(db) + 1;
      const cutoverId = randomUUID();
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO cutovers (cutover_id, phase, generation, target_stores_json, retired_stores_json, reason, started_at)
         VALUES (?, 'fenced', ?, ?, '[]', ?, ?)`,
      ).run(cutoverId, nextGen, JSON.stringify(normalizedStores), input.reason ?? null, now);

      const row = db
        .prepare(
          "SELECT cutover_id, phase, generation, target_stores_json, retired_stores_json, reason, started_at, finished_at, error FROM cutovers WHERE cutover_id = ?",
        )
        .get(cutoverId) as Parameters<RegistryHost["mapCutoverRow"]>[0];
      return this.mapCutoverRow(row);
    });
  }

  /** Apply an active fenced cutover and mark unused non-default stores retired. */
  finishCutover(cutoverId: string, opts?: { retireUnused?: boolean }): CutoverFinishResult {
    const db = this.openOrInitializeWritableDatabase();
    const retireUnused = opts?.retireUnused ?? true;

    return runImmediateTx(db, () => {
      const row = db
        .prepare(
          "SELECT cutover_id, phase, generation, target_stores_json, retired_stores_json, reason, started_at, finished_at, error FROM cutovers WHERE cutover_id = ?",
        )
        .get(cutoverId) as Parameters<RegistryHost["mapCutoverRow"]>[0] | undefined;

      if (!row) {
        throw new Error(`Cutover "${cutoverId}" not found.`);
      }
      if (row.phase === "completed" || row.phase === "aborted") {
        throw new Error(`Cutover "${cutoverId}" is already ${row.phase}.`);
      }

      const now = new Date().toISOString();
      db.prepare("UPDATE cutovers SET phase = 'applying' WHERE cutover_id = ?").run(cutoverId);

      const targetStores = JSON.parse(row.target_stores_json) as Record<string, NamedStoreConfig>;
      const existingStores = this.readStoresFromDb(db, false);
      const existingStoreSet = new Set(existingStores.map((s) => s.storeKey));

      // Update labels for already-provisioned stores and rebuild bindings only for provisioned stores.
      db.prepare("DELETE FROM store_agent_bindings").run();
      for (const [storeKey, cfg] of Object.entries(targetStores)) {
        if (!existingStoreSet.has(storeKey)) {
          continue;
        }
        db.prepare("UPDATE stores SET label = ?, updated_at = ? WHERE store_key = ?").run(
          cfg.label ?? null,
          now,
          storeKey,
        );
        for (const agentId of cfg.agents) {
          db.prepare(
            "INSERT INTO store_agent_bindings (agent_id, store_key, updated_at) VALUES (?, ?, ?)",
          ).run(agentId, storeKey, now);
        }
      }

      const retiredStoreKeys: string[] = [];
      if (retireUnused) {
        db.prepare("UPDATE cutovers SET phase = 'retiring' WHERE cutover_id = ?").run(cutoverId);
        for (const store of existingStores) {
          if (store.storeKey === "default") {
            continue;
          }
          if (!Object.prototype.hasOwnProperty.call(targetStores, store.storeKey)) {
            db.prepare("UPDATE stores SET status = 'retired', updated_at = ? WHERE store_key = ?").run(
              now,
              store.storeKey,
            );
            retiredStoreKeys.push(store.storeKey);
          }
        }
      }

      db.prepare(
        "INSERT INTO registry_meta (key, value) VALUES ('generation', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      ).run(String(row.generation));

      db.prepare(
        "UPDATE cutovers SET phase = 'completed', retired_stores_json = ?, finished_at = ? WHERE cutover_id = ?",
      ).run(JSON.stringify(retiredStoreKeys), now, cutoverId);

      return {
        cutoverId,
        generation: row.generation,
        retiredStoreKeys,
        stores: this.readStoresFromDb(db, false),
      };
    });
  }

  /** Abort an in-progress cutover without applying changes. */
  abortCutover(cutoverId: string, reason?: string): void {
    const db = this.openExistingDatabase(false);
    if (!db) {
      return;
    }
    runImmediateTx(db, () => {
      const now = new Date().toISOString();
      db.prepare(
        "UPDATE cutovers SET phase = 'aborted', finished_at = ?, error = COALESCE(?, error) WHERE cutover_id = ? AND phase NOT IN ('completed', 'aborted')",
      ).run(now, reason ?? null, cutoverId);
    });
  }

  /** Close the underlying SQLite connection cleanly. */
  close(): void {
    if (this.db) {
      this.db.close();
      this.db = null;
      this.dbReadonly = false;
    }
  }
}
