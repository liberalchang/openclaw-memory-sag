import { Worker } from "node:worker_threads";
/** Override plugin package root directory (for example from `api.runtimeSource`). */
export declare function setPluginPackageRoot(rootDir: string): void;
/** Return the plugin package root directory containing `package.json` and `dist/`. */
export declare function getPluginPackageRoot(): string;
/** Resolve a compiled worker entrypoint relative to the plugin package root. */
export declare function resolveWorkerEntryUrl(entryRelativePath: string): URL;
/**
 * Spawn a `node:worker_threads` worker using a compiled `./dist/src/.../worker.js`
 * entrypoint resolved relative to the plugin package root.
 */
export declare function spawnTrackedWorker(entryRelativePath: string, workerData: unknown): Worker;
/** Resolve available public OpenClaw SDK module URLs from the host thread for worker reuse. */
export declare function resolvePluginWorkerSdkUrls(metaUrl: string): Record<string, string>;
/** Install a module resolve hook inside a worker thread mapping forwarded SDK specifiers. */
export declare function installWorkerSdkImportHook(urls: Record<string, string>): void;
//# sourceMappingURL=worker.d.ts.map