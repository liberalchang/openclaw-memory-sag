import { AccessDeniedError, type VaultAccess } from "../access.js";
import type { EvidenceAnchorRow } from "../evidence/anchor.js";
import type { LibraryClient } from "../library/client.js";
import type { HydratedLibraryChunk, LibraryFileSummary } from "../library/storage.js";
import type { StorageClient } from "../storage/client.js";
import type { FtsMatchMode } from "../storage/fts-utils.js";
import type { VaultFtsSearchInput, VaultHydratedChunk } from "../storage/host.js";
import { stripDiacritics } from "../storage/state-schema.js";
import { matchLinesInAuthorizedFiles, type MatchHit, type ReadableTarget } from "./match.js";
import { runSag2DeepSearch, type Sag2Candidate, type Sag2SearchTrace } from "./sag2.js";
import { createScorer, type Scorer, type ScorerBackend } from "./scorer.js";

export type FederatedSearchScope = "all" | "vault" | "library";
export type FederatedSearchMode = "fast" | "deep" | "match";

export type AnchorWarningBadge = {
  anchorId: string;
  recordId: string;
  sourceKind: "vault" | "library";
  sourceId: string;
  path: string;
  state: "missing" | "unverified";
  quote: string;
  label: string;
};

export type FederatedSearchHit = {
  chunkId: string;
  sourceKind: "vault" | "library";
  sourceId: string;
  title: string;
  heading: string;
  path: string;
  startLine: number;
  endLine: number;
  startByte?: number;
  endByte?: number;
  sourceHash?: string;
  sha256?: string;
  filename?: string;
  page?: number;
  sheet?: string;
  text: string;
  score: number;
  bm25?: number;
  supersededBy?: string;
  via?: string;
  hopFound?: number;
  protected?: boolean;
  viaTerms?: string[];
  contextBefore?: string[];
  contextAfter?: string[];
  hasEvidenceWarning?: boolean;
  anchorWarnings?: AnchorWarningBadge[];
};

export type FederatedSearchRequest = {
  query: string;
  scope?: FederatedSearchScope;
  mode?: FederatedSearchMode;
  ftsMode?: FtsMatchMode;
  // Vault-only filters (exclude Library when combined with scope="all")
  kind?: string;
  type?: string;
  tag?: string;
  lifecycle?: string;
  assertionOrigin?: string;
  assertion_origin?: string;
  occurredAt?: string;
  occurred_at?: string;
  occurredAfter?: string;
  occurredBefore?: string;
  occurredAfterMs?: number;
  occurredBeforeMs?: number;
  dueAt?: string;
  due_at?: string;
  dueAfter?: string;
  dueBefore?: string;
  dueAfterMs?: number;
  dueBeforeMs?: number;
  includeHistory?: boolean;
  // Shared updated_at range filter (applies to both Vault and Library)
  updatedAfterMs?: number;
  updatedBeforeMs?: number;
  // Pagination & SAG2 params
  limit?: number;
  offset?: number;
  candidateK?: number;
  seedK?: number;
  expansionTermLimit?: number;
  maxHops?: number;
  topK?: number;
  diversify?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
  // Match mode options
  regex?: boolean;
  ignoreCase?: boolean;
  wholeWord?: boolean;
  beforeLines?: number;
  afterLines?: number;
  contextLines?: number;
};

export type FederatedSearchResult = {
  hits: FederatedSearchHit[];
  mode: FederatedSearchMode;
  scope: FederatedSearchScope;
  backend: ScorerBackend;
  degraded: boolean;
  degradedReason?: string;
  trace?: Sag2SearchTrace;
  hasMore?: boolean;
};

type GenericRawHit = {
  chunkId: string;
  sourceKind: "vault" | "library";
  sourceId?: string;
  title: string;
  heading?: string;
  path?: string;
  startLine?: number;
  endLine?: number;
  startByte?: number;
  endByte?: number;
  sourceHash?: string;
  sha256?: string;
  filename?: string;
  page?: number;
  sheet?: string;
  text?: string;
  score?: number;
  bm25?: number;
  supersededBy?: string;
};

