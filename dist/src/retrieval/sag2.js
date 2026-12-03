import { stripDiacritics } from "../storage/state-schema.js";
import { porterStem } from "../text/porter.js";
import { isStopword } from "../text/stopwords.js";
import { tokenizeQueryLiterals } from "../text/tokenizer.js";
const DEFAULT_CANDIDATE_K = 50;
const DEFAULT_SEED_K = 10;
const DEFAULT_EXPANSION_TERM_LIMIT = 20;
const DEFAULT_MAX_HOPS = 1;
const DEFAULT_TOP_K = 10;
const PROTECTED_TOP_BM25_COUNT = 5;
const RE_PROPER_PHRASE = /\b(?:[A-Z][a-zA-Z0-9.'-]*)(?:\s+(?:of|the|and|for|in|on|at|[A-Z][a-zA-Z0-9.'-]*))+\b/g;
const RE_PROTECTED_ABBR = /\b(?:Dr|Mr|Mrs|Ms|Prof|Sr|Jr|Inc|Ltd|Corp|Co|vs|etc|Fig|No|St|e\.g|i\.e|[A-Z])\.$/i;
const RE_PURE_DIGITS = /^\d+$/;
const RE_SINGLE_ASCII = /^[a-z0-9]$/;
const RE_QUERY_RAW_WORD = /[\p{L}\p{N}\p{M}]+/gu;
function computeSmoothIdf(totalChunks, df) {
    const n = Math.max(1, totalChunks);
    const clampedDf = Math.max(0, Math.min(n, df));
    return Math.log(1 + Math.max(0, n - clampedDf + 0.5) / (clampedDf + 0.5));
}
/**
 * Split mixed Chinese/English passage text into sentences while protecting English
 * abbreviations and single-letter initials (e.g. `J. R. Smith`, `Dr. Lee`, `3.5 Hz`).
 */
