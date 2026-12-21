# memory-sag 用户手册

> 面向使用者：怎么装、它内部怎么运作、每个功能怎么用。
> 面向开发者的实现细节见 [README.md](../README.md) 与 [docs/ROADMAP.md](ROADMAP.md)。

- 插件 ID：memory-sag　版本：0.2.9
- 依赖：OpenClaw ≥ 2026.12.1，Node ≥ 22
- 平台：macOS / Linux / Windows，无原生编译依赖（node:sqlite + WASM jieba）

---

## 1. 它解决什么问题

OpenClaw 默认的记忆是「把对话切片存起来，按相似度捞回来」。适合闲聊，不适合当资料库：

- 捞回来的是一段对话，你不知道它是谁说的、依据哪份文件；
- 文件改了、挪了，旧引用看不出失效；
- 没有「这条结论是错的，我要更正/撤回」的动作。

memory-sag 把记忆拆成两层：

| 层 | 存什么 | 类比 |
|---|---|---|
| **Vault（私人知识库）** | 结构化条目：Page（页面）、Claim（断言）、Relationship（关系），每条可追证据 | 你自己的笔记本 |
| **Library（共享资料库）** | 外部文档：PDF、DOCX、PPTX、XLSX、EPUB、MD、HTML、TXT、JSON、YAML、CSV | 团队的文件柜 |

检索时两层一起搜，命中的每一条都能回溯到「哪份文件、第几行」。

---

## 2. 安装与启用

### 2.1 安装

```bash
# 从 npm / ClawHub
openclaw plugins install openclaw-memory-sag

# 或从本地源码
cd openclaw-memory-sag
npm install && npm run build && npm test
openclaw plugins install .
```

### 2.2 抢占记忆槽位（关键一步）

装完不等于启用。OpenClaw 的记忆由**槽位**决定，同一时刻只能有一个插件拥有：

```bash
openclaw config set plugins.slots.memory memory-sag
openclaw config validate
```

再确保插件本身是启用状态：

```bash
openclaw plugins enable memory-sag
```

> plugins.allow 只是权限白名单，**不负责加载**。真正开关是 plugins.slots.memory。

### 2.3 验证装好了

三种确认方式，从轻到重：

1. **Control UI 的「记忆」页**：应显示「记忆已唤醒 / Memory SAG」，四个页签（概览 / 记忆 / 梦境 / 设置）都能点开。
2. **插件自己的面板**：/plugin?plugin=memory-sag&id=overview，七个页面都在。
3. **Agent 里问答**：让它搜一条你知道的旧事，能带出处返回即正常。

### 2.4 卸载 / 回滚

```bash
openclaw config set plugins.slots.memory memory-lancedb   # 先切回原提供者
openclaw plugins disable memory-sag
```

数据不会被删，仍在状态目录下的 memory-sag/ 里（默认 ~/.openclaw/memory-sag/；若设置过 OPENCLAW_STATE_DIR 则以它为准），想彻底清掉需要手动删该目录。

---
## 3. 技术架构

### 3.1 总览

```
         Agent 工具调用 ─┐          Control UI（七页面板） ─┐
                        ▼                                 ▼
                ┌───────────────────────────────────────────────┐
                │  service.ts  注册 39 个工具 / 宿主契约适配      │
                └───────┬───────────────────────┬───────────────┘
                        ▼                       ▼
                ┌───────────────┐       ┌───────────────┐
                │ Vault 写入链路 │       │ Library 导入  │
                │ 分片→校验→原子 │       │ 解析→切块→索引│
                └───────┬───────┘       └───────┬───────┘
                        └───────────┬───────────┘
                                    ▼
                        ┌───────────────────────┐
                        │ 检索层 SAG2            │
                        │ jieba 分词 + FTS5 BM25  │
                        │   ↓ 重排器（rerank）    │
                        │   ↓ 失败则降级 bm25     │
                        └───────────┬───────────┘
                                    ▼
                带证据锚点的结果（intact/moved/changed/missing/unverified）
```

### 3.2 磁盘布局

以下以默认状态目录为例（未设置 OPENCLAW_STATE_DIR 时即 ~/.openclaw）：

```
<状态目录>/memory-sag/
├── registry.id                 # 本机唯一标识
├── registry.sqlite             # 有哪些 store、各自状态
├── library/
│   ├── library.sqlite          # 共享资料库索引
│   └── uploads/                # 上传的原始文件
└── stores/
    └── <storeKey>-<hash>/      # 每个 store 一个 vault
        ├── state.sqlite        # 条目、关系、证据、生命周期
        └── vault/              # 渲染出的 Markdown 与本地 Git 历史
```

