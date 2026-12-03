/** Byte/line/column coordinates of a chunk within its normalized source document. */
export type SourceSpan = {
    startByte: number;
    endByte: number;
    startLine: number;
    endLine: number;
    startColumn: number;
    endColumn: number;
    page?: number;
    sheet?: string;
};
/** Structure-aware text chunk emitted for FTS5 indexing and hydration. */
export type TextChunk = {
    ordinal: number;
    heading: string;
    text: string;
    span: SourceSpan;
};
/**
 * Strip embedded data URIs, `<svg>` graphics, `<script>`/`<style>` blocks, and raw image URLs
 * from text while preserving Markdown `![alt](...)` and HTML `<img alt="...">` descriptions.
 */
export declare function stripIndexNoiseKeepingAlt(input: string, ext: string): string;
/**
 * Split normalized text into structure-aware chunks respecting UTF-16 character/overlap
 * budgets, Markdown `H1..H3` heading stacks, atomic tables (repeating headers on split),
 * atomic `$$...$$` math blocks, and exact 4096-byte checkpoint `SourceSpan` coordinates.
 */
export declare function buildStructuredChunks(text: string, opts?: {
    ext?: string;
    chunkChars?: number;
    overlapChars?: number;
}): TextChunk[];
//# sourceMappingURL=chunker.d.ts.map