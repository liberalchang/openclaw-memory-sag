export type ReadableTarget = {
    id: string;
    sourceKind: "vault" | "library";
    path: string;
    relPath?: string;
    rootPath?: string;
    title: string;
};
export type MatchOptions = {
    regex?: boolean;
    ignoreCase?: boolean;
    wholeWord?: boolean;
    beforeLines?: number;
    afterLines?: number;
    contextLines?: number;
    limit?: number;
};
export type MatchHit = {
    id: string;
    sourceKind: "vault" | "library";
    path: string;
    relPath?: string;
    title: string;
    lineNumber: number;
    line: string;
    contextBefore: string[];
    contextAfter: string[];
};
/**
 * Perform literal or regular-expression line matching (`-i`, `-w`, `-A`, `-B`, `-C`)
 * strictly across pre-authorized readable Vault and Library files, enforcing symlink,
 * containment, and `.env`/key secret file exclusions.
 */
export declare function matchLinesInAuthorizedFiles(targets: readonly ReadableTarget[], pattern: string, opts?: MatchOptions): Promise<MatchHit[]>;
//# sourceMappingURL=match.d.ts.map