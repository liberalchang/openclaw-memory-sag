import { parentPort, workerData } from "node:worker_threads";
import { installWorkerSdkImportHook } from "../host-compat/worker.js";
if (!parentPort) {
    throw new Error("Registry worker must be launched as a node:worker_threads Worker.");
}
const port = parentPort;
const data = (workerData ?? {});
// Install forwarded OpenClaw SDK import hooks BEFORE importing any module that touches openclaw/plugin-sdk/*.
if (data.sdkUrls) {
    installWorkerSdkImportHook(data.sdkUrls);
}
// Buffer early messages received while dynamically importing RegistryHost.
const bufferedMessages = [];
let host = null;
function dispatchRpc(activeHost, method, params) {
    const args = (params ?? {});
    switch (method) {
        case "inspectStatus":
            return activeHost.inspectStatus(args);
        case "snapshot":
            return activeHost.snapshot(args);
        case "ensureStore":
            return activeHost.ensureStore(args.agentId, args.storeKey, args.opts);
        case "listStores":
            return activeHost.listStores(args);
        case "setGrant":
            return activeHost.setGrant(args);
        case "removeGrant":
            return activeHost.removeGrant(args.sessionKey);
        case "listGrants":
            return activeHost.listGrants();
        case "grantFor":
            return activeHost.grantFor(args.sessionKey);
        case "beginCutover":
            return activeHost.beginCutover(args);
        case "finishCutover":
            return activeHost.finishCutover(args.cutoverId, args.opts);
        case "abortCutover":
            activeHost.abortCutover(args.cutoverId, args.reason);
            return null;
        default:
            throw new Error(`Unknown registry worker RPC method "${method}".`);
    }
}
function sendMessage(msg) {
    port.postMessage(msg);
}
function handleMessage(activeHost, msg) {
    if (msg.type === "shutdown") {
        activeHost.close();
        port.close();
        return;
    }
    if (msg.type === "rpc") {
        try {
            const result = dispatchRpc(activeHost, msg.method, msg.params);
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
}
port.on("message", (msg) => {
    if (!host) {
        bufferedMessages.push(msg);
        return;
    }
    handleMessage(host, msg);
});
async function startWorker() {
    const { RegistryHost: RegistryHostCtor } = await import("./host.js");
    host = new RegistryHostCtor(data.stateDir);
    while (bufferedMessages.length > 0) {
        const queued = bufferedMessages.shift();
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
//# sourceMappingURL=worker.js.map