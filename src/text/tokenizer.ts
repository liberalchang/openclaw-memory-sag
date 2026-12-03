import { porterStem } from "./porter.js";
import { EXPLORE_NOISE_WORDS, isStopword } from "./stopwords.js";

/** Token representation emitted by the CJK + Porter segmentation pipeline. */
export type TokenItem = {
  token: string;
  stem?: string;
  kind: "cjk" | "word" | "name_phrase";
};

type JiebaApi = {
  cut_for_search: (text: string, hmm?: boolean | null) => string[];
};

const MAX_CACHE_TOTAL_BYTES = 8 * 1024 * 1024;
const MAX_CACHE_ITEM_BYTES = 8192;

const RE_CJK_RUN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;
const RE_SAFE_LITERAL = /[\p{L}\p{N}\p{M}]+/gu;
const RE_ASCII_ALPHA = /^[a-z]{3,}$/;
const RE_PURE_DIGITS = /^\d+$/;
const RE_SINGLE_ASCII = /^[a-z0-9]$/;
const RE_EXPLORE_CODE_NOISE =
  /^\s*(?:import\b|export\b|use\s+[a-zA-Z_]|#include\b|package\s+[a-zA-Z_]|(?:const|let|var)\s+\w+\s*=\s*require\s*\()/i;
const RE_EXPLORE_COPYRIGHT_NOISE =
  /\b(?:copyright\s*(?:\(c\)|©)?|spdx-license-identifier|all\s+rights\s+reserved|licensed\s+under)\b/i;

type CacheEntry = {
  items: TokenItem[];
  bytes: number;
};

const tokenCache = new Map<string, CacheEntry>();
let tokenCacheBytes = 0;
let jiebaPromise: Promise<JiebaApi> | undefined;

async function loadJieba(): Promise<JiebaApi> {
  const mod = (await import("jieba-wasm")) as unknown as {
    cut_for_search?: (text: string, hmm?: boolean | null) => string[];
    default?: unknown;
  };
  if (typeof mod.cut_for_search === "function") {
    return { cut_for_search: mod.cut_for_search };
  }
  if (typeof mod.default === "function") {
    const initialized = await (mod.default as () => Promise<JiebaApi> | JiebaApi)();
    if (initialized && typeof initialized.cut_for_search === "function") {
      return initialized;
    }
  }
  if (
    mod.default &&
    typeof (mod.default as JiebaApi).cut_for_search === "function"
  ) {
    return mod.default as JiebaApi;
  }
  throw new Error("Failed to initialize jieba-wasm: cut_for_search unavailable");
}

async function getJieba(): Promise<JiebaApi> {
  if (!jiebaPromise) {
    jiebaPromise = loadJieba().catch((err) => {
      jiebaPromise = undefined;
      throw err;
    });
  }
  return jiebaPromise;
}

function estimateItemsBytes(keyBytes: number, items: readonly TokenItem[]): number {
  let bytes = keyBytes + 32;
  for (const item of items) {
    bytes += 24 + item.token.length * 2 + (item.stem ? item.stem.length * 2 : 0);
  }
  return bytes;
}

function getCachedItems(key: string): TokenItem[] | undefined {
  const entry = tokenCache.get(key);
  if (!entry) {
    return undefined;
  }
  tokenCache.delete(key);
  tokenCache.set(key, entry);
  return entry.items;
}

function setCachedItems(key: string, keyBytes: number, items: TokenItem[]): void {
  const existing = tokenCache.get(key);
  if (existing) {
    tokenCacheBytes -= existing.bytes;
    tokenCache.delete(key);
  }
  const bytes = estimateItemsBytes(keyBytes, items);
  if (bytes > MAX_CACHE_TOTAL_BYTES) {
    return;
  }
  while (tokenCacheBytes + bytes > MAX_CACHE_TOTAL_BYTES && tokenCache.size > 0) {
    const oldestKey = tokenCache.keys().next().value;
    if (oldestKey === undefined) {
      break;
    }
    const oldest = tokenCache.get(oldestKey);
    if (oldest) {
      tokenCacheBytes -= oldest.bytes;
    }
    tokenCache.delete(oldestKey);
  }
  tokenCache.set(key, { items, bytes });
  tokenCacheBytes += bytes;
}

function pushWordLiterals(segment: string, out: TokenItem[]): void {
  RE_SAFE_LITERAL.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = RE_SAFE_LITERAL.exec(segment)) !== null) {
    const token = match[0];
    if (RE_ASCII_ALPHA.test(token)) {
      const stem = porterStem(token);
      out.push(stem !== token ? { token, stem, kind: "word" } : { token, kind: "word" });
    } else {
      out.push({ token, kind: "word" });
    }
  }
}

function pushCjkLiterals(jieba: JiebaApi, segment: string, out: TokenItem[]): void {
  const pieces = jieba.cut_for_search(segment, true);
  for (const piece of pieces) {
    RE_SAFE_LITERAL.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = RE_SAFE_LITERAL.exec(piece)) !== null) {
      out.push({ token: match[0], kind: "cjk" });
    }
  }
}

