import { parentPort, workerData } from "node:worker_threads";
import { installWorkerSdkImportHook } from "../host-compat/worker.js";
import type { HostMessage, WorkerMessage } from "../stores/protocol.js";
import type { BeginCutoverInput, RegistryHost, SetGrantInput } from "./host.js";

type RegistryWorkerData = {
  stateDir: string;
  sdkUrls?: Record<string, string>;
};

if (!parentPort) {
  throw new Error("Registry worker must be launched as a node:worker_threads Worker.");
}

const port = parentPort;
const data = (workerData ?? {}) as RegistryWorkerData;

// Install forwarded OpenClaw SDK import hooks BEFORE importing any module that touches openclaw/plugin-sdk/*.
if (data.sdkUrls) {
  installWorkerSdkImportHook(data.sdkUrls);
}

// Buffer early messages received while dynamically importing RegistryHost.
const bufferedMessages: HostMessage[] = [];
let host: RegistryHost | null = null;

function dispatchRpc(activeHost: RegistryHost, method: string, params: unknown): unknown {
  const args = (params ?? {}) as Record<string, unknown>;
  switch (method) {
    case "inspectStatus":
      return activeHost.inspectStatus(args as { defaultAgent?: string });
    case "snapshot":
      return activeHost.snapshot(args as { defaultAgent?: string });
    case "ensureStore":
      return activeHost.ensureStore(
        args.agentId as string,
        args.storeKey as string,
        args.opts as { label?: string } | undefined,
      );
    case "listStores":
      return activeHost.listStores(args as { includeRetired?: boolean });
    case "setGrant":
      return activeHost.setGrant(args as unknown as SetGrantInput);
    case "removeGrant":
      return activeHost.removeGrant(args.sessionKey as string);
    case "listGrants":
      return activeHost.listGrants();
    case "grantFor":
      return activeHost.grantFor(args.sessionKey as string);
    case "beginCutover":
      return activeHost.beginCutover(args as unknown as BeginCutoverInput);
    case "finishCutover":
      return activeHost.finishCutover(
        args.cutoverId as string,
        args.opts as { retireUnused?: boolean } | undefined,
      );
    case "abortCutover":
      activeHost.abortCutover(args.cutoverId as string, args.reason as string | undefined);
      return null;
    default:
      throw new Error(`Unknown registry worker RPC method "${method}".`);
  }
}

function sendMessage(msg: WorkerMessage): void {
  port.postMessage(msg);
}

function handleMessage(activeHost: RegistryHost, msg: HostMessage): void {
  if (msg.type === "shutdown") {
    activeHost.close();
    port.close();
    return;
  }

  if (msg.type === "rpc") {
    try {
      const result = dispatchRpc(activeHost, msg.method, msg.params);
      sendMessage({ type: "rpc-result", id: msg.id, ok: true, result });
    } catch (err) {
      const errorObj = err instanceof Error ? err : new Error(String(err));
      sendMessage({
        type: "rpc-result",
        id: msg.id,
        ok: false,
        error: {
          message: errorObj.message,
          name: errorObj.name,
        },
      });
    }
  }
}

port.on("message", (msg: HostMessage) => {
  if (!host) {
    bufferedMessages.push(msg);
    return;
  }
  handleMessage(host, msg);
});

async function startWorker(): Promise<void> {
  const { RegistryHost: RegistryHostCtor } = await import("./host.js");
  host = new RegistryHostCtor(data.stateDir);
  while (bufferedMessages.length > 0) {
    const queued = bufferedMessages.shift()!;
    handleMessage(host, queued);
  }
  sendMessage({ type: "ready" });
}

startWorker().catch((err) => {
  const errorObj = err instanceof Error ? err : new Error(String(err));
  for (const queued of bufferedMessages) {
    if (queued.type === "rpc") {
      sendMessage({
        type: "rpc-result",
        id: queued.id,
        ok: false,
        error: {
          message: errorObj.message,
          name: errorObj.name,
        },
      });
    }
  }
  bufferedMessages.length = 0;
  throw errorObj;
});
