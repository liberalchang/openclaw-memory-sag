/** Result of zero-LLM document extraction for shared Library ingestion. */
export type ParsedDocument = {
    parseStatus: "ready" | "needs_ocr" | "error";
    format: string;
    normalizedText: string;
    encoding: string;
    pageCount?: number;
    issue?: string;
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