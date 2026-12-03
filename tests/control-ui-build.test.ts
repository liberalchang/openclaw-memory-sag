import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

function walkEntries(dir: string): { files: string[]; totalBytes: number; entryCount: number } {
  const files: string[] = [];
  let totalBytes = 0;
  let entryCount = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    entryCount += 1;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const sub = walkEntries(full);
      files.push(...sub.files);
      totalBytes += sub.totalBytes;
      entryCount += sub.entryCount;
    } else {
      const size = statSync(full).size;
      files.push(full);
      totalBytes += size;
    }
  }
  return { files, totalBytes, entryCount };
}

describe("Control UI immutable build manifest & compliance notices", () => {
  const root = path.resolve(import.meta.dirname, "..");

  it("emits hashed JS/CSS bundle under dist/control-ui/<sha256> within OpenClaw bounds and wires openclaw.plugin.json", () => {
    const manifest = JSON.parse(readFileSync(path.join(root, "openclaw.plugin.json"), "utf8")) as {
      controlUi?: { entry?: string; styles?: string[] };
    };
    expect(manifest.controlUi?.entry).toMatch(/^dist\/control-ui\/[a-f0-9]{64}\/index\.js$/);
    expect(manifest.controlUi?.styles?.[0]).toMatch(/^dist\/control-ui\/[a-f0-9]{64}\/index\.css$/);

    const entryPath = path.join(root, manifest.controlUi!.entry!);
    const stylePath = path.join(root, manifest.controlUi!.styles![0]!);
    expect(existsSync(entryPath)).toBe(true);
    expect(existsSync(stylePath)).toBe(true);

    const bundleDir = path.dirname(entryPath);
    const { files, totalBytes, entryCount } = walkEntries(bundleDir);
    expect(files.length).toBeGreaterThanOrEqual(2);
    expect(totalBytes).toBeLessThanOrEqual(8 * 1024 * 1024);
    expect(entryCount).toBeLessThanOrEqual(128);
    for (const file of files) {
      expect(statSync(file).size).toBeLessThanOrEqual(4 * 1024 * 1024);
      expect(file).not.toMatch(/\.(ts|tsx|map)$/i);
    }

    // Only one active hashed directory under dist/control-ui
    const controlUiRoot = path.join(root, "dist", "control-ui");
    const hashes = readdirSync(controlUiRoot, { withFileTypes: true }).filter((d) => d.isDirectory());
    expect(hashes).toHaveLength(1);
  });

  it("ships THIRD_PARTY_NOTICES.md and complete README documentation", () => {
    const notices = readFileSync(path.join(root, "THIRD_PARTY_NOTICES.md"), "utf8");
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
    };
    expect(notices).toContain("OpenClaw");
    expect(notices).toContain("SAG-Wiki");
    for (const [dep, spec] of Object.entries(pkg.dependencies)) {
      expect(notices).toContain(dep);
      expect(notices).toContain(spec);
    }
    expect(notices).toContain("Version 2.0, January 2004");
    expect(notices).toContain("END OF TERMS AND CONDITIONS");
    expect(notices).not.toContain("node_modules/dompurify/LICENSE");

    const readme = readFileSync(path.join(root, "README.md"), "utf8");
    expect(readme).toContain("memory-sag");
    expect(readme).toContain("bge-reranker");
    expect(readme).toContain("jev-http");
  });
});
