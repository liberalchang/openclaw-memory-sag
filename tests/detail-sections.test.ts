/* @vitest-environment jsdom */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { bindLocale } from "../src/control-ui/i18n/index.js";
import { renderBrowseView } from "../src/control-ui/views/browse-view.js";
import {
  renderLifecycleSection,
  renderOntologySection,
  renderTimelineSection,
} from "../src/control-ui/views/detail-sections.js";
import { renderDetailView } from "../src/control-ui/views/detail-view.js";
import type { SagUiController } from "../src/control-ui/view-frame.js";

type AnyUi = SagUiController;

function browseState(overrides: Record<string, unknown> = {}) {
  return {
    kind: "page",
    type: "",
    primitive: "",
    browseFilter: "",
    includeHistory: false,
    originFilter: "",
    offset: 0,
    ...overrides,
  };
}

function fakeBrowseUi(
  records: Array<Record<string, unknown>>,
  overrides: Record<string, unknown> = {},
): {
  ui: AnyUi;
  opened: string[];
  invoke: ReturnType<typeof vi.fn>;
  load: ReturnType<typeof vi.fn>;
} {
  const opened: string[] = [];
  const invoke = vi.fn(async (op: string) => {
    if (op === "records_detail") {
      return {
        initialized: true,
        vaultId: "v1",
        records,
        total: records.length,
        offset: 0,
        nextOffset: null,
        facets: { kinds: { page: records.length, claim: 0, relationship: 0 }, origins: {}, primitives: {} },
        issues: [],
      };
    }
    throw new Error(`unexpected op ${op}`);
  });
  const load = vi.fn(async () => true);
  const ui = {
    s: browseState(overrides),
    feature: { invoke },
    live: () => true,
    openRecord: (id: string) => opened.push(id),
    load,
    errorText: (err: unknown) => String(err),
  } as unknown as AnyUi;
  return { ui, opened, invoke, load };
}

function detailUi(answer: (op: string, input: Record<string, unknown>) => unknown): {
  ui: AnyUi;
  opened: string[];
  egoCalls: Array<{
    claimId: string;
    opts?: {
      title?: string;
      fromPageId?: string;
      fromPageTitle?: string;
      returnTarget?: "detail" | "explore";
    };
  }>;
} {
  const opened: string[] = [];
  const egoCalls: Array<{
    claimId: string;
    opts?: {
      title?: string;
      fromPageId?: string;
      fromPageTitle?: string;
      returnTarget?: "detail" | "explore";
    };
  }> = [];
  const feature = {
    invoke: vi.fn(async (op: string, input: Record<string, unknown>) =>
      answer(op, input),
    ),
  };
  const ui = {
    s: browseState(),
    feature,
    live: () => true,
    openRecord: (id: string) => opened.push(id),
    openClaimEgo: (claimId: string, opts: (typeof egoCalls)[number]["opts"]) => {
      egoCalls.push({ claimId, opts });
    },
    load: async () => true,
    errorText: (err: unknown) => String(err),
  } as unknown as AnyUi;
  return { ui, opened, egoCalls };
}

function browseRecord(over: Record<string, unknown>): Record<string, unknown> {
  return {
    id: "rec-a",
    title: "Alpha",
    kind: "page",
    type: "concept",
    primitive: "concept",
    path: "concepts/alpha.md",
    lifecycle: "active",
    revision: 1,
    hash: "a".repeat(64),
    updatedAt: "2026-12-03T08:00:00.000Z",
    recordedAt: "2026-12-01T08:00:00.000Z",
    aliases: [],
    tags: [],
    body: "Alpha body",
    ...over,
  };
}

