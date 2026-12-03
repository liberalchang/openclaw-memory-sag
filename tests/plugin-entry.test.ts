import { describe, expect, it } from "vitest";
import memorySagPlugin from "../index.js";

describe("openclaw-memory-sag plugin entry", () => {
  it("exports plugin metadata and register hook", () => {
    expect(memorySagPlugin.id).toBe("openclaw-memory-sag");
    expect(memorySagPlugin.name).toBe("OpenClaw Memory SAG");
    expect(typeof memorySagPlugin.register).toBe("function");
    expect(() => memorySagPlugin.register({})).not.toThrow();
  });
});
