import type { DecisionQuestionV2, DecisionRuntimeV2 } from "openclaw/plugin-sdk/decisions";
import { pinnedFetch, type PinnedFetchInit } from "../client/pinned-fetch.js";
import {
  DEFAULT_SCORING_BATCH_TOKEN_BUDGET,
  DEFAULT_SCORING_MAX_CONCURRENCY,
  DEFAULT_SCORING_TIMEOUT_MS,
} from "../config/defaults.js";
import type { ScoringConfig, ScoringProvider } from "../config/schema.js";

const HOST_DECISIONS_MAX_CONCURRENCY = 4;
const HOST_DECISIONS_MAX_TIMEOUT_MS = 30_000;
const SPLIT_RETRY_STATUSES = new Set([400, 413, 422]);

export type ScorerBackend = "host-decisions" | "rerank-http" | "jev-http" | "bm25-only";

export type ScorerCandidate = {
  id: string;
  title: string;
  heading: string;
  passage: string;
  bm25Score?: number;
  sourceKind?: "vault" | "library";
};

export type ScorerRequest = {
  question: string;
  candidates: readonly ScorerCandidate[];
  contextPassages?: readonly string[];
  frontierTerms?: readonly string[];
  hop?: number;
  /** Optional per-call timeout override (e.g. 1500ms for Recall Gate vs 15000ms for Deep Search). */
  timeoutMs?: number;
  /** Optional per-call abort signal for caller isolation. */
  signal?: AbortSignal;
};

export type ScorerResult = {
  scores: Map<string, number>;
  backend: ScorerBackend;
  degraded: boolean;
  degradedReason?: string;
};

export interface Scorer {
  readonly backend: ScorerBackend;
  score(request: ScorerRequest): Promise<ScorerResult>;
}

export type ScorerFetch = (input: string | URL, init: PinnedFetchInit) => Promise<Response>;

type NormalizedScoringConfig = {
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

function normalizeConfig(
  cfg: Partial<ScoringConfig> & { provider?: ScoringProvider },
): NormalizedScoringConfig {
  return {
    provider: cfg.provider ?? "auto",
    ...(cfg.baseUrl?.trim() ? { baseUrl: cfg.baseUrl.trim() } : {}),
    ...(cfg.path?.trim() ? { path: cfg.path.trim() } : {}),
    ...(cfg.apiKey ? { apiKey: cfg.apiKey } : {}),
    ...(cfg.model?.trim() ? { model: cfg.model.trim() } : {}),
    allowPrivateNetwork: cfg.allowPrivateNetwork ?? true,
    timeoutMs: Math.max(100, Math.floor(cfg.timeoutMs ?? DEFAULT_SCORING_TIMEOUT_MS)),
    maxConcurrency: Math.max(1, Math.floor(cfg.maxConcurrency ?? DEFAULT_SCORING_MAX_CONCURRENCY)),
    batchTokenBudget: Math.max(
      100,
      Math.floor(cfg.batchTokenBudget ?? DEFAULT_SCORING_BATCH_TOKEN_BUDGET),
    ),
  };
}

function isJevPath(pathOrUrl: string): boolean {
  const lower = pathOrUrl.toLowerCase();
  return lower.includes("/systemone") || lower.includes("/decisions");
}

function resolveBackendSelection(
  cfg: NormalizedScoringConfig,
  hostDecisions?: DecisionRuntimeV2,
): { backend: ScorerBackend; reason?: string } {
  if (cfg.provider === "bm25-only") {
    return { backend: "bm25-only", reason: "Configured scoring.provider=bm25-only" };
  }
  if (cfg.provider === "rerank-http") {
    return cfg.baseUrl
      ? { backend: "rerank-http" }
      : { backend: "bm25-only", reason: "Missing scoring.baseUrl for rerank-http" };
  }
  if (cfg.provider === "jev-http") {
    return cfg.baseUrl
      ? { backend: "jev-http" }
      : { backend: "bm25-only", reason: "Missing scoring.baseUrl for jev-http" };
  }
  if (cfg.provider === "host-decisions") {
    return hostDecisions && typeof hostDecisions.evaluateV2 === "function"
      ? { backend: "host-decisions" }
      : { backend: "bm25-only", reason: "Host decisions runtime unavailable" };
  }

  // "auto": explicit scoring.baseUrl > host api.runtime.decisions > bm25-only
  if (cfg.baseUrl) {
    let targetPath = cfg.path ?? "";
    if (!targetPath) {
      try {
        targetPath = new URL(cfg.baseUrl).pathname;
      } catch {
        targetPath = cfg.baseUrl;
      }
    }
    return isJevPath(targetPath) ? { backend: "jev-http" } : { backend: "rerank-http" };
  }
  if (hostDecisions && typeof hostDecisions.evaluateV2 === "function") {
    return { backend: "host-decisions" };
  }
  return { backend: "bm25-only", reason: "No scoring baseUrl or host decisions runtime configured" };
}

function resolveEndpointUrl(baseUrl: string, explicitPath: string | undefined, defaultPath: string): string {
  const base = new URL(baseUrl);
  const reqPath = explicitPath?.trim();
  if (!reqPath) {
    const cleanBasePath = base.pathname.replace(/\/+$/, "");
    if (
      cleanBasePath.endsWith("/rerank") ||
      cleanBasePath.endsWith("/systemone") ||
      cleanBasePath.endsWith("/decisions")
    ) {
      return base.toString();
    }
    if (cleanBasePath.endsWith("/v1") && defaultPath.startsWith("/v1/")) {
      base.pathname = `${cleanBasePath}${defaultPath.slice(3)}`;
    } else {
      base.pathname = `${cleanBasePath}${defaultPath}`;
    }
    return base.toString();
  }

  const basePath = base.pathname.replace(/\/+$/, "");
  const normReq = reqPath.startsWith("/") ? reqPath : `/${reqPath}`;
  if (!basePath || basePath === "/") {
    base.pathname = normReq;
    return base.toString();
  }
  if (basePath.endsWith("/v1") && normReq.startsWith("/v1/")) {
    base.pathname = `${basePath}${normReq.slice(3)}`;
    return base.toString();
  }
  if (normReq.startsWith(`${basePath}/`) || normReq === basePath) {
    base.pathname = normReq;
    return base.toString();
  }
  base.pathname = `${basePath}${normReq}`;
  return base.toString();
}

function sanitizeDiagnosticError(err: unknown, apiKey?: string): string {
  let message = err instanceof Error ? err.message : String(err);
  if (apiKey && apiKey.length > 0) {
    message = message.split(apiKey).join("[REDACTED]");
  }
  message = message.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]");
  message = message.replace(/(https?:\/\/)([^/@\s:]+):([^/@\s]+)@/gi, "$1[REDACTED]@");
  return message.slice(0, 300);
}

