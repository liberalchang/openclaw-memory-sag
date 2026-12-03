/**
 * Built-in English and Chinese stopword lists plus Explore summary noise terms.
 */
export declare const ENGLISH_STOPWORDS: ReadonlySet<string>;
export declare const CHINESE_STOPWORDS: ReadonlySet<string>;
/** Combined keyword stopword set used during indexing and optional query cleanup. */
export declare const KEYWORD_STOPWORDS: ReadonlySet<string>;
/** Code import/copyright boilerplate tokens excluded from Explore summaries. */
export declare const EXPLORE_NOISE_WORDS: ReadonlySet<string>;
/** Return true if a lowercased literal token is a general retrieval stopword. */
export declare function isStopword(token: string): boolean;
//# sourceMappingURL=stopwords.d.ts.map