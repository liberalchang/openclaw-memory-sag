# 抄写员串行保护与关联探索标签修复（v0.2.4）

- 日期：2026-12-05
- 分支：`fix/scribe-guard-and-ui`
- 插件：`openclaw-memory-sag`（0.2.3 → 0.2.4）
- 目标宿主：OpenClaw `>=2026.12.1`

## 1. 并发启动抄写员导致网关崩溃循环

### 根因

Scribes 页面的两个动作都会立即向 Gateway 派发 agent 回合：

- `startScribe` 的一次性抄写员直接 `chat.send`；
- 持续运行抄写员先 `cron.add`/`cron.update`，再 `cron.run`。

动作层没有任何跨抄写员的互斥或排队。用户同时启动三个抄写员时，三个 `chat.send` / `cron.run`
几乎同时到达 Gateway，Gateway 同时拉起三个 agent 回合，短时间内占用大量内存，触发交换分区打满并
使网关进入崩溃循环。旧实现也没有一份本地的“排队中/已跳过”运行历史。

### 修改

1. **新增 `src/scribes/scheduler.ts`**
   - 模块级单例调度器，同一时刻只允许一个 scribe 运行。
   - 运行中再次提交请求时进入 FIFO 队列，并在历史条目里记录
     `reason: "another scribe is running: <id>"`；前一个运行结束后自动启动队首。
   - 队列上限 4（`SCRIBE_QUEUE_LIMIT`），超出抛出 `ScribeQueueFullError`，动作层转换为明确的
     “队列已满”错误，不再静默丢弃。
   - 同一抄写员已在运行或排队时，重复请求标记为 `skipped`（`same-scribe-running` /
     `same-scribe-queued`），避免用户连点造成重复回合。
   - 启动 grace：模块/插件启动后 90 秒（`SCRIBE_STARTUP_GRACE_MS`）内，`automatic` 请求直接记为
     `skipped`（`startup-grace`）；`manual`（立即运行）不受 grace 限制，但仍走同一队列。
   - 每次请求都有 `queued | running | succeeded | failed | skipped` 状态、时间戳与原因。
2. **动作层接入调度器（`src/scribes/actions.ts`）**
   - `startScribe` 的一次性发送、持续抄写员的首次运行，以及 `runScribeNow` 都通过
     `submitScribeRun` 派发；`startScribe` 的首次运行按 `automatic` 处理，立即运行按 `manual`
     处理。
   - 派发与完成分开：任务在 Gateway 接受请求时调用 `dispatched()`（调用方据此返回“已开始/已排队”
     并保留原有拒绝错误），随后继续等待该回合真正结束，才释放互斥槽位：
     - 一次性回合：`chat.send` 返回的 `runId` + `agent.wait`；
     - 定时运行：`cron.run` 返回的 `runId` + `cron.runs` 轮询；
     - `already-running`：轮询 `cron.list` 直到该任务不再带有 `state.runningAtMs`。
   - 最长等待 65 分钟（宿主对 agent 回合的上限为 60 分钟）；宿主无法报告完成时释放槽位，避免队列
     永久卡死。
3. **运行历史与 UI**
   - Scribes 卡片显示 `Running` / `Queued` 徽标。
   - 选中抄写员的 Recent runs 顶部加入本地调度历史：运行中、排队中（含“排在谁之后”）、已跳过
     （含原因）和派发失败。
   - 启动/立即运行后的提示会区分“已开始 / 已排队 / 已跳过”，不再一律显示“已启动”。

### 验证

- `tests/scribes-scheduler.test.ts`：并发提交只启动第一个、第二个排队并在第一个结束后自动启动；
  队列满报错；grace 内 automatic 跳过而 manual 运行；重复请求跳过；失败后队列继续排空。
- `tests/scribes-actions.test.ts`：同时 `startScribe` 两个抄写员时，第二个不调用 Gateway，待第一个
  结束后才派发。
- `tests/scribes-view.test.ts`：卡片与运行历史显示 Running / Queued。

## 2. 从 Memory 学习提示 knowledge_* 工具未注册

### 根因

打包在插件里的 memory / conversations 抄写员提示词仍然引用 Knowledge 插件（OpenClaw 内置）的
skill 与工具：`knowledge-ingest`、`knowledge_status`、`knowledge_memory_import_progress`、
`knowledge_plan_conversations`、`knowledge_finish_conversation` 等。当 memory-sag 占用记忆槽位后，
Knowledge 插件被门禁禁用，这些 skill 与 `knowledge_*` 工具都不存在，运行因此失败。

### 修改

1. **自包含提示词（`src/scribes/catalog.ts`）**
   - `conversations` 与 `memory` 改为只使用本插件工具：
     - 访问检查：`sag_status`；
     - 写前查重：`sag_search`（需要完整记录时用 `sag_records`）；
     - 写入：`sag_remember`；成组发布用 `sag_publish_batch`。
   - memory 只读 Settings 指定的文件：`MEMORY.md`、`memory/YYYY-MM-DD.md`（仅当选择 Dreaming
     diary 时加入 `DREAMS.md`），明确不得读写其他文件、不得改动源文件。
   - conversations 只读 Settings 指定的范围与时间窗，通过 `transcripts` 工具列出并读取会话，不得
     越界或改动会话。
   - 两者都要求：读到 0 个文件/0 个会话或 0 条可留存内容时如实报告 0，不得编造。
   - 自包含抄写员不再拼接 “The knowledge-ingest skill does the work”；memory 的展示文案改为
     “保存到本插件的记忆存储”，不再提 Knowledge 插件。
