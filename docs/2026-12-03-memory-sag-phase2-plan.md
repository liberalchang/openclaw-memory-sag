# openclaw-memory-sag Phase 2（v0.2.0）实施计划

- 状态：**草案，待批准**
- 基线：`feat/openclaw-memory-sag` @ `ac4d0fb`（Phase 1 已完成：typecheck、build、83 tests 全绿）
- 设计稿：[2026-12-03-memory-sag-design.md](./2026-12-03-memory-sag-design.md) §6.7 Phase 2
- Phase 1 计划：[2026-12-03-memory-sag-phase1-plan.md](./2026-12-03-memory-sag-phase1-plan.md)
- 参考源码：
  - `tmp/openclaw/extensions/knowledge` @ `2026.12.1`（MIT License，OpenClaw Foundation）
  - `tmp/SAG-Wiki`（MIT License，Explore/检索算法参考）
- 目标版本：`0.2.0`

---

## 1. 范围

Phase 2 对标官方 `knowledge` 的全量能力，并补上 SAG 的 Explore 图谱：

1. **Explore 本地关联图谱**：`sag_explore` / `sag_explore_evidence` 工具 + Control UI Explore 页。
2. **时序编年史**：`sag_timeline` / `sag_chronicle_day` / `sag_chronicle_since` / `sag_chronicle_last_seen`。
3. **高级生命周期与结构化操作**：`sag_lifecycle`（supersede / merge / unmerge / recall / verify）、`sag_create_claim`、`sag_create_relationship`、`sag_annotate`、`sag_extract_section`、`sag_publish_batch`、`sag_ontology`、`sag_relink`、`sag_reconcile_evidence`、`sag_source_check`。
4. **Scribes 自动化**：移植官方六个 Scribe（Consolidation / Conversations / Memory / Mail / Slack / Granola）+ `Scribes` 页签 + 运行历史。
5. **Skills 补齐至 9 个**：新增 `sag-entities`、`sag-meeting-ingest`、`sag-source-ingest`、`sag-claim-consolidation`、`sag-correct`、`sag-automation`。
6. **零 LLM 夜间维护**：`relink` + 锚点巡检重定位 + 编年史索引校准 + Explore 摘要刷新。
7. **Control UI 新增页**：Explore、Scribes、Settings → Maintenance、Browse/Detail 的 merged/superseded/chronicle 展示。

### 非目标（留到 Phase 3）

- Document Fold 分层折叠阅读
- OCR / VLM 扫描件增强
- 飞书 / 语雀 / Notion / GitHub 在线源 Scribe
- 22 语种与官方 MCP 共享

---

## 2. 已核实的参考能力与宿主 API

### 2.1 官方 knowledge 参考模块映射

| Phase 2 能力 | 参考文件（`tmp/openclaw/extensions/knowledge/src/`） | 适配方式 |
| :--- | :--- | :--- |
| 编年史 | `chronicle.ts`、`chronicle-index.ts`、`chronicle-groups.ts`、`chronicle-contract.ts`、`record-timeline.ts` | 移植到 `src/chronicle/`，改用我方 `StorageClient` 与 `chunks.spans_json` |
| 生命周期 | `supersede.ts`、`merge.ts`、`merge-write.ts`、`lifecycle.ts` | 移植到 `src/vault/`，复用现有 `acceptAndSettle` 原子发布 |
| 页面拆页/引用 | `page-extract.ts`、`merge-write.ts` | 复用现有 `checkPageBodyBudget`，新增 `extractSection` |
| 本体 | `ontology.ts`、`ontology-view.ts` | 现有 `src/vault/ontology.ts` 已支持 `<partition>/ontology.yaml`，补工具与 UI |
| 标注 | `annotations.ts` | 移植为 `sag_annotate` |
| 关系重连 | `relink.ts`、`merge.ts` | 移植为 `sag_relink` |
| 证据巡检 | `evidence-reconciliation.ts` | 复用现有五态锚点，扩展 `sag_reconcile_evidence` / `sag_source_check` |
| 维护 | `maintenance.ts`、`maintenance-contract.ts` | 移植调度体，接入现有 `runOnStore` |
| Scribes | `scribes-catalog.ts`、`scribes-state.ts`、`scribes-actions.ts`、`scribes-updates.ts`、`scribe-run-history.ts`、`scribe-mail-fields.ts`、`scribe-slack-fields.ts`、`scribe-dialog.ts`、`scribe-schedule-dialog.ts`、`scribe-settings-dialog.ts`、`scribes-view.ts`、`cron.ts` | 整体移植；`ControlUiHost` 改为本地 host 适配层 |
| Skills | `skills/knowledge-*`（6 个） | 重命名 `knowledge_*` → `sag_*`，删除飞书引用 |

