import { markRaw, reactive } from 'vue';
import { PhysicsEngine } from './physics';
import { SnapshotTimeline } from './snapshot';
import { bodyStatesOf, defaultFbdSettings, linkViewsOf, vlen } from './physics-state';
import type { FbdSettings, ImpactEvent, LinkViewData, PhysicsBody, PhysicsSnapshot } from './physics-state';
import { clone, createDefaultScene, createEntity, endBodyId, entityBounds, hasExplicitEnds, hitTestAtFrame, linkEnds, moveEntityBy, syncLinkGeometry, uid } from './scene';
import { clampParam } from './params';
import { createCoordinateSystem, normalizeRotation, snapAngle } from './coordinates';
import type { CoordinateSystem } from './coordinates';
import type { BodyState, Entity, EntityType, Scene, SceneMode, Vec2Model } from './types';
import { deepClone } from './document/DocumentFactory';
import type { SaveReason, LabRow, StepAnnotation, CompareConfig } from './document/ExperimentDocument';
import type { RuntimeSnapshot } from './simulation/SimulationSnapshot';

export const engine = new PhysicsEngine();

/**
 * 单一数据源：state.frame 是当前冻结 / 播放中的物理快照。
 * 画布、时间轴读数、运动面板、受力分析面板全部只读它，
 * 因此暂停或拖动时间轴时不可能出现「画面停了、受力分析还用上一帧」。
 */
export const state = reactive({
  scene: createDefaultScene(),
  selectedId: null as string | null,
  /** 多选：selectedId 是主选中（属性面板看它），selectedIds 是整组操作对象 */
  selectedIds: [] as string[],
  selectedVertex: null as number | null,
  running: false,
  mode: 'senior' as SceneMode,
  showGrid: true,
  showVectors: true,
  showTrail: true,
  showImpacts: true,
  snap: true,
  smooth: true,
  snapHint: null as { x: number; y: number; kind: string; guideX: number | null; guideY: number | null } | null,
  time: 0,
  /** 已记录到的最远仿真时刻 */
  recordedTime: 0,
  /** 时间轴总长度，随录制自动延长 */
  timelineSpan: 10,
  scrubbing: false,
  speed: 1,
  status: '就绪',
  states: {} as Record<string, BodyState>,
  linkViews: {} as Record<string, LinkViewData>,
  /** 当前活动帧（markRaw：帧是纯数据，不需要深度响应式代理） */
  frame: null as PhysicsSnapshot | null,
  fbd: defaultFbdSettings() as FbdSettings,
  inspectorTab: 'props' as 'props' | 'motion' | 'force' | 'chart',
  /** 坐标系工具：创建模式 / 当前选中的坐标系 / 两步创建的中间态 */
  coordTool: false,
  /** 标尺 / 量角器：null = 没量过；关闭工具后结果保留，Esc 或再次测量覆盖 */
  measureTool: false,
  measure: null as { a: Vec2Model; b: Vec2Model } | null,
  selectedCoordId: null as string | null,
  coordDraft: null as { origin: Vec2Model; rotation: number; moved: boolean } | null,
  /** 画布视口：按文档保存，切换标签时随文档恢复 */
  viewport: { zoom: 1, px: 0, py: 0 },
  trail: [] as Vec2Model[],
  undoCount: 0,
  redoCount: 0,

  /** 演示模式：纯会话态，不写文档；切标签自动退出 */
  presentation: {
    active: false,
    locked: true,
    fontScale: 1.6,
  },
  /** 实验数据表：随文档保存 */
  labRows: [] as LabRow[],
  labGroup: '第 1 组',
  /** 时间轴讲解节点：随文档保存 */
  annotations: [] as StepAnnotation[],
  /** 到达讲解点时展示的卡片；null = 没有暂停 */
  stepCard: null as StepAnnotation | null,
  /** A/B 参数对照配置：随文档保存 */
  compare: null as CompareConfig | null,
  /** 数据抽屉是否展开（会话态） */
  labOpen: false,
  /** 窄屏下的抽屉面板：组件库 / 属性面板 */
  mobilePanel: 'none' as 'none' | 'palette' | 'inspector',
});

let baseline: Scene = clone(state.scene);
/** t=0 关键快照：确定性重放永远从它出发，不受之后的编辑影响 */
let simulationScene: Scene | null = null;
const timeline = new SnapshotTimeline();
/** 引擎当前所处的步号（正常播放时恒等于 timeline.lastIndex） */
let engineIndex = 0;

/* ---------------- 工作区钩子（由 WorkspaceManager 注入，避免 store 反向依赖 UI） ---------------- */

export interface WorkspaceHooks {
  /** 文档内容变化；reason 决定防抖还是立即落盘 */
  onDirty(reason: SaveReason): void;
  /** 连续拖动开始：暂停该文档的自动保存 */
  onSuspend(): void;
  /** 连续拖动结束：只在内容变化时补一次保存 */
  onResume(): void;
}

let hooks: WorkspaceHooks = { onDirty: () => {}, onSuspend: () => {}, onResume: () => {} };
/**
 * 抑制深度而不是布尔：切换标签时 WorkspaceManager 与 store 会各自包一层，
 * 布尔值被内层的 finally 提前置回 false，外层的抑制立刻失效。
 */
let suppressDepth = 0;

export function setWorkspaceHooks(next: WorkspaceHooks): void {
  hooks = next;
}

export function markDirty(reason: SaveReason = 'edit'): void {
  if (suppressDepth === 0) hooks.onDirty(reason);
}

/** 装载文档期间暂停脏标记：恢复动作本身不是「用户修改」 */
export function withSuppressedDirty(fn: () => void): void {
  suppressDepth += 1;
  try {
    fn();
  } finally {
    suppressDepth = Math.max(0, suppressDepth - 1);
  }
}

/** 场景名与标签标题是同一个字段，重命名必须通知自动保存 */
export function renameScene(name: string): void {
  const value = name.slice(0, 80);
  if (state.scene.meta.name === value) return;
  state.scene.meta.name = value;
  markDirty('rename');
}

/** 顶栏 / 面板的显示开关统一入口，保证改动能被自动保存捕获 */
export function setDisplayFlag(
  key: 'showGrid' | 'showVectors' | 'showTrail' | 'showImpacts' | 'snap' | 'smooth' | 'mode' | 'inspectorTab' | 'speed' | 'fbd',
  value: boolean | number | string
): void {
  (state as unknown as Record<string, unknown>)[key] = value;
  bumpRender();
  markDirty('display');
}

export const fixedStep = (): number => simulationScene?.world.fixedStep ?? state.scene.world.fixedStep;

/* ---------------- 演示模式（会话态） ---------------- */

