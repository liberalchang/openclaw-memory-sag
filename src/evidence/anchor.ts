import type { DatabaseSync } from "node:sqlite";
import { runImmediateTx } from "../host-compat/sqlite.js";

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
export type AnchorTargetResolver = (
  anchor: EvidenceAnchorRow,
) => Promise<AnchorTargetInfo> | AnchorTargetInfo;

type DocLine = {
  lineNo: number;
  raw: string;
  trimmedEnd: string;
  startByte: number;
  endByte: number;
};

const WORD_TOKEN_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[\p{L}\p{N}_]+/gu;
const MAX_SEED_LINES = 3;
const MIN_SEED_NON_WS_CHARS = 12;
const MAX_CANDIDATE_STARTS = 64;
const MAX_LCS_TOKENS = 2000;
const CHANGED_THRESHOLD = 0.6;

function normalizeLineText(line: string): string {
  return line.replace(/[ \t]+$/, "");
}

function buildDocLines(text: string): DocLine[] {
  const lines: DocLine[] = [];
  let lineStart = 0;
  let byteCursor = 0;
  let lineNo = 1;

  for (let i = 0; i <= text.length; i += 1) {
    if (i === text.length || text.charCodeAt(i) === 10) {
      const hasCr = i > lineStart && text.charCodeAt(i - 1) === 13;
      const contentEnd = hasCr ? i - 1 : i;
      const raw = text.slice(lineStart, contentEnd);
      const byteLen = Buffer.byteLength(raw, "utf8");
      const endByte = byteCursor + byteLen;
      lines.push({
        lineNo,
        raw,
        trimmedEnd: normalizeLineText(raw),
        startByte: byteCursor,
        endByte,
      });
      const eolBytes = i < text.length ? (hasCr ? 2 : 1) : 0;
      byteCursor = endByte + eolBytes;
      lineStart = i + 1;
      lineNo += 1;
    }
  }
  return lines;
}

function findLineIndex(lineStartChars: readonly number[], charPos: number): number {
  let lo = 0;
  let hi = lineStartChars.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lineStartChars[mid]! <= charPos) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo;
}

function findNearestMovedMatch(
  docLines: readonly DocLine[],
  normQuote: string,
  originalStartByte: number,
): { startLine: number; endLine: number; startByte: number; endByte: number } | null {
  if (docLines.length === 0 || !normQuote) {
    return null;
  }

  const lineStartChars: number[] = [];
  let charCursor = 0;
  for (let i = 0; i < docLines.length; i += 1) {
    lineStartChars.push(charCursor);
    charCursor += docLines[i]!.trimmedEnd.length + 1;
  }
  const normDocText = docLines.map((l) => l.trimmedEnd).join("\n");

  let best: { startLine: number; endLine: number; startByte: number; endByte: number; dist: number } | null = null;
  let searchFrom = 0;

  while (searchFrom <= normDocText.length) {
    const idx = normDocText.indexOf(normQuote, searchFrom);
    if (idx === -1) {
      break;
    }
    const endPos = idx + normQuote.length;
    const startIdx = findLineIndex(lineStartChars, idx);
    const endIdx = findLineIndex(lineStartChars, Math.max(idx, endPos - 1));
    const startCol = idx - lineStartChars[startIdx]!;
    const endCol = Math.min(
      docLines[endIdx]!.raw.length,
      Math.max(0, endPos - lineStartChars[endIdx]!),
    );

    const startByte =
      docLines[startIdx]!.startByte +
      Buffer.byteLength(docLines[startIdx]!.raw.slice(0, startCol), "utf8");
    const endByte =
      docLines[endIdx]!.startByte +
      Buffer.byteLength(docLines[endIdx]!.raw.slice(0, endCol), "utf8");
    const dist = Math.abs(startByte - originalStartByte);

    if (!best || dist < best.dist || (dist === best.dist && startByte < best.startByte)) {
      best = {
        startLine: docLines[startIdx]!.lineNo,
        endLine: docLines[endIdx]!.lineNo,
        startByte,
        endByte,
        dist,
      };
    }

    searchFrom = idx + 1;
  }

  if (!best) {
    return null;
  }
  return {
    startLine: best.startLine,
    endLine: best.endLine,
    startByte: best.startByte,
    endByte: best.endByte,
  };
}

function tokenizeWords(text: string): string[] {
  const normalized = text.normalize("NFKC").toLowerCase();
  const out: string[] = [];
  WORD_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = WORD_TOKEN_RE.exec(normalized)) !== null) {
    out.push(match[0]);
    if (out.length >= MAX_LCS_TOKENS) {
      break;
    }
  }
  return out;
}

