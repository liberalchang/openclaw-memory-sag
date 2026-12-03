import { parentPort, workerData } from "node:worker_threads";
import { installWorkerSdkImportHook } from "../host-compat/worker.js";
import type { HostMessage, WorkerMessage } from "../stores/protocol.js";
import { RegistryHost, type BeginCutoverInput, type SetGrantInput } from "./host.js";

type RegistryWorkerData = {
  stateDir: string;
  sdkUrls?: Record<string, string>;
};

const data = (workerData ?? {}) as RegistryWorkerData;
if (data.sdkUrls) {
  installWorkerSdkImportHook(data.sdkUrls);
}

if (!parentPort) {
  throw new Error("Registry worker must be launched as a node:worker_threads Worker.");
}

const port = parentPort;
const host = new RegistryHost(data.stateDir);

function dispatchRpc(method: string, params: unknown): unknown {
  const args = (params ?? {}) as Record<string, unknown>;
  switch (method) {
    case "inspectStatus":
      return host.inspectStatus(args as { defaultAgent?: string });
    case "snapshot":
      return host.snapshot(args as { defaultAgent?: string });
    case "ensureStore":
      return host.ensureStore(
        args.agentId as string,
        args.storeKey as string,
        args.opts as { label?: string } | undefined,
      );
    case "listStores":
      return host.listStores(args as { includeRetired?: boolean });
    case "setGrant":
      return host.setGrant(args as unknown as SetGrantInput);
    case "removeGrant":
      return host.removeGrant(args.sessionKey as string);
    case "listGrants":
      return host.listGrants();
    case "grantFor":
      return host.grantFor(args.sessionKey as string);
    case "beginCutover":
      return host.beginCutover(args as unknown as BeginCutoverInput);
    case "finishCutover":
      return host.finishCutover(
        args.cutoverId as string,
        args.opts as { retireUnused?: boolean } | undefined,
      );
    case "abortCutover":
      host.abortCutover(args.cutoverId as string, args.reason as string | undefined);
      return null;
    default:
      throw new Error(`Unknown registry worker RPC method "${method}".`);
  }
}

function sendMessage(msg: WorkerMessage): void {
  port.postMessage(msg);
}

port.on("message", (msg: HostMessage) => {
  if (msg.type === "shutdown") {
    host.close();
    port.close();
    return;
  }

  if (msg.type === "rpc") {
    try {
      const result = dispatchRpc(msg.method, msg.params);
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
});

sendMessage({ type: "ready" });
