import path from "node:path";
import { XMLParser } from "fast-xml-parser";
import { unzipSync } from "fflate";
import { DEFAULT_MAX_PARSED_TEXT_BYTES } from "../config/defaults.js";
/** XLSX structural limits: Excel's own grid (A–XFD, 1–1048576) plus a cell budget. */
const MAX_XLSX_COLUMNS = 16384;
const MAX_XLSX_ROWS = 1_048_576;
const MAX_XLSX_CELLS = 200_000;
/** XLSX render limits: sparse rows expand only to their own width, and output stays bounded. */
const MAX_XLSX_RENDER_COLUMNS = 256;
const MAX_XLSX_RENDER_CELLS = 200_000;
const MAX_XLSX_RENDER_CHARS = 8 * 1024 * 1024;
const KNOWN_BINARY_EXTS = new Set([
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
    ".doc",
    ".xls",
    ".ppt",
]);
const TEXT_FORMAT_BY_EXT = {
    ".md": "markdown",
    ".markdown": "markdown",
    ".mdx": "markdown",
    ".html": "html",
    ".htm": "html",
    ".xhtml": "html",
    ".xml": "xml",
    ".svg": "xml",
    ".json": "json",
    ".jsonl": "json",
    ".yaml": "yaml",
    ".yml": "yaml",
    ".csv": "csv",
    ".tsv": "csv",
};
const RE_XML_CHARSET = /<\?xml[^>]+encoding=["']([a-zA-Z0-9._-]+)["']/i;
const RE_META_CHARSET = /<meta[^>]+charset\s*=\s*["']?([a-zA-Z0-9._-]+)/i;
const RE_CODING_CHARSET = /coding[:=]\s*([a-zA-Z0-9._-]+)/i;
const RE_CJK_CHAR = /[\u4e00-\u9fff]/;
function createXmlParser() {
    // fast-xml-parser@5.12.1 reads `processEntities.appliesTo` in OptionsBuilder.js
    // ("external" limits expansion counting to DOCTYPE/external entities so >1,000
    // standard XML/HTML/numeric entities decode cleanly), though `fxp.d.ts` omits it.
    const processEntities = {
        enabled: true,
        maxEntityCount: 64,
        maxTotalExpansions: 1000,
        maxExpandedLength: 200_000,
        appliesTo: "external",
    };
    return new XMLParser({
        preserveOrder: true,
        ignoreAttributes: false,
        attributeNamePrefix: "@_",
        trimValues: false,
        parseTagValue: false,
        htmlEntities: true,
        processEntities,
    });
}
function getNodeTag(node) {
    for (const key of Object.keys(node)) {
        if (key !== ":@" && key !== "#text") {
            return key;
        }
    }
    return undefined;
}
function getChildren(node, tag) {
    const val = node[tag];
    return Array.isArray(val) ? val : [];
}
function getAttr(node, name) {
    return node[":@"]?.[`@_${name}`];
}
function collectPlainText(nodes) {
    let out = "";
    for (const node of nodes) {
        if (typeof node["#text"] === "string") {
            out += node["#text"];
            continue;
        }
        const tag = getNodeTag(node);
        if (!tag) {
            continue;
        }
        out += collectPlainText(getChildren(node, tag));
    }
    return out;
}
function findFirstDescendant(nodes, targetTag) {
    for (const node of nodes) {
        const tag = getNodeTag(node);
        if (!tag) {
            continue;
        }
        if (tag === targetTag) {
            return node;
        }
        const found = findFirstDescendant(getChildren(node, tag), targetTag);
        if (found) {
            return found;
        }
    }
    return undefined;
}
function findAllDescendants(nodes, targetTag, acc = []) {
    for (const node of nodes) {
        const tag = getNodeTag(node);
        if (!tag) {
            continue;
        }
        if (tag === targetTag) {
            acc.push(node);
        }
        else {
            findAllDescendants(getChildren(node, tag), targetTag, acc);
        }
    }
    return acc;
}
function sanitizeTableCell(cell) {
    return cell.replace(/\s*\n\s*/g, " ").replace(/\|/g, "\\|").trim();
}
function formatPipeTable(rows) {
    const cleanRows = rows
        .map((r) => r.map((cell) => sanitizeTableCell(cell)))
        .filter((r) => r.some((cell) => cell.length > 0));
    if (cleanRows.length === 0) {
        return [];
    }
    const width = cleanRows.reduce((max, r) => Math.max(max, r.length), 0);
    const padRow = (row) => {
        const padded = Array.from({ length: width }, (_, i) => row[i] ?? "");
        return `| ${padded.join(" | ")} |`;
    };
    const header = padRow(cleanRows[0]);
    const sep = `| ${Array.from({ length: width }, () => "---").join(" | ")} |`;
    return [header, sep, ...cleanRows.slice(1).map(padRow)];
}
function detectFormat(filename) {
    const ext = path.extname(filename).toLowerCase();
    if (ext === ".pdf" || ext === ".docx" || ext === ".xlsx" || ext === ".pptx" || ext === ".epub") {
        return ext.slice(1);
    }
    if (TEXT_FORMAT_BY_EXT[ext]) {
        return TEXT_FORMAT_BY_EXT[ext];
    }
    if (KNOWN_BINARY_EXTS.has(ext)) {
        return `binary:${ext.slice(1)}`;
    }
    return "text";
}
function checkTextSizeLimit(text, format, encoding, maxParsedTextBytes, pageCount) {
    const byteLen = Buffer.byteLength(text, "utf8");
    if (byteLen > maxParsedTextBytes) {
        return {
            parseStatus: "error",
            format,
            normalizedText: "",
            encoding,
            ...(pageCount !== undefined ? { pageCount } : {}),
            issue: `Parsed text exceeds maxParsedTextBytes (${byteLen} > ${maxParsedTextBytes})`,
        };
    }
    return {
        parseStatus: "ready",
        format,
        normalizedText: text,
        encoding,
        ...(pageCount !== undefined ? { pageCount } : {}),
    };
}
function peekHeaderCharset(buffer) {
    const head = buffer.subarray(0, Math.min(buffer.length, 1024)).toString("latin1");
    const match = RE_XML_CHARSET.exec(head) ?? RE_META_CHARSET.exec(head) ?? RE_CODING_CHARSET.exec(head);
    return match?.[1]?.trim().toLowerCase();
}
function tryDecodeWith(bytes, encoding, fatal) {
    try {
        return new TextDecoder(encoding, { fatal }).decode(bytes);
    }
    catch {
        return undefined;
    }
}
/** Decode a text buffer using BOM, declared header charset, strict UTF-8, GB18030, and Windows-1252 fallback. */
export function decodeTextBuffer(buffer) {
    if (buffer.length === 0) {
        return { ok: true, text: "", encoding: "utf-8" };
    }
    // 1. BOM detection
    if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
        const decoded = tryDecodeWith(buffer.subarray(3), "utf-8", true);
        if (decoded !== undefined && !decoded.includes("\u0000")) {
            return { ok: true, text: decoded.replace(/\r\n?/g, "\n"), encoding: "utf-8" };
        }
    }
    if (buffer.length >= 2 &&
        buffer[0] === 0xff &&
        buffer[1] === 0xfe &&
        !(buffer.length >= 4 && buffer[2] === 0x00 && buffer[3] === 0x00)) {
        const decoded = tryDecodeWith(buffer.subarray(2), "utf-16le", true);
        if (decoded !== undefined) {
            return { ok: true, text: decoded.replace(/\r\n?/g, "\n"), encoding: "utf-16le" };
        }
    }
    if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
        const decoded = tryDecodeWith(buffer.subarray(2), "utf-16be", true);
        if (decoded !== undefined) {
            return { ok: true, text: decoded.replace(/\r\n?/g, "\n"), encoding: "utf-16be" };
        }
    }
    // Reject binary payloads containing NUL bytes when no UTF-16 BOM matched
    if (buffer.includes(0)) {
        return { ok: false, issue: "Binary NUL bytes detected in text stream" };
    }
    // 2. Declared header charset
    const declared = peekHeaderCharset(buffer);
    if (declared) {
        const decoded = tryDecodeWith(buffer, declared, true);
        if (decoded !== undefined) {
            return { ok: true, text: decoded.replace(/\r\n?/g, "\n"), encoding: declared };
        }
    }
    // 3. Strict UTF-8
    const strictUtf8 = tryDecodeWith(buffer, "utf-8", true);
    if (strictUtf8 !== undefined) {
        return { ok: true, text: strictUtf8.replace(/\r\n?/g, "\n"), encoding: "utf-8" };
    }
    // 4. Fallback encodings (GB18030 for legacy CJK, then Windows-1252, then lossy UTF-8)
    const gb = tryDecodeWith(buffer, "gb18030", true);
    if (gb !== undefined && RE_CJK_CHAR.test(gb)) {
        return { ok: true, text: gb.replace(/\r\n?/g, "\n"), encoding: "gb18030" };
    }
    const win1252 = tryDecodeWith(buffer, "windows-1252", false);
    if (win1252 !== undefined) {
        return { ok: true, text: win1252.replace(/\r\n?/g, "\n"), encoding: "windows-1252" };
    }
    const lossyUtf8 = tryDecodeWith(buffer, "utf-8", false) ?? "";
    return { ok: true, text: lossyUtf8.replace(/\r\n?/g, "\n"), encoding: "utf-8" };
}
async function parsePdfDocument(buffer, maxParsedTextBytes) {
    if (buffer.length === 0) {
        return {
            parseStatus: "error",
            format: "pdf",
            normalizedText: "",
            encoding: "pdf",
            issue: "Empty PDF buffer",
        };
    }
    const { getDocumentProxy, extractText } = await import("unpdf");
    const proxy = await getDocumentProxy(new Uint8Array(buffer));
    try {
        const extracted = await extractText(proxy, { mergePages: false });
        const pageCount = extracted.totalPages;
        if (pageCount <= 0) {
            return {
                parseStatus: "error",
                format: "pdf",
                normalizedText: "",
                encoding: "pdf",
                issue: "PDF contains zero pages",
            };
        }
        const pages = Array.isArray(extracted.text) ? extracted.text : [String(extracted.text ?? "")];
        const denseLength = pages.map((p) => p.trim()).join("").length;
        if (denseLength < pageCount * 20) {
            return {
                parseStatus: "needs_ocr",
                format: "pdf",
                normalizedText: "",
                encoding: "pdf",
                pageCount,
                issue: `PDF text density below OCR threshold (${denseLength} < ${pageCount * 20})`,
            };
        }
        const sections = [];
        for (let i = 0; i < pages.length; i += 1) {
            const pageText = pages[i].replace(/\r\n?/g, "\n").trim();
            if (pageText.length > 0) {
                sections.push(`[Page ${i + 1}]\n${pageText}`);
            }
        }
        const normalizedText = sections.join("\n\n");
        return checkTextSizeLimit(normalizedText, "pdf", "pdf", maxParsedTextBytes, pageCount);
    }
    finally {
        await proxy.cleanup().catch(() => { });
        await proxy.loadingTask?.destroy?.().catch(() => { });
    }
}
function safeUnzipXmlEntries(buffer, shouldExtract, maxParsedTextBytes) {
    if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
        throw new Error("Invalid ZIP header signature");
    }
    const maxTotalBytes = Math.max(4 * 1024 * 1024, maxParsedTextBytes * 4);
    const maxEntryBytes = Math.max(2 * 1024 * 1024, maxParsedTextBytes * 2);
    let totalProjected = 0;
    return unzipSync(new Uint8Array(buffer), {
        filter: (info) => {
            if (!shouldExtract(info.name)) {
                return false;
            }
            if (info.originalSize > maxEntryBytes) {
                throw new Error(`ZIP entry ${info.name} exceeds extraction limit`);
            }
            totalProjected += info.originalSize;
            if (totalProjected > maxTotalBytes) {
                throw new Error("ZIP total decompressed XML size exceeds budget");
            }
            return true;
        },
    });
}
function decodeZipText(entries, name) {
    const raw = entries[name];
    if (!raw) {
        return undefined;
    }
    return new TextDecoder("utf-8", { fatal: false }).decode(raw);
}
function normalizeZipPath(baseFile, target) {
    const cleaned = target.replace(/\\/g, "/");
    if (cleaned.startsWith("/")) {
        return cleaned.slice(1);
    }
    const baseDir = path.posix.dirname(baseFile);
    return baseDir === "." ? path.posix.normalize(cleaned) : path.posix.normalize(`${baseDir}/${cleaned}`);
}
function extractDocxRunText(nodes) {
    let out = "";
    for (const node of nodes) {
        const tag = getNodeTag(node);
        if (!tag) {
            continue;
        }
        if (tag === "w:delText" || tag === "w:instrText") {
            continue;
        }
        if (tag === "w:t") {
            out += collectPlainText(getChildren(node, tag));
        }
        else if (tag === "w:tab") {
            out += "\t";
        }
        else if (tag === "w:br" || tag === "w:cr") {
            out += "\n";
        }
        else {
            out += extractDocxRunText(getChildren(node, tag));
        }
    }
    return out;
}
function extractDocxParagraph(pNode) {
    const children = getChildren(pNode, "w:p");
    let headingPrefix = "";
    const pPr = children.find((c) => getNodeTag(c) === "w:pPr");
    if (pPr) {
        const pStyle = findFirstDescendant(getChildren(pPr, "w:pPr"), "w:pStyle");
        const styleVal = pStyle ? getAttr(pStyle, "w:val") : undefined;
        if (styleVal) {
            const m = /^(?:Heading|标题)?([1-3])$/i.exec(styleVal.trim());
            if (m) {
                headingPrefix = `${"#".repeat(Number(m[1]))} `;
            }
            else if (/^title$/i.test(styleVal.trim())) {
                headingPrefix = "# ";
            }
        }
    }
    const text = extractDocxRunText(children).trim();
    return text.length > 0 ? `${headingPrefix}${text}` : "";
}
function extractDocxTable(tblNode) {
    const rows = [];
    for (const tr of getChildren(tblNode, "w:tbl")) {
        if (getNodeTag(tr) !== "w:tr") {
            continue;
        }
        const rowCells = [];
        for (const tc of getChildren(tr, "w:tr")) {
            if (getNodeTag(tc) !== "w:tc") {
                continue;
            }
            const paras = findAllDescendants(getChildren(tc, "w:tc"), "w:p")
                .map((p) => extractDocxRunText(getChildren(p, "w:p")).trim())
                .filter((s) => s.length > 0);
            rowCells.push(paras.join(" "));
        }
        rows.push(rowCells);
    }
    return formatPipeTable(rows);
}
function extractDocxBlocks(xml, parser) {
    const parsed = parser.parse(xml);
    const body = findFirstDescendant(parsed, "w:body") ?? findFirstDescendant(parsed, "w:document");
    const container = body
        ? getChildren(body, getNodeTag(body))
        : parsed;
    const blocks = [];
    for (const node of container) {
        const tag = getNodeTag(node);
        if (tag === "w:p") {
            const line = extractDocxParagraph(node);
            if (line.length > 0) {
                blocks.push(line);
            }
        }
        else if (tag === "w:tbl") {
            const tableLines = extractDocxTable(node);
            if (tableLines.length > 0) {
                blocks.push(tableLines.join("\n"));
            }
        }
    }
    if (blocks.length === 0) {
        const fallbackParas = findAllDescendants(parsed, "w:p")
            .map(extractDocxParagraph)
            .filter((s) => s.length > 0);
        blocks.push(...fallbackParas);
    }
    return blocks;
}
function parseDocxDocument(buffer, maxParsedTextBytes) {
    const entries = safeUnzipXmlEntries(buffer, (name) => /^word\/(?:document|footnotes|endnotes|header\d*|footer\d*)\.xml$/i.test(name), maxParsedTextBytes);
    const docXml = decodeZipText(entries, "word/document.xml");
    if (!docXml) {
        return {
            parseStatus: "error",
            format: "docx",
            normalizedText: "",
            encoding: "zip-xml",
            issue: "Invalid DOCX: missing word/document.xml",
        };
    }
    const parser = createXmlParser();
    const blocks = extractDocxBlocks(docXml, parser);
    for (const extraName of Object.keys(entries).sort()) {
        if (extraName === "word/document.xml")
            continue;
        const xml = decodeZipText(entries, extraName);
        if (xml) {
            blocks.push(...extractDocxBlocks(xml, parser));
        }
    }
    const text = blocks.join("\n\n").replace(/\r\n?/g, "\n");
    return checkTextSizeLimit(text, "docx", "utf-8", maxParsedTextBytes);
}
/**
 * Convert an A1-style cell reference to a zero-based column index.
 * Returns -1 when the cell carries no reference, and null when the reference
 * is malformed or outside Excel's grid, so callers can reject the document
 * instead of expanding an attacker-controlled index.
 */