function lcsLength(a: readonly string[], b: readonly string[]): number {
  const lenA = Math.min(a.length, MAX_LCS_TOKENS);
  const lenB = Math.min(b.length, MAX_LCS_TOKENS);
  if (lenA === 0 || lenB === 0) {
    return 0;
  }

  let start = 0;
  while (start < lenA && start < lenB && a[start] === b[start]) {
    start += 1;
  }
  let endA = lenA;
  let endB = lenB;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }

  const trimmedA = endA - start;
  const trimmedB = endB - start;
  if (trimmedA === 0 || trimmedB === 0) {
    return start + (lenA - endA);
  }

  // Keep inner DP row sized to the shorter sequence for minimal memory footprint.
  const [seq1, n1, seq2, n2] =
    trimmedA >= trimmedB
      ? [a, trimmedA, b, trimmedB]
      : [b, trimmedB, a, trimmedA];

  let prev = new Uint32Array(n2 + 1);
  let curr = new Uint32Array(n2 + 1);

  for (let i = 0; i < n1; i += 1) {
    const token1 = seq1[start + i]!;
    curr.fill(0);
    for (let j = 0; j < n2; j += 1) {
      curr[j + 1] =
        token1 === seq2[start + j]
          ? prev[j]! + 1
          : Math.max(prev[j + 1]!, curr[j]!);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  return start + prev[n2]! + (lenA - endA);
}

function collectSeedCandidateStarts(
  quoteLines: readonly string[],
  docLines: readonly DocLine[],
): Set<number> {
  const seeds = quoteLines
    .map((line, relIdx) => ({
      relIdx,
      text: line,
      trimmed: line.trim(),
      nonWsLen: line.replace(/\s+/g, "").length,
    }))
    .filter((entry) => entry.nonWsLen >= MIN_SEED_NON_WS_CHARS)
    .sort((a, b) => b.nonWsLen - a.nonWsLen || a.relIdx - b.relIdx)
    .slice(0, MAX_SEED_LINES);

  const starts = new Set<number>();
  if (seeds.length === 0) {
    return starts;
  }

  for (let dIdx = 0; dIdx < docLines.length; dIdx += 1) {
    const docTrimmed = docLines[dIdx]!.trimmedEnd.trim();
    if (docTrimmed.length < MIN_SEED_NON_WS_CHARS) {
      continue;
    }
    for (const seed of seeds) {
      if (
        docLines[dIdx]!.trimmedEnd === seed.text ||
        docTrimmed.includes(seed.trimmed) ||
        seed.trimmed.includes(docTrimmed)
      ) {
        starts.add(Math.max(0, dIdx - seed.relIdx));
        if (seed.relIdx > 0) {
          starts.add(dIdx);
        }
      }
    }
  }
  return starts;
}

function collectOverlapFallbackStarts(
  quoteLines: readonly string[],
  docLineTokenSets: ReadonlyArray<Set<string>>,
): Set<number> {
  const starts = new Set<number>();
  const quoteSets = quoteLines
    .map((line, relIdx) => ({ relIdx, tokens: new Set(tokenizeWords(line)) }))
    .filter((entry) => entry.tokens.size > 0);

  for (let dIdx = 0; dIdx < docLineTokenSets.length; dIdx += 1) {
    const dSet = docLineTokenSets[dIdx]!;
    if (dSet.size === 0) {
      continue;
    }
    for (const q of quoteSets) {
      let overlap = 0;
      for (const tok of q.tokens) {
        if (dSet.has(tok)) {
          overlap += 1;
        }
      }
      if (overlap === 0) {
        continue;
      }
      const dice = (2 * overlap) / (q.tokens.size + dSet.size);
      const recall = overlap / q.tokens.size;
      if (dice >= 0.5 || (recall >= 0.5 && dSet.size <= q.tokens.size * 3)) {
        starts.add(Math.max(0, dIdx - q.relIdx));
        if (q.relIdx > 0) {
          starts.add(dIdx);
        }
      }
    }
  }
  return starts;
}

function findChangedMatch(
  docLines: readonly DocLine[],
  normQuote: string,
  originalStartByte: number,
): AnchorRelocationResult {
  const quoteTokens = tokenizeWords(normQuote);
  if (quoteTokens.length === 0 || docLines.length === 0) {
    return { state: "missing" };
  }

  const quoteLines = normQuote.split("\n");
  let starts = collectSeedCandidateStarts(quoteLines, docLines);
  const docLineTokens = docLines.map((line) => tokenizeWords(line.raw));

  if (starts.size === 0) {
    const docSets = docLineTokens.map((tokens) => new Set(tokens));
    starts = collectOverlapFallbackStarts(quoteLines, docSets);
  }
  if (starts.size === 0) {
    return { state: "missing" };
  }

  const orderedStarts = [...starts]
    .sort(
      (a, b) =>
        Math.abs(docLines[a]!.startByte - originalStartByte) -
          Math.abs(docLines[b]!.startByte - originalStartByte) || a - b,
    )
    .slice(0, MAX_CANDIDATE_STARTS);

  const baseLen = Math.max(1, quoteLines.length);
  const rawWindows = [
    baseLen,
    Math.ceil(1.25 * baseLen) + 1,
    Math.max(1, Math.floor(0.75 * baseLen)),
  ];
  const windowLengths = [...new Set(rawWindows.map((w) => Math.min(docLines.length, Math.max(1, w))))];

  let best:
    | {
        similarity: number;
        windowDiff: number;
        dist: number;
        startIdx: number;
        endIdx: number;
      }
    | undefined;

  for (const startIdx of orderedStarts) {
    for (const w of windowLengths) {
      const endIdx = Math.min(docLines.length - 1, startIdx + w - 1);
      const actualLen = endIdx - startIdx + 1;
      const windowTokens: string[] = [];
      for (let idx = startIdx; idx <= endIdx; idx += 1) {
        for (const tok of docLineTokens[idx]!) {
          windowTokens.push(tok);
          if (windowTokens.length >= MAX_LCS_TOKENS) {
            break;
          }
        }
        if (windowTokens.length >= MAX_LCS_TOKENS) {
          break;
        }
      }
      if (windowTokens.length === 0) {
        continue;
      }

      const lcs = lcsLength(quoteTokens, windowTokens);
      const similarity = (2 * lcs) / (quoteTokens.length + windowTokens.length);
      const windowDiff = Math.abs(actualLen - baseLen);
      const dist = Math.abs(docLines[startIdx]!.startByte - originalStartByte);

      const isBetter =
        !best ||
        similarity > best.similarity + 1e-12 ||
        (Math.abs(similarity - best.similarity) <= 1e-12 &&
          (windowDiff < best.windowDiff ||
            (windowDiff === best.windowDiff && dist < best.dist)));

      if (isBetter) {
        best = { similarity, windowDiff, dist, startIdx, endIdx };
      }
    }
  }

  if (!best || best.similarity < CHANGED_THRESHOLD) {
    return { state: "missing" };
  }

  const first = docLines[best.startIdx]!;
  const last = docLines[best.endIdx]!;
  return {
    state: "changed",
    similarity: best.similarity,
    startLine: first.lineNo,
    endLine: last.lineNo,
    startByte: first.startByte,
    endByte: last.endByte,
  };
}

/**
 * Relocate an evidence citation across 5 states (`intact`, `moved`, `changed`,
 * `missing`, `unverified`) using SHA-256 parity, trailing-whitespace-normalized
 * substring matching, 3-seed-line + 50%-token fallback, and 3-window word-level LCS.
 */
export function relocateAnchor(
  anchor: EvidenceAnchorRow,
  currentText: string | null,
  currentSha256: string | null,
  reachable: boolean,
): AnchorRelocationResult {
  if (!reachable) {
    return { state: "unverified" };
  }

  if (
    currentSha256 !== null &&
    anchor.sha256 &&
    currentSha256.trim().toLowerCase() === anchor.sha256.trim().toLowerCase()
  ) {
    return {
      state: "intact",
      similarity: 1,
      startLine: anchor.startLine,
      endLine: anchor.endLine,
      startByte: anchor.startByte,
      endByte: anchor.endByte,
    };
  }

  if (currentText === null) {
    return currentSha256 === null ? { state: "missing" } : { state: "unverified" };
  }

  const normQuote = anchor.quote
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map(normalizeLineText)
    .join("\n");

  if (!normQuote.trim()) {
    return { state: "missing" };
  }

  const docLines = buildDocLines(currentText);
  const moved = findNearestMovedMatch(docLines, normQuote, anchor.startByte);
  if (moved) {
    return {
      state: "moved",
      similarity: 1,
      startLine: moved.startLine,
      endLine: moved.endLine,
      startByte: moved.startByte,
      endByte: moved.endByte,
    };
  }

  return findChangedMatch(docLines, normQuote, anchor.startByte);
}

type RawAnchorDbRow = {
  anchor_id: string;
  partition: string;
  record_id: string;
  source_kind: "vault" | "library";
  source_id: string;
  path: string;
  sha256: string;
  start_byte: number;
  end_byte: number;
  start_line: number;
  end_line: number;
  quote: string;
  state: AnchorState;
  similarity: number | null;
  relocated_start_byte: number | null;
  relocated_end_byte: number | null;
  relocated_start_line: number | null;
  relocated_end_line: number | null;
  checked_at: string | null;
};

function mapDbRowToAnchor(row: RawAnchorDbRow): EvidenceAnchorRow {
  return {
    anchorId: row.anchor_id,
    partition: row.partition,
    recordId: row.record_id,
    sourceKind: row.source_kind,
    sourceId: row.source_id,
    path: row.path,
    sha256: row.sha256,
    startByte: row.start_byte,
    endByte: row.end_byte,
    startLine: row.start_line,
    endLine: row.end_line,
    quote: row.quote,
    state: row.state,
    similarity: row.similarity,
    relocatedStartByte: row.relocated_start_byte,
    relocatedEndByte: row.relocated_end_byte,
    relocatedStartLine: row.relocated_start_line,
    relocatedEndLine: row.relocated_end_line,
    checkedAt: row.checked_at,
  };
}

/**
 * Reconcile `evidence_anchors` in `state.sqlite` using `resolver`.
 * Updates ONLY SQLite `evidence_anchors` rows and never mutates Vault Markdown or Git history.
 */
export async function reconcileStoreAnchors(
  db: DatabaseSync,
  resolver: AnchorTargetResolver,
  filter?: { partition?: string; recordId?: string },
): Promise<EvidenceAnchorRow[]> {
  const clauses: string[] = [];
  const args: string[] = [];
  if (filter?.partition) {
    clauses.push("partition = ?");
    args.push(filter.partition);
  }
  if (filter?.recordId) {
    clauses.push("record_id = ?");
    args.push(filter.recordId);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const rawRows = db
    .prepare(
      `SELECT anchor_id, partition, record_id, source_kind, source_id, path, sha256,
              start_byte, end_byte, start_line, end_line, quote, state, similarity,
              relocated_start_byte, relocated_end_byte, relocated_start_line, relocated_end_line, checked_at
       FROM evidence_anchors ${where} ORDER BY partition, record_id, anchor_id`,
    )
    .all(...args) as RawAnchorDbRow[];

  if (rawRows.length === 0) {
    return [];
  }

  const anchors = rawRows.map(mapDbRowToAnchor);
  const targetCache = new Map<string, AnchorTargetInfo>();
  const resolvedPairs: Array<{ anchor: EvidenceAnchorRow; relocated: AnchorRelocationResult }> = [];

  for (const anchor of anchors) {
    const cacheKey = `${anchor.partition ?? ""}|${anchor.sourceKind}|${anchor.sourceId}|${anchor.path}`;
    let target = targetCache.get(cacheKey);
    if (!target) {
      target = await resolver(anchor);
      targetCache.set(cacheKey, target);
    }
    const text = target.reachable && target.exists ? target.text : null;
    const sha = target.reachable && target.exists ? target.sha256 : null;
    const relocated = relocateAnchor(anchor, text, sha, target.reachable);
    resolvedPairs.push({ anchor, relocated });
  }

  const now = new Date().toISOString();
  const updatedRows: EvidenceAnchorRow[] = [];

  runImmediateTx(db, () => {
    const stmt = db.prepare(
      `UPDATE evidence_anchors
       SET state = ?,
           similarity = ?,
           relocated_start_byte = ?,
           relocated_end_byte = ?,
           relocated_start_line = ?,
           relocated_end_line = ?,
           checked_at = ?,
           updated_at = ?
       WHERE anchor_id = ?`,
    );

    for (const { anchor, relocated } of resolvedPairs) {
      const sim = relocated.similarity ?? null;
      const rStartByte = relocated.startByte ?? null;
      const rEndByte = relocated.endByte ?? null;
      const rStartLine = relocated.startLine ?? null;
      const rEndLine = relocated.endLine ?? null;
      stmt.run(
        relocated.state,
        sim,
        rStartByte,
        rEndByte,
        rStartLine,
        rEndLine,
        now,
        now,
        anchor.anchorId,
      );
      updatedRows.push({
        ...anchor,
        state: relocated.state,
        similarity: sim,
        relocatedStartByte: rStartByte,
        relocatedEndByte: rEndByte,
        relocatedStartLine: rStartLine,
        relocatedEndLine: rEndLine,
        checkedAt: now,
      });
    }
  });

  return updatedRows;
}
