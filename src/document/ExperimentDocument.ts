/**
 * ExperimentDocument —— 一个标签页 = 一份独立实验文件。
 *
 * 设计要点（对应「多标签实验工作区」需求）：
 * - scene 沿用项目已有的 Scene / Entity / CoordinateSystem / BodyState 模型，
 *   不为了标签页重新发明一套物理对象；scene.entities 即 bodies + tracks，
 *   scene.coordinateSystems 即坐标系标注实体。
 * - 除了设计态场景，文档还必须保存物理环境、仿真状态、视口、显示配置、
 *   UI 选择态，以及恢复确定性重放所需的 runtime（t=0 关键场景、基线、
 *   独立撤销/重做栈、引擎步号）。否则「重新打开实验」会丢掉坐标系、
 *   受力分析配置与已经跑到的时刻。
 * - runtime 是内部恢复数据，随文档一起持久化；导出的 .physdemo 也包含它，
 *   因此导入后能直接回到保存瞬间的暂停态。
 */
import type { BodyState, Scene, SceneMode, Vec2Model } from '../types';
import type { FbdSettings, LinkViewData, PhysicsSnapshot } from '../physics-state';

export const DOCUMENT_SCHEMA_VERSION = 2;
export const DOCUMENT_FORMAT = 'physdemo';
export const DOCUMENT_EXTENSION = 'physdemo';

export interface Vector2 {
  x: number;
  y: number;
}

export interface BodyRuntimeState {
  position: Vector2;
  velocity: Vector2;
  rotation: number;
  angularVelocity: number;
  acceleration: Vector2;
  mass: number;
}

export interface DocumentPhysics {
  /** 世界坐标系重力矢量（m/s²），与 scene.world.gravity 同步（后者是竖直向下的标量） */
  gravity: Vector2;
  frictionEnabled: boolean;
  fixedDeltaTime: number;
  simulationMode: string;
}

export type SimulationStatus = 'running' | 'paused' | 'stopped';

export interface DocumentSimulation {
  currentTime: number;
  status: SimulationStatus;
  /** 物体当前的位置、速度、角速度等（按实体 id 索引） */
  bodyStates: Record<string, BodyRuntimeState>;
  /** 可恢复仿真的检查点（AutoSaveManager 生成） */
  checkpointId?: string;
}

export interface DocumentViewport {
  zoom: number;
  offsetX: number;
  offsetY: number;
}

export interface DocumentDisplay {
  showGrid: boolean;
  showVectors: boolean;
  showTrails: boolean;
  showImpacts: boolean;
  showForces: boolean;
  snap: boolean;
  smooth: boolean;
}

export interface DocumentUi {
  mode: SceneMode;
  inspectorTab: 'props' | 'motion' | 'force';
  fbd: FbdSettings;
  selectedId: string | null;
  selectedCoordId: string | null;
  selectedVertex: number | null;
  speed: number;
  status: string;
  coordTool: boolean;
  coordDraft: { origin: Vec2Model; rotation: number; moved: boolean } | null;
}

/** 恢复「单活动物理引擎」所需的全部内部状态，按文档独立维护 */
export interface DocumentRuntime {
  /** 重置基线（reset() 回到它） */
  baseline: Scene;
  /** t=0 关键快照，确定性重放永远从它出发 */
  simulationScene: Scene | null;
  /** 引擎当前所处步号 */
  engineIndex: number;
  /** 当前冻结帧（保存瞬间的受力数据；恢复时仍以确定性重放结果为准） */
  frame: PhysicsSnapshot | null;
  /** 每个文档独立的撤销 / 重做历史栈 */
  undo: string[];
  redo: string[];
  trail: Vec2Model[];
  linkViews: Record<string, LinkViewData>;
  states: Record<string, BodyState>;
  recordedTime: number;
  timelineSpan: number;
  scrubbing: boolean;
  running: boolean;
}

export interface ExperimentDocument {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  schemaVersion: number;
  /** save 时递增，串行写入队列用它拒绝旧内容覆盖新内容 */
  revision: number;

  /** 画布内容：bodies / tracks / coordinateSystems / vectors / annotations 全在 Scene 里 */
  scene: Scene;
  physics: DocumentPhysics;
  simulation: DocumentSimulation;
  viewport: DocumentViewport;
  display: DocumentDisplay;
  ui: DocumentUi;
  runtime: DocumentRuntime;
}

export interface DocumentMetadata {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  schemaVersion: number;
  entityCount: number;
  status: SimulationStatus;
  /** 最近一次保存的来源：手动 / 自动 / 检查点 */
  lastSaveReason?: string;
}

export interface WorkspaceSession {
  openDocumentIds: string[];
  activeDocumentId: string | null;
  tabOrder: string[];
  lastOpenedAt: number;
}

export type SaveReason =
  | 'edit'
  | 'rename'
  | 'viewport'
  | 'display'
  | 'pause'
  | 'switch'
  | 'close'
  | 'checkpoint'
  | 'manual'
  | 'save-all'
  | 'recovery';

export function metadataOf(doc: ExperimentDocument, lastSaveReason?: SaveReason): DocumentMetadata {
  return {
    id: doc.id,
    title: doc.title,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    schemaVersion: doc.schemaVersion,
    entityCount: doc.scene?.entities?.length ?? 0,
    status: doc.simulation.status,
    lastSaveReason,
  };
}
