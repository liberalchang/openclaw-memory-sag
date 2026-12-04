# openclaw-memory-sag

**Evidence-backed structured memory for OpenClaw.**

`Vault`（结构化长期记忆）+ `Library`（个人外部文档库），为 OpenClaw（`>= 2026.12.1`, Node `>= 22`）提供可溯源、可审计、可回滚的记忆层。纯 TS + `node:sqlite` + WASM `jieba`，无 C/C++/Rust 编译依赖，Windows / Linux / macOS 一套代码跑通。

> **中文用户手册（安装 / 架构 / 功能 / 排错）** → [`docs/USER-GUIDE.md`](docs/USER-GUIDE.md)
> **后续计划与需求池** → [`docs/ROADMAP.md`](docs/ROADMAP.md)
> **设计文档（为什么这么设计）** → [`docs/2026-12-03-memory-sag-design.md`](docs/2026-12-03-memory-sag-design.md)

---

## 为什么做这个插件

现在大多数「AI 记忆」是两种形态：把对话摘要塞进上下文，或把文本切块丢进向量库。两者都能让模型「知道点什么」，但都回答不了一个更基本的问题：

> **你是从哪儿知道的？依据是哪一句？什么时候改过？

没有这层，记忆就不是记忆，是幻觉的燃料。这个插件围绕四个原则构建：

1. **证据优先（Evidence-first）**：每条记忆是带 `attribution` 的断言（Claim），引用可回指到文件路径、行区间或外部文档片段。外部文件移动、改写、删除时，锚点进入 `moved / changed / missing` 状态并显式告警，而不是悄悄失效。
2. **中文优先（Chinese-first）**：官方 Knowledge 的 FTS5 `unicode61` 不做中文分词，句中的中文词几乎无法命中（上游 issue #205667，至今 OPEN）。这里用 WASM `jieba` 分词 + 分区 FTS5 + BM25，中文检索是**默认能力**，不是补丁。
3. **本地优先（Local-first）**：所有数据是磁盘上的 Markdown + SQLite，7MB 量级可打包、可进 Git、可人工阅读。没有远程服务是必需依赖；rerank 可选，缺省自动退回纯 BM25。
4. **可回滚（Reversible）**：`correct / withdraw / supersede / merge` 保留历史，不物理删除。记忆可以被推翻，但推翻的痕迹要留下——否则未来的自己无法反驳现在的自己。

### 为什么不直接用官方插件

| 方案 | 放弃的原因 |
|---|---|
| 官方 `knowledge` | 中文检索基座不成立（FTS5 无 CJK 分词），实测 9 条中文 claim、6 个查询全部 0 命中；改配置解决不了 |
| 官方 `memory-lancedb` | 向量黑盒、以相似度代替出处；自动捕获规则很窄（长回复、含列表的回复会被丢弃），实际产出很低 |
| 纯 `MEMORY.md` | 无检索、无结构、无生命周期，几百行后模型自己都读不完 |

这不是说官方做得不好——它们服务的是「通用、英文优先、零配置」的场景。这个插件服务的是另一个场景：**中文、单机、需要出处、愿意付出一点运维成本**。

---

## 核心能力

- **双层存储**
  - `Vault`：分区（`private` / `conversation`）的 Markdown 页面 / 断言 / 关系，五阶段原子发布 + 本地 Git outbox + 生命周期（`correct` / `withdraw` / supersede / merge）。
  - `Library`：用户级共享外部文档池，支持 ≤48 KiB 分片上传与只读 `mountedRoots`，覆盖 PDF / DOCX / PPTX / XLSX / EPUB / Markdown / HTML / TXT / JSON / YAML / CSV，带 Store / Agent ACL。
