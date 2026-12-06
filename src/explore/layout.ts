/**
 * O-10 canonical force layout for Explore graphs.
 *
 * Browser-safe (zero `node:*` imports) so the storage worker, the plugin
 * service and the Control UI all share one deterministic layout. The browser
 * renderer delegates its legacy `computeForceLayout` here and maps the cached
 * canonical coordinates onto the current canvas instead of recomputing.
 */

export const CANONICAL_LAYOUT_WIDTH = 1000;
export const CANONICAL_LAYOUT_HEIGHT = 1000;
/** Bump when the algorithm changes so every stored layout row is invalidated. */
export const LAYOUT_ALGO_VERSION = 1;
/** Per-partition / per-library cap; the oldest `computed_ms` rows are evicted. */
export const MAX_LAYOUT_CACHE_ENTRIES = 64;
export const MIN_LAYOUT_MARGIN = 24;

export type CanonicalLayoutNode = { id: string; degree: number };
export type CanonicalLayoutEdge = { from: string; to: string; score: number };

export type CanonicalLayoutOptions = {
  width?: number;
  height?: number;
  iterations?: number;
};

/** `[nodeId, x, y]` integer coordinates inside `[margin, width - margin]`. */
export type CanonicalLayoutPoint = [id: string, x: number, y: number];

/** Normalized layout payload returned by `explore` when `includeLayout` is on. */
export type ExploreLayoutPayload = {
  version: number;
  algoVersion: number;
  width: number;
  height: number;
  cached: boolean;
  coords: number[];
};

function safeDimension(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

/** Deterministic node order: degree DESC, id ASC, so caller order never matters. */
function orderedNodes(nodes: ReadonlyArray<CanonicalLayoutNode>): CanonicalLayoutNode[] {
  return [...nodes].sort(
    (a, b) =>
      (Number.isFinite(b.degree) ? b.degree : 0) - (Number.isFinite(a.degree) ? a.degree : 0) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

/**
 * Compute the canonical layout once. Deterministic: a golden-spiral seed ordered
 * by (degree DESC, id ASC), 160 cooling iterations, then integer coordinates
 * clamped to `[MIN_LAYOUT_MARGIN, width - MIN_LAYOUT_MARGIN]`.
 */
export function computeCanonicalForceLayout(
  nodes: ReadonlyArray<CanonicalLayoutNode>,
  edges: ReadonlyArray<CanonicalLayoutEdge>,
  options: CanonicalLayoutOptions = {},
): CanonicalLayoutPoint[] {
  if (nodes.length === 0) {
    return [];
  }
  const width = safeDimension(options.width, CANONICAL_LAYOUT_WIDTH);
  const height = safeDimension(options.height, CANONICAL_LAYOUT_HEIGHT);
  const iterations = Math.max(
    1,
    Math.floor(
      options.iterations !== undefined && Number.isFinite(options.iterations)
        ? options.iterations
        : 160,
    ),
  );
  const margin = Math.min(MIN_LAYOUT_MARGIN, width / 2, height / 2);
  const cx = width / 2;
  const cy = height / 2;
  const spread = Math.min(width, height) * 0.36;

  const order = orderedNodes(nodes);
  const indexById = new Map<string, number>();
  order.forEach((node, index) => {
    if (!indexById.has(node.id)) {
      indexById.set(node.id, index);
    }
  });

  const count = order.length;
  const xs = new Float64Array(count);
  const ys = new Float64Array(count);
  const vxs = new Float64Array(count);
  const vys = new Float64Array(count);

  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let index = 0; index < count; index += 1) {
    if (index === 0) {
      xs[index] = cx;
      ys[index] = cy;
      continue;
    }
    const angle = index * golden;
    const radius = spread * Math.sqrt(index / count);
    xs[index] = cx + Math.cos(angle) * radius;
    ys[index] = cy + Math.sin(angle) * radius;
  }

  const links: Array<{ a: number; b: number; score: number }> = [];
  for (const edge of edges) {
    const a = indexById.get(edge.from);
    const b = indexById.get(edge.to);
    if (a === undefined || b === undefined || a === b) {
      continue;
    }
    const score = Number.isFinite(edge.score) ? edge.score : 0;
    links.push({ a, b, score: Math.max(0.05, Math.min(1, score)) });
  }

  const repulsion = Math.max(900, (width * height) / Math.max(1, count * 10));
  const desired = Math.max(70, Math.min(160, Math.min(width, height) * 0.28));

  for (let step = 0; step < iterations; step += 1) {
    const cooling = 1 - step / (iterations + 1);

    for (let i = 0; i < count; i += 1) {
      for (let j = i + 1; j < count; j += 1) {
        let dx = xs[i]! - xs[j]!;
        let dy = ys[i]! - ys[j]!;
        let distSq = dx * dx + dy * dy;
        if (distSq < 1) {
          dx = i - j || 1;
          dy = 1;
          distSq = dx * dx + dy * dy;
        }
        const dist = Math.sqrt(distSq);
        const force = (repulsion / distSq) * cooling;
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        vxs[i]! += fx;
        vys[i]! += fy;
        vxs[j]! -= fx;
        vys[j]! -= fy;
      }
    }

    for (const link of links) {
      const dx = xs[link.b]! - xs[link.a]!;
      const dy = ys[link.b]! - ys[link.a]!;
      const dist = Math.max(1, Math.hypot(dx, dy));
      const spring = (dist - desired) * 0.015 * (0.4 + link.score);
      const fx = (dx / dist) * spring;
      const fy = (dy / dist) * spring;
      vxs[link.a]! += fx;
      vys[link.a]! += fy;
      vxs[link.b]! -= fx;
      vys[link.b]! -= fy;
    }

    for (let i = 0; i < count; i += 1) {
      vxs[i]! += (cx - xs[i]!) * 0.008;
      vys[i]! += (cy - ys[i]!) * 0.008;
      xs[i]! += Math.max(-24, Math.min(24, vxs[i]!)) * cooling;
      ys[i]! += Math.max(-24, Math.min(24, vys[i]!)) * cooling;
      vxs[i]! *= 0.82;
      vys[i]! *= 0.82;
      xs[i] = Math.max(margin, Math.min(width - margin, xs[i]!));
      ys[i] = Math.max(margin, Math.min(height - margin, ys[i]!));
    }
  }

  const byId = new Map<string, CanonicalLayoutPoint>();
  order.forEach((node, index) => {
    if (!byId.has(node.id)) {
      const x = Math.round(Math.max(margin, Math.min(width - margin, xs[index]!)));
      const y = Math.round(Math.max(margin, Math.min(height - margin, ys[index]!)));
      byId.set(node.id, [node.id, x, y]);
    }
  });
  // Return every input node in caller order; duplicate ids reuse one coordinate.
  const result: CanonicalLayoutPoint[] = [];
  const seen = new Set<string>();
  for (const node of nodes) {
    const point = byId.get(node.id);
    if (point && !seen.has(node.id)) {
      seen.add(node.id);
      result.push(point);
    }
  }
  return result;
}
