import type { ControlUiHost, ControlUiPluginDefinition } from "openclaw/plugin-sdk/control-ui";
import type {
  FeatureClient,
  FeatureClientContract,
  FeatureContractDefinition,
  FeatureInput,
  FeatureOutput,
  FeatureRequestOptions,
} from "openclaw/plugin-sdk/feature-contract";

export type BrowserMessageDictionary = Record<string, unknown>;
export type BrowserMessagesInput =
  | ((locale: string) => BrowserMessageDictionary | undefined)
  | Readonly<Record<string, BrowserMessageDictionary>>;

export type BrowserFeatureRequestOptions = FeatureRequestOptions & {
  sessionKey?: string;
};

export type BrowserFeatureClient<TContract extends FeatureContractDefinition> = Omit<
  FeatureClient<TContract>,
  "invoke" | "subscribe"
> & {
  invoke: <K extends keyof TContract["operations"]>(
    operation: K,
    input: FeatureInput<TContract, K>,
    options?: BrowserFeatureRequestOptions,
  ) => Promise<FeatureOutput<TContract, K>>;
  subscribe: (event: string, listener: (payload: unknown) => void) => () => void;
  on: (event: string, listener: (payload: unknown) => void) => () => void;
};

type HostEnvelope = {
  ok?: boolean;
  result?: unknown;
  data?: unknown;
  error?: unknown;
};

type HostLike = {
  featureClient?: {
    invoke?: (op: string, input: unknown, opts?: BrowserFeatureRequestOptions) => Promise<unknown>;
    subscribe?: (event: string, listener: (payload: unknown) => void) => () => void;
    on?: (event: string, listener: (payload: unknown) => void) => () => void;
  };
  request?: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
  invoke?: (op: string, input: unknown, opts?: BrowserFeatureRequestOptions) => Promise<unknown>;
  call?: (op: string, input: unknown, opts?: BrowserFeatureRequestOptions) => Promise<unknown>;
  onEvent?: (event: string, listener: (payload: unknown) => void) => (() => void) | void;
  subscribe?: (...args: unknown[]) => (() => void) | void;
  addEventListener?: (event: string, listener: (ev: { detail?: unknown }) => void) => void;
  removeEventListener?: (event: string, listener: (ev: { detail?: unknown }) => void) => void;
};

/** Wrap a Control UI plugin definition cleanly without runtime `openclaw/plugin-sdk/*` imports. */
export function defineControlUiPlugin(
  plugin: ControlUiPluginDefinition,
): ControlUiPluginDefinition {
  return plugin;
}

function lookupNestedKey(dict: BrowserMessageDictionary | undefined, key: string): unknown {
  if (!dict) {
    return undefined;
  }
  const parts = key.split(".");
  let current: unknown = dict;
  for (const part of parts) {
    if (!current || typeof current !== "object" || !Object.hasOwn(current, part)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function resolveDictionary(
  messages: BrowserMessagesInput,
  locale: string,
): BrowserMessageDictionary | undefined {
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
export function translateControlUiMessage(
  messages: BrowserMessagesInput,
  locale: string,
  key: string,
  params?: Readonly<Record<string, string>>,
): string {
  const localVal = lookupNestedKey(resolveDictionary(messages, locale), key);
  const resolved =
    typeof localVal === "string"
      ? localVal
      : lookupNestedKey(resolveDictionary(messages, "en"), key);

  if (typeof resolved !== "string") {
    return key;
  }
  if (!params) {
    return resolved;
  }
  return resolved.replace(/\{([A-Za-z0-9_]+)\}/g, (match, name: string) =>
    Object.hasOwn(params, name) && params[name] !== undefined ? params[name]! : match,
  );
}

function unwrapGatewayEnvelope(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || !("ok" in raw)) {
    return raw;
  }
  const envelope = raw as HostEnvelope;
  if (envelope.ok === false) {
    const errVal = envelope.error;
    const msg =
      typeof errVal === "string"
        ? errVal
        : errVal && typeof errVal === "object" && "message" in errVal
          ? String((errVal as { message?: unknown }).message ?? "")
          : "Feature operation failed";
    throw new Error(msg.trim() || "Feature operation failed");
  }
  return "result" in envelope ? envelope.result : envelope.data;
}

function raceWithRequestControls<T>(
  promise: Promise<T>,
  options?: BrowserFeatureRequestOptions,
): Promise<T> {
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

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      signal?.removeEventListener("abort", onAbort);
    };

    const fail = (err: unknown) => {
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

    promise.then(
      (val) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        resolve(val);
      },
      (err) => fail(err),
    );
  });
}

/**
 * Create a browser-safe typed client bridging OpenClaw Gateway RPC (`plugins.sessionAction`),
 * direct `featureClient`, or `host.invoke` / `host.call`, plus live event subscriptions.
 */
export function createFeatureClient<TContract extends FeatureContractDefinition>(
  contract: FeatureClientContract<TContract>,
  host: unknown,
): BrowserFeatureClient<TContract> {
  const h = (host ?? {}) as HostLike;

  const invoke = async <K extends keyof TContract["operations"]>(
    operation: K,
    input: FeatureInput<TContract, K>,
    options?: BrowserFeatureRequestOptions,
  ): Promise<FeatureOutput<TContract, K>> => {
    const opName = String(operation);
    const run = async (): Promise<unknown> => {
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

    return (await raceWithRequestControls(run(), options)) as FeatureOutput<TContract, K>;
  };

  const subscribe = (event: string, listener: (payload: unknown) => void): (() => void) => {
    if (h.featureClient) {
      const subFn = h.featureClient.subscribe ?? h.featureClient.on;
      if (typeof subFn === "function") {
        return subFn.call(h.featureClient, event, listener);
      }
    }

    const disposers: Array<() => void> = [];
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
          const msg = raw as { pluginId?: unknown; event?: unknown; type?: unknown; payload?: unknown };
          if (
            msg.pluginId === contract.pluginId &&
            (msg.event === event || msg.type === event)
          ) {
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
      return typeof u === "function" ? u : () => {};
    }

    if (typeof h.addEventListener === "function") {
      const wrapped = (ev: { detail?: unknown }) => listener(ev.detail);
      const evtKey = `${contract.pluginId}:${event}`;
      h.addEventListener(evtKey, wrapped);
      return () => h.removeEventListener?.(evtKey, wrapped);
    }

    return () => {};
  };

  return {
    invoke,
    subscribe,
    on: subscribe,
  };
}

export type { ControlUiHost, ControlUiPluginDefinition };
