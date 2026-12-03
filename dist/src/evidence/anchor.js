import { runImmediateTx } from "../host-compat/sqlite.js";
const WORD_TOKEN_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[\p{L}\p{N}_]+/gu;
const MAX_SEED_LINES = 3;
const MIN_SEED_NON_WS_CHARS = 12;
const MAX_CANDIDATE_STARTS = 64;
const MAX_LCS_TOKENS = 2000;
const CHANGED_THRESHOLD = 0.6;
function normalizeLineText(line) {
    return line.replace(/[ \t]+$/, "");
}
function buildDocLines(text) {
    const lines = [];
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
function findLineIndex(lineStartChars, charPos) {
    let lo = 0;
    let hi = lineStartChars.length - 1;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (lineStartChars[mid] <= charPos) {
            lo = mid;
        }
        else {
            hi = mid - 1;
        }
    }
    return lo;
}
function findNearestMovedMatch(docLines, normQuote, originalStartByte) {
    if (docLines.length === 0 || !normQuote) {
        return null;
    }
    const lineStartChars = [];
    let charCursor = 0;
    for (let i = 0; i < docLines.length; i += 1) {
        lineStartChars.push(charCursor);
        charCursor += docLines[i].trimmedEnd.length + 1;
    }
    const normDocText = docLines.map((l) => l.trimmedEnd).join("\n");
    let best = null;
    let searchFrom = 0;
    while (searchFrom <= normDocText.length) {
        const idx = normDocText.indexOf(normQuote, searchFrom);
        if (idx === -1) {
            break;
        }
        const endPos = idx + normQuote.length;
        const startIdx = findLineIndex(lineStartChars, idx);
        const endIdx = findLineIndex(lineStartChars, Math.max(idx, endPos - 1));
        const startCol = idx - lineStartChars[startIdx];
        const endCol = Math.min(docLines[endIdx].raw.length, Math.max(0, endPos - lineStartChars[endIdx]));
        const startByte = docLines[startIdx].startByte +
            Buffer.byteLength(docLines[startIdx].raw.slice(0, startCol), "utf8");
        const endByte = docLines[endIdx].startByte +
            Buffer.byteLength(docLines[endIdx].raw.slice(0, endCol), "utf8");
        const dist = Math.abs(startByte - originalStartByte);
        if (!best || dist < best.dist || (dist === best.dist && startByte < best.startByte)) {
            best = {
                startLine: docLines[startIdx].lineNo,
                endLine: docLines[endIdx].lineNo,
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
function tokenizeWords(text) {
    const normalized = text.normalize("NFKC").toLowerCase();
    const out = [];
    WORD_TOKEN_RE.lastIndex = 0;
    let match;
    while ((match = WORD_TOKEN_RE.exec(normalized)) !== null) {
        out.push(match[0]);
        if (out.length >= MAX_LCS_TOKENS) {
            break;
        }
    }
    return out;
}
function lcsLength(a, b) {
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
    const [seq1, n1, seq2, n2] = trimmedA >= trimmedB
        ? [a, trimmedA, b, trimmedB]
        : [b, trimmedB, a, trimmedA];
    let prev = new Uint32Array(n2 + 1);
    let curr = new Uint32Array(n2 + 1);
    for (let i = 0; i < n1; i += 1) {
        const token1 = seq1[start + i];
        curr.fill(0);
        for (let j = 0; j < n2; j += 1) {
            curr[j + 1] =
                token1 === seq2[start + j]
                    ? prev[j] + 1
                    : Math.max(prev[j + 1], curr[j]);
        }
        const tmp = prev;
        prev = curr;
        curr = tmp;
    }
    return start + prev[n2] + (lenA - endA);
}
function collectSeedCandidateStarts(quoteLines, docLines) {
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
    const starts = new Set();
    if (seeds.length === 0) {
        return starts;
    }
    for (let dIdx = 0; dIdx < docLines.length; dIdx += 1) {
        const docTrimmed = docLines[dIdx].trimmedEnd.trim();
        if (docTrimmed.length < MIN_SEED_NON_WS_CHARS) {
            continue;
        }
        for (const seed of seeds) {
            if (docLines[dIdx].trimmedEnd === seed.text ||
                docTrimmed.includes(seed.trimmed) ||
                seed.trimmed.includes(docTrimmed)) {
                starts.add(Math.max(0, dIdx - seed.relIdx));
                if (seed.relIdx > 0) {
                    starts.add(dIdx);
                }
            }
        }
    }
    return starts;
}
function collectOverlapFallbackStarts(quoteLines, docLineTokenSets) {
    const starts = new Set();
    const quoteSets = quoteLines
        .map((line, relIdx) => ({ relIdx, tokens: new Set(tokenizeWords(line)) }))
        .filter((entry) => entry.tokens.size > 0);
    for (let dIdx = 0; dIdx < docLineTokenSets.length; dIdx += 1) {
        const dSet = docLineTokenSets[dIdx];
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
function findChangedMatch(docLines, normQuote, originalStartByte) {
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
        .sort((a, b) => Math.abs(docLines[a].startByte - originalStartByte) -
        Math.abs(docLines[b].startByte - originalStartByte) || a - b)
        .slice(0, MAX_CANDIDATE_STARTS);
    const baseLen = Math.max(1, quoteLines.length);
    const rawWindows = [
        baseLen,
        Math.ceil(1.25 * baseLen) + 1,
        Math.max(1, Math.floor(0.75 * baseLen)),
    ];
    const windowLengths = [...new Set(rawWindows.map((w) => Math.min(docLines.length, Math.max(1, w))))];
    let best;
    for (const startIdx of orderedStarts) {
        for (const w of windowLengths) {
            const endIdx = Math.min(docLines.length - 1, startIdx + w - 1);
            const actualLen = endIdx - startIdx + 1;
            const windowTokens = [];
            for (let idx = startIdx; idx <= endIdx; idx += 1) {
                for (const tok of docLineTokens[idx]) {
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
            const dist = Math.abs(docLines[startIdx].startByte - originalStartByte);
            const isBetter = !best ||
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
    const first = docLines[best.startIdx];
    const last = docLines[best.endIdx];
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
export function relocateAnchor(anchor, currentText, currentSha256, reachable) {
    if (!reachable) {
        return { state: "unverified" };
    }
    if (currentSha256 !== null &&
        anchor.sha256 &&
        currentSha256.trim().toLowerCase() === anchor.sha256.trim().toLowerCase()) {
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
function mapDbRowToAnchor(row) {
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
export async function reconcileStoreAnchors(db, resolver, filter) {
    const clauses = [];
    const args = [];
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
        .prepare(`SELECT anchor_id, partition, record_id, source_kind, source_id, path, sha256,
              start_byte, end_byte, start_line, end_line, quote, state, similarity,
              relocated_start_byte, relocated_end_byte, relocated_start_line, relocated_end_line, checked_at
       FROM evidence_anchors ${where} ORDER BY partition, record_id, anchor_id`)
        .all(...args);
    if (rawRows.length === 0) {
        return [];
    }
    const anchors = rawRows.map(mapDbRowToAnchor);
    const targetCache = new Map();
    const resolvedPairs = [];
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
    const updatedRows = [];
    runImmediateTx(db, () => {
        const stmt = db.prepare(`UPDATE evidence_anchors
       SET state = ?,
           similarity = ?,
           relocated_start_byte = ?,
           relocated_end_byte = ?,
           relocated_start_line = ?,
           relocated_end_line = ?,
           checked_at = ?,
           updated_at = ?
       WHERE anchor_id = ?`);
        for (const { anchor, relocated } of resolvedPairs) {
            const sim = relocated.similarity ?? null;
            const rStartByte = relocated.startByte ?? null;
            const rEndByte = relocated.endByte ?? null;
            const rStartLine = relocated.startLine ?? null;
            const rEndLine = relocated.endLine ?? null;
            stmt.run(relocated.state, sim, rStartByte, rEndByte, rStartLine, rEndLine, now, now, anchor.anchorId);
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
//# sourceMappingURL=anchor.js.map