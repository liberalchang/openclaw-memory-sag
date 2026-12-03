import { DEFAULT_CHUNK_CHARS, DEFAULT_OVERLAP_CHARS } from "../config/defaults.js";
const CHECKPOINT_BYTES = 4096;
const RE_SVG_BLOCK = /<svg\b[^>]*>[\s\S]*?<\/svg>/gi;
const RE_SCRIPT_BLOCK = /<script\b[^>]*>[\s\S]*?<\/script>/gi;
const RE_STYLE_BLOCK = /<style\b[^>]*>[\s\S]*?<\/style>/gi;
const RE_IMG_TAG = /<img\b([^>]*)>/gi;
const RE_ALT_ATTR = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
const RE_MD_IMAGE = /!\[([^\]]*)\]\((?:[^()\s]+|\([^()]*\))*(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;
const RE_DATA_URI = /data:(?:image|font|audio|video|application)\/[a-zA-Z0-9.+_-]+(?:;[a-zA-Z0-9.=_-]+)*;base64,[A-Za-z0-9+/=_-]+/gi;
const RE_IMAGE_URL = /https?:\/\/[^\s<>"')\]]+\.(?:png|jpe?g|gif|webp|svg|bmp|ico|avif)(?:\?[^\s<>"')\]]*)?/gi;
const RE_HTML_TAG = /<[^>]+>/g;
const RE_FENCE = /^\s*(```|~~~)/;
const RE_HEADING = /^(#{1,3})\s+(.+?)\s*#*$/;
const RE_TABLE_SEP = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/;
const RE_PAGE_MARKER = /^\[(?:Page|Slide)\s+(\d+)\]$/i;
const RE_SHEET_MARKER = /^(?:##\s*)?(?:\[)?Sheet:\s*([^\]\n]+)\]?$/i;
function isHighSurrogate(code) {
    return code >= 0xd800 && code <= 0xdbff;
}
function isLowSurrogate(code) {
    return code >= 0xdc00 && code <= 0xdfff;
}
function utf8BytesOfCodePoint(code) {
    if (code <= 0x7f)
        return 1;
    if (code <= 0x7ff)
        return 2;
    if (code <= 0xffff)
        return 3;
    return 4;
}
class CheckpointIndex {
    text;
    checkpoints;
    constructor(text) {
        this.text = text;
        this.checkpoints = [{ charOffset: 0, byteOffset: 0, line: 1, column: 1 }];
        let byteOffset = 0;
        let bytesSinceCheckpoint = 0;
        let line = 1;
        let column = 1;
        for (let i = 0; i < text.length;) {
            const code = text.charCodeAt(i);
            let charStep = 1;
            let byteStep;
            if (isHighSurrogate(code) && i + 1 < text.length && isLowSurrogate(text.charCodeAt(i + 1))) {
                charStep = 2;
                byteStep = 4;
            }
            else {
                byteStep = utf8BytesOfCodePoint(code);
            }
            if (code === 10 /* \n */) {
                line += 1;
                column = 1;
            }
            else if (code !== 13 /* \r */) {
                column += charStep;
            }
            i += charStep;
            byteOffset += byteStep;
            bytesSinceCheckpoint += byteStep;
            if (bytesSinceCheckpoint >= CHECKPOINT_BYTES) {
                this.checkpoints.push({ charOffset: i, byteOffset, line, column });
                bytesSinceCheckpoint = 0;
            }
        }
    }
    positionAt(targetCharOffset) {
        const clamped = Math.max(0, Math.min(targetCharOffset, this.text.length));
        let lo = 0;
        let hi = this.checkpoints.length - 1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (this.checkpoints[mid].charOffset <= clamped) {
                lo = mid;
            }
            else {
                hi = mid - 1;
            }
        }
        const cp = this.checkpoints[lo];
        let i = cp.charOffset;
        let byteOffset = cp.byteOffset;
        let line = cp.line;
        let column = cp.column;
        while (i < clamped) {
            const code = this.text.charCodeAt(i);
            let charStep = 1;
            let byteStep;
            if (isHighSurrogate(code) && i + 1 < clamped && isLowSurrogate(this.text.charCodeAt(i + 1))) {
                charStep = 2;
                byteStep = 4;
            }
            else {
                byteStep = utf8BytesOfCodePoint(code);
            }
            if (code === 10) {
                line += 1;
                column = 1;
            }
            else if (code !== 13) {
                column += charStep;
            }
            i += charStep;
            byteOffset += byteStep;
        }
        return { byteOffset, line, column };
    }
    spanFor(startChar, endChar, page, sheet) {
        const start = this.positionAt(startChar);
        const end = this.positionAt(Math.max(startChar, endChar));
        return {
            startByte: start.byteOffset,
            endByte: end.byteOffset,
            startLine: start.line,
            endLine: end.line,
            startColumn: start.column,
            endColumn: end.column,
            ...(page !== undefined ? { page } : {}),
            ...(sheet !== undefined ? { sheet } : {}),
        };
    }
}
function isHtmlExt(ext) {
    return ext === ".html" || ext === ".htm" || ext === ".xhtml";
}
function isMarkdownLikeExt(ext) {
    return ext === "" || ext === ".md" || ext === ".markdown" || ext === ".mdx" || ext === ".epub" || ext === ".docx";
}
function extractAltFromImgAttrs(attrs) {
    const match = RE_ALT_ATTR.exec(attrs);
    if (!match) {
        return "";
    }
    return (match[1] ?? match[2] ?? match[3] ?? "").trim();
}
/**
 * Strip embedded data URIs, `<svg>` graphics, `<script>`/`<style>` blocks, and raw image URLs
 * from text while preserving Markdown `![alt](...)` and HTML `<img alt="...">` descriptions.
 */
export function stripIndexNoiseKeepingAlt(input, ext) {
    if (!input) {
        return "";
    }
    const normalizedExt = ext.trim().toLowerCase();
    let out = input
        .replace(RE_SVG_BLOCK, "")
        .replace(RE_SCRIPT_BLOCK, "")
        .replace(RE_STYLE_BLOCK, "")
        .replace(RE_IMG_TAG, (_m, attrs) => extractAltFromImgAttrs(attrs))
        .replace(RE_MD_IMAGE, (_m, alt) => alt.trim())
        .replace(RE_DATA_URI, "")
        .replace(RE_IMAGE_URL, "");
    if (isHtmlExt(normalizedExt)) {
        out = out.replace(RE_HTML_TAG, " ").replace(/[ \t]{2,}/g, " ");
    }
    return out;
}
function splitSourceLines(text, ext) {
    const lines = [];
    let lineStart = 0;
    let lineNo = 1;
    for (let i = 0; i <= text.length; i += 1) {
        if (i === text.length || text.charCodeAt(i) === 10) {
            const endChar = i > lineStart && text.charCodeAt(i - 1) === 13 ? i - 1 : i;
            const raw = text.slice(lineStart, endChar);
            const clean = stripIndexNoiseKeepingAlt(raw, ext);
            lines.push({ raw, clean, startChar: lineStart, endChar, lineNo });
            lineStart = i + 1;
            lineNo += 1;
        }
    }
    return lines;
}
function findFrontmatterEndLine(lines, ext) {
    if (lines.length < 2) {
        return 0;
    }
    if (!isMarkdownLikeExt(ext) && lines[0].raw.trim() !== "---") {
        return 0;
    }
    if (lines[0].raw.trim() !== "---") {
        return 0;
    }
    const limit = Math.min(lines.length, 120);
    for (let i = 1; i < limit; i += 1) {
        const trimmed = lines[i].raw.trim();
        if (trimmed === "---" || trimmed === "...") {
            return i + 1;
        }
    }
    return 0;
}
function sliceUtf16Safe(value, start, end) {
    let s = Math.max(0, start);
    let e = Math.min(value.length, end);
    if (s > 0 && s < value.length && isLowSurrogate(value.charCodeAt(s)) && isHighSurrogate(value.charCodeAt(s - 1))) {
        s += 1;
    }
    if (e > s && e < value.length && isLowSurrogate(value.charCodeAt(e)) && isHighSurrogate(value.charCodeAt(e - 1))) {
        e -= 1;
    }
    return [s, Math.max(s, e)];
}
function splitOversizedText(text, baseStartChar, maxChars, overlapChars) {
    if (text.length <= maxChars) {
        return [{ text, startChar: baseStartChar, endChar: baseStartChar + text.length }];
    }
    const pieces = [];
    let cursor = 0;
    const stepMin = Math.max(1, maxChars - overlapChars);
    while (cursor < text.length) {
        const hardEnd = Math.min(text.length, cursor + maxChars);
        let end = hardEnd;
        if (hardEnd < text.length) {
            const window = text.slice(cursor, hardEnd);
            const breakCandidates = [
                window.lastIndexOf("。"),
                window.lastIndexOf("！"),
                window.lastIndexOf("？"),
                window.lastIndexOf(". "),
                window.lastIndexOf("! "),
                window.lastIndexOf("? "),
                window.lastIndexOf(" "),
            ];
            const bestBreak = Math.max(...breakCandidates);
            if (bestBreak >= Math.floor(maxChars * 0.4)) {
                end = cursor + bestBreak + 1;
            }
        }
        const [safeStart, safeEnd] = sliceUtf16Safe(text, cursor, end);
        const slice = text.slice(safeStart, safeEnd);
        if (slice.trim().length > 0) {
            pieces.push({
                text: slice,
                startChar: baseStartChar + safeStart,
                endChar: baseStartChar + safeEnd,
            });
        }
        if (safeEnd >= text.length) {
            break;
        }
        const nextCursor = Math.max(cursor + 1, safeEnd - overlapChars, cursor + Math.min(stepMin, safeEnd - cursor));
        const [adjStart] = sliceUtf16Safe(text, nextCursor, text.length);
        cursor = adjStart > cursor ? adjStart : safeEnd;
    }
    return pieces;
}
function looksLikeTableStart(lines, idx) {
    if (idx + 1 >= lines.length) {
        return false;
    }
    const header = lines[idx].clean;
    const sep = lines[idx + 1].clean;
    return header.includes("|") && RE_TABLE_SEP.test(sep);
}
/**
 * Split normalized text into structure-aware chunks respecting UTF-16 character/overlap
 * budgets, Markdown `H1..H3` heading stacks, atomic tables (repeating headers on split),
 * atomic `$$...$$` math blocks, and exact 4096-byte checkpoint `SourceSpan` coordinates.
 */
export function buildStructuredChunks(text, opts) {
    if (!text || text.trim().length === 0) {
        return [];
    }
    const ext = (opts?.ext ?? "").trim().toLowerCase();
    const chunkChars = Math.max(32, Math.floor(opts?.chunkChars ?? DEFAULT_CHUNK_CHARS));
    const rawOverlap = Math.floor(opts?.overlapChars ?? DEFAULT_OVERLAP_CHARS);
    const overlapChars = Math.max(0, Math.min(rawOverlap, Math.floor(chunkChars * 0.5)));
    const checkpoints = new CheckpointIndex(text);
    const lines = splitSourceLines(text, ext);
    const startIdx = findFrontmatterEndLine(lines, ext);
    const chunks = [];
    const headingStack = [];
    let currentPage;
    let currentSheet;
    let buffer = [];
    let bufferChars = 0;
    let inFence = false;
    let skippingTag = null;
    const currentHeading = () => headingStack.join(" / ");
    const emitChunk = (items) => {
        if (items.length === 0) {
            return;
        }
        const joined = items.map((item) => item.text).join("\n");
        if (joined.trim().length === 0) {
            return;
        }
        const first = items[0];
        const last = items[items.length - 1];
        chunks.push({
            ordinal: chunks.length,
            heading: currentHeading(),
            text: joined,
            span: checkpoints.spanFor(first.startChar, last.endChar, currentPage, currentSheet),
        });
    };
    const flushWithOverlap = (carryOverlap) => {
        if (buffer.length === 0) {
            return;
        }
        emitChunk(buffer);
        if (!carryOverlap || overlapChars <= 0) {
            buffer = [];
            bufferChars = 0;
            return;
        }
        const carried = [];
        let carriedLen = 0;
        for (let i = buffer.length - 1; i >= 0; i -= 1) {
            const item = buffer[i];
            const added = item.text.length + (carried.length > 0 ? 1 : 0);
            if (carriedLen + added > overlapChars) {
                break;
            }
            carried.unshift(item);
            carriedLen += added;
        }
        buffer = carried;
        bufferChars = carriedLen;
    };
    const appendBlock = (block, allowOverlapCarry) => {
        const added = block.text.length + (buffer.length > 0 ? 1 : 0);
        if (buffer.length > 0 && bufferChars + added > chunkChars) {
            flushWithOverlap(allowOverlapCarry);
        }
        if (block.text.length <= chunkChars) {
            buffer.push(block);
            bufferChars += block.text.length + (buffer.length > 1 ? 1 : 0);
            return;
        }
        if (buffer.length > 0) {
            flushWithOverlap(false);
        }
        const parts = splitOversizedText(block.text, block.startChar, chunkChars, overlapChars);
        for (const part of parts) {
            emitChunk([part]);
        }
    };
    for (let i = startIdx; i < lines.length; i += 1) {
        const line = lines[i];
        const rawLower = line.raw.toLowerCase();
        if (skippingTag) {
            if (rawLower.includes(`</${skippingTag}>`)) {
                skippingTag = null;
            }
            continue;
        }
        const openTagMatch = /<(svg|script|style)\b/i.exec(line.raw);
        if (openTagMatch) {
            const tagName = openTagMatch[1].toLowerCase();
            if (!rawLower.includes(`</${tagName}>`)) {
                skippingTag = tagName;
                continue;
            }
        }
        if (RE_FENCE.test(line.raw)) {
            inFence = !inFence;
            appendBlock({ text: line.clean, startChar: line.startChar, endChar: line.endChar }, true);
            continue;
        }
        if (!inFence) {
            if (ext === ".pdf" || ext === ".pptx") {
                const pageMatch = RE_PAGE_MARKER.exec(line.clean.trim());
                if (pageMatch) {
                    flushWithOverlap(false);
                    currentPage = Number(pageMatch[1]);
                    appendBlock({ text: line.clean, startChar: line.startChar, endChar: line.endChar }, false);
                    continue;
                }
            }
            if (ext === ".xlsx") {
                const sheetMatch = RE_SHEET_MARKER.exec(line.clean.trim());
                if (sheetMatch) {
                    flushWithOverlap(false);
                    currentSheet = sheetMatch[1].trim();
                    appendBlock({ text: line.clean, startChar: line.startChar, endChar: line.endChar }, false);
                    continue;
                }
            }
            if (isMarkdownLikeExt(ext)) {
                const headingMatch = RE_HEADING.exec(line.clean.trim());
                if (headingMatch) {
                    flushWithOverlap(false);
                    const level = headingMatch[1].length;
                    const title = headingMatch[2].trim();
                    headingStack.length = Math.min(headingStack.length, level - 1);
                    headingStack[level - 1] = title;
                    appendBlock({ text: line.clean, startChar: line.startChar, endChar: line.endChar }, false);
                    continue;
                }
            }
            if (looksLikeTableStart(lines, i)) {
                const headerLine = lines[i];
                const sepLine = lines[i + 1];
                const tableHeaderText = `${headerLine.clean}\n${sepLine.clean}`;
                const bodyRows = [];
                let j = i + 2;
                while (j < lines.length && lines[j].clean.includes("|") && lines[j].clean.trim().length > 0) {
                    bodyRows.push(lines[j]);
                    j += 1;
                }
                i = j - 1;
                if (bodyRows.length === 0) {
                    appendBlock({ text: tableHeaderText, startChar: headerLine.startChar, endChar: sepLine.endChar }, false);
                    continue;
                }
                let batchRows = [];
                const canPrependExisting = buffer.length > 0 &&
                    bufferChars + 1 + tableHeaderText.length + 1 + bodyRows[0].clean.length <= chunkChars;
                if (!canPrependExisting && buffer.length > 0) {
                    flushWithOverlap(false);
                }
                let prefixItems = canPrependExisting
                    ? [...buffer, { text: tableHeaderText, startChar: headerLine.startChar, endChar: sepLine.endChar }]
                    : [{ text: tableHeaderText, startChar: headerLine.startChar, endChar: sepLine.endChar }];
                let batchLen = prefixItems.reduce((sum, item, idx) => sum + item.text.length + (idx > 0 ? 1 : 0), 0);
                buffer = [];
                bufferChars = 0;
                for (const row of bodyRows) {
                    const added = 1 + row.clean.length;
                    if (batchRows.length > 0 && batchLen + added > chunkChars) {
                        emitChunk([
                            ...prefixItems,
                            ...batchRows.map((r) => ({ text: r.clean, startChar: r.startChar, endChar: r.endChar })),
                        ]);
                        prefixItems = [{ text: tableHeaderText, startChar: row.startChar, endChar: row.endChar }];
                        batchLen = tableHeaderText.length;
                        batchRows = [];
                    }
                    batchRows.push(row);
                    batchLen += added;
                }
                if (batchRows.length > 0) {
                    emitChunk([
                        ...prefixItems,
                        ...batchRows.map((r) => ({ text: r.clean, startChar: r.startChar, endChar: r.endChar })),
                    ]);
                }
                continue;
            }
            if (line.clean.trim().startsWith("$$")) {
                const trimmed = line.clean.trim();
                let mathEndIdx = i;
                if (trimmed === "$$" || !trimmed.endsWith("$$") || trimmed.length <= 2) {
                    for (let k = i + 1; k < lines.length; k += 1) {
                        mathEndIdx = k;
                        if (lines[k].clean.trim().endsWith("$$")) {
                            break;
                        }
                    }
                }
                const mathText = lines
                    .slice(i, mathEndIdx + 1)
                    .map((l) => l.clean)
                    .join("\n");
                const endLine = lines[mathEndIdx];
                i = mathEndIdx;
                appendBlock({ text: mathText, startChar: line.startChar, endChar: endLine.endChar }, false);
                continue;
            }
        }
        if (line.clean.trim().length === 0) {
            continue;
        }
        appendBlock({ text: line.clean, startChar: line.startChar, endChar: line.endChar }, true);
    }
    flushWithOverlap(false);
    return chunks;
}
//# sourceMappingURL=chunker.js.map