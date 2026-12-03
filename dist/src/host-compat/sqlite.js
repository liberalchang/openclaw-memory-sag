import { closeSync, constants, lstatSync, openSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
const DEFAULT_BUSY_TIMEOUT_MS = 5000;
export class UnrecognizedSchemaError extends Error {
}
function assertRegularNonSymlinkFile(filePath, label) {
    const stat = lstatSync(filePath);
    if (stat.isSymbolicLink() || stat.nlink !== 1) {
        throw new Error(`Refusing symlink or hard-linked ${label}: ${filePath}`);
    }
    if (!stat.isFile()) {
        throw new Error(`Refusing non-regular ${label}: ${filePath}`);
    }
    return stat;
}
function assertCleanSiblingFiles(dbPath) {
    for (const suffix of ["-wal", "-shm", "-journal"]) {
        const sibling = `${dbPath}${suffix}`;
        try {
            assertRegularNonSymlinkFile(sibling, "SQLite sidecar file");
        }
        catch (err) {
            if (err.code !== "ENOENT") {
                throw err;
            }
        }
    }
}
/**
 * Open a verified SQLite database using `node:sqlite`, refusing symlinked or
 * hard-linked files (`nlink !== 1`) and configuring WAL + `busy_timeout = 5000`.
 */
export function openVerifiedDatabase(filePath, options) {
    const readonly = options?.readonly ?? false;
    if (filePath === ":memory:") {
        const db = new DatabaseSync(":memory:", { readOnly: readonly });
        db.exec(`PRAGMA busy_timeout = ${DEFAULT_BUSY_TIMEOUT_MS};`);
        db.exec("PRAGMA foreign_keys = ON;");
        return db;
    }
    const parentDir = path.dirname(filePath);
    const parentStat = lstatSync(parentDir);
    if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
        throw new Error(`Refusing symlinked or invalid database directory: ${parentDir}`);
    }
    let before;
    try {
        before = assertRegularNonSymlinkFile(filePath, "SQLite database");
    }
    catch (err) {
        if (err.code !== "ENOENT" || readonly) {
            throw err;
        }
        const noFollowFlag = constants.O_NOFOLLOW ?? 0;
        try {
            const fd = openSync(filePath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | noFollowFlag, 0o600);
            closeSync(fd);
        }
        catch (createErr) {
            if (createErr.code !== "EEXIST") {
                throw createErr;
            }
        }
        before = assertRegularNonSymlinkFile(filePath, "SQLite database");
    }
    assertCleanSiblingFiles(filePath);
    const db = new DatabaseSync(filePath, {
        readOnly: readonly,
        timeout: DEFAULT_BUSY_TIMEOUT_MS,
    });
    try {
        const after = assertRegularNonSymlinkFile(filePath, "SQLite database");
        if (before.dev !== after.dev || before.ino !== after.ino) {
            throw new Error(`Database file replaced concurrently during open: ${filePath}`);
        }
        db.exec(`PRAGMA busy_timeout = ${DEFAULT_BUSY_TIMEOUT_MS};`);
        db.exec("PRAGMA foreign_keys = ON;");
        if (!readonly) {
            db.exec("PRAGMA journal_mode = WAL;");
            db.exec("PRAGMA synchronous = NORMAL;");
        }
        return db;
    }
    catch (err) {
        db.close();
        throw err;
    }
}
/** Return true if a table or virtual table exists in `main` schema. */
export function tableExists(db, name) {
    const row = db
        .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type IN ('table', 'view') AND name = ?")
        .get(name);
    return row?.ok === 1;
}
/** Return true if `column` exists on `table`. */
export function tableHasColumn(db, table, column) {
    if (!/^[a-zA-Z0-9_]+$/.test(table)) {
        throw new Error(`Invalid table name: ${table}`);
    }
    const rows = db.prepare(`PRAGMA table_info("${table}")`).all();
    return rows.some((row) => row.name === column);
}
function runTx(db, mode, fn) {
    db.exec(`BEGIN ${mode}`);
    try {
        const result = fn();
        db.exec("COMMIT");
        return result;
    }
    catch (err) {
        try {
            db.exec("ROLLBACK");
        }
        catch {
            /* Connection may already have rolled back. */
        }
        throw err;
    }
}
/** Execute `fn` inside an atomic `BEGIN IMMEDIATE` transaction. */
export function runImmediateTx(db, fn) {
    return runTx(db, "IMMEDIATE", fn);
}
/** Execute `fn` inside an atomic `BEGIN DEFERRED` transaction. */
export function runDeferredTx(db, fn) {
    return runTx(db, "DEFERRED", fn);
}
function readStampedVersion(db, store) {
    if (!tableExists(db, "sag_schema")) {
        return undefined;
    }
    const row = db
        .prepare("SELECT version FROM sag_schema WHERE store = ?")
        .get(store);
    return typeof row?.version === "number" ? row.version : undefined;
}
/** Apply additive versioned schema migrations and stamp `sag_schema`. */
export function ensureDatabaseSchema(db, schema) {
    if (schema.steps.length === 0) {
        return;
    }
    const orderedSteps = [...schema.steps].sort((a, b) => a.version - b.version);
    const latest = orderedSteps.at(-1).version;
    const current = readStampedVersion(db, schema.store);
    if (current === latest) {
        return;
    }
    if (current !== undefined && current > latest) {
        throw new UnrecognizedSchemaError(`Memory SAG ${schema.store} database uses a newer schema version (${current} > ${latest}).`);
    }
    runImmediateTx(db, () => {
        const version = readStampedVersion(db, schema.store) ?? schema.detect(db);
        if (version === undefined) {
            throw new UnrecognizedSchemaError(`Not a recognized Memory SAG ${schema.store} database.`);
        }
        if (version > latest) {
            throw new UnrecognizedSchemaError(`Memory SAG ${schema.store} database uses a newer schema version (${version} > ${latest}).`);
        }
        for (const step of orderedSteps) {
            if (step.version > version) {
                step.apply(db);
            }
        }
        db.exec("CREATE TABLE IF NOT EXISTS sag_schema (store TEXT PRIMARY KEY, version INTEGER NOT NULL) STRICT");
        db.prepare("INSERT INTO sag_schema (store, version) VALUES (?, ?) ON CONFLICT(store) DO UPDATE SET version = excluded.version").run(schema.store, latest);
    });
}
//# sourceMappingURL=sqlite.js.map