/**
 * 文档 ⇄ 运行时状态 的转换层（纯数据，无 Vue / DOM / 引擎依赖）。
 *
 * 单活动物理引擎模式：切换标签时把当前引擎的完整运行状态 capture 成
 * ExperimentDocument，加载目标标签时再从文档确定性重放回去。
 */
import { deepClone } from '../document/DocumentFactory';
import type {
  BodyRuntimeState,
  ExperimentDocument,
  SaveReason,
} from '../document/ExperimentDocument';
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
  linkViews: Record<string, LinkViewData>;
  states: Record<string, BodyState>;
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
  inspectorTab: 'props' | 'motion' | 'force';
  selectedId: string | null;
  selectedCoordId: string | null;
  selectedVertex: number | null;
  coordTool: boolean;
  coordDraft: { origin: Vec2Model; rotation: number; moved: boolean } | null;
  viewport: RuntimeViewport;
}

export function bodyRuntimeStatesOf(frame: PhysicsSnapshot | null): Record<string, BodyRuntimeState> {
  const out: Record<string, BodyRuntimeState> = {};
  if (!frame) return out;
  for (const [id, b] of Object.entries(frame.bodies ?? {})) {
    out[id] = {
      position: { ...b.position },
      velocity: { ...b.velocity },
      rotation: b.rotation,
      angularVelocity: b.angularVelocity,
      acceleration: { ...b.acceleration },
      mass: b.mass,
    };
  }
  return out;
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

  next.simulation.currentTime = rt.time;
  next.simulation.status = rt.running ? 'running' : rt.engineIndex > 0 || rt.time > 1e-9 ? 'paused' : 'stopped';
  next.simulation.bodyStates = bodyRuntimeStatesOf(rt.frame);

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
  next.runtime = {
    baseline: deepClone(rt.baseline),
    simulationScene: rt.simulationScene ? deepClone(rt.simulationScene) : null,
    engineIndex: rt.engineIndex,
    frame: rt.frame ? deepClone(rt.frame) : null,
    undo: [...rt.undo],
    redo: [...rt.redo],
    trail: deepClone(rt.trail),
    linkViews: deepClone(rt.linkViews),
    states: deepClone(rt.states),
    recordedTime: rt.recordedTime,
    timelineSpan: rt.timelineSpan,
    scrubbing: rt.scrubbing,
    // 文档永远以暂停态恢复，避免打开应用后实验偷偷运行
    running: false,
  };
  return next;
}

/** 从文档还原运行时（状态为暂停；仿真位置靠确定性重放恢复） */
export function documentToRuntime(doc: ExperimentDocument): RuntimeSnapshot {
  const ui = doc.ui;
  const fbd = deepClone(ui.fbd);
  fbd.enabled = doc.display.showForces;
  return {
    scene: deepClone(doc.scene),
    baseline: deepClone(doc.runtime.baseline ?? doc.scene),
    simulationScene: doc.runtime.simulationScene ? deepClone(doc.runtime.simulationScene) : null,
    engineIndex: doc.runtime.engineIndex,
    frame: doc.runtime.frame ? deepClone(doc.runtime.frame) : null,
    undo: [...doc.runtime.undo],
    redo: [...doc.runtime.redo],
    trail: deepClone(doc.runtime.trail),
    linkViews: deepClone(doc.runtime.linkViews),
    states: deepClone(doc.runtime.states),
    time: doc.simulation.currentTime,
    recordedTime: doc.runtime.recordedTime,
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
  };
}

export const isImmediateReason = (reason: SaveReason): boolean =>
  reason === 'pause' || reason === 'switch' || reason === 'close';
