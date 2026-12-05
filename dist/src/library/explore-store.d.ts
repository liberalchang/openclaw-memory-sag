import type { DatabaseSync } from "node:sqlite";
import { type ExploreEdgeSummary, type ExploreExpandedGraph, type ExploreExpandOptions, type ExploreOverview, type ExploreOverviewOptions, type ExploreReconcileOptions, type ExploreReconcileResult } from "../explore/store.js";
/** Reconcile the Library-side community graph (`cluster:l:` ids). */
export declare function reconcileLibraryExploreGraph(db: DatabaseSync, options?: ExploreReconcileOptions): ExploreReconcileResult;
/** Read the Library community layer without building anything. */
export declare function queryLibraryExploreOverview(db: DatabaseSync, options?: ExploreOverviewOptions): ExploreOverview;
/** Expand a Library cluster or node neighbourhood. */
export declare function queryLibraryExploreExpand(db: DatabaseSync, options: ExploreExpandOptions): ExploreExpandedGraph;
/** Point-read one Library edge. */
export declare function queryLibraryExploreEdge(db: DatabaseSync, fromId: string, toId: string): ExploreEdgeSummary | null;
/** O(1) dirty mark for Library index mutations. */
export declare function markLibraryExploreDirty(db: DatabaseSync, now?: number): void;
export type { ExploreEdgeSummary, ExploreExpandedGraph, ExploreExpandOptions, ExploreOverview, ExploreOverviewOptions, ExploreReconcileOptions, ExploreReconcileResult, } from "../explore/store.js";
//# sourceMappingURL=explore-store.d.ts.map