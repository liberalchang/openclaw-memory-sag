import { createHash } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { lstat, open, readdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { deflateSync } from "node:zlib";
import ignore from "ignore";
import {
  DEFAULT_CHUNK_CHARS,
  DEFAULT_MAX_PARSED_TEXT_BYTES,
  DEFAULT_MAX_UPLOAD_BYTES,
  DEFAULT_OVERLAP_CHARS,
  DEFAULT_PREPARE_BUDGET_BYTES,
} from "../config/defaults.js";
import type { MountedRootConfig } from "../config/schema.js";
import { buildStructuredChunks, type TextChunk } from "../text/chunker.js";
import { buildExploreSummary, tokenizeForIndex } from "../text/tokenizer.js";
import {
  assertPathInsideRoot,
  isSecretOrIgnoredPath,
  validateMountPath,
} from "./mount-guard.js";
import { parseLibraryDocument, type ParsedDocument } from "./parser.js";

const MAX_SCAN_DEPTH = 16;
const MAX_SCAN_FILES = 50_000;
const O_NOFOLLOW_SAFE = (fsConstants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;

const BINARY_SNAPSHOT_FORMATS = new Set(["pdf", "docx", "xlsx", "pptx", "epub"]);

const SKIPPED_MEDIA_OR_ARCHIVE_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".bmp",
  ".ico",
  ".avif",
  ".mp3",
  ".mp4",
  ".wav",
  ".avi",
  ".mov",
  ".mkv",
  ".zip",
  ".tar",
  ".gz",
  ".7z",
  ".rar",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".wasm",
  ".bin",
  ".db",
  ".sqlite",
  ".sqlite-wal",
  ".sqlite-shm",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".eot",
  ".pyc",
  ".class",
  ".o",
  ".a",
]);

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
  metadataOnlyUpdates: Array<{ fileId: string; sizeBytes: number; mtimeMs: number }>;
  prepared: PreparedLibraryDocument[];
};

/**
 * Memory-bounded preparation semaphore enforcing `prepareBudgetBytes` (`128 MiB` default)
 * across concurrent file reads and parsing in `LibraryStorage`.
 */
export class MemoryBudgetSemaphore {
  private readonly budgetBytes: number;
  private inUseBytes = 0;
  private waiters: Array<{ need: number; resolve: () => void }> = [];

  constructor(budgetBytes = DEFAULT_PREPARE_BUDGET_BYTES) {
    this.budgetBytes = Math.max(1024 * 1024, Math.floor(budgetBytes));
  }

  async acquire(rawCostBytes: number): Promise<() => void> {
    const need = Math.min(this.budgetBytes, Math.max(4096, Math.floor(rawCostBytes)));
    if (this.waiters.length === 0 && this.inUseBytes + need <= this.budgetBytes) {
      this.inUseBytes += need;
      return () => this.release(need);
    }

    await new Promise<void>((resolve) => {
      this.waiters.push({ need, resolve });
    });
    return () => this.release(need);
  }

  private release(amount: number): void {
    this.inUseBytes = Math.max(0, this.inUseBytes - amount);
    while (this.waiters.length > 0) {
      const next = this.waiters[0]!;
      if (this.inUseBytes + next.need > this.budgetBytes) {
        break;
      }
      this.waiters.shift();
      this.inUseBytes += next.need;
      next.resolve();
    }
  }
}

/** Return true for binary document formats stored as compressed snapshots in `library_extracted_texts`. */
export function isBinaryExtractedFormat(format: string): boolean {
  return BINARY_SNAPSHOT_FORMATS.has(format.toLowerCase());
}

/** Guess a coarse MIME media type from filename extension. */
export function inferMediaType(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  switch (ext) {
    case ".md":
    case ".markdown":
      return "text/markdown";
    case ".pdf":
      return "application/pdf";
    case ".docx":
      return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    case ".xlsx":
      return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    case ".pptx":
      return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
    case ".epub":
      return "application/epub+zip";
    case ".json":
    case ".jsonl":
      return "application/json";
    case ".html":
    case ".htm":
    case ".xhtml":
      return "text/html";
    case ".xml":
      return "application/xml";
    case ".csv":
      return "text/csv";
    default:
      return "text/plain";
  }
}

