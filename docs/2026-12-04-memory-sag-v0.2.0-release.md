# openclaw-memory-sag v0.2.0 发布清单

- **版本**：`0.2.0`
- **分支**：`feat/openclaw-memory-sag`
- **功能基线**：`a8ba8e3`（Task 6d 修复轮完成；Task 7b 仅做发布准备，不改动行为）
- **目标宿主**：OpenClaw `>= 2026.12.1`，Node `>= 22`
- **许可证**：MIT
- **工具数**：39（Phase 1 20 + Phase 2 19）
- **Skill 数**：9
- **测试**：35 文件 / 409 测试

---

## 1. 范围与功能清单

### Phase 1（v0.1.0 基线，保持兼容）

- 双层存储：结构化 Markdown Vault + 用户级共享 Library（上传与只读挂载）。
- WASM `jieba` + 分区 FTS5 + `fast` / `deep` / `match` 三档检索；统一 Scorer 与 `bm25-only` 降级。
- 五态证据锚点、只读 Control UI、Ask 修正对话框、Session Activity、中英双语。
- 20 个 Agent 工具、3 个 Skill。

### Phase 2（v0.2.0 新增）

| Task | 交付 |
| :--- | :--- |
| Task 1 | 时序索引与编年史：`sag_timeline`、`sag_chronicle_day`、`sag_chronicle_since`、`sag_chronicle_last_seen` |
| Task 2a | 生命周期：`sag_lifecycle`（`supersede` / `merge` / `unmerge` / `recall` / `verify`） |
| Task 2b | 结构化操作：`sag_create_claim`、`sag_create_relationship`、`sag_annotate`、`sag_ontology`、`sag_relink` |
| Task 2c | 拆页与证据巡检：`sag_extract_section`、`sag_reconcile_evidence` |
| Task 2d | 批量创建与来源回执：`sag_publish_batch`、`sag_source_check` |
| Task 3 | Explore 图谱：`sag_explore`、`sag_explore_evidence` |
| Task 4a | Scribes 客户端模块：catalog / state / actions / run-history / cron / mail-fields / slack-fields + host RPC 适配 |
| Task 4b | Scribes 会话工具：`sag_scribe_status`、`sag_scribe_plan_conversations`、`sag_scribe_finish_conversation` |
| Task 5 | 补齐 6 个 Skill，总计 9 个（含 references 与 source-ingest 脚本） |
| Task 6a | Control UI Explore 页（Canvas 图谱 + 列表 + 共现证据抽屉） |
| Task 6b | Control UI Scribes 页（卡片、启动/暂停/立即运行/修复、运行历史） |
| Task 6c | Control UI Settings → Maintenance（状态、热配置、手动运行） |
| Task 6d | Browse 生命周期/合并徽标与 `via` 链；Detail 本体类型、实体时间线、生命周期 |
| Task 7a | 零 LLM 夜间维护编排：Library 重扫、Vault relink、锚点巡检、编年史索引校准、Explore 摘要刷新 |
| Task 7b | 版本、README、THIRD_PARTY_NOTICES、本发布清单、打包与 3 轮全量验证 |

工具总数：20 → 39。依赖：无新增。

---

## 2. 已知限制

1. `maintenance.lastRun` 为内存态；Gateway 重启或错过调度后不做 catch-up。
2. 夜间 `relink` 单次最多处理 20 页。
3. `sag_publish_batch` 仅支持创建；页面编辑需使用 `sag_save_page`。
4. `sag_reconcile_evidence` 的 `expanded` 仅记录在报告中，不做证据锚点的物理迁移。
5. Scribes 依赖宿主 `sessions.*` / `cron.*` RPC；Mail / Slack / Granola 还需对应插件，缺失时显示不可用，不影响其余 Scribe。
6. Detail 时间线为 entity 视角，不提供全局时间线。
7. Explore 首次加载 100 个节点，无分页。

后续 Phase 3（不在 v0.2.0 内）：Document Fold 分层折叠阅读、OCR/VLM 扫描件增强、在线源 Scribe（Notion / GitHub / 语雀 / RSS 等）、22 语种 i18n 与官方收录适配。

---

## 3. 验证矩阵

| 维度 | 命令 | 预期 |
| :--- | :--- | :--- |
| 类型检查 | `npm run typecheck` | `tsconfig.json` + `tsconfig.ui.json` 均通过 |
| 构建 | `npm run build` | `dist/` 与 `dist/control-ui/<sha256>/` 生成；manifest 哈希一致 |
| 测试（第 1 轮） | `npm test` | 35 文件 / 409 测试全绿 |
| 测试（第 2 轮） | `npm test` | 35 文件 / 409 测试全绿 |
| 测试（第 3 轮） | `npm test` | 35 文件 / 409 测试全绿 |
| 打包 | `npm pack --dry-run` | 包含下列发布内容，无 tests/docs/tmp/node_modules |
| 契约 | manifest `contracts.tools` | 39 个工具 |
| Skill | `skills/*/SKILL.md` | 9 个 Skill |

### `npm pack --dry-run` 必须包含

- `dist/**`（含 `dist/control-ui/<sha256>/index.js` 与 `index.css`）
- `ontologies/**`
- `skills/**`
- `openclaw.plugin.json`
- `README.md`
- `THIRD_PARTY_NOTICES.md`

必须排除：`tests/`、`docs/`、`tmp/`、`node_modules/`。

构建后确认 `openclaw.plugin.json` 的 `controlUi.entry` / `controlUi.styles` 指向 `dist/control-ui/` 下唯一存在的哈希目录；`npm run build` 会在哈希变化时自动清理旧目录并重写 manifest。

---

## 4. ClawHub 发布步骤

1. 确认工作树仅包含发布材料变更，且 `npm run typecheck`、`npm run build`、`npm test` 全绿。
2. 执行 `npm pack --dry-run`，核对第 3 节的文件清单与体积。
3. 执行 `npm pack`，检查生成的 `openclaw-memory-sag-0.2.0.tgz` 内容（`tar -tf openclaw-memory-sag-0.2.0.tgz`）。
4. 校验 `openclaw.plugin.json`：
   - `id` = `memory-sag`，`kind` = `memory`，`version` = `0.2.0`；
   - `contracts.tools` 共 39 项；
   - `skills` 指向 `./skills`；
   - `controlUi.entry` 与 `dist/control-ui/<sha256>/index.js` 存在且哈希一致。
5. 在干净环境（Windows 与 Linux 各一）执行 `openclaw plugins install openclaw-memory-sag-0.2.0.tgz`，确认无需 C/C++/Rust/Python 工具链。
6. 冒烟检查：Control UI 可打开 Recent / Browse / Library / Search / Explore / Scribes / Settings（含 Maintenance）；中英文切换正常；Vault 写操作经 Ask 对话框。
7. 发布至 ClawHub，并附上本清单中的已知限制。
8. 发布后回填 `CHANGELOG`/发布说明与 ClawHub 版本记录。

---

## 5. 后续 Phase 3 范围

- Document Fold 分层折叠阅读。
- 可选外部 OCR/VLM 扫描件解析增强。
- 可插拔在线源 Scribe（Notion / GitHub / 语雀 / RSS 等）。
- 全量 22 语种 i18n、`doctorContract` 自愈、OpenClaw 官方仓库 PR 适配。
