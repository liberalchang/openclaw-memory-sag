# openclaw-memory-sag

**Evidence-backed structured memory for OpenClaw** — 中文优先、可溯源、可回滚。

[![version](https://img.shields.io/badge/version-0.3.15-blue)](https://github.com/liberalchang/openclaw-memory-sag/blob/main/docs/ROADMAP.md)
[![license](https://img.shields.io/badge/license-MIT-green)](https://github.com/liberalchang/openclaw-memory-sag/blob/main/LICENSE)
[![tests](https://img.shields.io/badge/tests-748%20passing-brightgreen)](https://github.com/liberalchang/openclaw-memory-sag/tree/main/tests)
[![openclaw](https://img.shields.io/badge/OpenClaw-%3E%3D%202026.12.1-6f42c1)](https://github.com/openclaw/openclaw)
[![node](https://img.shields.io/badge/Node-%3E%3D%2022-339933)](https://github.com/liberalchang/openclaw-memory-sag/blob/main/package.json)
[![platform](https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-lightgrey)](https://github.com/liberalchang/openclaw-memory-sag/blob/main/docs/USER-GUIDE.md)

**[用户手册](https://github.com/liberalchang/openclaw-memory-sag/blob/main/docs/USER-GUIDE.md)** · **[Roadmap](https://github.com/liberalchang/openclaw-memory-sag/blob/main/docs/ROADMAP.md)** · **[设计文档](https://github.com/liberalchang/openclaw-memory-sag/blob/main/docs/2026-12-03-memory-sag-design.md)** · **[第三方致谢](https://github.com/liberalchang/openclaw-memory-sag/blob/main/THIRD_PARTY_NOTICES.md)**

<table>
<tr>
<td><img src="https://raw.githubusercontent.com/liberalchang/openclaw-memory-sag/v0.3.11/docs/screens/browse-claims.png" alt="Vault 浏览" width="420"></td>
<td><img src="https://raw.githubusercontent.com/liberalchang/openclaw-memory-sag/v0.3.11/docs/screens/search-deep.png" alt="深搜索轨迹" width="420"></td>
</tr>
<tr>
<td align="center"><sub>Vault · 断言浏览与生命周期状态</sub></td>
<td align="center"><sub>Search · Deep 模式检索轨迹</sub></td>
</tr>
</table>

---

## 它解决什么问题

现在大多数「AI 记忆」是两种形态：把对话摘要塞进上下文，或把文本切块丢进向量库。两者都能让模型「知道点什么」，但都回答不了一个更基本的问题：

> **你是从哪儿知道的？依据是哪一句？什么时候改过？

没有这层，记忆就不是记忆，是幻觉的燃料。

`openclaw-memory-sag` 把记忆做成**可审计的断言**：每条 Claim 带 `attribution`，引用能回指到文件路径、行区间或外部文档片段；外部文件移动、改写、删除时，锚点进入 `moved / changed / missing` 状态并显式告警，而不是悄悄失效。

| | 摘要式记忆 | 向量库 | **memory-sag** |
|---|---|---|---|
| 能回答「出处是哪一句」 | ✗ | ✗（只有相似度） | ✓ 五态锚点 |
| 中文检索 | 取决于模型 | 取决于 embedding | ✓ jieba + FTS5/BM25 |
| 数据形态 | 模型上下文里 | 黑盒索引 | ✓ Markdown + SQLite，可读可打包 |
| 纠错与推翻 | 覆写 | 覆写 | ✓ correct / withdraw / supersede / merge，留痕 |
| 离线可用 | ✓ | 需模型 | ✓ 缺省纯 BM25，rerank 可选 |

### 为什么不直接用官方插件

| 方案 | 放弃的原因 |
|---|---|
| 官方 `knowledge` | 检索基座是 FTS5 `unicode61`，**不做中文分词**，句中的中文词几乎无法命中（上游 issue #205667，至今 OPEN）。实测 9 条中文 claim、6 个查询全部 0 命中，改配置解决不了 |
| 官方 `memory-lancedb` | 向量黑盒，以相似度代替出处；自动捕获规则很窄（长回复、含列表的回复会被丢弃），实际产出很低 |
| 纯 `MEMORY.md` | 无检索、无结构、无生命周期，几百行后模型自己都读不完 |

这不是说官方做得不好——它们服务的是「通用、英文优先、零配置」的场景。这个插件服务另一个场景：**中文、单机、需要出处、愿意付出一点运维成本**。

---

## 核心能力

- **双层存储** — `Vault`（分区 Markdown 页面/断言/关系，五阶段原子发布 + 本地 Git outbox + 生命周期）与 `Library`（用户级外部文档池，≤48 KiB 分片上传、只读 `mountedRoots`、Store/Agent ACL）。
- **SAG2 多跳混合检索** — `Fast` / `Deep` / `Match` 三档；WASM `jieba` 中文分词 + Porter stemming + 分区 FTS5；统一打分器支持 OpenAI/TEI/vLLM/Infinity `/v1/rerank`（如 `BAAI/bge-reranker-v2-m3`）、Zleap `jev-http`、宿主 `api.runtime.decisions`，自动降级 `bm25-only`。
- **五态证据锚点** — `intact / moved / changed / missing / unverified`，保留静态引文与告警徽章。
- **39 个 Agent 工具** — 检索、文件库、写入、证据、生命周期、Explore、chronicle、Scribes。
- **六个 Scribe 自动化** — Consolidation / Conversations / Memory / Mail / Slack / Granola；串行队列 + 启动宽限 + 幂等查重。
- **九个好用的 Skill** — `sag-recall`、`sag-capture`、`sag-ingest`、`sag-entities`、`sag-meeting-ingest`、`sag-source-ingest`、`sag-claim-consolidation`、`sag-correct`、`sag-automation`。
- **双语 Control UI** — `zh-CN` / `en`，只读浏览器（写操作统一走 Ask Agent）、拖拽上传、搜索轨迹、Explore 关系图、Scribes 卡片、在线 Settings、维护面板。

<details>
<summary><b>展开：支持的文档格式、界面页面与维护任务</b></summary>

**Library 格式**：PDF、DOCX、PPTX、XLSX、EPUB、Markdown、HTML、TXT、JSON、YAML、CSV。

**Control UI 页面**：`Recent` · `Browse` · `Library` · `Search` · `Explore` · `Scribes` · `Settings` · `Record/File Detail` · `Session Activity`。

**夜间零 LLM 维护**（默认 `30 3 * * *`）：Library 重扫、Vault `relink`、锚点重定位、chronicle 校准、Explore 摘要刷新。

</details>

---

## 快速开始

```bash
# 1. 安装
openclaw plugins install openclaw-memory-sag

# 2. 占用记忆槽位（kind: memory 的插件只加 allow 不会加载）
openclaw config set plugins.slots.memory memory-sag

# 3. 重启并验证
openclaw gateway restart
openclaw plugins list | grep memory-sag
```

打开 Control UI → 侧栏「记忆」，应当看到 `Recent` 页面与空库状态。

最小配置（`plugins.entries.memory-sag.config`）：

```json5
{
  "enabled": true,
  "config": {
    "writesEnabled": true,
    "scoring": { "provider": "bm25-only" },
    "library": { "mountedRoots": [] }
  }
}
```

接 rerank（可选，推荐；中文场景提升明显）：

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

字段全集、默认值与排错见 **[用户手册](https://github.com/liberalchang/openclaw-memory-sag/blob/main/docs/USER-GUIDE.md)**；Settings 页支持在线修改并测试连通性。

---

## 架构一览

```text
  Agent tools (39)        Control UI (read-only)        Scribes (6)
        │                        │                        │
        └────────────┬───────────┴────────────┬───────────┘
                     ▼                        ▼
              Feature API (TypeBox contract, 宿主校验)
                     │
        ┌────────────┴────────────┐
        ▼                         ▼
   Vault                     Library
   Markdown + SQLite         chunks + parsed text
   页面/断言/关系             PDF/DOCX/…
        │                         │
        └────────────┬────────────┘
                     ▼
      SAG2: jieba → FTS5/BM25 → 词项扩展 → rerank
                     │
                     ▼
      Evidence anchors（5 态：intact/moved/changed/missing/unverified）
```

设计取舍、数据模型与阶段规划见 **[设计文档](https://github.com/liberalchang/openclaw-memory-sag/blob/main/docs/2026-12-03-memory-sag-design.md)**。

---

## 站在哪些项目肩上

这个插件不是凭空造出来的。**架构借鉴与代码移植在 [THIRD_PARTY_NOTICES.md](https://github.com/liberalchang/openclaw-memory-sag/blob/main/THIRD_PARTY_NOTICES.md) 中逐项列明**，主干如下：

| 来源 | 借用了什么 | 许可 |
|---|---|---|
| [OpenClaw `@openclaw/knowledge`](https://github.com/openclaw/openclaw) 2026.12.1 | 双 Worker 隔离、五阶段原子发布、ontology 分类、Control UI 骨架、Scribes / 生命周期 / 维护 / chronicle 模块的移植基础 | MIT |
| [Zleap-AI `SAG-Wiki`](https://github.com/zleap-ai/SAG-Wiki) | 中英混合索引管线、SAG2 V10 多跳检索、句内 `TermScore` 扩展、种子锁定的 rerank/决策打分架构 | MIT |
| `gbrain` | ontology 分类与 subject 推断模式 | MIT |
| [`jieba-wasm`](https://github.com/fengkx/jieba-wasm) | 浏览器/Node 通用的中文分词 | MIT |
| `unpdf` · `typebox` · `yaml` · `marked` · `dompurify` 等 | 文档解析与 UI 基础库 | MIT / Apache-2.0 / ISC |

如果你在这些项目里看到熟悉的影子，那不是巧合——**是它们让这个插件有可能在几周内成形**。

---

## 版本演进与验证状态

当前版本 `0.3.15`，核心链路已在真实 OpenClaw 环境中完成验证并稳定运行：

- **0.3.15（安全边界加固 MCP06）**：`before_prompt_build` 记忆索引钩子不再写入高信任 `prependSystemContext`，统一降级为 `prependContext` 并以 `<memory_index trust="untrusted">` 显式不可信数据边界包裹，全角中和尖括号并剥离零宽/bidi 控制字符，补齐缓存版本前缀与回归测试。
- **0.3.14（OpenClaw 2026.12.x SDK 适配）**：`MemoryPluginCapability` 类型迁至 `openclaw/plugin-sdk/core`（移除待退役的 `memory-host-core` 引用）；状态目录优先读取 `api.runtime.state.resolveStateDir()`；`before_prompt_build` 适配只读冻结事件与 `currentUserMessage`；`toolPluginMetadataSymbol` 回退符号与宿主对齐；移除文档早期 beta 说明。
- **0.3.11–0.3.13**：分离服务停止与永久销毁（停止后重启自动重建运行时、消除并发销毁死锁、换调度器自动取消旧维护任务）；失败后的抄写员支持直接重试而不重建调度（修复调度转为二次确认的次级操作）。
- **0.3.6–0.3.8**：召回内容增加不可信边界；钩子在插件代际释放后静默退场，不再产生 disposed 异常。
- **0.3.3–0.3.5**：修复工具回执 `undefined` 字段、XLSX 列引用与稀疏行上限、Library 词表 ACL 越权。
- **0.3.x 规模化改造**：Explore 图实现分层加载（LOD 集群 / 下钻 / 深度限制 / 边证据）、断言入图与共享权重、自适应阈值、紧凑载荷与布局缓存；Browse 与 Recent 迁至 SQL 层分页筛选。

---

## 一起做

> 一个人的精力有限。这个项目从设计到实现基本由一个人完成，能走到今天靠的是上游开源项目和几个愿意试错的朋友。

如果你觉得「记忆必须能说出出处」这件事值得做，欢迎加入。**最需要的帮助（按优先级）**：

1. **真实使用与挑错** — 装上跑一周，把「搜不到 / 搜错 / 卡片显示不对」的场景连日志一起开 issue。这类反馈比任何 PR 都值钱。
2. **冷启动与并发压测** — Windows / Linux / 低内存机器的冷启动记录，多 Scribe 同时触发的内存曲线。
3. **检索评测集** — 一批中文 query + 期望命中，用来量化 BM25 / rerank / 多跳各自的贡献，而不是靠感觉调参。
4. **OCR / VLM 扫描件** — Phase 3 空白区，配置项存在但没有真实实现。
5. **文档与翻译** — 用户手册、FAQ、英文润色、`zh-CN`/`en` 之外的 i18n。
6. **代码** — 契约回归测试、Control UI 性能、万级文件库吞吐。

**怎么提**

- **Issue**：OpenClaw 版本、插件版本、复现步骤、期望 vs 实际；日志请删掉密钥。
- **PR**：小而聚焦，一次一件事；改动涉及工具输出时，请附 `Check(contract...)` 断言——这个项目已经因为「字段悄悄丢了」栽过一次。
- **设计分歧**：先开 Discussion，不要直接写一大坨代码。

没有 CLA。署名会出现在 commit 与 `THIRD_PARTY_NOTICES.md` 里。

---

## 安全与限制

**安全**

- Vault / Library 读取受分区与 ACL 约束；写入由 `writesEnabled` 控制。
- Control UI 只读，所有变更通过 Ask Agent 走工具，不直接写文件。
- API Key 在 UI 中 masked write-only，不回显。
- 锚点会保留原文引文；敏感内容请自行控制 `mountedRoots` 范围。

**已知限制**

- 无 embedding：同义改写、跨语言模糊召回弱；`Deep` 依赖词项共现扩展与 rerank。
- 页面归并保守：断言多、页面少是默认行为（阈值可调，见 Roadmap）。
- Memory Scribe 是全量扫描 + 查重，不是文件级增量。
- 扫描版 PDF 的 OCR/VLM 仍是占位配置。
- 升级前建议备份 `~/.openclaw/memory-sag` 与配置。

---

## 开发

```bash
npm install
npx tsc --noEmit && npx tsc -p tsconfig.ui.json --noEmit
TMPDIR=/tmp npx vitest run     # TMPDIR 设在 ~/.openclaw 下会触发挂载保护
npm run build                  # 构建 Control UI bundle
```

基线：**67 个测试文件 / 748 个用例全绿**。

发布流程：在源码仓库修改 → 提测试 → `npm run build` → 打包 → `clawhub package publish` → 本机 `openclaw plugins install` → 重启 Gateway。**不要在运行目录里直接改代码。**

## 许可与致谢

MIT。第三方组件与移植来源见 [THIRD_PARTY_NOTICES.md](https://github.com/liberalchang/openclaw-memory-sag/blob/main/THIRD_PARTY_NOTICES.md)。

感谢 OpenClaw、Zleap-AI、gbrain、jieba-wasm 以及所有提交 issue 与试错的人。