**为什么用 SQLite + Markdown 双写**：Markdown 是人能直接读、能进 Git 的正文；SQLite 是检索与事务用的索引。两者由「五段式原子提交」保持一致，不会只写一半。

### 3.3 Vault：结构化记忆

三类实体：

- **Page**：一段有主题的正文（Markdown），可挂证据。
- **Claim**：一条可判真假的断言，带类型（事实 / 偏好）与状态（active / superseded / withdrawn）。
- **Relationship**：条目之间的关系（支持、矛盾、源自…），用于多跳检索。

**生命周期可逆**，这是它和普通记忆最大的区别：

| 动作 | 效果 |
|---|---|
| correct | 更正内容，旧版本留在历史里 |
| withdraw | 撤回，标记失效但**不删除** |
| supersede | 新条目取代旧的，旧的标记 superseded |
| merge | 合并重复条目，保留来源链 |

被推翻的结论会留着。这是刻意的：让后来的判断能看到「当初为什么错」。

### 3.4 Library：共享资料库

- 两条来源：**上传**（≤ 48 KiB 分片）与**挂载目录**（mountedRoots，只读）。
- 挂载目录受严格保护：realpath 校验、禁止指向文件系统根 / 家目录 / 系统目录 / 状态目录，越界直接拒绝。
- 上传文件解析为纯文本再切块（默认 512 字 / 重叠 80 字）进索引；原件留在 uploads/。
- **OCR 目前是预留位**：0.2.1 只做配置与连通性校验，扫描版 PDF 不会被识别，请先自行转文本。

### 3.5 检索：SAG2 三种模式

| 模式 | 做什么 | 什么时候用 |
|---|---|---|
| **Fast** | 分词 + FTS5 BM25，纯本地 | 记得关键词，要快 |
| **Deep** | Fast + 重排器精排 + 多跳扩展 | 只记得意思，要准 |
| **Match** | 结构化匹配（类型、状态、时间范围） | 要列清单，不要相似度 |

分词用 WASM 版 jieba（中文）+ Porter 词干（英文），每个分区（private / conversation）独立建 FTS5 临时表，互不串味。

重排器支持四路，按配置优先级降级：

1. host-decisions：用 OpenClaw 宿主自带的决策接口
2. rerank-http：任何 OpenAI / TEI / vLLM / Infinity 兼容的 /v1/rerank
3. jev-http：Zleap /v1/systemone
4. bm25-only：以上都不可用时的兜底，结果仍可用，但标记 degraded: true

### 3.6 证据锚点：五态

每条引用记录「哪份文件、起止行、内容哈希」。检索时重新核对：

| 状态 | 含义 |
|---|---|
| intact | 文件没动，行号对得上 |
| moved | 内容还在，位置变了 |
| changed | 那块内容被改过 |
| missing | 文件没了 |
| unverified | 没法核对（如远程源） |

非 intact 的引用会在 UI 上带警告徽章，不会静静消失。

### 3.7 与宿主的契约（排错必读）

memory-sag 是**记忆槽位的所有者**，必须满足宿主三条硬校验，否则 Control UI 会显示「记忆不可用 / 需要关注」：

1. **status 权限**：宿主做健康探测时用的是 authority.kind = host，不是 session。provider 必须接受这种调用，且不泄露内容。
2. **handle 形状**：必须提供 search / get / health / close 四个函数，外加 capabilities（sources 非空、pagination 布尔、candidates 与 candidates() 匹配、store 标记与 store() 匹配）。
3. **health 字段**：返回值里的 status 必须是 ready / degraded / unavailable 字符串——宿主只认这个，认不出就判为异常。

0.2.1 之前这三点都不满足，现已修复（见 docs/ 下的修复记录）。

---
## 4. 功能手册

### 4.1 七个页面

| 页面 | 用途 |
|---|---|
| **最近动态** | 按时间看新增/修改，判断最近记了什么 |
| **分类浏览** | 按类型看 Page / Claim / 关系，带 superseded、withdrawn 标记与来源链 |
| **外部文件库** | 上传、预览、查看解析状态；一键「沉淀为知识页」 |
| **检索** | Fast / Deep / Match 三档；Deep 会展示扩展词与每一跳 |
| **关联探索** | 力导向图（首屏 100 节点），点边看共同出现的原文片段 |
| **知识抄写员** | 从对话或外部源抽取知识的定时任务：启动 / 暂停 / 立即跑 / 修复 |
| **设置** | Stores、打分器与 OCR（含一键连通测试）、词表、Vault 与库状态、维护 |

