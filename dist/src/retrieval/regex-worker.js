import { parentPort, workerData } from "node:worker_threads";
const { source, flags, lines } = workerData;
try {
    const matcher = new RegExp(source, flags);
    const matches = [];
    for (let idx = 0; idx < lines.length; idx += 1) {
        if (matcher.test(lines[idx])) {
            matches.push(idx);
        }
    }
    parentPort?.postMessage({ ok: true, matches });
}
catch (err) {
    parentPort?.postMessage({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
    });
}
//# sourceMappingURL=regex-worker.js.map