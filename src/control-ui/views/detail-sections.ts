import type { FeatureOutput } from "openclaw/plugin-sdk/feature-contract";
import type { FullOutputContract } from "../../browser-contract.js";
import { button, chip, el, formatDate } from "../dom.js";
import { t } from "../i18n/index.js";
import type { SagUiController } from "../view-frame.js";

type OntologyOutput = FeatureOutput<FullOutputContract, "ontology">;

type LifecycleRecord = {
  lifecycle: string;
  revision: number;
  hash: string;
  metadata: Record<string, unknown>;
};

function idFrom(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function mergedFromIds(metadata: Record<string, unknown>): string[] {
  if (!Array.isArray(metadata.merged_from)) {
    return [];
  }
  return metadata.merged_from
    .map((entry) =>
      entry && typeof entry === "object" && typeof (entry as { id?: unknown }).id === "string"
        ? (entry as { id: string }).id
        : undefined,
    )
    .filter((id): id is string => Boolean(id));
}

function targetLink(
  ui: SagUiController,
  id: string,
  resolveTitle?: (id: string) => string | undefined,
): HTMLButtonElement {
  const link = button(resolveTitle?.(id) ?? id, () => ui.openRecord(id), "sag-link-button sag-lifecycle-target");
  link.title = id;
  return link;
}

/** Render the "lifecycle" inspector section: state, revision, hash prefix, and replacement/merge chain. */
export function renderLifecycleSection(
  ui: SagUiController,
  record: LifecycleRecord,
  resolveTitle?: (id: string) => string | undefined,
): HTMLElement {
  const section = el("section", undefined, "sag-detail-section sag-lifecycle-section");
  section.append(el("h3", t("sag.record.lifecycleHeading"), "sag-eyebrow"));

  const facts = el("div", undefined, "sag-inline-facts sag-lifecycle-facts");
  facts.append(
    chip(
      t(`sag.browse.lifecycle.${record.lifecycle}`),
      `sag-lifecycle-badge sag-lifecycle-${record.lifecycle}`,
    ),
    el("span", t("sag.record.revision", { revision: String(record.revision) }), "sag-muted"),
    el("code", record.hash.slice(0, 12), "sag-muted sag-mono"),
  );
  section.append(facts);

  if (record.lifecycle === "withdrawn") {
    section.append(el("p", t("sag.record.lifecycleWithdrawnNotice"), "sag-warning-banner"));
  }

  const chain: Array<{ label: string; id: string }> = [];
  const supersededBy = idFrom(record.metadata.superseded_by);
  if (supersededBy) {
    chain.push({ label: t("sag.record.lifecycleSupersededBy"), id: supersededBy });
  }
  const mergedInto = idFrom(record.metadata.merged_into);
  if (mergedInto) {
    chain.push({ label: t("sag.record.lifecycleMergedInto"), id: mergedInto });
  }
  for (const id of mergedFromIds(record.metadata)) {
    chain.push({ label: t("sag.record.lifecycleMergedFrom"), id });
  }

  if (chain.length === 0) {
    section.append(el("p", t("sag.record.lifecycleNoChain"), "sag-muted"));
    return section;
  }

  const list = el("ul", undefined, "sag-lifecycle-chain");
  for (const item of chain) {
    const li = el("li");
    li.append(el("span", item.label, "sag-muted"), targetLink(ui, item.id, resolveTitle));
    list.append(li);
  }
  section.append(list);
  return section;
}

/**
 * Render the ontology definition section for `type`.
 * Returns `null` (hidden) when the lookup fails or no definition exists, never rejecting.
 */
export async function renderOntologySection(
  ui: SagUiController,
  type: string,
): Promise<HTMLElement | null> {
  if (!type) {
    return null;
  }
  let out: OntologyOutput;
  try {
    out = await ui.feature.invoke("ontology", { view: "definitions", name: type });
  } catch {
    return null;
  }
  if (out.view !== "definitions" || !out.definition) {
    return null;
  }
  const def = out.definition;
  const section = el("section", undefined, "sag-detail-section sag-ontology-section");
  section.append(el("h3", t("sag.record.ontologyHeading"), "sag-eyebrow"));

  const head = el("div", undefined, "sag-inline-facts");
  head.append(
    el("strong", def.label || def.name),
    chip(t("sag.record.ontologyKind", { kind: def.kind })),
    el("code", def.name, "sag-muted sag-mono"),
  );
  section.append(head);

  if (def.description) {
    section.append(el("p", def.description));
  }

  if (def.fields.length > 0) {
    const fieldBox = el("div", undefined, "sag-ontology-block");
    fieldBox.append(el("h4", t("sag.record.ontologyFields"), "sag-eyebrow"));
    const fields = el("ul", undefined, "sag-ontology-fields");
    for (const field of def.fields) {
      const parts = [
        `${field.name}: ${field.type}`,
        field.required ? `(${t("sag.record.ontologyRequired")})` : "",
        field.values?.length ? `— ${field.values.join(", ")}` : "",
      ].filter(Boolean);
      fields.append(el("li", parts.join(" ")));
    }
    fieldBox.append(fields);
    section.append(fieldBox);
  }

  const endpoints = [...(def.fromTypes ?? []), ...(def.toTypes ?? [])];
  if (endpoints.length > 0) {
    section.append(
      el(
        "p",
        t("sag.record.ontologyEndpoints", { values: [...new Set(endpoints)].join(", ") }),
        "sag-muted",
      ),
    );
  }

  return section;
}

/**
 * Render the record timeline section and start loading its body in the background.
 * Failures surface a localized Retry control inside the section and never reject,
 * so a slow or hanging timeline never delays the rest of the inspector.
 */
export function renderTimelineSection(
  ui: SagUiController,
  recordId: string,
  gen: number,
): HTMLElement {
  const section = el("section", undefined, "sag-detail-section sag-timeline-section");
  section.append(el("h3", t("sag.record.timelineHeading"), "sag-eyebrow"));
  const body = el("div");
  section.append(body);

  const load = async (): Promise<void> => {
    body.replaceChildren(el("p", t("sag.common.loading"), "sag-muted"));
    try {
      const out = await ui.feature.invoke("timeline", {
        entity: recordId,
        limit: 10,
        order: "desc",
      });
      if (!ui.live(gen)) {
        return;
      }
      if (out.items.length === 0) {
        body.replaceChildren(el("p", t("sag.record.timelineEmpty"), "sag-muted"));
        return;
      }
      const list = el("ul", undefined, "sag-timeline-list");
      for (const item of out.items) {
        const li = el("li", undefined, "sag-timeline-item");
        const head = el("div", undefined, "sag-timeline-head");
        head.append(
          el("time", formatDate(item.date), "sag-timeline-date"),
          chip(item.dateField, "sag-chip sag-chip-muted"),
        );
        const recordBtn = button(
          item.record.title,
          () => ui.openRecord(item.record.id),
          "sag-link-button sag-timeline-record",
        );
        recordBtn.dataset.recordId = item.record.id;
        head.append(recordBtn);
        li.append(head, el("p", item.summary, "sag-timeline-summary"));
        list.append(li);
      }
      body.replaceChildren(list);
    } catch (err) {
      if (!ui.live(gen)) {
        return;
      }
      body.replaceChildren(
        el("p", t("sag.record.timelineFailed"), "sag-error"),
        el("p", ui.errorText(err), "sag-muted sag-mono"),
        button(t("sag.common.retry"), () => void load(), "sag-button sag-quiet"),
      );
    }
  };

  void load();
  return section;
}