export function enterPresentation(): void {
  state.presentation.active = true;
  state.presentation.locked = true;
  state.stepCard = null;
  state.status = '演示模式 · 编辑已锁定';
  bumpRender();
}

export function exitPresentation(): void {
  state.presentation.active = false;
  state.stepCard = null;
  state.status = '就绪';
  bumpRender();
}

export function togglePresentation(): void {
  if (state.presentation.active) exitPresentation();
  else enterPresentation();
}

export function setPresentationLocked(locked: boolean): void {
  state.presentation.locked = locked;
  state.status = locked ? '演示模式 · 编辑已锁定' : '演示模式 · 编辑已解锁';
}

/* ---------------- 实验数据表 ---------------- */

/** 记录当前帧；没有选中物体时取第一个刚体 */
export function recordLabRow(): LabRow | null {
  const body = selectedBody() ?? Object.values(state.frame?.bodies ?? {})[0] ?? null;
  if (!body) {
    state.status = '当前没有可记录的物体';
    return null;
  }
  const g = state.frame?.gravity ?? state.scene.world.gravity;
  const v = vlen(body.velocity);
  const row: LabRow = {
    id: uid('lab'),
    group: state.labGroup || '第 1 组',
    t: state.time,
    bodyId: body.id,
    bodyName: body.name,
    v,
    a: vlen(body.acceleration),
    x: body.position.x,
    y: body.position.y,
    e: 0.5 * body.mass * v * v + body.mass * g * body.position.y,
    px: body.mass * body.velocity.x,
    py: body.mass * body.velocity.y,
    netF: body.netMagnitude,
    note: '',
  };
  state.labRows.push(row);
  markDirty('edit');
  state.status = `已记录第 ${state.labRows.length} 组数据（t=${row.t.toFixed(3)} s）`;
  return row;
}

export function removeLabRow(id: string): void {
  const i = state.labRows.findIndex((r) => r.id === id);
  if (i < 0) return;
  state.labRows.splice(i, 1);
  markDirty('edit');
}

export function clearLabRows(): void {
  if (!state.labRows.length) return;
  state.labRows = [];
  markDirty('edit');
  state.status = '已清空数据表';
}

export function setLabGroup(name: string): void {
  const clean = name.trim().slice(0, 40) || '第 1 组';
  if (clean === state.labGroup) return;
  state.labGroup = clean;
  markDirty('edit');
}

export function updateLabNote(id: string, note: string): void {
  const row = state.labRows.find((r) => r.id === id);
  if (!row || row.note === note) return;
  row.note = note.slice(0, 200);
  markDirty('edit');
}

/* ---------------- 时间轴讲解节点 ---------------- */

export function addAnnotation(t = state.time): StepAnnotation {
  const item: StepAnnotation = {
    id: uid('step'),
    t: Math.max(0, Number(t.toFixed(3))),
    title: `讲解点 ${state.annotations.length + 1}`,
    text: '',
    pause: true,
    camera: { zoom: state.viewport.zoom, px: state.viewport.px, py: state.viewport.py },
  };
  state.annotations.push(item);
  state.annotations.sort((a, b) => a.t - b.t);
  markDirty('edit');
  state.status = `已在 ${item.t.toFixed(2)} s 添加讲解点`;
  return item;
}

export function updateAnnotation(id: string, patch: Partial<StepAnnotation>): void {
  const item = state.annotations.find((a) => a.id === id);
  if (!item) return;
  Object.assign(item, patch);
  if (typeof patch.t === 'number') item.t = Math.max(0, patch.t);
  state.annotations.sort((a, b) => a.t - b.t);
  markDirty('edit');
}

export function removeAnnotation(id: string): void {
  const i = state.annotations.findIndex((a) => a.id === id);
  if (i < 0) return;
  state.annotations.splice(i, 1);
  if (state.stepCard?.id === id) state.stepCard = null;
  markDirty('edit');
}

/** 讲解卡片关闭后继续播放；不要把当前时间再次触发 */
export function dismissStepCard(): void {
  state.stepCard = null;
  bumpRender();
}

/* ---------------- A/B 参数对照 ---------------- */

export function setCompare(config: CompareConfig | null): void {
  state.compare = config;
  markDirty('edit');
}

/* ---------------- 历史记录（快照式） ---------------- */

const undoStack: string[] = [];
const redoStack: string[] = [];
const HISTORY_LIMIT = 60;
let pendingSnapshot: string | null = null;
let pendingScene: string | null = null;

function snap(): string {
  return JSON.stringify({ scene: state.scene, sel: state.selectedId });
}

function snapScene(): string {
  return JSON.stringify(state.scene);
}

function syncCounts(): void {
  state.undoCount = undoStack.length;
  state.redoCount = redoStack.length;
}

function pushUndo(json: string): void {
  undoStack.push(json);
  if (undoStack.length > HISTORY_LIMIT) undoStack.shift();
  redoStack.length = 0;
  syncCounts();
}

export function withHistory(fn: () => void): void {
  const beforeScene = snapScene();
  const beforeFull = snap();
  fn();
  if (beforeScene !== snapScene()) {
    pushUndo(beforeFull);
    markDirty('edit');
  }
}

export function beginEdit(): void {
  if (pendingSnapshot === null) {
    pendingSnapshot = snap();
    pendingScene = snapScene();
    // 连续拖动物体期间不写磁盘，松手后由 endEdit 补一次
    hooks.onSuspend();
  }
}

export function endEdit(): void {
  const changed = pendingSnapshot !== null && pendingScene !== snapScene();
  if (changed) pushUndo(pendingSnapshot as string);
  pendingSnapshot = null;
  pendingScene = null;
  hooks.onResume();
  if (changed) markDirty('edit');
}

/**
 * 切换 / 关闭标签前结算未提交的连续编辑。
 * beginEdit 的 onSuspend 挂在「当时的 activeId」上：拖拽中途切走，
 * resume 会落到新文档，旧文档就永远处于「暂停自动保存」状态。
 */
export function abortPendingEdit(): void {
  if (pendingSnapshot === null) return;
  endEdit();
}

function applySnapshot(json: string): void {
  const parsed = JSON.parse(json) as { scene: Scene; sel: string | null };
  state.scene = parsed.scene;
  state.selectedId = parsed.sel;
  state.selectedVertex = null;
  if (state.selectedCoordId && !coordinateSystems().some((c) => c.id === state.selectedCoordId)) {
    state.selectedCoordId = null;
  }
  baseline = clone(state.scene);
  rebuild();
  state.status = '已撤销';
  markDirty('edit');
}

/** 重命名 / 显示配置等不涉及历史的改动，也统一走它通知工作区 */
export function markViewportDirty(): void {
  bumpRender();
  markDirty('viewport');
}

