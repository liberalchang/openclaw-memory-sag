import type { DatabaseSync } from "node:sqlite";
/** Five-state verification status for an evidence anchor. */
export type AnchorState = "intact" | "moved" | "changed" | "missing" | "unverified";
/** Persisted or candidate evidence anchor descriptor. */
export type EvidenceAnchorRow = {
    anchorId: string;
    recordId?: string;
    partition?: string;
    sourceKind: "vault" | "library";
    sourceId: string;
    path: string;
    sha256: string;
    startByte: number;
    endByte: number;
    startLine: number;
    endLine: number;
    quote: string;
    state?: AnchorState;
    similarity?: number | null;
    relocatedStartByte?: number | null;
    relocatedEndByte?: number | null;
    relocatedStartLine?: number | null;
    relocatedEndLine?: number | null;
    checkedAt?: string | null;
};
/** Output of `relocateAnchor` describing status and updated coordinates when matched. */
export type AnchorRelocationResult = {
    state: AnchorState;
    similarity?: number;
    startLine?: number;
    endLine?: number;
    startByte?: number;
    endByte?: number;
};
/** Target document snapshot resolved for anchor verification. */
export type AnchorTargetInfo = {
    reachable: boolean;
    exists: boolean;
    text: string | null;
    sha256: string | null;
};
/** Async or sync resolver returning live text/hash/reachability for an anchor source. */
export type AnchorTargetResolver = (anchor: EvidenceAnchorRow) => Promise<AnchorTargetInfo> | AnchorTargetInfo;
/**
 * Relocate an evidence citation across 5 states (`intact`, `moved`, `changed`,
 * `missing`, `unverified`) using SHA-256 parity, trailing-whitespace-normalized
 * substring matching, 3-seed-line + 50%-token fallback, and 3-window word-level LCS.
 */
export declare function relocateAnchor(anchor: EvidenceAnchorRow, currentText: string | null, currentSha256: string | null, reachable: boolean): AnchorRelocationResult;
/**
 * Reconcile `evidence_anchors` in `state.sqlite` using `resolver`.
 * Updates ONLY SQLite `evidence_anchors` rows and never mutates Vault Markdown or Git history.
 */
export declare function reconcileStoreAnchors(db: DatabaseSync, resolver: AnchorTargetResolver, filter?: {
    partition?: string;
    recordId?: string;
}): Promise<EvidenceAnchorRow[]>;
//# sourceMappingURL=anchor.d.ts.map