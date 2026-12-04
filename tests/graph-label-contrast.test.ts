import { describe, expect, it } from "vitest";
import { labelColorForBackground } from "../src/control-ui/graph-render.js";

describe("explore graph label contrast", () => {
  it("uses a light label on dark surfaces and a dark label on light surfaces", () => {
    expect(labelColorForBackground("rgb(17, 24, 39)")).toBe("#e5e7eb");
    expect(labelColorForBackground("rgba(10, 12, 16, 1)")).toBe("#e5e7eb");
    expect(labelColorForBackground("rgb(250, 250, 249)")).toBe("#0f172a");
    expect(labelColorForBackground("rgb(255, 255, 255)")).toBe("#0f172a");
  });

  it("returns null when the background is not a resolvable colour", () => {
    expect(labelColorForBackground("transparent")).toBeNull();
    expect(labelColorForBackground("")).toBeNull();
  });
});
