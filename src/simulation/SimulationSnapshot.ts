/**
 * 文档 ⇄ 运行时状态 的转换层（纯数据，无 Vue / DOM / 引擎依赖）。
 *
 * 单活动物理引擎模式：切换标签时把当前引擎状态 capture 成 ExperimentDocument。
 * 打开 / 切回标签一律从设计场景的 t=0 重建（编辑态），不重放保存时的末帧；
 * 因此仿真时刻、末帧与 t=0 关键场景都不再写入持久化载荷。
 */
import { deepClone } from '../document/DocumentFactory';
import type { ExperimentDocument, SaveReason, LabRow, StepAnnotation, CompareConfig } from '../document/ExperimentDocument';
import type { FbdSettings, LinkViewData, PhysicsSnapshot } from '../physics-state';
import type { BodyState, Scene, SceneMode, Vec2Model } from '../types';

export interface RuntimeViewport {
  zoom: number;
  px: number;
  py: number;
}

/** store.ts 中所有模块级单例状态的完整快照 */
export interface RuntimeSnapshot {
  scene: Scene;
  baseline: Scene;
  simulationScene: Scene | null;
  engineIndex: number;
  frame: PhysicsSnapshot | null;
  undo: string[];
  redo: string[];
  trail: Vec2Model[];
  /** 帧派生视图：捕获时不再深拷贝，读档时容许缺失（恢复后会由 publishFrame 重新产出） */
  linkViews?: Record<string, LinkViewData>;
  states?: Record<string, BodyState>;
  time: number;
  recordedTime: number;
  timelineSpan: number;
  scrubbing: boolean;
  running: boolean;
  showGrid: boolean;
  showVectors: boolean;
  showTrail: boolean;
  showImpacts: boolean;
  snap: boolean;
  smooth: boolean;
  mode: SceneMode;
  speed: number;
  status: string;
  fbd: FbdSettings;
  inspectorTab: 'props' | 'motion' | 'force' | 'chart';
  selectedId: string | null;
  selectedCoordId: string | null;
  selectedVertex: number | null;
  coordTool: boolean;
  coordDraft: { origin: Vec2Model; rotation: number; moved: boolean } | null;
  viewport: RuntimeViewport;
  labRows: LabRow[];
  labGroup: string;
  annotations: StepAnnotation[];
  compare: CompareConfig | null;
}

/** 把当前运行时写回文档（不改动 revision / updatedAt，交给 Repository 与 AutoSaveManager） */
export function captureToDocument(doc: ExperimentDocument, rt: RuntimeSnapshot): ExperimentDocument {
  const next = deepClone(doc);
  next.scene = deepClone(rt.scene);
  next.title = next.scene.meta?.name || next.title;
  next.scene.meta.name = next.title;

  next.physics.gravity = { x: 0, y: -next.scene.world.gravity };
  next.physics.fixedDeltaTime = next.scene.world.fixedStep;
  next.physics.frictionEnabled = next.scene.entities.some((e) => Number(e.params?.friction ?? 0) > 0);

  // 打开实验固定回到 t=0：运行时刻 / 末帧都不属于可恢复状态，写入只会制造死载荷
  next.simulation.currentTime = 0;
  next.simulation.status = 'stopped';
  next.simulation.bodyStates = {};

  next.viewport = {
    zoom: rt.viewport.zoom,
    offsetX: rt.viewport.px,
    offsetY: rt.viewport.py,
  };
  next.display = {
    showGrid: rt.showGrid,
    showVectors: rt.showVectors,
    showTrails: rt.showTrail,
    showImpacts: rt.showImpacts,
    showForces: rt.fbd.enabled,
    snap: rt.snap,
    smooth: rt.smooth,
  };
  next.ui = {
    mode: rt.mode,
    inspectorTab: rt.inspectorTab,
    fbd: deepClone(rt.fbd),
    selectedId: rt.selectedId,
    selectedCoordId: rt.selectedCoordId,
    selectedVertex: rt.selectedVertex,
    speed: rt.speed,
    status: rt.status,
    coordTool: false,
    coordDraft: null,
  };
  next.lab = { rows: deepClone(rt.labRows), activeGroup: rt.labGroup };
  next.annotations = deepClone(rt.annotations);
  next.compare = rt.compare ? deepClone(rt.compare) : null;
  next.runtime = {
    baseline: deepClone(rt.baseline),    // 以下运行态字段加载时本来就不读：保持中性值，避免把整份 t=0 场景、步号、
    // 轨迹和末帧一起写进每次自动保存 / 检查点（旧文件仍可正常读取）。
    simulationScene: null,
    engineIndex: 0,
    undo: [...rt.undo],
    redo: [...rt.redo],
    trail: [],
    recordedTime: 0,
    timelineSpan: rt.timelineSpan,
    scrubbing: false,
    running: false,
  };
  return next;
}

/**
 * 从文档还原运行时。
 * 打开 / 切回一律回到 t=0：旧文件里的仿真时刻、末帧、t=0 关键场景、轨迹
 * 都不再参与恢复，只保留场景、基线、撤销栈与显示 / UI 配置。
 */
export function documentToRuntime(doc: ExperimentDocument): RuntimeSnapshot {
  const ui = doc.ui;
  const fbd = deepClone(ui.fbd);
  fbd.enabled = doc.display.showForces;
  return {
    scene: deepClone(doc.scene),
    baseline: deepClone(doc.runtime.baseline ?? doc.scene),
    simulationScene: null,
    engineIndex: 0,
    frame: null,
    undo: [...(doc.runtime.undo ?? [])],
    redo: [...(doc.runtime.redo ?? [])],
    trail: [],
    linkViews: {},
    states: {},
    time: 0,
    recordedTime: 0,
    timelineSpan: doc.runtime.timelineSpan,
    scrubbing: false,
    running: false,
    showGrid: doc.display.showGrid,
    showVectors: doc.display.showVectors,
    showTrail: doc.display.showTrails,
    showImpacts: doc.display.showImpacts,
    snap: doc.display.snap,
    smooth: doc.display.smooth,
    mode: ui.mode,
    speed: ui.speed,
    status: ui.status || '已暂停',
    fbd,
    inspectorTab: ui.inspectorTab,
    selectedId: ui.selectedId,
    selectedCoordId: ui.selectedCoordId,
    selectedVertex: ui.selectedVertex,
    coordTool: false,
    coordDraft: null,
    viewport: {
      zoom: doc.viewport.zoom,
      px: doc.viewport.offsetX,
      py: doc.viewport.offsetY,
    },
    labRows: deepClone(doc.lab?.rows ?? []),
    labGroup: doc.lab?.activeGroup || '第 1 组',
    annotations: deepClone(doc.annotations ?? []),
    compare: doc.compare ? deepClone(doc.compare) : null,
  };
}

export const isImmediateReason = (reason: SaveReason): boolean =>
  reason === 'pause' || reason === 'switch' || reason === 'close';
