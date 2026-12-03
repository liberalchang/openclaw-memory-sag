/**
 * Shared-term selection and snippet truncation for `sag_explore_evidence`.
 * Pure helpers only; storage access lives in `StorageHost` / `LibraryStorage`.
 */

import { truncateUtf16Safe } from "../host-compat/text.js";
import type { ExploreSharedTerm } from "./graph.js";

export const EVIDENCE_TEXT_MAX_CHARS = 1200;

export type ExploreTermWeight = {
  term: string;
  weight: number;
};

export type ExploreEvidenceSnippet = {
  chunkId: string;
  path: string;
  startLine: number;
  endLine: number;
  text: string;
};

export type EvidenceChunkLike = {
  chunkId: string;
  path: string;
  startLine: number;
  endLine: number;
  text: string;
};

function finitePositive(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

/**
 * Intersect two summaries' terms and rank each shared term by the product of
 * its stored weights (`weight_a * weight_b DESC, term ASC`).
 */
export function sharedExploreTerms(
  from: ReadonlyArray<ExploreTermWeight>,
  to: ReadonlyArray<ExploreTermWeight>,
): ExploreSharedTerm[] {
  const toWeights = new Map<string, number>();
  for (const term of to) {
    if (!term.term || !finitePositive(term.weight)) {
      continue;
    }
    toWeights.set(term.term, Math.max(toWeights.get(term.term) ?? 0, term.weight));
  }

  const out: ExploreSharedTerm[] = [];
  const seen = new Set<string>();
  for (const term of from) {
    if (!term.term || !finitePositive(term.weight) || seen.has(term.term)) {
      continue;
    }
    const other = toWeights.get(term.term);
    if (other === undefined || other <= 0) {
      continue;
    }
    seen.add(term.term);
    out.push({ term: term.term, score: term.weight * other });
  }

  out.sort((a, b) => b.score - a.score || a.term.localeCompare(b.term));
  return out;
}

/**
 * Resolve the evidence term: an explicit `requested` term must be shared, while
 * omitting it picks the highest-contribution shared term. Returns `undefined`
 * only when no term is shared and none was requested.
 */
export function resolveEvidenceTerm(
  shared: ReadonlyArray<ExploreSharedTerm>,
  requested?: string,
): string | undefined {
  if (requested !== undefined) {
    if (!shared.some((term) => term.term === requested)) {
      throw new Error(
        `Term "${requested}" is not shared by the requested Explore nodes.`,
      );
    }
    return requested;
  }
  return shared[0]?.term;
}

/** Project one hydrated chunk to a citation-shaped snippet truncated to 1200 UTF-16 chars. */
export function evidenceSnippet(chunk: EvidenceChunkLike): ExploreEvidenceSnippet {
  return {
    chunkId: chunk.chunkId,
    path: chunk.path,
    startLine: chunk.startLine,
    endLine: chunk.endLine,
    text: truncateUtf16Safe(chunk.text, EVIDENCE_TEXT_MAX_CHARS),
  };
}
