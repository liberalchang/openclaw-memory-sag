import {
  NOOP_RELOAD_PREFIXES,
  PLUGIN_DESCRIPTION,
  PLUGIN_ID,
  PLUGIN_NAME,
} from "./config/defaults.js";
import { PluginConfigSchema } from "./config/schema.js";
import { contract } from "./contract.js";
import {
  buildJsonPluginConfigSchema,
  defineFeaturePlugin,
  definePluginEntry,
  getToolPluginMetadata,
  toolPluginMetadataSymbol,
} from "./host-compat/openclaw-sdk.js";
import { createMemorySagService } from "./service.js";

const featureEntry = defineFeaturePlugin({
  contract,
  name: PLUGIN_NAME,
  description: PLUGIN_DESCRIPTION,
  setup(api, events) {
    return createMemorySagService(api, events).handlers;
  },
});

/**
 * Full OpenClaw `memory-sag` plugin entry declaring `kind: "memory"`,
 * `reload.noopPrefixes`, all 20 `sag_*` tools, 15 Control UI operator actions,
 * `MemoryCapability`, `LearnContribution`, dual `before_prompt_build` hooks,
 * and `apiVersion: 2` service lifecycle.
 */
const memorySagPlugin = definePluginEntry({
  id: PLUGIN_ID,
  name: PLUGIN_NAME,
  description: PLUGIN_DESCRIPTION,
  configSchema: buildJsonPluginConfigSchema(PluginConfigSchema as unknown as Record<string, unknown>),
  reload: {
    turnHandover: true,
    noopPrefixes: NOOP_RELOAD_PREFIXES,
  },
  register(api) {
    featureEntry.register(api);
  },
});

const toolMeta = getToolPluginMetadata(featureEntry);
if (toolMeta) {
  Object.defineProperty(memorySagPlugin, toolPluginMetadataSymbol, {
    value: toolMeta,
    enumerable: false,
    configurable: true,
  });
}

export { contract } from "./contract.js";
export { browserContract, type FullOutputContract } from "./browser-contract.js";
export {
  createMemorySagService,
  type CreateMemorySagServiceOptions,
  type MemorySagService,
} from "./service.js";
export {
  isMemorySagLifecycleError,
  MemorySagLifecycleError,
  type LifecycleSnapshot,
  type MemorySagLifecycleErrorCode,
} from "./lifecycle.js";
export default memorySagPlugin;