export type FederatedSearchDeps = {
  storageClient?: Pick<
    StorageClient,
    "searchFts" | "getVocabulary" | "listReadableTargets" | "listEvidenceAnchors"
  >;
  libraryClient?: Pick<
    LibraryClient,
    "searchFts" | "getVocabulary" | "listReadableTargets"
  > & {
    listFiles?: LibraryClient["listFiles"];
  };
  scorer?: Scorer;
  searchVault?: (
    access: VaultAccess,
    input: VaultFtsSearchInput,
  ) => Promise<ReadonlyArray<GenericRawHit>>;
  searchLibrary?: (input: {
    query: string;
    storeKey?: string;
    agentId?: string;
    mode?: FtsMatchMode;
    limit?: number;
    offset?: number;
    updatedAfterMs?: number;
    updatedBeforeMs?: number;
    canReadLibrary?: boolean;
  }) => Promise<ReadonlyArray<GenericRawHit>>;
  getVaultVocabulary?: (
    access: VaultAccess,
    opts?: { prefix?: string; folded?: string; limit?: number },
  ) => Promise<Array<{ term: string; foldedTerm: string; df: number }>>;
  getLibraryVocabulary?: (opts?: {
    prefix?: string;
    folded?: string;
    limit?: number;
    canReadLibrary?: boolean;
    storeKey?: string;
    agentId?: string;
  }) => Promise<Array<{ term: string; foldedTerm: string; df: number }>>;
  listVaultTargets?: (access: VaultAccess) => Promise<ReadableTarget[]>;
  listLibraryTargets?: (opts?: {
    storeKey?: string;
    agentId?: string;
    canReadLibrary?: boolean;
  }) => Promise<ReadableTarget[]>;
  listLibraryFiles?: (opts?: {
    storeKey?: string;
    agentId?: string;
    canReadLibrary?: boolean;
  }) => Promise<Array<Pick<LibraryFileSummary, "filename" | "relPath" | "parseStatus">>>;
  lookupCorpusTitles?: (
    access: VaultAccess,
    includeLibrary: boolean,
  ) => Promise<string[]> | string[];
  listEvidenceAnchors?: (
    access: VaultAccess,
    opts?: { recordId?: string; recordIds?: readonly string[] },
  ) => Promise<EvidenceAnchorRow[]>;
  getTotalChunks?: (access: VaultAccess, includeLibrary: boolean) => Promise<number>;
};

export function hasVaultOnlyFilters(req: FederatedSearchRequest): boolean {
  return Boolean(
    req.kind ||
      req.type ||
      req.tag ||
      req.lifecycle ||
      req.assertionOrigin ||
      req.assertion_origin ||
      req.occurredAt ||
      req.occurred_at ||
      req.occurredAfter ||
      req.occurredBefore ||
      req.occurredAfterMs !== undefined ||
      req.occurredBeforeMs !== undefined ||
      req.dueAt ||
      req.due_at ||
      req.dueAfter ||
      req.dueBefore ||
      req.dueAfterMs !== undefined ||
      req.dueBeforeMs !== undefined,
  );
}

function normalizeRawHit(raw: GenericRawHit): FederatedSearchHit {
  const score = typeof raw.score === "number" && Number.isFinite(raw.score) ? raw.score : 0;
  return {
    chunkId: raw.chunkId,
    sourceKind: raw.sourceKind,
    sourceId: raw.sourceId ?? raw.chunkId,
    title: raw.title,
    heading: raw.heading ?? "",
    path: raw.path ?? "",
    startLine: raw.startLine ?? 1,
    endLine: raw.endLine ?? 1,
    ...(raw.startByte !== undefined ? { startByte: raw.startByte } : {}),
    ...(raw.endByte !== undefined ? { endByte: raw.endByte } : {}),
    ...(raw.sourceHash !== undefined ? { sourceHash: raw.sourceHash } : {}),
    ...(raw.sha256 !== undefined ? { sha256: raw.sha256 } : {}),
    ...(raw.filename !== undefined ? { filename: raw.filename } : {}),
    ...(raw.page !== undefined ? { page: raw.page } : {}),
    ...(raw.sheet !== undefined ? { sheet: raw.sheet } : {}),
    text: raw.text ?? "",
    score,
    ...(raw.bm25 !== undefined ? { bm25: raw.bm25 } : {}),
    ...(raw.supersededBy ? { supersededBy: raw.supersededBy, via: raw.supersededBy } : {}),
  };
}

