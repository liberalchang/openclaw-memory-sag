import { constants as fsConstants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import path from "node:path";
import { assertPathInsideRoot, isSecretOrIgnoredPath } from "../library/mount-guard.js";
import { decodeTextBuffer } from "../library/parser.js";

const O_NOFOLLOW_SAFE = (fsConstants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;
const MAX_MATCH_FILE_BYTES = 16 * 1024 * 1024;
const DEFAULT_MATCH_LIMIT = 200;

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

function escapeRegExpLiteral(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildLineMatcher(pattern: string, opts: MatchOptions): RegExp | null {
  if (!pattern) {
    return null;
  }
  const core = opts.regex ? pattern : escapeRegExpLiteral(pattern);
  const body = opts.wholeWord
    ? `(?<![a-zA-Z0-9_])(?:${core})(?![a-zA-Z0-9_])`
    : core;
  const baseFlags = opts.ignoreCase ? "i" : "";
  try {
    return new RegExp(body, `${baseFlags}u`);
  } catch (err) {
    if (!opts.regex) {
      throw err;
    }
    try {
      return new RegExp(body, baseFlags);
    } catch {
      throw err;
    }
  }
}

async function readAuthorizedTargetText(target: ReadableTarget): Promise<string | null> {
  if (!target.path || target.path.includes("\0")) {
    return null;
  }
  if (target.relPath && isSecretOrIgnoredPath(target.relPath)) {
    return null;
  }
  if (isSecretOrIgnoredPath(path.basename(target.path))) {
    return null;
  }

  let resolvedPath = target.path;
  if (target.rootPath) {
    try {
      const canonicalRoot = await realpath(target.rootPath);
      resolvedPath = await assertPathInsideRoot(canonicalRoot, target.path);
      const rel = path.relative(canonicalRoot, resolvedPath).replace(/\\/g, "/");
      if (isSecretOrIgnoredPath(rel)) {
        return null;
      }
    } catch {
      return null;
    }
  }

  try {
    const preStat = await lstat(target.path);
    if (!preStat.isFile() || preStat.isSymbolicLink() || preStat.size > MAX_MATCH_FILE_BYTES) {
      return null;
    }
    const handle = await open(resolvedPath, fsConstants.O_RDONLY | O_NOFOLLOW_SAFE);
    try {
      const st = await handle.stat();
      if (!st.isFile() || st.size > MAX_MATCH_FILE_BYTES) {
        return null;
      }
      const buf = Buffer.alloc(st.size);
      let offset = 0;
      while (offset < buf.length) {
        const { bytesRead } = await handle.read(buf, offset, buf.length - offset, offset);
        if (!bytesRead) {
          break;
        }
        offset += bytesRead;
      }
      const finalBuf = offset === buf.length ? buf : buf.subarray(0, offset);
      const decoded = decodeTextBuffer(finalBuf);
      return decoded.ok ? decoded.text : null;
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

/**
 * Perform literal or regular-expression line matching (`-i`, `-w`, `-A`, `-B`, `-C`)
 * strictly across pre-authorized readable Vault and Library files, enforcing symlink,
 * containment, and `.env`/key secret file exclusions.
 */
export async function matchLinesInAuthorizedFiles(
  targets: readonly ReadableTarget[],
  pattern: string,
  opts: MatchOptions = {},
): Promise<MatchHit[]> {
  const matcher = buildLineMatcher(pattern, opts);
  if (!matcher || targets.length === 0) {
    return [];
  }

  const limit = Math.max(1, Math.floor(opts.limit ?? DEFAULT_MATCH_LIMIT));
  const beforeCount = Math.max(0, Math.floor(opts.beforeLines ?? opts.contextLines ?? 0));
  const afterCount = Math.max(0, Math.floor(opts.afterLines ?? opts.contextLines ?? 0));
  const hits: MatchHit[] = [];

  for (const target of targets) {
    if (hits.length >= limit) {
      break;
    }
    const text = await readAuthorizedTargetText(target);
    if (text === null) {
      continue;
    }

    const lines = text.replace(/\r\n?/g, "\n").split("\n");
    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx]!;
      if (!matcher.test(line)) {
        continue;
      }
      hits.push({
        id: target.id,
        sourceKind: target.sourceKind,
        path: target.path,
        ...(target.relPath !== undefined ? { relPath: target.relPath } : {}),
        title: target.title,
        lineNumber: idx + 1,
        line,
        contextBefore: beforeCount > 0 ? lines.slice(Math.max(0, idx - beforeCount), idx) : [],
        contextAfter:
          afterCount > 0 ? lines.slice(idx + 1, Math.min(lines.length, idx + 1 + afterCount)) : [],
      });
      if (hits.length >= limit) {
        break;
      }
    }
  }

  return hits;
}
