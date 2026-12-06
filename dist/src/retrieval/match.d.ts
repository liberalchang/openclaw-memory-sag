/**
 * Regex search is caller-supplied pattern against caller-supplied text, so a
 * pathological pattern can pin the gateway event loop (CWE-1333). Policy keeps
 * it off by default and, when enabled, runs matching in a terminable worker
 * under hard limits. Literal search never enters this path.
 */
export type RegexMatchPolicy = {
    enabled: boolean;
    timeoutMs: number;
    maxPatternLength: number;
    maxLineLength: number;
    maxTotalBytes: number;
};
export declare class RegexMatchDisabledError extends Error {
    constructor();
}
export declare class RegexMatchTimeoutError extends Error {
    constructor(timeoutMs: number);
}
export declare class RegexMatchPatternError extends Error {
    constructor(detail: string);
}
export type RegexLineTester = (source: string, flags: string, lines: readonly string[], timeoutMs: number) => Promise<number[]>;
export declare function configureRegexMatch(patch: Partial<RegexMatchPolicy> & {
    tester?: RegexLineTester;
}): void;
export declare function currentRegexMatchPolicy(): RegexMatchPolicy;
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