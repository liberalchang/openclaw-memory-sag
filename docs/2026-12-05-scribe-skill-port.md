# 抄写员 skill 移植补全与缺失 skill 的硬失败（v0.2.5）

- 日期：2026-12-05
- 分支：`fix/scribe-skill-port`（自 `4b29fbf`）
- 插件：`openclaw-memory-sag`（0.2.4 → 0.2.5）
- 目标宿主：OpenClaw `>=2026.12.1`

## 1. 根因

这个插件是 memory-sag 对 knowledge + SAG-Wiki 的移植，但抄写员的提示词仍指向 OpenClaw
内置 knowledge 插件的 skill：

- `knowledge-ingest`
- `knowledge-source-ingest`
- `knowledge-meeting-ingest`
- `knowledge-claim-consolidation`

当 memory-sag 占用记忆槽位后，内置 knowledge 插件被门禁禁用，这些 skill 与 `knowledge_*`
工具都不存在。0.2.4 把 conversations / memory 改成内联工具说明，只是绕开了症状；granola /
mail / slack / claim-consolidation 仍在运行期依赖外部 skill。移植没有完成：仓库虽然已有
`sag-ingest`、`sag-source-ingest`、`sag-meeting-ingest`、`sag-claim-consolidation`，抄写员却
从未引用它们。

v0.2.5 让每个抄写员走本插件自带的 `sag-*` skill，并把“skill 缺失”从运行期静默失败改为
启动期可见、运行前硬失败。

## 2. 补 skill 的 Scribe 段落

### `skills/sag-ingest/SKILL.md`

新增 `## Scribe runs`，覆盖 conversations 与 memory 两个抄写员：

- `### Learn from conversations`
- `### Learn from Memory`

两个小节分别指向新增的 `references/learning.md` 锚点。

### `skills/sag-ingest/references/learning.md`（新增）

按 sag 工具重写参考实现（`knowledge-ingest/references/learning.md`）的一般规则与两个 scribe
段落，不出现任何 `knowledge_*` / `knowledge-*` 名称：

| 环节 | 使用的工具 |
| --- | --- |
| 查重 | `sag_search` |
| 读取已有记录 | `sag_records` |
| 保存单条教训 | `sag_remember` |
| 保存/更新页面 | `sag_save_page` |
| 成组发布 | `sag_publish_batch` |
| 建立关系 | `sag_create_relationship` |
| 纠正被替换的陈述 | `sag_correct` |
| conversations 游标 | `sag_scribe_status` → `sag_scribe_plan_conversations` → `sag_scribe_finish_conversation` |

conversations 段落保留参考实现的语义：checkpoint 只是游标，不是来源清单；只读取本次在范围内的
会话；`sag_scribe_finish_conversation` 把课程与 checkpoint 原子发布；空 lessons 只记录
checkpoint；不得手工推进 checkpoint。memory 段落保留只读源文件、`DREAMS.md` 只导入有依据的事实、
逐条查重、空结果如实报 0 的约束。

### 其余三个 skill

核对结果：无需改动，原有 Scribe 段落已覆盖对应抄写员且不含 `knowledge-*` 名称。

| skill | Scribe 段落 | 对应抄写员 |
| --- | --- | --- |
| `skills/sag-source-ingest/SKILL.md` | `## Scribe runs` → `### Learn from Mail` / `### Learn from Slack` | mail / slack |
| `skills/sag-meeting-ingest/SKILL.md` | `## Scribe runs` → `### Learn from Granola` | granola |
| `skills/sag-claim-consolidation/SKILL.md` | `## Scribe runs`（完整的链接/退役/页面复核步骤） | claim-consolidation |

新增测试会断言每个抄写员引用的 SKILL.md 同时存在 `## Scribe runs` 和对应的子节标题。

## 3. 提示词回到 skill 引用

