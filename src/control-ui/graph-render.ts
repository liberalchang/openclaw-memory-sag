/**
 * Hand-written Canvas force-directed graph for the Explore Control UI page.
 * No third-party graph library: a deterministic spring/repulsion layout plus a
 * small interactive renderer with pan, zoom, selection and hit testing.
 */

export type GraphNode = {
  id: string;
  sourceKind: "vault" | "library";
  title: string;
  degree: number;
  nodeKind?: "node" | "cluster";
  memberCount?: number;
  topTerms?: string[];
  recordKind?: "page" | "claim" | "library" | "cluster";
  recordType?: string;
  claimCount?: number;
};

export type GraphSharedTerm = { term: string; score: number };

export type GraphEdgeKind =
  | "shared_claims"
  | "semantic"
  | "claim_entity"
  | "claim_relation"
  | "shared_pages";

export type GraphEdge = {
  from: string;
  to: string;
  score: number;
  terms: GraphSharedTerm[];
  weight?: number;
  edgeKind?: GraphEdgeKind;
  relation?: string;
};

export type GraphPoint = { x: number; y: number };

export type ForceGraphOptions = {
  nodes: GraphNode[];
  edges: GraphEdge[];
  selectedId?: string | null;
  ariaLabel: string;
  onSelectNode: (id: string | null) => void;
  onSelectEdge: (edge: GraphEdge) => void;
  /** Double-click / keyboard activation drill-down hook for cluster and node nodes. */
  onActivateNode?: (id: string) => void;
  /** Localised source-kind label for the hover tooltip. Falls back to the raw kind. */
  kindLabel?: (kind: GraphNode["sourceKind"]) => string;
  /** O-4 rich tooltip line (record type + claim count); falls back to `kindLabel`. */
  describeNode?: (node: GraphNode) => string | null;
  /** O-5 ego centre: drawn with a double ring. */
  focusId?: string | null;
};

export type ForceGraphController = {
  update: (next: Partial<ForceGraphOptions>) => void;
  resize: () => void;
  locate: (id: string) => void;
  nodePosition: (id: string) => GraphPoint | null;
  destroy: () => void;
};

/** Node plus its world-space position, the input for pointer hit testing. */
export type GraphPickNode = {
  id: string;
  degree: number;
  memberCount?: number;
  x: number;
  y: number;
};

/** One label candidate for the current frame, in screen coordinates. */
export type GraphLabelEntry = {
  id: string;
  title: string;
  /** Node centre x in screen pixels. */
  x: number;
  /** Node centre y in screen pixels. */
  y: number;
  /** Node radius in screen pixels. */
  radius: number;
  degree: number;
  /** Selected/hovered labels use 3/2; every other label uses 1. */
  priority: number;
  fontSize: number;
  /** Rendered titles are truncated to this many characters; the tooltip keeps the full title. */
  maxChars?: number;
};

export type GraphLabelPlacement = {
  id: string;
  title: string;
  /** Text baseline position in screen pixels, centred under the node. */
  x: number;
  y: number;
  left: number;
  top: number;
  width: number;
  height: number;
  fontSize: number;
  priority: number;
};

/** Injected text measurement so collision layout can be tested without a canvas. */
export type GraphLabelMeasure = (text: string, fontSize: number) => number;

const NODE_COLORS = {
  vault: "#2563eb",
  library: "#15803d",
} as const;

/** O-4 page colours by ontology record type (light/dark-safe, colour-blind distinct). */
const PAGE_TYPE_COLORS: Record<string, string> = {
  person: "#2563eb",
  company: "#2563eb",
  project: "#7c3aed",
  decision: "#0891b2",
  concept: "#0891b2",
  note: "#0891b2",
};

const CLAIM_COLOR = "#d97706";

/** O-5 relation edge colours; `contradicts` uses a warning red. */
function relationStrokeColor(relation: string | undefined): string {
  switch (relation) {
    case "contradicts":
      return "#dc2626";
    case "updates":
      return "#7c3aed";
    case "reaffirms":
      return "#2563eb";
    case "depends_on":
      return "#0891b2";
    case "supersedes":
      return "#b45309";
    default:
      return "#a16207";
  }
}

/** Canvas fill colour for one node, keeping clusters/Library at their legacy colours. */
export function graphNodeColor(node: GraphNode): string {
  if (node.recordKind === "claim") {
    return CLAIM_COLOR;
  }
  if (node.sourceKind === "library") {
    return NODE_COLORS.library;
  }
  if (node.nodeKind === "cluster") {
    return NODE_COLORS.vault;
  }
  if (node.recordKind === "page") {
    return PAGE_TYPE_COLORS[node.recordType ?? ""] ?? NODE_COLORS.vault;
  }
  return NODE_COLORS[node.sourceKind] ?? NODE_COLORS.vault;
}

const MIN_MARGIN = 24;

