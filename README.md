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

**桌面版（Windows exe）**

```bash
npm run desktop   # 先构建再用 Electron 壳启动，调试桌面行为
npm run dist:win  # 打包 Windows 发行包，产物在 dist-win/
```

产物说明：

| 文件 | 用途 |
| --- | --- |
| `dist-win/PhysicsDemo-<version>-portable.exe` | 单文件便携版，双击即用，无需安装 |
| `dist-win/PhysicsDemo-<version>-setup.exe` | NSIS 安装包，可选安装目录、创建桌面/开始菜单快捷方式 |
| `dist-win/win-unpacked/` | 免安装目录版，便于排查问题 |

桌面壳（`electron/main.cjs`）用自定义 `app://` 协议加载 `dist/`，让 IndexedDB / localStorage 拥有稳定的安全来源；渲染进程保持 `contextIsolation` + `sandbox`。打包首次运行会从镜像下载 Electron 运行时（`ELECTRON_MIRROR` 可换源），之后复用 `.electron-dist/` 本地副本，`electron-builder.yml` 里的 `electronDist` 即指向它。

---

## 界面与功能

![界面布局草图](docs/img/布局.png)

| 区域 | 内容 |
| --- | --- |
| 顶部工具栏 | 场景名、播放/暂停、单步（运行中置灰）、受力、重置、倍速（0.1×–4×）、撤销/重做、初中/高中模式、坐标系、网格/矢量/轨迹/吸附/平滑开关、**演示、对照、纸带**、保存、文件菜单 |
| 标签栏 | 实验标签（双击重命名、`×` 关闭、`+` 新建、右键菜单 / `Shift+F10`、方向键切换、拖动排序、横向滚动）、运行状态点、未保存蓝点、保存状态与自动保存开关 |
| 左侧组件库 | 20 种可拖拽组件，按「面与轨道 / 物体 / 连接件 / 障碍与缓冲 / 场」分组，组头可折叠，顶部带搜索框；下方**对象树**可锁定/隐藏/对齐 |
| 中间画布 | 场景绘制、选中与顶点编辑、框选/多选、吸附、缩放平移、受力矢量叠加、标尺测量；**演示模式**下铺满全屏并支持批注 |
| 右侧属性面板 | **属性 / 运动 / 受力分析 / 曲线** 四个 Tab；曲线支持 F-t、p-t、双体同图与线性拟合 |
| 底部时间轴 | 播放、单步前后、拖动定位、实时读数（`t`、`v`、`ΣF`、`E机`）、**实验数据抽屉**、**讲解节点** |

![组件模块草图](docs/img/组件模块.png)

<details>
<summary>组件库（20 种，5 类）</summary>

| 类别 | 组件（type） |
| --- | --- |
| 面与轨道 | `track` 轨道、`incline` 斜面、`ground` 地面、`belt` 传送带、`ring` 竖直圆环、`arc` 半圆环、`parabola` 抛物线轨、`stairs` 台阶、`valley` V 形谷、`rough` 粗糙段 |
| 物体 | `block` 滑块、`ball` 小球（可设电荷量 q）、`wedge` 可动斜劈（自由水平滑动，演示动量守恒） |
| 连接件 | `spring` 弹簧、`rope` 绳、`pendulum` 单摆、`pulley` 定滑轮（等长绳约束，阿特伍德机） |
| 障碍与缓冲 | `wall` 挡板、`bumper` 弹性缓冲垫（自带恢复系数） |
| 场 | `efield` 电磁场（匀强电场 + 垂直纸面磁场，多个场区按叠加原理合成） |

</details>

