import type { DatabaseSync } from "node:sqlite";
import type { LoadedRecord } from "../vault/model.js";
import { type TimeFilter } from "./temporal-query.js";
/**
 * Rebuildable, partition-bound date rows. This function runs in a storage transaction.
 * Returns a digest that changes whenever a visible record's identity, path, type, or
 * revision changes, so pagination cursors can detect concurrent edits.
 */
export declare function reconcileChronicle(db: DatabaseSync, records: ReadonlyArray<LoadedRecord>, binding: string): string;
/** Every indexed record associated with an entity, dated or not; callers enforce eligibility. */
export declare function entityRecordIds(db: DatabaseSync, binding: string, entity: string): string[];
/** Select IDs using fixed SQL columns and bound values; callers enforce current eligibility. */
export declare function chronologicalIds(db: DatabaseSync, binding: string, input: TimeFilter & {
    entity?: string;
    order?: "asc" | "desc";
}): string[];
//# sourceMappingURL=index.d.ts.map