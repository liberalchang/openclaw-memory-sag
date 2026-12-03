/** Token representation emitted by the CJK + Porter segmentation pipeline. */
export type TokenItem = {
    token: string;
    stem?: string;
    kind: "cjk" | "word" | "name_phrase";
};
/** Clear the bounded 8 MiB tokenizer LRU cache. */
export declare function clearTokenizerCache(): void;
/**
 * Tokenize text for Contentless FTS5 indexing using WASM jieba (`cut_for_search`)
 * and dual-emitted English Porter stems (`token` + `stem` when distinct).
 */
export declare function tokenizeForIndex(text: string): Promise<string>;
/**
 * Tokenize a user search query into FTS5-safe literal terms (stripped of FTS5
 * syntax operators and normalized via jieba + Porter stemming).
 */
export declare function tokenizeQueryLiterals(query: string, stripStopwords?: boolean): Promise<string[]>;
/**
 * Extract deduplicated NFKC case-folded vocabulary terms (including stems)
 * for `retrieval_vocabulary` and per-partition document-frequency tables.
 */
export declare function extractCaseFoldTerms(text: string): Promise<string[]>;
/**
 * Build Top-64 weighted Explore summary terms using `boost * (1 + ln(tf))`,
 * boosting title terms by `+1.5` and heading terms by `+0.5` while stripping
 * code import and copyright boilerplate.
 */
export declare function buildExploreSummary(title: string, chunks: ReadonlyArray<{
    heading: string;
    text: string;
}>): Promise<Array<{
    term: string;
    weight: number;
}>>;
//# sourceMappingURL=tokenizer.d.ts.map