import { expect, it } from "vitest";
import { nextRun, parseCron } from "../src/scribes/cron.js";

// Next run strictly after `after` for `expr` in `timeZone`, as an ISO string.
function next(expr: string, timeZone: string, after: string): string {
  return new Date(nextRun(parseCron(expr, timeZone), Date.parse(after))).toISOString();
}

it.each([
  [
    "weekday",
    "0 0 * * 1",
    "America/Los_Angeles",
    "2026-03-07T08:00:00Z",
    "2026-03-09T07:00:00.000Z",
  ],
  [
    "weekday range",
    "15 0 * * 1-5",
    "America/Los_Angeles",
    "2026-03-07T08:00:00Z",
    "2026-03-09T07:15:00.000Z",
  ],
  [
    "day of month",
    "0 0 9 * *",
    "America/Los_Angeles",
    "2026-03-08T07:00:00Z",
    "2026-03-09T07:00:00.000Z",
  ],
  [
    "Paris weekday",
    "0 0 * * 1",
    "Europe/Paris",
    "2026-03-28T23:00:00Z",
    "2026-03-29T22:00:00.000Z",
  ],
])(
  "tests the civil day after a spring-forward skip from local midnight (%s)",
  (_name, expr, timeZone, after, expected) => {
    expect(next(expr, timeZone, after)).toBe(expected);
  },
);

it("keeps the next Monday midnight after a fall-back day", () => {
  expect(next("0 0 * * 1", "America/Los_Angeles", "2026-10-31T07:00:00Z")).toBe(
    "2026-11-02T08:00:00.000Z",
  );
});

it("does not step back when the next civil day has no local midnight", () => {
  // Santiago springs forward at local midnight: 2026-09-06 starts at 01:00.
  expect(next("0 1 * * 0", "America/Santiago", "2026-09-05T04:00:00Z")).toBe(
    "2026-09-06T04:00:00.000Z",
  );
  expect(next("0 0 * * 0", "America/Santiago", "2026-09-05T04:00:00Z")).toBe(
    "2026-09-13T03:00:00.000Z",
  );
});

it("rejects malformed expressions and unknown zones with readable errors", () => {
  expect(() => parseCron("0 4 * *", "UTC")).toThrow(/must have five fields/);
  expect(() => parseCron("0 4 * * *", "Not/AZone")).toThrow(/Unknown time zone/);
  expect(() => parseCron("61 * * * *", "UTC")).toThrow(/Invalid cron field/);
  expect(() => parseCron("*/0 * * * *", "UTC")).toThrow(/Invalid cron field/);
});

it("returns the first match strictly after the given instant", () => {
  const daily = parseCron("0 0 * * *", "UTC");
  // The instant itself is a match, but nextRun is strictly after it.
  expect(new Date(nextRun(daily, Date.parse("2026-01-01T00:00:00Z"))).toISOString()).toBe(
    "2026-01-02T00:00:00.000Z",
  );
  // Partway through a minute rounds up past that whole minute.
  expect(new Date(nextRun(daily, Date.parse("2026-01-01T00:00:00.500Z"))).toISOString()).toBe(
    "2026-01-02T00:00:00.000Z",
  );
});

it("uses cron's OR rule when day-of-month and day-of-week are both restricted", () => {
  // Jan 1 2026 is Thursday; the next match is Monday Jan 5, not the next month's first.
  expect(next("0 0 1 * 1", "UTC", "2026-01-01T00:00:00Z")).toBe("2026-01-05T00:00:00.000Z");
  expect(next("0 0 1 * 1", "UTC", "2026-01-05T00:00:00Z")).toBe("2026-01-12T00:00:00.000Z");
  // Only one restricted field matches on that field alone.
  expect(next("0 0 1 * *", "UTC", "2026-01-02T00:00:00Z")).toBe("2026-02-01T00:00:00.000Z");
});

it("honors a month restriction", () => {
  expect(next("0 0 9 2 *", "UTC", "2026-01-01T00:00:00Z")).toBe("2026-02-09T00:00:00.000Z");
  expect(next("0 0 9 2 *", "UTC", "2026-02-09T00:00:00Z")).toBe("2027-02-09T00:00:00.000Z");
});

it("accepts lists, ranges, steps and Sunday as 7", () => {
  const cron = parseCron("0 8,12,16 * * 1-5", "UTC");
  expect([...cron.minute.values]).toEqual([0]);
  expect([...cron.hour.values]).toEqual([8, 12, 16]);
  expect([...cron.dow.values].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);
  const sunday = parseCron("0 0 * * 7", "UTC");
  expect([...sunday.dow.values].sort((a, b) => a - b)).toEqual([0, 7]);
  const stepped = parseCron("*/15 * * * *", "UTC");
  expect([...stepped.minute.values]).toEqual([0, 15, 30, 45]);
});
