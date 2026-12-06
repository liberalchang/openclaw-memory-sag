import { libraryExploreStoreConfig, queryExploreEdge, queryExploreExpand, queryExploreOverview, reconcileExploreGraph, markExploreDirty, } from "../explore/store.js";
/** Reconcile the Library-side community graph (`cluster:l:` ids). */
export function reconcileLibraryExploreGraph(db, options) {
    return reconcileExploreGraph(db, libraryExploreStoreConfig(), options);
}
/** Read the Library community layer without building anything. */
export function queryLibraryExploreOverview(db, options) {
    return queryExploreOverview(db, libraryExploreStoreConfig(), options);
}
/** Expand a Library cluster or node neighbourhood. */
export function queryLibraryExploreExpand(db, options) {
    return queryExploreExpand(db, libraryExploreStoreConfig(), options);
}
/** Point-read one Library edge. */
export function queryLibraryExploreEdge(db, fromId, toId) {
    return queryExploreEdge(db, libraryExploreStoreConfig(), fromId, toId);
}
/** O(1) dirty mark for Library index mutations. */
export function markLibraryExploreDirty(db, now) {
    markExploreDirty(db, libraryExploreStoreConfig(), now);
}
//# sourceMappingURL=explore-store.js.map