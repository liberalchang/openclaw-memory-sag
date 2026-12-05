import { beforeEach, describe, expect, it, vi } from "vitest";
import { bindLocale } from "../src/control-ui/i18n/index.js";
import { SCRIBES } from "../src/scribes/catalog.js";
import { resultSummary } from "../src/scribes/run-history.js";
import {
  countSavedActivity,
  readRecordTotal,
  resolveSavedRecords,
} from "../src/scribes/saved-records.js";
import type { ScribeSnapshot } from "../src/scribes/state.js";

const row = (action: string, createdAt: string, detail?: unknown) => ({
  action,
  createdAt,
  ...(detail !== undefined ? { detail } : {}),
});

function snapshot(over: Partial<ScribeSnapshot> = {}): ScribeSnapshot {
  return { scribe: SCRIBES.find((scribe) => scribe.id === "memory")!, status: "on", jobs: [], ...over };
}

beforeEach(() => {
  bindLocale({ locale: "en" });
});

describe("saved-record counting", () => {
  it("projects exact saves from the activity rows in the run window", () => {
    const { count, complete } = countSavedActivity(
      [
        row("remember", "2026-12-05T08:00:00.000Z", { savedRecordIds: ["a", "b"] }),
        row("savePage", "2026-12-05T08:00:01.000Z"),
        row("publishBatch", "2026-12-05T08:00:02.000Z", { ids: ["c", "d", "e"] }),
        row("createRelationship", "2026-12-05T08:00:03.000Z"),
        // Outside the run window.
        row("remember", "2026-12-05T09:00:00.000Z", { savedRecordIds: ["late"] }),
        // Not a save.
        row("withdraw", "2026-12-05T08:00:04.000Z"),
      ],
      { sinceMs: Date.parse("2026-12-05T07:59:00.000Z"), untilMs: Date.parse("2026-12-05T08:01:00.000Z") },
    );
    expect({ count, complete }).toEqual({ count: 7, complete: true });
  });

  it("marks rows without record IDs incomplete instead of reporting zero", () => {
    expect(
      countSavedActivity([row("finishConversation", "2026-12-05T08:00:00.000Z", { through: 1 })]),
    ).toEqual({ count: 0, complete: false });
    // Older rows carry recordIds only; they are still exact.
    expect(
      countSavedActivity([
        row("remember", "2026-12-05T08:00:00.000Z", { recordIds: ["a", "b", "c"] }),
      ]),
    ).toEqual({ count: 3, complete: true });
  });

  it("falls back to the record-total difference when the activity query throws", async () => {
    const request = vi.fn(async (method: string) => {
      if (method === "plugins.sessionAction") {
        throw new Error("session activity unavailable");
      }
      if (method === "memory-sag.scribes.recordTotal") {
        return { total: 13 };
      }
      return {};
    });
    const saved = await resolveSavedRecords({ request }, {
      agentId: "main",
      activitySessionKey: "s-1",
      activitySinceMs: 1_000,
      activityUntilMs: 2_000,
      recordTotalBefore: 10,
    });
    expect(saved).toEqual({ count: 3, kind: "records", morePossible: true });
    // The Scribes page renders the lower bound, never "Couldn't check".
    expect(snapshot({ result: { state: "on", summary: "x" }, savedRecords: saved })).toMatchObject({
      savedRecords: saved,
    });
    expect(resultSummary(snapshot({ result: { state: "on", summary: "x" }, savedRecords: saved }))).toBe(
      "At least 3 records saved",
    );
    expect(request).toHaveBeenCalledWith("memory-sag.scribes.recordTotal", { agentId: "main" });
  });

  it("uses the totals captured before and after the run without another query", async () => {
    const request = vi.fn(async (method: string) => {
      if (method === "plugins.sessionAction") {
        throw new Error("session activity unavailable");
      }
      throw new Error(`unexpected ${method}`);
    });
    const saved = await resolveSavedRecords({ request }, {
      activitySessionKey: "s-1",
      activitySinceMs: 1_000,
      recordTotalBefore: 10,
      recordTotalAfter: 14,
    });
    expect(saved).toEqual({ count: 4, kind: "records", morePossible: true });
    expect(request).not.toHaveBeenCalledWith("memory-sag.scribes.recordTotal", expect.anything());
  });

  it("prefers the exact activity count over the total difference", async () => {
    const request = vi.fn(async (method: string) => {
      if (method === "plugins.sessionAction") {
        return {
          ok: true,
          result: {
            activities: [
              row("remember", "2026-12-05T08:00:00.000Z", { savedRecordIds: ["a", "b"] }),
            ],
          },
        };
      }
      if (method === "memory-sag.scribes.recordTotal") {
        return { total: 99 };
      }
      return {};
    });
    const saved = await resolveSavedRecords({ request }, {
      agentId: "main",
      activitySessionKey: "s-1",
      activitySinceMs: Date.parse("2026-12-05T07:59:00.000Z"),
      activityUntilMs: Date.parse("2026-12-05T08:01:00.000Z"),
      recordTotalBefore: 10,
    });
    expect(saved).toEqual({ count: 2, kind: "records", morePossible: false });
    expect(resultSummary(snapshot({ result: { state: "on", summary: "x" }, savedRecords: saved }))).toBe(
      "2 records saved",
    );
  });

  it("reports unknown when neither path can be read", async () => {
    const request = vi.fn(async (method: string) => {
      if (method === "plugins.sessionAction" || method === "memory-sag.scribes.recordTotal") {
        throw new Error("unavailable");
      }
      return {};
    });
    await expect(
      resolveSavedRecords({ request }, {
        agentId: "main",
        activitySessionKey: "s-1",
        activitySinceMs: 1_000,
        recordTotalBefore: 10,
      }),
    ).resolves.toBeUndefined();
    expect(await readRecordTotal({ request }, "main")).toBeUndefined();
  });

  it("renders the fallback in zh-CN as an at-least count", () => {
    bindLocale({ locale: "zh-CN" });
    try {
      expect(
        resultSummary(
          snapshot({
            result: { state: "on", summary: "x" },
            savedRecords: { count: 3, kind: "records", morePossible: true },
          }),
        ),
      ).toBe("至少保存 3 条记录");
    } finally {
      bindLocale({ locale: "en" });
    }
  });
});
