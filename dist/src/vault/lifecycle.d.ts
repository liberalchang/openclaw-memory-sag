import type { DatabaseSync } from "node:sqlite";
import { type LifecycleState, type LoadedRecord, type RecordMetadata } from "./model.js";
/** Maximum body length for Hub pages (90th-percentile link degree, >= 20 pages, >= 10 links). */
export declare const HUB_PAGE_BUDGET_CHARS = 12000;
/** Maximum body length for normal Vault pages. */
export declare const PAGE_BUDGET_CHARS = 24000;
/** Extract raw link targets (`#wiki=<target>` or markdown `href`) while ignoring code blocks and backlinks blocks. */
export declare function extractBodyLinkTargets(body: string): string[];
/** Return all page and dependency IDs authored on `metadata`. */
export declare function referenceIds(metadata: RecordMetadata): string[];
/** Validate merge chain metadata for one record, returning an error message if broken. */
export declare function mergeProblem(record: LoadedRecord, byId: Map<string, LoadedRecord[]>): string | undefined;
/** Map each valid merged page ID to the final non-merged survivor page ID. */
export declare function mergeRedirects(records: readonly LoadedRecord[]): Map<string, string>;
/** Project a record so references to merged pages point to their surviving page IDs. */
export declare function effectiveRecord(record: LoadedRecord, redirects: Map<string, string>): LoadedRecord;
/**
 * Apply fixed-point transitive dependency pruning, fixture/duplicate/withdrawn exclusion,
 * temporal validity filtering, and merge redirect resolution.
 */
export declare function computeEligibleVaultRecords(records: LoadedRecord[], withdrawn: Set<string>, historical?: boolean): LoadedRecord[];
export type Section = {
    heading: string;
    level: number;
    start: number;
    end: number;
};
/** Parse ATX Markdown headings outside fenced code blocks into contiguous section offsets. */
export declare function pageSections(body: string): Section[];
/** Resolve all target record IDs referenced by wikilinks or relative Markdown links in `source.body`. */
export declare function resolveBodyLinkIds(source: Pick<LoadedRecord, "id" | "path" | "body">, candidates: readonly LoadedRecord[], redirects: Map<string, string>): string[];
/** Build an undirected authored-link degree graph across active pages. */
export declare function buildPageLinkGraph(records: readonly LoadedRecord[]): {
    pages: Map<string, LoadedRecord>;
    neighbours: Map<string, Set<string>>;
};
/**
 * Enforce Hub (12,000 chars) and normal (24,000 chars) page body budgets with a ratchet rule
 * allowing already-oversized pages to shrink without rejection.
 */
export declare function checkPageBodyBudget(records: LoadedRecord[], targetId: string, body: string, hubPercentile?: number): {
    ok: true;
} | {
    ok: false;
    limit: number;
    actual: number;
    largestSections: Array<{
        heading: string;
        chars: number;
    }>;
};
/** Update lifecycle metadata fields in a Markdown record while preserving YAML comments/order. */
export declare function buildLifecycleRevision(previous: LoadedRecord, lifecycle: Extract<LifecycleState, "superseded" | "withdrawn" | "active">, input: {
    reason: string;
    requestId: string;
}, actor: string, replacementId?: string): LoadedRecord;
/** Compute transitive dependent records affected by withdrawing/superseding `targetId`. */
export declare function computeLifecycleImpact(records: LoadedRecord[], targetId: string): {
    items: Array<{
        id: string;
        title: string;
        kind: string;
        direct: boolean;
    }>;
    total: number;
    message: string;
};
/** Persist irreversible withdrawal tombstones and supersession guards in `state.sqlite`. */
export declare function observeWithdrawalsAndGuards(db: DatabaseSync, records: LoadedRecord[], binding: string): void;
/** A successful journalled restore may lift supersession guards; withdrawal tombstones stay. */
export declare function releaseSupersessionGuards(db: DatabaseSync, ids: readonly string[], binding: string): void;
/** Read all durable withdrawal tombstone IDs for `binding`. */
export declare function readWithdrawnIds(db: DatabaseSync, binding: string): Set<string>;
/** Apply durable lifecycle guards and withdrawal tombstones onto scanned records in memory. */
export declare function applyLifecycleGuards(db: DatabaseSync, records: LoadedRecord[], binding: string): void;
//# sourceMappingURL=lifecycle.d.ts.map