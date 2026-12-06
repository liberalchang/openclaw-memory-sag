# Explore 评分默认值来源（O-8）

日期：2026-12-06
范围：`sag_explore` 的默认 `minScore` 与文档频率（DF）剪词阈值。
代码常量与 JSDoc：`src/explore/graph.ts`（`resolveAdaptiveMinScore`、`resolveExploreMaxDfRatio`）。

## 1. 为什么需要随规模调整

Explore 边分是归一化 TF-IDF 向量（`w = weight * idf`，L2 归一化）的余弦内积：

- 词项 `idf = max(1e-6, ln((N - df + 0.5) / (df + 0.5)))`。
- 倒排表每个词截断到 101 条最强 posting，每个节点只保留 Top-5 邻居。

记录数上万后有两个独立问题：

1. **低 DF 组合的极值噪声**：两个无关记录恰好共享一个中频词，余弦分可落在 `0.06–0.14`；而共享 2 个以上主题词的真正关联通常在 `0.22–0.65`。固定 `0.05` 会把前者全部放进图。
2. **高 DF 泛词**：出现在 20%–45% 记录中的「项目 / 系统 / 会议 / 记录」等词 `idf ≈ 0.2–0.8`，会稀释文档向量的 L2 范数；当 `df ≥ N/2` 时原公式已 ≤ 0，旧实现仅 clamp 到 `1e-6`，同时在 101 posting 截断下制造同词伪团边。

因此 O-8 采用「**自适应 `minScore` + DF 剪词**」双管齐下：前者抑制低分巧合边，后者在构造 `DocVector` 之前移除泛词。

## 2. `minScore` 基线、斜率与封顶

```
resolveAdaptiveMinScore(N):
  N <= 100        -> 0.05
  N >  100        -> min(0.28, round(0.05 + 0.08 * log10(N / 100), 2))
```

- **基线 `0.05`**：0.2.11 的 `EXPLORE_DEFAULT_MIN_SCORE`，也是全部既有小库与单测的行为。
- **锚点 `N = 100`**：百条以内是「个人小库」，单词偶合仍是主要可解释信号，不上调。
- **对数斜率 `0.08`**：边分随 `log N` 缓慢增长。按上式：N=200→0.07、500→0.11、1,000→0.13、5,000→0.19、**10,000→0.21**、50,000→0.27。
- **封顶 `0.28`**：再往上调会让大批中等关联边消失、图过度碎片化；0.28 仍低于 2+ 主题词共现的典型区间 `0.22–0.65` 的下沿附近，保留主要结构。

| 记录数 N | `resolveAdaptiveMinScore(N)` | `resolveExploreMaxDfRatio(N)` |
|---:|---:|---:|
| 0 / 12 / 19 / 20 / 100 | 0.05 | 1.0 (<20) / 0.50 (20–100) |
| 200 | 0.07 | 0.30 |
| 1,000 | 0.13 | 0.30 |
| 5,000 | 0.19 | 0.15 |
| **10,000** | **0.21** | **0.15** |
| 100,000 | 0.28（封顶） | 0.15 |

## 3. DF 剪词分段阈值

`resolveExploreMaxDfRatio(N)` 决定 `df / docCount > maxDfRatio` 的词在建模前被丢弃：

| 语料规模 | `maxDfRatio` | 依据 |
|---|---:|---|
| N < 20 | `1.0`（关闭） | 极小语料的核心词天然出现在 >50% 文档中；保持 0.2.11 行为与既有单测不变 |
| 20 ≤ N < 200 | `0.50` | Robertson–Spärck Jones IDF 在 `df ≥ 0.5N` 时已 ≤ 0，旧实现仅 clamp 为 `1e-6`；显式剪除可清除幽灵倒排项 |
| 200 ≤ N < 2,000 | `0.30` | 出现于 >30% 记录的词多为领域通用词（如「项目」「系统」「会议」「记录」） |
| N ≥ 2,000 | `0.15` | 参照信息检索经验区间（scikit-learn `TfidfVectorizer` 大语料推荐 `max_df ∈ [0.10, 0.25]`）；万级下 >1,500 条记录共享的词已无区分度，且不再挤占 101 posting 名额 |

增量重建必须使用**全量语料的 DF 与文档数**（`corpusDocCount` / `corpusDocumentFrequency`），否则局部子集 IDF 会漂移，并可能按子集比例错误剪词。`incrementalReconcile` 已传入全量统计，其边分与全量重建一致（`tests/explore-scoring.test.ts` 覆盖）。

## 4. 防抖迟滞带

`reconcileExploreGraph` 未显式指定 `minScore` 时，先算 `target = resolveAdaptiveMinScore(rows.length)`：

- 若已有 `previous.min_score` 且 `|previous.min_score - target| < 0.02`，沿用旧值（允许增量更新，避免记录数小幅变化导致全量重建）。
- 漂移 `≥ 0.02`（约 1.8× 规模增长）才采用新值并触发重建。
- 显式传入 `minScore` 时按精确值比较（`< 1e-9`）。

实际采用的 `min_score` 与 `max_df_ratio` 会写入 `explore_graph_meta_v1` / `library_explore_graph_meta_v1`，便于诊断。

## 5. 如何临时覆盖

- **工具参数**：`sag_explore({ minScore: 0.35 })` 直接覆盖该次读路径；`view: "auto" | "clusters" | "nodes"` 与 `id` 展开同样接受 `minScore`。
- **Control UI**：滑块默认显示「自动 (0.xx)」（`effectiveMinScore` 由服务端回传）；拖动滑块即切换为手动值并写入请求；「重置为自动」清空手动值，让服务端重新使用自适应默认。
- **显式重建**：调用 `reconcileExploreGraph` 并传入 `options.minScore` 可覆盖并固定图谱构建阈值（维护任务不传，因此自动采用自适应值）。

## 6. 附：O-4 共享断言边分值（后续批次）

页面级图谱（O-4）的共享断言边使用 `s = w / (w + 2)`：

| 共享断言数 w | 1 | 2 | 3 | 5 | 10 |
|---|---:|---:|---:|---:|---:|
| score | 0.3333 | 0.5000 | 0.6000 | 0.7143 | 0.8333 |

该映射严格单调且天然高于默认 `minScore`，使「两页共享断言」的证据级边不会被语义阈值误删；O-8 的语义兜底边继续使用本文的 `minScore` 与 DF 剪词。