function colRefToIndex(ref) {
    if (!ref)
        return -1;
    const match = /^([A-Za-z]{1,3})(\d{0,7})$/.exec(ref.trim());
    if (!match)
        return null;
    let idx = 0;
    for (const ch of match[1].toUpperCase()) {
        idx = idx * 26 + (ch.charCodeAt(0) - 64);
    }
    if (idx < 1 || idx > MAX_XLSX_COLUMNS)
        return null;
    if (match[2]) {
        const row = Number(match[2]);
        if (!Number.isSafeInteger(row) || row < 1 || row > MAX_XLSX_ROWS)
            return null;
    }
    return idx - 1;
}
/**
 * Render sparse XLSX rows as a pipe table without materializing the Excel grid.
 * Each row expands only to its last defined column (capped at
 * MAX_XLSX_RENDER_COLUMNS), and a table that would exceed the render cell or
 * character budget is rejected before any final string is assembled.
 */
function renderXlsxTable(rows) {
    const denseRows = [];
    let actualWidth = 0;
    let renderedRows = 0;
    let cellChars = 0;
    let beyondWindowRows = 0;
    for (const row of rows) {
        let rowWidth = 0;
        let rowHasText = false;
        let rowHasVisibleText = false;
        let rowChars = 0;
        for (const [col, value] of row) {
            // Sparse rows leave holes, so the row's real width is the last defined
            // index + 1, never the number of stored cells.
            if (col + 1 > rowWidth) {
                rowWidth = col + 1;
            }
            const sanitized = sanitizeTableCell(value);
            if (sanitized.length > 0) {
                rowHasText = true;
            }
            if (col < MAX_XLSX_RENDER_COLUMNS) {
                rowChars += sanitized.length;
                if (sanitized.length > 0) {
                    rowHasVisibleText = true;
                }
            }
        }
        if (!rowHasText) {
            continue;
        }
        // A row whose every non-empty cell sits past the render cap becomes an
        // all-empty dense row, which formatPipeTable then filters out. Count it so
        // the caller can say so instead of dropping the data silently.
        if (!rowHasVisibleText) {
            beyondWindowRows += 1;
        }
        renderedRows += 1;
        if (rowWidth > actualWidth) {
            actualWidth = rowWidth;
        }
        cellChars += rowChars;
        const dense = new Array(Math.min(rowWidth, MAX_XLSX_RENDER_COLUMNS)).fill("");
        for (const [col, value] of row) {
            if (col < MAX_XLSX_RENDER_COLUMNS) {
                dense[col] = value;
            }
        }
        denseRows.push(dense);
        // Both totals only grow as more rows arrive, so the current values are a
        // lower bound that safely rejects an oversized render before assembly.
        const width = Math.min(actualWidth, MAX_XLSX_RENDER_COLUMNS);
        if ((renderedRows + 1) * width > MAX_XLSX_RENDER_CELLS) {
            return {
                ok: false,
                issue: "Invalid XLSX: rendered table exceeds the maximum render cell count.",
            };
        }
        if ((renderedRows + 1) * (3 * width + 1) + cellChars + 3 * width > MAX_XLSX_RENDER_CHARS) {
            return {
                ok: false,
                issue: "Invalid XLSX: rendered table exceeds the maximum render character count.",
            };
        }
    }
    if (renderedRows === 0) {
        return { ok: true, lines: [], truncatedColumns: 0, beyondWindowRows: 0 };
    }
    const truncatedColumns = Math.max(0, actualWidth - MAX_XLSX_RENDER_COLUMNS);
    return { ok: true, lines: formatPipeTable(denseRows), truncatedColumns, beyondWindowRows };
}
function parseRelationships(xml, parser) {
    const map = new Map();
    if (!xml)
        return map;
    const parsed = parser.parse(xml);
    for (const rel of findAllDescendants(parsed, "Relationship")) {
        const id = getAttr(rel, "Id");
        const target = getAttr(rel, "Target");
        if (id && target) {
            map.set(id, target);
        }
    }
    return map;
}
function parseXlsxDocument(buffer, maxParsedTextBytes) {
    const entries = safeUnzipXmlEntries(buffer, (name) => /^xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/sheet\d+\.xml)$/i.test(name), maxParsedTextBytes);
    const sheetKeys = Object.keys(entries).filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k));
    if (sheetKeys.length === 0) {
        return {
            parseStatus: "error",
            format: "xlsx",
            normalizedText: "",
            encoding: "zip-xml",
            issue: "Invalid XLSX: no worksheets found",
        };
    }
    const parser = createXmlParser();
    const sharedStrings = [];
    const ssXml = decodeZipText(entries, "xl/sharedStrings.xml");
    if (ssXml) {
        const ssParsed = parser.parse(ssXml);
        for (const si of findAllDescendants(ssParsed, "si")) {
            sharedStrings.push(collectPlainText(getChildren(si, "si")));
        }
    }
    const rels = parseRelationships(decodeZipText(entries, "xl/_rels/workbook.xml.rels"), parser);
    const orderedSheets = [];
    const wbXml = decodeZipText(entries, "xl/workbook.xml");
    if (wbXml) {
        const wbParsed = parser.parse(wbXml);
        for (const sheet of findAllDescendants(wbParsed, "sheet")) {
            const name = getAttr(sheet, "name") ?? "Sheet";
            const rId = getAttr(sheet, "r:id") ?? getAttr(sheet, "id");
            const target = rId ? rels.get(rId) : undefined;
            if (target) {
                orderedSheets.push({ name, path: normalizeZipPath("xl/workbook.xml", target) });
            }
        }
    }
    if (orderedSheets.length === 0) {
        sheetKeys.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
        for (const key of sheetKeys) {
            orderedSheets.push({ name: path.posix.basename(key, ".xml"), path: key });
        }
    }
    const sections = [];
    for (const sheet of orderedSheets) {
        const xml = decodeZipText(entries, sheet.path);
        if (!xml)
            continue;
        const parsed = parser.parse(xml);
        const rows = [];
        const xlsxError = (issue) => ({
            parseStatus: "error",
            format: "xlsx",
            normalizedText: "",
            encoding: "zip-xml",
            issue,
        });
        let rowCount = 0;
        let cellCount = 0;
        let textChars = 0;
        for (const rowNode of findAllDescendants(parsed, "row")) {
            rowCount += 1;
            if (rowCount > MAX_XLSX_ROWS) {
                return xlsxError("Invalid XLSX: sheet exceeds the maximum row count.");
            }
            const cells = new Map();
            let lastCol = -1;
            for (const cellNode of getChildren(rowNode, "row")) {
                if (getNodeTag(cellNode) !== "c")
                    continue;
                cellCount += 1;
                if (cellCount > MAX_XLSX_CELLS) {
                    return xlsxError("Invalid XLSX: sheet exceeds the maximum cell count.");
                }
                const colIdx = colRefToIndex(getAttr(cellNode, "r"));
                if (colIdx === null) {
                    return xlsxError("Invalid XLSX: malformed or out-of-range cell reference.");
                }
                const cellType = getAttr(cellNode, "t");
                const children = getChildren(cellNode, "c");
                const vNode = children.find((c) => getNodeTag(c) === "v");
                const isNode = children.find((c) => getNodeTag(c) === "is");
                const rawV = vNode ? collectPlainText(getChildren(vNode, "v")) : "";
                let value = rawV;
                if (cellType === "s") {
                    const idx = Number(rawV);
                    value = Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx] : rawV;
                }
                else if (cellType === "inlineStr" || isNode) {
                    value = isNode ? collectPlainText(getChildren(isNode, "is")) : rawV;
                }
                else if (cellType === "b") {
                    value = rawV === "1" ? "TRUE" : "FALSE";
                }
                const targetCol = colIdx >= 0 ? colIdx : lastCol + 1;
                if (targetCol >= MAX_XLSX_COLUMNS) {
                    return xlsxError("Invalid XLSX: column reference exceeds the sheet grid.");
                }
                textChars += value.length + 1;
                if (textChars > maxParsedTextBytes) {
                    return xlsxError("XLSX exceeds the parsed text limit.");
                }
                cells.set(targetCol, value);
                if (targetCol > lastCol) {
                    lastCol = targetCol;
                }
            }
            let rowHasText = false;
            for (const value of cells.values()) {
                if (value.trim().length > 0) {
                    rowHasText = true;
                    break;
                }
            }
            if (rowHasText) {
                rows.push(cells);
            }
        }
        const rendered = renderXlsxTable(rows);
        if (!rendered.ok) {
            return xlsxError(rendered.issue);
        }
        const sectionLines = [`## Sheet: ${sheet.name}`, ...rendered.lines];
        if (rendered.truncatedColumns > 0) {
            sectionLines.push(`…truncated ${rendered.truncatedColumns} columns`);
        }
        if (rendered.beyondWindowRows > 0) {
            sectionLines.push(`…${rendered.beyondWindowRows} row(s) contain data beyond column ${MAX_XLSX_RENDER_COLUMNS}`);
        }
        sections.push(sectionLines.join("\n"));
    }
    const text = sections.join("\n\n").replace(/\r\n?/g, "\n");
    return checkTextSizeLimit(text, "xlsx", "utf-8", maxParsedTextBytes);
}
function extractDrawingParagraphs(nodes) {
    const out = [];
    for (const node of nodes) {
        const tag = getNodeTag(node);
        if (!tag)
            continue;
        if (tag === "a:tbl") {
            const rows = [];
            for (const tr of getChildren(node, "a:tbl")) {
                if (getNodeTag(tr) !== "a:tr")
                    continue;
                const rowCells = [];
                for (const tc of getChildren(tr, "a:tr")) {
                    if (getNodeTag(tc) !== "a:tc")
                        continue;
                    const cellText = findAllDescendants(getChildren(tc, "a:tc"), "a:p")
                        .map((p) => collectPlainText(findAllDescendants(getChildren(p, "a:p"), "a:t")).trim())
                        .filter(Boolean)
                        .join(" ");
                    rowCells.push(cellText);
                }
                rows.push(rowCells);
            }
            out.push(...formatPipeTable(rows));
        }
        else if (tag === "a:p") {
            const parts = [];
            for (const child of getChildren(node, "a:p")) {
                const cTag = getNodeTag(child);
                if (cTag === "a:br") {
                    parts.push("\n");
                }
                else if (cTag) {
                    parts.push(collectPlainText(findAllDescendants([child], "a:t")));
                }
            }
            const line = parts.join("").trim();
            if (line.length > 0) {
                out.push(line);
            }
        }
        else {
            out.push(...extractDrawingParagraphs(getChildren(node, tag)));
        }
    }
    return out;
}
function parsePptxDocument(buffer, maxParsedTextBytes) {
    const entries = safeUnzipXmlEntries(buffer, (name) => /^ppt\/(?:presentation\.xml|_rels\/presentation\.xml\.rels|slides\/slide\d+\.xml|slides\/_rels\/slide\d+\.xml\.rels|notesSlides\/notesSlide\d+\.xml)$/i.test(name), maxParsedTextBytes);
    const slideKeys = Object.keys(entries).filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k));
    if (slideKeys.length === 0) {
        return {
            parseStatus: "error",
            format: "pptx",
            normalizedText: "",
            encoding: "zip-xml",
            issue: "Invalid PPTX: no slides found",
        };
    }
    const parser = createXmlParser();
    const presRels = parseRelationships(decodeZipText(entries, "ppt/_rels/presentation.xml.rels"), parser);
    const orderedSlides = [];
    const presXml = decodeZipText(entries, "ppt/presentation.xml");
    if (presXml) {
        const presParsed = parser.parse(presXml);
        for (const sldId of findAllDescendants(presParsed, "p:sldId")) {
            const rId = getAttr(sldId, "r:id");
            const target = rId ? presRels.get(rId) : undefined;
            if (target) {
                orderedSlides.push(normalizeZipPath("ppt/presentation.xml", target));
            }
        }
    }
    if (orderedSlides.length === 0) {
        slideKeys.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
        orderedSlides.push(...slideKeys);
    }
    const sections = [];
    for (let idx = 0; idx < orderedSlides.length; idx += 1) {
        const slidePath = orderedSlides[idx];
        const slideXml = decodeZipText(entries, slidePath);
        if (!slideXml)
            continue;
        const slideParsed = parser.parse(slideXml);
        const lines = extractDrawingParagraphs(slideParsed);
        const slideFile = path.posix.basename(slidePath);
        const slideRelsPath = `ppt/slides/_rels/${slideFile}.rels`;
        const slideRels = parseRelationships(decodeZipText(entries, slideRelsPath), parser);
        let notesPath;
        for (const target of slideRels.values()) {
            if (/notesSlide\d+\.xml$/i.test(target)) {
                notesPath = normalizeZipPath(slidePath, target);
                break;
            }
        }
        if (!notesPath) {
            const numMatch = /slide(\d+)\.xml$/i.exec(slideFile);
            if (numMatch) {
                const candidate = `ppt/notesSlides/notesSlide${numMatch[1]}.xml`;
                if (entries[candidate]) {
                    notesPath = candidate;
                }
            }
        }
        if (notesPath) {
            const notesXml = decodeZipText(entries, notesPath);
            if (notesXml) {
                const notesLines = extractDrawingParagraphs(parser.parse(notesXml));
                if (notesLines.length > 0) {
                    lines.push(`[Notes]\n${notesLines.join("\n")}`);
                }
            }
        }
        if (lines.length > 0) {
            sections.push(`[Slide ${idx + 1}]\n${lines.join("\n")}`);
        }
    }
    const text = sections.join("\n\n").replace(/\r\n?/g, "\n");
    return checkTextSizeLimit(text, "pptx", "utf-8", maxParsedTextBytes, orderedSlides.length);
}
function extractHtmlBlocks(nodes) {
    const out = [];
    for (const node of nodes) {
        if (typeof node["#text"] === "string") {
            const t = node["#text"].replace(/\s+/g, " ").trim();
            if (t.length > 0) {
                out.push(t);
            }
            continue;
        }
        const tag = getNodeTag(node);
        if (!tag)
            continue;
        const lowerTag = tag.toLowerCase();
        if (lowerTag === "script" || lowerTag === "style" || lowerTag === "svg") {
            continue;
        }
        if (lowerTag === "img") {
            const alt = getAttr(node, "alt")?.trim();
            if (alt) {
                out.push(alt);
            }
            continue;
        }
        if (lowerTag === "h1" || lowerTag === "h2" || lowerTag === "h3") {
            const level = Number(lowerTag.slice(1));
            const text = collectPlainText(getChildren(node, tag)).replace(/\s+/g, " ").trim();
            if (text.length > 0) {
                out.push(`${"#".repeat(level)} ${text}`);
            }
            continue;
        }
        if (lowerTag === "table") {
            const rows = [];
            for (const tr of findAllDescendants(getChildren(node, tag), "tr")) {
                const rowCells = [];
                for (const cell of getChildren(tr, "tr")) {
                    const cTag = getNodeTag(cell)?.toLowerCase();
                    if (cTag === "th" || cTag === "td") {
                        rowCells.push(collectPlainText(getChildren(cell, getNodeTag(cell))).trim());
                    }
                }
                rows.push(rowCells);
            }
            out.push(...formatPipeTable(rows));
            continue;
        }
        if (lowerTag === "p" || lowerTag === "li" || lowerTag === "blockquote" || lowerTag === "pre" || /^h[4-6]$/.test(lowerTag)) {
            const text = collectPlainText(getChildren(node, tag)).replace(/\s+/g, " ").trim();
            if (text.length > 0) {
                out.push(lowerTag === "li" ? `- ${text}` : text);
            }
            continue;
        }
        out.push(...extractHtmlBlocks(getChildren(node, tag)));
    }
    return out;
}
function parseEpubDocument(buffer, maxParsedTextBytes) {
    const entries = safeUnzipXmlEntries(buffer, (name) => name === "META-INF/container.xml" || /\.(?:opf|xhtml|html|htm)$/i.test(name), maxParsedTextBytes);
    const parser = createXmlParser();
    const htmlKeys = Object.keys(entries).filter((k) => /\.(?:xhtml|html|htm)$/i.test(k));
    if (htmlKeys.length === 0) {
        return {
            parseStatus: "error",
            format: "epub",
            normalizedText: "",
            encoding: "zip-xml",
            issue: "Invalid EPUB: no chapter HTML/XHTML files found",
        };
    }
    let opfPath;
    const containerXml = decodeZipText(entries, "META-INF/container.xml");
    if (containerXml) {
        const parsed = parser.parse(containerXml);
        const rootfile = findFirstDescendant(parsed, "rootfile");
        opfPath = rootfile ? getAttr(rootfile, "full-path") : undefined;
    }
    if (!opfPath) {
        opfPath = Object.keys(entries).find((k) => k.toLowerCase().endsWith(".opf"));
    }
    const orderedChapters = [];
    if (opfPath && entries[opfPath]) {
        const opfXml = decodeZipText(entries, opfPath);
        if (opfXml) {
            const opfParsed = parser.parse(opfXml);
            const manifestMap = new Map();
            for (const item of findAllDescendants(opfParsed, "item")) {
                const id = getAttr(item, "id");
                const href = getAttr(item, "href");
                if (id && href) {
                    manifestMap.set(id, normalizeZipPath(opfPath, href));
                }
            }
            for (const itemref of findAllDescendants(opfParsed, "itemref")) {
                const idref = getAttr(itemref, "idref");
                const chapterPath = idref ? manifestMap.get(idref) : undefined;
                if (chapterPath && entries[chapterPath]) {
                    orderedChapters.push(chapterPath);
                }
            }
        }
    }
    if (orderedChapters.length === 0) {
        htmlKeys.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
        orderedChapters.push(...htmlKeys);
    }
    const sections = [];
    for (const chapterPath of orderedChapters) {
        const chapterXml = decodeZipText(entries, chapterPath);
        if (!chapterXml)
            continue;
        const chapterParsed = parser.parse(chapterXml);
        const body = findFirstDescendant(chapterParsed, "body");
        const blocks = extractHtmlBlocks(body ? getChildren(body, "body") : chapterParsed);
        if (blocks.length > 0) {
            sections.push(blocks.join("\n"));
        }
    }
    const text = sections.join("\n\n").replace(/\r\n?/g, "\n");
    return checkTextSizeLimit(text, "epub", "utf-8", maxParsedTextBytes);
}
/**
 * Parse a supported Library document (`PDF`, `DOCX`, `XLSX`, `PPTX`, `EPUB`, or
 * native text/code/Markdown/HTML) without calling any LLM, returning structured status
 * (`ready`, `needs_ocr`, or `error`) without throwing on corrupt inputs.
 */