export function undo(): void {
  if (restoring || !undoStack.length) return;
  // 运行中撤销会把引擎换掉：先正式暂停，避免「时间轴还在跑、场景已经变了」
  if (state.running) pause();
  const json = undoStack[undoStack.length - 1];
  const before = snap();
  try {
    applySnapshot(json);
  } catch {
    // 历史快照可能来自旧版本或外部导入：丢弃这一条，不让整个界面崩掉
    undoStack.pop();
    syncCounts();
    state.status = '撤销失败：历史快照已损坏，已丢弃该条';
    return;
  }
  undoStack.pop();
  redoStack.push(before);
  syncCounts();
}

export function redo(): void {
  if (restoring || !redoStack.length) return;
  if (state.running) pause();
  const json = redoStack[redoStack.length - 1];
  const before = snap();
  try {
    applySnapshot(json);
  } catch {
    redoStack.pop();
    syncCounts();
    state.status = '重做失败：历史快照已损坏，已丢弃该条';
    return;
  }
  redoStack.pop();
  undoStack.push(before);
  syncCounts();
}

/* ---------------- 渲染失效信号 ---------------- */

/**
 * 画布渲染的唯一失效信号。
 * 画布是 Canvas 2D 手绘，没有虚拟 DOM 帮它判断「要不要重画」；
 * 用一个单调递增的版本号代替每帧全量重绘：任何会改变画面的写入都要 bumpRender()。
 * 这里是普通模块变量而不是 reactive：渲染循环每帧轮询它，不需要响应式代理开销。
 */
let renderRev = 0;

export function bumpRender(): void {
  renderRev += 1;
}

export function renderRevision(): number {
  return renderRev;
}

/** 已录制的快照序列（只读）：曲线图按时间绘制 v-t / x-t / a-t / E-t */
export function recordedFrames(): readonly PhysicsSnapshot[] {
  return timeline.all;
}

/* ---------------- 选择 ---------------- */

export function selectedEntity(): Entity | null {
  return state.scene.entities.find((e) => e.id === state.selectedId) ?? null;
}

/** 当前活动帧中被选中的刚体（受力分析唯一的数据入口） */
export function selectedBody(): PhysicsBody | null {
  const id = state.selectedId;
  if (!id) return null;
  const bodies = state.frame?.bodies;
  if (!bodies) return null;
  // 单摆等"一个组件内部生成刚体"的组件：按 <id>#bob 约定找到它的摆球
  return bodies[id] ?? bodies[`${id}#bob`] ?? null;
}

export function select(id: string | null): void {
  state.selectedId = id;
  state.selectedCoordId = null;
  state.selectedVertex = null;
  state.trail = [];
  state.snapHint = null;
  state.fbd.selectedForceId = null;
  // 成组后点其中任意一个，整组一起选中
  const picked = id ? state.scene.entities.find((e) => e.id === id) : null;
  const group = picked?.params.group;
  state.selectedIds = !id
    ? []
    : typeof group === 'string' && group
      ? state.scene.entities.filter((e) => e.params.group === group).map((e) => e.id)
      : [id];
  bumpRender();
}

/** Shift + 点击：加选 / 取消加选，主选中始终是最后点的那个 */
export function toggleSelect(id: string): void {
  const has = state.selectedIds.includes(id);
  state.selectedIds = has ? state.selectedIds.filter((x) => x !== id) : [...state.selectedIds, id];
  state.selectedId = has ? (state.selectedIds[0] ?? null) : id;
  state.selectedCoordId = null;
  state.selectedVertex = null;
  state.fbd.selectedForceId = null;
  bumpRender();
}

/** 框选：矩形内（包围盒相交）的实体全部选中 */
export function selectMany(ids: string[]): void {
  state.selectedIds = [...new Set(ids)];
  state.selectedId = state.selectedIds[state.selectedIds.length - 1] ?? null;
  state.selectedCoordId = null;
  state.selectedVertex = null;
  state.fbd.selectedForceId = null;
  bumpRender();
}

/** 把当前多选打成一个组：点击组内任一对象会整组选中，Ctrl+G 可反复重组 */
export function groupSelected(): void {
  if (state.selectedIds.length < 2) {
    state.status = '先选中两个以上对象（Shift + 点击或框选）';
    return;
  }
  const key = uid('group');
  withHistory(() => {
    for (const e of state.scene.entities) {
      if (state.selectedIds.includes(e.id)) e.params.group = key;
    }
  });
  state.selectedIds = state.scene.entities.filter((e) => e.params.group === key).map((e) => e.id);
  state.status = `已编组 ${state.selectedIds.length} 个对象`;
  touch();
  bumpRender();
}

export function ungroupSelected(): void {
  const ids = state.selectedIds;
  if (!ids.length) return;
  withHistory(() => {
    for (const e of state.scene.entities) {
      if (ids.includes(e.id)) delete e.params.group;
    }
  });
  state.status = '已解除编组';
  touch();
  bumpRender();
}

export function selectVertex(index: number | null): void {
  state.selectedVertex = index;
  bumpRender();
}

/* ---------------- 对象管理：锁定 / 隐藏 / 对齐 ---------------- */

export function toggleEntityLock(id: string): void {
  const e = state.scene.entities.find((x) => x.id === id);
  if (!e) return;
  e.locked = !e.locked;
  markDirty('edit');
  bumpRender();
}

export function toggleEntityHidden(id: string): void {
  const e = state.scene.entities.find((x) => x.id === id);
  if (!e) return;
  e.hidden = !e.hidden;
  if (e.hidden && state.selectedIds.includes(id)) {
    state.selectedIds = state.selectedIds.filter((x) => x !== id);
    if (state.selectedId === id) state.selectedId = state.selectedIds[0] ?? null;
  }
  markDirty('edit');
  bumpRender();
}

export function renameEntity(id: string, name: string): void {
  const e = state.scene.entities.find((x) => x.id === id);
  const clean = name.trim().slice(0, 40);
  if (!e || !clean || e.name === clean) return;
  withHistory(() => {
    e.name = clean;
  });
  touch();
  bumpRender();
}

const movableSelection = (): Entity[] =>
  state.scene.entities.filter((e) => state.selectedIds.includes(e.id) && !e.locked && !e.hidden);