`src/scribes/catalog.ts` 的 `ScribeDefinition.skill` 改为本插件 skill 名，`WORK` 全部改为
skill 引用，只保留少量运行约束（只读范围、0 条如实报 0、不得编造、只读通道/邮件的措辞）。

| 抄写员 | skill | WORK 引用 |
| --- | --- | --- |
| claim-consolidation | `sag-claim-consolidation` | `"Scribe runs"` 全节 |
| conversations | `sag-ingest` | `Follow "Learn from conversations" in the "Scribe runs" section ...` |
| granola | `sag-meeting-ingest` | `Follow "Learn from Granola" ...` |
| mail | `sag-source-ingest` | `Follow "Learn from Mail" ...` |
| memory | `sag-ingest` | `Follow "Learn from Memory" ...` |
| slack | `sag-source-ingest` | `Follow "Learn from Slack" ...` |

同时完成：

- **访问步骤统一为 `sag_status`**：六个抄写员都不再调用 `knowledge_status`。
- **删除 0.2.4 的内联大段（conversations / memory）**：详细步骤回到 skill 正文；提示词只保留
  范围与诚实计数约束。
- **删除提示词里的 missing-skill 防护段**：缺失 skill 现在由运行前校验直接失败，提示词不再要求
  agent 自行探测缺失工具（不 spawn agent 去发现）。
- **运行说明版本兼容**：`RUN_WORDINGS` 追加 0.2.5 当前措辞（显式携带新 `WORK`、`ACCESS_SAG`、
  无 guard）。历史措辞保留 `LEGACY_WORK`、`LEGACY_SCRIBE_SKILLS` 与 0.2.4 guard 文本，只用于把
  旧 automation 的未编辑消息识别为 `outdated` 并升级；当前生成的提示词不含这些名称。

## 4. skill 缺失显性失败

Scribes 页运行在 Control UI 浏览器里，不能读取 Gateway 主机上的插件包，因此校验拆成宿主侧与
浏览器侧两半：

- `src/scribes/skills-host.ts`（仅宿主，读文件系统）
  - `checkScribeSkills({ pluginRoot? })`
    - 读取 `openclaw.plugin.json`；
    - 校验 `manifest.skills` 声明的目录存在；
    - 校验每个抄写员引用的 skill 在任一可用 skills 目录下有 `SKILL.md`；
    - 返回 `ok`、`missingDirs`、`missingSkills` 与可读的 `problems`。
  - `scribeSkillCheckAnswer(params)`：回答一次页面查询，只以被查询抄写员自己的 skill 决定
    `available`，同时带上完整缺失列表用于诊断。
  - `reportScribeSkillProblems(logger, { pluginRoot? })`：插件激活时
    （`createMemorySagService`）调用；缺失时 `api.logger.error` 输出一行，逐项列出缺失目录与
    skill 名；不阻断插件启动，其余能力照常工作。
- `src/scribes/skills.ts`（浏览器安全）
  - `SCRIBE_SKILL_RPC = "memory-sag.scribes.skillCheck"`：宿主在
    `createMemorySagService` 中通过 `api.registerGatewayMethod` 注册（`operator.read`）。
  - `assertScribeSkillAnswer(scribeId, answer)` 与 `checkScribeSkill(host, scribeId)`：
    页面在派发运行前调用该 RPC；只检查本次抄写员自己的 skill（别的 skill 缺失不阻塞本
    scribe）。
  - 缺失抛出 `ScribeSkillUnavailableError`，错误文案：
    `Scribe failed — skill "<name>" is not available to this agent (plugin skills not loaded).`

接入点：

- `startScribe`（once 与 ongoing 首次运行）：在创建会话、写 automation、`chat.send` /
  `cron.run` 之前调用 `host.checkScribeSkill`。
- `runScribeNow`（立即运行）：在 `cron.run` 之前调用。
- `createScribeHost` 把这两个调用接到上面的 Gateway RPC；宿主侧执行与激活检查相同的
  `checkScribeSkills`。