- **SAG2 多跳混合检索（`Fast` / `Deep` / `Match`）**：WASM `jieba` 中文分词 + English Porter stemming + 分区 FTS5（`temp.sag_query_fts_v1`）；统一打分器支持 OpenAI/TEI/vLLM/Infinity `/v1/rerank`、Zleap `jev-http`、宿主 `api.runtime.decisions`，并自动降级 `bm25-only`。
- **五态证据锚点**：`intact / moved / changed / missing / unverified`，保留静态引文与告警徽章。
- **39 个 Agent 工具**：20 个检索/库/写入/证据/生命周期工具 + 19 个 Explore、chronicle、结构化操作与 Scribes 会话工具。
- **双语 Control UI（`zh-CN` / `en`）**：只读 Vault 浏览器（写操作统一走 Ask Agent）、Library 拖拽上传与预览、搜索轨迹、Explore 关系图、Scribes 卡片、在线 Settings、维护面板、Session Activity。
- **六个 Scribe 自动化**：Consolidation / Conversations / Memory / Mail / Slack / Granola；串行队列 + 启动宽限 + 幂等查重。
- **九个好用的 Skill**：`sag-recall`、`sag-capture`、`sag-ingest`、`sag-entities`、`sag-meeting-ingest`、`sag-source-ingest`、`sag-claim-consolidation`、`sag-correct`、`sag-automation`。
- **夜间零 LLM 维护**：Library 重扫、Vault `relink`、锚点重定位、chronicle 校准、Explore 摘要刷新（默认 `30 3 * * *`）。

### Control UI 页面

`Recent` · `Browse` · `Library` · `Search` · `Explore` · `Scribes` · `Settings` · `Record/File Detail` · `Session Activity`

---

## 安装

```bash
openclaw plugins install openclaw-memory-sag
```

本地目录安装（开发）：

```bash
# 源码目录执行构建
npm install && npm run build
# 让 Gateway 加载本地插件
openclaw plugins install /absolute/path/to/openclaw-memory-sag
```

启用为记忆槽位（`kind: memory` 的插件必须占槽才生效，只加 `plugins.allow` 不会加载）：

```bash
openclaw config set plugins.slots.memory memory-sag
openclaw gateway restart
```

---

## 最小配置

```json5
{
  "plugins": {
    "entries": {
      "memory-sag": {
        "enabled": true,
        "config": {
          "scoring": {
            "provider": "bm25-only"   // 或 rerank-http / jev-http / auto
          },
          "library": { "mountedRoots": [] },
          "writesEnabled": true
        }
      }
    }
  }
}
```

接 rerank（可选，推荐）：

```json5
"scoring": {
  "provider": "rerank-http",
  "baseUrl": "https://<workspace>.cn-beijing.maas.aliyuncs.com/compatible-api/v1",
  "path": "/reranks",
  "model": "qwen3.7-text-rerank",
  "apiKey": "sk-...",
  "timeoutMs": 15000
}
```

字段全集与默认值见 [`docs/USER-GUIDE.md`](docs/USER-GUIDE.md)；Control UI 的 Settings 页支持在线修改并测试连通性。

---

## 站在哪些项目肩上

这个插件的设计不是凭空来的。**架构借鉴与代码移植均在 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) 中逐项列明**，这里只列主干：

