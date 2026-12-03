/** Result of zero-LLM document extraction for shared Library ingestion. */
export type ParsedDocument = {
    parseStatus: "ready" | "needs_ocr" | "error";
    format: string;
    normalizedText: string;
    encoding: string;
    pageCount?: number;
    issue?: string;
};
/** Decode a text buffer using BOM, declared header charset, strict UTF-8, GB18030, and Windows-1252 fallback. */
export declare function decodeTextBuffer(buffer: Buffer): {
    ok: true;
    text: string;
    encoding: string;
} | {
    ok: false;
    issue: string;
};
/**
 * Parse a supported Library document (`PDF`, `DOCX`, `XLSX`, `PPTX`, `EPUB`, or
 * native text/code/Markdown/HTML) without calling any LLM, returning structured status
 * (`ready`, `needs_ocr`, or `error`) without throwing on corrupt inputs.
 */
export declare function parseLibraryDocument(buffer: Buffer, filename: string, opts?: {
    maxParsedTextBytes?: number;
}): Promise<ParsedDocument>;
//# sourceMappingURL=parser.d.ts.map