import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const MAX_ASSET_BYTES = 4 * 1024 * 1024;
const MAX_TOTAL_BYTES = 8 * 1024 * 1024;
const MAX_ENTRIES = 128;

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(scriptDir, "..");
const entrySource = path.join(rootDir, "src", "control-ui", "control-ui.ts");
const distControlUiDir = path.join(rootDir, "dist", "control-ui");
const stageDir = path.join(rootDir, "dist", `.control-ui-stage-${process.pid}-${Date.now()}`);
const manifestPath = path.join(rootDir, "openclaw.plugin.json");

function collectStageFiles(dir, relPrefix = "") {
  const files = [];
  let entryCount = 0;
  for (const item of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    entryCount += 1;
    const relPosix = relPrefix ? path.posix.join(relPrefix, item.name) : item.name;
    const abs = path.join(dir, item.name);
    if (item.name.startsWith(".")) {
      throw new Error(`Disallowed hidden file in Control UI bundle: ${relPosix}`);
    }
    if (item.isDirectory()) {
      const sub = collectStageFiles(abs, relPosix);
      files.push(...sub.files);
      entryCount += sub.entryCount;
    } else {
      if (/\.(?:ts|tsx|map)$/i.test(item.name)) {
        throw new Error(`Disallowed source/sourcemap file in Control UI bundle: ${relPosix}`);
      }
      const bytes = statSync(abs).size;
      if (bytes > MAX_ASSET_BYTES) {
        throw new Error(
          `Control UI asset "${relPosix}" (${bytes} bytes) exceeds 4 MiB limit (${MAX_ASSET_BYTES}).`,
        );
      }
      files.push({ relPosix, abs, bytes });
    }
  }
  return { files, entryCount };
}

async function main() {
  mkdirSync(path.dirname(stageDir), { recursive: true });
  try {
    await build({
      entryPoints: { index: entrySource },
      outdir: stageDir,
      bundle: true,
      format: "esm",
      platform: "browser",
      target: ["es2022"],
      sourcemap: false,
      minify: true,
      legalComments: "none",
      write: true,
      logLevel: "silent",
    });

    const { files, entryCount } = collectStageFiles(stageDir);
    if (entryCount > MAX_ENTRIES) {
      throw new Error(`Control UI bundle entry count (${entryCount}) exceeds ${MAX_ENTRIES}.`);
    }

    const totalBytes = files.reduce((sum, f) => sum + f.bytes, 0);
    if (totalBytes > MAX_TOTAL_BYTES) {
      throw new Error(
        `Control UI total bundle size (${totalBytes} bytes) exceeds 8 MiB limit (${MAX_TOTAL_BYTES}).`,
      );
    }

    const relNames = new Set(files.map((f) => f.relPosix));
    if (!relNames.has("index.js") || !relNames.has("index.css")) {
      throw new Error("Control UI build must emit both index.js and index.css.");
    }

    const hasher = createHash("sha256");
    for (const file of files) {
      const buf = readFileSync(file.abs);
      hasher.update(file.relPosix);
      hasher.update("\0");
      hasher.update(String(buf.byteLength));
      hasher.update("\0");
      hasher.update(buf);
    }
    const contentHash = hasher.digest("hex");

    mkdirSync(distControlUiDir, { recursive: true });
    const targetDir = path.join(distControlUiDir, contentHash);
    if (!existsSync(targetDir)) {
      try {
        renameSync(stageDir, targetDir);
      } catch {
        cpSync(stageDir, targetDir, { recursive: true });
      }
    }

    const entryRel = path.posix.join("dist", "control-ui", contentHash, "index.js");
    const styleRel = path.posix.join("dist", "control-ui", contentHash, "index.css");

    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.controlUi = {
      entry: entryRel,
      styles: [styleRel],
    };
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

    for (const existing of readdirSync(distControlUiDir, { withFileTypes: true })) {
      if (existing.name !== contentHash) {
        rmSync(path.join(distControlUiDir, existing.name), { recursive: true, force: true });
      }
    }

    const summary = files.map((f) => `${f.relPosix}=${f.bytes}B`).join(", ");
    console.log(
      `Control UI bundle built: dist/control-ui/${contentHash} (${totalBytes} bytes total; ${summary})`,
    );
  } finally {
    rmSync(stageDir, { recursive: true, force: true });
  }
}

await main();
