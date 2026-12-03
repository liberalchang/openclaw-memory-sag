# `openclaw-memory-sag` 架构与产品设计文档

> **文档状态**：已批准（2026-12-03，正式进入 Phase 1 实施计划）  
> **适用范围**：`D:\libercode\liber_openclaw\plugins\openclaw-memory-sag`  
> **参考基线**：OpenClaw `extensions/knowledge`（`>= 2026.12.1`）与 Zleap-AI `SAG-Wiki`（`v0.4.6` / `sag2_v10`）

---

## 1. 文档元信息与定位

| 属性 | 约定值 | 决策来源 |
| :--- | :--- | :--- |
| **npm 包名** | `openclaw-memory-sag` | 用户已确认 |
| **Plugin Manifest `id`** | `memory-sag` | 用户已确认（与官方 `memory-core` / `memory-lancedb` / `memory-wiki` 对齐） |
| **Plugin `kind`** | `"memory"`（独占 `plugins.slots.memory`，无伴生模式） | 用户已确认（对标 `knowledge`） |
| **Agent 工具前缀** | `sag_*`（如 `sag_search`、`sag_remember`、`sag_record`、`sag_library_list`） | 用户已确认 |
| **目标宿主与运行时** | `openclaw >= 2026.12.1`，Node `>= 22`，ESM + TypeScript `5.8+` | 设计默认决策（对齐当前 OpenClaw 插件 SDK 契约） |
| **License** | `MIT` | 用户已确认（与仓库现行脚手架及参考项目一致） |
| **分发与演进目标** | 优先发布至 **ClawHub 供社区零门槛跨平台安装**；代码规范、安全模型与目录契约对齐 OpenClaw 官方标准，**后续提交作为 OpenClaw 官方插件** | 用户已确认 |

---

## 2. 背景、意图与为什么做（Intent & Why）

### 2.1 痛点与需求起源
用户期望在 OpenClaw 中拥有一套与官方 `extensions/knowledge` 同等完善的长期记忆与知识检查体验（结构化实体/声明/关系记忆、只读 Control UI 浏览器、Ask 修正对话框、聊天侧边栏 `Session Activity`、多 Agent Store 隔离与自动化 Scribe 沉淀），同时**扩展支持用户上传与挂载自己的外部文件知识库**（PDF、Office、Markdown、代码等）。

然而，对官方 `extensions/knowledge` 与 `Zleap-AI/SAG-Wiki` 的源码对比分析表明：
1. **官方 `knowledge` 的短板**：
   - **中文检索能力弱**：SQLite FTS5 采用 `tokenize='porter unicode61 remove_diacritics 2'`，对英文词干友好但对中文只能按单字切分，缺乏词级分词与专名组合处理；
   - **检索深度有限**：主检索仅做单轮 BM25（附带可选 1 轮 `Recall Gate` 页面过滤），缺乏跨文档多跳推理与自动关键词扩展；
   - **外部文档支持弱**：面向人工或 Scribe 写入的结构化 Markdown 记录，缺乏开箱即用的多格式文件（PDF/DOCX/XLSX/PPTX/EPUB）零 LLM 解析、结构切片与原文变更重定位能力。
2. **`Zleap-AI/SAG-Wiki` 的互补优势**：
   - **零 Embedding、零 LLM 建库**：通过 `jieba` 分词、Contentless FTS5 倒排、精确 `SourceSpan` 定位与加权 BM25 Top-K 数学剪枝实现秒级入库；
   - **SAG2 V10 多跳检索**：在检索期结合决策模型/Reranker 评分与句内查询共现统计词项扩展，解决跨文档多跳证据串联；
   - **原位文档增强能力**：多格式文档零 LLM 解析、SHA-256 + 词级 LCS 五态锚定重定位、纯本地 TF-IDF 关联图（Explore）与按需分层折叠阅读。
3. **技术路线高度收敛**：两套系统都不依赖离线 Embedding 与重型向量/图数据库，不约而同采用 **“本地 SQLite FTS5/BM25 初筛 + 在线 Decision/Reranker 概率评分”** 架构，天然适合融合为同一插件内核。

---

## 3. 目标、非目标与反目标（Goals, Non-Goals, Anti-Goals）

### 3.1 目标（Goals）
1. **完整对标 `knowledge` 交互与记忆能力**：独占 `memory` slot，提供结构化记忆 Vault（Page/Claim/Relationship/Lifecycle/Temporal/Local Git）、Control UI 主页面与聊天 `Session Activity` 面板，支持 `zh-CN` 与 `en` 双语一等内置。
2. **双层统一知识库（Vault + Shared Library）**：结构化记忆层 (`vault/`) 按 Store/Agent 隔离，外部文件层 (`library/`) 采用**用户（宿主）级共享池 + 可选 Store 白名单过滤**（一份文件只传一次、只建一次索引，默认对全部 `owner-private` Store 共享可读，支持为单文件或挂载目录指定可见 Store）；零 LLM 秒级建索引、检索统一穿透两层，并支持通过 Ask/工具按需将外部文档关键结论沉淀为带精确行号证据的 Page/Claim。
3. **SAG2 V10 中文检索引擎与本地赋能**：完整移植跨平台 WASM `jieba` 中文分词、Contentless FTS5 + 数学剪枝 BM25、SAG2 V10 多跳检索、五态锚定证据重定位与纯本地 TF-IDF 文档关联图（Explore）。
4. **可插拔打分器（`Scorer`）与零报错降级**：`auto` 模式下**优先使用插件显式配置的第三方 `/v1/rerank`（如 SiliconFlow / Jina / Cohere / Voyage / vLLM / Infinity / TEI / Xinference / `llama.cpp --reranking` 跑 `bge/gte-reranker`）或 Zleap `/v1/systemone`**，插件未配置端点时自动复用宿主 `api.runtime.decisions`（官方 Rerank / OpenRouter Jev / TypeSafe Jev & Kev / OpenAI & Gemini Decisions / 本地 ONNX）；均未配置或调用超时时无报错平滑回退 `fast` 本地中文 BM25。
5. **满足 ClawHub 与官方 PR 标准**：纯 TypeScript/Node 实现、无后台二进制下载、严格 SSRF/DNS-pinning 防护、严格分区隔离与撤回墓碑保护。

### 3.2 非目标（Non-Goals）
- **不引入离线向量库或外部图数据库**：不使用 LanceDB、Qdrant、Milvus、Neo4j 或 Elasticsearch，不强制本地运行 Embedding 模型。
- **不在文件上传/挂载时自动调 LLM 拆解成 Page/Claim**：外部文件保持零 LLM 秒级入库与原位精确引用，结构化沉淀按需触发。
- **不捆绑或自动下载 Python/Docling 或 Rust `sag` 守护进程**：保证 ClawHub 零编译安装与官方仓库规范；扫描型 PDF OCR/VLM 作为 Phase 3 可选外置 HTTP 端点。
- **不在 Control UI 提供记录直接编辑/删除表单**：遵循 `knowledge` 只读检查边界，一切记忆改动通过 Ask 对话框回交 Agent 工具执行。
- **不内置飞书渠道或飞书在线源**：Phase 3 在线源保持可插拔、按需启用（如 Notion/GitHub/RSS/语雀等）。
- **不额外暴露独立外部 HTTP/MCP 服务端口**：所有对外能力由 OpenClaw Gateway 宿主统一承载。

### 3.3 反目标（Anti-Goals — 即使功能可用也视为失败）
- 同步 SQLite、Local Git 或大文档解析阻塞 Gateway 主线程，或在多轮对话中无故改写 System Prompt 前缀破坏 LLM KV-Cache。
- 已撤回（`withdrawn`）、已过期、依赖无效或跨分区（`private` vs `conversations/<sessionId>`）/跨 Store 的记录通过检索、Explore 边、时间线或文件链接泄漏。
- 未配置 Rerank/Decision 模型或远程打分器故障超时时阻断检索或对话流程。
- 未经 DNS-pinning 的外部 HTTP 请求导致 SSRF / DNS Rebinding、挂载目录符号链接逃逸根目录、索引 `.env`/`*.key` 等密钥文件，或静默覆盖用户手工编辑的 Markdown 文件。

---

## 4. 硬性技术约束（Constraints）