- 校验失败由 `classified` 转成 `ScribeActionError`，原始文案不变；测试确认 Gateway 请求与
  会话创建都没有发生。覆盖全部 6 个抄写员。

## 5. 测试

新增/更新：

- `tests/skills.test.ts`
  - 每个抄写员的 once / ongoing 提示词引用本插件 skill，且该 SKILL.md 存在、
    含 `## Scribe runs` 与对应子节；
  - 当前生成的提示词不含 `knowledge_` / `knowledge-`、`skills_read`、`missing plugin`；
  - 0.2.4 历史措辞仍保留旧 skill 名，用于消息兼容。
- `tests/scribes-state.test.ts`
  - 六个抄写员的 WORK 映射与“只保留来源约束”；
  - 用 `RUN_WORDINGS` 实际生成历史消息，验证可识别、可升级、编辑后走 `differs` / `custom`；
  - 更新生成消息摘要。
- `tests/scribes-skills.test.ts`（新增）
  - 完整 fixture 通过；
  - 缺 `sag-ingest` 时 `missingSkills` 与 `problems` 点名该 skill，且只拒绝需要它的 scribe；
  - 缺 skills 目录时点名目录；
  - 激活日志逐项列出缺失 skill；
  - 6 个抄写员的 start 路径缺自己 skill 时均在 Gateway 调用前失败；
  - Run now 缺 skill 时不调用 `cron.run`；
  - 完整时正常派发；
  - `createScribeHost` 适配器把页面的检查接到 Gateway RPC，并保留原始错误文案。

结果：

| 命令 | 结果 |
| --- | --- |
| `npx tsc -p tsconfig.json --noEmit` | 通过 |
| `npx tsc -p tsconfig.ui.json --noEmit` | 通过 |
| `TMPDIR=/tmp npx vitest run` | 39 个测试文件、445 个测试全部通过 |
| `npm run build` | 通过（tsc + Control UI bundle） |

> 说明：直接 `npm test` 在本机默认 `TMPDIR`（位于 `~/.openclaw/tmp`）下会被 mount guard 拒绝，
> 与本次改动无关；沿用上一版文档的 `TMPDIR=/tmp` 运行。

## 6. 未覆盖风险

- **宿主定时触发的运行不经过插件代码**：ongoing scribe 到点后由 Gateway 直接执行
  automation payload，插件无法在回合开始前拦截。激活期日志与 Control UI 的启动/立即运行路径已
  覆盖；宿主机直接 `cron run --force` 或其他客户端触发时，只能依赖技能已正确安装。
- **检查的是磁盘文件，不是宿主已加载的 skill 注册表**：校验确认 package 内
  `manifest.skills` 目录与 `SKILL.md` 存在，无法证明宿主已把它们加入当前 agent 的 skill 列表。
  若宿主加载失败但文件仍在，运行前校验不会报错。
- **原地升级/热更新**：运行中的 Gateway 可能在启动时缓存 skill 列表；文件被移除或替换后，
  本检查可能先于宿主状态变化，需要一次重启才能完全一致。本次未重启网关验证。
- `getPluginPackageRoot()` 依赖 package root 中同时存在 `package.json` 与
  `openclaw.plugin.json`；非标准打包布局（例如只发布单文件 bundle）会误报 skill 缺失。
- 运行前检查依赖宿主注册 `memory-sag.scribes.skillCheck` Gateway 方法。目标宿主
  `>=2026.12.1` 支持 `registerGatewayMethod`；不支持的旧宿主会让启动/立即运行以通用动作失败
  告终（fail closed），而不是静默跳过检查。
- 历史 `RUN_WORDINGS` 中仍保留 `knowledge-*` 文本，这是为了识别并升级旧 automation 消息，
  不会出现在当前生成的提示词中；若未来清理历史措辞，需要同时移除对应的升级测试。
- 未做真实 Gateway 端到端运行、未 push、未部署、未重启网关。