describe("Browse lifecycle badges and via chains", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    bindLocale({ locale: "en" });
  });

  it("renders all four lifecycle badges with merged survivor arrow", async () => {
    const { ui } = fakeBrowseUi([
      browseRecord({ id: "rec-active", title: "Active", lifecycle: "active" }),
      browseRecord({
        id: "rec-sup",
        title: "Superseded",
        lifecycle: "superseded",
        supersededBy: "rec-survivor",
      }),
      browseRecord({
        id: "rec-merged",
        title: "Merged",
        lifecycle: "merged",
        mergedInto: "rec-survivor",
      }),
      browseRecord({ id: "rec-withdrawn", title: "Withdrawn", lifecycle: "withdrawn" }),
      browseRecord({ id: "rec-survivor", title: "Survivor", lifecycle: "active" }),
    ]);
    const target = document.createElement("div");

    await renderBrowseView(ui, 1, target);

    expect(target.querySelector(".sag-lifecycle-active")).not.toBeNull();
    expect(target.querySelector(".sag-lifecycle-superseded")).not.toBeNull();
    expect(target.querySelector(".sag-lifecycle-merged")).not.toBeNull();
    expect(target.querySelector(".sag-lifecycle-withdrawn")).not.toBeNull();

    const mergedBadge = target.querySelector(".sag-lifecycle-merged")!;
    expect(mergedBadge.textContent).toContain("Survivor");
    expect(mergedBadge.textContent).toContain("→");
  });

  it("shows superseded/merged via targets and opens them on click", async () => {
    const { ui, opened } = fakeBrowseUi([
      browseRecord({
        id: "rec-sup",
        title: "Superseded",
        lifecycle: "superseded",
        supersededBy: "rec-survivor",
      }),
      browseRecord({
        id: "rec-merged",
        title: "Merged",
        lifecycle: "merged",
        mergedInto: "rec-survivor",
      }),
      browseRecord({ id: "rec-survivor", title: "Survivor", lifecycle: "active" }),
    ]);
    const target = document.createElement("div");

    await renderBrowseView(ui, 1, target);

    const viaLinks = [...target.querySelectorAll<HTMLButtonElement>(".sag-via-target")];
    expect(viaLinks.map((b) => b.textContent)).toEqual(["Survivor", "Survivor"]);
    viaLinks[0]!.click();
    viaLinks[1]!.click();
    expect(opened).toEqual(["rec-survivor", "rec-survivor"]);
  });

  it("falls back to the target ID when it is not in the current result set", async () => {
    const { ui } = fakeBrowseUi([
      browseRecord({
        id: "rec-sup",
        title: "Superseded",
        lifecycle: "superseded",
        supersededBy: "rec-missing",
      }),
    ]);
    const target = document.createElement("div");

    await renderBrowseView(ui, 1, target);

    expect(target.querySelector(".sag-via-target")).toBeNull();
    expect(target.querySelector(".sag-via-chain button")).toBeNull();
    const via = target.querySelector(".sag-via-target-missing");
    expect(via?.textContent).toBe("rec-missing");
  });

  it("suppresses the merged survivor arrow when the target is not in the result set", async () => {
    const { ui } = fakeBrowseUi([
      browseRecord({
        id: "rec-merged",
        title: "Merged",
        lifecycle: "merged",
        mergedInto: "rec-missing",
      }),
    ]);
    const target = document.createElement("div");

    await renderBrowseView(ui, 1, target);

    const badge = target.querySelector(".sag-lifecycle-merged")!;
    expect(badge.textContent).not.toContain("→");
    expect(badge.getAttribute("title")).toBeNull();
  });

  it("renders history-mode badges and via chains for non-active records", async () => {
    const { ui, invoke } = fakeBrowseUi(
      [
        browseRecord({
          id: "rec-old",
          title: "Old decision",
          lifecycle: "superseded",
          supersededBy: "rec-new",
        }),
        browseRecord({ id: "rec-new", title: "New decision", lifecycle: "active" }),
      ],
      { includeHistory: true },
    );
    const target = document.createElement("div");

    await renderBrowseView(ui, 1, target);

    expect(invoke).toHaveBeenCalledWith(
      "records_detail",
      expect.objectContaining({ lifecycle: "all" }),
    );
    expect(target.querySelector(".sag-lifecycle-superseded")).not.toBeNull();
    expect(target.querySelector(".sag-via-target")?.textContent).toBe("New decision");
  });

  it("re-renders badges in zh-CN after a locale switch", async () => {
    const records = [browseRecord({ id: "rec-a", title: "Alpha", lifecycle: "active" })];
    const target = document.createElement("div");
    bindLocale({ locale: "en" });
    await renderBrowseView(fakeBrowseUi(records).ui, 1, target);
    expect(target.querySelector(".sag-lifecycle-badge")?.textContent).toBe("Active");

    bindLocale({ locale: "zh-CN" });
    await renderBrowseView(fakeBrowseUi(records).ui, 1, target);
    expect(target.querySelector(".sag-lifecycle-badge")?.textContent).toContain("有效");
  });

  it("requests lifecycle=all only when Include history is checked", async () => {
    const { ui, invoke } = fakeBrowseUi([], { includeHistory: true });
    await renderBrowseView(ui, 1, document.createElement("div"));
    expect(invoke).toHaveBeenCalledWith(
      "records_detail",
      expect.objectContaining({ lifecycle: "all" }),
    );

    const second = fakeBrowseUi([], { includeHistory: false });
    await renderBrowseView(second.ui, 1, document.createElement("div"));
    expect(second.invoke).toHaveBeenCalledWith(
      "records_detail",
      expect.objectContaining({ lifecycle: "active" }),
    );
  });
});