其它编辑能力：轨道端点/顶点吸附（端点、面、对齐、网格四类，带滞回）、接缝平滑焊接、双击轨道插入顶点、`Delete` 删顶点、方向键微调、滚轮以光标为锚点缩放（0.35×–4×）、`Alt`/中键平移、撤销/重做与复制粘贴；**框选 / Shift 加选 / `Ctrl+A` 全选**，多选可整体拖动、删除、复制，**`Ctrl+G` 编组**后点一下即整组选中；组件库搜索。画布右下角「标尺」（或 `M`）可在任意位置拖出测量线，读长度与倾角。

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
| 真实受力 | 重力、支持力、摩擦力、拉力、弹簧力、电场力 / 洛伦兹力、接触力等实际作用力 |
| 力的分解 | 选中一个力，画出它在当前坐标系下的两个分量与平行四边形辅助线 |
| 合力分析 | `ΣF = ΣFᵢ` 与 `a = ΣF/m` |

- 坐标系可切换 **自动 / 世界 x-y / 沿面-法向 / 径向-切向**。斜面自动给出 `G∥ = mg·sinθ`、`G⊥ = mg·cosθ`；圆周运动自动给出径向、切向基与 `ΣFᵣ = −mv²/r`。
- **不把「向心力」画成独立的力**——它是径向合力的效果。空中物体没有接触条目，支持力与摩擦自然消失；脱离轨道、多物体碰撞、静止但受约束都由当前求解结果决定。
- **矢量比例以 px/N 为单位，与物理世界的 px/m 完全独立**：滚轮缩放只改变箭头起点，长度、线宽、标注字号不变；超过 132 px 上限时整体收紧比例，保持各力之间的长度比。

### 坐标系标注层

顶栏「坐标系」→ 画布按下定原点、拖动定 X 轴方向（`Shift` 吸附 15°）、松开确认。可拖拽原点/旋转/轴长手柄，改名称、单位、刻度、显示开关，面板内附世界↔局部坐标换算实时校验。坐标系是**标注实体**，不进入 planck 世界、不参与碰撞，随场景 JSON 一起保存。

三种类型：全局直角、自定义旋转、**随物体运动（attached）**。attached 的原点每帧跟随所选物体，X 轴沿「物体相对旋转中心」的径向、Y 轴自动沿切向 —— 圆周运动的径向-切向分解不用再手动摆角度。解析结果只用于绘制与命中，**不写回文档**：保存的原点始终是旋转中心基准，切回全局坐标系不会丢位置。

### 课堂演示与批注

顶栏「演示」或 `P` 进入演示模式：隐藏组件库、属性面板与标签栏，画布铺满，画布标注字号放大 1.6×，镜头锁定；编辑默认锁定，防止学生上台误拖，工具条可临时解锁。演示工具条提供播放/单步/受力/倍速/全屏，以及**批注层**：

- 画笔、箭头、矩形、文字、橡皮、撤销、重做、清空；颜色与线宽可选。
- 批注画在独立覆盖层上，使用屏幕坐标，不写入实验文件、不影响物理、退出演示即清除（有笔迹时二次确认）。
- 「复制画面到剪贴板」「导出透明底 PNG」可把不含选中框/网格的画面直接粘进 PPT 或学案。

### 实验数据、曲线与报告

- **数据表**：时间轴的「数据」抽屉把当前帧记成一行（`t / v / a / x / y / E / p / ΣF / 备注`），支持组别、连续记录（0.1 s）、CSV 导出；随文档保存、导入与另存。
- **曲线**：除 `v / x / y / |a| / E` 外新增 `|p| / ΣF / Ek / Ep`，可同时对比最多 3 个物体；支持线性拟合，显示斜率、截距与 R²。
- **报告 2.0**：自包含 HTML，含场景参数、运动状态、受力列表、**多组数据表**、曲线、画布快照、结论区与 A4 打印样式，可直接打印为 PDF。
- **纸带**：顶栏「纸带」把录制轨迹按 50 Hz（可改）采样成点迹，给出累计位移、相邻位移与中心差分瞬时速度，可导出 CSV。

### 参数对照与只读播放器

