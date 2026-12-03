import { definePluginEntry } from "./src/shims/plugin-entry.js";
import { PLUGIN_DESCRIPTION, PLUGIN_NAME, SCAFFOLD_PLUGIN_ID, } from "./src/config/defaults.js";
/**
 * OpenClaw memory-sag 插件入口（初始化脚手架，待 Task 7 切换至完整 memory-sag 入口与契约）。
 */
const memorySagPlugin = definePluginEntry({
    id: SCAFFOLD_PLUGIN_ID,
    name: PLUGIN_NAME,
    description: PLUGIN_DESCRIPTION,
    register(_api) {
        // Task 7 registers MemoryCapability, hooks, 20 sag_* tools, and service lifecycle.
    },
});
export default memorySagPlugin;
//# sourceMappingURL=index.js.map