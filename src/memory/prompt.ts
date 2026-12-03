export const RECALL_TOOL_NAMES = [
  "sag_search",
  "sag_lookup",
  "sag_record",
  "sag_library_read",
] as const;

const WRITE_TOOL_NAMES = new Set([
  "sag_remember",
  "sag_save_page",
  "sag_edit_body",
  "sag_attach",
  "sag_attach_file",
  "sag_library_attach",
  "sag_library_attach_file",
  "sag_correct",
  "sag_withdraw",
]);

const LIBRARY_TOOL_NAMES = new Set([
  "sag_library_list",
  "sag_library_read",
  "sag_library_attach",
  "sag_library_attach_file",
]);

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
export function buildMemoryPrompt(params: BuildMemoryPromptParams): string {
  const writesEnabled = params.writesEnabled ?? true;
  const canReadLibrary = params.canReadLibrary ?? true;

  const allowed = new Set<string>();
  for (const name of params.availableTools) {
    if (!writesEnabled && WRITE_TOOL_NAMES.has(name)) {
      continue;
    }
    if (!canReadLibrary && LIBRARY_TOOL_NAMES.has(name)) {
      continue;
    }
    allowed.add(name);
  }

  if (allowed.size === 0) {
    return "";
  }

  const lines: string[] = ["## Memory SAG Tool Routing"];

  if (allowed.has("sag_search")) {
    lines.push(
      "- Use `sag_search` with `mode: \"fast\"` for quick BM25 recall, `mode: \"deep\"` for multi-hop cross-document synthesis, and `mode: \"match\"` for exact symbols, error codes, or regex matching.",
    );
  }
  if (allowed.has("sag_lookup")) {
    lines.push("- Use `sag_lookup` for fast title, alias, or filename suggestions.");
  }
  if (allowed.has("sag_record") || allowed.has("sag_records") || allowed.has("sag_connections")) {
    const readTools = ["sag_record", "sag_records", "sag_connections"].filter((t) => allowed.has(t));
    lines.push(
      `- Inspect structured Vault records and graph links with ${readTools.map((t) => `\`${t}\``).join(", ")}.`,
    );
  }
  if (allowed.has("sag_evidence_read")) {
    lines.push(
      "- Verify cited evidence spans via `sag_evidence_read`; if `hasEvidenceWarning` is set (`missing` or `unverified`), still present the active record and retained static quote while warning the user.",
    );
  }
  if (allowed.has("sag_library_list") || allowed.has("sag_library_read")) {
    const libRead = ["sag_library_list", "sag_library_read"].filter((t) => allowed.has(t));
    lines.push(
      `- Browse and read authorized external files with ${libRead.map((t) => `\`${t}\``).join(", ")}.`,
    );
  }

  if (writesEnabled) {
    if (allowed.has("sag_remember") || allowed.has("sag_save_page") || allowed.has("sag_edit_body")) {
      const writeCore = ["sag_remember", "sag_save_page", "sag_edit_body"].filter((t) =>
        allowed.has(t),
      );
      lines.push(
        `- Persist durable atomic claims or canonical pages using ${writeCore.map((t) => `\`${t}\``).join(", ")} with explicit evidence citations.`,
      );
    }
    if (allowed.has("sag_attach") || allowed.has("sag_attach_file")) {
      const attachTools = ["sag_attach", "sag_attach_file"].filter((t) => allowed.has(t));
      lines.push(
        `- Attach immutable Vault evidence artifacts with ${attachTools.map((t) => `\`${t}\``).join(", ")}.`,
      );
    }
    if (allowed.has("sag_library_attach") || allowed.has("sag_library_attach_file")) {
      const libAttach = ["sag_library_attach", "sag_library_attach_file"].filter((t) =>
        allowed.has(t),
      );
      lines.push(
        `- Ingest external documents into the shared Library using ${libAttach.map((t) => `\`${t}\``).join(", ")}.`,
      );
    }
    if (allowed.has("sag_correct") || allowed.has("sag_withdraw")) {
      const lifeTools = ["sag_correct", "sag_withdraw"].filter((t) => allowed.has(t));
      lines.push(
        `- Update or retract obsolete records safely via ${lifeTools.map((t) => `\`${t}\``).join(", ")}.`,
      );
    }
  }

  return lines.join("\n");
}
