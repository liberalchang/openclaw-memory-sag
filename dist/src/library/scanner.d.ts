import type { MountedRootConfig } from "../config/schema.js";
import { type TextChunk } from "../text/chunker.js";
import { type ParsedDocument } from "./parser.js";
export type ExistingScannedFileInfo = {
    fileId: string;
    sizeBytes: number;
    mtimeMs: number;
    sha256: string;
    dirty: boolean;
};
export type PreparedLibraryChunk = {
    ordinal: number;
    heading: string;
    titleTok: string;
    aliasesTok: string;
    headingTok: string;
    bodyTok: string;
    chunk: TextChunk;
};
export type PreparedLibraryDocument = {
    fileId: string;
    origin: "upload" | "mounted";
    rootId: string;
    relPath: string;
    absPath: string;
    filename: string;
    mediaType: string;
    format: string;
    sizeBytes: number;
    mtimeMs: number;
    sha256: string;
    stores: string[];
    agents: string[];
    parsed: ParsedDocument;
    chunks: PreparedLibraryChunk[];
    exploreSummaryJson: string;
    extractedTextZlib?: Buffer;
    extractedByteLength?: number;
    updatedMs: number;
};
export type MountedRootScanOutcome = {
    rootId: string;
    rootRealPath?: string;
    reachable: boolean;
    error?: string;
    seenRelPaths: Set<string>;
    metadataOnlyUpdates: Array<{
        fileId: string;
        sizeBytes: number;
        mtimeMs: number;
    }>;
    prepared: PreparedLibraryDocument[];
};
/**
 * Memory-bounded preparation semaphore enforcing `prepareBudgetBytes` (`128 MiB` default)
 * across concurrent file reads and parsing in `LibraryStorage`.
 */
export declare class MemoryBudgetSemaphore {
    private readonly budgetBytes;
    private inUseBytes;
    private waiters;
    constructor(budgetBytes?: number);
    acquire(rawCostBytes: number): Promise<() => void>;
    private release;
}
/** Return true for binary document formats stored as compressed snapshots in `library_extracted_texts`. */
export declare function isBinaryExtractedFormat(format: string): boolean;
/** Guess a coarse MIME media type from filename extension. */
export declare function inferMediaType(filename: string): string;
/** Parse, chunk, tokenize, and optionally compress a Library file buffer off SQLite locks. */
export declare function prepareLibraryDocument(params: {
    fileId: string;
    origin: "upload" | "mounted";
    rootId: string;
    relPath: string;
    absPath: string;
    filename: string;
    mediaType?: string;
    buffer: Buffer;
    sha256?: string;
    sizeBytes?: number;
    mtimeMs?: number;
    stores: string[];
    agents: string[];
    chunkChars?: number;
    overlapChars?: number;
    maxParsedTextBytes?: number;
}): Promise<PreparedLibraryDocument>;
/**
 * Incrementally scan a single enabled `MountedRootConfig` in read-only mode, enforcing
 * `validateMountPath`, `assertPathInsideRoot` (no symlink escape), `.gitignore`/`.sagignore`
 * + secret denylist, and `MemoryBudgetSemaphore` preparation backpressure.
 */
export declare function scanMountedRoot(params: {
    root: MountedRootConfig;
    stateDir: string;
    allowedMountBases?: string[];
    existingByRelPath: ReadonlyMap<string, ExistingScannedFileInfo>;
    semaphore: MemoryBudgetSemaphore;
    maxFileBytes?: number;
    chunkChars?: number;
    overlapChars?: number;
    maxParsedTextBytes?: number;
}): Promise<MountedRootScanOutcome>;
export declare function verifyRootStillReachable(rootPath: string): Promise<boolean>;
//# sourceMappingURL=scanner.d.ts.map