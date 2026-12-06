import { Type, type Static } from "typebox";
import { Check, Errors } from "typebox/value";
import {
  DEFAULT_CHUNK_CHARS,
  DEFAULT_HUB_PERCENTILE,
  DEFAULT_MAINTENANCE_SCHEDULE,
  DEFAULT_MAX_PARSED_TEXT_BYTES,
  DEFAULT_MAX_UPLOAD_BYTES,
  DEFAULT_OVERLAP_CHARS,
  DEFAULT_PREPARE_BUDGET_BYTES,
  DEFAULT_RECALL_GATE_TIMEOUT_MS,
  DEFAULT_SCORING_BATCH_TOKEN_BUDGET,
  DEFAULT_SCORING_MAX_CONCURRENCY,
  DEFAULT_SCORING_TIMEOUT_MS,
} from "./defaults.js";

export const STORE_KEY_PATTERN = "^[a-z][a-z0-9-]{0,47}$";
export const AGENT_ID_PATTERN = "^[a-z][a-z0-9_-]{0,63}$";

export const NamedStoreSchema = Type.Object(
  {
    label: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })),
    agents: Type.Array(Type.String({ pattern: AGENT_ID_PATTERN }), { maxItems: 100 }),
  },
  { additionalProperties: false },
);

export const ScoringProviderSchema = Type.Union([
  Type.Literal("auto"),
  Type.Literal("host-decisions"),
  Type.Literal("rerank-http"),
  Type.Literal("jev-http"),
  Type.Literal("bm25-only"),
]);

export const ScoringConfigSchema = Type.Object(
  {
    provider: Type.Optional(ScoringProviderSchema),
    baseUrl: Type.Optional(Type.String({ maxLength: 2048 })),
    path: Type.Optional(Type.String({ maxLength: 512 })),
    apiKey: Type.Optional(Type.String({ maxLength: 1024 })),
    model: Type.Optional(Type.String({ maxLength: 256 })),
    allowPrivateNetwork: Type.Optional(Type.Boolean()),
    timeoutMs: Type.Optional(Type.Integer({ minimum: 100, maximum: 120_000 })),
    maxConcurrency: Type.Optional(Type.Integer({ minimum: 1, maximum: 32 })),
    batchTokenBudget: Type.Optional(Type.Integer({ minimum: 500, maximum: 512_000 })),
  },
  { additionalProperties: false },
);

export const MountedRootSchema = Type.Object(
  {
    id: Type.String({
      minLength: 1,
      maxLength: 64,
      pattern: "^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$",
    }),
    path: Type.String({ minLength: 1, maxLength: 1024 }),
    label: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
    stores: Type.Optional(Type.Array(Type.String({ pattern: STORE_KEY_PATTERN }), { maxItems: 100 })),
    agents: Type.Optional(Type.Array(Type.String({ pattern: AGENT_ID_PATTERN }), { maxItems: 100 })),
    excludeGlobs: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 256 }), { maxItems: 200 })),
    enabled: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);

export const OcrConfigSchema = Type.Object(
  {
    enabled: Type.Optional(Type.Boolean()),
    provider: Type.Optional(
      Type.Union([Type.Literal("none"), Type.Literal("vlm-http"), Type.Literal("ocr-http")]),
    ),
    baseUrl: Type.Optional(Type.String({ maxLength: 2048 })),
    apiKey: Type.Optional(Type.String({ maxLength: 1024 })),
    model: Type.Optional(Type.String({ maxLength: 256 })),
  },
  { additionalProperties: false },
);

export const LibraryConfigSchema = Type.Object(
  {
    maxUploadBytes: Type.Optional(Type.Integer({ minimum: 1024, maximum: 1_073_741_824 })),
    chunkChars: Type.Optional(Type.Integer({ minimum: 400, maximum: 12_000 })),
    overlapChars: Type.Optional(Type.Integer({ minimum: 0, maximum: 1000 })),
    maxParsedTextBytes: Type.Optional(Type.Integer({ minimum: 65_536, maximum: 134_217_728 })),
    prepareBudgetBytes: Type.Optional(Type.Integer({ minimum: 1_048_576, maximum: 1_073_741_824 })),
    allowedMountBases: Type.Optional(
      Type.Array(Type.String({ minLength: 1, maxLength: 1024 }), { maxItems: 64 }),
    ),
    mountedRoots: Type.Optional(Type.Array(MountedRootSchema, { maxItems: 64 })),
    ocr: Type.Optional(OcrConfigSchema),
  },
  { additionalProperties: false },
);