- **对照**：顶栏「对照」选择物体与一个数值参数，A/B 各从 `t=0` 跑固定时长，输出末速度、位置、机械能、合力的差值。使用临时引擎顺序运行，不改当前实验、不引入第二套工作区。
- **播放器**：文件菜单「导出只读播放器 (.html)」把当前生产构建与场景 JSON 内联成单个 HTML；学生无需安装、可离线打开、可播放/暂停/拖动时间轴/看受力，但不能编辑。需在生产构建（`npm run build` + `npm run preview`）下导出。

### 场景导入导出

「保存」把当前标签落到 IndexedDB 并更新保存状态；「文件」菜单提供全部保存 / 另存为 / 导入 / 导出 `.physdemo` / 最近打开的实验。
导入**永远在新标签打开**，不会覆盖当前实验；旧版 `<场景名>.json` 也能导入（缺 `world` / `coordinateSystems` 时自动补默认值）。版本号高于当前程序的文件会被明确拒绝，而不是被静默降级解析。

### 交互与性能约定

- **点击只选择，拖动才编辑**：位移不足 3px 不销毁冻结的解算结果，暂停态下「点一下看看受力」不会丢掉接触状态与弹簧形变量。
- **指针会话有归属**：`pointerId` 区分多指；`pointercancel` 与 `lostpointercapture` 按「取消」回滚，不会凭空生成坐标系；双指可缩放平移。
- **脏渲染**：画布只在状态版本号、尺寸或 DPR 变化时重绘（特效存活期间按帧动画），暂停且无操作时不再持续 60fps 全量重画。
- **打开 / 切换标签即回到 `t=0`**：不重放保存时的末帧，按「播放」总是从头演示；切换期间所有会改动引擎的快捷键被拒绝执行。
- **写入更轻**：`simulation` 的运行时刻 / `bodyStates`、`runtime.simulationScene / engineIndex / trail / frame` 都不再写入（旧文件仍可读取），保存负载降到设计场景 + 基线 + 历史栈；IndexedDB 在同一事务内比较 `revision`，旧内容不会覆盖新内容。

---

## 快捷键

| 按键 | 功能 |
| --- | --- |
| `Space` | 播放 / 暂停（焦点在按钮、滑杆等控件上时交给控件本身） |
| `P` | 进入 / 退出演示模式（演示中 `Esc` 也可退出） |
| `F` | 切换受力分析模式 |
| `.` / `,` | 前进 / 后退一个物理步长 |
| `Delete` / `Backspace` | 删除选中顶点，否则删除选中实体或坐标系 |
| `Esc` | 依次取消标尺测量 → 坐标系草稿 → 坐标系选中 → 顶点 → 实体选中 |
| `↑ ↓ ← →` | 微调 0.1 m（按住 `Shift` 为 0.5 m）；多选时整组一起动 |
| `Shift + 单击` | 加选 / 取消加选 |
| `Ctrl/Cmd + A` | 全选画布对象 |
| `Ctrl/Cmd + G` / `+ Shift + G` | 编组 / 解组 |
| `M` | 标尺 / 量角器（画布上拖一条线读长度与倾角） |
| `R` | 重置：回到 t=0 的编辑态（丢弃未提交的改动，可撤销） |
| `Ctrl/Cmd + Z` | 撤销 |
| `Ctrl/Cmd + Shift + Z`、`Ctrl/Cmd + Y` | 重做 |
| `Ctrl/Cmd + C` / `+ V` | 复制 / 粘贴选中组件（多选时整组，组 id 重新生成） |
| `Ctrl/Cmd + S` | 保存当前实验（若已绑定磁盘文件，同时写回文件） |
| `Ctrl/Cmd + O` | 从磁盘打开实验（桌面原生对话框 / 浏览器文件选择） |
| `Ctrl/Cmd + Shift + S` | 全部保存 |

**焦点与输入的优先级**：聚焦在输入框 / 下拉框 / 可编辑区域时，除 `Ctrl+S` 之外的快捷键一律让位——`Ctrl+Z` 是浏览器的文本撤销，`↑↓←→` 与 `Delete` 是文本编辑。时间轴轨道聚焦后 `←` / `→` / `Home` / `End` 单步与跳转，且不会冒泡去移动画布上的物体。

