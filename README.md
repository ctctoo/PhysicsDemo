# PhysicsDemo

> 面向中学力学的 2D 组件化物理实验台：拼装场景 → 运行仿真 → **冻结任意时刻** → 对这个瞬间做**受力分析**。
> 支持类似 VS Code 的**多标签实验工作区**：一个标签页 = 一份独立的 `.physdemo` 实验文件。

`Vue 3` · `TypeScript` · `Vite` · `planck.js` · `Canvas 2D` · `IndexedDB`

与「一个暂停按钮 + 几根力箭头」不同，PhysicsDemo 把受力数据交给物理引擎统一产生：支持力、摩擦力、碰撞冲量来自约束求解器，弹簧/绳/关节力来自施力处，分析层只读取同一帧快照。因此画面停住的那一刻，位置、速度、加速度、接触状态、弹簧形变量和受力箭头必然是同一份数据。

---

## 目录

- [快速开始](#快速开始)
- [界面与功能](#界面与功能)
- [核心能力](#核心能力)
- [快捷键](#快捷键)
- [多标签实验工作区](#多标签实验工作区)
- [架构](#架构)
- [验证](#验证)
- [场景文件格式](#场景文件格式)
- [项目状态与边界](#项目状态与边界)
- [文档](#文档)

---

## 快速开始

**环境要求**：Node.js ≥ 18、npm。

```bash
npm install
npm run dev
```

打开 <http://localhost:5173>。首屏创建一个空白实验标签，从左侧组件库拖入组件后按 `Space` 即可开始实验；顶栏下方的 `+` 可新建更多实验，标签之间互不影响。旧版场景 JSON 仍可通过「文件 → 导入」在新标签打开。

```bash
npm run build     # vue-tsc 类型检查 + 生产构建，产物在 dist/
npm run preview   # 本地预览构建结果
```

---

## 界面与功能

![界面布局草图](docs/img/布局.png)

| 区域 | 内容 |
| --- | --- |
| 顶部工具栏 | 场景名、播放/暂停、单步、受力、重置、倍速（0.25×–2×）、撤销/重做、初中/高中模式、坐标系、网格/矢量/轨迹/吸附/平滑开关、保存、文件菜单 |
| 标签栏 | 实验标签（双击重命名、`×` 关闭、`+` 新建、右键菜单、拖动排序、横向滚动）、运行状态点、未保存蓝点、保存状态与自动保存开关 |
| 左侧组件库 | 13 种可拖拽组件 |
| 中间画布 | 场景绘制、选中与顶点编辑、吸附、缩放平移、受力矢量叠加 |
| 右侧属性面板 | **属性 / 运动 / 受力分析** 三个 Tab |
| 底部时间轴 | 播放、单步前后、拖动定位、实时读数（`t`、`v`、`ΣF`、`E机`） |

![组件模块草图](docs/img/组件模块.png)

<details>
<summary>组件库（13 种）</summary>

| 类别 | 组件（type） |
| --- | --- |
| 轨道与接触面 | `track` 轨道、`incline` 斜面、`ground` 地面、`belt` 传送带、`rough` 粗糙段 |
| 曲线轨道 | `ring` 竖直圆环、`arc` 半圆环、`valley` V 形谷 |
| 运动物体 | `block` 滑块、`ball` 小球 |
| 障碍与连接 | `wall` 挡板、`spring` 弹簧、`rope` 绳 |

</details>

其它编辑能力：轨道端点/顶点吸附（端点、面、对齐、网格四类，带滞回）、接缝平滑焊接、双击轨道插入顶点、`Delete` 删顶点、方向键微调、滚轮以光标为锚点缩放（0.35×–4×）、`Alt`/中键平移、撤销/重做与复制粘贴。

**初中 / 高中模式**只改变属性面板的参数可见性（初中隐藏恢复系数、尺寸、自旋、阻尼等进阶项），不改变物理计算。

---

## 核心能力

### 时间冻结与确定性时间轴

- **暂停冻结整个物理世界**：不再步进，位置、线速度/角速度、当前加速度、弹簧形变量、接触状态、摩擦力/支持力、约束与仿真时间原地保留；不再是「只停渲染」。
- **任意时刻定位**：点击时间轴跳转、拖动实时预览、单步前进/后退一个 `Δt = 1/240 s` 物理步长。
- **不做接触力插值**：回跳从 `t=0` 关键快照确定性重放，前跳只补算剩余步长——碰撞和接触可能在单步内突变，插值会造出并不存在的「半个支持力」。
- **运行中点击滑块/小球会自动暂停并进入受力分析**，无需先找入口；需要重新编辑组件时按「重置」。

### 受力分析（Free Body Diagram）

右侧「受力分析」Tab 展示仿真时刻、质量、受力列表（大小 / 方向 / 分量）、运动状态、力的分解、接触与约束，以及 6 个显示开关（全部力、合力、力的分解、坐标系、数值与角度、自动/手动矢量比例）。

画布提供三种视图：

| 视图 | 内容 |
| --- | --- |
| 真实受力 | 重力、支持力、摩擦力、拉力、弹簧力、接触力等实际作用力 |
| 力的分解 | 选中一个力，画出它在当前坐标系下的两个分量与平行四边形辅助线 |
| 合力分析 | `ΣF = ΣFᵢ` 与 `a = ΣF/m` |

- 坐标系可切换 **自动 / 世界 x-y / 沿面-法向 / 径向-切向**。斜面自动给出 `G∥ = mg·sinθ`、`G⊥ = mg·cosθ`；圆周运动自动给出径向、切向基与 `ΣFᵣ = −mv²/r`。
- **不把「向心力」画成独立的力**——它是径向合力的效果。空中物体没有接触条目，支持力与摩擦自然消失；脱离轨道、多物体碰撞、静止但受约束都由当前求解结果决定。
- **矢量比例以 px/N 为单位，与物理世界的 px/m 完全独立**：滚轮缩放只改变箭头起点，长度、线宽、标注字号不变；超过 132 px 上限时整体收紧比例，保持各力之间的长度比。

### 坐标系标注层

顶栏「坐标系」→ 画布按下定原点、拖动定 X 轴方向（`Shift` 吸附 15°）、松开确认。可拖拽原点/旋转/轴长手柄，改名称、单位、刻度、显示开关，面板内附世界↔局部坐标换算实时校验。坐标系是**标注实体**，不进入 planck 世界、不参与碰撞，随场景 JSON 一起保存。

### 场景导入导出

「保存」把当前标签落到 IndexedDB 并更新保存状态；「文件」菜单提供全部保存 / 另存为 / 导入 / 导出 `.physdemo` / 最近打开的实验。
导入**永远在新标签打开**，不会覆盖当前实验；旧版 `<场景名>.json` 也能导入（缺 `world` / `coordinateSystems` 时自动补默认值）。

---

## 快捷键

| 按键 | 功能 |
| --- | --- |
| `Space` | 播放 / 暂停 |
| `F` | 切换受力分析模式 |
| `.` / `,` | 前进 / 后退一个物理步长 |
| `Delete` / `Backspace` | 删除选中顶点，否则删除选中实体或坐标系 |
| `Esc` | 依次取消坐标系草稿 → 坐标系选中 → 顶点 → 实体选中 |
| `↑ ↓ ← →` | 微调 0.1 m（按住 `Shift` 为 0.5 m） |
| `R` | 重置 |
| `Ctrl/Cmd + Z` | 撤销 |
| `Ctrl/Cmd + Shift + Z`、`Ctrl/Cmd + Y` | 重做 |
| `Ctrl/Cmd + C` / `+ V` | 复制 / 粘贴选中组件 |
| `Ctrl/Cmd + S` | 保存当前实验 |
| `Ctrl/Cmd + Shift + S` | 全部保存 |

输入框聚焦时不响应普通快捷键；时间轴轨道聚焦后 `←` / `→` 也可单步。

---

## 多标签实验工作区

**一个标签页就是一份独立的实验文件**：画布对象、坐标系、物理环境、仿真时刻、视口、显示配置和撤销/重做历史全部按文档隔离。

### 文档内容

`ExperimentDocument`（`src/document/ExperimentDocument.ts`）沿用项目已有的 `Scene` / `Entity` / `CoordinateSystem` 模型，不另造一套物理对象：

| 分组 | 内容 |
| --- | --- |
| 基础信息 | `id`、`title`、`createdAt`、`updatedAt`、`schemaVersion`、`revision` |
| `scene` | 物体 / 轨道 / 坐标系等画布内容（即 `Scene`） |
| `physics` | 重力矢量、固定步长、摩擦开关、仿真模式 |
| `simulation` | 当前时刻、运行状态、`bodyStates`、检查点 id |
| `viewport` | 缩放与平移（每个实验独立） |
| `display` / `ui` | 网格 / 矢量 / 轨迹 / 受力开关、初中高中模式、选中项、受力分析配置 |
| `runtime` | 重置基线、`t=0` 关键场景、引擎步号、冻结帧、**独立**撤销/重做栈、轨迹 |

### 引擎隔离

采用**单活动物理引擎模式**：全局只有一个 `PhysicsEngine` 与 `SnapshotTimeline`。切换标签时先把当前文档的完整状态捕获下来并落盘，自动暂停，再从目标文档的 `t=0` 关键场景确定性重放到保存时刻，恢复画布与面板；目标标签一律以**暂停态**呈现，需用户主动点播放。后台继续运行留作后续选项。

### 保存与恢复

| 触发 | 行为 |
| --- | --- |
| 普通编辑 | 500ms 防抖后写 IndexedDB |
| 连续拖动 | `beginEdit` 挂起、`endEdit` 松手后只写一次 |
| 仿真运行中 | 每 1.5s 写一个检查点 |
| 暂停 / 切换标签 / 关闭标签 / 切后台 | 立即写入 |
| 保存按钮 / `Ctrl+S` | 保存当前实验；`Ctrl+Shift+S` 全部保存 |

写入走**串行队列 + 文档版本号**，旧内容不会覆盖新内容；失败时状态明确显示「保存失败」并提供重试，不会把「点了保存」当成「已保存」。完整文档存 IndexedDB（`physicsdemo-workspace`），`localStorage` 只存标签顺序、活动标签与异常退出标记。重启后恢复全部标签、顺序、活动标签、视口与物理状态，且**一律暂停**。异常退出时可从最近有效检查点恢复。

### 标签操作

双击重命名、`×` 关闭（**不等于删除文件**）、`+` 新建（空白 / 从当前实验复制，复制时重新生成所有对象 ID）、右键菜单（重命名 / 复制 / 保存 / 显示文件位置 / 关闭当前 / 关闭其他）、拖动排序。`deleteDocument` 会拒绝删除仍被任何标签引用的实验。

---

## 架构

最重要的设计决策是**物理引擎、状态快照、受力分析、画布渲染四者彻底解耦**，四者共享同一份 `PhysicsSnapshot`。

```mermaid
flowchart LR
  S["Scene JSON<br/>组件 / 参数 / 环境"] --> E["PhysicsEngine<br/>planck.js 固定步长 1/240 s"]
  E --> F["外力 → 约束求解<br/>→ ForceAggregator"]
  F --> I["积分器<br/>位置/速度/加速度"]
  I --> P["PhysicsSnapshot<br/>每步一帧，纯数据"]
  P --> C["Canvas 渲染"]
  P --> A["受力分析 / 运动面板"]
  P --> T["时间轴"]
  T -. "确定性重放" .-> E
```

- `state.frame` 是**唯一活动帧**：画布位置、连接件、时间轴读数、运动面板、受力面板全部由它派生，暂停或拖动时间轴时不可能出现「画面停了、受力分析还用上一帧」。
- 力**只由引擎产生**：接触力取 `post-solve` 的冲量 `F = J/dt`（睡眠静止物体改读求解器保存在 manifold 中的累计冲量），弹簧/传送带摩擦在施力处登记，绳与轻杆取关节反力，圆环取解析支持力。分析层绝不根据位置反推 `N = mg·cosθ`。
- `t=0` 也有完整受力：用「步进一次取力 → 同场景重建回精确初态」的求解探针，不影响确定性重放。

<details>
<summary>目录结构</summary>

```
src/
  physics.ts            物理引擎（外力/约束/积分/快照）
  force-aggregator.ts   统一受力数据管线
  physics-state.ts      状态模型与数据契约
  snapshot.ts           PhysicsSnapshot 时间轴存储
  analysis.ts           坐标系、分解、屏幕空间矢量几何
  store.ts              活动文档状态、播放/暂停/重放、captureRuntime/restoreRuntime
  collision.ts paths.ts snap.ts scene.ts params.ts types.ts
  coordinates.ts coordinate-layer.ts extra-components.ts
  document/             ExperimentDocument / DocumentFactory
                        DocumentSerializer / DocumentMigration
  persistence/          PersistenceAdapter / IndexedDbAdapter / MemoryAdapter
                        DocumentRepository / AutoSaveManager / RecoveryManager
  workspace/            WorkspaceManager / DocumentManager / TabManager
                        WorkspaceSession
  simulation/           SimulationRuntimeManager / SimulationSnapshot
  components/           TopBar / DocumentTabBar / DocumentTab / NewDocumentMenu
                        SaveStatus / Palette / StageCanvas / Inspector
                        TimelineBar / ForcePanel / MotionPanel / CoordPanel
scripts/                physics-check / smoke-runtime / workspace-check
                        components-check / coordinate-check / bench / _probe-spring
docs/                   需求分析.md（需求 + 实现记录）、document.md、img/
```

</details>

---

## 验证

项目把「物理对不对」当成可回归的工程指标，提供 Node 侧自检（无需浏览器）：

| 命令 | 覆盖内容 | 当前结果 |
| --- | --- | --- |
| `npm run build` | `vue-tsc --noEmit` 类型检查 + Vite 生产构建 | 通过 |
| `npm run check:physics` | 80 项课本公式对拍：运动学、摩擦、碰撞守恒、圆环过顶临界、焊接接缝能量守恒、拱桥脱离、弹簧/绳、恢复系数、分段摩擦、确定性，以及统一受力管线（`ΣF=mg`、`N=mg`、`N=mg·cosθ`、`f=μmg·cosθ`、`|F|=k|Δx|`、`ΣFᵣ=−mv²/r`） | **78 通过 / 2 已知偏差 / 0 失败** |
| `npm run check:runtime` | 33 项架构回归：暂停完全冻结、单步、时间轴预览与提交、画面与受力同源、确定性重放逐位一致、缩放 0.35×–4× 箭头长度不变，以及「绘制路径不得引用 `cam.scale`」的源码级守卫 | **全通过** |
| `npm run check:workspace` | 15 项多标签保存专项验收：对象/坐标系/重力隔离、3 秒仿真切换恢复、关闭重开、会话与视口恢复、拖动防抖与串行写入不覆盖、删除引用保护、复制 ID 重生成、导入新标签、崩溃恢复、保存失败显式报错 | **15 通过 / 0 失败** |

另有 4 个未接入 npm scripts 的脚本，可按需运行：

```bash
# 新组件蓝图几何 / 解析自检
npx esbuild scripts/components-check.ts --bundle --platform=node --format=cjs --outfile=.audit/components-check.cjs --log-level=error && node .audit/components-check.cjs

# 坐标系变换服务自检
npx esbuild scripts/coordinate-check.ts --bundle --platform=node --format=cjs --outfile=.audit/coordinate-check.cjs --log-level=error && node .audit/coordinate-check.cjs

# 场景重建性能基准
npx esbuild scripts/bench.ts --bundle --platform=node --format=cjs --outfile=.audit/bench.cjs --log-level=error && node .audit/bench.cjs

# 弹簧端点连接诊断探针（只打印，无断言）
npx esbuild scripts/_probe-spring.ts --bundle --platform=node --format=cjs --outfile=.audit/probe-spring.cjs --log-level=error && node .audit/probe-spring.cjs
```

`esbuild` 由 Vite 传递提供；`.audit/`、 `dist/`、`node_modules/` 均在 `.gitignore` 中。

---

## 场景文件格式

主格式为 `.physdemo`：外层 `{ format, schemaVersion, exportedAt, document }`，`document` 即完整的 `ExperimentDocument`（见[多标签实验工作区](#多标签实验工作区)），其中 `scene` 沿用下面的旧场景结构。旧版纯 `Scene` JSON 仍可直接导入并自动迁移。

旧版 `Scene` 简化示例（参数可省略，读取时按各组件默认值补齐）：

```json
{
  "schemaVersion": "1.0",
  "meta": { "name": "斜面滑块" },
  "world": { "gravity": 9.8, "fixedStep": 0.004166666666666667 },
  "entities": [
    {
      "id": "track-1-a1b2",
      "type": "track",
      "name": "斜面",
      "x": 0, "y": 0, "rotation": 0,
      "points": [{ "x": 1, "y": 7.5 }, { "x": 5, "y": 4.2 }],
      "params": { "friction": 0.04 },
      "style": { "fill": "none", "stroke": "#5F5E5A" }
    },
    {
      "id": "block-2-c3d4",
      "type": "block",
      "name": "滑块",
      "x": 1.7, "y": 7.2, "rotation": -39.5,
      "params": { "mass": 1, "v0": 0, "direction": 0, "friction": 0.3, "width": 0.45, "height": 0.32 },
      "style": { "fill": "#E6F1FB", "stroke": "#378ADD" }
    }
  ],
  "coordinateSystems": []
}
```

`world.fixedStep` 即 `1/240 s`；`coordinateSystems` 为可选标注字段，旧文件缺省时按「无坐标系」处理。旧版文件里初中/高中模式不写入；`.physdemo` 会把它作为 `ui.mode` 随实验保存。

---

## 项目状态与边界

- 版本 `0.1.0`，定位为**教学演示原型**，不是通用物理引擎；`package.json` 中 `private: true`，未发布到 npm。
- `src/extra-components.ts` 中还有 6 个组件蓝图（抛物线轨、台阶、可动斜劈、定滑轮、弹性缓冲垫、单摆）仅为设计稿，尚未接入物理引擎。
- P3 的「受力分析过程记录 / 导出实验报告」尚未实现；`external` 外力类型已在数据契约中预留。未来新增实验只要向统一引擎注册自身的力与约束，即可自动接入受力分析。
- 本仓库目前**未附带 LICENSE 文件**；如需开源使用请先与维护者确认。

---

## 文档

- [`docs/需求分析.md`](docs/需求分析.md) — 完整需求分析与逐阶段实现记录、物理规则审计、验证结果
- [`docs/document.md`](docs/document.md) — 原始需求与界面草图说明
- `docs/img/` — 界面布局草图、组件模块草图