function formatCandidateDoc(candidate: ScorerCandidate): string {
  const header = candidate.heading
    ? `[${candidate.title} / ${candidate.heading}]`
    : `[${candidate.title}]`;
  return `${header} ${candidate.passage}`.trim();
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 2));
}

function packCandidateBatches(
  candidates: readonly ScorerCandidate[],
  batchTokenBudget: number,
  maxBatchItems = 64,
): ScorerCandidate[][] {
  const batches: ScorerCandidate[][] = [];
  let current: ScorerCandidate[] = [];
  let usedTokens = 0;

  for (const candidate of candidates) {
    const cost = estimateTokens(formatCandidateDoc(candidate)) + 24;
    if (
      current.length > 0 &&
      (usedTokens + cost > batchTokenBudget || current.length >= maxBatchItems)
    ) {
      batches.push(current);
      current = [];
      usedTokens = 0;
    }
    current.push(candidate);
    usedTokens += cost;
  }
  if (current.length > 0) {
    batches.push(current);
  }
  return batches;
}

function buildAugmentedQuestion(request: ScorerRequest): string {
  const clues = (request.frontierTerms ?? [])
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 12);
  if (clues.length === 0) {
    return request.question;
  }
  return `${request.question} | 关联线索: ${clues.join(" ")}`;
}

function buildSharedStateText(request: ScorerRequest, augmentedQuestion: string): string {
  const contexts = (request.contextPassages ?? [])
    .map((p) => p.trim())
    .filter(Boolean)
    .slice(0, 6);
  if (contexts.length === 0) {
    return augmentedQuestion;
  }
  return `${augmentedQuestion}\n\nPrior evidence context:\n${contexts.join("\n---\n")}`;
}

function buildBm25FallbackScores(candidates: readonly ScorerCandidate[]): Map<string, number> {
  const scores = new Map<string, number>();
  for (const c of candidates) {
    const val = typeof c.bm25Score === "number" && Number.isFinite(c.bm25Score) ? c.bm25Score : 0;
    scores.set(c.id, val);
  }
  return scores;
}