export const RecallGateConfigSchema = Type.Object(
  {
    mode: Type.Optional(Type.Union([Type.Literal("off"), Type.Literal("shadow"), Type.Literal("live")])),
    includeLibrary: Type.Optional(Type.Boolean()),
    candidates: Type.Optional(Type.Union([Type.Literal("keyword"), Type.Literal("model")])),
    highThreshold: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
    mediumThreshold: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
    skipHintBelow: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
    excerpts: Type.Optional(Type.Integer({ minimum: 1, maximum: 10 })),
    excerptChars: Type.Optional(Type.Integer({ minimum: 100, maximum: 4000 })),
    pageChars: Type.Optional(Type.Integer({ minimum: 200, maximum: 6000 })),
    timeoutMs: Type.Optional(Type.Integer({ minimum: 100, maximum: 10_000 })),
    maxIndexChars: Type.Optional(Type.Integer({ minimum: 500, maximum: 200_000 })),
    maxCandidates: Type.Optional(Type.Integer({ minimum: 1, maximum: 10 })),
  },
  { additionalProperties: false },
);

export const PageBudgetsConfigSchema = Type.Object(
  {
    hubPercentile: Type.Optional(Type.Number({ minimum: 50, maximum: 99.9 })),
  },
  { additionalProperties: false },
);

export const MaintenanceConfigSchema = Type.Object(
  {
    enabled: Type.Optional(Type.Boolean()),
    schedule: Type.Optional(Type.String({ minLength: 9, maxLength: 100 })),
    timezone: Type.Optional(Type.String({ maxLength: 100 })),
  },
  { additionalProperties: false },
);

const DreamingPhaseExecutionSchema = Type.Optional(
  Type.Object({ model: Type.Optional(Type.String()) }, { additionalProperties: false }),
);

/**
 * Dreaming settings owned by the plugin now holding the memory slot.
 * OpenClaw resolves plugins.entries.<slot>.config.dreaming itself and declares
 * the nightly automation from it; this plugin carries only the schema so the
 * Control UI can edit the values instead of reporting the engine unsupported.
 */