describe("Detail ontology section", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    bindLocale({ locale: "en" });
  });

  it("renders type, kind, description, fields, and endpoint constraints", async () => {
    const { ui } = detailUi((op) => {
      if (op === "ontology") {
        return {
          view: "definitions",
          fingerprint: "f".repeat(64),
          definition: {
            name: "decision",
            label: "Decision",
            kind: "page",
            description: "A durable choice with rationale.",
            directory: "decisions",
            fields: [
              { name: "status", label: "Status", type: "string", required: true, values: ["open", "closed"] },
            ],
            aliases: [],
            fromTypes: ["project"],
            toTypes: ["decision"],
            source: { path: "ontology.yaml", ontology: "builtin", version: "1" },
            recordCount: 2,
          },
        };
      }
      throw new Error("unexpected");
    });

    const section = await renderOntologySection(ui, "decision");

    expect(section).not.toBeNull();
    expect(section!.textContent).toContain("Decision");
    expect(section!.textContent).toContain("page");
    expect(section!.textContent).toContain("A durable choice with rationale.");
    expect(section!.textContent).toContain("status");
    expect(section!.textContent).toContain("string");
    expect(section!.textContent).toContain("open, closed");
    expect(section!.textContent).toContain("project");
    expect(section!.textContent).toContain("decision");
  });

  it("returns null (hidden) when ontology lookup fails", async () => {
    const { ui } = detailUi(() => {
      throw new Error("ontology unavailable");
    });
    await expect(renderOntologySection(ui, "decision")).resolves.toBeNull();
  });

  it("returns null when the definition is missing", async () => {
    const { ui } = detailUi(() => ({ view: "definitions", fingerprint: "f", definition: null }));
    await expect(renderOntologySection(ui, "unknown")).resolves.toBeNull();
  });
});

describe("Detail timeline section", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    bindLocale({ locale: "en" });
  });

  it("renders dated entries with clickable record titles", async () => {
    const { ui, opened } = detailUi((op) => {
      if (op === "timeline") {
        return {
          items: [
            {
              record: {
                id: "rec-event",
                title: "Deploy event",
                kind: "page",
                type: "event",
                lifecycle: "active",
              },
              date: "2026-12-03",
              dateField: "occurred_at",
              precision: "day",
              summary: "Deployed the robot fleet.",
              entities: [],
              evidenceCount: 1,
            },
          ],
          total: 1,
          offset: 0,
          nextOffset: null,
          snapshot: "s",
          freshness: { state: "fresh", checkedAt: "2026-12-03T00:00:00.000Z" },
          coverage: { complete: true, message: "ok" },
        };
      }
      throw new Error("unexpected");
    });

    const section = renderTimelineSection(ui, "rec-a", 1);

    await vi.waitFor(() => {
      expect(section.textContent).toContain("Deployed the robot fleet.");
    });
    expect(section.textContent).toContain("2026-12-03");
    expect(section.textContent).toContain("occurred_at");
    const link = section.querySelector<HTMLButtonElement>(".sag-timeline-record")!;
    expect(link.textContent).toBe("Deploy event");
    link.click();
    expect(opened).toEqual(["rec-event"]);
  });

  it("renders a localized empty state for no dated entries", async () => {
    const { ui } = detailUi(() => ({
      items: [],
      total: 0,
      offset: 0,
      nextOffset: null,
      snapshot: "s",
      freshness: { state: "fresh", checkedAt: "2026-12-03T00:00:00.000Z" },
      coverage: { complete: true, message: "ok" },
    }));

    const section = renderTimelineSection(ui, "rec-a", 1);
    await vi.waitFor(() => {
      expect(section.textContent).toContain("No dated entries");
    });
  });

  it("shows a retry error on failure and recovers on retry", async () => {
    let calls = 0;
    const { ui } = detailUi((op) => {
      if (op !== "timeline") throw new Error("unexpected");
      calls += 1;
      if (calls === 1) {
        throw new Error("timeline down");
      }
      return {
        items: [
          {
            record: { id: "rec-event", title: "Recovered", kind: "page", type: "event", lifecycle: "active" },
            date: "2026-12-03",
            dateField: "occurred_at",
            precision: "day",
            summary: "Recovered entry.",
            entities: [],
            evidenceCount: 0,
          },
        ],
        total: 1,
        offset: 0,
        nextOffset: null,
        snapshot: "s",
        freshness: { state: "fresh", checkedAt: "2026-12-03T00:00:00.000Z" },
        coverage: { complete: true, message: "ok" },
      };
    });

    const section = renderTimelineSection(ui, "rec-a", 1);
    await vi.waitFor(() => {
      expect(section.textContent).toContain("Failed to load timeline");
    });
    const retry = section.querySelector<HTMLButtonElement>("button")!;
    retry.click();
    await vi.waitFor(() => {
      expect(section.textContent).toContain("Recovered");
    });
  });

  it("localizes the section under zh-CN", async () => {
    bindLocale({ locale: "zh-CN" });
    const { ui } = detailUi(() => ({
      items: [],
      total: 0,
      offset: 0,
      nextOffset: null,
      snapshot: "s",
      freshness: { state: "fresh", checkedAt: "2026-12-03T00:00:00.000Z" },
      coverage: { complete: true, message: "ok" },
    }));
    const section = renderTimelineSection(ui, "rec-a", 1);
    await vi.waitFor(() => {
      expect(section.textContent).toContain("暂无时间线条目");
    });
  });

  it("re-renders section copy in zh-CN after a locale switch", async () => {
    const empty = () => ({
      items: [],
      total: 0,
      offset: 0,
      nextOffset: null,
      snapshot: "s",
      freshness: { state: "fresh", checkedAt: "2026-12-03T00:00:00.000Z" },
      coverage: { complete: true, message: "ok" },
    });
    bindLocale({ locale: "en" });
    const enSection = renderTimelineSection(detailUi(empty).ui, "rec-a", 1);
    await vi.waitFor(() => {
      expect(enSection.textContent).toContain("No dated entries");
    });

    bindLocale({ locale: "zh-CN" });
    const zhSection = renderTimelineSection(detailUi(empty).ui, "rec-a", 1);
    await vi.waitFor(() => {
      expect(zhSection.textContent).toContain("暂无时间线条目");
    });
  });
});