**离开页面**：存在未保存修改时，关闭或刷新会触发浏览器原生的离开确认；正常退出且写入成功后才清除「异常退出」标记，避免下次启动误报崩溃恢复。

---

## 多标签实验工作区

**一个标签页就是一份独立的实验文件**：画布对象、坐标系、物理环境、视口、显示配置和撤销/重做历史全部按文档隔离。仿真运行态（跑到第几秒、末帧）不跨打开恢复：打开固定回到 `t=0` 编辑态。

### 文档内容

`ExperimentDocument`（`src/document/ExperimentDocument.ts`）沿用项目已有的 `Scene` / `Entity` / `CoordinateSystem` 模型，不另造一套物理对象：

| 分组 | 内容 |
| --- | --- |
| 基础信息 | `id`、`title`、`createdAt`、`updatedAt`、`schemaVersion`、`revision` |
| `scene` | 物体 / 轨道 / 坐标系等画布内容（即 `Scene`） |
| `physics` | 重力矢量、固定步长、摩擦开关、仿真模式 |
| `simulation` | 检查点 id；`currentTime` / `bodyStates` 仅为兼容旧文件保留，新保存写 0 / 空对象 |
| `viewport` | 缩放与平移（每个实验独立） |
| `display` / `ui` | 网格 / 矢量 / 轨迹 / 受力开关、初中高中模式、选中项、受力分析配置 |
| `runtime` | 重置基线与**独立**撤销/重做栈；旧文件的 `t=0` 场景 / 步号 / 轨迹仍可读，但新保存不再写入 |

### 引擎隔离

采用**单活动物理引擎模式**：全局只有一个 `PhysicsEngine` 与 `SnapshotTimeline`。切换标签时先落盘当前文档，自动暂停，再用目标文档的设计场景从 `t=0` 重建画布与面板——打开即回到开头（编辑态），不重放保存时的末帧；目标标签一律以**暂停态**呈现，需用户主动点播放。后台继续运行留作后续选项。

### 保存与恢复

| 触发 | 行为 |
| --- | --- |
| 普通编辑 | 500ms 防抖后写 IndexedDB |
| 连续拖动 | `beginEdit` 挂起、`endEdit` 松手后只写一次 |
| 仿真运行中 | 每 1.5s 写一个检查点 |
| 暂停 / 切换标签 / 关闭标签 / 切后台 | 立即写入 |
| 保存按钮 / `Ctrl+S` | 保存当前实验；`Ctrl+Shift+S` 全部保存 |

写入走**串行队列 + 文档版本号**，旧内容不会覆盖新内容；失败时状态明确显示「保存失败」并提供重试，不会把「点了保存」当成「已保存」。完整文档存 IndexedDB（`physicsdemo-workspace`），`localStorage` 只存标签顺序、活动标签与异常退出标记。重启后恢复全部标签、顺序、活动标签、视口与撤销历史，且**一律暂停**；仿真时刻不恢复，打开即 `t=0`。异常退出时可从当前标签对应的最近有效检查点恢复。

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
                        renderRevision/bumpRender（画布唯一的渲染失效信号）
  keyboard.ts           输入上下文判定：输入态 / 原生可交互元素 / 已被处理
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

项目把「物理对不对」当成可回归的工程指标，提供 Node 侧自检（无需浏览器）。一条命令跑完全部检查：

```bash
npm test   # 依次跑下面 13 个自检脚本，任一失败即中断
npm run build   # vue-tsc 类型检查 + Vite 生产构建
npm run test:e2e # 浏览器主路径（默认用本机 Edge；PW_CHANNEL=chromium 可换）
```

CI（`.github/workflows/ci.yml`）在每次 push / PR 上执行 `npm ci → npm run build → npm test`，Node 20，跳过 Electron 二进制下载。

