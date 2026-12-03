export declare const ARTIFACT_MAX_BYTES = 52428800;
export type PublicationRole = "record" | "auxiliary" | "source-descriptor" | "artifact";
export type FileWriteOp = {
    path: string;
    before: string | null;
    after: string;
    backupPath?: string;
    stagePath?: string;
    role?: PublicationRole;
};
export type ConflictFileEntry = {
    path: string;
    before: string | null;
    proposed: string;
    displaced: string | null;
};
export type ConflictArtifact = {
    path: string;
    reason: string;
    before: string | null;
    proposed: string;
    displaced: string | null;
    files: ConflictFileEntry[];
};
/** Classify relative Vault paths into role-specific size budgets. */
export declare function publicationRole(relative: string): PublicationRole;
/** Flush directory metadata durably on POSIX; verify directory on Windows where dir `fsync` is unsupported. */
export declare function syncDirectorySafe(directory: string): void;
/**
 * Guarded filesystem boundary for non-overwriting 5-stage Vault publication.
 * Rejects symlinks, hardlinks (`nlink !== 1` on canonical paths), and path traversal.
 */
export declare class PublicationFiles {
    readonly root: string;
    private readonly stamp;
    constructor(root: string);
    /** Return `dev:ino` identity stamp of the Vault root directory. */
    identity(): string;
    /** Validate a relative forward-slash path inside `root` and optionally create parent dirs. */
    guard(relative: string, mkdir?: boolean): string;
    /** Read a UTF-8 file safely under link/size/identity checks; returns `null` when missing. */
    read(relative: string, allowRetainedLink?: boolean, role?: PublicationRole): string | null;
    /** Write a staging file exclusively (`O_CREAT | O_EXCL | O_WRONLY | O_NOFOLLOW`) and `fsync`. */
    exclusive(relative: string, raw: string, role?: PublicationRole): void;
    /** Recover from an interrupted crash between `linkSync` and unlinking the staging link. */
    repairStageLink(op: Pick<FileWriteOp, "path" | "after" | "stagePath">): void;
    private resolveOpPaths;
    private buildConflict;
    /**
     * Execute non-overwriting 5-stage install for a batch of file writes.
     * Pre-checks targets before any displacement and uses `linkSync` + `.knowledge-history/`.
     */
    publishBatch(ops: FileWriteOp[], options?: {
        requestId?: string;
        checkpoint?: (stage: string) => void;
    }): {
        ok: true;
    } | {
        ok: false;
        conflict: ConflictArtifact;
    };
    /** Capture file change stamps inside `scope` (`private` or `conversations/<id>`) without reading contents. */
    snapshot(scope: string, tolerateUnsafe?: boolean): string;
    /** Compute SHA-256 hex digest of a file inside `root`, or `null` if missing. */
    hash(relative: string): string | null;
}
/**
 * Publish one or more Vault file changes atomically without overwriting concurrent disk edits.
 * Uses exclusive staging (`O_CREAT | O_EXCL | O_NOFOLLOW` + `fsync`), `.knowledge-history/` backup,
 * and `linkSync` installation.
 */
export declare function publishNonOverwriting(vaultDir: string, ops: FileWriteOp[], options?: {
    requestId?: string;
    checkpoint?: (stage: string) => void;
}): Promise<{
    ok: true;
} | {
    ok: false;
    conflict: ConflictArtifact;
}>;
//# sourceMappingURL=publication-files.d.ts.map