describe("Detail page integration", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    bindLocale({ locale: "en" });
  });

  it("keeps evidence and connections when ontology and timeline fail", async () => {
    const { ui } = detailUi((op) => {
      if (op === "record_detail") {
        return {
          initialized: true,
          vaultId: "v1",
          found: true,
          record: {
            id: "rec-a",
            title: "Alpha detail",
            kind: "page",
            type: "decision",
            path: "decisions/alpha.md",
            lifecycle: "active",
            revision: 1,
            hash: "a".repeat(64),
            metadata: {},
            body: "Alpha body",
          },
          connections: [
            {
              direction: "outgoing",
              id: "rec-nav",
              kind: "page",
              type: "project",
              title: "Navigation Stack",
              label: "depends_on",
            },
          ],
          evidenceAnchors: [],
          evidenceWarnings: [],
          wikilinkTargets: {},
          history: [],
          issues: [],
        };
      }
      throw new Error(`${op} unavailable`);
    });
    const target = document.createElement("div");

    await renderDetailView(ui, "rec-a", 1, target);

    await vi.waitFor(() => {
      expect(target.textContent).toContain("Alpha detail");
    });
    expect(target.textContent).toContain("Navigation Stack");
    expect(target.textContent).toContain("Evidence anchors");
    expect(target.querySelector(".sag-lifecycle-section")).not.toBeNull();
    expect(target.querySelector(".sag-ontology-section")).toBeNull();
    await vi.waitFor(() => {
      expect(target.querySelector(".sag-timeline-section")?.textContent).toContain(
        "Failed to load timeline",
      );
    });
  });

  it("opens the claim ego from page connections and the claim header", async () => {
    const pageUi = detailUi((op) => {
      if (op === "record_detail") {
        return {
          initialized: true,
          vaultId: "v1",
          found: true,
          record: {
            id: "rec-a",
            title: "Alpha detail",
            kind: "page",
            type: "concept",
            path: "concepts/alpha.md",
            lifecycle: "active",
            revision: 1,
            hash: "a".repeat(64),
            metadata: {},
            body: "Alpha body",
          },
          connections: [
            {
              direction: "outgoing",
              id: "claim-1",
              kind: "claim",
              type: "fact",
              title: "Claim One",
              label: "entities",
            },
          ],
          evidenceAnchors: [],
          evidenceWarnings: [],
          wikilinkTargets: {},
          history: [],
          issues: [],
        };
      }
      throw new Error(`${op} unavailable`);
    });
    const pageTarget = document.createElement("div");
    await renderDetailView(pageUi.ui, "rec-a", 1, pageTarget);
    await vi.waitFor(() => {
      expect(pageTarget.textContent).toContain("Alpha detail");
    });
    const connEgo = pageTarget.querySelector<HTMLButtonElement>(
      "[data-action='open-claim-ego']",
    );
    expect(connEgo).not.toBeNull();
    connEgo!.click();
    expect(pageUi.egoCalls[0]).toMatchObject({
      claimId: "claim-1",
      opts: {
        fromPageId: "rec-a",
        fromPageTitle: "Alpha detail",
        returnTarget: "detail",
      },
    });

    const claimUi = detailUi((op) => {
      if (op === "record_detail") {
        return {
          initialized: true,
          vaultId: "v1",
          found: true,
          record: {
            id: "claim-1",
            title: "Claim One",
            kind: "claim",
            type: "fact",
            path: "claims/claim-1.md",
            lifecycle: "active",
            revision: 1,
            hash: "b".repeat(64),
            metadata: {},
            body: "Claim body",
          },
          connections: [
            {
              direction: "incoming",
              id: "rec-page",
              kind: "page",
              type: "project",
              title: "Page Title",
              label: "entities",
            },
          ],
          evidenceAnchors: [],
          evidenceWarnings: [],
          wikilinkTargets: {},
          history: [],
          issues: [],
        };
      }
      throw new Error(`${op} unavailable`);
    });
    const claimTarget = document.createElement("div");
    await renderDetailView(claimUi.ui, "claim-1", 1, claimTarget);
    await vi.waitFor(() => {
      expect(claimTarget.textContent).toContain("Claim One");
    });
    const headerEgo = claimTarget.querySelector<HTMLButtonElement>(
      "[data-action='open-claim-ego']",
    );
    expect(headerEgo).not.toBeNull();
    headerEgo!.click();
    expect(claimUi.egoCalls[0]).toMatchObject({
      claimId: "claim-1",
      opts: {
        fromPageId: "rec-page",
        fromPageTitle: "Page Title",
        returnTarget: "detail",
      },
    });
  });
});

