import { markRaw, reactive } from 'vue';
import { PhysicsEngine } from './physics';
import { SnapshotTimeline } from './snapshot';
import { bodyStatesOf, defaultFbdSettings, linkViewsOf } from './physics-state';
import type { FbdSettings, ImpactEvent, LinkViewData, PhysicsBody, PhysicsSnapshot } from './physics-state';
import { clone, createDefaultScene, createEntity, entityBounds, hitTest, uid } from './scene';
import { createCoordinateSystem, normalizeRotation, snapAngle } from './coordinates';
import type { CoordinateSystem } from './coordinates';
import type { BodyState, Entity, EntityType, Scene, SceneMode, Vec2Model } from './types';
import { deepClone } from './document/DocumentFactory';
import type { SaveReason } from './document/ExperimentDocument';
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
  inspectorTab: 'props' as 'props' | 'motion' | 'force',
  /** 坐标系工具：创建模式 / 当前选中的坐标系 / 两步创建的中间态 */
  coordTool: false,
  selectedCoordId: null as string | null,
  coordDraft: null as { origin: Vec2Model; rotation: number; moved: boolean } | null,
  /** 画布视口：按文档保存，切换标签时随文档恢复 */
  viewport: { zoom: 1, px: 0, py: 0 },
  trail: [] as Vec2Model[],
  undoCount: 0,
  redoCount: 0,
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
let suppressDirty = false;

export function setWorkspaceHooks(next: WorkspaceHooks): void {
  hooks = next;
}

export function markDirty(reason: SaveReason = 'edit'): void {
  if (!suppressDirty) hooks.onDirty(reason);
}

/** 装载文档期间暂停脏标记：恢复动作本身不是「用户修改」 */
export function withSuppressedDirty(fn: () => void): void {
  suppressDirty = true;
  try {
    fn();
  } finally {
    suppressDirty = false;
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
  markDirty('display');
}

export const fixedStep = (): number => simulationScene?.world.fixedStep ?? state.scene.world.fixedStep;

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
  markDirty('viewport');
}

export function undo(): void {
  if (!undoStack.length) return;
  redoStack.push(snap());
  applySnapshot(undoStack.pop() as string);
  syncCounts();
}

export function redo(): void {
  if (!redoStack.length) return;
  undoStack.push(snap());
  applySnapshot(redoStack.pop() as string);
  syncCounts();
}

/* ---------------- 选择 ---------------- */

export function selectedEntity(): Entity | null {
  return state.scene.entities.find((e) => e.id === state.selectedId) ?? null;
}

/** 当前活动帧中被选中的刚体（受力分析唯一的数据入口） */
export function selectedBody(): PhysicsBody | null {
  const id = state.selectedId;
  return id ? state.frame?.bodies[id] ?? null : null;
}

export function select(id: string | null): void {
  state.selectedId = id;
  state.selectedCoordId = null;
  state.selectedVertex = null;
  state.trail = [];
  state.snapHint = null;
  state.fbd.selectedForceId = null;
}

export function selectVertex(index: number | null): void {
  state.selectedVertex = index;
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
  if (on) {
    state.inspectorTab = 'props';
    state.status = '坐标系：单击定原点，拖动定 X 轴方向（Shift 吸附 15°）';
  } else state.status = '就绪';
}

/** 第一步：按下时确定原点 */
export function beginCoordDraft(origin: Vec2Model): void {
  state.coordDraft = { origin: { x: origin.x, y: origin.y }, rotation: 0, moved: false };
}

/** 第二步：拖动确定 X 轴正方向 */
export function updateCoordDraft(rotation: number, shift = false): void {
  const d = state.coordDraft;
  if (!d) return;
  d.rotation = normalizeRotation(shift ? snapAngle(rotation, 15) : rotation);
  d.moved = true;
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
}

export function selectCoord(id: string | null): void {
  state.selectedCoordId = id;
  if (id) {
    state.selectedId = null;
    state.selectedVertex = null;
    state.inspectorTab = 'props';
  }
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
  state.smooth = value;
  rebuild();
  markDirty('display');
}