export function splitProtectedSentences(text) {
    if (!text.trim()) {
        return [];
    }
    const sentences = [];
    let start = 0;
    for (let i = 0; i < text.length; i += 1) {
        const ch = text[i];
        if (ch === "\n" || ch === "。" || ch === "！" || ch === "？" || ch === "；") {
            const piece = text.slice(start, i + 1).trim();
            if (piece) {
                sentences.push(piece);
            }
            start = i + 1;
            continue;
        }
        if (ch === "." || ch === "!" || ch === "?" || ch === ";") {
            const next = text[i + 1];
            if (ch === ".") {
                // Protect decimal numbers like 3.14
                const prev = i > 0 ? text[i - 1] : "";
                if (/\d/.test(prev) && next !== undefined && /\d/.test(next)) {
                    continue;
                }
                // Protect known abbreviations and single-capital initials like J. R. Smith
                const lookback = text.slice(Math.max(0, i - 12), i + 1);
                if (RE_PROTECTED_ABBR.test(lookback)) {
                    continue;
                }
            }
            if (next === undefined ||
                /\s/.test(next) ||
                /[\p{Script=Han}"')\]”’]/u.test(next)) {
                const piece = text.slice(start, i + 1).trim();
                if (piece) {
                    sentences.push(piece);
                }
                start = i + 1;
            }
        }
    }
    const tail = text.slice(start).trim();
    if (tail) {
        sentences.push(tail);
    }
    return sentences;
}
function extractEnglishProperPhrases(text) {
    const out = [];
    RE_PROPER_PHRASE.lastIndex = 0;
    let match;
    while ((match = RE_PROPER_PHRASE.exec(text)) !== null) {
        const raw = match[0].trim().replace(/\s+/g, " ");
        const words = raw.split(/\s+/);
        const capitalizedCount = words.filter((w) => /^[A-Z]/.test(w)).length;
        if (capitalizedCount >= 2 && raw.length >= 4) {
            out.push(raw.toLowerCase());
        }
    }
    return out;
}
function isExcludedCandidateTerm(term, excludedNormalized) {
    if (!term || isStopword(term)) {
        return true;
    }
    if (RE_PURE_DIGITS.test(term) || RE_SINGLE_ASCII.test(term)) {
        return true;
    }
    const folded = stripDiacritics(term);
    const stemmed = /^[a-z]{3,}$/.test(folded) ? porterStem(folded) : folded;
    return (excludedNormalized.has(term) ||
        excludedNormalized.has(folded) ||
        excludedNormalized.has(stemmed));
}
/**
 * Compute SAG2 V10 sentence-aware expansion terms using:
 * `TermScore(t) = max_{p in frontier} [ (1 + ln tf_{p,t}) * IDF(t) * (1 + max_{s ni t} context(s)) * weight(p) ]`.
 */
export async function computeExpansionTerms(params) {
    const { frontier, queryTerms, totalChunks, dfLookup } = params;
    const limit = Math.max(1, Math.floor(params.limit ?? DEFAULT_EXPANSION_TERM_LIMIT));
    if (frontier.length === 0) {
        return [];
    }
    const excludedNormalized = new Set();
    const normalizedQueryTerms = [];
    for (const qt of queryTerms) {
        const folded = stripDiacritics(qt);
        const stemmed = /^[a-z]{3,}$/.test(folded) ? porterStem(folded) : folded;
        excludedNormalized.add(qt.toLowerCase());
        excludedNormalized.add(folded);
        excludedNormalized.add(stemmed);
        if (folded) {
            normalizedQueryTerms.push(folded);
            if (stemmed !== folded) {
                normalizedQueryTerms.push(stemmed);
            }
        }
    }
    const queryMatchSet = new Set(normalizedQueryTerms);
    const dfCache = new Map();
    const getDf = async (term, fallbackMin = 1) => {
        if (dfCache.has(term)) {
            return dfCache.get(term);
        }
        const raw = Number(await dfLookup(term));
        const resolved = Number.isFinite(raw) && raw > 0 ? raw : fallbackMin;
        dfCache.set(term, resolved);
        return resolved;
    };
    const queryIdfMap = new Map();
    for (const q of queryMatchSet) {
        const df = await getDf(q, 1);
        queryIdfMap.set(q, computeSmoothIdf(totalChunks, df));
    }
    const maxFrontierScore = frontier.reduce((maxVal, p) => (p.score > maxVal ? p.score : maxVal), 0);
    const bestTermScores = new Map();
    for (const passage of frontier) {
        const fullText = [passage.title, passage.heading, passage.passage].filter(Boolean).join("\n");
        const sentences = splitProtectedSentences(fullText);
        if (sentences.length === 0) {
            continue;
        }
        const weightP = maxFrontierScore > 0
            ? 0.5 + 0.5 * (Math.max(0, passage.score) / maxFrontierScore)
            : 0.5;
        const passageTf = new Map();
        const termMaxContext = new Map();
        for (const sentence of sentences) {
            const literals = await tokenizeQueryLiterals(sentence, true);
            const phrases = extractEnglishProperPhrases(sentence);
            // Context(s) = sum_{w in uniq(s) ∩ Q} IDF(w)
            let contextScore = 0;
            const seenQueryInSentence = new Set();
            for (const tok of literals) {
                if (queryMatchSet.has(tok) && !seenQueryInSentence.has(tok)) {
                    seenQueryInSentence.add(tok);
                    contextScore += queryIdfMap.get(tok) ?? 0;
                }
            }
            const sentenceCandidates = new Map();
            for (const tok of literals) {
                if (!isExcludedCandidateTerm(tok, excludedNormalized)) {
                    sentenceCandidates.set(tok, false);
                }
            }
            for (const phrase of phrases) {
                if (!isExcludedCandidateTerm(phrase, excludedNormalized)) {
                    sentenceCandidates.set(phrase, true);
                }
            }
            // Count occurrences within the sentence for accurate tf_{p,t}
            for (const tok of literals) {
                if (sentenceCandidates.has(tok)) {
                    const prev = passageTf.get(tok);
                    passageTf.set(tok, { count: (prev?.count ?? 0) + 1, isPhrase: false });
                }
            }
            for (const phrase of phrases) {
                if (sentenceCandidates.has(phrase)) {
                    const prev = passageTf.get(phrase);
                    passageTf.set(phrase, { count: (prev?.count ?? 0) + 1, isPhrase: true });
                }
            }
            for (const term of sentenceCandidates.keys()) {
                const prevCtx = termMaxContext.get(term) ?? 0;
                if (contextScore > prevCtx) {
                    termMaxContext.set(term, contextScore);
                }
            }
        }
        for (const [term, info] of passageTf.entries()) {
            const df = await getDf(term, 1);
            const idf = computeSmoothIdf(totalChunks, df);
            const maxCtx = termMaxContext.get(term) ?? 0;
            const termScore = (1 + Math.log(info.count)) * idf * (1 + maxCtx) * weightP;
            const existing = bestTermScores.get(term);
            if (!existing || termScore > existing.score) {
                bestTermScores.set(term, {
                    score: termScore,
                    idf,
                    tf: info.count,
                    isPhrase: info.isPhrase,
                });
            }
        }
    }
    const ranked = [];
    for (const [term, stats] of bestTermScores.entries()) {
        ranked.push({
            term,
            score: stats.score,
            idf: stats.idf,
            tf: stats.tf,
            ...(stats.isPhrase ? { isPhrase: true } : {}),
        });
    }
    ranked.sort((a, b) => b.score - a.score || b.term.length - a.term.length || a.term.localeCompare(b.term));
    return ranked.slice(0, limit);
}
/**
 * Round-robin interleave ranked candidate lists across hops/terms, deduplicating
 * while preserving first-seen rank priority up to `limit`.
 */
export function interleaveCandidateLists(lists, limit, getKey = (item) => String(item)) {
    const cap = Math.max(0, Math.floor(limit));
    if (cap === 0 || lists.length === 0) {
        return [];
    }
    const maxLen = lists.reduce((m, list) => Math.max(m, list.length), 0);
    const seen = new Set();
    const out = [];
    for (let pos = 0; pos < maxLen && out.length < cap; pos += 1) {
        for (const list of lists) {
            if (pos >= list.length) {
                continue;
            }
            const item = list[pos];
            const key = getKey(item);
            if (seen.has(key)) {
                continue;
            }
            seen.add(key);
            out.push(item);
            if (out.length >= cap) {
                break;
            }
        }
    }
    return out;
}
async function repairDiacriticQueryTerms(rawQuery, lookupVocabulary) {
    if (!lookupVocabulary) {
        return { repairedQuery: rawQuery, repairedTerms: [] };
    }
    const repairedTerms = [];
    const rawMatches = [...rawQuery.matchAll(RE_QUERY_RAW_WORD)];
    if (rawMatches.length === 0) {
        return { repairedQuery: rawQuery, repairedTerms };
    }
    let rebuilt = "";
    let cursor = 0;
    for (const m of rawMatches) {
        const token = m[0];
        const start = m.index ?? 0;
        rebuilt += rawQuery.slice(cursor, start);
        cursor = start + token.length;
        const lower = token.toLowerCase();
        const folded = stripDiacritics(lower);
        let replacement = token;
        if (folded && !isStopword(folded)) {
            const variants = await lookupVocabulary(folded);
            if (variants.length > 0) {
                const hasExact = variants.some((v) => v.term.toLowerCase() === lower && v.df > 0);
                if (!hasExact) {
                    const sorted = [...variants]
                        .filter((v) => v.df > 0)
                        .sort((a, b) => b.df - a.df || a.term.localeCompare(b.term));
                    const best = sorted[0];
                    if (best && best.term.toLowerCase() !== lower) {
                        replacement = best.term;
                        repairedTerms.push({ from: token, to: best.term });
                    }
                }
            }
        }
        rebuilt += replacement;
    }
    rebuilt += rawQuery.slice(cursor);
    return { repairedQuery: rebuilt, repairedTerms };
}
function findLongestMultiWordTitleMatch(phrase, corpusTitles) {
    const phraseWords = new Set(phrase
        .toLowerCase()
        .split(/\s+/)
        .filter((w) => w.length >= 2 && !isStopword(w)));
    if (phraseWords.size === 0) {
        return null;
    }
    let bestTitle = null;
    let bestScore = 0;
    for (const title of corpusTitles) {
        const words = title.trim().split(/\s+/).filter(Boolean);
        if (words.length < 2) {
            continue;
        }
        const overlap = words.filter((w) => phraseWords.has(w.toLowerCase())).length;
        if (overlap === 0) {
            continue;
        }
        const rankScore = overlap * 1000 + title.length;
        if (rankScore > bestScore) {
            bestScore = rankScore;
            bestTitle = title.trim();
        }
    }
    return bestTitle;
}
function applyOptionalDiversification(candidates, topK) {
    const remaining = [...candidates];
    const selected = [];
    const tokenSets = new Map();
    const getTokens = (c) => {
        let set = tokenSets.get(c.id);
        if (!set) {
            set = new Set(`${c.title} ${c.text}`
                .toLowerCase()
                .split(/\W+/)
                .filter((w) => w.length >= 2));
            tokenSets.set(c.id, set);
        }
        return set;
    };
    while (selected.length < topK && remaining.length > 0) {
        let bestIdx = 0;
        let bestMmr = -Infinity;
        for (let i = 0; i < remaining.length; i += 1) {
            const cand = remaining[i];
            let maxSim = 0;
            const candSet = getTokens(cand);
            for (const sel of selected) {
                const selSet = getTokens(sel);
                let inter = 0;
                for (const t of candSet) {
                    if (selSet.has(t))
                        inter += 1;
                }
                const union = candSet.size + selSet.size - inter;
                const sim = union > 0 ? inter / union : 0;
                if (sim > maxSim)
                    maxSim = sim;
            }
            const mmr = 0.7 * cand.score - 0.3 * maxSim;
            if (mmr > bestMmr) {
                bestMmr = mmr;
                bestIdx = i;
            }
        }
        selected.push(remaining.splice(bestIdx, 1)[0]);
    }
    return selected;
}
function sortCandidatesByScore(list) {
    return list.sort((a, b) => b.score - a.score || b.bm25Score - a.bm25Score);
}
/**
 * Execute the complete SAG2 V10 multi-hop retrieval pipeline:
 * 1. Diacritic alias repair via `retrieval_vocabulary`;
 * 2. Hop 0 BM25 recall + top-5 `protected` lock + unified `Scorer`;
 * 3. Hop 1..`maxHops` sentence-aware `TermScore` expansion with multi-word proper-noun
 *    title fallback, parallel conditional BM25 + `interleaveCandidateLists`, and
 *    pool rescoring (`protected ∪ carried ∪ candidates`) with shared context;
 * 4. Optional diversification (`diversify: false` default) and multi-hop trace output.
 */
export async function runSag2DeepSearch(params) {
    const candidateK = Math.max(1, Math.floor(params.candidateK ?? DEFAULT_CANDIDATE_K));
    const seedK = Math.max(1, Math.floor(params.seedK ?? DEFAULT_SEED_K));
    const expansionTermLimit = Math.max(1, Math.floor(params.expansionTermLimit ?? DEFAULT_EXPANSION_TERM_LIMIT));
    const maxHops = Math.min(2, Math.max(0, Math.floor(params.maxHops ?? DEFAULT_MAX_HOPS)));
    const topK = Math.max(1, Math.floor(params.topK ?? DEFAULT_TOP_K));
    const diversify = params.diversify ?? false;
    const { repairedQuery, repairedTerms } = await repairDiacriticQueryTerms(params.query, params.lookupVocabulary);
    const queryLiterals = await tokenizeQueryLiterals(repairedQuery, true);
    const queryTerms = new Set(queryLiterals);
    const hop0Raw = await params.searchFts({ query: repairedQuery, limit: candidateK });
    const poolMap = new Map();
    for (const hit of hop0Raw) {
        if (!poolMap.has(hit.id)) {
            const bm25 = Number.isFinite(hit.bm25Score) ? hit.bm25Score : hit.score;
            poolMap.set(hit.id, {
                ...hit,
                bm25Score: bm25,
                score: bm25,
                hopFound: 0,
            });
        }
    }
    const orderedHop0 = [...poolMap.values()];
    const protectedIds = new Set(orderedHop0.slice(0, Math.min(PROTECTED_TOP_BM25_COUNT, orderedHop0.length)).map((c) => c.id));
    for (const id of protectedIds) {
        const item = poolMap.get(id);
        if (item) {
            item.protected = true;
        }
    }
    const hopTraces = [];
    if (orderedHop0.length === 0) {
        return {
            hits: [],
            trace: {
                query: params.query,
                repairedQuery,
                repairedTerms,
                hops: hopTraces,
                backend: params.scorer.backend,
                degraded: params.scorer.backend === "bm25-only",
                ...(params.scorer.backend === "bm25-only"
                    ? { degradedReason: "BM25-only scoring mode" }
                    : {}),
            },
            backend: params.scorer.backend,
            degraded: params.scorer.backend === "bm25-only",
        };
    }
    const hop0Scored = await params.scorer.score({
        question: params.query,
        candidates: orderedHop0.map((c) => ({
            id: c.id,
            title: c.title,
            heading: c.heading,
            passage: c.text,
            bm25Score: c.bm25Score,
            sourceKind: c.sourceKind,
        })),
        hop: 0,
        timeoutMs: params.timeoutMs,
        signal: params.signal,
    });
    for (const [id, s] of hop0Scored.scores) {
        const item = poolMap.get(id);
        if (item) {
            item.score = s;
        }
    }
    let rankedPool = sortCandidatesByScore([...poolMap.values()]);
    const expandedIds = new Set();
    const hop0Frontier = rankedPool.slice(0, seedK);
    hopTraces.push({
        hop: 0,
        candidateCount: orderedHop0.length,
        protectedIds: [...protectedIds],
        frontierIds: hop0Frontier.map((c) => c.id),
        expansionTerms: [],
        newCandidateIds: orderedHop0.map((c) => c.id),
        titleFallbacks: [],
        backend: hop0Scored.backend,
        degraded: hop0Scored.degraded,
        ...(hop0Scored.degradedReason ? { degradedReason: hop0Scored.degradedReason } : {}),
    });
    let finalBackend = hop0Scored.backend;
    let degraded = hop0Scored.degraded;
    let degradedReason = hop0Scored.degradedReason;
    if (!degraded && maxHops > 0) {
        const totalChunks = typeof params.totalChunks === "function"
            ? Math.max(1, Number(await params.totalChunks()))
            : Math.max(1, Number(params.totalChunks ?? Math.max(100, orderedHop0.length * 10)));
        const dfLookup = params.dfLookup ?? (() => 1);
        let cachedTitles = null;
        for (let hop = 1; hop <= maxHops; hop += 1) {
            const frontier = rankedPool.filter((c) => !expandedIds.has(c.id)).slice(0, seedK);
            if (frontier.length === 0) {
                break;
            }
            for (const f of frontier) {
                expandedIds.add(f.id);
            }
            const expansionTerms = await computeExpansionTerms({
                frontier: frontier.map((f) => ({
                    id: f.id,
                    title: f.title,
                    heading: f.heading,
                    passage: f.text,
                    score: f.score,
                })),
                queryTerms,
                totalChunks,
                dfLookup,
                limit: expansionTermLimit,
            });
            if (expansionTerms.length === 0) {
                break;
            }
            const titleFallbacks = [];
            const seenIds = new Set(poolMap.keys());
            const perTermLists = await Promise.all(expansionTerms.map(async (exp) => {
                let hits = await params.searchFts({
                    query: `${repairedQuery} ${exp.term}`,
                    mode: "all",
                    limit: candidateK,
                });
                if (hits.length === 0) {
                    hits = await params.searchFts({
                        query: exp.term,
                        mode: "all",
                        limit: candidateK,
                    });
                }
                if (hits.length === 0 && exp.isPhrase && params.lookupCorpusTitles) {
                    if (cachedTitles === null) {
                        cachedTitles = await params.lookupCorpusTitles();
                    }
                    const fallbackTitle = findLongestMultiWordTitleMatch(exp.term, cachedTitles);
                    if (fallbackTitle) {
                        titleFallbacks.push({ phrase: exp.term, matchedTitle: fallbackTitle });
                        hits = await params.searchFts({
                            query: fallbackTitle,
                            limit: candidateK,
                        });
                    }
                }
                return hits
                    .filter((h) => !seenIds.has(h.id))
                    .map((h) => ({
                    ...h,
                    bm25Score: Number.isFinite(h.bm25Score) ? h.bm25Score : h.score,
                    hopFound: hop,
                    viaTerms: [exp.term],
                }));
            }));
            const newCandidates = interleaveCandidateLists(perTermLists, candidateK, (c) => c.id);
            if (newCandidates.length === 0) {
                hopTraces.push({
                    hop,
                    candidateCount: 0,
                    protectedIds: [...protectedIds],
                    frontierIds: frontier.map((f) => f.id),
                    expansionTerms,
                    newCandidateIds: [],
                    titleFallbacks,
                    backend: finalBackend,
                    degraded: false,
                });
                break;
            }
            // Pool assembly: protected ∪ carried ∪ newCandidates
            const rescoreMap = new Map();
            for (const id of protectedIds) {
                const p = poolMap.get(id);
                if (p)
                    rescoreMap.set(id, p);
            }
            for (const carried of frontier) {
                rescoreMap.set(carried.id, carried);
            }
            for (const item of rankedPool.slice(0, seedK)) {
                rescoreMap.set(item.id, item);
            }
            for (const cand of newCandidates) {
                if (!rescoreMap.has(cand.id)) {
                    rescoreMap.set(cand.id, cand);
                }
                if (!poolMap.has(cand.id)) {
                    poolMap.set(cand.id, cand);
                }
            }
            const rescoreList = [...rescoreMap.values()];
            const contextPassages = frontier
                .slice(0, 5)
                .map((f) => `[${f.title}] ${f.text}`);
            const hopScored = await params.scorer.score({
                question: params.query,
                candidates: rescoreList.map((c) => ({
                    id: c.id,
                    title: c.title,
                    heading: c.heading,
                    passage: c.text,
                    bm25Score: c.bm25Score,
                    sourceKind: c.sourceKind,
                })),
                contextPassages,
                frontierTerms: expansionTerms.map((t) => t.term),
                hop,
                timeoutMs: params.timeoutMs,
                signal: params.signal,
            });
            if (hopScored.degraded) {
                degraded = true;
                degradedReason = hopScored.degradedReason;
                finalBackend = hopScored.backend;
                hopTraces.push({
                    hop,
                    candidateCount: rescoreList.length,
                    protectedIds: [...protectedIds],
                    frontierIds: frontier.map((f) => f.id),
                    expansionTerms,
                    newCandidateIds: newCandidates.map((c) => c.id),
                    titleFallbacks,
                    backend: hopScored.backend,
                    degraded: true,
                    ...(hopScored.degradedReason ? { degradedReason: hopScored.degradedReason } : {}),
                });
                break;
            }
            finalBackend = hopScored.backend;
            for (const [id, score] of hopScored.scores) {
                const entry = poolMap.get(id);
                if (entry) {
                    entry.score = score;
                }
            }
            rankedPool = sortCandidatesByScore([...poolMap.values()]);
            hopTraces.push({
                hop,
                candidateCount: rescoreList.length,
                protectedIds: [...protectedIds],
                frontierIds: frontier.map((f) => f.id),
                expansionTerms,
                newCandidateIds: newCandidates.map((c) => c.id),
                titleFallbacks,
                backend: hopScored.backend,
                degraded: false,
            });
        }
    }
    const hits = diversify
        ? applyOptionalDiversification(rankedPool, topK)
        : rankedPool.slice(0, topK);
    return {
        hits,
        trace: {
            query: params.query,
            repairedQuery,
            repairedTerms,
            hops: hopTraces,
            backend: finalBackend,
            degraded,
            ...(degradedReason ? { degradedReason } : {}),
        },
        backend: finalBackend,
        degraded,
        ...(degradedReason ? { degradedReason } : {}),
    };
}
//# sourceMappingURL=sag2.js.map