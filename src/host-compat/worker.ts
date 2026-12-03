import { existsSync } from "node:fs";
import Module, { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

const SDK_MODULES = [
  "openclaw/plugin-sdk/feature-contract",
  "openclaw/plugin-sdk/routing",
  "openclaw/plugin-sdk/resource-profile",
  "openclaw/plugin-sdk/decisions",
] as const;

let packageRootOverride: string | undefined;
let sdkImportHookInstalled = false;

function findPackageRoot(startDir: string): string {
  let cursor = path.resolve(startDir);
  for (let i = 0; i < 6; i += 1) {
    if (
      existsSync(path.join(cursor, "package.json")) &&
      existsSync(path.join(cursor, "openclaw.plugin.json"))
    ) {
      return cursor;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      break;
    }
    cursor = parent;
  }
  return path.resolve(startDir, "..", "..");
}

/** Override plugin package root directory (for example from `api.runtimeSource`). */
export function setPluginPackageRoot(rootDir: string): void {
  packageRootOverride = path.resolve(rootDir);
}

/** Return the plugin package root directory containing `package.json` and `dist/`. */
export function getPluginPackageRoot(): string {
  if (packageRootOverride) {
    return packageRootOverride;
  }
  return findPackageRoot(path.dirname(fileURLToPath(import.meta.url)));
}

/** Resolve a compiled worker entrypoint relative to the plugin package root. */
export function resolveWorkerEntryUrl(entryRelativePath: string): URL {
  if (!entryRelativePath || path.isAbsolute(entryRelativePath)) {
    throw new Error(`Invalid relative worker entrypoint path: ${entryRelativePath}`);
  }
  const root = getPluginPackageRoot();
  const normalized = entryRelativePath.replace(/\\/g, "/").replace(/^\.\//, "");
  const resolved = path.resolve(root, normalized);
  const rel = path.relative(root, resolved);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Worker entrypoint escapes plugin package root: ${entryRelativePath}`);
  }
  if (existsSync(resolved)) {
    return pathToFileURL(resolved);
  }
  // Support callers passing "src/.../worker.ts" or "src/.../worker.js" by checking built dist/.
  if (!normalized.startsWith("dist/")) {
    const distCandidate = path.resolve(root, "dist", normalized.replace(/\.ts$/, ".js"));
    if (existsSync(distCandidate)) {
      return pathToFileURL(distCandidate);
    }
  }
  throw new Error(
    `Compiled worker entrypoint not found at "${resolved}". Run "npm run build" first.`,
  );
}

/**
 * Spawn a `node:worker_threads` worker using a compiled `./dist/src/.../worker.js`
 * entrypoint resolved relative to the plugin package root.
 */
export function spawnTrackedWorker(entryRelativePath: string, workerData: unknown): Worker {
  const entryUrl = resolveWorkerEntryUrl(entryRelativePath);
  return new Worker(entryUrl, { workerData });
}

/** Resolve available public OpenClaw SDK module URLs from the host thread for worker reuse. */
export function resolvePluginWorkerSdkUrls(metaUrl: string): Record<string, string> {
  const urls: Record<string, string> = {};
  const req = createRequire(metaUrl);
  for (const specifier of SDK_MODULES) {
    try {
      urls[specifier] = import.meta.resolve(specifier);
      continue;
    } catch {
      /* Try CommonJS fallback below. */
    }
    try {
      urls[specifier] = pathToFileURL(req.resolve(specifier)).href;
    } catch {
      /* Host SDK optional in standalone unit tests. */
    }
  }
  return urls;
}

/** Install a module resolve hook inside a worker thread mapping forwarded SDK specifiers. */
export function installWorkerSdkImportHook(urls: Record<string, string>): void {
  const entries = Object.entries(urls);
  if (entries.length === 0 || sdkImportHookInstalled) {
    return;
  }
  const registerHooks = (Module as unknown as {
    registerHooks?: (hooks: {
      resolve: (
        specifier: string,
        context: unknown,
        next: (s: string, c: unknown) => unknown,
      ) => unknown;
    }) => void;
  }).registerHooks;
  if (typeof registerHooks !== "function") {
    return;
  }
  const map = new Map(entries);
  registerHooks({
    resolve(specifier, context, next) {
      const target = map.get(specifier);
      return target ? { url: target, shortCircuit: true } : next(specifier, context);
    },
  });
  sdkImportHookInstalled = true;
}