function toSag2Candidate(hit: FederatedSearchHit): Sag2Candidate {
  return {
    id: hit.chunkId,
    chunkId: hit.chunkId,
    sourceKind: hit.sourceKind,
    sourceId: hit.sourceId,
    title: hit.title,
    heading: hit.heading,
    path: hit.path,
    startLine: hit.startLine,
    endLine: hit.endLine,
    ...(hit.startByte !== undefined ? { startByte: hit.startByte } : {}),
    ...(hit.endByte !== undefined ? { endByte: hit.endByte } : {}),
    ...(hit.sourceHash !== undefined ? { sourceHash: hit.sourceHash } : {}),
    ...(hit.sha256 !== undefined ? { sha256: hit.sha256 } : {}),
    ...(hit.page !== undefined ? { page: hit.page } : {}),
    ...(hit.sheet !== undefined ? { sheet: hit.sheet } : {}),
    text: hit.text,
    score: hit.score,
    bm25Score: hit.score,
    ...(hit.supersededBy ? { supersededBy: hit.supersededBy, via: hit.via } : {}),
  };
}

function fromSag2Candidate(c: Sag2Candidate): FederatedSearchHit {
  return {
    chunkId: c.chunkId ?? c.id,
    sourceKind: c.sourceKind,
    sourceId: c.sourceId,
    title: c.title,
    heading: c.heading,
    path: c.path,
    startLine: c.startLine,
    endLine: c.endLine,
    ...(c.startByte !== undefined ? { startByte: c.startByte } : {}),
    ...(c.endByte !== undefined ? { endByte: c.endByte } : {}),
    ...(c.sourceHash !== undefined ? { sourceHash: c.sourceHash } : {}),
    ...(c.sha256 !== undefined ? { sha256: c.sha256 } : {}),
    ...(c.page !== undefined ? { page: c.page } : {}),
    ...(c.sheet !== undefined ? { sheet: c.sheet } : {}),
    text: c.text,
    score: c.score,
    ...(c.supersededBy ? { supersededBy: c.supersededBy, via: c.via ?? c.supersededBy } : {}),
    ...(c.hopFound !== undefined ? { hopFound: c.hopFound } : {}),
    ...(c.protected !== undefined ? { protected: c.protected } : {}),
    ...(c.viaTerms ? { viaTerms: c.viaTerms } : {}),
  };
}

function fromMatchHit(m: MatchHit): FederatedSearchHit {
  return {
    chunkId: `${m.id}:${m.lineNumber}`,
    sourceKind: m.sourceKind,
    sourceId: m.id,
    title: m.title,
    heading: "",
    path: m.path,
    startLine: m.lineNumber,
    endLine: m.lineNumber,
    text: m.line,
    score: 1,
    contextBefore: m.contextBefore,
    contextAfter: m.contextAfter,
  };
}

function canCallerReadLibrary(access: VaultAccess | undefined): boolean {
  return Boolean(
    access &&
      typeof access === "object" &&
      (access as { canReadLibrary?: unknown }).canReadLibrary === true,
  );
}

function parseDateBoundMs(
  value: string | number | undefined,
  bound: "start" | "end",
): number | undefined {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const iso = bound === "start" ? `${trimmed}T00:00:00.000Z` : `${trimmed}T23:59:59.999Z`;
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? ms : undefined;
  }
  if (/^\d+$/.test(trimmed)) {
    const ms = Number(trimmed);
    return Number.isFinite(ms) ? ms : undefined;
  }
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : undefined;
}