const LABEL_FONT_BASE = 10;
const LABEL_FONT_MIN = 8;
const LABEL_FONT_MAX = 14;
const LABEL_FONT_FAMILY = "system-ui, sans-serif";
const LABEL_BASELINE_GAP = 10;
const LABEL_COLLISION_PADDING = 2;
const LABEL_DEFAULT_MAX_CHARS = 18;
const LABEL_FOCUS_MAX_CHARS = 30;

/**
 * Deterministic force-directed layout. Zero or non-finite dimensions fall back to
 * a 600x400 canvas so empty/zero-size environments never throw.
 */
export function computeForceLayout(
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
  width: number,
  height: number,
  iterations = 160,
): Map<string, GraphPoint> {
  const positions = new Map<string, GraphPoint>();
  if (nodes.length === 0) {
    return positions;
  }

  const safeWidth = Number.isFinite(width) && width > 0 ? width : 600;
  const safeHeight = Number.isFinite(height) && height > 0 ? height : 400;
  const cx = safeWidth / 2;
  const cy = safeHeight / 2;
  const spread = Math.min(safeWidth, safeHeight) * 0.36;
  const indexById = new Map(nodes.map((node, index) => [node.id, index]));

  const xs = new Float64Array(nodes.length);
  const ys = new Float64Array(nodes.length);
  const vxs = new Float64Array(nodes.length);
  const vys = new Float64Array(nodes.length);

  const golden = Math.PI * (3 - Math.sqrt(5));
  nodes.forEach((node, index) => {
    if (index === 0) {
      xs[index] = cx;
      ys[index] = cy;
      return;
    }
    const angle = index * golden;
    const radius = spread * Math.sqrt(index / nodes.length);
    xs[index] = cx + Math.cos(angle) * radius;
    ys[index] = cy + Math.sin(angle) * radius;
  });

  const links: Array<{ a: number; b: number; score: number }> = [];
  for (const edge of edges) {
    const a = indexById.get(edge.from);
    const b = indexById.get(edge.to);
    if (a === undefined || b === undefined || a === b) {
      continue;
    }
    links.push({ a, b, score: Math.max(0.05, Math.min(1, edge.score)) });
  }

  const count = nodes.length;
  const repulsion = Math.max(900, (safeWidth * safeHeight) / Math.max(1, count * 10));
  const desired = Math.max(70, Math.min(160, Math.min(safeWidth, safeHeight) * 0.28));

  for (let step = 0; step < Math.max(1, iterations); step += 1) {
    const cooling = 1 - step / (iterations + 1);

    for (let i = 0; i < count; i += 1) {
      for (let j = i + 1; j < count; j += 1) {
        let dx = xs[i]! - xs[j]!;
        let dy = ys[i]! - ys[j]!;
        let distSq = dx * dx + dy * dy;
        if (distSq < 1) {
          dx = (i - j) || 1;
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
      xs[i] = Math.max(MIN_MARGIN, Math.min(safeWidth - MIN_MARGIN, xs[i]!));
      ys[i] = Math.max(MIN_MARGIN, Math.min(safeHeight - MIN_MARGIN, ys[i]!));
    }
  }

  nodes.forEach((node, index) => {
    positions.set(node.id, { x: xs[index]!, y: ys[index]! });
  });
  return positions;
}

type ViewTransform = { scale: number; tx: number; ty: number };

function safeRect(element: Element): DOMRect {
  try {
    return element.getBoundingClientRect();
  } catch {
    return { left: 0, top: 0, width: 0, height: 0 } as DOMRect;
  }
}

function elementSize(element: Element | null): { width: number; height: number } {
  if (!element) {
    return { width: 0, height: 0 };
  }
  const node = element as HTMLElement;
  const width = Number(node.clientWidth);
  const height = Number(node.clientHeight);
  return {
    width: Number.isFinite(width) && width > 0 ? width : 0,
    height: Number.isFinite(height) && height > 0 ? height : 0,
  };
}

/**
 * Measure the canvas or its nearest visible ancestor. While the list view is
 * active the canvas (and its pane) are `hidden` with a zero size, so fall back to
 * the enclosing stage and finally to 600x400 until layout becomes available.
 */
function measureCanvas(canvas: HTMLCanvasElement): { width: number; height: number } {
  let node: Element | null = canvas;
  for (let depth = 0; node && depth < 6; depth += 1) {
    const size = elementSize(node);
    if (size.width > 0 && size.height > 0) {
      return size;
    }
    node = node.parentElement;
  }
  const rect = safeRect(canvas);
  const width = canvas.clientWidth || rect.width;
  const height = canvas.clientHeight || rect.height;
  return {
    width: Number.isFinite(width) && width > 0 ? width : 600,
    height: Number.isFinite(height) && height > 0 ? height : 400,
  };
}

/** Observe the nearest sized ancestor (the stage) so the canvas tracks layout changes. */
function resolveObservedTarget(canvas: HTMLCanvasElement): Element {
  let node: Element | null = canvas.parentElement;
  let last: Element = canvas;
  while (node && node !== document.body && node !== document.documentElement) {
    last = node;
    const size = elementSize(node);
    if (size.width > 0 && size.height > 0) {
      return node;
    }
    node = node.parentElement;
  }
  return last;
}

const LABEL_DARK = "#0f172a";
const LABEL_LIGHT = "#e5e7eb";

/** Luminance heuristic, used only when the canvas's inherited text colour is unreadable. */
export function labelColorForBackground(background: string): string | null {
  const match = background.match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)/);
  if (!match) {
    return null;
  }
  const [, r, g, b] = match;
  const luminance = (0.2126 * Number(r) + 0.7152 * Number(g) + 0.0722 * Number(b)) / 255;
  return luminance < 0.5 ? LABEL_LIGHT : LABEL_DARK;
}