| 命令 | 覆盖内容 | 当前结果 |
| --- | --- | --- |
| `npm run build` | `vue-tsc --noEmit` 类型检查 + Vite 生产构建 | 通过 |
| `npm run check:physics` | 112 项课本公式对拍：运动学、摩擦、碰撞守恒、圆环过顶临界、圆环实体边界（圆心球不瞬移、外部投射物不穿环、解析质点接管）、焊接接缝能量守恒、拱桥脱离、弹簧/绳、恢复系数、分段摩擦、确定性、统一受力管线（`ΣF=mg`、`N=mg`、`N=mg·cosθ`、`f=μmg·cosθ`、`|F|=k|Δx|`、`ΣFᵣ=−mv²/r`），以及电场 `a=qE/m`、磁场 `r=mv/(qB)`/`T=2πm/(qB)`、缓冲垫 `h′=e²h`、单摆周期 `T=2π√(L/g)` | **110 通过 / 2 已知偏差 / 0 失败** |
| `npm run check:templates` | 22 项教材模板对拍：自由落体、平抛、竖直上抛、斜面、光滑斜面接水平面、传送带、圆环/绳圆周过顶、拱桥、半圆碗、弹性碰撞、板块模型、弹簧振子、单摆 | **22 项全部通过** |
| `npm run check:runtime` | 48 项架构回归：暂停完全冻结、单步、时间轴预览与提交、画面与受力同源、确定性重放逐位一致、缩放 0.35×–4× 箭头长度不变、重置语义与可撤销性、脏渲染版本号（空闲不空转 / 变更即推进）、碰撞事件不回写时间轴快照、单摆摆球运行态命中测试，以及「绘制路径不得引用 `cam.scale`」的源码级守卫 | **48 项全部通过** |
| `npm run check:workspace` | 21 项多标签保存专项验收：对象/坐标系/重力隔离、打开/切换固定回到 `t=0`、保存不落盘运行态、关闭重开、会话与视口恢复、拖动防抖与串行写入不覆盖、删除引用保护、检查点随实验删除、恢复候选限定已打开标签、复制 ID 重生成且不保留旧选择态、导入新标签、崩溃恢复、保存失败显式报错、并发切换标签不串档、损坏文件不阻断启动 | **21 通过 / 0 失败** |
| `npm run check:field` | 9 项电磁场叠加规则：E 正交叠加 `a=qE/m`、反向 E 抵消、多个 B 与单个等效 B 的逐帧等价、回旋半径 `r=mv/(qB)`、大 B 区里嵌小 E 区时两者同时生效、场区外不受力 | **9 项全部通过** |
| `npm run check:pick` | 12 项命中测试：面状场区覆盖物体时仍能点中物体（拖动/hover 同源），点场区空白才选中场区，覆盖「场区在前/在后」两种层序与按帧移动后的物体 | **12 项全部通过** |
| `npm run check:external` | 11 项外力接入：Fx/Fy 每步施力且进受力管线、合力 `ΣF=ma`、默认不登记、重力仍正常登记、场力与外力的元数据不串 | **11 项全部通过** |
| `npm run check:export` | 20 项交付导出：自包含 HTML 报告（设置/状态/受力/曲线/画布快照）、CSV 表头与数值格式、HTML 转义、空数据与空画布边界提示 | **20 项全部通过** |
| `npm run check:components` | 77 项组件蓝图自检：几何/解析/接入状态，覆盖半圆环、V 形谷、粗糙段、抛物线、台阶、缓冲垫、单摆、电磁场、可动斜劈、定滑轮 | **77 项全部通过** |
| `npm run check:components2` | 14 项新组件对拍：阿特伍德机 `a=(m₂−m₁)g/(m₁+m₂)`、张力 `T=2m₁m₂g/(m₁+m₂)`、绳长守恒、等质量静止、可动斜劈水平动量守恒 | **14 项全部通过** |
| `npm run check:select` | 23 项多选与编组：单选写回 `selectedIds`、Shift 加选/取消、框选去重、编组后整组选中、解组、多选删除、多选复制粘贴（组 id 重生成且组内共享）、方向键整体微移 | **23 项全部通过** |
| `npm run check:coordinate` | 38 项坐标系服务：世界/局部往返、旋转基、刻度、手柄几何、重心分解，以及 attached 径向解析（给了径向用径向、没给沿用保存角度） | **38 项全部通过** |
| `npm run check:lab` | 21 项数据/对照：线性拟合斜率/R²、自由落体末速度与质量无关、参数补丁不污染原场景、schema v3 数据表与讲解节点往返、复制 ID 重生成、v2 旧文件补默认值 | **21 项全部通过** |