function slicePage<T>(
  items: readonly T[],
  offset: number,
  limit: number,
): { paged: T[]; hasMore: boolean } {
  const end = offset + limit;
  return {
    paged: items.slice(offset, end),
    hasMore: items.length > end,
  };
}

/**
 * Cross-layer federated retrieval orchestrator unifying Vault (`StorageClient`)
 * and authorized shared Library (`LibraryClient`) across `fast`, `deep` (SAG2 V10),
 * and `match` modes, enforcing Vault-only filter exclusion and anchor warning badges.
 */
export class FederatedSearchEngine {
  private readonly deps: FederatedSearchDeps;

  constructor(deps: FederatedSearchDeps) {
    this.deps = deps;
  }

  /**
   * Look up `missing` / `unverified` `evidence_anchors` warnings for Vault record IDs
   * while keeping cited Vault records `active` and recallable.
   */
  async resolveAnchorWarnings(
    access: VaultAccess,
    recordIds: readonly string[],
  ): Promise<Map<string, AnchorWarningBadge[]>> {
    const warnings = new Map<string, AnchorWarningBadge[]>();
    const targetIds = new Set(recordIds.filter(Boolean));
    if (targetIds.size === 0) {
      return warnings;
    }

    const listAnchors =
      this.deps.listEvidenceAnchors ??
      (this.deps.storageClient
        ? (a: VaultAccess) =>
            this.deps.storageClient!.listEvidenceAnchors(a, { recordIds: [...targetIds] })
        : undefined);
    if (!listAnchors) {
      return warnings;
    }

    const rows = await listAnchors(access, { recordIds: [...targetIds] });
    for (const row of rows) {
      if (!row.recordId || !targetIds.has(row.recordId)) {
        continue;
      }
      if (row.state !== "missing" && row.state !== "unverified") {
        continue;
      }
      const badge: AnchorWarningBadge = {
        anchorId: row.anchorId,
        recordId: row.recordId,
        sourceKind: row.sourceKind,
        sourceId: row.sourceId,
        path: row.path,
        state: row.state,
        quote: row.quote,
        label: row.state === "missing" ? "外部证据已缺失" : "外部证据未校验",
      };
      const list = warnings.get(row.recordId);
      if (list) {
        list.push(badge);
      } else {
        warnings.set(row.recordId, [badge]);
      }
    }

    return warnings;
  }

  private async enrichVaultHitsWithWarnings(
    access: VaultAccess,
    hits: FederatedSearchHit[],
  ): Promise<FederatedSearchHit[]> {
    const vaultIds = hits.filter((h) => h.sourceKind === "vault").map((h) => h.sourceId);
    if (vaultIds.length === 0) {
      return hits;
    }
    const warningMap = await this.resolveAnchorWarnings(access, vaultIds);
    if (warningMap.size === 0) {
      return hits;
    }
    return hits.map((hit) => {
      if (hit.sourceKind !== "vault") {
        return hit;
      }
      const badges = warningMap.get(hit.sourceId);
      if (!badges || badges.length === 0) {
        return hit;
      }
      return {
        ...hit,
        hasEvidenceWarning: true,
        anchorWarnings: badges,
      };
    });
  }

  private resolveSearchFns() {
    const searchVault =
      this.deps.searchVault ??
      (this.deps.storageClient
        ? (a: VaultAccess, input: VaultFtsSearchInput) => this.deps.storageClient!.searchFts(a, input)
        : undefined);

    const searchLibrary =
      this.deps.searchLibrary ??
      (this.deps.libraryClient
        ? (input: Parameters<LibraryClient["searchFts"]>[0]) =>
            this.deps.libraryClient!.searchFts(input)
        : undefined);

    return { searchVault, searchLibrary };
  }