1. **宿主 SDK 契约（`openclaw >= 2026.12.1`）**：
   - **公开类型 SDK**：仅直接导入 OpenClaw 官方公开类型化子路径：`openclaw/plugin-sdk/feature-plugin`、`openclaw/plugin-sdk/feature-contract`、`openclaw/plugin-sdk/control-ui`、`openclaw/plugin-sdk/decisions`、`openclaw/plugin-sdk/plugin-entry`、`openclaw/plugin-sdk/tool-plugin`、`openclaw/plugin-sdk/resource-profile`、`openclaw/plugin-sdk/routing`。
   - **`Private-local` 运行时隔离（设计师决策 Call）**：经核查 OpenClaw `2026.12.1` `sdk-subpaths.md` 与 `package.json`，`sqlite-worker-runtime`、`process-runtime`、`text-utility-runtime` 属于 `Private-local`（发布包剔除 `.d.ts`，且 `process-runtime` 的 `createPluginRuntimeProcessEntrypoint` 依赖 OpenClaw 核心硬编码的 `pluginRuntimeProcessManifest`，无法识别 ClawHub 第三方插件）。因此 Phase 1 在内部抽象层 `src/host-compat/` 下自实现轻量原语（`node:worker_threads` + `openclaw.build.workerEntries`、本地 `node:sqlite` Kysely/事务封装与本地 UTF-16 字素截断），保证 **ClawHub 独立包零冲突运行**；未来 Phase 3 提交官方 PR 进入 `extensions/` 时可无缝切换回核心内部导出。
   - Node `>= 22`，依赖运行时内置 `node:sqlite`（`DatabaseSync`）、`node:worker_threads`、`node:async_hooks`、`undici`。
2. **Manifest 与热重载约束（`openclaw.plugin.json` & `src/index.ts`）**：
   - `openclaw.plugin.json` 声明 `id: "memory-sag"`、`kind: "memory"`、`categories: ["memory"]`、`activation.onStartup: true`、`reload: { turnHandover: true }`；`reload.noopPrefixes` 按 OpenClaw 契约在 `src/index.ts` 中传给 `definePluginEntry`，覆盖以下 3 棵运行时可编辑配置树：
     `["plugins.entries.memory-sag.config.stores", "plugins.entries.memory-sag.config.scoring", "plugins.entries.memory-sag.config.library"]`
     （保证管理员在 Control UI 修改 Store 成员、评分端点或外部库挂载目录时进程内热生效，不中断全网关）。
   - `controlUi.entry` 与 `controlUi.styles` 必须为带内容哈希的预构建产物路径，并在 `package.json` 声明 `openclaw.controlUi` 与 `openclaw.build.workerEntries`。
3. **网络安全与 SSRF 防护**：
   - 插件内所有外部 HTTP 调用（直连第三方 `/v1/rerank`、Zleap `/v1/systemone`、OpenAI `/v1/decisions`、Phase 3 OCR/VLM）必须通过基于 `undici` + `dns.lookup` 自定义 `connect` hook 的 **DNS-pinning Client** 发起。
   - IP 校验使用 `node:net.BlockList`，显式覆盖 IPv4 私网/回环/CGNAT/链路本地与 IPv6（含 `::ffff:` mapped-IPv6 写法）。
   - `allowPrivateNetwork` 默认 `true`（兼容用户本地自建 `vLLM` / `TEI` / `Infinity` / `llama.cpp` / `Kev`），关闭时严格拒绝任何回环或私网解析结果，并限制重定向次数（`<= 3`）且每次重定向重检目标。API Key 严禁出现在日志、错误回显或 URL Query 中。
4. **许可证与合规**：
   - 插件自身采用 `MIT` 协议；随包维护 `THIRD_PARTY_NOTICES.md`，清晰标注受 OpenClaw `extensions/knowledge`（MIT）与 Zleap-AI `SAG-Wiki`（MIT）启发的算法/设计及所使用的开源解析/分词依赖许可（仅允许 `MIT`、`Apache-2.0`、`ISC`、`BSD` 等宽松许可）。

---

## 5. 架构方案对比与选定结论（Approaches）

在架构讨论阶段共评估了 3 套方案，并由用户最终选定 **方案 A**：

| 维度 | **方案 A：全原生 TypeScript 架构（已选定）** | 方案 B：TS 壳 + 托管原生 `sag` Rust 守护进程（已放弃） | 方案 C：自编译 Rust→WASM 核心 + TS 层（已放弃） |
| :--- | :--- | :--- | :--- |
| **实现方式** | 沿用 `knowledge` 插件骨架（Worker + `node:sqlite` + 原生 Control UI），将 SAG2 引擎、WASM `jieba`、多格式 JS 解析、锚定重定位与 Explore 图以 TS 实现进 Worker | TS 负责 UI/Memory 接口，由插件拉起 `@zleap-ai/sag` 二进制进程管理索引与检索 | 将 Rust 分词/切片/扩展词编译为自维护 WASM，其余由 TS 编写 |
| **分发与官方收录** | **纯 npm/TS 包，ClawHub 零门槛全平台安装**；与官方 `extensions/` 完全同构，提交官方 PR 阻力最小 | 需多平台预编译二进制与常驻后台进程管理，极难通过官方插件代码与安全审核 | 需维护跨平台 Rust + `wasm-pack` 工具链，违背 OpenClaw 全仓纯 TS 规范 |
| **安全与一致性** | 单 Store 统一强制执行 `private`/`conversation` 分区边界、撤回墓碑与传递依赖裁剪，零双库漂移 | `sag` 进程不感知撤回墓碑与会话权限，双库同步易引发已撤回/越权记忆泄漏 | SQLite、文件监听、C 扩展无法入 WASM，仍需 TS 重写存储与检索调度 |
| **取舍代价** | 需用 TS 完整重写 SAG2 检索核心；十万级超大文件库极限吞吐略逊于原生 Rust，但对个人/团队万级资料库与对话记忆完全充足 | 进程清理、端口占用、Windows 文件锁及协议桥接复杂 | 仅复用少量纯计算逻辑却引入长期构建复杂度 |

> **选定结论**：采用 **方案 A**，同时在内部将 `DocumentParser` 与 `Scorer` 抽象为标准接口，确保未来若有更高性能或专用 OCR 需求时可无缝插入外部增强端点而不改动主干架构。

---

## 6. 详细子系统架构设计

### 6.1 进程/线程分层、多库管控与权限模型

#### 1) 三类 Worker 运行时拓扑

```mermaid
flowchart LR
  subgraph Main["Gateway 主线程 (Plugin Runtime)"]
    SVC["service.ts / Feature Handlers / MemoryProvider"]
    HK["Hooks (KV-Cache 索引 / Recall Gate)"]
    MNT["Maintenance 定时维护"]
    ACL["access.ts (Audience / Grant 实时鉴权)"]
    POOL["stores.ts + store-runtime.ts (联邦检索与队列)"]
    RC["registry-client.ts"]
    LC["library-client.ts"]
    SC["storage-client.ts"]
  end

  subgraph RegW["Registry Worker (worker_threads)"]
    REG["registry.sqlite (Store 映射/授权/Cutover/维护状态)"]
  end

  subgraph LibW["Library Worker (单实例用户级共享外部文件引擎)"]
    LB["LibraryScanner + DocumentParser + 512/80 切片"]
    LDB["node:sqlite DatabaseSync (library.sqlite)"]
    LRET["library Contentless FTS5 + Explore 摘要"]
    LLW["LiveState (挂载目录 fs.watch + 150ms 合并)"]
  end

  subgraph StoW["Storage Worker (每活跃 Vault Store 1 线程)"]
    KS["Vault Storage Engine"]
    VL["RealVault + VaultScanner (两级增量缓存)"]
    DB["node:sqlite DatabaseSync (state.sqlite)"]
    PF["PublicationFiles (无覆盖原子落盘)"]
    GIT["GitHistory (隔离 Local Git)"]
    RET["SAG2 V10 + 分区 FTS5 + Explore + Anchor"]
    LW["LiveState (Vault fs.watch + 150ms 合并)"]
  end

  SVC --> ACL --> POOL
  HK --> ACL
  MNT --> POOL
  POOL --> RC -->|"MessagePort"| RegW
  POOL --> LC -->|"MessagePort + 8B SharedArrayBuffer"| LibW
  POOL --> SC -->|"MessagePort + 8B SharedArrayBuffer"| StoW
  LLW -.->|"changed 事件"| LC
  LW -.->|"changed 事件"| SC
```

- **为什么拆进三类 `worker_threads`**：彻底隔离 `node:sqlite` (`DatabaseSync`) 同步阻塞 I/O、多格式文档解析与全树扫描、SHA-256 校验、Local Git `spawnSync` 以及递归 `fs.watch` 初始化对 Gateway 主事件循环的阻塞；同时把外部文件 `Library Worker` 独立为宿主级单实例，避免多 Agent 场景下重复存储与重复解析同一份资料。
- **SDK 路径转发**：主线程调用 `sdkUrls()` 仅转发 Worker 所需的公开 SDK 子路径（`openclaw/plugin-sdk/feature-contract`、`openclaw/plugin-sdk/routing`），Worker 自身入口由 `openclaw.build.workerEntries` 声明并通过标准 `node:worker_threads` (`new Worker(workerUrl, { workerData })`) 拉起，不依赖核心内置 `pluginRuntimeProcessManifest`。
- **单通道与空闲休眠**：共享同一物理 Store 的所有 Agent 共用唯一 `StoreRuntime`，`Library Worker` 与每个 `StoreRuntime` 各自通过 `enqueue()` 严格串行化；Worker 常驻期间调用 `worker.unref()`，仅在有在途请求时 `ref()`；`getResourceProfile() === "lean"` 且无活跃监听器的 Worker 空闲 **60 秒** 后自动 `terminate()`，下次请求透明拉起。