describe("Detail lifecycle section", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    bindLocale({ locale: "en" });
  });

  it("shows lifecycle, revision, hash prefix, and superseded chain", () => {
    const { ui } = detailUi(() => {
      throw new Error("unexpected");
    });
    const section = renderLifecycleSection(
      ui,
      {
        lifecycle: "superseded",
        revision: 4,
        hash: "abcdef0123456789",
        metadata: { superseded_by: "rec-new" },
      },
      (id) => (id === "rec-new" ? "Newer claim" : undefined),
    );

    expect(section.textContent).toContain("Superseded");
    expect(section.textContent).toContain("4");
    expect(section.textContent).toContain("abcdef012345");
    expect(section.textContent).toContain("Newer claim");
  });

  it("shows merged into and merged from chains plus withdrawn notice", () => {
    const { ui, opened } = detailUi(() => {
      throw new Error("unexpected");
    });
    const resolver = (id: string) =>
      id === "rec-survivor" ? "Survivor" : id === "rec-source" ? "Source" : undefined;

    const merged = renderLifecycleSection(
      ui,
      {
        lifecycle: "merged",
        revision: 2,
        hash: "b".repeat(64),
        metadata: { merged_into: "rec-survivor" },
      },
      resolver,
    );
    expect(merged.textContent).toContain("Merged into");
    expect(merged.textContent).toContain("Survivor");

    const survivor = renderLifecycleSection(
      ui,
      {
        lifecycle: "active",
        revision: 5,
        hash: "c".repeat(64),
        metadata: { merged_from: [{ id: "rec-source" }] },
      },
      resolver,
    );
    expect(survivor.textContent).toContain("Merged from");
    const link = survivor.querySelector<HTMLButtonElement>(".sag-lifecycle-target")!;
    expect(link.textContent).toBe("Source");
    link.click();
    expect(opened).toEqual(["rec-source"]);

    const withdrawn = renderLifecycleSection(
      ui,
      { lifecycle: "withdrawn", revision: 1, hash: "d".repeat(64), metadata: {} },
      resolver,
    );
    expect(withdrawn.textContent).toContain("Withdrawn");
    expect(withdrawn.textContent).toContain("retained for audit");
  });

  it("re-renders lifecycle copy in zh-CN after a locale switch", () => {
    const { ui } = detailUi(() => {
      throw new Error("unexpected");
    });
    const record = {
      lifecycle: "superseded",
      revision: 2,
      hash: "e".repeat(64),
      metadata: { superseded_by: "rec-new" },
    };
    bindLocale({ locale: "en" });
    expect(renderLifecycleSection(ui, record).textContent).toContain("Superseded");

    bindLocale({ locale: "zh-CN" });
    expect(renderLifecycleSection(ui, record).textContent).toContain("已取代");
  });
});
