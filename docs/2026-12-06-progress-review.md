# 规模优化进度（待 review）

日期：2026-12-06 18:20（Asia/Shanghai）
当前版本：**0.2.11**（部署验证通过）
需求基线：[`2026-12-05-scale-optimization-proposal.md`](./2026-12-05-scale-optimization-proposal.md)（O-1 ~ O-10）

用途：请审核「需求是否开发完」。下表按 O 编号逐条给出状态与证据；
标记 **未做/部分** 的项，请确认是否属于本期范围。

---

## 一、逐项状态

| 编号 | 需求 | 状态 | 证据 |
|---|---|---|---|
| O-1 | Feature 输出预算契约 | ✅ 完成 | `src/feature-budget.ts`：HOST_JSON_LIMITS / SAFE_OUTPUT_BUDGET / FEATURE_BUDGET / inspectPluginJsonValue |
| O-2 | 有界回归测试（1000/5000 条） | ✅ 完成 | `tests/scale-boundedness.test.ts`、`tests/feature-budget.test.ts`、`tests/helpers/synthetic-scale.ts` |
| O-3 | Explore LOD 拆分 | ✅ 完成 | `src/explore/community.ts`；service 暴露 `level: nodes/clusters/subgraph`、`nodeKind: node/cluster`、按深度展开；Control UI 有钻取、深度开关、面包屑、降级横幅 |
| O-4 | 页面级图谱（页面/人物/项目/决策为节点） | ❌ **未做** | 图节点仍是 vault/library **文档**（`ExploreNodeInput.sourceKind = vault/library`），尚未上移到页面/实体层 |
| O-5 | 断言 ego 图（≤30 节点） | ❌ **未做** | 断言只出现在 records/evidence，不作为图节点；无 ego 展开入口 |
| O-6 | Recent 真分页 + 库列表限流 | ✅ 完成 | Recent 改为 keyset 分页（`nextOffset`/`nextCursor`，无 100 硬截断）；`library_list` 走 `listFilesPage`，SQL 带 `LIMIT ? OFFSET ?` 与 exact total |
| O-7 | Browse 查询批量化 | ✅ 完成 | `src/storage/browse-store.ts` 投影；过滤/facets 下推 SQL；anchor 按页内 id 批量查 |
| O-8 | 边权与阈值随规模调整 | ◐ **部分** | UI 可调 `minScore`（默认 0.05），但默认值不随记录数变化；无 df 剪词策略 |
| O-9 | 紧凑编码（数组化 nodes/edges） | ❌ **未做** | 输出仍为对象数组（`{id,sourceKind,title,degree}`），terms 随边携带 |
| O-10 | 布局缓存 | ❌ **未做** | 未发现服务端布局/缓存实现 |

## 二、与路线图（P0/P1）的关系

| 路线图项 | 本轮是否推进 |
|---|---|
| P0-2 工具输出契约回归 | 部分：新增 `tool-output-contracts.test.ts`（39 工具契约断言），本次 0.2.11 又补了 search 投影用例 |
| P1-4 Explore 性能与可读性 | 部分：LOD + 降级横幅；1000 节点 30fps 未压测 |
| P1-2 页面归并阈值 | 未动；O-4 依赖它 |

## 三、0.2.11 修复（本轮唯一运行时 bug）

`sag_search` 的 lean 投影把可选字段写成 `undefined` 键，宿主判定非法，
导致**所有**查询报 `Feature output must be bounded JSON`。

- 修复：4 个命中字段 + `degradedReason` 改为条件展开
- 测试：`tests/search-projection.test.ts`（3 用例）
- 提交：`2c2defb`
- 部署后实测：中文/英文查询均正常，`degraded:false`，无 bounded JSON

## 四、验证快照

| 项 | 结果 |
|---|---|
| typecheck | 0 错误 |
| 全量测试 | **53 文件 / 611 用例通过** |
| 运行时版本 | 0.2.11（两个 manifest 一致） |
| 冒烟：`sag_search`「关联探索 图谱」 | 2 命中（0.89 / 0.88） |
| 冒烟：`sag_search`「openclaw gateway」 | 3 命中 |
| 冒烟：`sag_records` / `sag_explore` | 正常（explore 返回 7 邻居 + term 权重） |

## 五、请 review 时确认

1. **O-4 / O-5 是否属于本期范围**？若属于，当前实现不满足（图仍是文档级，断言不进图）。
2. **O-8 的验收口径**：是"可调"即可，还是必须"随规模自适应"？
3. **O-9 / O-10 是否延后**？当前 O-3 的 LOD 已把载荷压到预算内，编码压缩与布局缓存属优化项。
4. **P0-1 冷启动样本**：目前 7 次，验收要求 ≥10 次，是否本轮补齐？
