# memory-sag 加载失败整改记录（v0.2.1）

- 日期：2026-12-04
- 分支：`fix/memory-sag-require-load`
- 报告来源：`memory-sag加载失败整改报告.md`（真机 OpenClaw 2026.12.1）

## 根因

`src/host-compat/openclaw-sdk.ts` 在模块顶层使用 `await Promise.all([...])` 动态导入六个可选的宿主 SDK。编译后该顶层 `await` 进入 `dist/index.js` 的静态 ESM 依赖图。

OpenClaw 宿主通过 `require()` 加载插件入口；Node 对含顶层 `await` 的 ESM 图直接抛出：

```text
ERR_REQUIRE_ASYNC_MODULE: require() cannot be used on an ESM graph with top-level await.
```

失败发生在模块求值阶段，早于插件配置与任何兜底逻辑，因此不是记忆槽或本机配置问题。

## 修改

- 删除 `tryImportSdk` 与顶层 `await Promise.all`。
- 六个宿主 SDK 绑定改为 **`createRequire` 同步可选加载**；加载失败时为 `undefined`：
  - `plugin-entry`
  - `feature-plugin`
  - `feature-contract`
  - `tool-plugin`
  - `resource-profile`
  - `routing`
- 所有导出 helper 优先委托宿主 SDK；不可用时使用文件内已有的内置实现（`definePluginEntry` 透传、`defineFeaturePlugin` 自建入口与工具/会话动作注册、`normalizeAgentId` 本地规范化等）。
- 无其他行为变更；工具数仍为 39。

## 约束

- 禁止在 `dist/index.js` 静态依赖图保留顶层 `await`。
- 后续如需接入宿主 SDK：只能同步加载，或把接入移到插件 `register()` 之后的异步阶段。
- 函数内部的 `await import("jieba-wasm")` 不受影响（不阻塞模块求值）。

## 验收

在插件目录执行：

```bash
npm run build
node -e 'require("./dist/index.js"); console.log("require ok")'
node --input-type=module -e 'import("./dist/index.js").then(() => console.log("import ok"))'
npm run typecheck
npm test
```

要求：

- `require` 与 `import` 均成功，且不出现 `ERR_REQUIRE_ASYNC_MODULE`。
- `dist/index.js` 与 `dist/src/**` 无顶层 `await`。
- typecheck、build、全量测试通过。

## 版本

`0.2.0` 在真机加载失败，不再作为测试包；整改后版本为 **`0.2.1`**，重新打包交付。
