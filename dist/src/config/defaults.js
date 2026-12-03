export const PLUGIN_ID = "memory-sag";
export const SCAFFOLD_PLUGIN_ID = "openclaw-memory-sag";
export const PLUGIN_NAME = "OpenClaw Memory SAG";
export const PLUGIN_DESCRIPTION = "Evidence-backed structured memory and shared external document library with WASM jieba and SAG2 retrieval.";
export const NOOP_RELOAD_PREFIXES = [
    "plugins.entries.memory-sag.config.stores",
    "plugins.entries.memory-sag.config.scoring",
    "plugins.entries.memory-sag.config.library",
    "plugins.entries.memory-sag.config.maintenance",
];
export const DEFAULT_MAX_UPLOAD_BYTES = 52_428_800; // 50 MiB
export const DEFAULT_CHUNK_CHARS = 512;
export const DEFAULT_OVERLAP_CHARS = 80;
export const DEFAULT_MAX_PARSED_TEXT_BYTES = 16 * 1024 * 1024; // 16 MiB
export const DEFAULT_PREPARE_BUDGET_BYTES = 128 * 1024 * 1024; // 128 MiB
export const DEFAULT_INDEX_MAX_CHARS = 4000;
export const DEFAULT_RECALL_GATE_TIMEOUT_MS = 1500;
export const DEFAULT_SCORING_TIMEOUT_MS = 15_000;
export const DEFAULT_SCORING_MAX_CONCURRENCY = 8;
export const DEFAULT_SCORING_BATCH_TOKEN_BUDGET = 24_000;
export const DEFAULT_HUB_PERCENTILE = 90;
export const DEFAULT_MAINTENANCE_SCHEDULE = "30 3 * * *";
//# sourceMappingURL=defaults.js.map