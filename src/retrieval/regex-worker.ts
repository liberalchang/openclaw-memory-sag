import { parentPort, workerData } from "node:worker_threads";

type RegexWorkerInput = {
  source: string;
  flags: string;
  lines: readonly string[];
};

const { source, flags, lines } = workerData as RegexWorkerInput;

try {
  const matcher = new RegExp(source, flags);
  const matches: number[] = [];
  for (let idx = 0; idx < lines.length; idx += 1) {
    if (matcher.test(lines[idx]!)) {
      matches.push(idx);
    }
  }
  parentPort?.postMessage({ ok: true, matches });
} catch (err) {
  parentPort?.postMessage({
    ok: false,
    error: err instanceof Error ? err.message : String(err),
  });
}
