import { pinnedFetch } from "../client/pinned-fetch.js";
import { DEFAULT_SCORING_BATCH_TOKEN_BUDGET, DEFAULT_SCORING_MAX_CONCURRENCY, DEFAULT_SCORING_TIMEOUT_MS, } from "../config/defaults.js";
const HOST_DECISIONS_MAX_CONCURRENCY = 4;
const HOST_DECISIONS_MAX_TIMEOUT_MS = 30_000;
const SPLIT_RETRY_STATUSES = new Set([400, 413, 422]);
function normalizeConfig(cfg) {
    return {
        provider: cfg.provider ?? "auto",
        ...(cfg.baseUrl?.trim() ? { baseUrl: cfg.baseUrl.trim() } : {}),
        ...(cfg.path?.trim() ? { path: cfg.path.trim() } : {}),
        ...(cfg.apiKey ? { apiKey: cfg.apiKey } : {}),
        ...(cfg.model?.trim() ? { model: cfg.model.trim() } : {}),
        allowPrivateNetwork: cfg.allowPrivateNetwork ?? true,
        timeoutMs: Math.max(100, Math.floor(cfg.timeoutMs ?? DEFAULT_SCORING_TIMEOUT_MS)),
        maxConcurrency: Math.max(1, Math.floor(cfg.maxConcurrency ?? DEFAULT_SCORING_MAX_CONCURRENCY)),
        batchTokenBudget: Math.max(100, Math.floor(cfg.batchTokenBudget ?? DEFAULT_SCORING_BATCH_TOKEN_BUDGET)),
    };
}
function isJevPath(pathOrUrl) {
    const lower = pathOrUrl.toLowerCase();
    return lower.includes("/systemone") || lower.includes("/decisions");
}
function resolveBackendSelection(cfg, hostDecisions) {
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
            }
            catch {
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
function resolveEndpointUrl(baseUrl, explicitPath, defaultPath) {
    const base = new URL(baseUrl);
    const reqPath = explicitPath?.trim();
    if (!reqPath) {
        const cleanBasePath = base.pathname.replace(/\/+$/, "");
        if (cleanBasePath.endsWith("/rerank") ||
            cleanBasePath.endsWith("/systemone") ||
            cleanBasePath.endsWith("/decisions")) {
            return base.toString();
        }
        if (cleanBasePath.endsWith("/v1") && defaultPath.startsWith("/v1/")) {
            base.pathname = `${cleanBasePath}${defaultPath.slice(3)}`;
        }
        else {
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
function sanitizeDiagnosticError(err, apiKey) {
    let message = err instanceof Error ? err.message : String(err);
    if (apiKey && apiKey.length > 0) {
        message = message.split(apiKey).join("[REDACTED]");
    }
    message = message.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]");
    message = message.replace(/(https?:\/\/)([^/@\s:]+):([^/@\s]+)@/gi, "$1[REDACTED]@");
    return message.slice(0, 300);
}
function formatCandidateDoc(candidate) {
    const header = candidate.heading
        ? `[${candidate.title} / ${candidate.heading}]`
        : `[${candidate.title}]`;
    return `${header} ${candidate.passage}`.trim();
}
function estimateTokens(text) {
    return Math.max(1, Math.ceil(text.length / 2));
}
function packCandidateBatches(candidates, batchTokenBudget, maxBatchItems = 64) {
    const batches = [];
    let current = [];
    let usedTokens = 0;
    for (const candidate of candidates) {
        const cost = estimateTokens(formatCandidateDoc(candidate)) + 24;
        if (current.length > 0 &&
            (usedTokens + cost > batchTokenBudget || current.length >= maxBatchItems)) {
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
function buildAugmentedQuestion(request) {
    const clues = (request.frontierTerms ?? [])
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, 12);
    if (clues.length === 0) {
        return request.question;
    }
    return `${request.question} | 关联线索: ${clues.join(" ")}`;
}
function buildSharedStateText(request, augmentedQuestion) {
    const contexts = (request.contextPassages ?? [])
        .map((p) => p.trim())
        .filter(Boolean)
        .slice(0, 6);
    if (contexts.length === 0) {
        return augmentedQuestion;
    }
    return `${augmentedQuestion}\n\nPrior evidence context:\n${contexts.join("\n---\n")}`;
}
function buildBm25FallbackScores(candidates) {
    const scores = new Map();
    for (const c of candidates) {
        const val = typeof c.bm25Score === "number" && Number.isFinite(c.bm25Score) ? c.bm25Score : 0;
        scores.set(c.id, val);
    }
    return scores;
}
async function runWithConcurrencyLimit(tasks, concurrency, signal) {
    if (tasks.length === 0) {
        return [];
    }
    const results = new Array(tasks.length);
    let cursor = 0;
    const workerCount = Math.min(Math.max(1, concurrency), tasks.length);
    const worker = async () => {
        while (true) {
            if (signal?.aborted) {
                throw new Error("Scoring aborted");
            }
            const idx = cursor;
            cursor += 1;
            if (idx >= tasks.length) {
                return;
            }
            results[idx] = await tasks[idx]();
        }
    };
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    return results;
}
async function callWithTimeoutAndSignal(fn, timeoutMs, externalSignal) {
    if (externalSignal?.aborted) {
        throw new Error("Scoring request aborted");
    }
    const controller = new AbortController();
    let timer;
    let onAbortReject;
    const timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(() => {
            controller.abort();
            reject(new Error(`Scoring timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        timer.unref?.();
    });
    const abortPromise = new Promise((_, reject) => {
        onAbortReject = () => {
            controller.abort();
            reject(new Error("Scoring request aborted"));
        };
        externalSignal?.addEventListener("abort", onAbortReject, { once: true });
    });
    const work = fn(timeoutMs, controller.signal);
    work.catch(() => { });
    try {
        return await Promise.race([work, timeoutPromise, abortPromise]);
    }
    finally {
        if (timer) {
            clearTimeout(timer);
        }
        if (onAbortReject) {
            externalSignal?.removeEventListener("abort", onAbortReject);
        }
    }
}
async function postJsonBatchWithSplitRetry(opts) {
    const sendSubBatch = async (subBatch) => {
        if (opts.signal.aborted) {
            throw new Error("Scoring aborted");
        }
        const remainingMs = opts.deadlineAt - Date.now();
        if (remainingMs <= 0) {
            throw new Error("Scoring request timed out");
        }
        const headers = {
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
            await res.body?.cancel().catch(() => { });
            const mid = Math.ceil(subBatch.length / 2);
            const left = await sendSubBatch(subBatch.slice(0, mid));
            const right = await sendSubBatch(subBatch.slice(mid));
            const merged = new Map(left);
            for (const [k, v] of right) {
                merged.set(k, v);
            }
            return merged;
        }
        if (!res.ok) {
            const errText = await res.text().catch(() => "");
            throw new Error(`HTTP ${res.status}${errText ? `: ${errText.slice(0, 120)}` : ""}`);
        }
        const data = (await res.json());
        return opts.parseResponse(data, subBatch);
    };
    return sendSubBatch(opts.batch);
}
function parseRerankScores(json, subBatch) {
    const scores = new Map();
    const obj = (json ?? {});
    for (const item of obj.results ?? []) {
        if (typeof item.index !== "number") {
            continue;
        }
        const candidate = subBatch[item.index];
        if (!candidate) {
            continue;
        }
        const val = typeof item.relevance_score === "number"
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
function parseJevScores(json, subBatch) {
    const scores = new Map();
    const obj = (json ?? {});
    if (Array.isArray(obj.results)) {
        for (const item of obj.results) {
            if (typeof item.index !== "number") {
                continue;
            }
            const candidate = subBatch[item.index];
            if (!candidate) {
                continue;
            }
            const val = item.noul ??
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
            const candidate = subBatch[i];
            const ans = answerMap[`c${i}`] ?? answerMap[candidate.id];
            if (!ans) {
                continue;
            }
            const raw = typeof ans.predicate === "number"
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
async function scoreViaHostDecisions(hostDecisions, cfg, request) {
    const timeoutMs = Math.min(HOST_DECISIONS_MAX_TIMEOUT_MS, Math.max(100, Math.floor(request.timeoutMs ?? cfg.timeoutMs)));
    const concurrency = Math.min(HOST_DECISIONS_MAX_CONCURRENCY, cfg.maxConcurrency);
    const batches = packCandidateBatches(request.candidates, cfg.batchTokenBudget, 16);
    const augmentedQuestion = buildAugmentedQuestion(request);
    const stateText = buildSharedStateText(request, augmentedQuestion);
    return callWithTimeoutAndSignal(async (_remainingMs, signal) => {
        const deadlineAt = Date.now() + timeoutMs;
        const tasks = batches.map((batch) => async () => {
            const remaining = Math.max(1, Math.min(HOST_DECISIONS_MAX_TIMEOUT_MS, deadlineAt - Date.now()));
            const questions = {};
            for (let i = 0; i < batch.length; i += 1) {
                questions[`c${i}`] = {
                    type: "boolean",
                    instructions: "CRITERION: Determine whether this candidate passage provides direct or supporting evidence to answer the query.",
                    criteria: formatCandidateDoc(batch[i]),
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
            const scores = new Map();
            for (let i = 0; i < batch.length; i += 1) {
                const candidate = batch[i];
                const ans = outcome.result.answers[`c${i}`];
                let val = candidate.bm25Score ?? 0;
                if (ans?.type === "boolean") {
                    val = typeof ans.probabilityTrue === "number" ? ans.probabilityTrue : ans.answer ? 1 : 0;
                }
                else if (ans?.type === "choice") {
                    val = ans.probabilities?.true ?? ans.probabilities?.yes ?? 0;
                }
                scores.set(candidate.id, Number.isFinite(val) ? val : 0);
            }
            return scores;
        });
        const parts = await runWithConcurrencyLimit(tasks, concurrency, signal);
        const merged = new Map();
        for (const part of parts) {
            for (const [k, v] of part) {
                merged.set(k, v);
            }
        }
        return merged;
    }, timeoutMs, request.signal);
}
async function scoreViaHttp(backend, cfg, fetchImpl, request) {
    const timeoutMs = Math.max(100, Math.floor(request.timeoutMs ?? cfg.timeoutMs));
    const defaultPath = backend === "jev-http" ? "/v1/decisions" : "/v1/rerank";
    const url = resolveEndpointUrl(cfg.baseUrl, cfg.path, defaultPath);
    const batches = packCandidateBatches(request.candidates, cfg.batchTokenBudget);
    const augmentedQuestion = buildAugmentedQuestion(request);
    const stateText = buildSharedStateText(request, augmentedQuestion);
    const isSystemOne = url.toLowerCase().includes("/systemone");
    return callWithTimeoutAndSignal(async (_remainingMs, signal) => {
        const deadlineAt = Date.now() + timeoutMs;
        const tasks = batches.map((batch) => async () => postJsonBatchWithSplitRetry({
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
                        criteria: "CRITERION: Determine whether the passage provides direct or supporting evidence.",
                    };
                }
                const questions = {};
                for (let i = 0; i < subBatch.length; i += 1) {
                    questions[`c${i}`] = {
                        type: "boolean",
                        instructions: "CRITERION: Determine whether the passage provides direct or supporting evidence for the query.",
                        criteria: formatCandidateDoc(subBatch[i]),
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
        }));
        const parts = await runWithConcurrencyLimit(tasks, cfg.maxConcurrency, signal);
        const merged = new Map();
        for (const part of parts) {
            for (const [k, v] of part) {
                merged.set(k, v);
            }
        }
        return merged;
    }, timeoutMs, request.signal);
}
/**
 * Create the unified `Scorer` implementing `auto` routing (`scoring.baseUrl` >
 * `host-decisions` > `bm25-only`), HTTP 400/413/422 binary split retry, host concurrency
 * (`<= 4`) & timeout (`<= 30s`) caps, per-call `timeoutMs`/`signal` isolation, and
 * zero-throw `bm25-only` degradation.
 */
export function createScorer(cfg, hostDecisions, fetchImpl = pinnedFetch) {
    const normalized = normalizeConfig(cfg);
    const selection = resolveBackendSelection(normalized, hostDecisions);
    return {
        backend: selection.backend,
        async score(request) {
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
                const scores = selection.backend === "host-decisions"
                    ? await scoreViaHostDecisions(hostDecisions, normalized, request)
                    : await scoreViaHttp(selection.backend, normalized, fetchImpl, request);
                return {
                    scores,
                    backend: selection.backend,
                    degraded: false,
                };
            }
            catch (err) {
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
//# sourceMappingURL=scorer.js.map