/** Parse, chunk, tokenize, and optionally compress a Library file buffer off SQLite locks. */
export async function prepareLibraryDocument(params: {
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
}): Promise<PreparedLibraryDocument> {
  const sha256 =
    params.sha256 ?? createHash("sha256").update(params.buffer).digest("hex");
  const sizeBytes = params.sizeBytes ?? params.buffer.length;
  const mtimeMs = Math.trunc(params.mtimeMs ?? Date.now());
  const mediaType = params.mediaType ?? inferMediaType(params.filename);

  const parsed = await parseLibraryDocument(params.buffer, params.filename, {
    maxParsedTextBytes: params.maxParsedTextBytes ?? DEFAULT_MAX_PARSED_TEXT_BYTES,
  });

  let preparedChunks: PreparedLibraryChunk[] = [];
  let exploreSummaryJson = "[]";
  let extractedTextZlib: Buffer | undefined;
  let extractedByteLength: number | undefined;

  if (parsed.parseStatus === "ready") {
    const ext = path.extname(params.filename).toLowerCase();
    const rawChunks = buildStructuredChunks(parsed.normalizedText, {
      ext,
      chunkChars: params.chunkChars ?? DEFAULT_CHUNK_CHARS,
      overlapChars: params.overlapChars ?? DEFAULT_OVERLAP_CHARS,
    });

    const titleTok = await tokenizeForIndex(params.filename);
    const aliasesTok = await tokenizeForIndex(params.relPath);
    for (const chunk of rawChunks) {
      preparedChunks.push({
        ordinal: chunk.ordinal,
        heading: chunk.heading,
        titleTok,
        aliasesTok,
        headingTok: await tokenizeForIndex(chunk.heading),
        bodyTok: await tokenizeForIndex(chunk.text),
        chunk,
      });
    }

    const explore = await buildExploreSummary(
      params.filename,
      rawChunks.map((c) => ({ heading: c.heading, text: c.text })),
    );
    exploreSummaryJson = JSON.stringify(explore);

    if (isBinaryExtractedFormat(parsed.format) && parsed.normalizedText.length > 0) {
      const textBuf = Buffer.from(parsed.normalizedText, "utf8");
      extractedTextZlib = deflateSync(textBuf);
      extractedByteLength = textBuf.length;
    }
  }

  return {
    fileId: params.fileId,
    origin: params.origin,
    rootId: params.rootId,
    relPath: params.relPath,
    absPath: params.absPath,
    filename: params.filename,
    mediaType,
    format: parsed.format,
    sizeBytes,
    mtimeMs,
    sha256,
    stores: [...params.stores],
    agents: [...params.agents],
    parsed,
    chunks: preparedChunks,
    exploreSummaryJson,
    ...(extractedTextZlib ? { extractedTextZlib, extractedByteLength } : {}),
    updatedMs: Date.now(),
  };
}

function buildScopedIgnoreRules(
  relDir: string,
  patterns: readonly string[],
  parentIgnore: ReturnType<typeof ignore>,
): ReturnType<typeof ignore> {
  const next = ignore().add(parentIgnore);
  const scoped: string[] = [];
  for (const rawLine of patterns) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const negated = trimmed.startsWith("!");
    const body = negated ? trimmed.slice(1) : trimmed;
    const cleanBody = body.replace(/^\/+/, "");
    if (!cleanBody) {
      continue;
    }
    const prefixed = relDir ? `${relDir}/${cleanBody}` : cleanBody;
    scoped.push(negated ? `!${prefixed}` : prefixed);
  }
  if (scoped.length > 0) {
    next.add(scoped);
  }
  return next;
}

async function loadDirectoryIgnore(
  absDir: string,
  relDir: string,
  rootRealPath: string,
  parentIgnore: ReturnType<typeof ignore>,
): Promise<ReturnType<typeof ignore>> {
  const collected: string[] = [];
  for (const name of [".gitignore", ".sagignore"]) {
    const candidate = path.join(absDir, name);
    try {
      const preStat = await lstat(candidate);
      if (preStat.isSymbolicLink() || !preStat.isFile() || preStat.size > 256 * 1024) {
        continue;
      }
      const real = await assertPathInsideRoot(rootRealPath, candidate);
      const st = await lstat(real);
      if (st.isFile() && !st.isSymbolicLink() && st.size <= 256 * 1024) {
        const content = await readFile(real, "utf8");
        collected.push(...content.split(/\r?\n/));
      }
    } catch {
      /* Ignore missing or escaping ignore files. */
    }
  }
  return collected.length > 0 ? buildScopedIgnoreRules(relDir, collected, parentIgnore) : parentIgnore;
}