export const DreamingConfigSchema = Type.Object(
  {
    enabled: Type.Optional(Type.Boolean()),
    frequency: Type.Optional(Type.String()),
    model: Type.Optional(Type.String()),
    timezone: Type.Optional(Type.String()),
    verboseLogging: Type.Optional(Type.Boolean()),
    storage: Type.Optional(
      Type.Object(
        {
          mode: Type.Optional(Type.Union([Type.Literal("inline"), Type.Literal("separate"), Type.Literal("both")])),
          separateReports: Type.Optional(Type.Boolean()),
        },
        { additionalProperties: false },
      ),
    ),
    execution: Type.Optional(
      Type.Object(
        { defaults: Type.Optional(Type.Object({ model: Type.Optional(Type.String()) }, { additionalProperties: false })) },
        { additionalProperties: false },
      ),
    ),
    phases: Type.Optional(
      Type.Object(
        {
          light: Type.Optional(
            Type.Object(
              {
                enabled: Type.Optional(Type.Boolean()),
                lookbackDays: Type.Optional(Type.Integer({ minimum: 0 })),
                limit: Type.Optional(Type.Integer({ minimum: 0 })),
                dedupeSimilarity: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
                execution: DreamingPhaseExecutionSchema,
              },
              { additionalProperties: false },
            ),
          ),
          deep: Type.Optional(
            Type.Object(
              {
                enabled: Type.Optional(Type.Boolean()),
                limit: Type.Optional(Type.Integer({ minimum: 0 })),
                minScore: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
                minRecallCount: Type.Optional(Type.Integer({ minimum: 0 })),
                minUniqueQueries: Type.Optional(Type.Integer({ minimum: 0 })),
                recencyHalfLifeDays: Type.Optional(Type.Integer({ minimum: 0 })),
                maxAgeDays: Type.Optional(Type.Integer({ minimum: 1 })),
                maxPromotedSnippetTokens: Type.Optional(Type.Integer({ minimum: 1 })),
                maxPriorEntryLossFraction: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
                execution: DreamingPhaseExecutionSchema,
              },
              { additionalProperties: false },
            ),
          ),
          rem: Type.Optional(
            Type.Object(
              {
                enabled: Type.Optional(Type.Boolean()),
                lookbackDays: Type.Optional(Type.Integer({ minimum: 0 })),
                limit: Type.Optional(Type.Integer({ minimum: 0 })),
                minPatternStrength: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
                execution: DreamingPhaseExecutionSchema,
              },
              { additionalProperties: false },
            ),
          ),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

export const RegexMatchConfigSchema = Type.Object(
  {
    enabled: Type.Optional(Type.Boolean({ default: false })),
    timeoutMs: Type.Optional(Type.Integer({ minimum: 50, maximum: 2000 })),
  },
  { additionalProperties: false },
);

export const SearchConfigSchema = Type.Object(
  {
    matchRegex: Type.Optional(RegexMatchConfigSchema),
  },
  { additionalProperties: false },
);

export const PluginConfigSchema = Type.Object(
  {
    operatorRead: Type.Optional(Type.Boolean({ default: true })),
    writesEnabled: Type.Optional(Type.Boolean({ default: true })),
    stores: Type.Optional(
      Type.Record(Type.String({ pattern: STORE_KEY_PATTERN }), NamedStoreSchema, {
        additionalProperties: false,
      }),
    ),
    scoring: Type.Optional(ScoringConfigSchema),
    library: Type.Optional(LibraryConfigSchema),
    recallGate: Type.Optional(RecallGateConfigSchema),
    pageBudgets: Type.Optional(PageBudgetsConfigSchema),
    maintenance: Type.Optional(MaintenanceConfigSchema),
    dreaming: Type.Optional(DreamingConfigSchema),
    search: Type.Optional(SearchConfigSchema),
  },
  { additionalProperties: false },
);

export type RawPluginConfig = Static<typeof PluginConfigSchema>;

export type NamedStoreConfig = {
  label?: string;
  agents: string[];
};

export type ScoringProvider = "auto" | "host-decisions" | "rerank-http" | "jev-http" | "bm25-only";

export type ScoringConfig = {
  provider: ScoringProvider;
  baseUrl?: string;
  path?: string;
  apiKey?: string;
  model?: string;
  allowPrivateNetwork: boolean;
  timeoutMs: number;
  maxConcurrency: number;
  batchTokenBudget: number;
};

export type MountedRootConfig = {
  id: string;
  path: string;
  label?: string;
  stores?: string[];
  agents?: string[];
  excludeGlobs: string[];
  enabled: boolean;
};

export type OcrConfig = {
  enabled: boolean;
  provider: "none" | "vlm-http" | "ocr-http";
  baseUrl?: string;
  apiKey?: string;
  model?: string;
};

export type LibraryConfig = {
  maxUploadBytes: number;
  chunkChars: number;
  overlapChars: number;
  maxParsedTextBytes: number;
  prepareBudgetBytes: number;
  allowedMountBases: string[];
  mountedRoots: MountedRootConfig[];
  ocr: OcrConfig;
};

export type RecallGatePolicy = {
  mode: "off" | "shadow" | "live";
  includeLibrary: boolean;
  candidates: "keyword" | "model";
  highThreshold: number;
  mediumThreshold?: number;
  skipHintBelow?: number;
  excerpts?: number;
  excerptChars?: number;
  pageChars?: number;
  timeoutMs: number;
  maxIndexChars?: number;
  maxCandidates: number;
};

export type PageBudgetsConfig = {
  hubPercentile: number;
};

export type MaintenanceConfig = {
  enabled: boolean;
  schedule: string;
  timezone: string;
};

export type MemorySagConfig = {
  operatorRead: boolean;
  writesEnabled: boolean;
  stores: Record<string, NamedStoreConfig>;
  scoring: ScoringConfig;
  library: LibraryConfig;
  recallGate: RecallGatePolicy;
  pageBudgets: PageBudgetsConfig;
  maintenance: MaintenanceConfig;
  search: {
    matchRegex: {
      enabled: boolean;
      timeoutMs: number;
    };
  };
};

export type RedactedScoringConfig = Omit<ScoringConfig, "apiKey"> & {
  hasApiKey: boolean;
};

export type RedactedOcrConfig = Omit<OcrConfig, "apiKey"> & {
  hasApiKey: boolean;
};

export type RedactedMemorySagConfig = Omit<MemorySagConfig, "scoring" | "library"> & {
  scoring: RedactedScoringConfig;
  library: Omit<LibraryConfig, "ocr"> & { ocr: RedactedOcrConfig };
};

function normalizeOptionalNonEmpty(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  return trimmed === "" ? undefined : trimmed;
}

function validateOptionalBaseUrl(rawUrl: string | undefined, fieldPath: string): string | undefined {
  if (rawUrl === undefined) {
    return undefined;
  }
  const trimmed = rawUrl.trim();
  if (trimmed === "") {
    return undefined;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`${fieldPath} must be a valid URL`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`${fieldPath} must use http or https protocol`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`${fieldPath} must not embed credentials or userinfo`);
  }
  return trimmed;
}

function redactSecretField<T extends { apiKey?: string }>(
  section: T,
): Omit<T, "apiKey"> & { hasApiKey: boolean } {
  const { apiKey, ...rest } = section;
  return {
    ...rest,
    hasApiKey: Boolean(apiKey && apiKey.length > 0),
  };
}

/** Validate raw plugin configuration against TypeBox schema and normalize Phase 1 defaults. */
export function parsePluginConfig(raw: unknown): MemorySagConfig {
  const input = raw === undefined || raw === null ? {} : raw;
  if (typeof input !== "object" || Array.isArray(input)) {
    throw new Error("memory-sag configuration must be an object.");
  }
  if (!Check(PluginConfigSchema, input)) {
    const first = [...Errors(PluginConfigSchema, input)][0];
    const detail = first ? `${first.instancePath || "/"} ${first.message}` : "schema check failed";
    throw new Error(`Invalid memory-sag configuration: ${detail}`);
  }
  const value = input as RawPluginConfig;

  const scoringRaw = value.scoring ?? {};
  const libraryRaw = value.library ?? {};
  const ocrRaw = libraryRaw.ocr ?? {};
  const recallRaw = value.recallGate ?? {};
  const maintenanceRaw = value.maintenance ?? {};
  const matchRegexRaw = value.search?.matchRegex ?? {};

  const chunkChars = libraryRaw.chunkChars ?? DEFAULT_CHUNK_CHARS;
  const overlapChars = libraryRaw.overlapChars ?? DEFAULT_OVERLAP_CHARS;
  if (overlapChars >= chunkChars) {
    throw new Error("library.overlapChars must be strictly less than library.chunkChars.");
  }

  const scoringBaseUrl = validateOptionalBaseUrl(scoringRaw.baseUrl, "scoring.baseUrl");
  const scoringPath = normalizeOptionalNonEmpty(scoringRaw.path);
  const scoringApiKey = normalizeOptionalNonEmpty(scoringRaw.apiKey);
  const scoringModel = normalizeOptionalNonEmpty(scoringRaw.model);
  const ocrBaseUrl = validateOptionalBaseUrl(ocrRaw.baseUrl, "library.ocr.baseUrl");
  const ocrApiKey = normalizeOptionalNonEmpty(ocrRaw.apiKey);
  const ocrModel = normalizeOptionalNonEmpty(ocrRaw.model);

  const stores: Record<string, NamedStoreConfig> = {};
  for (const [key, store] of Object.entries(value.stores ?? {})) {
    stores[key] = {
      ...(store.label !== undefined ? { label: store.label } : {}),
      agents: [...store.agents],
    };
  }

  const mountedRoots: MountedRootConfig[] = (libraryRaw.mountedRoots ?? []).map((root) => ({
    id: root.id,
    path: root.path,
    ...(root.label !== undefined ? { label: root.label } : {}),
    ...(root.stores !== undefined ? { stores: [...root.stores] } : {}),
    ...(root.agents !== undefined ? { agents: [...root.agents] } : {}),
    excludeGlobs: [...(root.excludeGlobs ?? [])],
    enabled: root.enabled ?? true,
  }));

  const defaultTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const tz = maintenanceRaw.timezone?.trim();

  return {
    operatorRead: value.operatorRead ?? true,
    writesEnabled: value.writesEnabled ?? true,
    search: {
      matchRegex: {
        enabled: matchRegexRaw.enabled ?? false,
        timeoutMs: matchRegexRaw.timeoutMs ?? 500,
      },
    },
    stores,
    scoring: {
      provider: scoringRaw.provider ?? "auto",
      ...(scoringBaseUrl !== undefined ? { baseUrl: scoringBaseUrl } : {}),
      ...(scoringPath !== undefined ? { path: scoringPath } : {}),
      ...(scoringApiKey !== undefined ? { apiKey: scoringApiKey } : {}),
      ...(scoringModel !== undefined ? { model: scoringModel } : {}),
      allowPrivateNetwork: scoringRaw.allowPrivateNetwork ?? true,
      timeoutMs: scoringRaw.timeoutMs ?? DEFAULT_SCORING_TIMEOUT_MS,
      maxConcurrency: scoringRaw.maxConcurrency ?? DEFAULT_SCORING_MAX_CONCURRENCY,
      batchTokenBudget: scoringRaw.batchTokenBudget ?? DEFAULT_SCORING_BATCH_TOKEN_BUDGET,
    },
    library: {
      maxUploadBytes: libraryRaw.maxUploadBytes ?? DEFAULT_MAX_UPLOAD_BYTES,
      chunkChars,
      overlapChars,
      maxParsedTextBytes: libraryRaw.maxParsedTextBytes ?? DEFAULT_MAX_PARSED_TEXT_BYTES,
      prepareBudgetBytes: libraryRaw.prepareBudgetBytes ?? DEFAULT_PREPARE_BUDGET_BYTES,
      allowedMountBases: [...(libraryRaw.allowedMountBases ?? [])],
      mountedRoots,
      ocr: {
        enabled: ocrRaw.enabled ?? false,
        provider: ocrRaw.provider ?? "none",
        ...(ocrBaseUrl !== undefined ? { baseUrl: ocrBaseUrl } : {}),
        ...(ocrApiKey !== undefined ? { apiKey: ocrApiKey } : {}),
        ...(ocrModel !== undefined ? { model: ocrModel } : {}),
      },
    },
    recallGate: {
      mode: recallRaw.mode ?? "off",
      includeLibrary: recallRaw.includeLibrary ?? false,
      candidates: recallRaw.candidates ?? "keyword",
      highThreshold: recallRaw.highThreshold ?? 0.75,
      ...(recallRaw.mediumThreshold !== undefined
        ? { mediumThreshold: recallRaw.mediumThreshold }
        : {}),
      ...(recallRaw.skipHintBelow !== undefined ? { skipHintBelow: recallRaw.skipHintBelow } : {}),
      excerpts: recallRaw.excerpts ?? 4,
      excerptChars: recallRaw.excerptChars ?? 1000,
      pageChars: recallRaw.pageChars ?? 2800,
      timeoutMs: recallRaw.timeoutMs ?? DEFAULT_RECALL_GATE_TIMEOUT_MS,
      maxIndexChars: recallRaw.maxIndexChars ?? 24_000,
      maxCandidates: recallRaw.maxCandidates ?? 10,
    },
    pageBudgets: {
      hubPercentile: value.pageBudgets?.hubPercentile ?? DEFAULT_HUB_PERCENTILE,
    },
    maintenance: {
      enabled: maintenanceRaw.enabled ?? true,
      schedule: maintenanceRaw.schedule ?? DEFAULT_MAINTENANCE_SCHEDULE,
      timezone: tz && tz.length > 0 ? tz : defaultTimezone,
    },
  };
}

/** Strip raw API keys from parsed configuration for safe UI display or logging. */
export function redactConfigSecrets(cfg: MemorySagConfig): RedactedMemorySagConfig {
  return {
    ...cfg,
    scoring: redactSecretField(cfg.scoring),
    library: {
      ...cfg.library,
      ocr: redactSecretField(cfg.library.ocr),
    },
  };
}
