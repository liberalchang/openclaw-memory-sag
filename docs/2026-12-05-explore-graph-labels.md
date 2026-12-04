# 关联探索图谱：标签优先级、碰撞剔除与悬停高亮（v0.2.9）

- 日期：2026-12-05
- 分支：`polish/explore-graph-labels`，从 `main`（66fab6d）切出
- 插件：`openclaw-memory-sag`（0.2.8 → 0.2.9）
- 目标宿主：OpenClaw `>=2026.12.1`
- 范围：仅 Control UI 的 Explore 关系图渲染；不修改工具 API、契约、记录格式或 scribes。

## 1. 现状问题

0.2.8 的图谱渲染（`src/control-ui/graph-render.ts`）有三个直接限制：

1. **标签硬阈值**：只有 `nodes.length <= 60` 且 `scale >= 0.7` 时才画标签，否则整张图一个标签都没有。
   节点数刚超过 60 时信息量骤降，缩放稍微拉远也会全部消失。
2. **点击才显示自己的标签**：`selectedId` 只负责节点/边的强调，外加显示选中节点标题；未选中时所有
   节点共用同一套硬阈值，没有“先保留关键节点”的策略。
3. **没有悬停反馈**：`pointermove` 只用于拖拽平移；没有命中检测、邻居高亮或 tooltip。用户无法在
   密集图上快速确认某个点是什么、和谁相连。

## 2. 与 Obsidian 关系图谱的行为对照

Obsidian 本体闭源，本实现没有查看、反编译或引用其源码。对照的是用户对 Obsidian 关系图谱的可见
行为描述，以及同类开源图可视化项目的公开文档/示例：

- **Obsidian（行为描述）**：标签尽量显示，重叠时自动取舍；悬停节点时高亮邻居并显示完整名称。
- **Sigma.js / graphology**：Sigma 的标签按重要性/缩放决定是否渲染，常见示例在 `enterNode` 事件里
  收集邻居并淡化其他节点；graphology 提供邻接结构，ForceAtlas2 负责布局。本项目没有引入这两个
  依赖，只借鉴“按重要性渲染标签 + 悬停邻域聚焦”的行为。
- **Cytoscape.js**：其标签配置包含最小缩放字号、文本溢出等概念；社区常用 label collision 思路对
  标签矩形做贪心避让。本项目用纯 Canvas 实现等价的矩形占位 + 贪心剔除，不引入 Cytoscape。

因此本版本没有引入新依赖，布局仍是原有的确定性弹簧/斥力实现；改动集中在标签选择、文字绘制和
指针交互。

## 3. 实现要点

### 3.1 可测试的纯函数

`src/control-ui/graph-render.ts` 新增/导出：

```ts
export function graphNodeRadius(degree: number): number;

export function graphLabelFontSize(scale: number): number;
// 10 * scale，夹取到 [8, 14]；非法 scale 回退到 10px。

export function graphLabelPriority(selected: boolean, hovered: boolean): number;
// 选中 = 3，悬停 = 2，其他 = 1。

export function pickGraphNode(
  worldX: number,
  worldY: number,
  nodes: readonly GraphPickNode[],
  scale: number,
): string | null;
// 世界坐标命中检测；阈值 max(radius * 1.8, 8 / scale)，返回最近节点。

export function neighborHighlight(nodeId: string, edges: readonly GraphEdge[]): Set<string>;
// 返回节点自身 + 所有直接邻居（无向，from/to 都算）。

export function layoutGraphLabels(
  entries: readonly GraphLabelEntry[],
  measure: GraphLabelMeasure,
  padding?: number,
): GraphLabelPlacement[];
// measure(text, fontSize) 可注入；测试里用固定宽度，运行时用 canvas.measureText。
```

`GraphLabelEntry` 携带屏幕坐标、节点半径、度数、优先级、字号和截断上限；`GraphLabelPlacement`
返回被接受的标题、基线坐标与用于碰撞的矩形。

### 3.2 标签优先级与贪心碰撞

每一帧为视野附近（画布外扩约 36px）的节点生成候选标签，按以下顺序排序：

1. `priority` 降序：选中（3）> 悬停（2）> 普通（1）；
2. 同优先级按 `degree` 降序，保留连接更多的关键节点；
3. 再按 `id` 升序，保证同一份数据每次绘制结果稳定。

逐条尝试放置：

- 标签中心对齐节点中心，基线位于节点下方 `radius + 10` 处；
- 标签矩形为 `[x - width/2, x + width/2] × [baseline - fontSize, baseline + 2]`；
- 与已接受矩形做 AABB 相交检测，额外留 2px 间距；
- 重叠则直接跳过低优先级标签，不移动、不换行；
- 第一条标签永远会被接受，因此画布内有节点时不会出现“一个标签都没有”。