export function alignSelected(mode: 'left' | 'right' | 'top' | 'bottom' | 'centerX' | 'centerY'): void {
  const list = movableSelection();
  if (list.length < 2 || frozenEditBlocked()) return;
  const boxes = list.map((e) => ({ e, b: entityBounds(e) }));
  const left = Math.min(...boxes.map((x) => x.b.minX));
  const right = Math.max(...boxes.map((x) => x.b.maxX));
  const top = Math.max(...boxes.map((x) => x.b.maxY));
  const bottom = Math.min(...boxes.map((x) => x.b.minY));
  const cx = (left + right) / 2;
  const cy = (top + bottom) / 2;
  withHistory(() => {
    for (const { e, b } of boxes) {
      let dx = 0;
      let dy = 0;
      if (mode === 'left') dx = left - b.minX;
      else if (mode === 'right') dx = right - b.maxX;
      else if (mode === 'top') dy = top - b.maxY;
      else if (mode === 'bottom') dy = bottom - b.minY;
      else if (mode === 'centerX') dx = cx - (b.minX + b.maxX) / 2;
      else dy = cy - (b.minY + b.maxY) / 2;
      if (dx || dy) moveEntityBy(e, dx, dy);
    }
  });
  touch();
  bumpRender();
}

export function distributeSelected(axis: 'x' | 'y'): void {
  const list = movableSelection();
  if (list.length < 3 || frozenEditBlocked()) return;
  const items = list
    .map((e) => {
      const b = entityBounds(e);
      return { e, c: axis === 'x' ? (b.minX + b.maxX) / 2 : (b.minY + b.maxY) / 2 };
    })
    .sort((a, b) => a.c - b.c);
  const first = items[0].c;
  const last = items[items.length - 1].c;
  const gap = (last - first) / (items.length - 1);
  withHistory(() => {
    items.forEach((item, i) => {
      if (i === 0 || i === items.length - 1) return;
      const target = first + gap * i;
      const delta = target - item.c;
      if (Math.abs(delta) > 1e-9) moveEntityBy(item.e, axis === 'x' ? delta : 0, axis === 'y' ? delta : 0);
    });
  });
  touch();
  bumpRender();
}

/* ---------------- 坐标系（标注实体，不进物理世界） ---------------- */

/** 懒初始化：旧场景没有 coordinateSystems 字段时按需补空数组 */
export function coordinateSystems(): CoordinateSystem[] {
  if (!state.scene.coordinateSystems) state.scene.coordinateSystems = [];
  return state.scene.coordinateSystems;
}

export function selectedCoordinateSystem(): CoordinateSystem | null {
  const id = state.selectedCoordId;
  return id ? coordinateSystems().find((c) => c.id === id) ?? null : null;
}

export function setCoordTool(on: boolean): void {
  state.coordTool = on;
  state.coordDraft = null;
  bumpRender();
  if (on) {
    state.inspectorTab = 'props';
    state.status = '坐标系：单击定原点，拖动定 X 轴方向（Shift 吸附 15°）';
  } else state.status = '就绪';
}

/** 第一步：按下时确定原点 */
export function beginCoordDraft(origin: Vec2Model): void {
  state.coordDraft = { origin: { x: origin.x, y: origin.y }, rotation: 0, moved: false };
  bumpRender();
}

/** 第二步：拖动确定 X 轴正方向 */
export function updateCoordDraft(rotation: number, shift = false): void {
  const d = state.coordDraft;
  if (!d) return;
  d.rotation = normalizeRotation(shift ? snapAngle(rotation, 15) : rotation);
  d.moved = true;
  bumpRender();
}

export function commitCoordDraft(): void {
  const d = state.coordDraft;
  if (!d) return;
  state.coordDraft = null;
  const cs = createCoordinateSystem(uid('coord'), d.origin, d.rotation, {
    name: `坐标系 ${coordinateSystems().length + 1}`,
  });
  withHistory(() => {
    coordinateSystems().push(cs);
  });
  state.selectedCoordId = cs.id;
  state.selectedId = null;
  state.selectedVertex = null;
  state.coordTool = false;
  state.inspectorTab = 'props';
  state.status = '已创建坐标系';
  touch();
}

export function cancelCoordDraft(): void {
  state.coordDraft = null;
  state.coordTool = false;
  state.status = '已取消';
  bumpRender();
}

export function selectCoord(id: string | null): void {
  state.selectedCoordId = id;
  if (id) {
    state.selectedId = null;
    state.selectedIds = [];
    state.selectedVertex = null;
    state.inspectorTab = 'props';
  }
  bumpRender();
}

export type CoordPatch = Omit<Partial<CoordinateSystem>, 'display' | 'scale'> & {
  display?: Partial<CoordinateSystem['display']>;
  scale?: Partial<CoordinateSystem['scale']>;
};

/** 属性面板 / 画布拖拽共用的补丁入口；history=false 用于连续拖动 */
export function patchCoordinateSystem(patch: CoordPatch, history = true): void {
  const cs = selectedCoordinateSystem();
  if (!cs) return;
  const apply = () => {
    const { display, scale, ...rest } = patch;
    Object.assign(cs, rest);
    if (display) cs.display = { ...cs.display, ...display };
    if (scale) cs.scale = { ...cs.scale, ...scale };
  };
  if (history) {
    withHistory(apply);
    touch();
  } else apply();
  bumpRender();
}

export function removeCoordinateSystem(id?: string): void {
  const target = id ?? state.selectedCoordId;
  if (!target) return;
  const list = coordinateSystems();
  const i = list.findIndex((c) => c.id === target);
  if (i < 0) return;
  withHistory(() => {
    list.splice(i, 1);
    if (state.selectedCoordId === target) state.selectedCoordId = null;
  });
  touch();
  state.status = '已删除坐标系';
}

export function setSmooth(value: boolean): void {
  if (frozenEditBlocked()) return;
  state.smooth = value;
  rebuild();
  markDirty('display');
}

export function setSnap(value: boolean): void {
  state.snap = value;
  if (!value) state.snapHint = null;
  bumpRender();
  markDirty('display');
}

export function touch(): void {
  baseline = clone(state.scene);
  markDirty('edit');
}

/* ---------------- 帧发布与确定性重放 ---------------- */

/** 所有 UI 状态都从这里同步，保证画面 / 读数 / 受力分析取的是同一帧 */
function publishFrame(frame: PhysicsSnapshot | null): void {
  state.frame = frame ? markRaw(frame) : null;
  state.time = frame?.timestamp ?? 0;
  state.states = bodyStatesOf(frame);
  state.linkViews = linkViewsOf(frame);
  // 画面、时间轴读数、受力面板都派生自这一帧：发布即失效
  bumpRender();
}

function setRecorded(index: number): void {
  engineIndex = index;
  state.recordedTime = index * fixedStep();
  state.timelineSpan = Math.max(10, Math.ceil(state.recordedTime / 5) * 5);
}

/**
 * 重建整个仿真：从当前设计场景建立 t=0 关键快照。
 * 结构 / 参数修改、重置、首次播放都走这里，保证「编辑态」和「运行态」同源。
 */
