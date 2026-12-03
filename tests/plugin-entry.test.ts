import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import memorySagPlugin from "../index.js";
import { NOOP_RELOAD_PREFIXES } from "../src/config/defaults.js";

describe("openclaw-memory-sag plugin entry", () => {
  it("exports memory-sag plugin metadata, noopPrefixes, and register hook", () => {
    expect(memorySagPlugin.id).toBe("memory-sag");
    expect(memorySagPlugin.name).toBe("OpenClaw Memory SAG");
    expect(memorySagPlugin.reload?.turnHandover).toBe(true);
    expect(memorySagPlugin.reload?.noopPrefixes).toEqual(NOOP_RELOAD_PREFIXES);
    expect(typeof memorySagPlugin.register).toBe("function");
    expect(() => memorySagPlugin.register({})).not.toThrow();
  });

  it("declares valid Control UI source/build manifest wiring and compliance files", () => {
    const root = path.resolve(import.meta.dirname, "..");
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
      files?: string[];
      openclaw?: { controlUi?: string; build?: { workerEntries?: string[] } };
    };
    expect(pkg.openclaw?.controlUi).toBe("./src/control-ui/control-ui.ts");
    expect(pkg.files).toContain("THIRD_PARTY_NOTICES.md");
    expect(pkg.files).toContain("dist/**");
    expect(existsSync(path.join(root, pkg.openclaw!.controlUi!))).toBe(true);

    const manifest = JSON.parse(readFileSync(path.join(root, "openclaw.plugin.json"), "utf8")) as {
      controlUi?: { entry?: string; styles?: string[] };
    };
    expect(manifest.controlUi?.entry).toMatch(/^dist\/control-ui\/[a-f0-9]{64}\/index\.js$/);
    expect(existsSync(path.join(root, manifest.controlUi!.entry!))).toBe(true);
    expect(existsSync(path.join(root, manifest.controlUi!.styles![0]!))).toBe(true);
  });
});