  /** Execute federated `fast`, `deep`, or `match` search across authorized Vault & Library layers. */
  async search(
    access: VaultAccess,
    req: FederatedSearchRequest,
  ): Promise<FederatedSearchResult> {
    if (access && typeof access === "object" && typeof access.assertCurrent === "function") {
      access.assertCurrent();
    }

    const scope: FederatedSearchScope = req.scope ?? "all";
    const mode: FederatedSearchMode = req.mode ?? "fast";
    const vaultOnlyFiltered = hasVaultOnlyFilters(req);
    const libraryAuthorized = canCallerReadLibrary(access);

    if (scope === "library" && !libraryAuthorized) {
      throw new AccessDeniedError(
        "Library access denied: caller lacks canReadLibrary=true authorization.",
      );
    }

    const includeVault = scope === "all" || scope === "vault";
    const includeLibrary =
      (scope === "all" || scope === "library") && libraryAuthorized && !vaultOnlyFiltered;

    if (scope === "library" && vaultOnlyFiltered) {
      return {
        hits: [],
        mode,
        scope,
        backend: "bm25-only",
        degraded: false,
        hasMore: false,
      };
    }

    if (mode === "match") {
      return this.runMatchSearch(access, req, { scope, includeVault, includeLibrary });
    }

    if (mode === "deep") {
      return this.runDeepSearch(access, req, { scope, includeVault, includeLibrary });
    }

    return this.runFastSearch(access, req, { scope, includeVault, includeLibrary });
  }

  private resolveTargetFns() {
    const listVaultTargets =
      this.deps.listVaultTargets ??
      (this.deps.storageClient
        ? (a: VaultAccess) => this.deps.storageClient!.listReadableTargets(a)
        : undefined);
    const listLibraryTargets =
      this.deps.listLibraryTargets ??
      (this.deps.libraryClient
        ? (opts?: { storeKey?: string; agentId?: string; canReadLibrary?: boolean }) =>
            this.deps.libraryClient!.listReadableTargets(opts)
        : undefined);
    const listLibraryFiles =
      this.deps.listLibraryFiles ??
      (this.deps.libraryClient?.listFiles
        ? (opts?: { storeKey?: string; agentId?: string; canReadLibrary?: boolean }) =>
            this.deps.libraryClient!.listFiles!(opts)
        : undefined);
    return { listVaultTargets, listLibraryTargets, listLibraryFiles };
  }

  private buildVaultInput(req: FederatedSearchRequest, limit: number, offset: number): VaultFtsSearchInput {
    const exactOccurred = req.occurredAt ?? req.occurred_at;
    const occurredAfterMs =
      req.occurredAfterMs ??
      parseDateBoundMs(req.occurredAfter, "start") ??
      parseDateBoundMs(exactOccurred, "start");
    const occurredBeforeMs =
      req.occurredBeforeMs ??
      parseDateBoundMs(req.occurredBefore, "end") ??
      parseDateBoundMs(exactOccurred, "end");

    const exactDue = req.dueAt ?? req.due_at;
    const dueAfterMs =
      req.dueAfterMs ??
      parseDateBoundMs(req.dueAfter, "start") ??
      parseDateBoundMs(exactDue, "start");
    const dueBeforeMs =
      req.dueBeforeMs ??
      parseDateBoundMs(req.dueBefore, "end") ??
      parseDateBoundMs(exactDue, "end");

    return {
      query: req.query,
      mode: req.ftsMode,
      ...(req.kind ? { kind: req.kind } : {}),
      ...(req.type ? { type: req.type } : {}),
      ...(req.tag ? { tag: req.tag } : {}),
      ...(req.lifecycle ? { lifecycle: req.lifecycle } : {}),
      ...(req.assertionOrigin || req.assertion_origin
        ? { assertionOrigin: req.assertionOrigin ?? req.assertion_origin }
        : {}),
      ...(occurredAfterMs !== undefined ? { occurredAfterMs } : {}),
      ...(occurredBeforeMs !== undefined ? { occurredBeforeMs } : {}),
      ...(dueAfterMs !== undefined ? { dueAfterMs } : {}),
      ...(dueBeforeMs !== undefined ? { dueBeforeMs } : {}),
      ...(req.updatedAfterMs !== undefined ? { updatedAfterMs: req.updatedAfterMs } : {}),
      ...(req.updatedBeforeMs !== undefined ? { updatedBeforeMs: req.updatedBeforeMs } : {}),
      ...(req.includeHistory !== undefined ? { includeHistory: req.includeHistory } : {}),
      groupBySourceId: true,
      limit,
      offset,
    };
  }