export function rebuild(): void {
  engine.destroy();
  engine.build(state.scene, state.smooth);
  engine.primeInitialForces();
  simulationScene = clone(state.scene);
  timeline.clear();
  timeline.resetAt(0, engine.snapshot(0, 0));
  setRecorded(0);
  state.running = false;
  state.scrubbing = false;
  state.trail = [];
  state.snapHint = null;
  state.fbd.selectedForceId = null;
  state.stepCard = null;
  lastStepTriggered = null;
  publishFrame(timeline.last());
}

/**
 * 把物理引擎恢复到指定步号。
 * 不做接触力插值：碰撞与接触状态可能在单步内突变，插值会造出不存在的「半个支持力」。
 *   - 向后：从 t=0 关键快照确定性重放整个区间；
 *   - 向前：从引擎当前状态继续步进剩余步长。
 */
function restoreTo(index: number): void {
  if (!simulationScene) {
    rebuild();
    return;
  }
  if (index === engineIndex) return;
  if (index > engineIndex) {
    const step = fixedStep();
    timeline.truncateAfter(engineIndex);
    for (let i = engineIndex + 1; i <= index; i += 1) {
      engine.step(step);
      timeline.append(engine.snapshot(i, i * step));
    }
    setRecorded(index);
    return;
  }

  engine.replayFrom(simulationScene, state.smooth);
  timeline.clear();
  timeline.resetAt(0, engine.snapshot(0, 0));
  const step = fixedStep();
  for (let i = 1; i <= index; i += 1) {
    engine.step(step);
    timeline.append(engine.snapshot(i, i * step));
  }
  setRecorded(index);
}

/** 是否已存在可检视的仿真（决定画布是「编辑」还是「暂停检视」） */
export function hasSimulation(): boolean {
  return engine.active && (timeline.length > 1 || state.running || state.time > 1e-9);
}

/**
 * 冻结态编辑守卫：有可检视仿真时场景只读。
 * 画布点击早已按 hasSimulation 分流，但键盘、属性面板、组件库仍能改场景并 rebuild()，
 * 一步就把用户正在观察的仿真换回 t=0。所有改场景的入口统一先问这里。
 * 显示开关、坐标系标注与文件/标签操作不影响物理世界，不经过此守卫。
 */
export function frozenEditBlocked(): boolean {
  if (restoring || !hasSimulation()) return false;
  state.status = '已运行过仿真：按 R 重置回编辑态后才能修改';
  return true;
}

/* ---------------- 运行控制 ---------------- */

export function play(): void {
  if (restoring) return;
  if (!engine.active || !timeline.length) rebuild();
  const target = state.frame?.index ?? engineIndex;
  if (target !== engineIndex) restoreTo(target);
  lastStepTriggered = null;
  state.stepCard = null;
  state.running = true;
  state.scrubbing = false;
  state.status = '运行中';
}

/**
 * 暂停 = 冻结整个物理世界：不再调用 engine.step，位置、线速度 / 角速度、
 * 当前加速度、弹簧形变量、接触状态、摩擦力 / 支持力、约束、仿真时间全部原地保留。
 * 刻意不再 writeBack 到设计场景，否则编辑数据会污染 t=0 关键快照。
 */
export function pause(): void {
  if (!state.running) return;
  state.running = false;
  state.status = '已暂停';
  // 暂停 = 立即持久化当前完整仿真状态（提案要求，不是等防抖）
  markDirty('pause');
}

export function togglePlay(): void {
  if (state.running) pause();
  else play();
}

export function stepOnce(): void {
  if (restoring) return;
  /**
   * 运行中单步会把 running 静默置为 false：界面上「单步按钮置灰」与快捷键
   * 必须给同一个答案，否则按 `.` 就像程序自己停了。
   */
  if (state.running) {
    state.status = '运行中无法单步，请先暂停 (Space)';
    return;
  }
  if (!engine.active || !timeline.length) rebuild();
  const current = state.frame?.index ?? engineIndex;
  if (current !== engineIndex) restoreTo(current);
  restoreTo(engineIndex + 1);
  publishFrame(timeline.at(engineIndex) ?? timeline.last());
  state.running = false;
  state.scrubbing = false;
  state.status = '单步';
  pushTrail();
  markDirty('edit');
}

/**
 * 时间轴定位。commit=false 时只切换活动帧做实时预览，不动引擎（拖动时零延迟）；
 * 松手 / 点击时 commit=true，把引擎一并复原到该时刻并截断旧未来。
 */
export function seekToTime(t: number, commit = true): void {
  if (restoring) return;
  if (!engine.active || !timeline.length) rebuild();
  const step = fixedStep();
  const wanted = Math.max(0, Math.round(t / step));
  state.running = false;
  if (!commit) {
    const index = Math.min(wanted, timeline.lastIndex);
    publishFrame(timeline.at(index) ?? timeline.last());
    state.scrubbing = true;
    state.status = '预览中';
    return;
  }
  restoreTo(wanted);
  publishFrame(timeline.at(wanted) ?? timeline.last());
  state.scrubbing = false;
  state.status = '已暂停';
  markDirty('pause');
}

export function endScrub(t: number): void {
  seekToTime(t, true);
}

/** 运行过程中直接点击滑块 / 小球 → 自动暂停并进入受力分析，不必先找入口 */
export function inspectEntity(id: string | null): void {
  if (state.running) pause();
  if (id !== state.selectedId) select(id);
  const e = id ? state.scene.entities.find((x) => x.id === id) : null;
  if (e && (e.type === 'block' || e.type === 'ball')) {
    state.fbd.enabled = true;
    state.inspectorTab = 'force';
    state.status = '受力分析 · 已暂停';
    markDirty('display');
  }
}

export function toggleAnalysis(): void {
  state.fbd.enabled = !state.fbd.enabled;
  if (!state.fbd.enabled) {
    state.inspectorTab = 'props';
    state.status = state.running ? '运行中' : '已暂停';
    markDirty('display');
    return;
  }
  if (state.running) pause();
  state.inspectorTab = 'force';
  const e = selectedEntity();
  if (!e || (e.type !== 'block' && e.type !== 'ball')) {
    const first = state.scene.entities.find((x) => x.type === 'block' || x.type === 'ball');
    if (first) select(first.id);
  }
  state.status = '受力分析 · 已暂停';
  markDirty('display');
}

/**
 * 重置回「编辑态」。
 * 单键 R 就能触发，所以必须进历史栈——否则误按一次就把整个场景的编辑工作抹掉。
 */
export function reset(): void {
  if (restoring) return;
  state.running = false;
  withHistory(() => {
    state.scene = clone(baseline);
    if (state.selectedId && !state.scene.entities.some((e) => e.id === state.selectedId)) {
      state.selectedId = null;
    }
    if (state.selectedCoordId && !coordinateSystems().some((c) => c.id === state.selectedCoordId)) {
      state.selectedCoordId = null;
    }
    state.coordTool = false;
    state.coordDraft = null;
    state.fbd.selectedForceId = null;
  });
  rebuild();
  state.status = '就绪';
  markDirty('edit');
}

