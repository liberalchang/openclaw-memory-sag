import type { DatabaseSync } from "node:sqlite";
import {
  libraryExploreStoreConfig,
  queryExploreEdge,
  queryExploreExpand,
  queryExploreOverview,
  reconcileExploreGraph,
  markExploreDirty,
  type ExploreEdgeSummary,
  type ExploreExpandedGraph,
  type ExploreExpandOptions,
  type ExploreOverview,
  type ExploreOverviewOptions,
  type ExploreReconcileOptions,
  type ExploreReconcileResult,
} from "../explore/store.js";

/** Reconcile the Library-side community graph (`cluster:l:` ids). */
export function reconcileLibraryExploreGraph(
  db: DatabaseSync,
  options?: ExploreReconcileOptions,
): ExploreReconcileResult {
  return reconcileExploreGraph(db, libraryExploreStoreConfig(), options);
}

/** Read the Library community layer without building anything. */
export function queryLibraryExploreOverview(
  db: DatabaseSync,
  options?: ExploreOverviewOptions,
): ExploreOverview {
  return queryExploreOverview(db, libraryExploreStoreConfig(), options);
}

/** Expand a Library cluster or node neighbourhood. */
export function queryLibraryExploreExpand(
  db: DatabaseSync,
  options: ExploreExpandOptions,
): ExploreExpandedGraph {
  return queryExploreExpand(db, libraryExploreStoreConfig(), options);
}

/** Point-read one Library edge. */
export function queryLibraryExploreEdge(
  db: DatabaseSync,
  fromId: string,
  toId: string,
): ExploreEdgeSummary | null {
  return queryExploreEdge(db, libraryExploreStoreConfig(), fromId, toId);
}

/** O(1) dirty mark for Library index mutations. */
export function markLibraryExploreDirty(db: DatabaseSync, now?: number): void {
  markExploreDirty(db, libraryExploreStoreConfig(), now);
}

export type {
  ExploreEdgeSummary,
  ExploreExpandedGraph,
  ExploreExpandOptions,
  ExploreOverview,
  ExploreOverviewOptions,
  ExploreReconcileOptions,
  ExploreReconcileResult,
} from "../explore/store.js";