async function segmentToItems(text: string): Promise<TokenItem[]> {
  if (!text) {
    return [];
  }
  const normalized = text.normalize("NFKC").toLowerCase();
  const byteLen = Buffer.byteLength(normalized, "utf8");
  if (byteLen <= MAX_CACHE_ITEM_BYTES) {
    const cached = getCachedItems(normalized);
    if (cached) {
      return cached;
    }
  }

  const jieba = await getJieba();
  const items: TokenItem[] = [];
  let cursor = 0;
  RE_CJK_RUN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = RE_CJK_RUN.exec(normalized)) !== null) {
    if (match.index > cursor) {
      pushWordLiterals(normalized.slice(cursor, match.index), items);
    }
    pushCjkLiterals(jieba, match[0], items);
    cursor = match.index + match[0].length;
  }
  if (cursor < normalized.length) {
    pushWordLiterals(normalized.slice(cursor), items);
  }

  if (byteLen <= MAX_CACHE_ITEM_BYTES) {
    setCachedItems(normalized, byteLen, items);
  }
  return items;
}

/** Clear the bounded 8 MiB tokenizer LRU cache. */
export function clearTokenizerCache(): void {
  tokenCache.clear();
  tokenCacheBytes = 0;
}

/**
 * Tokenize text for Contentless FTS5 indexing using WASM jieba (`cut_for_search`)
 * and dual-emitted English Porter stems (`token` + `stem` when distinct).
 */
export async function tokenizeForIndex(text: string): Promise<string> {
  const items = await segmentToItems(text);
  if (items.length === 0) {
    return "";
  }
  const out: string[] = [];
  for (const item of items) {
    if (isStopword(item.token)) {
      continue;
    }
    out.push(item.token);
    if (item.stem && !isStopword(item.stem)) {
      out.push(item.stem);
    }
  }
  return out.join(" ");
}

/**
 * Tokenize a user search query into FTS5-safe literal terms (stripped of FTS5
 * syntax operators and normalized via jieba + Porter stemming).
 */
export async function tokenizeQueryLiterals(
  query: string,
  stripStopwords = true,
): Promise<string[]> {
  const items = await segmentToItems(query);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    if (stripStopwords && isStopword(item.token)) {
      continue;
    }
    const literal = item.stem ?? item.token;
    if (stripStopwords && isStopword(literal)) {
      continue;
    }
    if (!seen.has(literal)) {
      seen.add(literal);
      out.push(literal);
    }
  }
  return out;
}

/**
 * Extract deduplicated NFKC case-folded vocabulary terms (including stems)
 * for `retrieval_vocabulary` and per-partition document-frequency tables.
 */
export async function extractCaseFoldTerms(text: string): Promise<string[]> {
  const items = await segmentToItems(text);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    if (isStopword(item.token)) {
      continue;
    }
    if (!seen.has(item.token)) {
      seen.add(item.token);
      out.push(item.token);
    }
    if (item.stem && !isStopword(item.stem) && !seen.has(item.stem)) {
      seen.add(item.stem);
      out.push(item.stem);
    }
  }
  return out;
}

function stripExploreNoiseLines(text: string): string {
  const lines = text.split(/\r?\n/);
  const kept: string[] = [];
  for (const line of lines) {
    if (RE_EXPLORE_CODE_NOISE.test(line) || RE_EXPLORE_COPYRIGHT_NOISE.test(line)) {
      continue;
    }
    kept.push(line);
  }
  return kept.join("\n");
}

function isExploreCandidateTerm(token: string): boolean {
  if (isStopword(token) || EXPLORE_NOISE_WORDS.has(token)) {
    return false;
  }
  if (RE_PURE_DIGITS.test(token) || RE_SINGLE_ASCII.test(token)) {
    return false;
  }
  return true;
}

/**
 * Build Top-64 weighted Explore summary terms using `boost * (1 + ln(tf))`,
 * boosting title terms by `+1.5` and heading terms by `+0.5` while stripping
 * code import and copyright boilerplate.
 */
export async function buildExploreSummary(
  title: string,
  chunks: ReadonlyArray<{ heading: string; text: string }>,
): Promise<Array<{ term: string; weight: number }>> {
  const titleTerms = new Set<string>();
  const headingTerms = new Set<string>();
  const tfMap = new Map<string, number>();

  const recordItems = (items: readonly TokenItem[], targetSet?: Set<string>): void => {
    for (const item of items) {
      if (!isExploreCandidateTerm(item.token)) {
        continue;
      }
      targetSet?.add(item.token);
      tfMap.set(item.token, (tfMap.get(item.token) ?? 0) + 1);
    }
  };

  if (title.trim()) {
    recordItems(await segmentToItems(title), titleTerms);
  }
  for (const chunk of chunks) {
    if (chunk.heading.trim()) {
      recordItems(await segmentToItems(chunk.heading), headingTerms);
    }
    if (chunk.text.trim()) {
      const cleaned = stripExploreNoiseLines(chunk.text);
      if (cleaned.trim()) {
        recordItems(await segmentToItems(cleaned));
      }
    }
  }

  const scored: Array<{ term: string; weight: number }> = [];
  for (const [term, tf] of tfMap.entries()) {
    const boost = 1 + (titleTerms.has(term) ? 1.5 : 0) + (headingTerms.has(term) ? 0.5 : 0);
    const weight = boost * (1 + Math.log(tf));
    scored.push({ term, weight });
  }

  scored.sort((a, b) => b.weight - a.weight || a.term.localeCompare(b.term));
  return scored.slice(0, 64);
}
