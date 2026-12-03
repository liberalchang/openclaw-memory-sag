import { definePluginEntry } from "./src/shims/plugin-entry.js";
import { PLUGIN_DESCRIPTION, PLUGIN_ID, PLUGIN_NAME, } from "./src/config/defaults.js";
/**
 * OpenClaw memory-sag 插件入口（初始化脚手架，待补充具体功能与契约）。
 */
const memorySagPlugin = definePluginEntry({
    id: PLUGIN_ID,
    name: PLUGIN_NAME,
    description: PLUGIN_DESCRIPTION,
    register(_api) {
        // TODO: 讨论并确定插件能力后在此注册工具 / 钩子 / 提供商。
    },
});
export default memorySagPlugin;
//# sourceMappingURL=index.js.map