另有 2 个未接入 npm scripts 的辅助脚本：

```bash
# 场景重建性能基准
npx esbuild scripts/bench.ts --bundle --platform=node --format=cjs --outfile=.audit/bench.cjs --log-level=error && node .audit/bench.cjs

# 弹簧端点连接诊断探针（只打印，无断言）
npx esbuild scripts/_probe-spring.ts --bundle --platform=node --format=cjs --outfile=.audit/probe-spring.cjs --log-level=error && node .audit/probe-spring.cjs
```

`esbuild` 由 Vite 传递提供；`.audit/`、 `dist/`、`node_modules/` 均在 `.gitignore` 中。

---

## 场景文件格式

主格式为 `.physdemo`：外层 `{ format, schemaVersion, exportedAt, document }`，当前 `schemaVersion = 3`。`document` 即完整的 `ExperimentDocument`（见[多标签实验工作区](#多标签实验工作区)），其中 `scene` 沿用下面的旧场景结构。

v3 相对 v2 新增三个**可选**字段，旧文件缺失时自动补默认值：

| 字段 | 内容 |
| --- | --- |
| `lab` | `{ rows: LabRow[], activeGroup }`，实验数据表 |
| `annotations` | 时间轴讲解节点 `{ id, t, title, text, pause, camera? }[]` |
| `compare` | A/B 参数补丁 `{ a, b }`，记录最近一次对照配置 |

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
- 20 种组件全部接入物理引擎（含 `wedge` 可动斜劈、`pulley` 定滑轮）；`src/extra-components.ts` 只保留尚未实现的蓝图设计稿。
- 教学交付闭环已具备：**实验数据表、F-t/p-t 曲线与拟合、实验报告 2.0、曲线 CSV、现场截图/透明 PNG/剪贴板、纸带分析、A/B 参数对照、分步讲解节点、只读 HTML 播放器**，以及手动外力 `Fx / Fy`（进入统一受力管线）。
- 文件能力：桌面版提供原生打开/另存为/最近文件/在文件管理器中定位/Ctrl+O，`.physdemo` 文件关联与拖放打开；浏览器降级为 File System Access API 或导入/导出。
- 仍未实现：**云分享与账号协作**（与离线定位冲突，明确不做）、**光学/电学/热学/流体/杠杆等非力学内容**（定位为高中力学专题）、**传感器/串口真实数据接入**、**自动判题**。
- 两项**已知偏差刻意保留**：圆环 `R` 口径与课本差 9.9%（真实刚体几何 vs 课本质点口径，面板已并列展示）、方块过弯 5.5%（真实翻滚损耗）。强行对齐课本会破坏统一受力管线。
- 采用 [MIT 许可证](LICENSE)，版权归 PhysicsDemo contributors；如后续更换授权协议请同步更新 `LICENSE` 与打包配置里的 `copyright`。

---

## 文档

- [`docs/需求分析.md`](docs/需求分析.md) — 完整需求分析与逐阶段实现记录、物理规则审计、验证结果
- [`docs/document.md`](docs/document.md) — 原始需求与界面草图说明
- `docs/img/` — 界面布局草图、组件模块草图
