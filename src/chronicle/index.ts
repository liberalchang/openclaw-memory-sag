import type { DatabaseSync } from "node:sqlite";
import { tableExists } from "../host-compat/sqlite.js";
import type { LoadedRecord } from "../vault/model.js";
import { digest } from "../vault/model.js";
import {
  dateInterval,
  recordDate,
  timeBounds,
  type TimeField,
  type TimeFilter,
} from "./temporal-query.js";

const fields: TimeField[] = ["occurred_at", "recorded_at", "updated_at", "due_at"];

// Redirected references change what a record is indexed under without changing its file hash.
const indexHash = (r: LoadedRecord) =>
  r.redirected ? digest(r.hash + JSON.stringify(r.redirected)) : r.hash;

/**
 * Rebuildable, partition-bound date rows. This function runs in a storage transaction.
 * Returns a digest that changes whenever a visible record's identity, path, type, or
 * revision changes, so pagination cursors can detect concurrent edits.
 */
export function reconcileChronicle(
  db: DatabaseSync,
  records: ReadonlyArray<LoadedRecord>,
  binding: string,
): string {
  const tables = ["temporal_records_v1", "temporal_dates_v1", "temporal_entities_v1"];
  const complete = tables.every((name) => tableExists(db, name));
  db.exec(
    "CREATE TABLE IF NOT EXISTS temporal_records_v1 (binding TEXT NOT NULL,id TEXT NOT NULL,hash TEXT NOT NULL,PRIMARY KEY(binding,id)) STRICT;" +
      "CREATE TABLE IF NOT EXISTS temporal_dates_v1 (binding TEXT NOT NULL,id TEXT NOT NULL,field TEXT NOT NULL,value TEXT NOT NULL,start_ms INTEGER NOT NULL,end_ms INTEGER NOT NULL,PRIMARY KEY(binding,id,field)) STRICT;" +
      "CREATE INDEX IF NOT EXISTS temporal_range_v1 ON temporal_dates_v1(binding,field,start_ms,id);" +
      "CREATE TABLE IF NOT EXISTS temporal_entities_v1 (binding TEXT NOT NULL,id TEXT NOT NULL,entity TEXT NOT NULL,PRIMARY KEY(binding,id,entity)) STRICT;" +
      "CREATE INDEX IF NOT EXISTS temporal_entity_v1 ON temporal_entities_v1(binding,entity,id);",
  );
  // A partially missing projection cannot use record hashes as proof of indexed dates.
  if (!complete) {
    for (const table of tables) {
      db.exec("DELETE FROM " + table);
    }
  }
  const wanted = new Map(records.map((r) => [r.id, r]));
  // Reconcile only changed records; removals also clear dates and associations.
  const existing = db
    .prepare("SELECT id,hash FROM temporal_records_v1 WHERE binding=?")
    .all(binding) as Array<{ id: string; hash: string }>;
  for (const row of existing) {
    const record = wanted.get(String(row.id));
    if (record && indexHash(record) === row.hash) {
      wanted.delete(record.id);
      continue;
    }
    for (const table of ["temporal_dates_v1", "temporal_entities_v1", "temporal_records_v1"]) {
      db.prepare("DELETE FROM " + table + " WHERE binding=? AND id=?").run(binding, row.id);
    }
  }
  const track = db.prepare("INSERT INTO temporal_records_v1 VALUES (?,?,?)");
  const date = db.prepare("INSERT INTO temporal_dates_v1 VALUES (?,?,?,?,?,?)");
  const entity = db.prepare(
    "INSERT INTO temporal_entities_v1 VALUES (?,?,?) ON CONFLICT(binding,id,entity) DO NOTHING",
  );
  for (const record of wanted.values()) {
    track.run(binding, record.id, indexHash(record));
    for (const field of fields) {
      const value = recordDate(record, field);
      if (value) {
        const interval = dateInterval(value);
        date.run(binding, record.id, field, value, interval.start, interval.end);
      }
    }
    const m = record.metadata;
    for (const id of [record.id, ...(m.entities ?? []), m.owner, m.from, m.to, m.source_page]) {
      if (id) {
        entity.run(binding, record.id, id);
      }
    }
  }
  // Path/type changes must also invalidate pagination even though indexed dates may be unchanged.
  return digest(
    JSON.stringify([
      binding,
      [...records]
        .map((r) => [r.id, r.path, indexHash(r), r.type, String(r.revision)])
        .sort((a, b) => a[0]!.localeCompare(b[0]!)),
    ]),
  );
}

/** Every indexed record associated with an entity, dated or not; callers enforce eligibility. */
export function entityRecordIds(db: DatabaseSync, binding: string, entity: string): string[] {
  return (
    db
      .prepare("SELECT id FROM temporal_entities_v1 WHERE binding=? AND entity=? ORDER BY id")
      .all(binding, entity) as Array<{ id: string }>
  ).map((row) => String(row.id));
}

/** Select IDs using fixed SQL columns and bound values; callers enforce current eligibility. */
export function chronologicalIds(
  db: DatabaseSync,
  binding: string,
  input: TimeFilter & { entity?: string; order?: "asc" | "desc" },
): string[] {
  const bounds = timeBounds(input);
  const values: Array<string | number> = [binding, input.timeField ?? "occurred_at"];
  const where = ["d.binding=?", "d.field=?"];
  if (bounds.start !== null) {
    where.push("d.end_ms>=?");
    values.push(bounds.start);
  }
  if (bounds.end !== null) {
    where.push("d.start_ms<=?");
    values.push(bounds.end);
  }
  if (input.entity) {
    where.push(
      "EXISTS (SELECT 1 FROM temporal_entities_v1 e WHERE e.binding=d.binding AND e.id=d.id AND e.entity=?)",
    );
    values.push(input.entity);
  }
  const direction = input.order === "asc" ? "ASC" : "DESC";
  return (
    db
      .prepare(
        "SELECT d.id FROM temporal_dates_v1 d WHERE " +
          where.join(" AND ") +
          " ORDER BY d.start_ms " +
          direction +
          ",d.id " +
          direction,
      )
      .all(...values) as Array<{ id: string }>
  ).map((row) => String(row.id));
}