  private buildLibraryInput(
    access: VaultAccess,
    req: FederatedSearchRequest,
    limit: number,
    offset: number,
  ) {
    return {
      query: req.query,
      ...(access?.storeKey ? { storeKey: access.storeKey } : {}),
      ...(access?.agentId ? { agentId: access.agentId } : {}),
      mode: req.ftsMode,
      limit,
      offset,
      ...(req.updatedAfterMs !== undefined ? { updatedAfterMs: req.updatedAfterMs } : {}),
      ...(req.updatedBeforeMs !== undefined ? { updatedBeforeMs: req.updatedBeforeMs } : {}),
      canReadLibrary: canCallerReadLibrary(access),
    };
  }

  private async runFastSearch(
    access: VaultAccess,
    req: FederatedSearchRequest,
    flags: { scope: FederatedSearchScope; includeVault: boolean; includeLibrary: boolean },
  ): Promise<FederatedSearchResult> {
    const { searchVault, searchLibrary } = this.resolveSearchFns();
    const limit = Math.max(1, Math.floor(req.limit ?? 20));
    const offset = Math.max(0, Math.floor(req.offset ?? 0));
    const fetchWindow = offset + limit + 1;

    const [vaultRaw, libRaw] = await Promise.all([
      flags.includeVault && searchVault
        ? searchVault(access, this.buildVaultInput(req, fetchWindow, 0))
        : Promise.resolve([]),
      flags.includeLibrary && searchLibrary
        ? searchLibrary(this.buildLibraryInput(access, req, fetchWindow, 0))
        : Promise.resolve([]),
    ]);

    const merged = [...vaultRaw.map(normalizeRawHit), ...libRaw.map(normalizeRawHit)];
    // Do not add a chunkId tie-break here: each source already returns its hits in a
    // deterministic total order (bm25, updated_ms DESC, chunk_id). Re-sorting ties by
    // chunkId would break the prefix property of a truncated window, so page 2 could
    // repeat items from page 1 once the fetch window widens. A stable sort preserves
    // the per-source order and therefore offset pagination.
    merged.sort((a, b) => b.score - a.score || (a.bm25 ?? 0) - (b.bm25 ?? 0));
    const { paged, hasMore } = slicePage(merged, offset, limit);
    const enriched = await this.enrichVaultHitsWithWarnings(access, paged);

    return {
      hits: enriched,
      mode: "fast",
      scope: flags.scope,
      backend: "bm25-only",
      degraded: false,
      hasMore,
    };
  }