另有「条目 / 文件详情页」（证据锚点、本体类型、时间线）和侧边栏「会话活动」。

> UI 是**只读优先**：写操作引导到 Agent（Ask Agent），避免在浏览器里误改权威数据。

### 4.2 工具清单（39 个，按用途）

| 用途 | 工具 |
|---|---|
| 检索 | sag_search / sag_lookup / sag_query_fts |
| 写入 | sag_remember / sag_record / sag_save_page / sag_publish_batch / sag_create_claim / sag_create_relationship / sag_annotate |
| 生命周期 | sag_correct / sag_withdraw / sag_lifecycle / sag_mutation / sag_history |
| 证据 | sag_evidence_read / sag_source_check / sag_reconcile_evidence / sag_relink |
| 库 | sag_library_list / sag_library_read / sag_library_attach / sag_library_attach_file |
| 探索 | sag_explore / sag_explore_evidence / sag_connections |
| 编年 | sag_timeline / sag_chronicle_day / sag_chronicle_since / sag_chronicle_last_seen |
| 抄写员 | sag_scribe_status / sag_scribe_plan_conversations / sag_scribe_finish_conversation |
| 结构 | sag_schema / sag_ontology / sag_records / sag_extract_section / sag_edit_body / sag_attach_file |
| 状态 | sag_status |

### 4.3 /learn

在主会话发 `/learn 记住：……`，会把这条内容交给当前记忆提供者（也就是 memory-sag）落成结构化条目。

### 4.4 维护任务

默认每天 **03:30**（宿主时区）跑一轮：清理过期分片、重建索引、重算锚点、写 Git 提交。可在「设置 → 维护」里手动触发或改时间。

### 4.5 梦境（Dreaming）

梦境不是这个插件实现的，是 OpenClaw 宿主的能力，但**配置归记忆槽位所有者**：宿主读 `plugins.entries.<槽位插件>.config.dreaming`，据此声明每日任务。memory-sag 从 0.2.2 起携带这段配置架构，所以记忆页的「梦境」设置可以正常编辑。

触发方式：宿主声明的一条自动化任务，默认 cron `0 3 * * *`，运行一次做三步——light（去重短期召回）、REM（找模式）、deep（只把达标条目写进 MEMORY.md）。DREAMS.md 是人读的梦境日记。

| 配置项 | 默认 | 说明 |
|---|---|---|
| enabled | true | 关掉后不再排期 |
| frequency | 0 3 * * * | 运行频率（cron） |
| timezone | 空（随宿主时区） | 排期时区 |
| model | 空（随默认模型） | 跑梦境用哪个模型 |
| phases.deep.minScore | 0.75 | 进 MEMORY.md 的最低分 |
| phases.deep.minRecallCount | 3 | 最少被召回次数 |
| phases.deep.minUniqueQueries | 3 | 最少不同查询数 |
| storage.mode | separate | 日记写 DREAMS.md 还是附带在报告里 |

想手动跑一次验证，用 `openclaw cron run <jobId> --force`；看结果看 `DREAMS.md` 末尾。

### 4.6 知识抄写员（Scribes）

抄写员是**后台的采集工**：按计划去读一个来源，把其中值得留下的东西整理成结构化条目存进知识库。它不回答问题，只负责把材料搬进来并整理好。

每个抄写员是一个独立任务，卡片将**调度状态**、**最近结果**与**当前执行状态**分开展示：

- **调度状态**：`定时已启用`（仅表示定时计划已开启，不代表此刻正在执行）、`已暂停`、`自动禁用`、`会话缺失 / 会话已归档`、`启动中`、`可启动 / 未启用 / 已完成`。
- **最近结果**：`上次失败`、`需关注`、`调度失败`、`启动中断`。注意宿主调度器返回 `ok` 仅代表回合结束，不等同于业务采集成功；运行历史中会区分「调度已完成」与抄写员报告的「上次业务失败 / 需关注」。只有新的运行完成后才会更新上次结果（无新内容也可以是正常完成）。
- **执行状态**：`排队中`、`执行中`（同一时刻仅允许一个抄写员执行，其余按队列等待）；请求已受理或已排队不代表已保存。

| 抄写员 | 读什么 | 前置条件 |
|---|---|---|
| 知识整合 | 已有的知识条目，找重复与可合并项 | 无 |
| 从对话中学习 | 会话记录，抽取值得长期留的结论 | 无 |
| 从 Memory 中学习 | 记忆库里的既有条目，提炼成知识页 | 无 |