function pushTrail(): void {
  if (!state.showTrail || !state.selectedId) return;
  const bodies = state.frame?.bodies;
  const b = bodies?.[state.selectedId] ?? bodies?.[`${state.selectedId}#bob`];
  if (!b) return;
  state.trail.push({ x: b.position.x, y: b.position.y });
  if (state.trail.length > 600) state.trail.shift();
}

let lastStepTriggered: string | null = null;

/** 播放过程中跨过讲解点：回到精确时刻并暂停，保证卡片与画面同一帧 */
function maybePauseAtAnnotation(from: number, to: number): void {
  if (!state.annotations.length || to <= from) return;
  const hit = state.annotations.find(
    (a) => a.pause && a.id !== lastStepTriggered && a.t > from + 1e-9 && a.t <= to + 1e-9
  );
  if (!hit) return;
  lastStepTriggered = hit.id;
  state.running = false;
  seekToTime(hit.t, true);
  state.stepCard = hit;
  state.status = `讲解点：${hit.title}`;
  bumpRender();
}

export function gotoAnnotation(id: string): void {
  const a = state.annotations.find((x) => x.id === id);
  if (!a) return;
  lastStepTriggered = a.id;
  seekToTime(a.t, true);
  state.stepCard = a;
  bumpRender();
}

export function stepAnnotation(dir: -1 | 1): void {
  const list = [...state.annotations].sort((a, b) => a.t - b.t);
  if (!list.length) return;
  const current = state.time;
  const next =
    dir > 0
      ? list.find((a) => a.t > current + 1e-6) ?? null
      : [...list].reverse().find((a) => a.t < current - 1e-6) ?? null;
  if (next) gotoAnnotation(next.id);
}

export function tick(dtSeconds: number): void {
  if (restoring || !state.running) return;
  if (!engine.active || !timeline.length) rebuild();
  const current = state.frame?.index ?? engineIndex;
  if (current !== engineIndex) restoreTo(current);
  const fromTime = state.time;

  const step = fixedStep();
  let acc = dtSeconds * state.speed;
  let guard = 0;
  // 步数上限随本次要补的仿真时长走：隐藏预览被节流到 ~1Hz 时，一个 tick 可能要
  // 补满 1s（≈240 步），固定 40 步会把仿真拖成慢放。绝对上限 600 步防螺旋失控。
  const maxSteps = Math.min(600, Math.ceil(acc / step) + 1);
  /** 一个渲染帧内可能跑多个物理步，碰撞往往发生在中间步；
   *  只发布最后一步的话，碰撞帧永远轮不到被展示，特效与读数都会丢失。
   *  这里把本帧内所有步的碰撞事件合并，挂到发布帧上。 */
  const pendingImpacts: ImpactEvent[] = [];
  while (acc >= step && guard < maxSteps) {
    engine.step(step);
    const snap = engine.snapshot(engineIndex + 1, (engineIndex + 1) * step);
    timeline.append(snap);
    if (snap.impacts.length) pendingImpacts.push(...snap.impacts);
    setRecorded(engineIndex + 1);
    acc -= step;
    guard += 1;
  }
  /**
   * 合并后的碰撞事件只能进入「本次渲染帧」。
   * 过去直接写回 timeline.last().impacts，会把前后多个物理步的碰撞永久写进
   * 那一帧的快照；回拖时间轴到该帧时，所有这些碰撞会同时显示。
   */
  const lastFrame = timeline.last();
  publishFrame(
    pendingImpacts.length && lastFrame
      ? { ...lastFrame, impacts: pendingImpacts }
      : lastFrame
  );
  pushTrail();

  maybePauseAtAnnotation(fromTime, state.time);

  if (engine.outOfBounds) {
    state.running = false;
    state.status = '物体已飞出视野，已自动暂停';
  }
}

/* ---------------- 场景编辑 ---------------- */

export function addEntity(type: EntityType): void {
  if (frozenEditBlocked()) return;
  const entity = createEntity(type, 3, 6.2);
  const spot = findSpot(entity);
  shiftEntity(entity, spot.x - entity.x, spot.y - entity.y);
  withHistory(() => {
    state.scene.entities.push(entity);
    state.selectedId = entity.id;
    state.selectedVertex = null;
  });
  touch();
  rebuild();
}

function findSpot(entity: Entity): { x: number; y: number } {
  if (entity.type === 'ground') return { x: 9, y: 1.6 };
  // 场区本来就该罩住其他组件，按"空位"摆放反而摆不进去
  if (entity.type === 'efield') return { x: 8.5, y: 6 };
  // 斜劈左下角贴着地面顶面；滑轮挂在高处，两侧才有空间垂绳
  if (entity.type === 'wedge') {
    const g = state.scene.entities.find((e) => e.type === 'ground');
    return { x: 6, y: g ? g.y : 1.6 };
  }
  if (entity.type === 'pulley') return { x: 9, y: 8.5 };
  const others = state.scene.entities.map((e) => entityBounds(e));
  const candidates: { x: number; y: number }[] = [];
  for (let y = 8.5; y >= 2; y -= 1.5) {
    for (let x = 2.5; x <= 16; x += 2) candidates.push({ x, y });
  }
  candidates.push({ x: 3, y: 6.2 });
  for (const c of candidates) {
    shiftEntity(entity, c.x - entity.x, c.y - entity.y);
    const b = entityBounds(entity);
    const pad = 0.35;
    const clash = others.some(
      (o) =>
        b.minX - pad < o.maxX && b.maxX + pad > o.minX && b.minY - pad < o.maxY && b.maxY + pad > o.minY
    );
    if (!clash) return c;
  }
  return { x: 3, y: 6.2 };
}

function shiftEntity(e: Entity, dx: number, dy: number): void {
  moveEntityBy(e, dx, dy);
}

export function removeSelected(): void {
  if (frozenEditBlocked()) return;
  if (state.selectedCoordId) {
    removeCoordinateSystem();
    return;
  }
  if (!state.selectedId) return;
  const ids = (state.selectedIds.length ? state.selectedIds : [state.selectedId]).filter((id) => {
    const e = state.scene.entities.find((x) => x.id === id);
    return !!e && !e.locked;
  });
  if (!ids.length) {
    state.status = '选中的对象已锁定，解锁后才能删除';
    return;
  }
  withHistory(() => {
    // 从后往前 splice，保持 entities 数组对象不变（工作区/画布都持有它）
    for (let i = state.scene.entities.length - 1; i >= 0; i -= 1) {
      if (ids.includes(state.scene.entities[i].id)) state.scene.entities.splice(i, 1);
    }
    state.selectedId = null;
    state.selectedIds = [];
    state.selectedVertex = null;
  });
  touch();
  rebuild();
}