  private async runDeepSearch(
    access: VaultAccess,
    req: FederatedSearchRequest,
    flags: { scope: FederatedSearchScope; includeVault: boolean; includeLibrary: boolean },
  ): Promise<FederatedSearchResult> {
    const { searchVault, searchLibrary } = this.resolveSearchFns();
    const scorer =
      this.deps.scorer ?? createScorer({ provider: "bm25-only" });

    const getVaultVocab =
      this.deps.getVaultVocabulary ??
      (this.deps.storageClient
        ? (a: VaultAccess, opts?: { prefix?: string; folded?: string; limit?: number }) =>
            this.deps.storageClient!.getVocabulary(a, opts)
        : undefined);
    const getLibVocab =
      this.deps.getLibraryVocabulary ??
      (this.deps.libraryClient
        ? (opts?: {
            prefix?: string;
            folded?: string;
            limit?: number;
            canReadLibrary?: boolean;
            storeKey?: string;
            agentId?: string;
          }) => this.deps.libraryClient!.getVocabulary(opts)
        : undefined);

    const vocabCache = new Map<string, Array<{ term: string; foldedTerm: string; df: number }>>();
    const lookupVocabulary = async (foldedTerm: string) => {
      if (vocabCache.has(foldedTerm)) {
        return vocabCache.get(foldedTerm)!;
      }
      const libraryAuthorized = canCallerReadLibrary(access);
      const [vRows, lRows] = await Promise.all([
        flags.includeVault && getVaultVocab
          ? getVaultVocab(access, { folded: foldedTerm, limit: 100 })
          : Promise.resolve([]),
        flags.includeLibrary && libraryAuthorized && getLibVocab
          ? getLibVocab({
              folded: foldedTerm,
              limit: 100,
              canReadLibrary: libraryAuthorized,
              ...(access?.storeKey ? { storeKey: access.storeKey } : {}),
              ...(access?.agentId ? { agentId: access.agentId } : {}),
            })
          : Promise.resolve([]),
      ]);
      const byTerm = new Map<string, { term: string; foldedTerm: string; df: number }>();
      for (const row of [...vRows, ...lRows]) {
        const existing = byTerm.get(row.term);
        if (existing) {
          existing.df += row.df;
        } else {
          byTerm.set(row.term, { ...row });
        }
      }
      const merged = [...byTerm.values()];
      vocabCache.set(foldedTerm, merged);
      return merged;
    };

    const dfLookup = async (term: string): Promise<number> => {
      const folded = stripDiacritics(term);
      const entries = await lookupVocabulary(folded);
      const lower = term.toLowerCase();
      const exact = entries.find((e) => e.term.toLowerCase() === lower);
      return exact ? exact.df : 1;
    };

    const lookupCorpusTitles = this.deps.lookupCorpusTitles
      ? () => this.deps.lookupCorpusTitles!(access, flags.includeLibrary)
      : async () => {
          const libraryAuthorized = canCallerReadLibrary(access);
          const { listVaultTargets, listLibraryTargets, listLibraryFiles } = this.resolveTargetFns();
          const [vaultTargets, libTargets, libFiles] = await Promise.all([
            flags.includeVault && listVaultTargets
              ? listVaultTargets(access)
              : Promise.resolve([] as ReadableTarget[]),
            flags.includeLibrary && libraryAuthorized && listLibraryTargets
              ? listLibraryTargets({
                  ...(access?.storeKey ? { storeKey: access.storeKey } : {}),
                  ...(access?.agentId ? { agentId: access.agentId } : {}),
                  canReadLibrary: libraryAuthorized,
                })
              : Promise.resolve([] as ReadableTarget[]),
            flags.includeLibrary && libraryAuthorized && listLibraryFiles
              ? listLibraryFiles({
                  ...(access?.storeKey ? { storeKey: access.storeKey } : {}),
                  ...(access?.agentId ? { agentId: access.agentId } : {}),
                  canReadLibrary: libraryAuthorized,
                })
              : Promise.resolve([]),
          ]);
          const titles = new Set<string>();
          for (const t of [...vaultTargets, ...libTargets]) {
            if (t.title?.trim()) {
              titles.add(t.title.trim());
            }
          }
          for (const f of libFiles) {
            if (f.filename?.trim()) {
              const name = f.filename.trim();
              titles.add(name);
              const stem = name.replace(/\.[a-z0-9]{1,8}$/i, "").trim();
              if (stem && stem !== name) {
                titles.add(stem);
              }
            }
          }
          return [...titles];
        };

    const limit = Math.max(1, Math.floor(req.limit ?? req.topK ?? 20));
    const offset = Math.max(0, Math.floor(req.offset ?? 0));
    const probeTopK = offset + limit + 1;
    const candidateK = Math.max(req.candidateK ?? 50, probeTopK);

    const sag2Result = await runSag2DeepSearch({
      query: req.query,
      scorer,
      candidateK,
      seedK: req.seedK,
      expansionTermLimit: req.expansionTermLimit,
      maxHops: req.maxHops,
      topK: probeTopK,
      diversify: req.diversify ?? false,
      timeoutMs: req.timeoutMs,
      signal: req.signal,
      lookupVocabulary,
      dfLookup,
      lookupCorpusTitles,
      totalChunks: this.deps.getTotalChunks
        ? () => this.deps.getTotalChunks!(access, flags.includeLibrary)
        : undefined,
      searchFts: async ({ query, mode, limit: ftsLimit }) => {
        const subReq: FederatedSearchRequest = { ...req, query, ftsMode: mode };
        const [vaultRaw, libRaw] = await Promise.all([
          flags.includeVault && searchVault
            ? searchVault(access, this.buildVaultInput(subReq, ftsLimit, 0))
            : Promise.resolve([]),
          flags.includeLibrary && searchLibrary
            ? searchLibrary(this.buildLibraryInput(access, subReq, ftsLimit, 0))
            : Promise.resolve([]),
        ]);
        const merged = [...vaultRaw.map(normalizeRawHit), ...libRaw.map(normalizeRawHit)];
        merged.sort((a, b) => b.score - a.score || (a.bm25 ?? 0) - (b.bm25 ?? 0));
        return merged.slice(0, ftsLimit).map(toSag2Candidate);
      },
    });

    const { paged, hasMore } = slicePage(sag2Result.hits, offset, limit);
    const converted = paged.map(fromSag2Candidate);
    const enriched = await this.enrichVaultHitsWithWarnings(access, converted);

    return {
      hits: enriched,
      mode: "deep",
      scope: flags.scope,
      backend: sag2Result.backend,
      degraded: sag2Result.degraded,
      ...(sag2Result.degradedReason ? { degradedReason: sag2Result.degradedReason } : {}),
      trace: sag2Result.trace,
      hasMore,
    };
  }

