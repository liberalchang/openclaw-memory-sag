export type SagTab =
  | "recent"
  | "browse"
  | "library"
  | "search"
  | "explore"
  | "scribes"
  | "settings";
export type SagSettingsSection =
  | "stores"
  | "scoring"
  | "vocab"
  | "status"
  | "maintenance";
export type SagRecordKind = "page" | "claim" | "relationship";
export type SagSearchMode = "fast" | "deep" | "match";
export type SagSearchScope = "all" | "vault" | "library";
export type SagTimeField = "occurred_at" | "recorded_at" | "updated_at" | "due_at";

/** Canonical URL-synced location state for the Memory SAG Control UI page. */
export type SagLocation = {
  agent: string;
  vault: string;
  tab: SagTab;
  record: string;
  file: string;
  section: SagSettingsSection;
  kind: SagRecordKind;
  type: string;
  primitive: string;
  query: string;
  mode: SagSearchMode;
  scope: SagSearchScope;
  filter: string;
  history: boolean;
  origin: string;
  offset: number;
  back: number[];
  since: string;
  until: string;
  timeField: SagTimeField;
  cursor: string;
  ego: string;
  fromPage: string;
};

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function cleanText(value: unknown, max: number): string {
  return typeof value === "string" && value.length <= max && !hasControlCharacter(value)
    ? value
    : "";
}

function cleanInt(value: unknown, max = 1_000_000): number {
  if (typeof value !== "string" || !/^\d{1,12}$/.test(value)) {
    return 0;
  }
  const num = Number(value);
  return Number.isSafeInteger(num) && num <= max ? num : 0;
}

function pickParam(params: Readonly<Record<string, string | undefined>>, key: string): string {
  return params[`p.${key}`] ?? params[key] ?? "";
}

/** Parse sanitized `p.*` Control UI query parameters into a `SagLocation`. */
export function readLocation(
  params: Readonly<Record<string, string | undefined>> = {},
): SagLocation {
  const view = pickParam(params, "view");
  const tab: SagTab =
    (["recent", "browse", "library", "search", "explore", "scribes", "settings"] as const).find(
      (v) => v === view,
    ) ??
    "recent";
  const sec = pickParam(params, "section");
  const section: SagSettingsSection =
    (["stores", "scoring", "vocab", "status", "maintenance"] as const).find((s) => s === sec) ??
    "stores";
  const k = pickParam(params, "kind");
  const kind: SagRecordKind = k === "claim" || k === "relationship" ? k : "page";
  const m = pickParam(params, "mode");
  const mode: SagSearchMode = m === "deep" || m === "match" ? m : "fast";
  const sc = pickParam(params, "scope");
  const scope: SagSearchScope = sc === "vault" || sc === "library" ? sc : "all";
  const tf = pickParam(params, "timeField");
  const timeField: SagTimeField =
    (["occurred_at", "recorded_at", "updated_at", "due_at"] as const).find((f) => f === tf) ??
    "occurred_at";
  const originRaw = pickParam(params, "origin");
  const origin = ["source", "user_belief", "agent_inference"].includes(originRaw)
    ? originRaw
    : "";
  const offset = cleanInt(pickParam(params, "offset"));
  const trail = cleanText(pickParam(params, "back"), 2000);
  const back =
    trail && /^(0|[1-9]\d*)(,(0|[1-9]\d*))*$/.test(trail)
      ? trail
          .split(",")
          .map(Number)
          .filter((n, i, arr) => Number.isSafeInteger(n) && n < offset && (i === 0 || n > arr[i - 1]!))
      : [];

  return {
    agent: cleanText(pickParam(params, "agent"), 64),
    vault: cleanText(pickParam(params, "vault"), 120),
    tab,
    record: cleanText(pickParam(params, "record"), 96),
    file: cleanText(pickParam(params, "file"), 128),
    section,
    kind,
    type: cleanText(pickParam(params, "type"), 64),
    primitive: cleanText(pickParam(params, "primitive"), 64),
    query: cleanText(pickParam(params, "q"), 500),
    mode,
    scope,
    filter: cleanText(pickParam(params, "filter"), 200),
    history: pickParam(params, "history") === "1",
    origin,
    offset,
    back,
    since: cleanText(pickParam(params, "since"), 64),
    until: cleanText(pickParam(params, "until"), 64),
    timeField,
    cursor: cleanText(pickParam(params, "cursor"), 512),
    ego: cleanText(pickParam(params, "ego"), 96),
    fromPage: cleanText(pickParam(params, "fromPage"), 96),
  };
}

/** Serialize non-default `SagLocation` fields into `p.*` host URL query params. */
export function locationParams(state: SagLocation): Record<string, string> {
  const entries: Array<[string, string]> = [
    ["p.agent", state.agent],
    ["p.vault", state.vault],
    ["p.view", state.tab === "recent" ? "" : state.tab],
    ["p.record", state.record],
    ["p.file", state.file],
    ["p.section", state.tab === "settings" && state.section !== "stores" ? state.section : ""],
    ["p.kind", state.kind === "page" ? "" : state.kind],
    ["p.type", state.type],
    ["p.primitive", state.primitive],
    ["p.q", state.query],
    ["p.mode", state.mode === "fast" ? "" : state.mode],
    ["p.scope", state.scope === "all" ? "" : state.scope],
    ["p.filter", state.filter],
    ["p.history", state.history ? "1" : ""],
    ["p.origin", state.origin],
    ["p.offset", state.offset > 0 ? String(state.offset) : ""],
    ["p.back", state.back.filter((n) => n < state.offset).join(",")],
    ["p.since", state.since],
    ["p.until", state.until],
    ["p.timeField", state.timeField === "occurred_at" ? "" : state.timeField],
    ["p.cursor", state.cursor],
    ["p.ego", state.ego],
    ["p.fromPage", state.fromPage],
  ];
  return Object.fromEntries(entries.filter(([, v]) => v !== ""));
}

/** Stable serialization key for comparing two `SagLocation` states. */
export function locationKey(state: SagLocation): string {
  return JSON.stringify(locationParams(state));
}
