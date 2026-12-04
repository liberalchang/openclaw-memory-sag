# 启动期 `changed` 事件竞态修复（v0.2.3）

- 日期：2026-12-04
- 事故报告：`~/.openclaw/logs/memory-sag-crash-report-2026-12-04.md`
- 修复版本：`0.2.2` → `0.2.3`
- 影响范围：仅事件转发路径；未改工具 API、配置 schema、记录格式，未触碰 dreaming / Control UI

## 根因

`defineFeaturePlugin`（OpenClaw 宿主）在插件 `register()` 期间创建一个
`${pluginId}:feature-events` Gateway 服务；只有该服务 `start()` 执行后，插件的
`events.emit()` 才可用。此前调用会抛出：

```text
Feature event emitter is unavailable until its Gateway service starts
```

memory-sag 在 `setup()`（即 `register()` 期间）就订阅了 `stores.onChanged`。
storage / library worker 的 `message` 回调在网关启动阶段（`sidecars.*`）上报
变更时，链路为：

```text
Worker message -> WorkerRpcTransport listener -> Stores.emitChanged
  -> service.ts stores.onChanged 回调 -> events.emit("changed")  // 抛错
```

该回调运行在 worker `message` 事件处理器内，异常没有任何捕获，成为
`uncaught_exception`，网关进程退出；launchd 再次拉起后重复同一竞态，形成崩溃循环
（2026-12-04 共 19 次）。

## 修改

### 1. 就绪门控与有界队列（`src/service.ts`）

- 新增服务级状态：`eventsReady`、`eventsDisposed`、`emittedChangeEvents`、
  `droppedChangeEvents`、`queuedChangeEvents`。
- `stores.onChanged` 回调不再直接调用 `events.emit`，改为 `deliverChangeEvent()`：
  - 服务 `start()` 完成前：写入 FIFO 队列（上限 **64**）；溢出时丢弃最旧一条并累加
    `dropped`（变更通知是提示性的，消费者可通过 operator 读接口恢复当前状态）。
  - 服务 `start()` 完成后：直接 emit。
  - 任何 emit 失败：只 `logger.warn`，累加 `dropped`，绝不向上抛出。
- `start()` 在 `maintenance.start()` 之后置为 ready，并按入队顺序 flush；flush 失败
  聚合为一条 warn（含失败条数与首个错误）。
- `dispose()` 先关闭转发并清空队列（计入 `dropped`），避免关机阶段对已停止的
  feature-events 服务 emit。
- 新增只读诊断 `getChangeEventStats()`，返回
  `{ ready, queued, emitted, dropped }`（回归测试使用，不影响工具/配置 API）。

### 2. emit 调用点全部容错

- 插件内唯一的 `events.emit("changed")` 调用点已收敛到 `deliverChangeEvent` /
  `flushQueuedChangeEvents`，两处均有 `try/catch`，失败只 warn。
- 回调内的事件载荷组装也整体包在 `try/catch` 中（防御异常 payload getter）。

### 3. 源头加固（`src/stores/stores.ts`、`src/storage/rpc.ts`）

- `Stores.emitChanged` 对每个 listener 单独 `try/catch`：任一订阅者抛错不会影响
  其他订阅者，也不会冒泡回 worker `message` 处理器；新增可选
  `onChangeListenerError` 诊断回调，由 service 接线到 `logger.warn` + 丢弃计数。
- `WorkerRpcTransport` 的 worker `message` 分发对每个 change listener 加
  `try/catch`，保证 RPC 传输层不会因订阅者异常杀死进程。
- 初始化顺序检查结论：`attachLibraryClient` 在构造期只注册回调，不会启动 worker，
  本身不是触发源；worker 在首次 RPC 时惰性启动，其变更帧可能在任意阶段到达。
  因此保留“先订阅、按就绪状态排队/丢弃”的设计，而不是把订阅推迟到 `start()`
  （推迟会丢失启动期变更且破坏不调用 `start()` 的直接服务用法）。

## 就绪判定

1. 宿主 `defineFeaturePlugin` 在调用 `definition.setup()` **之前**注册
   `${pluginId}:feature-events` 服务；memory-sag 的 `memory-sag:live-state` 服务在
   `setup()` 内注册。
2. 宿主按 `registry.services` 的注册顺序串行 `start()`（见
   `openclaw/dist/services-*.mjs` 的 `startPreparedPluginServices`），因此
   feature-events 先于 live-state 启动。
3. 以 `memory-sag:live-state` 的 `start()` 完成作为 ready 点，flush 队列。

该判定不依赖定时器或重试；即使宿主未来改变启动顺序，flush 时的 emit 仍被
`try/catch` 兜底（warn + 丢弃计数），不会再产生 uncaught exception。

## 验证

```bash
npx tsc --noEmit
TMPDIR=/tmp npx vitest run
npm run build
```

结果（2026-12-04）：

- `tsc --noEmit`：通过，无输出。
- 全量测试：**37 个测试文件 / 418 个用例全部通过**（修复前 413 个，新增 5 个
  启动竞态回归用例）。
- `npm run build`：通过（tsc + Control UI bundle）。
- 新增 `tests/startup-emit-race.test.ts` 覆盖：
  1. 服务未就绪时模拟 library worker 变更：不抛异常、不入 emit、`queued=1`；
     `start()` 后按序 flush、`emitted=1`。
  2. 宿主 emitter 始终抛 `Feature event emitter is unavailable...`：就绪前后触发
     变更均不抛异常，分别得到 flush 失败与运行期失败的 warn 及 `dropped` 计数。
  3. 连续 70 次启动期变更：队列上限 64、`dropped=6`，flush 后保留最新 64 条。
  4. 抛错的 change listener 被隔离，后续 listener 仍被调用并记录 warn。
  5. 未就绪即销毁：队列事件计入 `dropped`，不产生 emit。

## 未覆盖的风险

- 未在真实网关上做 ≥10 次冷启动验证（按约束未部署到 `~/.openclaw/extensions`、
  未重启网关）。上线后建议按事故报告第 6 节执行冷启动与 stability 包检查。
- 就绪判定依赖宿主“按注册顺序串行启动服务”的实现细节；若上游改变顺序，事件会被
  安全丢弃并计数，不会崩溃，但 Control UI 可能错过启动期刷新（界面首次加载仍会
  主动拉取快照）。
- 启动期队列上限为 64，极端情况下更早的变更通知会被丢弃（仅计数，不阻塞）。
- 建议上游将插件事件 emit 异常降级为记录/隔离插件，而不是杀死网关进程，并提供
  显式的 gateway-ready 生命周期回调。
