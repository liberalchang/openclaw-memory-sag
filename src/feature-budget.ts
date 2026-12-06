import { truncateUtf16Safe } from "./host-compat/text.js";

/** Host `host-hook-json` hard limits; a read-only mirror so we never emit past them. */
export const HOST_JSON_LIMITS = {
  maxDepth: 32,
  maxNodes: 4096,
  maxObjectKeys: 512,
  maxStringLength: 65_536,
  maxSerializedBytes: 262_144, // 256 KiB
} as const;

/** Runtime head-room below the host limits for outer wrappers and future fields. */
export const SAFE_OUTPUT_BUDGET = {
  maxJsonNodes: 3800,
  maxSerializedBytes: 220 * 1024, // 220 KiB
  chronicleMaxBytes: 24 * 1024, // keep the existing Chronicle 24 KiB budget
} as const;

/** Single source of truth for the bounded output of every feature surface. */
export const FEATURE_BUDGET = {
  // Visual rows and graph elements
  maxVisualRows: 200,
  maxExploreNodes: 200,
  maxExploreExpandNodes: 80,
  maxExploreExpandDepth: 2,
  maxExploreEdges: 300,
  exploreLodThreshold: 64,
  maxExploreEgoNodes: 30,
  maxExploreEgoEdges: 60,

  // Explore edge shared-term budgets (keep 200 nodes + 300 edges under 4096)
  maxExploreCoarseEdgeTerms: 2,
  maxExploreExpandEdgeTerms: 4,
  maxExploreNeighborTerms: 16,
  maxExploreSharedClaims: 30,

  // Text truncation
  titleMaxChars: 120,
  excerptMaxChars: 240,
  anchorQuoteMaxChars: 240,
  hintMaxChars: 300,

  // Embedded list budgets per row
  maxListTagsPerRow: 12,
  maxListAliasesPerRow: 8,
  maxListAnchorWarningsPerRow: 5,
  maxListIssues: 20,
  maxTimelineEntitiesPerRow: 20,

  // Default page sizes
  defaultRecordsLimit: 50,
  defaultRecentLimit: 50,
  defaultTimelineLimit: 20,
  maxTimelineLimit: 100,
} as const;

export type HostJsonLimits = {
  maxDepth: number;
  maxNodes: number;
  maxObjectKeys: number;
  maxStringLength: number;
  maxSerializedBytes: number;
};

export type PluginJsonInspection = {
  ok: boolean;
  reason?: string;
  nodes: number;
  maxDepth: number;
  maxObjectKeys: number;
  maxStringLength: number;
  serializedBytes: number;
  topPaths?: Array<{ path: string; nodes: number }>;
};

const TOP_PATH_LIMIT = 5;

/** Truncate a display title without splitting a UTF-16 surrogate pair. */
export function truncateTitle(text: string): string {
  return truncateUtf16Safe(text, FEATURE_BUDGET.titleMaxChars);
}

/** Trim and truncate a preview/excerpt to the shared 240-character budget. */
export function truncateExcerpt(text: string): string {
  return truncateUtf16Safe(text.trim(), FEATURE_BUDGET.excerptMaxChars);
}

/**
 * Walk a value with the host's bounded-JSON rules: depth, node count, object keys,
 * string length, serialized bytes, plain-object prototypes, cycles, and non-finite
 * numbers. `text` returns the observed maxima so callers can budget before emitting.
 */
