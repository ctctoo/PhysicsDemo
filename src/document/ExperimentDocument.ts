/**
 * ExperimentDocument —— 一个标签页 = 一份独立实验文件。
 *
 * 设计要点（对应「多标签实验工作区」需求）：
 * - scene 沿用项目已有的 Scene / Entity / CoordinateSystem / BodyState 模型，
 *   不为了标签页重新发明一套物理对象；scene.entities 即 bodies + tracks，
 *   scene.coordinateSystems 即坐标系标注实体。
 * - 除了设计态场景，文档还必须保存物理环境、视口、显示配置、UI 选择态，
 *   以及按文档隔离的撤销 / 重做历史。否则「重新打开实验」会丢掉坐标系、
 *   受力分析配置或历史。
 * - 保存语义统一为「打开即回到 t=0 编辑态」：不保存也不恢复运行时刻、
 *   末帧或 t=0 关键场景。旧版本文件里的这些字段仍可读取，但不再写入新文件。
 */
import type { BodyState, Scene, SceneMode, Vec2Model } from '../types';
import type { FbdSettings, LinkViewData, PhysicsSnapshot } from '../physics-state';

export const DOCUMENT_SCHEMA_VERSION = 3;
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
  /** 兼容旧文件；新保存固定写 0，打开时从 t=0 重建 */
  currentTime: number;
  status: SimulationStatus;
  /** 兼容旧文件；新保存固定写空对象 */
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
  inspectorTab: 'props' | 'motion' | 'force' | 'chart';
  fbd: FbdSettings;
  selectedId: string | null;
  selectedCoordId: string | null;
  selectedVertex: number | null;
  speed: number;
  status: string;
  coordTool: boolean;
  coordDraft: { origin: Vec2Model; rotation: number; moved: boolean } | null;
}

/** 一行实验数据：全部来自同一帧快照，不在表格层重算 */
export interface LabRow {
  id: string;
  group: string;
  t: number;
  bodyId: string;
  bodyName: string;
  v: number;
  a: number;
  x: number;
  y: number;
  /** 机械能 E = ½mv² + mgy（与曲线、时间轴同一口径） */
  e: number;
  /** 动量分量 p = m·v */
  px: number;
  py: number;
  /** 合力大小 */
  netF: number;
  note: string;
}

export interface DocumentLab {
  rows: LabRow[];
  activeGroup: string;
}

/** 讲解节点可选的镜头预设（与运行时 viewport 同口径） */
export interface StepCamera {
  zoom: number;
  px: number;
  py: number;
}

/** 时间轴讲解节点：只影响播放控制，不参与物理 */
export interface StepAnnotation {
  id: string;
  t: number;
  title: string;
  text: string;
  /** 到达该时刻是否自动暂停 */
  pause: boolean;
  camera?: StepCamera;
}

/** A/B 参数对照：参数补丁按实体 id 保存，缺失实体时忽略 */
export interface CompareConfig {
  a: Record<string, Record<string, number | string | boolean>>;
  b: Record<string, Record<string, number | string | boolean>>;
}

/** 按文档维护的运行时恢复数据；打开时只使用 baseline / 历史 / 显示配置 */
export interface DocumentRuntime {
  /** 重置基线（reset() 回到它） */
  baseline: Scene;
  /** 兼容旧文件；新保存固定写 null，不再随文件保存 t=0 快照 */
  simulationScene: Scene | null;
  /** 兼容旧文件；新保存固定写 0 */
  engineIndex: number;
  /** 兼容旧文件；新文件不写冻结帧 */
  frame?: PhysicsSnapshot | null;
  /** 每个文档独立的撤销 / 重做历史栈 */
  undo: string[];
  redo: string[];
  /** 兼容旧文件；新保存固定写空数组 */
  trail: Vec2Model[];
  /** 兼容旧文件；由帧派生的视图数据不落盘 */
  linkViews?: Record<string, LinkViewData>;
  states?: Record<string, BodyState>;
  /** 兼容旧文件；新保存固定写 0 */
  recordedTime: number;
  /** 时间轴初始跨度（显示偏好） */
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

  /** 实验数据表（schema v3 可选；旧文件缺失视为空） */
  lab?: DocumentLab;
  /** 时间轴讲解节点（schema v3 可选；旧文件缺失视为空） */
  annotations?: StepAnnotation[];
  /** A/B 参数对照（schema v3 可选） */
  compare?: CompareConfig | null;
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
