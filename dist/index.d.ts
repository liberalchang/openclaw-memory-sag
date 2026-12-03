/**
 * OpenClaw memory-sag 插件入口（初始化脚手架，待 Task 7 切换至完整 memory-sag 入口与契约）。
 */
declare const memorySagPlugin: {
    id: string;
    name: string;
    description: string;
    register(_api: import("./src/types.js").PluginApi): void;
};
export default memorySagPlugin;
//# sourceMappingURL=index.d.ts.map