  private async runMatchSearch(
    access: VaultAccess,
    req: FederatedSearchRequest,
    flags: { scope: FederatedSearchScope; includeVault: boolean; includeLibrary: boolean },
  ): Promise<FederatedSearchResult> {
    const libraryAuthorized = canCallerReadLibrary(access);
    const { listVaultTargets, listLibraryTargets } = this.resolveTargetFns();

    const [vaultTargets, libTargets] = await Promise.all([
      flags.includeVault && listVaultTargets
        ? listVaultTargets(access)
        : Promise.resolve([] as ReadableTarget[]),
      flags.includeLibrary && libraryAuthorized && listLibraryTargets
        ? listLibraryTargets({
            ...(access?.storeKey ? { storeKey: access.storeKey } : {}),
            ...(access?.agentId ? { agentId: access.agentId } : {}),
            canReadLibrary: libraryAuthorized,
          })
        : Promise.resolve([] as ReadableTarget[]),
    ]);

    const limit = Math.max(1, Math.floor(req.limit ?? 20));
    const offset = Math.max(0, Math.floor(req.offset ?? 0));
    const fetchWindow = offset + limit + 1;

    const matchHits = await matchLinesInAuthorizedFiles(
      [...vaultTargets, ...libTargets],
      req.query,
      {
        regex: req.regex,
        ignoreCase: req.ignoreCase,
        wholeWord: req.wholeWord,
        beforeLines: req.beforeLines,
        afterLines: req.afterLines,
        contextLines: req.contextLines,
        limit: fetchWindow,
      },
    );

    const { paged, hasMore } = slicePage(matchHits, offset, limit);
    const enriched = await this.enrichVaultHitsWithWarnings(
      access,
      paged.map(fromMatchHit),
    );
    return {
      hits: enriched,
      mode: "match",
      scope: flags.scope,
      backend: "bm25-only",
      degraded: false,
      hasMore,
    };
  }
}