> **梦境默认不会被学习。** 「从 Memory 中学习」默认只读 `MEMORY.md` 与当日笔记（`memory/YYYY-MM-DD.md`）。`DREAMS.md` 是可选的第三个来源（`sources: ["dreams"]`），默认不启用——梦境是给人读的叙事，不是事实来源。

| 从 Granola 中学习 | 会议记录服务 | 需先安装并登录 Granola |
| 从邮件中学习 | 邮箱 | 需 Composio 就绪并授权邮箱 |
| 从 Slack 中学习 | Slack 频道 | 需在「设置 → 渠道」接入 Slack |

#### 失败恢复与手动重试

| 场景 | 可用动作 | 说明 |
|---|---|---|
| 定时已启用，最近结果正常 | 暂停 / 立即运行 / 设置 / 查看会话 | 立即运行会经确认后额外执行一次 Agent 回合。 |
| 定时已启用，上次失败或需关注 | 暂停 / **重试一次** / 设置 / 查看会话；次级操作：**修复调度** | **重试一次**走确认对话框，沿用当前设置与已有进度通过原任务执行一次（实际读取来源并可能写入记忆；不重建会话、不重置检查点、不修改计划，也不保证回放原始窗口或全量重建）。 |
| 手动暂停 | 恢复 / 立即运行 / 设置 / 查看会话 | 保持现有单次运行语义，不会隐式重新启用定时计划。 |
| 自动禁用（连续失败触发保护） | **修复并启用** / 设置 / 查看会话 | 明确标识「自动禁用」，不提供重试绕过保护；需二次确认后恢复并启用。 |
| 尚无定时任务，一次性运行失败或启动中断 | **重新启动** / 设置 / 查看会话 | 打开启动配置对话框，保留可选一次性模式与全部设置，不显示不可点的修复按钮。 |
| 任务存在但会话缺失或已归档 | **修复调度** | 恢复已归档会话或重建会话绑定，不盲目创建新任务。 |

> **关于「修复调度 / 修复并启用」**：仅作为次级操作或结构异常恢复使用，均需二次确认。修复可能会恢复或重建会话、重新声明并启用任务、升级未手动编辑的旧运行说明，同时保留原调度计划、选项、自定义消息与工具限制；**修复不会立即执行一次运行**，取消无任何副作用。

> **守卫规则**：当依赖插件/渠道未就绪、当前处于只读模式或无写入权限、或任务已在排队/执行中时，卡片会自动禁用变更与运行按钮以防重复提交；「查看运行」「查看依赖」等只读入口保持可用。

卡片上标「不可用」的不是坏了，是依赖没装。点「查看依赖」会说明缺什么。

产出不会覆盖你的旧条目：一次抄写要么新增，要么走 `supersede` / `merge`，旧版本留在历史里。

### 4.7 知识页、断言、关系

三类记录不是三种叫法，是三种颗粒度：

| 类型 | 是什么 | 什么时候用 |
|---|---|---|
| **断言 Claim** | 一条可判真假的话，带证据、类型（事实/偏好）、状态（active / superseded / withdrawn） | 记一个结论、一个数字、一个偏好 |
| **知识页 Page** | 由若干断言组织成的一篇正文（Markdown），可挂证据与标题 | 一个主题够大到值得写成一篇东西 |
| **关系 Relationship** | 两条记录之间的有类型连接：支持 / 矛盾 / 源自 / 替代 | 需要多跳检索、需要看见条目间的冲突或依赖 |

**为什么分类浏览里知识页、关系是空的**：从断言往上长出来的东西不会自动出现。

- 新写入默认落成**断言**，问一句「记住 X」只会产生断言；
- **知识页**要在断言攒够、且有人（Agent 或抄写员「从 Memory 中学习」）把它们组织成篇时才生成；
- **关系**要显式建立（`sag_create_relationship`），或由抄写员合并重复项时自动产生。

所以「分类浏览 → 知识页」显示暂无记录是正常的，切到「断言」页签就能看到已有条目。

**断言从哪里来**（四条路径，没有自动捕获）

1. **Agent 写入**：`sag_remember`（一句话结论）、`sag_record`（结构化多字段）、`sag_create_claim`（带类型与证据）、`sag_publish_batch`（批量）。
2. **`/learn <内容>`**：宿主把正文交给当前记忆提供者落库。
3. **抄写员**：从对话、Memory 文件、邮件、Slack、Granola 抽取。
4. **浏览器**：不能直接写，所有写操作引导到 Agent。

不会因为你聊天就自动记一条——`recallGate` 即使设成 `live` 也只做召回注入，不写库。要记住就得有人显式调用写入工具或跑抄写员。

