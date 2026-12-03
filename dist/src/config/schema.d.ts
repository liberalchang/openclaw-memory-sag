import { Type, type Static } from "typebox";
export declare const STORE_KEY_PATTERN = "^[a-z][a-z0-9-]{0,47}$";
export declare const AGENT_ID_PATTERN = "^[a-z][a-z0-9_-]{0,63}$";
export declare const NamedStoreSchema: Type.TObject<{
    label: Type.TOptional<Type.TString>;
    agents: Type.TArray<Type.TString>;
}>;
export declare const ScoringProviderSchema: Type.TUnion<[Type.TLiteral<"auto">, Type.TLiteral<"host-decisions">, Type.TLiteral<"rerank-http">, Type.TLiteral<"jev-http">, Type.TLiteral<"bm25-only">]>;
export declare const ScoringConfigSchema: Type.TObject<{
    provider: Type.TOptional<Type.TUnion<[Type.TLiteral<"auto">, Type.TLiteral<"host-decisions">, Type.TLiteral<"rerank-http">, Type.TLiteral<"jev-http">, Type.TLiteral<"bm25-only">]>>;
    baseUrl: Type.TOptional<Type.TString>;
    path: Type.TOptional<Type.TString>;
    apiKey: Type.TOptional<Type.TString>;
    model: Type.TOptional<Type.TString>;
    allowPrivateNetwork: Type.TOptional<Type.TBoolean>;
    timeoutMs: Type.TOptional<Type.TInteger>;
    maxConcurrency: Type.TOptional<Type.TInteger>;
    batchTokenBudget: Type.TOptional<Type.TInteger>;
}>;
export declare const MountedRootSchema: Type.TObject<{
    id: Type.TString;
    path: Type.TString;
    label: Type.TOptional<Type.TString>;
    stores: Type.TOptional<Type.TArray<Type.TString>>;
    agents: Type.TOptional<Type.TArray<Type.TString>>;
    excludeGlobs: Type.TOptional<Type.TArray<Type.TString>>;
    enabled: Type.TOptional<Type.TBoolean>;
}>;
export declare const OcrConfigSchema: Type.TObject<{
    enabled: Type.TOptional<Type.TBoolean>;
    provider: Type.TOptional<Type.TUnion<[Type.TLiteral<"none">, Type.TLiteral<"vlm-http">, Type.TLiteral<"ocr-http">]>>;
    baseUrl: Type.TOptional<Type.TString>;
    apiKey: Type.TOptional<Type.TString>;
    model: Type.TOptional<Type.TString>;
}>;
export declare const LibraryConfigSchema: Type.TObject<{
    maxUploadBytes: Type.TOptional<Type.TInteger>;
    chunkChars: Type.TOptional<Type.TInteger>;
    overlapChars: Type.TOptional<Type.TInteger>;
    maxParsedTextBytes: Type.TOptional<Type.TInteger>;
    prepareBudgetBytes: Type.TOptional<Type.TInteger>;
    allowedMountBases: Type.TOptional<Type.TArray<Type.TString>>;
    mountedRoots: Type.TOptional<Type.TArray<Type.TObject<{
        id: Type.TString;
        path: Type.TString;
        label: Type.TOptional<Type.TString>;
        stores: Type.TOptional<Type.TArray<Type.TString>>;
        agents: Type.TOptional<Type.TArray<Type.TString>>;
        excludeGlobs: Type.TOptional<Type.TArray<Type.TString>>;
        enabled: Type.TOptional<Type.TBoolean>;
    }>>>;
    ocr: Type.TOptional<Type.TObject<{
        enabled: Type.TOptional<Type.TBoolean>;
        provider: Type.TOptional<Type.TUnion<[Type.TLiteral<"none">, Type.TLiteral<"vlm-http">, Type.TLiteral<"ocr-http">]>>;
        baseUrl: Type.TOptional<Type.TString>;
        apiKey: Type.TOptional<Type.TString>;
        model: Type.TOptional<Type.TString>;
    }>>;
}>;
export declare const RecallGateConfigSchema: Type.TObject<{
    mode: Type.TOptional<Type.TUnion<[Type.TLiteral<"off">, Type.TLiteral<"shadow">, Type.TLiteral<"live">]>>;
    includeLibrary: Type.TOptional<Type.TBoolean>;
    candidates: Type.TOptional<Type.TUnion<[Type.TLiteral<"keyword">, Type.TLiteral<"model">]>>;
    highThreshold: Type.TOptional<Type.TNumber>;
    mediumThreshold: Type.TOptional<Type.TNumber>;
    skipHintBelow: Type.TOptional<Type.TNumber>;
    excerpts: Type.TOptional<Type.TInteger>;
    excerptChars: Type.TOptional<Type.TInteger>;
    pageChars: Type.TOptional<Type.TInteger>;
    timeoutMs: Type.TOptional<Type.TInteger>;
    maxIndexChars: Type.TOptional<Type.TInteger>;
    maxCandidates: Type.TOptional<Type.TInteger>;
}>;
export declare const PageBudgetsConfigSchema: Type.TObject<{
    hubPercentile: Type.TOptional<Type.TNumber>;
}>;
export declare const MaintenanceConfigSchema: Type.TObject<{
    enabled: Type.TOptional<Type.TBoolean>;
    schedule: Type.TOptional<Type.TString>;
    timezone: Type.TOptional<Type.TString>;
}>;
export declare const PluginConfigSchema: Type.TObject<{
    operatorRead: Type.TOptional<Type.TBoolean>;
    writesEnabled: Type.TOptional<Type.TBoolean>;
    stores: Type.TOptional<Type.TRecord<"^.*$", Type.TObject<{
        label: Type.TOptional<Type.TString>;
        agents: Type.TArray<Type.TString>;
    }>>>;
    scoring: Type.TOptional<Type.TObject<{
        provider: Type.TOptional<Type.TUnion<[Type.TLiteral<"auto">, Type.TLiteral<"host-decisions">, Type.TLiteral<"rerank-http">, Type.TLiteral<"jev-http">, Type.TLiteral<"bm25-only">]>>;
        baseUrl: Type.TOptional<Type.TString>;
        path: Type.TOptional<Type.TString>;
        apiKey: Type.TOptional<Type.TString>;
        model: Type.TOptional<Type.TString>;
        allowPrivateNetwork: Type.TOptional<Type.TBoolean>;
        timeoutMs: Type.TOptional<Type.TInteger>;
        maxConcurrency: Type.TOptional<Type.TInteger>;
        batchTokenBudget: Type.TOptional<Type.TInteger>;
    }>>;
    library: Type.TOptional<Type.TObject<{
        maxUploadBytes: Type.TOptional<Type.TInteger>;
        chunkChars: Type.TOptional<Type.TInteger>;
        overlapChars: Type.TOptional<Type.TInteger>;
        maxParsedTextBytes: Type.TOptional<Type.TInteger>;
        prepareBudgetBytes: Type.TOptional<Type.TInteger>;
        allowedMountBases: Type.TOptional<Type.TArray<Type.TString>>;
        mountedRoots: Type.TOptional<Type.TArray<Type.TObject<{
            id: Type.TString;
            path: Type.TString;
            label: Type.TOptional<Type.TString>;
            stores: Type.TOptional<Type.TArray<Type.TString>>;
            agents: Type.TOptional<Type.TArray<Type.TString>>;
            excludeGlobs: Type.TOptional<Type.TArray<Type.TString>>;
            enabled: Type.TOptional<Type.TBoolean>;
        }>>>;
        ocr: Type.TOptional<Type.TObject<{
            enabled: Type.TOptional<Type.TBoolean>;
            provider: Type.TOptional<Type.TUnion<[Type.TLiteral<"none">, Type.TLiteral<"vlm-http">, Type.TLiteral<"ocr-http">]>>;
            baseUrl: Type.TOptional<Type.TString>;
            apiKey: Type.TOptional<Type.TString>;
            model: Type.TOptional<Type.TString>;
        }>>;
    }>>;
    recallGate: Type.TOptional<Type.TObject<{
        mode: Type.TOptional<Type.TUnion<[Type.TLiteral<"off">, Type.TLiteral<"shadow">, Type.TLiteral<"live">]>>;
        includeLibrary: Type.TOptional<Type.TBoolean>;
        candidates: Type.TOptional<Type.TUnion<[Type.TLiteral<"keyword">, Type.TLiteral<"model">]>>;
        highThreshold: Type.TOptional<Type.TNumber>;
        mediumThreshold: Type.TOptional<Type.TNumber>;
        skipHintBelow: Type.TOptional<Type.TNumber>;
        excerpts: Type.TOptional<Type.TInteger>;
        excerptChars: Type.TOptional<Type.TInteger>;
        pageChars: Type.TOptional<Type.TInteger>;
        timeoutMs: Type.TOptional<Type.TInteger>;
        maxIndexChars: Type.TOptional<Type.TInteger>;
        maxCandidates: Type.TOptional<Type.TInteger>;
    }>>;
    pageBudgets: Type.TOptional<Type.TObject<{
        hubPercentile: Type.TOptional<Type.TNumber>;
    }>>;
    maintenance: Type.TOptional<Type.TObject<{
        enabled: Type.TOptional<Type.TBoolean>;
        schedule: Type.TOptional<Type.TString>;
        timezone: Type.TOptional<Type.TString>;
    }>>;
}>;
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
};
export type RedactedScoringConfig = Omit<ScoringConfig, "apiKey"> & {
    hasApiKey: boolean;
};
export type RedactedOcrConfig = Omit<OcrConfig, "apiKey"> & {
    hasApiKey: boolean;
};
export type RedactedMemorySagConfig = Omit<MemorySagConfig, "scoring" | "library"> & {
    scoring: RedactedScoringConfig;
    library: Omit<LibraryConfig, "ocr"> & {
        ocr: RedactedOcrConfig;
    };
};
/** Validate raw plugin configuration against TypeBox schema and normalize Phase 1 defaults. */
export declare function parsePluginConfig(raw: unknown): MemorySagConfig;
/** Strip raw API keys from parsed configuration for safe UI display or logging. */
export declare function redactConfigSecrets(cfg: MemorySagConfig): RedactedMemorySagConfig;
//# sourceMappingURL=schema.d.ts.map