async function readRegularFileWithinRoot(
  rootRealPath: string,
  targetPath: string,
  maxBytes: number,
): Promise<{ buffer: Buffer; sizeBytes: number; mtimeMs: number } | null> {
  let preStat;
  try {
    preStat = await lstat(targetPath);
  } catch {
    return null;
  }
  if (preStat.isSymbolicLink() || !preStat.isFile() || preStat.size > maxBytes) {
    return null;
  }
  const realTarget = await assertPathInsideRoot(rootRealPath, targetPath);
  const relReal = path.relative(rootRealPath, realTarget).replace(/\\/g, "/");
  if (isSecretOrIgnoredPath(relReal)) {
    return null;
  }
  const st = await lstat(realTarget);
  if (!st.isFile() || st.isSymbolicLink() || st.size > maxBytes) {
    return null;
  }
  const handle = await open(realTarget, fsConstants.O_RDONLY | O_NOFOLLOW_SAFE);
  try {
    const opened = await handle.stat();
    if (
      !opened.isFile() ||
      opened.dev !== preStat.dev ||
      opened.ino !== preStat.ino ||
      opened.size > maxBytes
    ) {
      return null;
    }
    const buffer = Buffer.alloc(opened.size);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) {
        break;
      }
      offset += bytesRead;
    }
    return {
      buffer: offset === buffer.length ? buffer : buffer.subarray(0, offset),
      sizeBytes: opened.size,
      mtimeMs: Math.trunc(opened.mtimeMs),
    };
  } finally {
    await handle.close();
  }
}

/**
 * Incrementally scan a single enabled `MountedRootConfig` in read-only mode, enforcing
 * `validateMountPath`, `assertPathInsideRoot` (no symlink escape), `.gitignore`/`.sagignore`
 * + secret denylist, and `MemoryBudgetSemaphore` preparation backpressure.
 */