export function deleteSelectedVertex(): boolean {
  if (frozenEditBlocked()) return false;
  const entity = selectedEntity();
  const index = state.selectedVertex;
  if (!entity || entity.type !== 'track' || !entity.points || index === null) return false;
  if (entity.locked) return false;
  if (entity.points.length <= 2) return false;
  withHistory(() => {
    entity.points!.splice(index, 1);
    state.selectedVertex = null;
  });
  touch();
  rebuild();
  return true;
}

let clipboard: Entity[] = [];

export function copySelected(): void {
  const ids = state.selectedIds.length ? state.selectedIds : [state.selectedId];
  clipboard = state.scene.entities.filter((e) => ids.includes(e.id)).map((e) => clone(e));
}

export function pasteClipboard(): void {
  if (frozenEditBlocked() || !clipboard.length) return;
  const pasted: Entity[] = [];
  const groupMap = new Map<string, string>();
  for (const src of clipboard) {
    const entity = clone(src);
    entity.id = uid(entity.type);
    shiftEntity(entity, 0.6, -0.4);
    if (entity.type === 'track' && entity.points) entity.points = entity.points.map((p) => ({ ...p }));
    // 组 id 也要重新生成（同组仍共享新 id），否则粘贴件会和原组一起被选中
    if (typeof entity.params.group === 'string') {
      const old = entity.params.group;
      if (!groupMap.has(old)) groupMap.set(old, uid('group'));
      entity.params.group = groupMap.get(old)!;
    }
    pasted.push(entity);
  }
  withHistory(() => {
    state.scene.entities.push(...pasted);
    state.selectedIds = pasted.map((e) => e.id);
    state.selectedId = state.selectedIds[state.selectedIds.length - 1] ?? null;
    state.selectedVertex = null;
  });
  touch();
  rebuild();
}

export function nudgeSelected(dx: number, dy: number): void {
  if (restoring || frozenEditBlocked()) return;
  const cs = selectedCoordinateSystem();
  if (cs) {
    withHistory(() => {
      cs.origin = { x: cs.origin.x + dx, y: cs.origin.y + dy };
    });
    touch();
    return;
  }
  const entity = selectedEntity();
  if (!entity) return;
  if (entity.locked) {
    state.status = `「${entity.name}」已锁定，解锁后才能移动`;
    return;
  }
  const index = state.selectedVertex;
  withHistory(() => {
    if (entity.type === 'track' && entity.points && index !== null) {
      const p = entity.points[index];
      entity.points[index] = { x: p.x + dx, y: p.y + dy };
      return;
    }
    // 多选整体微移：逐个走同一个 moveEntityBy，避免各自吸附导致相对错位
    if (index === null && state.selectedIds.length > 1) {
      for (const e of state.scene.entities) {
        if (state.selectedIds.includes(e.id) && !e.locked) shiftEntity(e, dx, dy);
      }
      return;
    }
    shiftEntity(entity, dx, dy);
  });
  touch();
  rebuild();
}

export function updateParam(key: string, value: number | string | boolean): void {
  if (frozenEditBlocked()) return;
  const entity = selectedEntity();
  if (!entity) return;
  if (entity.locked) {
    state.status = `「${entity.name}」已锁定，解锁后才能改参数`;
    return;
  }
  const next = typeof value === 'number' ? clampParam(entity.type, key, value) : value;
  if (entity.params[key] === next) return;
  withHistory(() => {
    entity.params[key] = next;
  });
  touch();
  rebuild();
}

/** 对指定实体写参数（用于「把环内小球初速设为临界值」这类跨实体操作） */
export function updateEntityParam(id: string, key: string, value: number | string | boolean): void {
  if (frozenEditBlocked()) return;
  const entity = state.scene.entities.find((e) => e.id === id);
  if (!entity) return;
  const next = typeof value === 'number' ? clampParam(entity.type, key, value) : value;
  if (entity.params[key] === next) return;
  withHistory(() => {
    entity.params[key] = next;
  });
  touch();
  rebuild();
}

export function updateTransform(key: 'x' | 'y' | 'rotation', value: number): void {
  if (frozenEditBlocked()) return;
  const entity = selectedEntity();
  if (!entity || entity.locked || entity[key] === value) return;
  withHistory(() => {
    entity[key] = value;
  });
  touch();
  rebuild();
}

/**
 * 面板里设置弹簧/绳某端的连接方式。
 *   ''     = 固定在该点（不随任何物体移动）
 *   bodyId = 跟随该物体（球/滑块中心）
 *   'auto' = 恢复自动吸附（按距离找最近物体/表面，旧行为）
 *
 * 切换时先把两端冻结成显式坐标：没被操作的那一端不会因为重新吸附而跳走。
 */
export function setLinkEndBinding(which: 'a' | 'b', value: string): void {
  if (frozenEditBlocked()) return;
  const e = selectedEntity();
  if (!e || (e.type !== 'spring' && e.type !== 'rope')) return;
  withHistory(() => {
    if (value === 'auto') {
      delete e.params.aBody;
      delete e.params.bBody;
      delete e.params.bx;
      delete e.params.by;
      return;
    }
    const view = state.linkViews[e.id];
    const ends = linkEnds(e);
    const viewBinding = (v: LinkViewData['a'] | undefined, fallback: string) =>
      v?.kind === 'body' && v.bodyId ? v.bodyId : fallback;
    const wasExplicit = hasExplicitEnds(e);
    e.x = view?.a?.x ?? ends.a.x;
    e.y = view?.a?.y ?? ends.a.y;
    e.params.bx = view?.b?.x ?? ends.b.x;
    e.params.by = view?.b?.y ?? ends.b.y;
    e.params.aBody = wasExplicit ? endBodyId(e, 'a') : viewBinding(view?.a, '');
    e.params.bBody = wasExplicit ? endBodyId(e, 'b') : viewBinding(view?.b, '');
    e.params[`${which}Body`] = value;
    syncLinkGeometry(e);
  });
  touch();
  rebuild();
}

export function setParamLive(key: string, value: number | string | boolean): void {
  if (frozenEditBlocked()) return;
  const entity = selectedEntity();
  if (!entity || entity.locked) return;
  // 拖滑杆与敲数字框走同一个入口：越界值在这里被裁剪，界面不会出现两个互相矛盾的读数
  const next = typeof value === 'number' ? clampParam(entity.type, key, value) : value;
  if (entity.params[key] === next) return;
  entity.params[key] = next;
  rebuild();
  markDirty('edit');
}

export function setTransformLive(key: 'x' | 'y' | 'rotation', value: number): void {
  if (frozenEditBlocked()) return;
  const entity = selectedEntity();
  if (!entity || entity[key] === value) return;
  entity[key] = value;
  rebuild();
  markDirty('edit');
}