export async function parseLibraryDocument(buffer, filename, opts) {
    const format = detectFormat(filename);
    const maxParsedTextBytes = Math.max(1, Math.floor(opts?.maxParsedTextBytes ?? DEFAULT_MAX_PARSED_TEXT_BYTES));
    try {
        if (format.startsWith("binary:")) {
            return {
                parseStatus: "error",
                format,
                normalizedText: "",
                encoding: "binary",
                issue: `Unsupported binary file format: ${format.slice("binary:".length)}`,
            };
        }
        if (format === "pdf") {
            return await parsePdfDocument(buffer, maxParsedTextBytes);
        }
        if (format === "docx") {
            return parseDocxDocument(buffer, maxParsedTextBytes);
        }
        if (format === "xlsx") {
            return parseXlsxDocument(buffer, maxParsedTextBytes);
        }
        if (format === "pptx") {
            return parsePptxDocument(buffer, maxParsedTextBytes);
        }
        if (format === "epub") {
            return parseEpubDocument(buffer, maxParsedTextBytes);
        }
        // Tier 1 text / markdown / html / xml / code
        if (buffer.length > maxParsedTextBytes * 2) {
            return {
                parseStatus: "error",
                format,
                normalizedText: "",
                encoding: "unknown",
                issue: `Input buffer exceeds maxParsedTextBytes limit (${buffer.length} bytes)`,
            };
        }
        const decoded = decodeTextBuffer(buffer);
        if (!decoded.ok) {
            return {
                parseStatus: "error",
                format,
                normalizedText: "",
                encoding: "binary",
                issue: decoded.issue,
            };
        }
        return checkTextSizeLimit(decoded.text, format, decoded.encoding, maxParsedTextBytes);
    }
    catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
            parseStatus: "error",
            format,
            normalizedText: "",
            encoding: "binary",
            issue: message,
        };
    }
}
//# sourceMappingURL=parser.js.map