### 2.2 Scribes 的宿主依赖（已验证可行）

官方 Scribes 只依赖 Control UI host 的通用 RPC，不依赖未公开的自动化 SDK：

- 会话：`sessions.list`、`sessions.describe`、`sessions.create`、`sessions.patch`
- 调度：`cron.add`、`cron.update`、`cron.remove`、`cron.run`

我方 `HostViewContextLike` 已暴露 `host.request(method, params)`（`src/control-ui/view-frame.ts:21`），因此新增一个薄适配层：

```ts
// src/control-ui/host-rpc.ts
export function createScribeHost(ctx: HostViewContextLike) {
  const request = ctx.host.request;
  if (!request) throw new Error("Control UI host does not expose request()");
  return {
    request,
    sessions: {
      create: (input) => request("sessions.create", input),
    },
  };
}
```

所有 RPC 名称集中在该文件，宿主版本变化时只改一处。

### 2.3 Explore 参考

官方 `knowledge` 没有 Explore 实现。按设计稿 §6.3(6) 与 `explore_summaries` 自研：

- Top-64 词项、标题 +1.5 / 章节 +0.5、`boost·(1+ln tf)`
- 全局 IDF + L2 归一化；单高频词倒排截断前 101 篇
- 每篇 Top-5 无向边，保留最多 16 个共享解释词
- 点击边用最高权共享词在双侧 `chunk_fts_*` 检索共现段落

---

## 3. 关键设计决策（需批准）

| 编号 | 决策 | 理由 |
| :--- | :--- | :--- |
| D1 | **Scribes 直接移植官方代码**，通过 `host.request` 调 `sessions.*` / `cron.*` | 官方实现 MIT、6.4k 行已生产验证；避免自造自动化协议 |
| D2 | **Explore 自研**，复用现有 `explore_summaries` | 官方无实现；SAG-Wiki 算法已明确 |
| D3 | **编年史复用现有 SQLite**，不新增独立库 | `chunks.spans_json` 已含 `occurredAt`/`dueAt`，`recorded_at`/`updated_at` 在 Markdown 元数据中 |
| D4 | **生命周期工具合并为 `sag_lifecycle`**（`action: supersede\|merge\|unmerge\|recall\|verify`） | 控制工具 Schema 上下文预算；Phase 2 结束总工具数约 39 个（Phase 1 20 + 新增 19） |
| D5 | **UI 一次只改一页**，先给文字线稿，确认后再实现 | 遵循既有协作偏好，降低返工 |
| D6 | **许可证合规**：`THIRD_PARTY_NOTICES.md` 增加 OpenClaw `knowledge` 2026.12.1（MIT）全文与移植文件清单 | ClawHub 与官方 PR 审核要求 |

---

## 4. 任务拆分（7 个任务，按 TDD 执行）

> 每个任务独立提交、独立评审；任务内先写失败测试，再实现，最后跑全量 `typecheck` / `build` / `test`。

### Task 1：时序模型与编年史（4 个工具）

**目标**：`sag_timeline`、`sag_chronicle_day`、`sag_chronicle_since`、`sag_chronicle_last_seen` 可用，支持日界/时区、实体时间线、since 区间与最近出现。

**参考**：`chronicle.ts`、`chronicle-index.ts`、`chronicle-groups.ts`、`chronicle-contract.ts`、`record-timeline.ts`

**新建/修改**

- `src/chronicle/model.ts`：时间线输入/输出类型、日界与时区换算
- `src/chronicle/index.ts`：编年史分组、实体过滤、since/last-seen
- `src/storage/state-schema.ts`：如需补 `recorded_ms` 索引（优先复用现有列）
- `src/storage/host.ts` / `src/storage/client.ts`：`timeline()`、`chronicle()` 查询
- `src/service.ts`、`src/contract.ts`：4 个工具与 lean 投影
- `tests/chronicle.test.ts`：日界、时区、实体、since、last-seen、ACL 分区隔离

**TDD 步骤**