export function setSnap(value: boolean): void {
  state.snap = value;
  if (!value) state.snapHint = null;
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

/* ---------------- 运行控制 ---------------- */

export function play(): void {
  if (!engine.active || !timeline.length) rebuild();
  const target = state.frame?.index ?? engineIndex;
  if (target !== engineIndex) restoreTo(target);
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

export function reset(): void {
  state.running = false;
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
  rebuild();
  state.status = '就绪';
  markDirty('edit');
}

function pushTrail(): void {
  if (!state.showTrail || !state.selectedId) return;
  const b = state.frame?.bodies[state.selectedId];
  if (!b) return;
  state.trail.push({ x: b.position.x, y: b.position.y });
  if (state.trail.length > 600) state.trail.shift();
}

export function tick(dtSeconds: number): void {
  if (!state.running) return;
  if (!engine.active || !timeline.length) rebuild();
  const current = state.frame?.index ?? engineIndex;
  if (current !== engineIndex) restoreTo(current);

  const step = fixedStep();
  let acc = dtSeconds * state.speed;
  let guard = 0;
  /** 一个渲染帧内可能跑多个物理步，碰撞往往发生在中间步；
   *  只发布最后一步的话，碰撞帧永远轮不到被展示，特效与读数都会丢失。
   *  这里把本帧内所有步的碰撞事件合并，挂到发布帧上。 */
  const pendingImpacts: ImpactEvent[] = [];
  while (acc >= step && guard < 40) {
    engine.step(step);
    const snap = engine.snapshot(engineIndex + 1, (engineIndex + 1) * step);
    timeline.append(snap);
    if (snap.impacts.length) pendingImpacts.push(...snap.impacts);
    setRecorded(engineIndex + 1);
    acc -= step;
    guard += 1;
  }
  publishFrame(timeline.last());
  if (pendingImpacts.length && state.frame) {
    state.frame.impacts = pendingImpacts;
  }
  pushTrail();

  if (engine.outOfBounds) {
    state.running = false;
    state.status = '物体已飞出视野，已自动暂停';
  }
}

/* ---------------- 场景编辑 ---------------- */

export function addEntity(type: EntityType): void {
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
  e.x += dx;
  e.y += dy;
  if (e.points) e.points = e.points.map((p) => ({ x: p.x + dx, y: p.y + dy }));
}

export function removeSelected(): void {
  if (state.selectedCoordId) {
    removeCoordinateSystem();
    return;
  }
  if (!state.selectedId) return;
  const i = state.scene.entities.findIndex((e) => e.id === state.selectedId);
  if (i < 0) return;
  withHistory(() => {
    state.scene.entities.splice(i, 1);
    state.selectedId = null;
    state.selectedVertex = null;
  });
  touch();
  rebuild();
}

export function deleteSelectedVertex(): boolean {
  const entity = selectedEntity();
  const index = state.selectedVertex;
  if (!entity || entity.type !== 'track' || !entity.points || index === null) return false;
  if (entity.points.length <= 2) return false;
  withHistory(() => {
    entity.points!.splice(index, 1);
    state.selectedVertex = null;
  });
  touch();
  rebuild();
  return true;
}

let clipboard: Entity | null = null;

export function copySelected(): void {
  const entity = selectedEntity();
  if (entity) clipboard = clone(entity);
}

export function pasteClipboard(): void {
  if (!clipboard) return;
  const entity = clone(clipboard);
  entity.id = uid(entity.type);
  shiftEntity(entity, 0.6, -0.4);
  if (entity.type === 'track' && entity.points) entity.points = entity.points.map((p) => ({ ...p }));
  withHistory(() => {
    state.scene.entities.push(entity);
    state.selectedId = entity.id;
    state.selectedVertex = null;
  });
  touch();
  rebuild();
}

export function nudgeSelected(dx: number, dy: number): void {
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
  const index = state.selectedVertex;
  withHistory(() => {
    if (entity.type === 'track' && entity.points && index !== null) {
      const p = entity.points[index];
      entity.points[index] = { x: p.x + dx, y: p.y + dy };
      return;
    }
    shiftEntity(entity, dx, dy);
  });
  touch();
  rebuild();
}

export function updateParam(key: string, value: number | string | boolean): void {
  const entity = selectedEntity();
  if (!entity) return;
  if (entity.params[key] === value) return;
  withHistory(() => {
    entity.params[key] = value;
  });
  touch();
  rebuild();
}

export function updateTransform(key: 'x' | 'y' | 'rotation', value: number): void {
  const entity = selectedEntity();
  if (!entity || entity[key] === value) return;
  withHistory(() => {
    entity[key] = value;
  });
  touch();
  rebuild();
}

export function setParamLive(key: string, value: number | string | boolean): void {
  const entity = selectedEntity();
  if (!entity) return;
  if (entity.params[key] === value) return;
  entity.params[key] = value;
  rebuild();
  markDirty('edit');
}

export function setTransformLive(key: 'x' | 'y' | 'rotation', value: number): void {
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
  if (state.scene.world[key] === value) return;
  withHistory(() => {
    state.scene.world[key] = value;
  });
  touch();
  rebuild();
}

export function loadScene(raw: string): void {
  const parsed = JSON.parse(raw) as Scene;
  if (!parsed || !Array.isArray(parsed.entities)) throw new Error('场景文件格式不正确');
  parsed.world = parsed.world ?? { gravity: 9.8, fixedStep: 1 / 240 };
  undoStack.length = 0;
  redoStack.length = 0;
  syncCounts();
  state.scene = parsed;
  if (!Array.isArray(parsed.coordinateSystems)) parsed.coordinateSystems = [];
  state.selectedId = null;
  state.selectedCoordId = null;
  state.selectedVertex = null;
  state.coordTool = false;
  state.coordDraft = null;
  touch();
  rebuild();
  state.status = '已载入场景';
  markDirty('edit');
}

export function serializeScene(): string {
  return JSON.stringify(state.scene, null, 2);
}

/* ---------------- 文档 ⇄ 引擎：多标签隔离的核心 ---------------- */

/**
 * 捕获当前活动文档的**全部**运行时状态。
 * 除了场景，还必须包含 t=0 关键场景、引擎步号、历史栈、视口、显示配置，
 * 否则切换标签后坐标系、受力分析配置与「跑到 3 秒」的暂停态都会丢。
 */
export function captureRuntime(): RuntimeSnapshot {
  return {
    scene: deepClone(state.scene),
    baseline: deepClone(baseline),
    simulationScene: simulationScene ? deepClone(simulationScene) : null,
    engineIndex,
    frame: state.frame ? deepClone(state.frame) : null,
    undo: [...undoStack],
    redo: [...redoStack],
    trail: deepClone(state.trail),
    linkViews: deepClone(state.linkViews),
    states: deepClone(state.states),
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
  };
}

/**
 * 把目标文档装载进**同一个**物理引擎（单活动引擎模式）：
 * 1) 卸载当前状态（由 WorkspaceManager 先 capture + 保存）；
 * 2) 从 t=0 关键场景确定性重放到保存时刻，恢复引擎内部接触/约束状态；
 * 3) 一律以暂停态呈现，绝不自动开始运行。
 */
export function restoreRuntime(rt: RuntimeSnapshot): void {
  suppressDirty = true;
  try {
    state.scene = deepClone(rt.scene);
    baseline = deepClone(rt.baseline);
    const base = rt.simulationScene ? deepClone(rt.simulationScene) : deepClone(state.scene);
    simulationScene = deepClone(base);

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
    state.running = false;
    state.scrubbing = false;

    // 确定性重放：和 store 内部 restoreTo 的「向后跳转」走同一条路径
    engine.replayFrom(base, state.smooth);
    timeline.clear();
    timeline.resetAt(0, engine.snapshot(0, 0));
    const step = fixedStep();
    const targetIndex = Math.max(0, Math.floor(rt.engineIndex));
    for (let i = 1; i <= targetIndex; i += 1) {
      engine.step(step);
      timeline.append(engine.snapshot(i, i * step));
    }
    setRecorded(targetIndex);
    state.recordedTime = rt.recordedTime || targetIndex * step;
    state.timelineSpan = Math.max(10, rt.timelineSpan, Math.ceil(state.recordedTime / 5) * 5);
    // 保存瞬间若正在预览更早的时刻，也一并还原活动帧
    const previewIndex = Math.min(targetIndex, Math.max(0, Math.round(rt.time / step)));
    publishFrame(timeline.at(previewIndex) ?? timeline.last());
    state.status = targetIndex > 0 ? '已暂停 · 已恢复' : '就绪';
  } finally {
    suppressDirty = false;
  }
}

/** 命中测试用当前帧位置，而不是设计场景的初始位置 */
export function pick(p: Vec2Model): Entity | null {
  const frame = state.frame;
  if (!frame) return hitTest(state.scene, p);
  const probe: Scene = {
    ...state.scene,
    entities: state.scene.entities.map((e) => {
      const b = frame.bodies[e.id];
      return b ? { ...e, x: b.position.x, y: b.position.y, rotation: (b.rotation * 180) / Math.PI } : e;
    }),
  };
  return hitTest(probe, p);
}

// 首屏就建立 t=0 关键快照：不播放也能立刻选中物体查看受力与运动状态。
rebuild();