/**
 * The canvas's inherited CSS text colour. Canvas cannot inherit `color` into drawing calls, but
 * `getComputedStyle(canvas).color` resolves the theme-aware value the surrounding panel uses for
 * text. Returns it unchanged when it is a resolvable non-transparent rgb/rgba colour.
 */
export function labelColorFromTextColor(color: string): string | null {
  const match = color.match(
    /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i,
  );
  if (!match) {
    return null;
  }
  const alpha = match[4] === undefined ? 1 : Number(match[4]);
  return Number.isFinite(alpha) && alpha > 0.05 ? color.trim() : null;
}

/**
 * Resolve the label colour once per resize: prefer the inherited text colour (correct on light
 * and dark themes, including semi-transparent panels), then fall back to the old background
 * luminance heuristic when the computed colour is unavailable.
 */
export function resolveGraphLabelColor(canvas: HTMLCanvasElement): string {
  try {
    const view = canvas.ownerDocument?.defaultView;
    if (!view) {
      return LABEL_DARK;
    }
    const textColor = labelColorFromTextColor(view.getComputedStyle(canvas).color);
    if (textColor) {
      return textColor;
    }
    let element: Element | null = canvas;
    let background = "";
    while (element) {
      const value = view.getComputedStyle(element).backgroundColor;
      if (value && value !== "transparent" && !/^rgba\(\s*0,\s*0,\s*0,\s*0\s*\)$/.test(value)) {
        background = value;
        break;
      }
      element = element.parentElement;
    }
    return labelColorForBackground(background) ?? LABEL_DARK;
  } catch {
    return LABEL_DARK;
  }
}

export function graphNodeRadius(degree: number, memberCount = 0): number {
  const base = 3 + Math.min(4, Math.sqrt(Math.max(0, degree)) * 1.3);
  if (!Number.isFinite(memberCount) || memberCount <= 0) {
    return base;
  }
  return base + Math.min(6, Math.log2(memberCount + 1) * 1.1);
}

function truncateLabel(text: string, maxChars: number): string {
  if (!Number.isFinite(maxChars) || maxChars <= 0) {
    return text;
  }
  const limit = Math.floor(maxChars);
  return text.length > limit ? `${text.slice(0, Math.max(0, limit - 1))}…` : text;
}

/** Font size in screen pixels, clamped to [8, 14] around a 10px baseline. */
export function graphLabelFontSize(scale: number): number {
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  return Math.min(LABEL_FONT_MAX, Math.max(LABEL_FONT_MIN, LABEL_FONT_BASE * safeScale));
}

/** Label priority tiers: selected (3) > hovered (2) > every other node (1). */
export function graphLabelPriority(selected: boolean, hovered: boolean): number {
  if (selected) {
    return 3;
  }
  if (hovered) {
    return 2;
  }
  return 1;
}

/**
 * Hit test in world coordinates. The threshold is the larger of 1.8 node radii and an
 * 8 screen-pixel floor converted back to world units, so small nodes stay easy to hover
 * at any zoom. Returns the nearest matching node id.
 */
export function pickGraphNode(
  worldX: number,
  worldY: number,
  nodes: readonly GraphPickNode[],
  scale: number,
): string | null {
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  let bestId: string | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const node of nodes) {
    const distance = Math.hypot(node.x - worldX, node.y - worldY);
    const threshold = Math.max(graphNodeRadius(node.degree, node.memberCount) * 1.8, 8 / safeScale);
    if (distance <= threshold && distance < bestDistance) {
      bestId = node.id;
      bestDistance = distance;
    }
  }
  return bestId;
}

/** The hovered node plus every directly connected neighbour (self included). */
export function neighborHighlight(nodeId: string, edges: readonly GraphEdge[]): Set<string> {
  const ids = new Set<string>([nodeId]);
  for (const edge of edges) {
    if (edge.from === nodeId) {
      ids.add(edge.to);
    } else if (edge.to === nodeId) {
      ids.add(edge.from);
    }
  }
  return ids;
}