export async function scanMountedRoot(params: {
  root: MountedRootConfig;
  stateDir: string;
  allowedMountBases?: string[];
  existingByRelPath: ReadonlyMap<string, ExistingScannedFileInfo>;
  semaphore: MemoryBudgetSemaphore;
  maxFileBytes?: number;
  chunkChars?: number;
  overlapChars?: number;
  maxParsedTextBytes?: number;
}): Promise<MountedRootScanOutcome> {
  const { root, existingByRelPath, semaphore } = params;
  const seenRelPaths = new Set<string>();
  const metadataOnlyUpdates: Array<{ fileId: string; sizeBytes: number; mtimeMs: number }> = [];
  const prepared: PreparedLibraryDocument[] = [];

  let rootRealPath: string;
  try {
    rootRealPath = await validateMountPath(root.path, {
      stateDir: params.stateDir,
      allowedMountBases: params.allowedMountBases,
    });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT" || code === "ENOTDIR" || code === "EACCES") {
      return {
        rootId: root.id,
        reachable: false,
        error: err instanceof Error ? err.message : String(err),
        seenRelPaths,
        metadataOnlyUpdates,
        prepared,
      };
    }
    throw err;
  }

  const maxFileBytes = params.maxFileBytes ?? DEFAULT_MAX_UPLOAD_BYTES;
  const baseIgnore = ignore();
  if (root.excludeGlobs.length > 0) {
    baseIgnore.add(root.excludeGlobs);
  }

  const visitedDirs = new Set<string>();
  const candidates: Array<{ relPath: string; absPath: string; filename: string; sizeBytes: number; mtimeMs: number }> = [];

  const walk = async (
    absDir: string,
    relDir: string,
    depth: number,
    parentIgnore: ReturnType<typeof ignore>,
  ): Promise<void> => {
    if (depth > MAX_SCAN_DEPTH || candidates.length >= MAX_SCAN_FILES) {
      return;
    }
    let realDir: string;
    try {
      realDir = await assertPathInsideRoot(rootRealPath, absDir);
    } catch {
      return;
    }
    if (visitedDirs.has(realDir)) {
      return;
    }
    visitedDirs.add(realDir);

    const activeIgnore = await loadDirectoryIgnore(realDir, relDir, rootRealPath, parentIgnore);
    let entries;
    try {
      entries = await readdir(realDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (candidates.length >= MAX_SCAN_FILES) {
        break;
      }
      const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
      const absPath = path.join(realDir, entry.name);

      if (entry.name === ".gitignore" || entry.name === ".sagignore") {
        continue;
      }
      if (isSecretOrIgnoredPath(relPath, activeIgnore)) {
        continue;
      }

      if (entry.isSymbolicLink()) {
        continue;
      }

      let preStat;
      let resolvedPath: string;
      let st;
      try {
        preStat = await lstat(absPath);
        if (preStat.isSymbolicLink()) {
          continue;
        }
        resolvedPath = await assertPathInsideRoot(rootRealPath, absPath);
        const relReal = path.relative(rootRealPath, resolvedPath).replace(/\\/g, "/");
        if (isSecretOrIgnoredPath(relReal, activeIgnore)) {
          continue;
        }
        st = await lstat(resolvedPath);
        if (st.isSymbolicLink()) {
          continue;
        }
      } catch {
        continue;
      }

      if (st.isDirectory()) {
        if (!isSecretOrIgnoredPath(`${relPath}/`, activeIgnore)) {
          await walk(resolvedPath, relPath, depth + 1, activeIgnore);
        }
        continue;
      }
      if (!st.isFile()) {
        continue;
      }

      const ext = path.extname(entry.name).toLowerCase();
      if (SKIPPED_MEDIA_OR_ARCHIVE_EXTS.has(ext) || st.size > maxFileBytes) {
        continue;
      }

      seenRelPaths.add(relPath);
      candidates.push({
        relPath,
        absPath: resolvedPath,
        filename: entry.name,
        sizeBytes: st.size,
        mtimeMs: Math.trunc(st.mtimeMs),
      });
    }
  };

  await walk(rootRealPath, "", 0, baseIgnore);

  const tasks = candidates.map(async (item) => {
    const existing = existingByRelPath.get(item.relPath);
    if (
      existing &&
      !existing.dirty &&
      existing.sizeBytes === item.sizeBytes &&
      existing.mtimeMs === item.mtimeMs
    ) {
      return;
    }

    const release = await semaphore.acquire(item.sizeBytes * 2);
    try {
      const readRes = await readRegularFileWithinRoot(
        rootRealPath,
        item.absPath,
        maxFileBytes,
      );
      if (!readRes) {
        return;
      }
      const sha256 = createHash("sha256").update(readRes.buffer).digest("hex");
      if (existing && !existing.dirty && existing.sha256 === sha256) {
        metadataOnlyUpdates.push({
          fileId: existing.fileId,
          sizeBytes: readRes.sizeBytes,
          mtimeMs: readRes.mtimeMs,
        });
        return;
      }

      const fileId =
        existing?.fileId ??
        `mnt-${createHash("sha256").update(`${root.id}:${item.relPath}`, "utf8").digest("hex").slice(0, 16)}`;

      const doc = await prepareLibraryDocument({
        fileId,
        origin: "mounted",
        rootId: root.id,
        relPath: item.relPath,
        absPath: item.absPath,
        filename: item.filename,
        buffer: readRes.buffer,
        sha256,
        sizeBytes: readRes.sizeBytes,
        mtimeMs: readRes.mtimeMs,
        stores: root.stores ?? [],
        agents: root.agents ?? [],
        chunkChars: params.chunkChars,
        overlapChars: params.overlapChars,
        maxParsedTextBytes: params.maxParsedTextBytes,
      });
      prepared.push(doc);
    } finally {
      release();
    }
  });

  await Promise.all(tasks);

  return {
    rootId: root.id,
    rootRealPath,
    reachable: true,
    seenRelPaths,
    metadataOnlyUpdates,
    prepared,
  };
}

export async function verifyRootStillReachable(rootPath: string): Promise<boolean> {
  try {
    await realpath(rootPath);
    return true;
  } catch {
    return false;
  }
}
