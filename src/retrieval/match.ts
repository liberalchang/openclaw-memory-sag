import { constants as fsConstants } from "node:fs";
import { Worker } from "node:worker_threads";
import { lstat, open, realpath } from "node:fs/promises";
import path from "node:path";
import { assertPathInsideRoot, isSecretOrIgnoredPath } from "../library/mount-guard.js";
import { decodeTextBuffer } from "../library/parser.js";

const O_NOFOLLOW_SAFE = (fsConstants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;
const MAX_MATCH_FILE_BYTES = 16 * 1024 * 1024;
const DEFAULT_MATCH_LIMIT = 200;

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

export class RegexMatchDisabledError extends Error {
  constructor() {
    super(
      "Regex match search is disabled by default. Enable search.matchRegex.enabled in the memory-sag plugin config to allow it.",
    );
    this.name = "RegexMatchDisabledError";
  }
}

export class RegexMatchTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Regex match search exceeded its ${timeoutMs} ms budget and was terminated.`);
    this.name = "RegexMatchTimeoutError";
  }
}

export class RegexMatchPatternError extends Error {
  constructor(detail: string) {
    super(detail);
    this.name = "RegexMatchPatternError";
  }
}

export type RegexLineTester = (
  source: string,
  flags: string,
  lines: readonly string[],
  timeoutMs: number,
) => Promise<number[]>;

const DEFAULT_REGEX_POLICY: RegexMatchPolicy = {
  enabled: false,
  timeoutMs: 500,
  maxPatternLength: 256,
  maxLineLength: 4096,
  maxTotalBytes: 8 * 1024 * 1024,
};

let regexPolicy: RegexMatchPolicy = { ...DEFAULT_REGEX_POLICY };

async function runRegexInWorker(
  source: string,
  flags: string,
  lines: readonly string[],
  timeoutMs: number,
): Promise<number[]> {
  return await new Promise<number[]>((resolve, reject) => {
    const worker = new Worker(new URL("./regex-worker.js", import.meta.url), {
      workerData: { source, flags, lines },
    });
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      fn();
    };
    const timer = setTimeout(() => {
      finish(() => reject(new RegexMatchTimeoutError(timeoutMs)));
    }, timeoutMs);
    worker.once("message", (msg: { ok?: boolean; matches?: number[]; error?: string }) => {
      finish(() => {
        if (msg?.ok === true && Array.isArray(msg.matches)) {
          resolve(msg.matches);
          return;
        }
        reject(new RegexMatchPatternError(msg?.error ?? "Invalid regular expression"));
      });
    });
    worker.once("error", (err) => {
      finish(() => reject(err));
    });
  });
}

let regexLineTester: RegexLineTester = runRegexInWorker;

export function configureRegexMatch(
  patch: Partial<RegexMatchPolicy> & { tester?: RegexLineTester },
): void {
  const { tester, ...limits } = patch;
  regexPolicy = {
    enabled: limits.enabled ?? DEFAULT_REGEX_POLICY.enabled,
    timeoutMs: limits.timeoutMs ?? DEFAULT_REGEX_POLICY.timeoutMs,
    maxPatternLength: limits.maxPatternLength ?? DEFAULT_REGEX_POLICY.maxPatternLength,
    maxLineLength: limits.maxLineLength ?? DEFAULT_REGEX_POLICY.maxLineLength,
    maxTotalBytes: limits.maxTotalBytes ?? DEFAULT_REGEX_POLICY.maxTotalBytes,
  };
  regexLineTester = tester ?? runRegexInWorker;
}

export function currentRegexMatchPolicy(): RegexMatchPolicy {
  return { ...regexPolicy };
}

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

type MatcherSpec = { source: string; flags: string };

function buildMatcherSpec(pattern: string, opts: MatchOptions): MatcherSpec | null {
  if (!pattern) {
    return null;
  }
  const core = opts.regex ? pattern : escapeRegExpLiteral(pattern);
  const body = opts.wholeWord
    ? `(?<![a-zA-Z0-9_])(?:${core})(?![a-zA-Z0-9_])`
    : core;
  const baseFlags = opts.ignoreCase ? "i" : "";
  // Literal patterns keep the historical unicode flag; regex mode compiles in
  // the worker and falls back to non-unicode flags exactly as before.
  return opts.regex
    ? { source: body, flags: baseFlags }
    : { source: body, flags: `${baseFlags}u` };
}

function compileLiteralMatcher(spec: MatcherSpec): RegExp {
  try {
    return new RegExp(spec.source, spec.flags);
  } catch (err) {
    throw err;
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
  const spec = buildMatcherSpec(pattern, opts);
  if (!spec || targets.length === 0) {
    return [];
  }
  const useRegex = opts.regex === true;
  if (useRegex) {
    if (!regexPolicy.enabled) {
      throw new RegexMatchDisabledError();
    }
    if (pattern.length > regexPolicy.maxPatternLength) {
      throw new RegexMatchPatternError(
        `Regex pattern exceeds the ${regexPolicy.maxPatternLength}-character limit.`,
      );
    }
  }
  const literalMatcher = useRegex ? null : compileLiteralMatcher(spec);

  const limit = Math.max(1, Math.floor(opts.limit ?? DEFAULT_MATCH_LIMIT));
  const beforeCount = Math.max(0, Math.floor(opts.beforeLines ?? opts.contextLines ?? 0));
  const afterCount = Math.max(0, Math.floor(opts.afterLines ?? opts.contextLines ?? 0));
  const hits: MatchHit[] = [];
  let scannedBytes = 0;

  const pushHit = (target: ReadableTarget, lines: readonly string[], idx: number): void => {
    hits.push({
      id: target.id,
      sourceKind: target.sourceKind,
      path: target.path,
      ...(target.relPath !== undefined ? { relPath: target.relPath } : {}),
      title: target.title,
      lineNumber: idx + 1,
      line: lines[idx]!,
      contextBefore: beforeCount > 0 ? lines.slice(Math.max(0, idx - beforeCount), idx) : [],
      contextAfter:
        afterCount > 0
          ? lines.slice(idx + 1, Math.min(lines.length, idx + 1 + afterCount))
          : [],
    });
  };

  for (const target of targets) {
    if (hits.length >= limit) {
      break;
    }
    if (useRegex && scannedBytes >= regexPolicy.maxTotalBytes) {
      break;
    }
    const text = await readAuthorizedTargetText(target);
    if (text === null) {
      continue;
    }

    const lines = text.replace(/\r\n?/g, "\n").split("\n");
    if (useRegex) {
      scannedBytes += text.length;
      const capped = lines.map((line) =>
        line.length > regexPolicy.maxLineLength ? line.slice(0, regexPolicy.maxLineLength) : line,
      );
      const matched = await regexLineTester(
        spec.source,
        spec.flags,
        capped,
        regexPolicy.timeoutMs,
      );
      for (const idx of matched) {
        if (idx < 0 || idx >= lines.length) {
          continue;
        }
        pushHit(target, lines, idx);
        if (hits.length >= limit) {
          break;
        }
      }
      continue;
    }
    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx]!;
      if (!literalMatcher!.test(line)) {
        continue;
      }
      pushHit(target, lines, idx);
      if (hits.length >= limit) {
        break;
      }
    }
  }

  return hits;
}