export function commitEdit(): void {
  endEdit();
  touch();
}

export function updateWorld(key: 'gravity', value: number): void {
  if (frozenEditBlocked()) return;
  // 空输入框过去会被 Number('') 变成 0、非法内容变成 NaN 直接进物理世界
  if (!Number.isFinite(value)) return;
  const next = Math.min(50, Math.max(-50, value));
  if (state.scene.world[key] === next) return;
  withHistory(() => {
    state.scene.world[key] = next;
  });
  touch();
  rebuild();
  state.status = '重力已更新';
}

/**
 * 曾经的 loadScene(raw) 会把外部 JSON 直接当 scene 用（只检查 entities 是数组），
 * 绕过 migrateDocument 的全部规范化与版本校验；实际已无调用方，删除以免留下后门。
 * 场景导入统一走 WorkspaceManager.importFile → Repository.import → migrateDocument。
 */

export function serializeScene(): string {
  return JSON.stringify(state.scene, null, 2);
}

/* ---------------- 文档 ⇄ 引擎：多标签隔离的核心 ---------------- */

/**
 * 捕获当前活动文档的运行时状态。
 * 场景、基线、撤销栈、视口与显示配置需要按文档保存；
 * 运行时刻 / 末帧不会跨打开恢复（打开固定从 t=0 重建），只在这里暂存给当前会话。
 */
export function captureRuntime(): RuntimeSnapshot {
  return {
    scene: deepClone(state.scene),
    baseline: deepClone(baseline),
    simulationScene: simulationScene ? deepClone(simulationScene) : null,
    engineIndex,
    // 帧是 markRaw 的只读快照，捕获时直接引用即可，不必再深拷贝整帧
    frame: state.frame,
    undo: [...undoStack],
    redo: [...redoStack],
    trail: state.trail.map((p) => ({ x: p.x, y: p.y })),
    time: state.time,
    recordedTime: state.recordedTime,
    timelineSpan: state.timelineSpan,
    scrubbing: state.scrubbing,
    running: state.running,
    showGrid: state.showGrid,
    showVectors: state.showVectors,
    showTrail: state.showTrail,
    showImpacts: state.showImpacts,
    snap: state.snap,
    smooth: state.smooth,
    mode: state.mode,
    speed: state.speed,
    status: state.status,
    fbd: deepClone(state.fbd),
    inspectorTab: state.inspectorTab,
    selectedId: state.selectedId,
    selectedCoordId: state.selectedCoordId,
    selectedVertex: state.selectedVertex,
    coordTool: state.coordTool,
    coordDraft: state.coordDraft ? deepClone(state.coordDraft) : null,
    viewport: { zoom: state.viewport.zoom, px: state.viewport.px, py: state.viewport.py },
    labRows: deepClone(state.labRows),
    labGroup: state.labGroup,
    annotations: deepClone(state.annotations),
    compare: state.compare ? deepClone(state.compare) : null,
  };
}

/**
 * 是否正在把文档装载进引擎。
 * 装载期间会重建引擎，必须拒绝播放 / 重置 / 单步等入口，避免在装载过程中
 * 改动引擎导致画面与时间轴错乱。
 */
let restoring = false;

export function isRestoring(): boolean {
  return restoring;
}

/**
 * 把目标文档装载进**同一个**物理引擎（单活动引擎模式）：
 * 1) 卸载当前状态（由 WorkspaceManager 先 capture + 保存）；
 * 2) 用文档的设计场景从 t=0 重建，打开即停在开头（编辑态）；
 * 3) 绝不自动开始运行，按「播放」从头演示。
 *
 * 期间 restoring 为真，阻止用户输入改动引擎；调用方必须 await 它。
 */
export async function restoreRuntime(rt: RuntimeSnapshot): Promise<void> {
  restoring = true;
  try {
    await applyRuntime(rt);
  } finally {
    restoring = false;
    // 恢复结束后统一失效一次：画布、时间轴、面板都读的是刚发布的那一帧
    bumpRender();
  }
}

async function applyRuntime(rt: RuntimeSnapshot): Promise<void> {
  withSuppressedDirty(() => {
    state.scene = deepClone(rt.scene);
    baseline = deepClone(rt.baseline);

    undoStack.length = 0;
    undoStack.push(...rt.undo);
    redoStack.length = 0;
    redoStack.push(...rt.redo);
    syncCounts();
    pendingSnapshot = null;
    pendingScene = null;

    // 子对象原地赋值：StageCanvas / 面板持有的是 state.viewport、state.fbd 的引用
    Object.assign(state.viewport, rt.viewport);
    Object.assign(state.fbd, deepClone(rt.fbd));
    state.showGrid = rt.showGrid;
    state.showVectors = rt.showVectors;
    state.showTrail = rt.showTrail;
    state.showImpacts = rt.showImpacts;
    state.snap = rt.snap;
    state.smooth = rt.smooth;
    state.mode = rt.mode;
    state.speed = rt.speed;
    state.inspectorTab = rt.inspectorTab;
    state.selectedId = rt.selectedId;
    state.selectedCoordId = rt.selectedCoordId;
    state.selectedVertex = rt.selectedVertex;
    state.coordTool = false;
    state.coordDraft = null;
    state.snapHint = null;
    state.fbd.selectedForceId = null;
    state.trail = deepClone(rt.trail);
    state.labRows = deepClone(rt.labRows ?? []);
    state.labGroup = rt.labGroup || '第 1 组';
    state.annotations = deepClone(rt.annotations ?? []);
    state.compare = rt.compare ? deepClone(rt.compare) : null;
    state.stepCard = null;
    state.presentation.active = false;
    state.running = false;
    state.scrubbing = false;
  });

  // 打开实验默认停在开头（编辑态）：不重放到保存的末帧，而是用当前设计场景
  // 从 t=0 重建。这样按「播放」总是从头演示，末帧已跑完的静止画面不会被误
  // 当成「播放失效」。rebuild 同时把 simulationScene 同步为当前设计场景。
  rebuild();
  state.recordedTime = 0;
  state.timelineSpan = Math.max(10, rt.timelineSpan || 0);
  state.status = '就绪';
}

/**
 * 命中测试用当前帧位置，而不是设计场景的初始位置。
 * 容差以屏幕像素给出，调用方传进当前缩放即可保证「放大缩小都好点」。
 */
export function pick(p: Vec2Model, tolerancePx = 9, scale = 50): Entity | null {
  return hitTestAtFrame(state.scene, state.frame, p, tolerancePx, scale);
}

// 首屏就建立 t=0 关键快照：不播放也能立刻选中物体查看受力与运动状态。
rebuild();