2. **其余抄写员的快速失败限定**
   - `claim-consolidation`、`granola`、`mail`、`slack` 仍保留原有 Knowledge skill 工作流，但在提示
     词开头加入限定：若所需 skill 或工具不存在，不得调用不存在的工具、不得循环重试，立即以
     `Scribe status: failed — missing plugin: Knowledge (<skill> unavailable)` 结束并报告缺失项。
3. **运行说明版本兼容**
   - `RUN_WORDINGS` 追加一条当前措辞，旧的运行说明仍能被识别为 `outdated` 并被页面升级。
   - `checkRunMessage` 在比较时会额外去掉当前的 missing-skill 限定段落，因此旧版本生成的无该段落
     的运行说明仍被正确识别。
   - 更新 `tests/scribes-state.test.ts` 中生成消息摘要。

### 验证

- `tests/scribes-state.test.ts`：
  - memory / conversations 的 once 与 ongoing 提示词均不含 `knowledge_` 前缀工具、不含外部 skill
    名，包含 `sag_search` / `sag_records` / `sag_remember` / `sag_publish_batch`；
  - memory 提示词只点名允许的文件并包含“不得编造”；conversations 点名 `transcripts` 与时间范围；
  - 其余四个抄写员均包含 missing-plugin 快速失败限定。

## 3. 关联探索暗色主题标签不可见

### 根因

上一版通过向上查找最近的非透明 `background-color` 并按亮度选择深/浅标签。暗色面板是半透明叠加，
取到的是 `rgba(255, 255, 255, 0.03)` 这类接近白色但实际叠在暗色上的值；亮度启发式误判为亮底，继续
使用深色文字，标签在暗色画布上不可见。

### 修改

- `resolveGraphLabelColor` 优先读取 `getComputedStyle(canvas).color`（Canvas 会继承 CSS 文字色），
  直接将该主题感知颜色用于节点标签与选中态描边。
- 只有取不到可解析的 `rgb()/rgba()`（或 alpha 接近 0）时，才回退到原来的背景亮度启发式。
- 颜色仍然只在挂载与 `resize` 时计算，绘制路径不重复读取样式。

### 验证

- `tests/graph-label-contrast.test.ts` 扩展为：
  - 继承文字色优先于半透明亮背景，暗色面板返回浅色文字；
  - 透明/不可解析的 computed color 回退到亮度启发式；
  - 原有深/浅背景启发式用例保留。

## 4. 宿主层兜底：定时触发的 idleOnly

### 缺口

插件队列只覆盖 `actions.ts` 的启动/立即运行路径。ongoing scribe 的 automation 到点后由宿主直接
拉起 agent 回合，不经过插件代码，因此“手动运行 + 定时到点”仍可能同时运行两个抄写员。

### 修改

- `declareScribe` 新建 automation 时默认写入 `idleOnly: true`，使用主机的 “idle only” 语义：
  Gateway 有活动运行时跳过本次定时触发。
- 若用户已明确把该 automation 的 `idleOnly` 设为 `false`，编辑时不再写入该字段（保持 false），
  替换 automation 时通过保存的选项把 `false` 带到新 automation；只有缺失或为 `true` 时才写入
  默认值 `true`。
- 启动 scribe 时的“立即运行一次”仍只经过现有插件队列，不额外增加插件侧 idle 判断，避免双重限制
  导致首次运行永远无法派发。

### 未覆盖情形

- 两个不同 agent 的 scribe 同时到点时，宿主的 idleOnly 判断与插件队列都不共享同一把锁，仍可能并发；
  插件队列是 Control UI 模块级状态，而宿主定时器不受其约束。
- 宿主版本若不支持/忽略 `idleOnly`，该兜底不生效；本次未做真机定时触发验证。
- 其他路径（例如宿主 CLI 直接 `cron run --force`、其他客户端或另一标签页）绕过本插件队列时，
  idleOnly 是唯一的宿主层保护，且其“活动运行”范围由宿主定义。

### 验证

- `tests/scribes-actions.test.ts`：
  - 新建 automation 的 `cron.add` 参数包含 `idleOnly: true`；
  - 已存在 `idleOnly: false` 的 automation 被编辑时，`cron.update` 不写回 `idleOnly`；
  - 替换该 automation 时，新 `cron.add` 仍携带 `idleOnly: false`。

## 命令与结果

| 命令 | 结果 |
| --- | --- |
| `npx tsc --noEmit` | 通过 |
| `npx tsc -p tsconfig.ui.json --noEmit` | 通过 |
| `TMPDIR=/tmp npx vitest run` | 38 个测试文件、433 个测试全部通过 |
| `npm run build` | 通过（tsc + Control UI bundle 重新生成） |

## 未覆盖风险

- 调度器是 **Control UI 模块级**状态：同一浏览器标签页内有效；多个标签页或多个 Control UI 客户端
  各自拥有独立队列。Gateway 定时器直接触发的 cron 运行不经过本插件队列，仍可能与手动运行重叠。
- 完成检测依赖宿主返回 `runId` 以及 `agent.wait` / `cron.runs` 的可用性。旧宿主不返回 `runId` 或
  拒绝这些方法时，槽位在派发成功后即释放，互斥窗口会缩短。
- `transcripts` 工具在目标宿主的会话范围语义未做真机端到端验证；本机安装的 OpenClaw 版本将其描述
  为会议转录工具，提示词按需求使用该工具名。
- 未启动/重启网关，未做真实三抄写员并发压测；上述验证均为单元测试与构建级验证。
