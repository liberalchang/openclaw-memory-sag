import { ensureDatabaseSchema, tableExists } from "../host-compat/sqlite.js";
export const REGISTRY_SCHEMA = {
    store: "registry",
    detect(db) {
        const userTables = db
            .prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'")
            .all();
        if (userTables.length === 0) {
            return 0;
        }
        if (tableExists(db, "registry_meta") && tableExists(db, "stores")) {
            return 1;
        }
        return undefined;
    },
    steps: [
        {
            version: 1,
            apply(db) {
                db.exec(`
          CREATE TABLE IF NOT EXISTS registry_meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
          ) STRICT;

          CREATE TABLE IF NOT EXISTS stores (
            store_key TEXT PRIMARY KEY,
            vault_id TEXT NOT NULL UNIQUE,
            label TEXT,
            status TEXT NOT NULL CHECK (status IN ('active', 'retiring', 'retired')),
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          ) STRICT;

          CREATE TABLE IF NOT EXISTS store_agent_bindings (
            agent_id TEXT PRIMARY KEY,
            store_key TEXT NOT NULL REFERENCES stores(store_key) ON DELETE CASCADE,
            updated_at TEXT NOT NULL
          ) STRICT;

          CREATE TABLE IF NOT EXISTS conversation_grants (
            session_key TEXT PRIMARY KEY,
            access TEXT NOT NULL CHECK (access IN ('read', 'read-write')),
            granted_by TEXT NOT NULL,
            note TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          ) STRICT;

          CREATE TABLE IF NOT EXISTS cutovers (
            cutover_id TEXT PRIMARY KEY,
            phase TEXT NOT NULL CHECK (phase IN ('fenced', 'draining', 'applying', 'retiring', 'completed', 'aborted')),
            generation INTEGER NOT NULL,
            target_stores_json TEXT NOT NULL,
            retired_stores_json TEXT NOT NULL DEFAULT '[]',
            reason TEXT,
            started_at TEXT NOT NULL,
            finished_at TEXT,
            error TEXT
          ) STRICT;

          CREATE TABLE IF NOT EXISTS maintenance_state (
            key TEXT PRIMARY KEY,
            value_json TEXT NOT NULL,
            updated_at TEXT NOT NULL
          ) STRICT;
        `);
            },
        },
    ],
};
/** Apply versioned migrations to `registry.sqlite`. */
export function ensureRegistrySchema(db) {
    ensureDatabaseSchema(db, REGISTRY_SCHEMA);
}
//# sourceMappingURL=schema.js.map