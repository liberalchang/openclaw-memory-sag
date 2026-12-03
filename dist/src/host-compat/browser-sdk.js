/** Wrap a Control UI plugin definition cleanly without runtime `openclaw/plugin-sdk/*` imports. */
export function defineControlUiPlugin(plugin) {
    return plugin;
}
function lookupNestedKey(dict, key) {
    if (!dict) {
        return undefined;
    }
    const parts = key.split(".");
    let current = dict;
    for (const part of parts) {
        if (!current || typeof current !== "object" || !Object.hasOwn(current, part)) {
            return undefined;
        }
        current = current[part];
    }
    return current;
}
function resolveDictionary(messages, locale) {
    if (typeof messages === "function") {
        return messages(locale);
    }
    if (Object.hasOwn(messages, locale)) {
        return messages[locale];
    }
    const lower = locale.toLowerCase();
    if (lower.startsWith("zh") && Object.hasOwn(messages, "zh-CN")) {
        return messages["zh-CN"];
    }
    const short = lower.split(/[-_]/)[0];
    if (short && Object.hasOwn(messages, short)) {
        return messages[short];
    }
    return undefined;
}
/**
 * Synchronous Control UI message lookup with `"en"` fallback, preserved empty strings,
 * and `{name}` placeholder interpolation.
 */
export function translateControlUiMessage(messages, locale, key, params) {
    const localVal = lookupNestedKey(resolveDictionary(messages, locale), key);
    const resolved = typeof localVal === "string"
        ? localVal
        : lookupNestedKey(resolveDictionary(messages, "en"), key);
    if (typeof resolved !== "string") {
        return key;
    }
    if (!params) {
        return resolved;
    }
    return resolved.replace(/\{([A-Za-z0-9_]+)\}/g, (match, name) => Object.hasOwn(params, name) && params[name] !== undefined ? params[name] : match);
}
function unwrapGatewayEnvelope(raw) {
    if (!raw || typeof raw !== "object" || !("ok" in raw)) {
        return raw;
    }
    const envelope = raw;
    if (envelope.ok === false) {
        const errVal = envelope.error;
        const msg = typeof errVal === "string"
            ? errVal
            : errVal && typeof errVal === "object" && "message" in errVal
                ? String(errVal.message ?? "")
                : "Feature operation failed";
        throw new Error(msg.trim() || "Feature operation failed");
    }
    return "result" in envelope ? envelope.result : envelope.data;
}
function raceWithRequestControls(promise, options) {
    const signal = options?.signal;
    if (signal?.aborted) {
        const err = new Error("Request aborted");
        err.name = "AbortError";
        return Promise.reject(err);
    }
    const timeoutMs = options?.timeoutMs;
    if (!signal && !(timeoutMs && timeoutMs > 0)) {
        return promise;
    }
    return new Promise((resolve, reject) => {
        let settled = false;
        let timer;
        const cleanup = () => {
            if (timer !== undefined) {
                clearTimeout(timer);
                timer = undefined;
            }
            signal?.removeEventListener("abort", onAbort);
        };
        const fail = (err) => {
            if (settled) {
                return;
            }
            settled = true;
            cleanup();
            reject(err);
        };
        const onAbort = () => {
            const err = new Error("Request aborted");
            err.name = "AbortError";
            fail(err);
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        if (timeoutMs && timeoutMs > 0) {
            timer = setTimeout(() => {
                fail(new Error(`Feature operation timed out after ${timeoutMs}ms`));
            }, timeoutMs);
        }
        promise.then((val) => {
            if (settled) {
                return;
            }
            settled = true;
            cleanup();
            resolve(val);
        }, (err) => fail(err));
    });
}
/**
 * Create a browser-safe typed client bridging OpenClaw Gateway RPC (`plugins.sessionAction`),
 * direct `featureClient`, or `host.invoke` / `host.call`, plus live event subscriptions.
 */
export function createFeatureClient(contract, host) {
    const h = (host ?? {});
    const invoke = async (operation, input, options) => {
        const opName = String(operation);
        const run = async () => {
            if (h.featureClient && typeof h.featureClient.invoke === "function") {
                return h.featureClient.invoke(opName, input, options);
            }
            if (typeof h.request === "function") {
                const raw = await h.request("plugins.sessionAction", {
                    pluginId: contract.pluginId,
                    actionId: opName,
                    payload: input ?? {},
                    ...(options?.sessionKey ? { sessionKey: options.sessionKey } : {}),
                });
                return unwrapGatewayEnvelope(raw);
            }
            if (typeof h.invoke === "function") {
                return unwrapGatewayEnvelope(await h.invoke(opName, input, options));
            }
            if (typeof h.call === "function") {
                return unwrapGatewayEnvelope(await h.call(opName, input, options));
            }
            throw new Error(`Control UI host does not provide an operation transport for "${opName}".`);
        };
        return (await raceWithRequestControls(run(), options));
    };
    const subscribe = (event, listener) => {
        if (h.featureClient) {
            const subFn = h.featureClient.subscribe ?? h.featureClient.on;
            if (typeof subFn === "function") {
                return subFn.call(h.featureClient, event, listener);
            }
        }
        const disposers = [];
        if (typeof h.onEvent === "function") {
            const u1 = h.onEvent(event, (payload) => listener(payload));
            if (typeof u1 === "function") {
                disposers.push(u1);
            }
            if (event !== "plugins.sessionEvent") {
                const u2 = h.onEvent("plugins.sessionEvent", (raw) => {
                    if (!raw || typeof raw !== "object") {
                        return;
                    }
                    const msg = raw;
                    if (msg.pluginId === contract.pluginId &&
                        (msg.event === event || msg.type === event)) {
                        listener(msg.payload ?? msg);
                    }
                });
                if (typeof u2 === "function") {
                    disposers.push(u2);
                }
            }
            return () => {
                for (const fn of disposers) {
                    fn();
                }
            };
        }
        if (typeof h.subscribe === "function" && h.subscribe.length >= 2) {
            const u = h.subscribe(event, listener);
            return typeof u === "function" ? u : () => { };
        }
        if (typeof h.addEventListener === "function") {
            const wrapped = (ev) => listener(ev.detail);
            const evtKey = `${contract.pluginId}:${event}`;
            h.addEventListener(evtKey, wrapped);
            return () => h.removeEventListener?.(evtKey, wrapped);
        }
        return () => { };
    };
    return {
        invoke,
        subscribe,
        on: subscribe,
    };
}
//# sourceMappingURL=browser-sdk.js.map