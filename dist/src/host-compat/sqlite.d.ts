import { DatabaseSync } from "node:sqlite";
export type SchemaStep = {
    version: number;
    apply: (db: DatabaseSync) => void;
};
export type SchemaDefinition = {
    store: string;
    steps: readonly SchemaStep[];
    detect: (db: DatabaseSync) => number | undefined;
};
export declare class UnrecognizedSchemaError extends Error {
}
/**
 * Open a verified SQLite database using `node:sqlite`, refusing symlinked or
 * hard-linked files (`nlink !== 1`) and configuring WAL + `busy_timeout = 5000`.
 */
export declare function openVerifiedDatabase(filePath: string, options?: {
    readonly?: boolean;
}): DatabaseSync;
/** Return true if a table or virtual table exists in `main` schema. */
export declare function tableExists(db: DatabaseSync, name: string): boolean;
/** Return true if `column` exists on `table`. */
export declare function tableHasColumn(db: DatabaseSync, table: string, column: string): boolean;
/** Execute `fn` inside an atomic `BEGIN IMMEDIATE` transaction. */
export declare function runImmediateTx<T>(db: DatabaseSync, fn: () => T): T;
/** Execute `fn` inside an atomic `BEGIN DEFERRED` transaction. */
export declare function runDeferredTx<T>(db: DatabaseSync, fn: () => T): T;
/** Apply additive versioned schema migrations and stamp `sag_schema`. */
export declare function ensureDatabaseSchema(db: DatabaseSync, schema: SchemaDefinition): void;
//# sourceMappingURL=sqlite.d.ts.map