#### 2) 跨线程同步鉴权（`SharedArrayBuffer + Atomics`）
- 权限状态与 `memoryAudience` 裁决严格保留在 Gateway 主线程，Worker（包含 `Storage Worker` 与 `Library Worker`）仅拿到本次调用解析出的 `scope`（`private` 或 `conversations/<sessionId>`）、`storeKey` 与 `agentId`。
- 主线程在发往 Worker 前通过 `AsyncLocalStorage.snapshot()` 捕获调用者上下文；当 Worker 在扫描、水合或原子落盘关键节点调用 `access.assertCurrent()` 时，通过 8 字节 `Int32Array(SharedArrayBuffer)` 发送 `assert` 消息并调用 `Atomics.wait(signal, 0, 0, 120_000)` 同步阻塞，由主线程在原上下文复核权限/Store 绑定是否变更并 `Atomics.notify` 唤醒；若被撤销则 Worker 立即抛出 `AUTHORITY_REVOKED` 中止操作。

#### 3) 物理目录布局、多 Store 管控与用户级共享 Library ACL
- 根目录：`<OPENCLAW_STATE_DIR>/memory-sag/`
  - `registry.sqlite` + `registry.id`（防外部清空哨兵）
  - `library/`（**用户/宿主级统一共享外部文件池**）
    - `library.sqlite`（外部文件注册、切片、Contentless FTS5、二进制文本快照与探索摘要）
    - `uploads/<fileId>/<sanitizedFilename>`（前端/工具分块上传文件的物理归档目录）
  - `stores/<vaultId>/`（**按 Store 隔离的结构化记忆库**）
    - `state.sqlite`（**严格置于 `vault/` 之外**，短连接用完即关，每次打开校验 `realpath`/非符号链接/`nlink === 1`/`dev:ino`）
    - `vault/`（`private/` 与 `conversations/<sessionId>/` 物理分区，含 `vault.json`、`artifacts/`、`.knowledge-history/` 与 Local Git）