普通标签默认截断到 18 个字符，选中/悬停标签截断到 30 个字符；完整标题始终保留在 HTML tooltip 中。
原来“节点数 ≤ 60 且 scale ≥ 0.7”的硬阈值已删除。

### 3.3 字号与颜色

- 字号：`graphLabelFontSize(scale)`，以 10px 为基准；`scale = 0.5` 时为 8px，`scale = 2` 时为
  14px，中间线性变化。
- 颜色：继续使用挂载/`resize` 时由 `getComputedStyle(canvas).color` 解析出的 `labelColor`，保持
  亮/暗主题一致；绘制路径不重复读取样式。
- 标签在所有节点之后绘制，避免被后绘制的节点覆盖。

### 3.4 悬停高亮与 tooltip

- `pointermove` 且未拖拽时，把屏幕坐标换算到世界坐标，调用 `pickGraphNode` 做命中检测；
  阈值同时考虑节点半径和 8 屏幕像素的最小热区，缩小后小节点仍然可悬停。
- 邻接表在 `refreshDerived()` 中预计算（`Map<string, Set<string>>`，包含自身）；命中节点变化时才
  重绘，同一节点内移动只更新 tooltip 位置，不重复做标签布局。
- 悬停时：悬停节点加外圈描边；其自身与直接邻居保持不透明，其余节点淡化到 0.24；边只保留与悬停
  节点相连的强调。没有悬停时，选中态的淡化行为与 0.2.8 一致（非选中节点 0.42）。
- 悬停节点标签使用优先级 2、最多 30 字；选中节点使用优先级 3。两者重叠时选中标签先占位。
- tooltip 是追加在 `.sag-explore-graph-pane` 内的 HTML overlay（`pointer-events: none`），显示完整
  标题与本地化的 kind（Vault / Library）；靠近画布右/下边缘时自动翻到鼠标另一侧。
- 悬停时 `cursor: pointer`；拖拽时 `grabbing`；`pointerleave` 清除悬停并恢复 `grab`。按下指针开始
  拖拽时清除悬停，避免平移过程中保留过期的邻居高亮。
- 点击选中、拖拽平移、滚轮缩放的逻辑保持不变；滚轮缩放后会按新缩放重新做一次悬停命中。

### 3.5 性能

- 命中检测只遍历预计算的 `pickNodes` 数组，世界坐标距离计算不分配对象；
- 邻居集合来自预计算邻接表，每次悬停变化只取一次 `Set`；
- 标签碰撞使用普通数组和 AABB 比较；节点上限为接口的 100，单帧成本很低；
- `measureText` 只在标签布局时调用，普通指针移动（悬停节点不变）不会触发重绘/重新测量。

## 4. 测试

新增 `tests/explore-graph-labels.test.ts`（15 个纯函数用例）和
`tests/explore-graph-hover.test.ts`（2 个 jsdom 集成用例），保留并继续运行
`tests/graph-label-contrast.test.ts`（6 个用例）：

- 字号：0.5 → 8、1 → 10、1.4/2 → 14，非法 scale 回退 10；
- 命中阈值：scale 1 时 8 屏幕像素下限生效，scale 2 时 `radius*1.8` 生效；高度数节点热区更大；
  最近节点优先；无命中返回 `null`；
- 邻居集合：双向边、孤立节点只含自身；
- 优先级：选中 3 > 悬停 2 > 普通 1；
- 碰撞：同位置只保留最高优先级；同优先级按度数、再按 id；分离矩形全部保留；注入 measure 控制
  碰撞宽度；50 个重叠候选至少保留 1 个；普通/聚焦标签分别截断到 18/30 字。
- jsdom 集成：悬停节点后 tooltip 可见、标题与 kind 正确、`cursor: pointer`；`pointerleave` 清除
  tooltip 并恢复 `grab`；悬停期间点击仍能选中节点。

验证命令：

```bash
npx tsc -p tsconfig.json --noEmit
npx tsc -p tsconfig.ui.json --noEmit
npx vitest run
npm run build
```

## 5. 未覆盖与风险

- **未在真实低端设备做大节点量压测**：Explore 接口默认 `GRAPH_LIMIT = 100`，本实现的 O(n²) 标签
  碰撞在几百节点量级仍应可控，但 500+ 节点、持续拖拽时的帧率没有真机基准数据。
- **CJK/emoji 宽度依赖 `measureText`**：纯函数测试使用注入宽度；实际浏览器的字体回退可能导致
  轻微宽度误差，碰撞会略微保守或激进，但不会越界绘制。
- **tooltip 仅指针交互**：键盘/辅助技术仍通过下方列表和详情面板获取完整标题；未增加
  `aria-describedby` 或键盘触发的 tooltip。
- **标签视口剔除是近似**：只根据节点中心外扩固定边距决定是否参与布局，画布边缘的标签仍可能被
  Canvas 裁切一部分；未实现标签级裁剪或边缘翻位。
