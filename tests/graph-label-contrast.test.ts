import { describe, expect, it } from "vitest";
import {
  labelColorForBackground,
  labelColorFromTextColor,
  resolveGraphLabelColor,
} from "../src/control-ui/graph-render.js";

// A canvas-shaped object with a stubbed computed style; no DOM is needed for the resolver.
function canvasWith(color: string, background = ""): HTMLCanvasElement {
  return {
    ownerDocument: {
      defaultView: {
        getComputedStyle: () => ({ color, backgroundColor: background }),
      },
    },
    parentElement: null,
  } as unknown as HTMLCanvasElement;
}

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

  it("reads the canvas's inherited text colour as the label colour", () => {
    expect(labelColorFromTextColor("rgb(229, 231, 235)")).toBe("rgb(229, 231, 235)");
    expect(labelColorFromTextColor("rgba(15, 23, 42, 0.9)")).toBe("rgba(15, 23, 42, 0.9)");
  });

  it("rejects an unreadable or transparent inherited colour", () => {
    expect(labelColorFromTextColor("")).toBeNull();
    expect(labelColorFromTextColor("transparent")).toBeNull();
    expect(labelColorFromTextColor("canvastext")).toBeNull();
    expect(labelColorFromTextColor("rgba(15, 23, 42, 0)")).toBeNull();
  });

  it("prefers the theme-aware text colour over a translucent panel background", () => {
    // The dark panel's background is a nearly white overlay; luminance would wrongly pick a dark
    // label. The inherited light text colour is the right answer.
    expect(resolveGraphLabelColor(canvasWith("rgb(229, 231, 235)", "rgba(255, 255, 255, 0.03)"))).toBe(
      "rgb(229, 231, 235)",
    );
    expect(resolveGraphLabelColor(canvasWith("rgb(15, 23, 42)", "rgb(250, 250, 249)"))).toBe(
      "rgb(15, 23, 42)",
    );
  });

  it("falls back to background luminance when no text colour is available", () => {
    expect(resolveGraphLabelColor(canvasWith("", "rgb(17, 24, 39)"))).toBe("#e5e7eb");
    expect(resolveGraphLabelColor(canvasWith("canvastext", "rgb(250, 250, 249)"))).toBe("#0f172a");
  });
});
