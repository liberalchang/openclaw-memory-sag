import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import type { Stores } from "../stores/stores.js";
import { type HookLifecycle } from "./hook-lifecycle.js";
export type IndexPageEntry = {
    id: string;
    type: string;
    title: string;
    aliases?: string[];
    degree?: number;
    updatedAt?: string;
};
export type IndexClaimEntry = {
    id: string;
    claimKind?: string;
    title: string;
    pageId?: string;
    entities?: string[];
    updatedAt?: string;
};
export type IndexLibrarySummary = {
    fileCount: number;
    rootNames: string[];
    needsOcrCount: number;
};
export type BuildIndexInput = {
    asOf: string;
    pages: readonly IndexPageEntry[];
    claims: readonly IndexClaimEntry[];
    librarySummary?: IndexLibrarySummary;
    maxChars?: number;
};
/**
 * Defense-in-depth sanitization for untrusted page titles, aliases, claims, and mount labels.
 * The primary trust boundary is returning the index through `prependContext` wrapped in an
 * explicit `<memory_index trust="untrusted">` data block rather than system context.
 */
export declare function sanitizeIndexLabel(raw: string): string | null;
/**
 * Build the KV-cache-friendly `## Knowledge & Library Index` block pinned to `asOf`
 * and strictly bounded to `<= 4000` UTF-16 code units.
 */
export declare function buildKnowledgeAndLibraryIndex(input: BuildIndexInput): string;
/**
 * Register the KV-cache-friendly `before_prompt_build` Hook #1 injecting
 * `## Knowledge & Library Index` (<= 4000 chars, pinned `asOf`, LRU 512)
 * strictly for `owner-private` or elevated `grant` sessions.
 */
export declare function registerMemoryIndexHook(api: OpenClawPluginApi, storesOrGetter: Stores | (() => Stores), life?: HookLifecycle): void;
//# sourceMappingURL=index-hook.d.ts.map