export function inspectPluginJsonValue(
  value: unknown,
  limits: Partial<HostJsonLimits> = {},
): PluginJsonInspection {
  const resolved: HostJsonLimits = { ...HOST_JSON_LIMITS, ...limits };
  const state = {
    nodes: 0,
    maxDepth: 0,
    maxObjectKeys: 0,
    maxStringLength: 0,
    reason: undefined as string | undefined,
  };
  const ancestors = new Set<object>();
  const topCounts = new Map<string, number>();

  const fail = (reason: string): false => {
    if (state.reason === undefined) {
      state.reason = reason;
    }
    return false;
  };

  const walk = (node: unknown, depth: number, path: string, top: string | undefined): boolean => {
    state.nodes += 1;
    if (top !== undefined) {
      topCounts.set(top, (topCounts.get(top) ?? 0) + 1);
    }
    if (depth > state.maxDepth) {
      state.maxDepth = depth;
    }
    if (depth > resolved.maxDepth) {
      return fail(`maxDepth exceeded: ${depth} > ${resolved.maxDepth}`);
    }
    if (state.nodes > resolved.maxNodes) {
      return fail(`maxNodes exceeded: ${state.nodes} > ${resolved.maxNodes}`);
    }
    if (node === null || typeof node === "boolean") {
      return true;
    }
    if (typeof node === "number") {
      return Number.isFinite(node) ? true : fail(`non-finite number at ${path}`);
    }
    if (typeof node === "string") {
      if (node.length > state.maxStringLength) {
        state.maxStringLength = node.length;
      }
      if (node.length > resolved.maxStringLength) {
        return fail(`maxStringLength exceeded: ${node.length} > ${resolved.maxStringLength}`);
      }
      return true;
    }
    if (node === undefined) {
      return fail(`undefined value at ${path}`);
    }
    if (typeof node === "bigint" || typeof node === "symbol" || typeof node === "function") {
      return fail(`unsupported ${typeof node} at ${path}`);
    }

    if (ancestors.has(node as object)) {
      return fail(`cycle detected at ${path}`);
    }

    if (Array.isArray(node)) {
      ancestors.add(node);
      for (let index = 0; index < node.length; index += 1) {
        if (!walk(node[index], depth + 1, `${path}[${index}]`, top ?? String(index))) {
          ancestors.delete(node);
          return false;
        }
      }
      ancestors.delete(node);
      return true;
    }

    const proto = Object.getPrototypeOf(node);
    if (proto !== Object.prototype && proto !== null) {
      return fail(`non-plain object at ${path}`);
    }
    const keys = Object.keys(node as object);
    if (keys.length > state.maxObjectKeys) {
      state.maxObjectKeys = keys.length;
    }
    if (keys.length > resolved.maxObjectKeys) {
      return fail(`maxObjectKeys exceeded: ${keys.length} > ${resolved.maxObjectKeys}`);
    }
    ancestors.add(node as object);
    for (const key of keys) {
      const child = (node as Record<string, unknown>)[key];
      // JSON.stringify drops undefined object properties, so they consume no node.
      if (child === undefined) {
        continue;
      }
      if (!walk(child, depth + 1, `${path}.${key}`, top ?? key)) {
        ancestors.delete(node as object);
        return false;
      }
    }
    ancestors.delete(node as object);
    return true;
  };

  const walked = walk(value, 0, "$", undefined);
  let serializedBytes = 0;
  let serializedReason: string | undefined;
  if (walked) {
    try {
      serializedBytes = new TextEncoder().encode(JSON.stringify(value)).byteLength;
    } catch (error) {
      serializedReason =
        error instanceof Error ? `serialize failed: ${error.message}` : "serialize failed";
    }
    if (serializedReason === undefined && serializedBytes > resolved.maxSerializedBytes) {
      serializedReason = `maxSerializedBytes exceeded: ${serializedBytes} > ${resolved.maxSerializedBytes}`;
    }
  }

  const reason = state.reason ?? serializedReason;
  const inspection: PluginJsonInspection = {
    ok: reason === undefined,
    nodes: state.nodes,
    maxDepth: state.maxDepth,
    maxObjectKeys: state.maxObjectKeys,
    maxStringLength: state.maxStringLength,
    serializedBytes,
  };
  if (reason !== undefined) {
    inspection.reason = reason;
  }
  if (topCounts.size > 0) {
    inspection.topPaths = [...topCounts.entries()]
      .map(([path, nodes]) => ({ path, nodes }))
      .sort((a, b) => b.nodes - a.nodes || a.path.localeCompare(b.path))
      .slice(0, TOP_PATH_LIMIT);
  }
  return inspection;
}

/** Whether `value` satisfies the host's bounded-JSON contract. */
export function isPluginJsonValue(
  value: unknown,
  limits: Partial<HostJsonLimits> = {},
): boolean {
  return inspectPluginJsonValue(value, limits).ok;
}

export type AdmitRowsBudget = {
  maxNodes?: number;
  maxBytes?: number;
};

export type AdmitRowsResult<TRow, TPayload> = {
  admitted: TRow[];
  payload: TPayload;
  cappedByBudget: boolean;
};

/**
 * Admit the longest prefix of `rows` whose assembled payload fits the JSON budget.
 * A full page costs one inspection; a full page that overflows is narrowed with a
 * binary search over the prefix length, never a quadratic re-serialize loop.
 */
export function admitRowsWithinBudget<TRow, TPayload>(
  rows: readonly TRow[],
  buildPayload: (admitted: TRow[]) => TPayload,
  budget: AdmitRowsBudget = {},
): AdmitRowsResult<TRow, TPayload> {
  const limits: Partial<HostJsonLimits> = {
    maxNodes: budget.maxNodes ?? SAFE_OUTPUT_BUDGET.maxJsonNodes,
    maxSerializedBytes: budget.maxBytes ?? SAFE_OUTPUT_BUDGET.maxSerializedBytes,
  };
  const all = [...rows];
  if (all.length === 0) {
    return { admitted: [], payload: buildPayload([]), cappedByBudget: false };
  }

  const fullPayload = buildPayload(all);
  if (isPluginJsonValue(fullPayload, limits)) {
    return { admitted: all, payload: fullPayload, cappedByBudget: false };
  }

  let low = 1;
  let high = all.length - 1;
  let best = 0;
  let bestPayload: TPayload | undefined;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    const candidate = buildPayload(all.slice(0, mid));
    if (isPluginJsonValue(candidate, limits)) {
      best = mid;
      bestPayload = candidate;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  if (best === 0 || bestPayload === undefined) {
    throw new Error(
      "Feature output budget cannot admit even one row; inspect the source record directly.",
    );
  }
  return { admitted: all.slice(0, best), payload: bestPayload, cappedByBudget: true };
}
