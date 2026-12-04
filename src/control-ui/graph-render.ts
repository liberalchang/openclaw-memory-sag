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
};

export type GraphSharedTerm = { term: string; score: number };

export type GraphEdge = {
  from: string;
  to: string;
  score: number;
  terms: GraphSharedTerm[];
};

export type GraphPoint = { x: number; y: number };

export type ForceGraphOptions = {
  nodes: GraphNode[];
  edges: GraphEdge[];
  selectedId?: string | null;
  ariaLabel: string;
  onSelectNode: (id: string | null) => void;
  onSelectEdge: (edge: GraphEdge) => void;
};

export type ForceGraphController = {
  update: (next: Partial<ForceGraphOptions>) => void;
  resize: () => void;
  locate: (id: string) => void;
  nodePosition: (id: string) => GraphPoint | null;
  destroy: () => void;
};

const NODE_COLORS = {
  vault: "#2563eb",
  library: "#15803d",
} as const;

const MIN_MARGIN = 24;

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

function safeRect(canvas: HTMLCanvasElement): DOMRect {
  try {
    return canvas.getBoundingClientRect();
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

function nodeRadius(degree: number): number {
  return 3 + Math.min(4, Math.sqrt(Math.max(0, degree)) * 1.3);
}

function truncate(text: string, max = 18): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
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

  const nodesById = () => new Map(options.nodes.map((node) => [node.id, node]));

  function relayout(width = cssWidth, height = cssHeight): void {
    cssWidth = Number.isFinite(width) && width > 0 ? width : 600;
    cssHeight = Number.isFinite(height) && height > 0 ? height : 400;
    positions = computeForceLayout(options.nodes, options.edges, cssWidth, cssHeight);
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
    const nodes = nodesById();

    for (const edge of options.edges) {
      const from = positions.get(edge.from);
      const to = positions.get(edge.to);
      if (!from || !to) {
        continue;
      }
      const a = toScreen(from);
      const b = toScreen(to);
      const incident = !selected || edge.from === selected || edge.to === selected;
      context.beginPath();
      context.moveTo(a.x, a.y);
      context.lineTo(b.x, b.y);
      context.strokeStyle = incident ? "rgba(100, 116, 139, 0.75)" : "rgba(148, 163, 184, 0.16)";
      context.lineWidth = (1 + Math.max(0, Math.min(1, edge.score)) * 3) * (incident ? 1 : 0.7);
      context.stroke();
    }

    for (const node of options.nodes) {
      const point = positions.get(node.id);
      if (!point) {
        continue;
      }
      const screen = toScreen(point);
      const radius = nodeRadius(node.degree) * transform.scale;
      const isSelected = selected === node.id;
      const dimmed = Boolean(selected && !isSelected);

      context.globalAlpha = dimmed ? 0.42 : 1;
      context.beginPath();
      context.arc(screen.x, screen.y, radius, 0, Math.PI * 2);
      context.fillStyle = NODE_COLORS[node.sourceKind] ?? NODE_COLORS.vault;
      context.fill();
      context.lineWidth = isSelected ? 3 : 1;
      context.strokeStyle = isSelected ? labelColor : "rgba(255, 255, 255, 0.85)";
      context.stroke();

      if (nodes.has(node.id) && (isSelected || options.nodes.length <= 60) && transform.scale >= 0.7) {
        context.globalAlpha = dimmed ? 0.42 : 1;
        context.fillStyle = labelColor;
        context.font = "10px system-ui, sans-serif";
        context.textAlign = "center";
        context.fillText(truncate(node.title, 14), screen.x, screen.y + radius + 10);
      }
      context.globalAlpha = 1;
    }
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
      const radius = nodeRadius(node.degree) * transform.scale + 4;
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
    try {
      canvas.setPointerCapture?.(ev.pointerId);
    } catch {
      // Pointer capture is best-effort.
    }
  }

  function onPointerMove(ev: PointerEvent): void {
    if (!dragging) {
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
    draw();
  }

  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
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
      canvas.removeEventListener("wheel", onWheel);
      if (observer) {
        observer.disconnect();
        observer = null;
      } else if (typeof window !== "undefined") {
        window.removeEventListener("resize", onWindowResize);
      }
    },
  };
}
