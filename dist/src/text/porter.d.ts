/**
 * Pure TypeScript Porter Stemmer with consonant-preceded y->i refinement
 * (preserves vowel+y roots like deploy/delay/enjoy across inflections).
 */
/**
 * Compute the Porter stem of an English ASCII word.
 * Non-alphabetic or short (`< 3` chars) inputs are returned lowercased unchanged.
 */
export declare function porterStem(word: string): string;
//# sourceMappingURL=porter.d.ts.map