1. 用固定时间戳（`2026-12-01T23:59:59+08:00` 等）写失败测试，覆盖跨日、跨时区、无时间字段。
2. 实现编年史分组与实体索引；只读 `owner-private` 或已授权分区。
3. 接入 4 个工具与 lean 结果（工具返回摘要，UI 返回完整）。
4. 全量验证。

**验收**：同一记录在 `occurred_at` 与 `recorded_at` 不同日期时按各自维度正确归档；`last_seen` 返回最近一次出现及来源。

---

### Task 2：生命周期与结构化操作（10 个工具）

**目标**：补全 `merge` / `unmerge` / `supersede` / `recall` / `verify`，以及 Claim/Relationship 创建、标注、拆页、批量发布、本体查询、重连与证据巡检。

**参考**：`supersede.ts`、`merge.ts`、`merge-write.ts`、`page-extract.ts`、`relink.ts`、`annotations.ts`、`ontology.ts`、`evidence-reconciliation.ts`

**新建/修改**

- `src/vault/lifecycle-ops.ts`：`supersede`（泛化现有 `correct`）、`merge`（引用改写 + `merged_into`/`merged_from` + 重定向）、`unmerge`、`recall` 候选、`verify`
- `src/vault/extract-section.ts`：按 `checkPageBodyBudget` 拆页，保留双向链接与证据
- `src/vault/annotations.ts`：别名/标签/上下位标注
- `src/vault/ontology-ops.ts`：读取/校验分区 `ontology.yaml`，返回类型与关系清单
- `src/vault/relink.ts`：未链接 Claim 的关系重连计划
- `src/storage/host.ts` / `client.ts`：对应操作与事务边界
- `src/service.ts`、`src/contract.ts`：10 个工具
- `tests/lifecycle-ops.test.ts`、`tests/extract-section.test.ts`、`tests/ontology-ops.test.ts`、`tests/relink.test.ts`

**TDD 步骤**

1. 先写 merge 环检测、redirect 解析、unmerge 还原、supersede 链、拆页预算与链接搬运、ACL 的失败测试。
2. 实现操作，全部走 `acceptAndSettle` 五阶段原子发布，不新增绕行写入路径。
3. 工具层做参数校验与 lean 投影；`sag_lifecycle` 用 `action` 分发。
4. 全量验证。

**验收**：合并后旧 ID 检索自动重定向到新记录；unmerge 后恢复原 ID 与引用；拆页后父子页互相链接且正文均不超预算。

---

### Task 3：Explore 图谱（2 个工具 + 后端）

**目标**：`sag_explore` 返回相似文档与共享词；`sag_explore_evidence` 返回连线双侧共现原文段落。

**新建/修改**

- `src/explore/graph.ts`：摘要读取、全局 IDF、L2、Top-5 边、共享词裁剪、倒排截断
- `src/storage/host.ts` / `src/storage/client.ts`：`exploreGraph()`、`exploreEvidence()`
- `src/library/storage.ts`：Library 侧摘要读取（已有 `explore_summaries`）
- `src/service.ts`、`src/contract.ts`：2 个工具
- `tests/explore-graph.test.ts`：合成语料、IDF/边裁剪、ACL、共现证据

**TDD 步骤**

1. 用 6 篇合成文档写失败测试，断言 Top-5 边、共享词上限 16、单高频词截断 101。
2. 实现图计算；Vault + Library 统一授权过滤。
3. 共现证据：取边上最高权共享词，分别查双侧 FTS5，返回原文片段与 `SourceSpan`。
4. 全量验证。

**验收**：`owner-private` 下 Vault 与 Library 文档可同时出现在图中；无权限分区不泄漏任何节点或边。

---

### Task 4：Scribes 自动化（移植）

**目标**：六个 Scribe 可创建、运行、暂停、修复、查看历史；支持 once/ongoing、预览覆写 Prompt、运行历史与依赖探测。

**参考**：`scribes-catalog.ts`、`scribes-state.ts`、`scribes-actions.ts`、`scribes-updates.ts`、`scribe-run-history.ts`、`scribe-mail-fields.ts`、`scribe-slack-fields.ts`、`cron.ts`

**新建/修改**

