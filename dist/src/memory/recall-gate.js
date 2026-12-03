import { resolveFeaturePrincipal } from "../access.js";
import { truncateUtf16Safe } from "../host-compat/text.js";
const DEFAULT_MEDIUM_THRESHOLD = 0.45;
const DEFAULT_EXCERPTS = 4;
const DEFAULT_EXCERPT_CHARS = 1000;
const DEFAULT_PAGE_CHARS = 2800;
async function runWithTimeout(fn, timeoutMs) {
    const controller = new AbortController();
    let timer;
    const timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(() => {
            controller.abort();
            reject(new Error(`Recall Gate timed out after ${timeoutMs}ms`));
        }, Math.max(10, timeoutMs));
        timer.unref?.();
    });
    const work = fn(controller.signal);
    work.catch(() => { });
    try {
        return await Promise.race([work, timeoutPromise]);
    }
    finally {
        if (timer) {
            clearTimeout(timer);
        }
    }
}
/**
 * Evaluate a single conversation turn through the bounded single-hop Recall Gate:
 * - Never triggers multi-hop search
 * - Respects `includeLibrary` (default `false`) and caller `allowLibrary`
 * - Enforces `timeoutMs` and degrades silently on timeout or scorer failure
 */
export async function evaluateRecallGateTurn(params) {
    const { policy, message } = params;
    if (policy.mode === "off" || !message.trim()) {
        return { mode: policy.mode, degraded: false, candidates: [] };
    }
    const maxCandidates = Math.min(10, Math.max(1, Math.floor(policy.maxCandidates || 10)));
    const allowLib = policy.includeLibrary === true && params.allowLibrary !== false;
    let shortlist;
    try {
        const [vaultItems, libItems] = await Promise.all([
            params.shortlistVaultPages(message, maxCandidates),
            allowLib && params.shortlistLibraryChunks
                ? params.shortlistLibraryChunks(message, maxCandidates)
                : Promise.resolve([]),
        ]);
        shortlist = [
            ...vaultItems.map((item) => ({ ...item, sourceKind: item.sourceKind ?? "vault" })),
            ...(allowLib ? libItems : []),
        ].slice(0, maxCandidates);
    }
    catch (err) {
        return {
            mode: policy.mode,
            degraded: true,
            degradedReason: err instanceof Error ? err.message : String(err),
            candidates: [],
        };
    }
    if (shortlist.length === 0) {
        return { mode: policy.mode, degraded: false, candidates: [] };
    }
    const scorerCandidates = shortlist.map((c) => ({
        id: c.id,
        title: c.label,
        heading: c.path ?? "",
        passage: truncateUtf16Safe(c.text, policy.pageChars ?? DEFAULT_PAGE_CHARS),
        bm25Score: c.bm25Score,
        sourceKind: c.sourceKind,
    }));
    let scoreRes;
    try {
        scoreRes = await runWithTimeout((signal) => params.scoreFn({
            question: message,
            candidates: scorerCandidates,
            timeoutMs: policy.timeoutMs,
            signal,
        }), policy.timeoutMs);
    }
    catch (err) {
        return {
            mode: policy.mode,
            degraded: true,
            degradedReason: err instanceof Error ? err.message : String(err),
            candidates: [],
        };
    }
    if (scoreRes.degraded) {
        return {
            mode: policy.mode,
            degraded: true,
            degradedReason: scoreRes.degradedReason,
            candidates: [],
        };
    }
    const highThreshold = policy.highThreshold ?? 0.75;
    const mediumThreshold = policy.mediumThreshold ?? Math.min(highThreshold, DEFAULT_MEDIUM_THRESHOLD);
    const skipHintBelow = policy.skipHintBelow ?? 0.25;
    const maxExcerpts = policy.excerpts ?? DEFAULT_EXCERPTS;
    const maxExcerptChars = policy.excerptChars ?? DEFAULT_EXCERPT_CHARS;
    const ranked = shortlist
        .map((item) => {
        const score = scoreRes.scores.get(item.id) ?? 0;
        const tier = score >= highThreshold
            ? "high"
            : score >= Math.max(mediumThreshold, skipHintBelow)
                ? "medium"
                : "skip";
        return { item, score, tier };
    })
        .sort((a, b) => b.score - a.score);
    const decisions = ranked.map((r) => ({
        id: r.item.id,
        label: r.item.label,
        score: r.score,
        tier: r.tier,
    }));
    if (policy.mode === "shadow") {
        params.logger?.debug?.("memory-sag recall-gate shadow", {
            candidateCount: shortlist.length,
            topScore: ranked[0]?.score ?? 0,
        });
        return { mode: "shadow", degraded: false, candidates: decisions };
    }
    const selected = ranked.filter((r) => r.tier !== "skip").slice(0, maxExcerpts);
    if (selected.length === 0) {
        return { mode: "live", degraded: false, candidates: decisions };
    }
    const lines = ["## Recalled Memory"];
    for (const entry of selected) {
        const loc = entry.item.path ? ` (${entry.item.path})` : "";
        if (entry.tier === "high") {
            const snippet = truncateUtf16Safe(entry.item.text.trim(), maxExcerptChars);
            lines.push(`### ${entry.item.label}${loc}`, snippet);
        }
        else {
            lines.push(`- [${entry.item.id}] ${entry.item.label}${loc}`);
        }
    }
    return {
        mode: "live",
        injectedText: lines.join("\n"),
        degraded: false,
        candidates: decisions,
    };
}
function extractUserMessage(event) {
    if (typeof event.prompt === "string" && event.prompt.trim()) {
        return event.prompt.trim();
    }
    const messages = Array.isArray(event.messages)
        ? event.messages
        : [];
    for (let i = messages.length - 1; i >= 0; i -= 1) {
        const msg = messages[i];
        if (!msg || msg.role !== "user")
            continue;
        if (typeof msg.content === "string" && msg.content.trim()) {
            return msg.content.trim();
        }
    }
    return "";
}
/**
 * Register Hook #2 (`before_prompt_build`) for optional per-turn Recall Gate (`off` by default,
 * `includeLibrary: false` by default, single-turn `fast` BM25 + `Scorer`, never multi-hop).
 */
