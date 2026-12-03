import type { ControlUiHost, ControlUiPluginDefinition } from "openclaw/plugin-sdk/control-ui";
import type { FeatureClient, FeatureClientContract, FeatureContractDefinition, FeatureInput, FeatureOutput, FeatureRequestOptions } from "openclaw/plugin-sdk/feature-contract";
export type BrowserMessageDictionary = Record<string, unknown>;
export type BrowserMessagesInput = ((locale: string) => BrowserMessageDictionary | undefined) | Readonly<Record<string, BrowserMessageDictionary>>;
export type BrowserFeatureRequestOptions = FeatureRequestOptions & {
    sessionKey?: string;
};
export type BrowserFeatureClient<TContract extends FeatureContractDefinition> = Omit<FeatureClient<TContract>, "invoke" | "subscribe"> & {
    invoke: <K extends keyof TContract["operations"]>(operation: K, input: FeatureInput<TContract, K>, options?: BrowserFeatureRequestOptions) => Promise<FeatureOutput<TContract, K>>;
    subscribe: (event: string, listener: (payload: unknown) => void) => () => void;
    on: (event: string, listener: (payload: unknown) => void) => () => void;
};
/** Wrap a Control UI plugin definition cleanly without runtime `openclaw/plugin-sdk/*` imports. */
export declare function defineControlUiPlugin(plugin: ControlUiPluginDefinition): ControlUiPluginDefinition;
/**
 * Synchronous Control UI message lookup with `"en"` fallback, preserved empty strings,
 * and `{name}` placeholder interpolation.
 */
export declare function translateControlUiMessage(messages: BrowserMessagesInput, locale: string, key: string, params?: Readonly<Record<string, string>>): string;
/**
 * Create a browser-safe typed client bridging OpenClaw Gateway RPC (`plugins.sessionAction`),
 * direct `featureClient`, or `host.invoke` / `host.call`, plus live event subscriptions.
 */
export declare function createFeatureClient<TContract extends FeatureContractDefinition>(contract: FeatureClientContract<TContract>, host: unknown): BrowserFeatureClient<TContract>;
export type { ControlUiHost, ControlUiPluginDefinition };
//# sourceMappingURL=browser-sdk.d.ts.map