- `src/control-ui/host-rpc.ts`：RPC 薄适配层（见 §2.2）
- `src/scribes/catalog.ts`：六个 Scribe 定义（Consolidation / Conversations / Memory / Mail / Slack / Granola）
- `src/scribes/state.ts`：快照、任务归属、conversation key、needsUpgrade
- `src/scribes/actions.ts`：start / run-now / pause / turn-off / repair / update
- `src/scribes/run-history.ts`、`src/scribes/mail-fields.ts`、`src/scribes/slack-fields.ts`
- `src/scribes/cron.ts`：从官方移植的 cron 解析/下一次触发时间
- `src/service.ts`、`src/contract.ts`：`sag_scribe_status`、`sag_scribe_plan_conversations`、`sag_scribe_finish_conversation`
- `tests/scribes-*.test.ts`：移植官方测试并适配

**TDD 步骤**

1. 先移植官方测试（catalog payload、幂等、replacement、pause、run-now 分类、cron 边界），改为 mock `host.request`。
2. 实现 catalog/state/actions；所有宿主调用经 `host-rpc.ts`。
3. 外部渠道（Mail/Slack/Granola）采用能力探测：缺插件时显示“不可用”，不影响其余 Scribe。
4. 全量验证。

**验收**：无邮件/Slack 插件时，Memory/Conversations/Consolidation 三个 Scribe 正常工作；重复启动不产生重复 automation；暂停/修复/run-now 状态与官方一致。

---

### Task 5：Skills 补齐（6 个）

**目标**：新增 `sag-entities`、`sag-meeting-ingest`、`sag-source-ingest`、`sag-claim-consolidation`、`sag-correct`、`sag-automation`，与工具、Prompt、Learn Contribution 对齐。

**参考**：`skills/knowledge-entities`、`knowledge-meeting-ingest`、`knowledge-source-ingest`、`knowledge-claim-consolidation`、`knowledge-correct`、`knowledge-automation`

**步骤**

1. 复制并重命名工具引用（`knowledge_*` → `sag_*`）。
2. 删除飞书相关内容；`source-ingest` 保留 Gmail / Slack / 聊天转录归一化脚本，且仅在对应能力可用时启用。
3. 更新 `openclaw.plugin.json` 的 `skills` 列表、`buildMemoryPrompt` 与 `registerLearnContribution`。
4. 增加 Skill 文档一致性测试（工具名存在、无死链）。

**验收**：9 个 Skill 全部可被宿主发现；Skill 内引用的工具名 100% 存在。

---

### Task 6：Control UI（3 个子步骤，每步先线稿后实现）

> 遵循 D5：每页先给文字线稿，确认后再写代码；一次只改一页。

**6a Explore 页**

- 文字线稿：`[All | Vault | Library]` 筛选 + Canvas 力导向图 + 右侧列表/抽屉（共享词、双侧共现段落）。
- 实现：`src/control-ui/views/explore-view.ts`、`src/control-ui/graph-render.ts`（原生 Canvas，无重型图库）。
- 接入导航与路由（`SagTab` 增加 `"explore"`）。

**6b Scribes 页**

- 文字线稿：Scribe 卡片（状态/最近运行/下次触发）+ Start/Pause/Run now/Repair + 运行历史。
- 移植 `scribe-dialog.ts`、`scribe-schedule-dialog.ts`、`scribe-settings-dialog.ts`、`scribes-view.ts`，改用 `host-rpc.ts`。
- 外部渠道不可用时置灰并提示依赖。

**6c Settings Maintenance + Browse/Detail 增强**

- Settings 增加 Maintenance 子页：夜间任务状态、手动触发 relink/锚点巡检、上次运行结果。
- Browse：显示 `merged` / `superseded` 徽标与 `via` 链。
- Detail：编年史面板、merge 候选、ontology 类型说明。
- 更新 `zh-CN` / `en` 文案与 `esbuild` 哈希包。

**验收**：三个页面均可键盘操作；Explore 在 1,000 节点内交互流畅；Scribes 在无外部渠道时无报错。

---

### Task 7：夜间维护、多 Agent 压测与发布

**目标**：零 LLM 夜间维护闭环、多 Agent 切换与群聊授权压测、v0.2.0 发布材料。

**新建/修改**

- `src/maintenance/index.ts`：移植官方 `maintenance.ts`，任务编排：
  1. Library 重扫
  2. Vault `relink` 未链接 Claim
  3. 锚点批量巡检重定位（现有 `reconcileAnchors`）
  4. 编年史索引校准
  5. Explore 摘要刷新（如需要）
- `src/service.ts`：替换现有单任务 cron 为编排器，保留 `maintenance.enabled/schedule/timezone`
- `tests/maintenance.test.ts`、`tests/multi-agent-cutover.test.ts`
- `package.json` 版本 `0.2.0`；`README.md`、`THIRD_PARTY_NOTICES.md`、`openclaw.plugin.json` 同步