/**
 * Greedy label layout: sort by priority, then degree, then id; place each label below its
 * node and keep it only when its rectangle does not overlap an already accepted label.
 * The first candidate is always accepted, so a non-empty graph never renders zero labels.
 */
export function layoutGraphLabels(
  entries: readonly GraphLabelEntry[],
  measure: GraphLabelMeasure,
  padding = LABEL_COLLISION_PADDING,
): GraphLabelPlacement[] {
  const ordered = entries
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => {
      if (b.entry.priority !== a.entry.priority) {
        return b.entry.priority - a.entry.priority;
      }
      if (b.entry.degree !== a.entry.degree) {
        return b.entry.degree - a.entry.degree;
      }
      if (a.entry.id !== b.entry.id) {
        return a.entry.id < b.entry.id ? -1 : 1;
      }
      return a.index - b.index;
    });

  const placements: GraphLabelPlacement[] = [];
  const occupied: Array<{ left: number; right: number; top: number; bottom: number }> = [];
  const safePadding =
    Number.isFinite(padding) && padding >= 0 ? padding : LABEL_COLLISION_PADDING;

  for (const { entry } of ordered) {
    const fontSize =
      Number.isFinite(entry.fontSize) && entry.fontSize > 0 ? entry.fontSize : LABEL_FONT_BASE;
    const title = truncateLabel(entry.title, entry.maxChars ?? LABEL_DEFAULT_MAX_CHARS);
    const measured = measure(title, fontSize);
    const width = Number.isFinite(measured) ? Math.max(0, measured) : 0;
    const baseline = entry.y + entry.radius + LABEL_BASELINE_GAP;
    const left = entry.x - width / 2;
    const right = entry.x + width / 2;
    const top = baseline - fontSize;
    const bottom = baseline + 2;

    let collides = false;
    for (const box of occupied) {
      if (
        left < box.right + safePadding &&
        right > box.left - safePadding &&
        top < box.bottom + safePadding &&
        bottom > box.top - safePadding
      ) {
        collides = true;
        break;
      }
    }
    if (collides) {
      continue;
    }

    occupied.push({ left, right, top, bottom });
    placements.push({
      id: entry.id,
      title,
      x: entry.x,
      y: baseline,
      left,
      top,
      width,
      height: fontSize + 2,
      fontSize,
      priority: entry.priority,
    });
  }
  return placements;
}

/**
 * Mount a Canvas force graph. Returns an inert controller when a 2D context is
 * unavailable (e.g. jsdom or a locked-down browser), keeping the list view as the
 * accessible fallback.
 */
