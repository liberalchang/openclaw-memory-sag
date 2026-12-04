# sag_records 契约兜底、Memory 持续同步与保存计数兜底（v0.2.7）

- 日期：2026-12-05
- 分支：`fix/memory-scribe-ongoing`（从 `main` 942ead4 切出）
- 插件：`openclaw-memory-sag`（0.2.6 → 0.2.7）
- 目标宿主：OpenClaw `>=2026.12.1`

## 1. `sag_records` 输出违反自身 schema

### 根因

实际调用 `sag_records(kind:"claim", limit:200)` 时宿主拒绝：

```
Feature output does not match its schema: records.0.recordedAt: must have required property 'recordedAt' ...
```

`src/service.ts` 的 `records` / `records_detail` 两个投影直接读取
`r.metadata.recorded_at`。老记录或迁移记录没有该字段时得到 `undefined`，而契约
（`src/contract.ts`）把 `recordedAt` 定义为必填 `Type.String()`。

### 修改

- 新增 `recordOutputFields()`（`src/service.ts`），两个输出共用同一套必填字段兜底：
  - `updatedAt`：`updated_at` → `recorded_at` → `created_at` → `""`
  - `recordedAt`：`recorded_at` → `created_at` → `updated_at` → `""`（最后回退到上面的
    `updatedAt`，保证始终为字符串）
  - `id` / `title` / `path` / `lifecycle` / `hash` / `type`：非字符串时回退 `""`
  - `kind`：只接受 `page | claim | relationship`，其它值回退 `"page"`
  - `revision`：只接受整数，否则回退 `0`
  - `aliases` / `tags`：非数组回退 `[]`，数组内非字符串元素丢弃
  - `claimKind` / `assertionOrigin` / `occurredAt` / `dueAt`：只有非空字符串才输出
  - `supersededBy` / `mergedInto` / `mergedFrom`：沿用 `recordLifecycleFields()` 的校验
- 契约本身不放宽：`recordedAt`/`updatedAt` 仍是必填 `Type.String()`。
- `records` 的 `excerpt` 与 `records_detail` 的 `body` 也先确认 `body` 是字符串。

### 测试

`tests/records-summary.test.ts` 新增三组用例，全部用 `Check(contract.operations.*.output, …)`
校验：

- metadata 只有 `created_at` 的记录；
- metadata 完全没有时间字段的记录；
- 所有必填字段都被破坏（`id/title/path/hash` 非字符串、`revision=1.5`、`kind` 未知、
  `aliases/tags` 畸形等）的记录。

## 2. Memory 抄写员只能手动、一次性

### 根因

`SCRIBES` 里 memory 的 `modes` 为 `["once"]`，是沿用 Knowledge 插件的一次性迁移语义。
memory-sag 的 `MEMORY.md` 与 `memory/*.md` 每天变化，一次性导入第二天即过期。

### 修改

- `modes` 改为 `["once", "ongoing"]`。
- 新增 `MEMORY_SCHEDULE = "15 4 * * *"`（每天 04:15），晚于 conversations 的 04:00，
  避免同一分钟起两个回合；插件的队列与宿主的 `idleOnly` 仍照常兜底。
- `defaultOptions("memory")` 增加 `schedule: MEMORY_SCHEDULE`；`SCHEDULE_WORDS` /
  `SCHEDULE_CHOICES` 同步注册。
- 文案改为持续同步语义：
  - `PURPOSE.memory`：强调“每次运行重新读取并只保存尚未存在的内容，增量同步、重复运行幂等”；
  - `WORK.memory`：明确每次保存前 `sag_search` 查重、命中则跳过（需要全文时用
    `sag_records`）、报告 saved/skipped 数量、只读 Settings 指定的文件；
  - ongoing 的 Settings 增加一行 “Each scheduled run re-reads these files and syncs only
    items that are not already stored; repeat runs are idempotent.”；
  - Control UI 标题：英文 `Keep Memory in sync`，中文 `持续同步记忆`。catalog 内的
    `title` 保持不变，因为它是会话显示名 `Scribe · Learn from Memory` 的查找键，改名会让
    已有 memory 会话失配。
- `skills/sag-ingest/references/learning.md` 的 “Learn from Memory” 一节改为 5 步，明确：
  只读 Settings 指定的文件；逐条先 `sag_search` 查重，命中用 `sag_records` 读取并跳过；
  只保存新内容；重复运行不再新增；最后报告 saved/skipped 数量。

### 测试

`tests/scribes-state.test.ts`：

- `modes` 为 `["once", "ongoing"]`；
- 默认选项包含 `schedule: MEMORY_SCHEDULE`，值为 `15 4 * * *`；
- `SCHEDULE_CHOICES.memory` 与 `scheduleWords` 返回值；
- ongoing 提示词包含 `sag_search`、`idempotent`、"saved … skipped" 与增量同步行；
- once 提示词同样包含查重/幂等约束；
- 生成的 ongoing 消息可被 `checkRunMessage` 读回为 `current`。

## 3. UI 显示“无法确认已保存的内容”

### 结论：原计数路径并不存在