**TDD 步骤**

1. 维护编排幂等、失败隔离（单 Store 失败不影响其他 Store）、超时与取消测试。
2. 多 Agent `Fence → Drain → Apply → RetireUnused` 压测；群聊 `ConversationGrant` 授权/撤销测试。
3. 全量 `typecheck` / `build` / `test`，连续 3 轮。
4. 生成 v0.2.0 变更摘要与发布清单。

**验收**：夜间任务重复执行不产生重复写入或重复 Git 提交；切换 Store 期间无越权读取；全量测试连续 3 轮全绿。

---

## 5. 工具总数与 Schema 预算

| 阶段 | 工具数 |
| :--- | ---: |
| Phase 1 现有 | 20 |
| Task 1 编年史 | +4 |
| Task 2 生命周期与结构化 | +10（含合并的 `sag_lifecycle`） |
| Task 3 Explore | +2 |
| Task 4 Scribes | +3 |
| **Phase 2 合计** | **39** |

设计稿要求控制在 ~35–40，符合预算。若评审认为仍偏高，优先把 `sag_create_claim` / `sag_create_relationship` 合并进 `sag_remember` 的 `kind` 参数。

---

## 6. 验证矩阵

| 维度 | 验证方式 |
| :--- | :--- |
| 单元/集成 | Vitest：编年史、生命周期、Explore、Scribes、维护、ACL |
| 类型与构建 | `npm run typecheck`（tsconfig.json + tsconfig.ui.json）、`npm run build` |
| UI | 每页实现后本地 `npm run build` + 浏览器手工检查（真机阶段由用户执行） |
| 安全 | ACL 分区隔离、Scribes RPC 参数校验、合并/拆页不越权 |
| 许可证 | `THIRD_PARTY_NOTICES.md` 覆盖 OpenClaw knowledge MIT 全文与移植清单 |
| 回归 | Phase 1 的 83 个测试必须保持全绿 |

---

## 7. 风险与缓解

| 风险 | 影响 | 缓解 |
| :--- | :--- | :--- |
| 宿主 `sessions.*` / `cron.*` RPC 版本差异 | Scribes 不可用 | 所有 RPC 集中在 `host-rpc.ts`；启动时能力探测，缺失则置灰并提示 |
| 官方 Scribes 代码量大（~6.4k 行） | 移植周期长 | 按模块移植并同步移植官方测试；先跑通 Memory/Conversations/Consolidation，再补 Mail/Slack/Granola |
| merge/unmerge 破坏引用 | 数据损坏 | 全部走现有五阶段原子发布；先写环检测与 redirect 测试；保留 Git 历史回滚 |
| Explore 大库性能 | UI 卡顿 | 单高频词倒排截断 101；边数上限；Canvas 只渲染视口内节点 |
| 工具数膨胀 | Prompt 上下文变大 | 合并 `sag_lifecycle`；lean 投影；必要时再合并 Claim/Relationship 创建 |
| 外部渠道依赖缺失 | Scribe 报错 | 能力探测 + 明确“不可用”状态，不影响其他 Scribe |

---

## 8. 提交与评审策略

沿用 Phase 1 的 SDD 流程：

1. 每个任务独立实现子代理 + 独立评审子代理。
2. 每个任务一个提交；评审问题走 Fix Round，最多 5 轮。
3. Task 6 的三个 UI 子步骤各自停顿，先线稿确认再实现。
4. 全部任务完成后做一次全分支终审与 3 轮全量验证。

---

## 9. 待批准事项

1. **D1 Scribes 移植方案**：直接移植官方 `knowledge` 代码，经 `host.request` 调 `sessions.*` / `cron.*`。
2. **D4 工具合并**：生命周期合并为 `sag_lifecycle`，Phase 2 总工具数 39。
3. **D5 UI 节奏**：Explore → Scribes → Settings/Browse/Detail，每页先线稿、确认后实现。
4. **外部渠道范围**：Mail / Slack / Granola 仅做移植与能力探测，不作为 Phase 2 验收阻塞项。
5. **任务顺序**：Task 1 编年史 → Task 2 生命周期 → Task 3 Explore → Task 4 Scribes → Task 5 Skills → Task 6 UI → Task 7 维护与发布。

批准后即从 Task 1 开始，按 TDD 逐任务推进。