export function mountForceGraph(
  canvas: HTMLCanvasElement,
  initial: ForceGraphOptions,
): ForceGraphController {
  let options = initial;
  let context: CanvasRenderingContext2D | null = null;
  try {
    context = typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;
  } catch {
    context = null;
  }

  let positions = new Map<string, GraphPoint>();
  let cssWidth = 0;
  let cssHeight = 0;
  let transform: ViewTransform = { scale: 1, tx: 0, ty: 0 };
  let destroyed = false;
  let labelColor = resolveGraphLabelColor(canvas);
  let layoutKey = "";
  let dragging = false;
  let moved = false;
  let lastX = 0;
  let lastY = 0;
  let hoveredId: string | null = null;
  let nodeLookup = new Map<string, GraphNode>();
  let adjacency = new Map<string, Set<string>>();
  let pickNodes: GraphPickNode[] = [];
  let tooltip: HTMLDivElement | null = null;
  let tooltipTitle: HTMLDivElement | null = null;
  let tooltipKind: HTMLDivElement | null = null;

  /**
   * Rebuild the lookups used by hover and tooltips. Adjacency includes each node itself so
   * the highlight set can be used directly while drawing.
   */
  function refreshDerived(): void {
    nodeLookup = new Map(options.nodes.map((node) => [node.id, node]));
    adjacency = new Map(options.nodes.map((node) => [node.id, new Set<string>([node.id])]));
    for (const edge of options.edges) {
      adjacency.get(edge.from)?.add(edge.to);
      adjacency.get(edge.to)?.add(edge.from);
    }
    pickNodes = [];
    for (const node of options.nodes) {
      const point = positions.get(node.id);
      if (point) {
        pickNodes.push({
          id: node.id,
          degree: node.degree,
          ...(node.memberCount ? { memberCount: node.memberCount } : {}),
          x: point.x,
          y: point.y,
        });
      }
    }
  }

  function relayout(width = cssWidth, height = cssHeight): void {
    cssWidth = Number.isFinite(width) && width > 0 ? width : 600;
    cssHeight = Number.isFinite(height) && height > 0 ? height : 400;
    positions = computeForceLayout(options.nodes, options.edges, cssWidth, cssHeight);
    refreshDerived();
  }

  function resize(): void {
    labelColor = resolveGraphLabelColor(canvas);
    if (destroyed) {
      return;
    }
    const measured = measureCanvas(canvas);
    const changed =
      Math.abs(measured.width - cssWidth) > 1 || Math.abs(measured.height - cssHeight) > 1;
    cssWidth = measured.width;
    cssHeight = measured.height;

    const dpr =
      typeof window !== "undefined" && Number.isFinite(window.devicePixelRatio)
        ? Math.max(1, window.devicePixelRatio)
        : 1;
    canvas.width = Math.max(1, Math.floor(cssWidth * dpr));
    canvas.height = Math.max(1, Math.floor(cssHeight * dpr));
    if (context) {
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    if (changed || positions.size === 0) {
      relayout(cssWidth, cssHeight);
    }
    draw();
  }

  function toScreen(point: GraphPoint): GraphPoint {
    return {
      x: point.x * transform.scale + transform.tx,
      y: point.y * transform.scale + transform.ty,
    };
  }

  function toWorld(x: number, y: number): GraphPoint {
    return {
      x: (x - transform.tx) / transform.scale,
      y: (y - transform.ty) / transform.scale,
    };
  }

  function measureLabelWidth(text: string, fontSize: number): number {
    if (context) {
      context.font = `${fontSize}px ${LABEL_FONT_FAMILY}`;
      try {
        const measured = context.measureText(text).width;
        if (Number.isFinite(measured) && measured > 0) {
          return measured;
        }
      } catch {
        // Fall through to the approximate width below.
      }
    }
    return Math.max(1, text.length) * fontSize * 0.6;
  }

  function ensureTooltip(): HTMLDivElement | null {
    if (tooltip) {
      return tooltip;
    }
    const doc = canvas.ownerDocument;
    const host = canvas.parentElement;
    if (!doc || !host) {
      return null;
    }
    const tip = doc.createElement("div");
    tip.className = "sag-explore-tooltip";
    tip.hidden = true;
    tip.setAttribute("role", "tooltip");
    const title = doc.createElement("div");
    title.className = "sag-explore-tooltip-title";
    const kind = doc.createElement("div");
    kind.className = "sag-explore-tooltip-kind";
    tip.append(title, kind);
    host.append(tip);
    tooltip = tip;
    tooltipTitle = title;
    tooltipKind = kind;
    return tip;
  }

  function hideTooltip(): void {
    if (tooltip) {
      tooltip.hidden = true;
    }
  }

  function showTooltip(node: GraphNode): void {
    const tip = ensureTooltip();
    if (!tip || !tooltipTitle || !tooltipKind) {
      return;
    }
    tooltipTitle.textContent = node.title;
    tooltipKind.textContent =
      options.describeNode?.(node) ??
      options.kindLabel?.(node.sourceKind) ??
      node.sourceKind;
    tip.hidden = false;
  }

  function positionTooltip(clientX: number, clientY: number): void {
    if (!tooltip || tooltip.hidden) {
      return;
    }
    const host = tooltip.parentElement;
    if (!host) {
      return;
    }
    const hostRect = safeRect(host);
    const offset = 14;
    const localX = clientX - hostRect.left;
    const localY = clientY - hostRect.top;
    let left = localX + offset;
    let top = localY + offset;
    const tipRect = safeRect(tooltip);
    if (tipRect.width > 0 && tipRect.height > 0) {
      if (left + tipRect.width > hostRect.width - 4) {
        left = localX - tipRect.width - offset;
      }
      if (top + tipRect.height > hostRect.height - 4) {
        top = localY - tipRect.height - offset;
      }
    }
    tooltip.style.left = `${Math.max(4, left)}px`;
    tooltip.style.top = `${Math.max(4, top)}px`;
  }

  function updateCursor(): void {
    canvas.style.cursor = dragging ? "grabbing" : hoveredId ? "pointer" : "grab";
  }

  function nodeAtClient(clientX: number, clientY: number): string | null {
    const rect = safeRect(canvas);
    const world = toWorld(clientX - rect.left, clientY - rect.top);
    return pickGraphNode(world.x, world.y, pickNodes, transform.scale);
  }

  function applyHover(nextId: string | null, clientX: number, clientY: number): void {
    if (nextId !== hoveredId) {
      hoveredId = nextId;
      updateCursor();
      if (nextId) {
        const node = nodeLookup.get(nextId);
        if (node) {
          showTooltip(node);
        } else {
          hideTooltip();
        }
      } else {
        hideTooltip();
      }
      draw();
    }
    if (nextId) {
      if (!tooltip || tooltip.hidden) {
        const node = nodeLookup.get(nextId);
        if (node) {
          showTooltip(node);
        }
      }
      positionTooltip(clientX, clientY);
    }
  }

  function draw(): void {
    if (!context || destroyed) {
      return;
    }
    const dpr =
      typeof window !== "undefined" && Number.isFinite(window.devicePixelRatio)
        ? Math.max(1, window.devicePixelRatio)
        : 1;
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, cssWidth, cssHeight);

    const selected = options.selectedId ?? null;
    const hovered = hoveredId;
    const hoverFocus = hovered ? adjacency.get(hovered) ?? new Set([hovered]) : null;

    for (const edge of options.edges) {
      const from = positions.get(edge.from);
      const to = positions.get(edge.to);
      if (!from || !to) {
        continue;
      }
      const a = toScreen(from);
      const b = toScreen(to);
      const incident = hovered
        ? edge.from === hovered || edge.to === hovered
        : !selected || edge.from === selected || edge.to === selected;
      const shared = edge.edgeKind === "shared_claims";
      // Cluster-level coarse edges carry no edgeKind; only semantic fallback
      // and O-5 shared-page edges are drawn dashed.
      const semantic = edge.edgeKind === "semantic";
      const sharedPages = edge.edgeKind === "shared_pages";
      const claimEntity = edge.edgeKind === "claim_entity";
      const claimRelation = edge.edgeKind === "claim_relation";
      context.beginPath();
      context.moveTo(a.x, a.y);
      context.lineTo(b.x, b.y);
      context.setLineDash?.(semantic || sharedPages ? [4, 3] : []);
      context.globalAlpha = incident ? 1 : shared ? 0.5 : 0.32;
      if (shared) {
        context.strokeStyle = incident
          ? "rgba(37, 99, 235, 0.9)"
          : "rgba(37, 99, 235, 0.35)";
      } else if (claimEntity) {
        context.strokeStyle = incident
          ? "rgba(217, 119, 6, 0.9)"
          : "rgba(217, 119, 6, 0.35)";
      } else if (claimRelation) {
        const color = relationStrokeColor(edge.relation);
        context.strokeStyle = color;
        if (!incident) {
          context.globalAlpha = 0.28;
        }
      } else if (sharedPages) {
        context.strokeStyle = incident
          ? "rgba(217, 119, 6, 0.65)"
          : "rgba(217, 119, 6, 0.25)";
      } else {
        context.strokeStyle = incident
          ? "rgba(100, 116, 139, 0.75)"
          : "rgba(148, 163, 184, 0.16)";
      }
      context.lineWidth = shared
        ? (1 + Math.min(5, Math.log2((edge.weight ?? 1) + 1) * 1.2)) * (incident ? 1 : 0.7)
        : claimEntity || claimRelation || sharedPages
          ? 1.8 * (incident ? 1 : 0.7)
          : (1 + Math.max(0, Math.min(1, edge.score)) * 3) * (incident ? 1 : 0.7);
      context.stroke();
      context.globalAlpha = 1;
      context.setLineDash?.([]);
    }

    // O-4: label shared-claim edges with their exact weight when zoomed in, and
    // always for the hovered node's own shared-claim edges.
    if (transform.scale >= 0.9 || hoveredId !== null) {
      context.font = `${Math.max(8, Math.min(11, 9 * transform.scale))}px ${LABEL_FONT_FAMILY}`;
      context.textAlign = "center";
      context.textBaseline = "middle";
      for (const edge of options.edges) {
        if (edge.edgeKind !== "shared_claims" || !edge.weight || edge.weight < 1) {
          continue;
        }
        if (
          transform.scale < 0.9 &&
          edge.from !== hoveredId &&
          edge.to !== hoveredId
        ) {
          continue;
        }
        const from = positions.get(edge.from);
        const to = positions.get(edge.to);
        if (!from || !to) {
          continue;
        }
        const a = toScreen(from);
        const b = toScreen(to);
        const midX = (a.x + b.x) / 2;
        const midY = (a.y + b.y) / 2;
        const label = String(edge.weight);
        const width = context.measureText(label).width + 8;
        const height = 14;
        context.globalAlpha = 0.92;
        context.fillStyle = "#2563eb";
        context.fillRect?.(midX - width / 2, midY - height / 2, width, height);
        context.fillStyle = "#ffffff";
        context.fillText(label, midX, midY);
      }
      context.globalAlpha = 1;
    }

    for (const node of options.nodes) {
      const point = positions.get(node.id);
      if (!point) {
        continue;
      }
      const screen = toScreen(point);
      const radius = graphNodeRadius(node.degree, node.memberCount) * transform.scale;
      const isSelected = selected === node.id;
      const isHovered = hovered === node.id;
      let alpha = 1;
      if (hoverFocus) {
        alpha = hoverFocus.has(node.id) ? 1 : 0.24;
      } else if (selected && !isSelected) {
        alpha = 0.42;
      }

      if (isHovered) {
        context.globalAlpha = alpha * 0.9;
        context.beginPath();
        context.arc(screen.x, screen.y, radius + 4, 0, Math.PI * 2);
        context.strokeStyle = labelColor;
        context.lineWidth = 2;
        context.stroke();
      }

      context.globalAlpha = alpha;
      context.beginPath();
      if (node.recordKind === "claim") {
        const half = radius + 1;
        context.moveTo(screen.x, screen.y - half);
        context.lineTo(screen.x + half, screen.y);
        context.lineTo(screen.x, screen.y + half);
        context.lineTo(screen.x - half, screen.y);
        context.closePath();
      } else {
        context.arc(screen.x, screen.y, radius, 0, Math.PI * 2);
      }
      context.fillStyle = graphNodeColor(node);
      context.fill();
      context.lineWidth = isSelected || isHovered ? 3 : 1;
      context.strokeStyle = isSelected || isHovered ? labelColor : "rgba(255, 255, 255, 0.85)";
      context.stroke();
      if (options.focusId === node.id) {
        context.beginPath();
        context.arc(screen.x, screen.y, radius + 5, 0, Math.PI * 2);
        context.strokeStyle = CLAIM_COLOR;
        context.lineWidth = 2;
        context.stroke();
      }
      if (node.nodeKind === "cluster" && (node.memberCount ?? 0) > 1) {
        context.fillStyle = "#ffffff";
        context.font = `${Math.max(8, Math.min(12, 9 * transform.scale))}px ${LABEL_FONT_FAMILY}`;
        context.textAlign = "center";
        context.textBaseline = "middle";
        context.fillText(String(node.memberCount), screen.x, screen.y);
      }
      context.globalAlpha = 1;
    }

    const fontSize = graphLabelFontSize(transform.scale);
    const margin = LABEL_FONT_MAX + LABEL_BASELINE_GAP + 12;
    const entries: GraphLabelEntry[] = [];
    for (const node of options.nodes) {
      const point = positions.get(node.id);
      if (!point) {
        continue;
      }
      const screen = toScreen(point);
      if (
        screen.x < -margin ||
        screen.x > cssWidth + margin ||
        screen.y < -margin ||
        screen.y > cssHeight + margin
      ) {
        continue;
      }
      const isSelected = selected === node.id;
      const isHovered = hovered === node.id;
      entries.push({
        id: node.id,
        title: node.title,
        x: screen.x,
        y: screen.y,
        radius: graphNodeRadius(node.degree, node.memberCount) * transform.scale,
        degree: node.degree,
        priority: graphLabelPriority(isSelected, isHovered),
        fontSize,
        maxChars: isSelected || isHovered ? LABEL_FOCUS_MAX_CHARS : LABEL_DEFAULT_MAX_CHARS,
      });
    }

    const placements = layoutGraphLabels(entries, measureLabelWidth);
    for (const placement of placements) {
      let alpha = 1;
      if (hoverFocus) {
        alpha = hoverFocus.has(placement.id) ? 1 : 0.22;
      } else if (selected && placement.id !== selected) {
        alpha = 0.42;
      }
      context.globalAlpha = alpha;
      context.fillStyle = labelColor;
      context.font = `${placement.fontSize}px ${LABEL_FONT_FAMILY}`;
      context.textAlign = "center";
      context.textBaseline = "alphabetic";
      context.fillText(placement.title, placement.x, placement.y);
    }
    context.globalAlpha = 1;
  }

  function distanceToSegment(
    px: number,
    py: number,
    ax: number,
    ay: number,
    bx: number,
    by: number,
  ): number {
    const dx = bx - ax;
    const dy = by - ay;
    const lengthSq = dx * dx + dy * dy;
    if (lengthSq === 0) {
      return Math.hypot(px - ax, py - ay);
    }
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSq));
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  }

  function pick(clientX: number, clientY: number): { nodeId?: string; edge?: GraphEdge } {
    const rect = safeRect(canvas);
    const localX = clientX - rect.left;
    const localY = clientY - rect.top;
    let bestNode: { id: string; distance: number } | undefined;
    for (const node of options.nodes) {
      const point = positions.get(node.id);
      if (!point) {
        continue;
      }
      const screen = toScreen(point);
      const distance = Math.hypot(screen.x - localX, screen.y - localY);
      const radius = graphNodeRadius(node.degree, node.memberCount) * transform.scale + 4;
      if (distance <= radius && (!bestNode || distance < bestNode.distance)) {
        bestNode = { id: node.id, distance };
      }
    }
    if (bestNode) {
      return { nodeId: bestNode.id };
    }

    let bestEdge: { edge: GraphEdge; distance: number } | undefined;
    for (const edge of options.edges) {
      const from = positions.get(edge.from);
      const to = positions.get(edge.to);
      if (!from || !to) {
        continue;
      }
      const a = toScreen(from);
      const b = toScreen(to);
      const distance = distanceToSegment(localX, localY, a.x, a.y, b.x, b.y);
      if (distance <= 6 && (!bestEdge || distance < bestEdge.distance)) {
        bestEdge = { edge, distance };
      }
    }
    return bestEdge ? { edge: bestEdge.edge } : {};
  }

  function onPointerDown(ev: PointerEvent): void {
    dragging = true;
    moved = false;
    lastX = ev.clientX;
    lastY = ev.clientY;
    hoveredId = null;
    hideTooltip();
    updateCursor();
    try {
      canvas.setPointerCapture?.(ev.pointerId);
    } catch {
      // Pointer capture is best-effort.
    }
  }

  function onPointerMove(ev: PointerEvent): void {
    if (!dragging) {
      applyHover(nodeAtClient(ev.clientX, ev.clientY), ev.clientX, ev.clientY);
      return;
    }
    const dx = ev.clientX - lastX;
    const dy = ev.clientY - lastY;
    if (Math.abs(dx) + Math.abs(dy) > 3) {
      moved = true;
    }
    transform.tx += dx;
    transform.ty += dy;
    lastX = ev.clientX;
    lastY = ev.clientY;
    draw();
  }

  function onPointerUp(ev: PointerEvent): void {
    if (!dragging) {
      return;
    }
    dragging = false;
    try {
      canvas.releasePointerCapture?.(ev.pointerId);
    } catch {
      // Pointer capture is best-effort.
    }
    if (moved) {
      applyHover(nodeAtClient(ev.clientX, ev.clientY), ev.clientX, ev.clientY);
      updateCursor();
      return;
    }
    const hit = pick(ev.clientX, ev.clientY);
    if (hit.nodeId !== undefined) {
      options.onSelectNode(hit.nodeId);
    } else if (hit.edge) {
      options.onSelectEdge(hit.edge);
    } else {
      options.onSelectNode(null);
    }
    applyHover(nodeAtClient(ev.clientX, ev.clientY), ev.clientX, ev.clientY);
    updateCursor();
  }

  function onDoubleClick(ev: MouseEvent): void {
    const hit = pick(ev.clientX, ev.clientY);
    if (hit.nodeId !== undefined) {
      options.onSelectNode(hit.nodeId);
      options.onActivateNode?.(hit.nodeId);
    }
  }

  function onPointerLeave(): void {
    hoveredId = null;
    hideTooltip();
    updateCursor();
    draw();
  }

  function onWheel(ev: WheelEvent): void {
    ev.preventDefault();
    const rect = safeRect(canvas);
    const localX = ev.clientX - rect.left;
    const localY = ev.clientY - rect.top;
    const factor = ev.deltaY < 0 ? 1.12 : 1 / 1.12;
    const nextScale = Math.max(0.3, Math.min(3, transform.scale * factor));
    const ratio = nextScale / transform.scale;
    transform.tx = localX - (localX - transform.tx) * ratio;
    transform.ty = localY - (localY - transform.ty) * ratio;
    transform.scale = nextScale;
    applyHover(nodeAtClient(ev.clientX, ev.clientY), ev.clientX, ev.clientY);
    draw();
  }

  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("dblclick", onDoubleClick);
  canvas.addEventListener("pointerleave", onPointerLeave);
  canvas.addEventListener("wheel", onWheel, { passive: false });

  let observer: ResizeObserver | null = null;
  const onWindowResize = () => resize();
  const observedTarget = resolveObservedTarget(canvas);
  if (typeof ResizeObserver !== "undefined") {
    try {
      observer = new ResizeObserver(() => resize());
      observer.observe(observedTarget);
    } catch {
      observer = null;
    }
  }
  if (!observer && typeof window !== "undefined") {
    window.addEventListener("resize", onWindowResize);
  }

  layoutKey = JSON.stringify([options.nodes.map((node) => node.id), options.edges.map((edge) => [edge.from, edge.to, edge.score])]);
  resize();

  return {
    update(next) {
      const previousKey = layoutKey;
      options = { ...options, ...next };
      const nextKey = JSON.stringify([
        options.nodes.map((node) => node.id),
        options.edges.map((edge) => [edge.from, edge.to, edge.score]),
      ]);
      if (nextKey !== previousKey) {
        layoutKey = nextKey;
        relayout();
      } else {
        refreshDerived();
      }
      if (hoveredId && !nodeLookup.has(hoveredId)) {
        hoveredId = null;
        hideTooltip();
        updateCursor();
      }
      draw();
    },
    resize,
    locate(id) {
      const point = positions.get(id);
      if (!point) {
        return;
      }
      transform.scale = Math.max(transform.scale, 1.1);
      transform.tx = cssWidth / 2 - point.x * transform.scale;
      transform.ty = cssHeight / 2 - point.y * transform.scale;
      draw();
    },
    nodePosition(id) {
      const point = positions.get(id);
      return point ? toScreen(point) : null;
    },
    destroy() {
      destroyed = true;
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("dblclick", onDoubleClick);
      canvas.removeEventListener("pointerleave", onPointerLeave);
      canvas.removeEventListener("wheel", onWheel);
      if (observer) {
        observer.disconnect();
        observer = null;
      } else if (typeof window !== "undefined") {
        window.removeEventListener("resize", onWindowResize);
      }
      if (tooltip) {
        tooltip.remove();
        tooltip = null;
        tooltipTitle = null;
        tooltipKind = null;
      }
    },
  };
}