- **延迟创建与无重启 Cutover**：Store 仅在 Agent 首次授权读写时按需创建；Control UI 巡检或 `status` 检查永不自动建库。管理员变更 Agent 的 Store 归属、评分配置或 Library 挂载目录时，分别触发对应 `Cutover`（`Fence → Drain → Apply → RetireUnused`）或 `Library Worker` 热重配置，借助 `reload.noopPrefixes` 实现进程内零网关重载热生效。
- **ACL 规则与管理员前端护栏（用户已确认）**：
  - 所有 Agent Tools **禁止接受** `store`、`agent`、`scope` 或越权磁盘路径参数，身份完全由宿主 `memoryAudience` 决定。
  - `owner-private` 访问所属 Store 的 `vault/private`，并可读共享 `library/` 中「未设白名单限制」或「白名单包含当前 `storeKey`/`agentId`」的文件与挂载目录；`conversation` 默认访问 `conversations/<sessionId>`（**默认完全不可见 `library/`**），仅当业主授予该会话 `ConversationGrant`（`read` 或 `read-write`）时才实时提升至 `private`（`read` 时所有写工具与提示词写引导均关闭）。
  - Control UI（Operator）需要 `operator.read`（及以上）+ `operatorRead: true`，多用户共享 Gateway 强制 `operator.admin`；Operator 仅可见 `private` 分区，不可浏览任何隔离 `conversation` 分区。
  - **Control UI 管理员在线配置与 3 道硬安全护栏**：允许 `operator.admin` 在 Control UI 直接管理 `stores`、`scoring.*`（含测试连通）、`library.maxUploadBytes` 与 `library.mountedRoots`，同时强制执行以下硬护栏以符合官方安全审计标准：
    1. **凭据只写不回显 + SSRF 校验**：`scoring.apiKey` / `ocr.apiKey` 保存后前端仅见掩码，绝不向浏览器明文回显；任何 `baseUrl` 变更强制经 `BlockList` + DNS-pinning 验证；
    2. **本机挂载危险路径硬拒 + 可选基路径锁定**：UI 增改 `mountedRoots` 必须具备 `operator.admin` 权限并经过显式安全确认弹窗；代码层硬编码永久拒绝系统根/家目录根/密钥目录（如 `/`、`C:\`、`~` 用户主目录根、`~/.ssh`、`~/.aws`、`$OPENCLAW_STATE_DIR`、`/etc`、`/proc`、`/sys`、`C:\Windows`）；若宿主机管理员在 `openclaw.json` 配置了 `library.allowedMountBases`，则 UI 仅允许挂载其白名单子目录；
    3. **只读与防逃逸**：所有 `mountedRoots` 绝对只读、通过 `realpath` 拒绝任何符号链接逃逸，并硬编码忽略 `.env`/`.env.*`/`*.pem`/`*.key`/`id_rsa*`/`credentials.json`/`auth.json`/`.git/`/`node_modules/`。

---

### 6.2 双层统一存储模型（Vault + Library + SQLite）

#### Layer 1：结构化记忆层（`vault/`）
完全继承并兼容 OpenClaw `knowledge` 的结构化记忆语义（记录格式标识 `memory-sag-record-v1`）：
1. **三大记录形态与默认本体**：
   - **Page**（默认 19 类，归入 `entity / concept / media / temporal / annotation` 5 大原语）：承载主题当前状态与正文；支持页内 `State` 实时演化；采用连接度 90 分位 Hub 判定（Hub 页正文上限 **12,000** 字符，普通页 **24,000** 字符，超限拦截并引导 `sag_extract_section` 拆页）。
   - **Claim**（存 `claims/`，`claim_kind`: `fact | preference | decision | commitment | event | belief`；`assertion_origin`: `source | user_belief | agent_inference`）：独立证据支撑的原子断言，支持 `entities[]`、`owner`、`due_at`、`subject_hint`、`dependencies[]`。
   - **Relationship**（存 `relationships/`，默认 19 种有向边如 `works_at / leads / supports / attended / discusses / supersedes` 等）：带独立证据与正文笔记。
   - **自定义本体**：支持 `<partition>/ontology.yaml` 扩展类型与字段，写操作通过 `expectedOntologyFingerprint` 围栏防结构漂移。
2. **严密生命周期与 5 阶段原子发布**：
   - 支持 `active | superseded | withdrawn | merged` 四态及 `lifecycle_change` 审计；区分 `sag_correct`（原子生成替换并取代原件）、`sag_supersede`（用已有现行 Claim 批量取代旧 Claim，支持撤销）、`sag_withdraw`（不可逆写墓碑防止外部恢复旧文件复活）、`sag_merge / sag_unmerge`（精确记录增量以便无损反合并，读路径自动重定向）。
   - 写入沿用 **5 阶段无覆盖协议**：`prepare`（乐观锁 `expectedRevision + expectedHash` / 本体指纹 / 依赖 / 预算）→ `accept`（短事务写 `mutations` 幂等槽）→ **锁外无覆盖安装**（旧文件先移入 `.knowledge-history/` 再核对内容，新文件 `O_CREAT|O_EXCL|O_NOFOLLOW + fsync` 写暂存后 `linkSync` 硬链接，冲突即封存 `before/proposed/displaced` 不覆盖）→ `settle`（更新检查点、历史、墓碑、`session_activity` 与 `git_jobs` 发件箱）→ **锁外隔离 Local Git 提交**（独立临时 index + `hash-object --no-filters` + 单次 ref transaction）。

#### Layer 2：外部文件知识库层（用户级共享 Library 池 `library/`）
为避免多 Agent 场景下重复上传和重复索引同一批资料，插件在 `<OPENCLAW_STATE_DIR>/memory-sag/library/` 下维护**用户（宿主）级共享外部文件池**（由单实例 `Library Worker` 托管），同时支持按文件或挂载目录设置可选 Store 白名单过滤：

1. **两种接入方式与安全边界**：
   - **方式一：前端 / Agent 分块上传（共享池统一托管）**
     - Control UI 的 `Library` 标签页支持拖拽/多选上传，通过 Action `library_upload` 分块传输（沿用 48 KiB 解码 Base64 分块协议 + 独立 UUID `requestId` + 顺序字节偏移断点续传，支持 `maxUploadBytes` 默认 **50 MiB** 可配；Agent 侧提供 `sag_library_attach` / `sag_library_attach_file`）。
     - 落盘至 `<OPENCLAW_STATE_DIR>/memory-sag/library/uploads/<fileId>/<sanitizedFilename>`，记录原始文件名、MIME、SHA-256、上传者、上传时间及可选可见范围 `stores?: string[]` / `agents?: string[]`（默认空 = 全部 `owner-private` Store 可读）。支持在 UI/工具中移除上传文件（物理删除文件并在 `library.sqlite` 清理派生索引）。
   - **方式二：管理员挂载本机目录（`mountedRoots`，原位只读）**
     - 由 `operator.admin` 在 Control UI 或 `openclaw.json` 中配置 `library.mountedRoots`，每项声明 `{ id, path, label, stores?: string[], agents?: string[], excludeGlobs[], enabled }`，默认为空数组。
     - **零拷贝原位只读**：绝不修改、重命名或移动用户原目录中的任何文件，也不在原目录写入 `.sag-*` 隐藏文件（所有索引与状态均保存在 `<OPENCLAW_STATE_DIR>/memory-sag/library/library.sqlite` 中）。
     - **强安全防护**：受 6.1 节三道硬安全护栏约束；每次扫描与读取均通过 `realpath` 验证位于已授权 `root.path` 之内，**严禁符号链接逃逸**；自动解析目录内 `.gitignore` 与 `.sagignore`；内置不可覆盖的敏感文件排除表（`.env`、`.env.*`、`*.pem`、`*.key`、`id_rsa*`、`credentials.json`、`auth.json`、`.git/`、`node_modules/`）。
2. **多格式零 LLM 解析管线（Pure JS/TS `DocumentParser`）**：
   - **第一梯队（原生文本/代码）**：`.md`, `.markdown`, `.txt`, `.log`, `.json`, `.jsonl`, `.yaml`, `.yml`, `.toml`, `.csv`, `.tsv`, `.html`, `.htm`, `.xml` 及常见源码文件（自动编码检测：BOM → 头部声明 → 严格 UTF-8 → 常见编码 fallback，保留精确字节与行号）。
   - **第二梯队（纯 JS 办公与电子书文档）**：
     - **文本型 PDF**：使用纯 JS PDF 解析库逐页提取文本并保留页码边界标记；若整文档文本密度极低且含图片流（疑似扫描件），自动标记 `parseStatus: "needs_ocr"` 写入问题列表而不阻塞整库索引（Phase 3 可选接外置 OCR/VLM）。
     - **DOCX / XLSX / PPTX / EPUB**：纯 JS ZIP + XML/工作表解析，提取段落、标题层级、Excel Sheet/表格、PPT 幻灯片文本与备注、EPUB 章节，规范化输出带结构标记的中间文本流以便结构感知切片。
   - **内存背压保护**：`Library Worker` 内设置解析内存预算（设计师决策 Call：默认单文件最大解析文本上限 `16 MiB`、并发准备预算 `128 MiB`），超限文件优雅降级记录至 `library_issues` 而不拖垮 Worker。
3. **结构感知切片与精确 `SourceSpan`（移植 SAG-Wiki）**：
   - 默认参数：`chunkChars = 512`（UTF-16 码元，可配 `400..=12000`）、`overlapChars = 80`；
   - **噪声剥离与锚点对齐**：剔除 `data:image|font;base64,...`、`<svg>...</svg>` 与图片 URL，但**保留图片 `alt` 描述文本**；跳过 Markdown YAML frontmatter；维护 `H1 / H2 / H3` 标题路径写入 `chunk.heading`；Markdown/HTML/XLSX 表格按行分批切分并每批继承表头；LaTeX 公式块（`$$...$$`）不超限不拆断。
   - **坐标计算**：借助 4096 字节字符检查点索引生成每个切片的精确 `SourceSpan { startByte, endByte, startLine, startColumn, endLine, endColumn }`（对于 PDF/PPTX/XLSX 等二进制转换格式，同时记录逻辑行号与页码/Sheet 元信息）。
4. **双层联动与跨层证据失效策略（用户已确认：选项 A — 警告保留）**：
   - 外部文件入库**零 LLM 调用**；当用户或 Agent 在阅读或检索命中外部文件片段后希望长期沉淀时，可在 UI 点击 **Ask / 沉淀为知识页** 或直接调用 `sag_remember` / `sag_save_page`，将提炼的 Claim/Page 写入 `vault/`，并把外部文件的 `{ sourceKind: "library", fileId, path, sha256, startLine, endLine, startByte, endByte, quote }` 作为标准 `EvidenceAnchor` 挂载。
   - **证据失效策略**：当被引用的外部上传文件被删除、或挂载目录不可达/文件大改导致五态锚点变为 `missing` 或 `unverified` 时，**引用它的 Vault 记录依然保持 `active` 并可正常召回**，保留写入时存下的静态 `quote` 原文摘录，同时在工具返回值与 Control UI 中展示醒目的「外部证据已缺失 / 未校验」警告标签，绝不因外部磁盘变动而丢失已沉淀的长期记忆。（与之区分：Vault 内部显式执行 `sag_withdraw` 撤回的记忆，仍通过不可逆墓碑与 `eligible()` 严格抑制。）

#### 双库 SQLite Schema 与跨层联邦检索
采用**“每 Vault Store 独立 `state.sqlite` + 用户级共享 `library.sqlite`”**物理双库结构（均沿用 `schema_version` 版本化迁移，彻底避免多 Store 场景下的重复索引）：

1. **Per-Store Vault 数据库（`stores/<vaultId>/state.sqlite`）**：
   - **不可重建运维与安全表**：`identities`、`mutations`、`history`、`observations`、`git_jobs`、`git_files`、`attachment_uploads`、`attachment_chunks`、`lifecycle_guards`、`withdrawals`（不可逆撤回墓碑）、`session_activity`、`evidence_anchors`（记录引用外部文件或 Vault 原文的锚点快照及 5 态校验状态）。
   - **可重建派生索引表**：
     - `chunks`：`chunk_id PK, partition, source_id, title, aliases, heading, start_line, end_line, spans_json, source_hash, updated_ms`
     - **按 Vault 分区独立的 Contentless FTS5 表（设计师决策 Call）**：`chunk_fts_vault_<partitionHash>`（对应 `chunk_vocab_vault_<partitionHash>`），DDL 为 `CREATE VIRTUAL TABLE ... USING fts5(title, aliases, heading, body, content='', contentless_delete=1, tokenize='unicode61')`，写入前已由 WASM `jieba` 预分词 + 英文 Porter 词干归一化；过滤查询时于连接级 `temp.sag_query_fts_v1` 子集表重算 BM25，杜绝 `conversations/*` 与 `private` 统计泄漏。
     - `history_fts_<partitionHash>`、`retrieval_vocabulary`、`partition_term_df`、`explore_summaries`、`temporal_records` / `temporal_dates` / `temporal_entities`、`recent_requests` / `recent_records`、`metadata(version)`。
2. **共享外部文件库数据库（`library/library.sqlite`）**：
   - **注册与文本快照表**：`library_files`（文件注册/来源/SHA-256/mtime/size/`stores_json`/`agents_json`/`parse_status`/`issue`）、`library_extracted_texts`（`(file_id PK, source_hash, normalized_text_zlib)`，为二进制文档 `PDF/DOCX/XLSX/PPTX/EPUB` 缓存规范化逻辑文本压缩快照，供五态锚点重定位直接比对而不必每次重解析）。
   - **索引与摘要表**：`library_chunks`、`chunk_fts_library` + `chunk_vocab_library`（同样采用 WASM `jieba` + Porter Stemming 预分词的 Contentless FTS5）、`library_retrieval_vocabulary`、`library_term_df`、`library_explore_summaries`、`metadata(version)`。
3. **跨层联邦检索**：当查询指定 `scope: "all"` 时，主线程检索编排器并行向当前 Store 的 `Storage Worker`（`vault`）与共享 `Library Worker`（`library`，按当前 `storeKey`/`agentId` 过滤可见白名单）发起查询：各端在各自独立语料上用 `temp.sag_query_fts_v1` + `df` 计算精确局部 BM25 与 Top-K 剪枝；`fast` 模式按相关性得分归并分页，`deep` 模式将双方召回的候选合并送入统一 `Scorer` 并融合双方 `retrieval_vocabulary` 做跨层多跳词项扩展；Explore 图谱按需拉取双方摘要融合构建。

> **关键技术说明（关于原生 `node:sqlite` FTS5 与 `sag_rank.c` 等价性）**：  
> `node:sqlite` 内置 FTS5 原生支持在 `content=''` 表上调用 Okapi BM25（$k_1=1.2, b=0.75$）。通过“按 Vault 分区 / Library 独立建 FTS5 表 + 过滤查询时使用连接级 `temp.sag_query_fts_v1` + `partition_term_df`/`library_term_df` 预先提供的每词真实 `df`/`IDF`”，插件可以在纯 TS 层准确算出剩余 45% 低 IDF 词项的上界 $2.2 \sum_{i \notin S} \text{IDF}_i$，从而在**不编译任何外部 C 原生插件**的前提下，实现与 `sag_rank.c` 数学等价的精确 Top-K 剪枝与严格分区统计隔离。

---

### 6.3 SAG2 V10 中文检索引擎、统一打分器、锚定重定位与 Explore 图

#### 1) 中文分词与索引管线
1. **预处理**：`NFKC` 规范化 → 小写 → 切分中英文片段；
2. **中文分词与英文词干（设计师决策 Call）**：中文与混合文本交由 **跨平台 WASM `jieba`（`cut_for_search` 模式）** 分词；由于 FTS5 使用 `tokenize='unicode61'` 无法自动做英文词形还原，对英文词元在 TS 层额外运行轻量 Porter Stemmer 并双发词干/原词（如 `deploying` 同时保留 `deploying` 与 `deploy`），保证英文变形词检索与 `knowledge_grep` 一致；剔除纯标点与内置中英文停用词表；
3. **缓存与入库**：经过 8 MiB 有界 LRU `TokenCache`（单条文本 `> 8 KiB` 绕过缓存防挤占），分别产出空格拼接的分词串写入对应分区的 `chunk_fts_*`、去重词集与分区 `df` 写入 `retrieval_vocabulary`/`partition_term_df`、加权 Top-64 摘要写入 `explore_summaries`。

#### 2) 检索安全隔离、粒度聚合与原文水合校验
- **Vault 记录级裁剪**：沿用 `knowledge` 的 `eligible()` 不动点算法，传递剔除 `fixture`、无效记录、重复 ID、撤回墓碑、过期记录及任何指向不可用记录的 Claim/Relationship，随后应用合并重定向 `mergeRedirects`。
- **双粒度索引 + 记录级聚合（设计师决策 Call）**：Vault 长页面（上限 24,000 字符）与 Library 文件在 FTS5 内均按 `512/80` 结构切片存储，以保证 `deep` 模式片段打分不超出模型上下文窗口；但在 `sag_search` 与 `deep` 模式 **`candidateK` 候选池中，Vault 记录按 `source_id`（记录 ID）聚合去重**（保留该记录最高分切片作为代表片段与摘录），确保单篇长页面不会挤占数十个 `candidateK=50` 槽位，同时完整保留 `knowledge_grep` 的按记录分页、`total` 与历史 `via` 取代链语义；Library 外部文件保持切片级命中返回精确页码/行号。
- **范围隔离与过滤语义（设计师决策 Call）**：各物理分区拥有独立 FTS5 表，跨分区绝不共享统计值；当查询附加过滤条件时，于当前连接 `temp.sag_query_fts_v1` 子集表上执行 BM25 重算。当 `scope: "all"` 联合传递 Vault 专属过滤条件（`kind`/`type`/`tag`/`lifecycle`/`occurred_at`/`due_at`）时，不具备这些字段的 `library` 文档自动排除；仅在 `updated_at` 时间区间过滤时同时覆盖两层。
- **水合 SHA-256 校验**：Contentless FTS5 只返回命中 `chunk_id` 与 BM25 分数；水合阶段按 `source_kind` 回读磁盘 Vault Markdown 或 Library 原文件，**核对当前文件 SHA-256 与索引 `source_hash` 是否一致**；若原文件在索引间隙已被修改，跳过该陈旧命中并标记文件进入增量重索引队列，彻底杜绝返回错位片段。

#### 3) 三档检索模式设计

| 模式 | 适用场景 | 核心算法与行为 |
| :--- | :--- | :--- |
| **`fast`（默认 / 毫秒级）** | 日常高频记忆查询、无模型离线模式、Recall Gate 候选初筛 | 本地中文 `jieba` 分词 + 英文 Porter Stemming + 各分区独立 `chunk_fts_*` 加权 `bm25(title=8, aliases=6, heading=3, body=1)`；`all` 零命中时剔除停用词自动回退 `any`；当查询词 $\ge 8$ 且 `limit >= 100` 时启用高 IDF 55% 子集数学上界剪枝；附带 `history_fts_*` 取代链 `via` 透传命中（仅限 Vault）。 |
| **`deep`（SAG2 V10 多跳）** | 跨文档推理、复杂规范/历史决策联合取证 | 默认 `candidateK=50`（UI 深入搜索为 `100`）、`seedK=10`、`expansionTermLimit=20`、`maxHops=1`（合法 `0..2`）、`topK=10`：<br>1. **变音符/别名修复**：基于 `retrieval_vocabulary` 修复零命中变音符/大小写变体词；<br>2. **Hop 0**：`fast` 召回 `candidateK` 条并锁定 BM25 前 5 条为 `protected` 保护集 → 送入统一 `Scorer` 并发打分 → 排序选未扩展前 `seedK` 条作为 `frontier`；<br>3. **Hop 1..`maxHops` 词项扩展**：对 `frontier` 分句（保护 `J. R. Smith` 类英文缩写），抽取英文多词专名短语与 `jieba` 词项，按句内原始查询词共现公式打分取 Top-20（见下），零命中专名回退匹配语料最长多词标题；<br>4. **条件召回与交错合并**：构造 `ranking AND term_i`（排除 `seen`）并行执行后通过 `interleave` 轮询名次合并；<br>5. **池组装与复评**：合并 `protected ∪ carried ∪ candidates` 并附带共享上下文送入 `Scorer` 二次打分；按最终分数降序返回（默认与 `SAG-Wiki` v0.4.6 实装一致不开启 DPP `diversify()`，保留后续可选开关）及可展开的**多跳证据链明细**。 |
| **`match`（精确 / 正则）** | 精确符号、错误码、配置键、原文正则排查 | 在当前授权范围的 Vault 与 Library 原文件上执行逐行正则/固定字符串匹配（支持 `-i` 忽略大小写、`-w` 整词、`-A/-B/-C` 上下文行），严格遵守 `.gitignore`/`.sagignore`、敏感文件黑名单与分区权限。 |

**词项扩展打分公式**（完整对应 `SAG-Wiki` `core/src/retrieval.rs`）：
$$\text{TermScore}(t) = \max_{p \in \text{frontier}} \Big[ \big(1 + \ln \text{tf}_{p,t}\big) \cdot \text{IDF}(t) \cdot \big(1 + \max_{s \ni t}\text{context}(s)\big) \cdot \text{weight}(p) \Big]$$
其中 $\text{weight}(p) = 0.5 + 0.5 \cdot \frac{\text{score}(p)}{\max_{p' \in \text{frontier}} \text{score}(p')}$，$\text{context}(s) = \sum_{w \in \text{uniq}(s) \cap Q} \text{IDF}(w)$。

#### 4) 统一打分器（`Scorer`）架构与平滑降级
插件内定义统一接口 `Scorer.score(request: { question, contextPassages, candidates[], timeoutMs }): Promise<ScorerResult>`，包含 4 个后端实现与严格降级链：

```mermaid
flowchart TD
  REQ["deep 检索 / Recall Gate 评分请求"] --> P{"scoring.provider 配置"}
  P -->|"auto"| A1{"插件显式配置了 scoring.baseUrl?"}
  A1 -->|"是 (jev/decisions 路径)"| JV["jev-http (/v1/systemone 或 OpenAI /v1/decisions)"]
  A1 -->|"是 (默认 rerank 路径)"| RR["rerank-http (/v1/rerank) 适配器"]
  A1 -->|"否"| A2{"宿主 api.runtime.decisions 可用?"}
  A2 -->|"是"| HD["host-decisions 适配器 (并发<=4, <=30s)"]
  A2 -->|"否"| FB["bm25-only 降级 (degraded: true)"]
  RR -->|"超时/异常"| FB
  JV -->|"超时/异常"| FB
  HD -->|"超时/异常"| FB
```

- **适配细节与 `auto` 优先级（用户已确认 + 设计师决策 Call）**：
  1. **`auto` 路由优先级**：若插件配置中显式填写了 `scoring.baseUrl`，优先使用插件直连端点（`path` 指向 `/systemone` 或 `/decisions` 时走 `jev-http`，否则走 `rerank-http`）；若插件未填写 `baseUrl`（开箱零配置），自动复用宿主 `api.runtime.decisions`；两者均不可用或超时/异常时平滑降级为 `bm25-only`。
  2. **`host-decisions`**：统一调用宿主 `api.runtime.decisions.evaluateV2`，采用与 `knowledge/recall-gate.ts` 相同的 cross-encoder 安全结构：`{ state: { type: "text", text }, questions: { cN: { type: "boolean", instructions, criteria } } }`（在 Hop 1/2 中将增强检索串 `${question} | 关联线索: ...` 写入 `state.text`），从而无须探测私有后端类型即可兼容 OpenClaw 全部 `Decision` 后端（`Rerank`、`ONNX`、`OpenRouter Jev`、`TypeSafe Jev/Kev`、`OpenAI`、`Gemini`）。为遵守 OpenClaw 原生 `decisions` 单供应商最多 4 并发及 30 秒上限（超出返回 `overloaded`），`host-decisions` 适配器自动将并发封顶在 **`<= 4`** 且单次请求预算封顶 **`<= 30_000 ms`**。
  3. **`rerank-http`（第三方 `/v1/rerank` 直连）**：兼容 SiliconFlow、Jina、Cohere、Voyage、vLLM、Hugging Face TEI、Infinity、Xinference、`llama.cpp --reranking`（适用于 `bge-reranker-v2-m3`、`gte-reranker` 等模型）。请求体标准 `{ model, query, documents, return_documents: false }`，读取 `results[].{ index, relevance_score }`。
     - **Reranker 多跳语义适配**：标准 `/v1/rerank` 不接收 Jev 的 JSON `state` 对象；在 Hop 1/2 中，Rerank 适配器自动构造增强问句 `query = "${question} | 关联线索: ${topFrontierTerms.join(' ')}"`，文档串包含 `[title / heading] passage` 并受 `batchTokenBudget`（默认 24,000）切批并发（默认并发 8）；遇到 HTTP 400/413/422 体积超限时自动二分拆批重试。
  4. **`jev-http`**：兼容 Zleap `/v1/systemone`（`noul` 字段）与 OpenAI `/v1/decisions`（`predicate` 概率），完整传递 `previously_retrieved_evidence` 与 `CRITERION` 证据链指令。
  5. **无模型 / 故障降级**：当 `provider === "bm25-only"`、无任何可用决策端点或远程请求超时/报错时，系统**绝不抛出阻塞异常**，自动降级返回 `fast` 中文 BM25 排序结果，并在工具输出与 UI 结果头附加 `degraded: true, degradedReason`。

#### 5) 五态锚定证据重定位（`EvidenceAnchor`）
移植 `SAG-Wiki` `notes::relocate` 算法至 Vault 证据引用与外部文件引用：
- 每次建立引用时在 `evidence_anchors` 保存 `{ path, source_kind, sha256, start_byte, end_byte, start_line, end_line, excerpt_text }`。
- **静默落盘保护与二进制快照策略（设计师决策 Call）**：触发重定位时**仅更新 SQLite 中的 `evidence_anchors` 记录**，绝不静默改写 Vault Markdown 文件的 YAML frontmatter，避免后台产生大量自动化 Git 提交与乐观锁冲突；对于 `PDF / DOCX / XLSX / PPTX / EPUB` 等二进制格式，重定位直接针对 `library_extracted_texts` 中缓存的规范化逻辑文本运行。
- 当源文件变更、主动巡检或渲染详情页时执行重定位，判定 5 种状态：
  1. **`intact`**：当前文件 SHA-256 与记录一致；
  2. **`moved`**：哈希变了，但规范化（去行尾空白）后在当前文件仍存在原引用全文的精确子串匹配，选取距原 `start_byte` 最近的位置更新新行号；
  3. **`changed`**：取原引用中最长的前 3 条种子行（≥12 非空白字符）在现文件中定位候选中心（若全部行都被改写，退化为行词集交集 ≥50% 的候选行），在 `[L, Math.ceil(1.25*L)+1, Math.max(1, Math.floor(0.75*L))]` 三种窗口长度上计算词级 LCS 相似度：
     $$\text{sim}(a,b) = \frac{2 \cdot \text{LCS}(a,b)}{|a| + |b|}$$
     相似度 $\ge 0.6$ 判为 `changed` 并自动对齐更新预览坐标与相似度标签；
  4. **`missing`**：文件已删除或相似度 $< 0.6$（UI 明确标注“原文已大幅修改或移除”，保留当时保存的静态摘录供核对，不静默替换）；
  5. **`unverified`**：本机挂载目录暂时不可达或尚未完成校验。

#### 6) 纯本地 TF-IDF 文档关联图（Explore，Phase 2 交付）
- 复用 `explore_summaries` 表（写入时剔除版权头与代码 `import/use` 关键字，按 $\text{boost}\cdot(1+\ln\text{tf})$ 取 Top-64 词项，其中标题加权 +1.5、章节标题 +0.5），同时覆盖授权 `private` 分区内的 Vault Page 与 Library 文档。
- 在当前范围计算全局 IDF 并 L2 归一化文档向量，单个高频词倒排截断前 101 篇最高权文档防维度爆炸；每篇文档取余弦相似度最高的 **Top-5 无向边**，保留剔除子串冗余后的最多 16 个共享解释词（要求 `score > 0` 且不能只有单个 `<4` 字符短词）。
- 点击任意连线时，利用边上最高权共享词在双侧文档所属 `chunk_fts_*` 中检索并展示共现原文段落。

---

### 6.4 OpenClaw Memory Provider、Hooks、Agent Tools 与 Skills

#### 1) Memory Capability 与双 Hook（`before_prompt_build`）
- **Provider Runtime**（`api.registerMemoryCapability`）：
  - 实现 `open({ agentId, context, purpose })` → `{ search, get, candidates, health }`，沿用 `pinPrincipal` 世代校验与 `purpose: "status"`（仅汇报可用性，零内容泄漏）。
  - `search` 默认调用 **`fast` 中文 BM25**（保证宿主的快速共享检索低延迟），显式返回 **`automaticRecall: { eligible: false }`**；`get` 支持 1-based 分行读取（默认 100、上限 200 行）并返回带 5 态锚点标注的保留证据定位器。
  - 声明 `recallToolNames: ["sag_search", "sag_lookup", "sag_record", "sag_library_read"]`，配合宿主 Active Memory 与动态 `promptBuilder`（无写权限时隐藏写工具引导）。
- **`before_prompt_build` Hook 1 — KV-Cache 友好的常驻索引**：
  - 仅在 `owner-private` 或获授权 `read` 的会话注入 `## Knowledge & Library Index`（硬上限 **4,000** 字符）。
  - 内容包含：最近 14 天活跃 Page、高连接 Page（类型 + 标题 + 1 个中文/英文别名）、最繁忙 3 页的最新决策/承诺、未归档近期 Claim，以及 **Library 摘要（外部文件总数、上传/挂载根目录名与待 OCR 提醒）**。
  - 以会话首条保留消息时间戳为截点 `asOf` 并 LRU 缓存 512 份，确保多轮对话 System Prompt 前缀字节完全不变，零损 **LLM KV-Cache**；标题做指令注入过滤。
- **`before_prompt_build` Hook 2 — 可选 `Recall Gate`**：
  - 默认 `mode: "off"`；开启后默认 `shadow`（仅记录打分日志），`live` 时通过 `prependContext` 注入高相关摘要/正文或单行指针。
  - **范围隔离（用户已确认）**：默认 **`includeLibrary: false`**，每轮仅筛选并注入经过提炼的 Vault 结构化记忆页（避免外部大文件碎片挤占 `maxCandidates: 10` 槽位及潜在提示注入污染每轮上下文；外部文件通过 `## Knowledge & Library Index` 目录引导 Agent 按需调用 `sag_search` 检索）；纯文档助手场景可显式配置 `recallGate.includeLibrary: true`。
  - **关键保护**：每轮用户消息只在 `timeoutMs`（默认 `1500ms`）内运行 **`fast` 中文 BM25 初筛 + 单轮 `Scorer` 打分**，**绝不在自动 Hook 中触发多跳 `deep` 检索**（避免长尾延迟与 Token 开销）；超时或无决策模型时静默跳过。

#### 2) Agent Tools 清单（前缀 `sag_*`）
所有工具均通过 `leanToolResults` 向 Agent 返回精简投影，向 Control UI 返回完整明细；`toolMetadata` 标定 `profiles: ["coding"]`，有副作用核心写工具标记 `sideEffecting: true`。

- **Phase 1 核心工具集（20 个）**：
  - **检索与阅读 (6)**：`sag_search`（统一支持 `mode: "fast" | "deep" | "match"` 与 `scope: "all" | "vault" | "library"`，返回多跳链路及降级标记）、`sag_lookup`、`sag_record`、`sag_records`、`sag_connections`、`sag_status`
  - **外部文件库 (4)**：`sag_library_list`（查看上传文件与挂载目录清单及解析状态）、`sag_library_read`（按行/页分段安全读取文件正文与 `SourceSpan`）、`sag_library_attach`（Base64 分块上传）、`sag_library_attach_file`（工作区安全文件直接纳入外部库）
  - **记忆写入与证据 (6)**：`sag_remember`、`sag_save_page`、`sag_edit_body`、`sag_attach`、`sag_attach_file`、`sag_evidence_read`
  - **生命周期与审计 (4)**：`sag_correct`、`sag_withdraw`、`sag_history`、`sag_mutation`

- **Phase 2 全量补齐工具（新增 16 个，对标 `knowledge` 全能力 + Explore）**：
  - **图谱与发现 (2)**：`sag_explore`（查相似关联文档与共享词）、`sag_explore_evidence`（查连线双侧共现原文）
  - **时序编年史 (4)**：`sag_timeline`、`sag_chronicle_day`、`sag_chronicle_since`、`sag_chronicle_last_seen`
  - **高级结构化操作与本体 (6)**：`sag_create_claim`、`sag_create_relationship`、`sag_annotate`、`sag_extract_section`、`sag_publish_batch`、`sag_ontology`
  - **生命周期扩展与摄入维护 (10)**：`sag_supersede`、`sag_merge`、`sag_unmerge`、`sag_recall`、`sag_verify`、`sag_reconcile_evidence`、`sag_relink`、`sag_source_check`、`sag_plan_conversations`、`sag_finish_conversation`、`sag_memory_import_progress`、`sag_attachment`、`sag_revision`、`sag_resume`、`sag_diagnostics`（按功能复用合并精简工具数以控制工具 Schema 上下文预算，最终总工具数控制在 ~35–40 个以内）。

#### 3) 内置 Skills（`./skills/`）
- **Phase 1（3 个核心 Skill）**：`sag-recall`（区分 `fast`/`deep`/`match` 的检索路由规范与带锚点引用）、`sag-capture`（对话事实沉淀与主体 `State` 维护）、`sag-ingest`（外部文档/工作区文件按需沉淀与会话接入）。
- **Phase 2（补齐至对标 9 个 Skill）**：新增 `sag-entities`、`sag-meeting-ingest`、`sag-source-ingest`（含 Gmail / Slack / 聊天转录归一化脚本，**不含飞书**）、`sag-claim-consolidation`、`sag-correct`、`sag-automation`。

---

### 6.5 Control UI 前端设计

#### 1) 技术栈与安全规范
- **实现栈**：纯 TypeScript + 原生 DOM + 独立 CSS（零 React/Vue 运行时），由 `esbuild` 编译至带内容哈希路径，通过 `defineControlUiPlugin` 挂载；依赖 `marked` + `DOMPurify` 严格白名单消毒（禁用表单/内联脚本，外链限 `http(s)://`/`mailto:`，内部 wikilink 绑定路由，断链标灰）。
- **图标与双语**：全静态 SVG 图标；通过 `bindLocale(host)` + `translateControlUiMessage` 实现 **`zh-CN` 与 `en` 完整双语同步内置**，保留多语言目录扩展接口。

#### 2) 宿主挂载与主视图体系

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│ Memory SAG   [Agent 视角: main ▼ | Store: private]   [ / 搜索记忆与文件... ]  │
│ [Recent]  [Browse 128]  [Library 42]  [Explore]  [Scribes 3]        [⚙ 设置] │
└──────────────────────────────────────────────────────────────────────────────┘
```

| 视图 / 面板 | Phase | 核心交互与能力 |
| :--- | :--- | :--- |
| **顶部导航与全局搜索框** | P1 | 快捷键 `/` 聚焦；200ms 防抖调用 `sag_lookup` 给出精准标题/别名/文件名建议；右侧保留 Agent 视角选择器（绝不自动建库）与权限摘要胶囊。 |
| **Recent（最近动态）** | P1 | 按日聚合记忆变更与新入库外部文件事件，支持游标分页与非打断顶部更新提示条 `↑ N 条动态 · 查看`。 |
| **Browse（分类浏览）** | P1 | 切换 `Page / Claim / Relationship` 与 `Current / Include history`，左侧按本体 5 原语 Facet 分组过滤。 |
| **Library（外部文件库 · 新增）** | P1 | • **上传区**：拖拽或文件选择，前端按 48 KiB 切片调 `library_upload` 展示实时进度条，显示格式/大小校验（≤ `maxUploadBytes`）与**可见范围选择器（默认「全部私有 Store」，可选指定 Store）**；<br>• **挂载区**：展示共享池已挂载的只读本机目录列表，`operator.admin` 可**在线新增/删除/启停挂载目录（弹风险确认并受系统/密钥目录黑名单与 `allowedMountBases` 保护）**与点击“立即重扫”；<br>• **文件清单**：自动按当前所选 Agent 所属 Store 过滤展示可见资料，显示来源（上传/挂载）、类型图标、解析状态（`就绪` / `扫描件需OCR` / `错误`）、切片数、大小、更新时间；支持预览原文（分页）、查看关联引用的记忆页、**一键点击「沉淀为知识页」唤起 Ask 对话框**，以及删除已上传文件。 |
| **Search（三模式搜索）** | P1 | • 顶部筛选条：**模式**（`Fast 中文快速` / `Deep SAG2 多跳` / `Match 精确匹配`）、**范围**（`全部` / `结构化记忆` / `外部文件`）、**时间过滤**（`occurred/recorded/updated/due` + `since/until`）；<br>• **降级与成本提示**：若选 `Deep` 但无可用打分模型或发生降级，顶部温和提示“已自动回退本地中文 BM25 检索”；<br>• **Deep 多跳透视面板**：每条结果可展开查看 **Hop 0 BM25 种子 → 扩展关键词 → Hop 1/2 决策得分**；<br>• 命中外部文件展示页码/行号与高亮原文，支持 `p.vault` 错库校验与快照变更分页保护。 |
| **Record & File Detail（详情页）** | P1/P3 | 沿用只读检查器 + **Ask 对话框**（创建新会话并附带精确 `Record/File + ID/Path + Revision/Hash + 行号范围`）；所有引用证据展示 **5 态锚点徽标**（`intact` 绿 / `moved` 蓝 / `changed` 橙带相似度% / `missing` 红 / `unverified` 灰，缺失时保留静态摘录与警示）并可点击跳转或查看原文对比；Phase 3 在文件详情页增加 **「分层折叠摘要 (Document Fold)」** 按需阅读按钮。 |
| **Explore（本地关联图谱 · 新增）** | P2 | 轻量级原生 Canvas 力导向稀疏图 + 列表双视图（无需重型 Sigma/Graphology 捆绑库，严格控制前端体积）；支持按 `All / Vault / Library` 筛选，点击节点高亮 Top-5 关联文档，点击边在右侧抽屉展示共享关键词及双侧 FTS5 共现原段落。 |
| **Scribes（记录员自动化）** | P2 | 对标 `knowledge` 管理自动化会话与定时任务（Consolidation / Conversations / Granola / Mail / Memory / Slack），支持探测依赖、预览覆写 Prompt、Once/Ongoing 与运行历史。 |
| **Settings（设置中心）** | P1/P2 | 5 个子页：<br>1. **Stores & sharing**：Agent-Store 绑定、共享切换与群聊会话授权；<br>2. **Scoring & OCR（新增）**：`operator.admin` 可**在线编辑** `scoring.*`（API Key 只写掩码不回显明文、强制 SSRF 验证）并**一键测试连通**，展示当前生效打分器与降级状态，在线调整 `library.maxUploadBytes` 与查看/管理挂载目录（修改经 `noopPrefixes` 进程内热生效，不重启网关）（P1）；<br>3. **Vocabulary**：本体 Page/Relationship 浏览与示例（P1/P2）；<br>4. **Vault & Library status**：Store 监听状态、统计、Git checkpoint 与索引/OCR 问题清单（P1）；<br>5. **Maintenance**：定时维护、Relink 与锚点重定位巡检状态（P2）。 |
| **Session Activity（聊天面板）** | P1 | 挂在宿主聊天侧边栏，实时展示当前会话读写过的 Vault 记录与 Library 文件切片卡片，支持原地只读预览与一键在主页面打开。 |

---

### 6.6 配置 Schema 总览（`openclaw.plugin.json`）

```json5
{
  // 插件 id: "memory-sag", kind: "memory"
  operatorRead: true,
  writesEnabled: true,
  stores: {
    // "<storeKey>": { label: "...", agents: ["main", "code_expert"] }
  },
  scoring: {
    provider: "auto",              // "auto"(有 baseUrl 优先用插件端点，否则宿主 decisions) | "host-decisions" | "rerank-http" | "jev-http" | "bm25-only"
    baseUrl: "",                   // 如 "http://127.0.0.1:8000"；留空则 auto 回退宿主 decisionModel
    path: "/v1/rerank",            // rerank-http 默认 "/v1/rerank"；jev-http 默认 "/v1/systemone"
    apiKey: "${RERANK_API_KEY}",   // 控制面板写入后仅显示掩码
    model: "BAAI/bge-reranker-v2-m3",
    allowPrivateNetwork: true,     // 兼容本地 vLLM/TEI/Infinity/llama.cpp
    timeoutMs: 15000,              // Deep 检索总预算；Recall Gate 使用独立的 recallGate.timeoutMs
    maxConcurrency: 8,             // host-decisions 适配器内部强制封顶 <= 4
    batchTokenBudget: 24000
  },
  library: {
    maxUploadBytes: 52428800,      // 默认 50 MiB
    chunkChars: 512,               // 400..12000
    overlapChars: 80,              // 0..1000
    allowedMountBases: [],         // 可选：宿主机限制 UI 允许挂载的父目录白名单
    mountedRoots: [
      // { id: "specs", path: "D:/docs/agv-specs", label: "AGV 规范库", stores: [], excludeGlobs: ["**/draft/**"], enabled: true }
    ],
    ocr: {                         // Phase 3 预留（默认关闭）
      enabled: false,
      provider: "none",            // "none" | "vlm-http" | "ocr-http"
      baseUrl: "",
      apiKey: "",
      model: ""
    }
  },
  recallGate: {
    mode: "off",                   // "off" | "shadow" | "live"
    includeLibrary: false,         // 默认仅对 Vault 记忆页做自动注入过滤
    candidates: "keyword",
    highThreshold: 0.75,
    timeoutMs: 1500,
    maxCandidates: 10
  },
  pageBudgets: {
    hubPercentile: 90
  },
  maintenance: {
    enabled: true,
    schedule: "30 3 * * *",
    timezone: ""                   // 空则跟随 Gateway 宿主时区
  }
}
```

---

### 6.7 分期交付路线与验收标准

#### Phase 1：`v0.1.0` — 核心闭环与 ClawHub 首版发布
- **范围**：
  - 宿主集成：`kind: "memory"`、`registerMemoryCapability`、KV-Cache 常驻索引 Hook、单轮 Recall Gate Hook、`Registry Worker` + `Storage Worker` + 共享 `Library Worker` + `SharedArrayBuffer` 鉴权。
  - 双层存储：Markdown Vault（核心 Page/Claim/Relationship + 5 阶段原子发布 + Local Git + `correct`/`withdraw` 墓碑）+ 用户级共享 Library（前端/工具分块上传 + 管理员挂载只读目录 + 可选 Store 白名单 + 纯 JS 多格式解析 + 512/80 结构切片 + `SourceSpan`）。
  - 检索与锚定：WASM `jieba` + Contentless FTS5 + `fast/deep/match` 三档检索 + SAG2 V10 多跳 + 统一 `Scorer`（`host-decisions` / `rerank-http` / `jev-http` / `bm25-only` 降级）+ 5 态证据锚点校验与重定位。
  - 交互与技能：20 个核心 `sag_*` 工具、3 个核心 Skills（`sag-recall`/`sag-capture`/`sag-ingest`）、Control UI（`Recent`、`Browse`、`Library`、`Search`、`Record/File Detail` + Ask、`Settings` 核心页、`Session Activity` 面板，`zh-CN` + `en`）。
- **验收标准**：
  - 所有单元测试（中文分词、BM25 剪枝、SAG2 多跳模拟、Reranker/Jev/降级、5 态重定位、原子落盘冲突恢复、SSRF DNS pinning、ACL 分区隔离）全通过；
  - `openclaw plugins install` 在 Windows 与 Linux 上无需任何 C/Rust/Python 编译环境即可安装启用；Control UI 能正常上传 PDF/DOCX/MD 并用中英文在 `Fast`/`Deep`/`Match` 模式检索、点击 Ask 沉淀进记忆页。

#### Phase 2：`v0.2.0` — 全量对齐 `knowledge` + Explore 图谱 + Scribes
- **范围**：
  - `Explore` 本地 TF-IDF 关联图谱视图及 `sag_explore` / `sag_explore_evidence` 工具；
  - 自定义 `ontology.yaml`、时序索引与编年史工具（`sag_timeline` / `sag_chronicle_*`）、页面正文预算自动拆页（`sag_extract_section`）、完整生命周期（`supersede` / `merge` / `unmerge` / `recall` 审批候选）；
  - `Scribes` 标签页与内置自动化（Consolidation / Conversations / Memory / Mail / Slack / Granola，不含飞书）+ 补齐全套 Skills；
  - 零 LLM 夜间维护调度（自动 `relink` + 批量锚点巡检重定位）；多 Agent Store 热切换（`Fence → Drain → Apply → RetireUnused`）与群聊 `ConversationGrant`。
- **验收标准**：通过多 Agent 共享切换压力测试、历史取代链 `via` 搜索测试、锚点自动化巡检测试及完整 Control UI E2E 测试。

#### Phase 3：`v1.0.0` — 官方收录打磨 & 生态增强
- **范围**：
  - 详情页按需 **Document Fold** 分层折叠阅读（复用宿主问答大模型）；
  - 可选外部 **OCR/VLM** 扫描件 PDF 解析增强与可插拔在线源 Scribe（如 Notion / GitHub / 语雀 / RSS）；
  - 全量 22 语种 i18n 目录、`doctorContract` 自愈、ClawHub & OpenClaw 官方代码规范/安全审计与上游 PR 适配。

---

## 7. 明确留给实施阶段决定的事项（What's Left to the Builder）

以下工程选型细节由实施工程师在编写实施计划和首个验证 Spike 时最终确定，须满足所列硬约束：
1. **具体 npm 第三方库选型**：
   - **WASM 中文 `jieba` 库**（如 `jieba-wasm`）：必须在 Node `>= 22` ESM 及 `node:worker_threads` 中零原生编译运行，支持自定义词典/搜索引擎模式切分，License 为 MIT/Apache/BSD。
   - **纯 JS 文档解析库**（PDF、DOCX/PPTX/XLSX/EPUB 解压与解析）：须无系统二进制依赖、兼容 Worker 线程内存控制与严格边界异常捕获、包体积可控。
2. **源码文件与内部模块划分**：`src/` 目录与内部 SQLite 列名/迁移步数由实施计划合理组织，保持单一职责、不超出 OpenClaw 插件构建边界。
3. **UI 样式细节**：Control UI 复用 OpenClaw 宿主 CSS 变量实现亮/暗主题自适应，不硬编码脱离宿主的视觉体系。
4. **测试夹具（Fixtures）**：需覆盖中英文混合文档、扫描件 PDF 降级、`bge/gte-reranker` mock、Zleap Jev mock、文件移动/部分编辑后锚点重定位及权限越界用例。

---

## 8. 已确认架构决策与设计师默认技术决策汇总

### A. 用户已确认的关键产品与架构决策
1. **总体架构路线**：采用 **方案 A（全原生 TypeScript 架构）**，插件清单 `id: "memory-sag"`、`kind: "memory"`、Agent 工具前缀 `sag_*`、`MIT` 协议，满足 **ClawHub 零门槛跨平台安装** 并兼容后续 **贡献给 OpenClaw 官方**。
2. **外部文件知识库归属（用户级共享池 + 可选 Store 过滤）**：采用单一共享 `library/`（`library.sqlite` + `uploads/` + `mountedRoots`），避免多 Agent 重复上传与重复索引；默认全部 `owner-private` Store 共享可读，支持按文件/挂载目录设置 `stores`/`agents` 白名单，隔离会话默认不可见。
3. **Control UI 管理员在线配置 + 硬安全护栏**：`operator.admin` 可直接在 Control UI 编辑 `stores`、`scoring.*`、`library.maxUploadBytes` 与 `library.mountedRoots`，通过 `reload.noopPrefixes` 进程内热生效；同时强制执行凭据只写掩码 + SSRF 验证、危险系统/家目录/密钥目录硬拒绝（含可选 `allowedMountBases`）与只读防符号链接逃逸三道护栏。
4. **外部文件失效证据策略**：采用 **警告保留（选项 A）**——外部文件缺失或大改使锚点变为 `missing`/`unverified` 时，引用它的 Vault 记录保持 `active` 可召回并保留静态原文摘录，在工具结果与 UI 显示警示；内部显式 `sag_withdraw` 仍走墓碑严格隐藏。
5. **自动注入与打分优先级**：`Recall Gate` 默认 `off` 且 `includeLibrary: false`（开启后默认仅注入 Vault 记忆页）；`scoring.provider: "auto"` 优先使用插件显式配置的 `scoring.baseUrl`，留空再回退宿主 `api.runtime.decisions`，均不可用或超时则平滑降级本地中文 BM25。
6. **分期交付节奏**：按 Phase 1（`v0.1.0` 核心闭环发布 ClawHub）→ Phase 2（`v0.2.0` 全量对齐 `knowledge` + Explore + Scribes）→ Phase 3（`v1.0.0` Document Fold + 可选 OCR/VLM + 在线源与官方 PR 适配）推进。

### B. 设计师默认技术决策（Designer Calls，供审阅核对）
1. **ClawHub 独立运行时适配**：Phase 1 在 `src/host-compat/` 下自实现 Worker 启动、SQLite 事务封装与 UTF-16 字素截断，绕开 OpenClaw `Private-local` 无类型导出与核心硬编码 Worker 清单，确保 ClawHub 独立安装可用、未来易于迁回官方仓库。
2. **按分区独立 FTS5 与双粒度聚合**：Vault 各物理分区与共享 Library 各自建立独立 Contentless FTS5 表，过滤查询通过连接级 `temp.sag_query_fts_v1` 重算局部 BM25 并结合 `partition_term_df`/`library_term_df` 做精确 Top-K 数学剪枝（无需 `sag_rank.c`）；英文词元附加轻量 Porter Stemming；`sag_search` 对 Vault 长记录按 `source_id` 去重分页；DPP `diversify()` 默认关闭。
3. **`host-decisions` 安全兼容与并发限制**：统一使用 `{ state: { type: "text" }, questions: { type: "boolean" } }` 负载兼容全部宿主 Decision 后端，并封顶并发 `<= 4`、单次 `<= 30s`；直连 `/v1/rerank` 在 Hop 1/2 拼接关联线索构造增强问句。
4. **锚点重定位仅更新 SQLite 与二进制快照**：重定位只更新 `evidence_anchors`（不自动修改 Vault Markdown 与触发 Git 提交），二进制文件依托 `library_extracted_texts` 逻辑文本快照做 5 态重定位。
5. **默认数值上限与语言**：`Library` 上传默认上限 **50 MiB**、解析文本默认上限 **16 MiB**；首版内置 **`zh-CN` + `en`** 完整双语。