**关系为什么不会自己出现**：没有语义推断。两条断言即便讲同一件事，也不会自动连边；要么显式调 `sag_create_relationship` 指定 from / to / kind，要么由抄写员的合并动作产生。所以「关联探索」图里只有共享词形成的边，新库为空是正常的。


---

## 5. 配置速查

plugins.entries.memory-sag.config 下的常用项：

| 键 | 默认 | 说明 |
|---|---|---|
| writesEnabled | true | 关掉后所有写入被拒（只读模式） |
| operatorRead | true | 允许运营端只读访问 |
| scoring.provider | auto | auto / host-decisions / rerank-http / jev-http / bm25-only |
| scoring.baseUrl | 空 | 重排服务地址；空则用宿主决策或降级 |
| scoring.path | /v1/rerank | 兼容 OpenAI 的 /reranks 也可以 |
| scoring.model | BAAI/bge-reranker-v2-m3 | 换成你的重排模型名 |
| scoring.allowPrivateNetwork | false | 允许访问内网地址（自建重排器时才开） |
| library.maxUploadBytes | 52428800 | 单文件上限 |
| library.chunkChars / overlapChars | 512 / 80 | 切块大小与重叠 |
| library.mountedRoots | 空 | 只读挂载目录列表（id / path / label / stores / excludeGlobs） |
| recallGate.mode | off | off / shadow（只观察）/ live（自动注入召回） |
| maintenance.schedule | 30 3 * * * | 维护时间（cron） |

改配置后在「设置 → 打分器与 OCR → 一键测试连通」可立即验证，不必重启网关。

---
## 6. 常见任务

**记一条结论**
> 让它「记住：AGV 急停继电器型号是 XX，来源是那份规格书第 2 页。」

Agent 会落成 Claim 并挂证据；之后搜型号能带出处返回。

**把一份规格书变成可检索**
> 上传到「外部文件库」→ 看解析状态是否「就绪」→ 在检索页搜关键词验证。

**发现记错了**
> 让它 correct，而不是重记一条。

重记会让新旧两条并存，将来检索可能同时命中互相矛盾的版本。

**搜不到**
> 先看检索页返回的 backend。

- 是 bm25-only：重排器没连上，去设置页点连通测试；
- 是 rerank-http 还搜不到：换 Deep 模式或补关键词。

---

## 7. 排错

| 现象 | 原因 | 处置 |
|---|---|---|
| 记忆页显示「记忆不可用」 | 槽位没指向本插件，或插件未启用 | plugins.slots.memory 设为 memory-sag，再 plugins enable |
| 记忆页显示「需要关注」 | provider 契约不满足（见 3.7） | 升级到含修复的版本；旧版按 3.7 三条自查 |
| 检索结果 degraded: true | 重排器不可达 | 设置页测试连通；检查 baseUrl / key / 内网开关 |
| 上传大文件失败 | 超过 maxUploadBytes | 调大配置或先拆分 |
| 扫描版 PDF 搜不到 | OCR 未实现（Phase 3 预留） | 先做文本化再上传 |
| 挂载目录被拒 | 命中路径保护（根目录 / 家目录 / 系统目录） | 换一个具体的子目录 |
| 插件加载报 ERR_REQUIRE_ASYNC_MODULE | 0.2.0 的已知缺陷 | 升到 0.2.1 |

---

## 8. 边界与未实现

明确不做或还没做的，避免误期待：

- **OCR / VLM 扫描件识别**：配置项存在，但 0.2.1 无实现。
- **在线源抄写员**（Notion / GitHub / RSS）：界面占位，依赖缺失时显示不可用。
- **Document Fold 分层阅读**、完整 22 语言 i18n：Phase 3。
- **多用户权限体系**：目前是「本机使用者 + Agent」两级，没有跨人 ACL。

---

## 9. 路径速查

路径都相对于 OpenClaw 的状态目录（默认 `~/.openclaw`，若设置过环境变量 `OPENCLAW_STATE_DIR` 则以它为准）：

| 内容 | 路径 |
|---|---|
| 数据根 | `<状态目录>/memory-sag/` |
| 某个 store 的库 | `<状态目录>/memory-sag/stores/<storeKey>-<hash>/` |
| 共享资料库 | `<状态目录>/memory-sag/library/` |
| 插件安装位置 | `<状态目录>/extensions/memory-sag/` |

> 确认自己的状态目录：`openclaw doctor` 输出里的 `Shared state root` 就是它，也可以直接看环境变量 `OPENCLAW_STATE_DIR`。备份时整体拷走 `memory-sag/` 即可，它不依赖数据库以外的任何位置。