`ScribeSnapshot.savedRecords` 在 0.2.6 生产代码中从未被赋值：`loadScribes()` 对所有
`done`/`on` 结果无条件设置 `savedRecordsUnavailable = true`，所以 `resultSummary()` 一直
回退到 `savesUnknown`。修好问题 1 并不会让一条不存在的路径“恢复”。

### 修改：活动行精确计数 + 运行前后记录总数兜底

- 主路径（精确）：`src/scribes/saved-records.ts`
  - 通过既有 `plugins.sessionAction` RPC 调用 `session_activity` 操作，按本次运行的
    `sessionKey` 和时间窗读取活动行；
  - 统计真正新建的记录：`remember` 的 `savedRecordIds`（旧行回退 `recordIds`）、
    `savePage`、`publishBatch` 的 `ids`、`createRelationship`；
  - `finishConversation` 的旧活动行没有记录 ID，视为不完整，不报 0，而是走兜底；
  - `stored.host` 的 `remember` 活动明细新增内部字段 `savedRecordIds`（排除
    `duplicateOf`），使重跑时“已存在而跳过”的条目不会被计为保存。
- 兜底（至少）：运行派发前通过新增的 operator.read Gateway 方法
  `memory-sag.scribes.recordTotal`（只读 `recordCounts.total`，不扫描记录）读取总数，
  存入调度历史条目 `recordTotalBefore`；运行结束后再读一次存入 `recordTotalAfter`。
  页面使用两者之差，输出 `{ kind: "records", morePossible: true }`，显示
  “At least N records saved / 至少保存 N 条记录”。若完成时未能读到（宿主未报告 runId 等），
  页面加载时会再读当前总数作为兜底。
- `src/scribes/state.ts` 的 `loadScribes()` 现在：
  - 对每个 `done`/`on` 结果先尝试活动行精确计数；
  - 活动查询失败或结果不完整时，若存在与本结果时间匹配的已成功调度条目，则用总数差；
  - 两者都不可用时才设置 `savedRecordsUnavailable`。
- 调度器任务现在收到自己的历史条目（`ScribeRunTaskContext.entry`），`actions.ts` 在
  `chat.send` / `cron.run` 之前写入 `recordTotalBefore`，在确认回合/运行结束后写入
  `recordTotalAfter`。
- 只改动了 0.2.4 调度器的任务签名（新增 `entry`），队列、`idleOnly` 与 0.2.5 的 skill
  校验逻辑未变。

### 测试

- `tests/scribes-saved-records.test.ts`：
  - 活动行精确计数与时间窗；
  - 缺少记录 ID 时标记不完整而非 0；
  - **活动查询抛错时**，使用 `recordTotalBefore=10` 与当前总数 13，得到
    `{count:3, morePossible:true}`，`resultSummary` 显示 “At least 3 records saved”；
  - 完成时已捕获 `recordTotalAfter` 时直接用 10/14 得出 4，不再发查询；
  - 精确计数优先于总数差；
  - 两条路径都失败时返回 undefined；
  - 中文显示“至少保存 3 条记录”。
- `tests/scribes-view.test.ts`：注入一个带 `recordTotalBefore=0` 的成功调度条目，活动
  查询失败、总数为 3，页面卡片显示 “At least 3 records saved”。
- `tests/scribes-actions.test.ts`：断言每次派发前读取记录总数（次数与参数）。
## 验证

| 命令 | 结果 |
| --- | --- |
| `npx tsc -p tsconfig.json --noEmit` | 通过 |
| `npx tsc -p tsconfig.ui.json --noEmit` | 通过 |
| `TMPDIR=/tmp npx vitest run` | 40 个测试文件、456 个测试全部通过 |
| `npm run build` | 通过（tsc + Control UI bundle，330453 B） |

## 未覆盖风险

- 精确计数依赖宿主提供 `plugins.sessionAction` / `session_activity`。旧宿主不提供时，
  只能对“本页面派发且能读到记录总数”的运行显示 atLeast；宿主定时器直接触发、且
  `cron.runs` 不返回运行 `sessionKey` 的运行仍显示“无法确认已保存的内容”。
- `finishConversation` 在 0.2.7 之前的活动行没有记录 ID，无法精确计数；升级后的新行
  仍不带 ID（不改公开 contract），这类运行若有 `recordTotalBefore` 则显示 atLeast，
  否则保持未知。
- `savePage` 的更新与 `publishBatch` 中的每次发布都按“1 条 / N 个 item”计；`remember`
  的 saved 计数排除了 duplicate，但语义仍是“新记录数”，不是“内容变更数”。
- Memory 的 `WORK` 文案直接修改在 `RUN_WORDINGS` 当前条目上。0.2.6 的 UI 不可能生成
  memory ongoing 自动化（当时 `modes` 只有 `once`），因此没有实际的历史消息失配；若用户
  手工复制过旧的 memory ongoing 消息，该消息会被视为自定义而非可升级。
- Control UI 标题已改为持续同步语义，但 catalog `title` 与会话显示名仍是
  “Learn from Memory”，这是为兼容既有 memory 会话的刻意取舍。
- 未 push、未部署、未重启网关；新增 Gateway 方法与计数行为需插件重载后生效。
