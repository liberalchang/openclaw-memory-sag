export declare const RECALL_TOOL_NAMES: readonly ["sag_search", "sag_lookup", "sag_record", "sag_library_read"];
export type BuildMemoryPromptParams = {
    availableTools: ReadonlySet<string> | Set<string>;
    writesEnabled?: boolean;
    canReadLibrary?: boolean;
    agentSessionKey?: string;
};
/**
 * Build deterministic memory usage guidance tailored to the caller's available
 * tools and write/Library permissions (omitting all write guidance when read-only).
 */
export declare function buildMemoryPrompt(params: BuildMemoryPromptParams): string;
//# sourceMappingURL=prompt.d.ts.map