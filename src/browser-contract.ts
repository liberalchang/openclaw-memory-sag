import type { FeatureClientContract } from "openclaw/plugin-sdk/feature-contract";
import type { FullOutputContract } from "./contract.js";

export type { FullOutputContract };

/**
 * Lightweight browser-safe client contract for Control UI (`esbuild` / `tsconfig.ui.json`).
 * Zero `node:*` or runtime TypeBox imports.
 */
export const browserContract: FeatureClientContract<FullOutputContract> = {
  pluginId: "memory-sag",
  operations: {
    search: { kind: "query" },
    lookup: { kind: "query" },
    record: { kind: "query" },
    records: { kind: "query" },
    connections: { kind: "query" },
    status: { kind: "query" },
    library_list: { kind: "query" },
    library_read: { kind: "query" },
    library_attach: { kind: "action" },
    library_attach_file: { kind: "action" },
    remember: { kind: "action" },
    create_claim: { kind: "action" },
    create_relationship: { kind: "action" },
    publish_batch: { kind: "action" },
    source_check: { kind: "query" },
    annotate: { kind: "action" },
    extract_section: { kind: "action" },
    reconcile_evidence: { kind: "action" },
    ontology: { kind: "query" },
    relink: { kind: "action" },
    save_page: { kind: "action" },
    edit_body: { kind: "action" },
    attach: { kind: "action" },
    attach_file: { kind: "action" },
    evidence_read: { kind: "query" },
    correct: { kind: "action" },
    withdraw: { kind: "action" },
    history: { kind: "query" },
    mutation: { kind: "query" },
    timeline: { kind: "query" },
    chronicle_day: { kind: "query" },
    chronicle_since: { kind: "query" },
    chronicle_last_seen: { kind: "query" },
    lifecycle: { kind: "action" },
    recent: { kind: "query" },
    records_detail: { kind: "query" },
    record_detail: { kind: "query" },
    session_activity: { kind: "query" },
    stores_snapshot: { kind: "query" },
    stores_change: { kind: "action" },
    stores_grant: { kind: "action" },
    library_upload: { kind: "action" },
    library_delete: { kind: "action" },
    library_rescan: { kind: "action" },
    settings_snapshot: { kind: "query" },
    settings_update: { kind: "action" },
    scorer_test: { kind: "action" },
    agent_query: { kind: "query" },
    agent_action: { kind: "action" },
  },
};
