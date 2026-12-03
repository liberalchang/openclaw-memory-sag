import type { DatabaseSync } from "node:sqlite";
export type GitChange = {
    path: string;
    raw: string | null;
    fileHash?: string;
};
export type GitBatch = {
    token: string;
    changes: GitChange[];
    actor: string;
    at: string;
};
export type GitStatusSnapshot = {
    state: "idle" | "read-only" | "pending" | "unavailable" | "committed";
    pending: number;
    message: string;
};
export declare class GitUnavailable extends Error {
}
/**
 * Isolated Local Git history writer using a temporary `GIT_INDEX_FILE`, `hash-object --no-filters`,
 * and atomic `update-ref --stdin` transactions while disabling hooks, CRLF filters, GPG signing,
 * GC, and remotes.
 */
export declare class GitHistory {
    private readonly root;
    private readonly executable;
    private readonly gitDir;
    private repoVerified;
    constructor(root: string, executable?: string);
    /** Drain all pending `git_jobs` rows for `scope` in order and mark committed in `state.sqlite`. */
    static commitOutbox(vaultDir: string, db: DatabaseSync, scope: string, executable?: string): Promise<void>;
    /** Drain pending `git_jobs` rows for `scope` without holding a SQLite write lock during Git I/O. */
    commitOutbox(db: DatabaseSync, scope: string, hook?: (stage: string) => void): Promise<void>;
    private runGitCommand;
    private git;
    private ensureRepository;
    private readTreeOrIndexEntries;
    private stageBatch;
    private synchronizeWorkingIndex;
    private isWorkingIndexClean;
    private replaceWorkingIndex;
    /** Create an isolated Git commit + checkpoint ref for `batch` using a temporary index. */
    checkpoint(batch: GitBatch, hook?: (stage: string) => void): string;
}
/** Generate a deterministic checkpoint token for a scoped request. */
export declare function buildGitCheckpointToken(vaultId: string, scope: string, requestId: string): string;
//# sourceMappingURL=git-history.d.ts.map