export function registerRecallGateHook(api, stores, federated, scorerOrGetter) {
    if (typeof api.on !== "function") {
        return;
    }
    const getScorer = typeof scorerOrGetter === "function" ? scorerOrGetter : () => scorerOrGetter;
    api.on("before_prompt_build", async (rawEvent, rawCtx) => {
        const policy = stores.currentConfig.recallGate;
        if (policy.mode === "off") {
            return undefined;
        }
        const event = (rawEvent && typeof rawEvent === "object" ? rawEvent : {});
        const ctx = (rawCtx && typeof rawCtx === "object" ? rawCtx : event);
        if (ctx.sandboxed === true || event.sandboxed === true) {
            return undefined;
        }
        const message = extractUserMessage(event);
        if (!message) {
            return undefined;
        }
        const agentId = typeof ctx.agentId === "string"
            ? ctx.agentId
            : typeof event.agentId === "string"
                ? event.agentId
                : stores.defaultAgent;
        const rawAudience = ctx.memoryAudience ?? event.memoryAudience;
        const sessionKey = typeof ctx.sessionKey === "string"
            ? ctx.sessionKey
            : typeof event.sessionKey === "string"
                ? event.sessionKey
                : undefined;
        if (!rawAudience || typeof rawAudience !== "object") {
            return undefined;
        }
        const audObj = rawAudience;
        const effectiveSessionKey = audObj.sessionKey ?? sessionKey;
        if (audObj.kind === "conversation" && effectiveSessionKey) {
            await stores.grantFor(effectiveSessionKey);
        }
        let access;
        try {
            const storeKey = stores.resolveStore(agentId);
            access = resolveFeaturePrincipal({
                source: "internal",
                agentId,
                audience: rawAudience,
                sessionKey: effectiveSessionKey,
                grantLookup: (key) => stores.getCachedGrant(key),
                storeKey,
                write: false,
                writesEnabled: stores.currentConfig.writesEnabled,
            });
        }
        catch {
            return undefined;
        }
        const snap = await stores.snapshot();
        const storeExists = snap.stores.some((s) => s.storeKey === access.storeKey && s.status === "active");
        let pinnedAccess = access;
        if (storeExists) {
            const resolved = await stores.forPrincipal(access);
            pinnedAccess = resolved.access;
        }
        const res = await evaluateRecallGateTurn({
            policy,
            message,
            allowLibrary: pinnedAccess.canReadLibrary,
            logger: api.logger,
            shortlistVaultPages: async (q, limit) => {
                if (!storeExists)
                    return [];
                const searchRes = await federated.search(pinnedAccess, {
                    query: q,
                    scope: "vault",
                    mode: "fast",
                    kind: "page",
                    limit,
                });
                return searchRes.hits.map((h) => ({
                    id: h.sourceId,
                    label: h.title,
                    path: h.path,
                    text: h.text,
                    sourceKind: "vault",
                    bm25Score: h.score,
                }));
            },
            shortlistLibraryChunks: async (q, limit) => {
                if (!pinnedAccess.canReadLibrary)
                    return [];
                const searchRes = await federated.search(pinnedAccess, {
                    query: q,
                    scope: "library",
                    mode: "fast",
                    limit,
                });
                return searchRes.hits.map((h) => ({
                    id: h.chunkId,
                    label: h.filename ?? h.title,
                    path: h.path,
                    text: h.text,
                    sourceKind: "library",
                    bm25Score: h.score,
                }));
            },
            scoreFn: ({ question, candidates, timeoutMs, signal }) => getScorer().score({ question, candidates, timeoutMs, signal }),
        });
        return res.injectedText ? { prependContext: res.injectedText } : undefined;
    });
}
//# sourceMappingURL=recall-gate.js.map