import { parentPort, workerData } from "node:worker_threads";
import { installWorkerSdkImportHook } from "../host-compat/worker.js";
import { RegistryHost } from "./host.js";
const data = (workerData ?? {});
if (data.sdkUrls) {
    installWorkerSdkImportHook(data.sdkUrls);
}
if (!parentPort) {
    throw new Error("Registry worker must be launched as a node:worker_threads Worker.");
}
const port = parentPort;
const host = new RegistryHost(data.stateDir);
function dispatchRpc(method, params) {
    const args = (params ?? {});
    switch (method) {
        case "inspectStatus":
            return host.inspectStatus(args);
        case "snapshot":
            return host.snapshot(args);
        case "ensureStore":
            return host.ensureStore(args.agentId, args.storeKey, args.opts);
        case "listStores":
            return host.listStores(args);
        case "setGrant":
            return host.setGrant(args);
        case "removeGrant":
            return host.removeGrant(args.sessionKey);
        case "listGrants":
            return host.listGrants();
        case "grantFor":
            return host.grantFor(args.sessionKey);
        case "beginCutover":
            return host.beginCutover(args);
        case "finishCutover":
            return host.finishCutover(args.cutoverId, args.opts);
        case "abortCutover":
            host.abortCutover(args.cutoverId, args.reason);
            return null;
        default:
            throw new Error(`Unknown registry worker RPC method "${method}".`);
    }
}
function sendMessage(msg) {
    port.postMessage(msg);
}
port.on("message", (msg) => {
    if (msg.type === "shutdown") {
        host.close();
        port.close();
        return;
    }
    if (msg.type === "rpc") {
        try {
            const result = dispatchRpc(msg.method, msg.params);
            sendMessage({ type: "rpc-result", id: msg.id, ok: true, result });
        }
        catch (err) {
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
//# sourceMappingURL=worker.js.map