async function runWithConcurrencyLimit<T>(
  tasks: ReadonlyArray<() => Promise<T>>,
  concurrency: number,
  signal?: AbortSignal,
): Promise<T[]> {
  if (tasks.length === 0) {
    return [];
  }
  const results = new Array<T>(tasks.length);
  let cursor = 0;
  const workerCount = Math.min(Math.max(1, concurrency), tasks.length);

  const worker = async (): Promise<void> => {
    while (true) {
      if (signal?.aborted) {
        throw new Error("Scoring aborted");
      }
      const idx = cursor;
      cursor += 1;
      if (idx >= tasks.length) {
        return;
      }
      results[idx] = await tasks[idx]!();
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}

async function callWithTimeoutAndSignal<T>(
  fn: (remainingMs: number, signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  externalSignal?: AbortSignal,
): Promise<T> {
  if (externalSignal?.aborted) {
    throw new Error("Scoring request aborted");
  }
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbortReject: (() => void) | undefined;

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error(`Scoring timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();
  });

  const abortPromise = new Promise<never>((_, reject) => {
    onAbortReject = () => {
      controller.abort();
      reject(new Error("Scoring request aborted"));
    };
    externalSignal?.addEventListener("abort", onAbortReject, { once: true });
  });

  const work = fn(timeoutMs, controller.signal);
  work.catch(() => {});

  try {
    return await Promise.race([work, timeoutPromise, abortPromise]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
    if (onAbortReject) {
      externalSignal?.removeEventListener("abort", onAbortReject);
    }
  }
}

async function postJsonBatchWithSplitRetry(opts: {
  url: string;
  cfg: NormalizedScoringConfig;
  fetchImpl: ScorerFetch;
  batch: readonly ScorerCandidate[];
  buildBody: (subBatch: readonly ScorerCandidate[]) => Record<string, unknown>;
  parseResponse: (json: unknown, subBatch: readonly ScorerCandidate[]) => Map<string, number>;
  deadlineAt: number;
  signal: AbortSignal;
}): Promise<Map<string, number>> {
  const sendSubBatch = async (subBatch: readonly ScorerCandidate[]): Promise<Map<string, number>> => {
    if (opts.signal.aborted) {
      throw new Error("Scoring aborted");
    }
    const remainingMs = opts.deadlineAt - Date.now();
    if (remainingMs <= 0) {
      throw new Error("Scoring request timed out");
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (opts.cfg.apiKey) {
      headers.Authorization = `Bearer ${opts.cfg.apiKey}`;
    }

    const res = await opts.fetchImpl(opts.url, {
      method: "POST",
      headers,
      body: JSON.stringify(opts.buildBody(subBatch)),
      allowPrivateNetwork: opts.cfg.allowPrivateNetwork,
      timeoutMs: remainingMs,
      signal: opts.signal,
    });

    if (SPLIT_RETRY_STATUSES.has(res.status) && subBatch.length > 1) {
      await res.body?.cancel().catch(() => {});
      const mid = Math.ceil(subBatch.length / 2);
      const left = await sendSubBatch(subBatch.slice(0, mid));
      const right = await sendSubBatch(subBatch.slice(mid));
      const merged = new Map<string, number>(left);
      for (const [k, v] of right) {
        merged.set(k, v);
      }
      return merged;
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`HTTP ${res.status}${errText ? `: ${errText.slice(0, 120)}` : ""}`);
    }

    const data = (await res.json()) as unknown;
    return opts.parseResponse(data, subBatch);
  };

  return sendSubBatch(opts.batch);
}

function parseRerankScores(json: unknown, subBatch: readonly ScorerCandidate[]): Map<string, number> {
  const scores = new Map<string, number>();
  const obj = (json ?? {}) as {
    results?: Array<{ index?: number; relevance_score?: number; score?: number }>;
  };
  for (const item of obj.results ?? []) {
    if (typeof item.index !== "number") {
      continue;
    }
    const candidate = subBatch[item.index];
    if (!candidate) {
      continue;
    }
    const val =
      typeof item.relevance_score === "number"
        ? item.relevance_score
        : typeof item.score === "number"
          ? item.score
          : 0;
    scores.set(candidate.id, Number.isFinite(val) ? val : 0);
  }
  for (const c of subBatch) {
    if (!scores.has(c.id)) {
      scores.set(c.id, c.bm25Score ?? 0);
    }
  }
  return scores;
}

function parseJevScores(json: unknown, subBatch: readonly ScorerCandidate[]): Map<string, number> {
  const scores = new Map<string, number>();
  const obj = (json ?? {}) as {
    results?: Array<{
      index?: number;
      noul?: number;
      predicate?: number;
      probabilityTrue?: number;
      score?: number;
      relevance_score?: number;
    }>;
    result?: { answers?: Record<string, Record<string, unknown>> };
    answers?: Record<string, Record<string, unknown>>;
    decisions?: Record<string, Record<string, unknown>>;
  };

  if (Array.isArray(obj.results)) {
    for (const item of obj.results) {
      if (typeof item.index !== "number") {
        continue;
      }
      const candidate = subBatch[item.index];
      if (!candidate) {
        continue;
      }
      const val =
        item.noul ??
        item.predicate ??
        item.probabilityTrue ??
        item.relevance_score ??
        item.score ??
        0;
      scores.set(candidate.id, Number.isFinite(val) ? val : 0);
    }
  }

  const answerMap = obj.result?.answers ?? obj.answers ?? obj.decisions;
  if (answerMap && typeof answerMap === "object") {
    for (let i = 0; i < subBatch.length; i += 1) {
      const candidate = subBatch[i]!;
      const ans = answerMap[`c${i}`] ?? answerMap[candidate.id];
      if (!ans) {
        continue;
      }
      const raw =
        typeof ans.predicate === "number"
          ? ans.predicate
          : typeof ans.noul === "number"
            ? ans.noul
            : typeof ans.probabilityTrue === "number"
              ? ans.probabilityTrue
              : typeof ans.probability === "number"
                ? ans.probability
                : typeof ans.score === "number"
                  ? ans.score
                  : typeof ans.answer === "boolean"
                    ? ans.answer
                      ? 1
                      : 0
                    : 0;
      scores.set(candidate.id, Number.isFinite(raw) ? raw : 0);
    }
  }

  for (const c of subBatch) {
    if (!scores.has(c.id)) {
      scores.set(c.id, c.bm25Score ?? 0);
    }
  }
  return scores;
}

async function scoreViaHostDecisions(
  hostDecisions: DecisionRuntimeV2,
  cfg: NormalizedScoringConfig,
  request: ScorerRequest,
): Promise<Map<string, number>> {
  const timeoutMs = Math.min(
    HOST_DECISIONS_MAX_TIMEOUT_MS,
    Math.max(100, Math.floor(request.timeoutMs ?? cfg.timeoutMs)),
  );
  const concurrency = Math.min(HOST_DECISIONS_MAX_CONCURRENCY, cfg.maxConcurrency);
  const batches = packCandidateBatches(request.candidates, cfg.batchTokenBudget, 16);
  const augmentedQuestion = buildAugmentedQuestion(request);
  const stateText = buildSharedStateText(request, augmentedQuestion);

  return callWithTimeoutAndSignal(
    async (_remainingMs, signal) => {
      const deadlineAt = Date.now() + timeoutMs;
      const tasks = batches.map((batch) => async (): Promise<Map<string, number>> => {
        const remaining = Math.max(1, Math.min(HOST_DECISIONS_MAX_TIMEOUT_MS, deadlineAt - Date.now()));
        const questions: Record<string, DecisionQuestionV2> = {};
        for (let i = 0; i < batch.length; i += 1) {
          questions[`c${i}`] = {
            type: "boolean",
            instructions:
              "CRITERION: Determine whether this candidate passage provides direct or supporting evidence to answer the query.",
            criteria: formatCandidateDoc(batch[i]!),
          };
        }

        const outcome = await hostDecisions.evaluateV2({
          state: { type: "text", text: stateText },
          questions,
          timeoutMs: remaining,
        });
        if (outcome.status !== "ok") {
          throw new Error(`host-decisions ${outcome.status}: ${outcome.reason}`);
        }

        const scores = new Map<string, number>();
        for (let i = 0; i < batch.length; i += 1) {
          const candidate = batch[i]!;
          const ans = outcome.result.answers[`c${i}`];
          let val = candidate.bm25Score ?? 0;
          if (ans?.type === "boolean") {
            val = typeof ans.probabilityTrue === "number" ? ans.probabilityTrue : ans.answer ? 1 : 0;
          } else if (ans?.type === "choice") {
            val = ans.probabilities?.true ?? ans.probabilities?.yes ?? 0;
          }
          scores.set(candidate.id, Number.isFinite(val) ? val : 0);
        }
        return scores;
      });

      const parts = await runWithConcurrencyLimit(tasks, concurrency, signal);
      const merged = new Map<string, number>();
      for (const part of parts) {
        for (const [k, v] of part) {
          merged.set(k, v);
        }
      }
      return merged;
    },
    timeoutMs,
    request.signal,
  );
}

async function scoreViaHttp(
  backend: "rerank-http" | "jev-http",
  cfg: NormalizedScoringConfig,
  fetchImpl: ScorerFetch,
  request: ScorerRequest,
): Promise<Map<string, number>> {
  const timeoutMs = Math.max(100, Math.floor(request.timeoutMs ?? cfg.timeoutMs));
  const defaultPath = backend === "jev-http" ? "/v1/decisions" : "/v1/rerank";
  const url = resolveEndpointUrl(cfg.baseUrl!, cfg.path, defaultPath);
  const batches = packCandidateBatches(request.candidates, cfg.batchTokenBudget);
  const augmentedQuestion = buildAugmentedQuestion(request);
  const stateText = buildSharedStateText(request, augmentedQuestion);
  const isSystemOne = url.toLowerCase().includes("/systemone");

  return callWithTimeoutAndSignal(
    async (_remainingMs, signal) => {
      const deadlineAt = Date.now() + timeoutMs;
      const tasks = batches.map((batch) => async () =>
        postJsonBatchWithSplitRetry({
          url,
          cfg,
          fetchImpl,
          batch,
          deadlineAt,
          signal,
          buildBody: (subBatch) => {
            if (backend === "rerank-http") {
              return {
                ...(cfg.model ? { model: cfg.model } : {}),
                query: augmentedQuestion,
                documents: subBatch.map(formatCandidateDoc),
                return_documents: false,
              };
            }
            if (isSystemOne) {
              return {
                ...(cfg.model ? { model: cfg.model } : {}),
                question: augmentedQuestion,
                state: { type: "text", text: stateText },
                previously_retrieved_evidence: request.contextPassages ?? [],
                documents: subBatch.map(formatCandidateDoc),
                criteria:
                  "CRITERION: Determine whether the passage provides direct or supporting evidence.",
              };
            }
            const questions: Record<string, DecisionQuestionV2> = {};
            for (let i = 0; i < subBatch.length; i += 1) {
              questions[`c${i}`] = {
                type: "boolean",
                instructions:
                  "CRITERION: Determine whether the passage provides direct or supporting evidence for the query.",
                criteria: formatCandidateDoc(subBatch[i]!),
              };
            }
            return {
              ...(cfg.model ? { model: cfg.model } : {}),
              state: { type: "text", text: stateText },
              previously_retrieved_evidence: request.contextPassages ?? [],
              questions,
            };
          },
          parseResponse: backend === "rerank-http" ? parseRerankScores : parseJevScores,
        }),
      );

      const parts = await runWithConcurrencyLimit(tasks, cfg.maxConcurrency, signal);
      const merged = new Map<string, number>();
      for (const part of parts) {
        for (const [k, v] of part) {
          merged.set(k, v);
        }
      }
      return merged;
    },
    timeoutMs,
    request.signal,
  );
}

/**
 * Create the unified `Scorer` implementing `auto` routing (`scoring.baseUrl` >
 * `host-decisions` > `bm25-only`), HTTP 400/413/422 binary split retry, host concurrency
 * (`<= 4`) & timeout (`<= 30s`) caps, per-call `timeoutMs`/`signal` isolation, and
 * zero-throw `bm25-only` degradation.
 */
export function createScorer(
  cfg: Partial<ScoringConfig> & { provider?: ScoringProvider },
  hostDecisions?: DecisionRuntimeV2,
  fetchImpl: ScorerFetch = pinnedFetch,
): Scorer {
  const normalized = normalizeConfig(cfg);
  const selection = resolveBackendSelection(normalized, hostDecisions);

  return {
    backend: selection.backend,

    async score(request: ScorerRequest): Promise<ScorerResult> {
      const fallbackScores = buildBm25FallbackScores(request.candidates);
      if (selection.backend === "bm25-only") {
        return {
          scores: fallbackScores,
          backend: "bm25-only",
          degraded: true,
          degradedReason: selection.reason ?? "BM25-only scoring mode",
        };
      }

      if (request.candidates.length === 0) {
        return {
          scores: fallbackScores,
          backend: selection.backend,
          degraded: false,
        };
      }

      try {
        const scores =
          selection.backend === "host-decisions"
            ? await scoreViaHostDecisions(hostDecisions!, normalized, request)
            : await scoreViaHttp(selection.backend, normalized, fetchImpl, request);
        return {
          scores,
          backend: selection.backend,
          degraded: false,
        };
      } catch (err) {
        return {
          scores: fallbackScores,
          backend: "bm25-only",
          degraded: true,
          degradedReason: sanitizeDiagnosticError(err, normalized.apiKey),
        };
      }
    },
  };
}