| 来源 | 借用了什么 | 许可 |
|---|---|---|
| [OpenClaw `@openclaw/knowledge`](https://github.com/openclaw/openclaw) 2026.12.1 | 双 Worker 隔离、五阶段原子发布、ontology 分类、Control UI 骨架、Scribes / 生命周期 / 维护 / chronicle 模块的移植基础 | MIT |
| [Zleap-AI `SAG-Wiki`](https://github.com/zleap-ai/SAG-Wiki) | 中英混合索引管线、SAG2 V10 多跳检索、句内 `TermScore` 扩展、种子锁定的 rerank/决策打分架构 | MIT |
| `gbrain` | ontology 分类与 subject 推断模式 | MIT |
| [`jieba-wasm`](https://github.com/fengkx/jieba-wasm) | 浏览器/Node 通用的中文分词 | MIT |
| `unpdf` / `typebox` / `yaml` / `marked` / `dompurify` 等 | 文档解析与 UI 基础库 | MIT / Apache-2.0 / ISC |

如果你在这些项目里看到熟悉的影子，那不是巧合——**是它们让这个插件有可能在几周内成形**。

---

## 成熟度：请当成 beta

版本 `0.2.9`。功能面已经相当完整，但工程成熟度还没到「装上就不用管」：

- 2026-12-04 一夜之间暴露并修复了 5 个宿主契约层问题（`health` 字段形状、provider `capabilities` / `close()`、工具结果精简投影漏字段、saved-count 路径缺失、启动期事件竞态）。
- 启动期崩溃循环（SDK 事件早于宿主服务启动）已加门控，但**冷启动样本仍不足**（目标 ≥10 次无异常）。
- Scribe 并发保护已加（串行队列 / 启动宽限 / 幂等查重），**三并发真实压测尚未做**。
- Windows 与 Linux 的真机验证主要用于兼容性设计，样本有限。

换句话说：**它在作者的机器上每天在跑，但还不适合拿去做没人看护的生产依赖。**

---

## 一起做

> 一个人的精力有限。这个项目从设计到实现基本由一个人完成，能走到今天靠的是上游开源项目和几个愿意试错的朋友。

如果你觉得「记忆必须能说出出处」这件事值得做，欢迎加入：

**最需要的帮助（按优先级）**

1. **真实使用与挑错**：装上跑一周，把「搜不到 / 搜错 / 卡片显示不对」的场景连日志一起开 issue。这类反馈比任何 PR 都值钱。
2. **冷启动与并发压测**：Windows / Linux / 低内存机器上的冷启动记录，多 Scribe 同时触发的内存曲线。
3. **检索评测集**：一批中文 query + 期望命中，用来量化 BM25 / rerank / 多跳各自的贡献，而不是靠感觉调参。
4. **OCR / VLM 扫描件**：Phase 3 的空白区，目前配置项存在但没有真实实现。
5. **文档与翻译**：用户手册、FAQ、英文润色、`zh-CN`/`en` 之外的 i18n。
6. **代码**：契约回归测试、Control UI 性能、大库（万级文件）吞吐。

**怎么提**

- Issue：写清楚 OpenClaw 版本、插件版本、复现步骤、期望 vs 实际；日志请删掉密钥。
- PR：小而聚焦，一次一件事；改动涉及工具输出时，请附上 `Check(contract...)` 的断言——这个项目已经因为「字段悄悄丢了」栽过一次。
- 讨论：设计层面的分歧欢迎先开 Discussion，不要直接写一大坨代码。

没有贡献者协议，没有 CLA。署名会出现在 commit 和 `THIRD_PARTY_NOTICES.md` 里。

---

## 安全说明

- Vault / Library 读取受分区与 ACL 约束；写入是否开启由 `writesEnabled` 控制。
- Control UI 是只读的，所有变更通过 Ask Agent 走工具，不直接写文件。
- API Key 在 UI 中只写不读（masked write-only），不回显。
- 外部文档锚点会保留原文引文；如涉及敏感内容，请自行控制 `mountedRoots` 范围。

## 已知限制

- 无 embedding：同义改写、跨语言模糊召回弱；`Deep` 依赖词项共现扩展与 rerank。
- 页面归并保守：断言多、页面少是默认行为（阈值可调）。
- Memory Scribe 目前是全量扫描 + 查重，不是文件级增量（ROADMAP 中）。
- 扫描版 PDF 的 OCR/VLM 仍是占位配置。
- 单维护者 + 来源未验证（provenance-invalid），升级前请备份 `~/.openclaw/memory-sag` 与配置。

## 开发与验证

```bash
npm install
npx tsc --noEmit && npx tsc -p tsconfig.ui.json --noEmit
TMPDIR=/tmp npx vitest run     # 注意：TMPDIR 在 ~/.openclaw 下会触发挂载保护
npm run build                  # 构建 Control UI bundle
```

当前基线：**42 个测试文件 / 473 个用例全绿**。

发布流程：源码在 `/Volumes/E/libercode/openclaw-memory-sag` 修改 → `npm run build` → `rsync dist/` 到运行目录 → 重启 Gateway。**不要在运行目录里直接改代码。**

## 许可

MIT。第三方组件许可见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。
