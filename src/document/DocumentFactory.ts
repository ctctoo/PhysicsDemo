/**
 * 文档工厂：空白实验 / 从当前实验复制 / 由旧场景 JSON 生成。
 *
 * 「复制实验」必须重新生成**所有**对象 ID（含坐标系、attachedBodyId 引用、
 * bodyStates 键），并清空历史栈与仿真状态，否则两个标签会共享对象引用，
 * 编辑 A 会连带改动 B。
 */
import { uid } from '../scene';
import { defaultFbdSettings } from '../physics-state';
import type { Scene } from '../types';
import {
  DOCUMENT_SCHEMA_VERSION,
  type ExperimentDocument,
  type DocumentRuntime,
} from './ExperimentDocument';

export function newDocumentId(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.randomUUID === 'function') return `doc-${c.randomUUID()}`;
  return `doc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function emptyScene(title: string): Scene {
  return {
    schemaVersion: '1.0',
    meta: { name: title },
    world: { gravity: 9.8, fixedStep: 1 / 240 },
    entities: [],
    coordinateSystems: [],
  };
}

export function emptyRuntime(scene: Scene): DocumentRuntime {
  return {
    baseline: deepClone(scene),
    simulationScene: null,
    engineIndex: 0,
    frame: null,
    undo: [],
    redo: [],
    trail: [],
    linkViews: {},
    states: {},
    recordedTime: 0,
    timelineSpan: 10,
    scrubbing: false,
    running: false,
  };
}

export function createBlankDocument(title = '未命名实验'): ExperimentDocument {
  const scene = emptyScene(title);
  const now = Date.now();
  return {
    id: newDocumentId(),
    title,
    createdAt: now,
    updatedAt: now,
    schemaVersion: DOCUMENT_SCHEMA_VERSION,
    revision: 1,
    scene,
    physics: {
      gravity: { x: 0, y: -scene.world.gravity },
      frictionEnabled: true,
      fixedDeltaTime: scene.world.fixedStep,
      simulationMode: '2d-rigid-planck',
    },
    simulation: { currentTime: 0, status: 'stopped', bodyStates: {} },
    viewport: { zoom: 1, offsetX: 0, offsetY: 0 },
    display: {
      showGrid: true,
      showVectors: true,
      showTrails: true,
      showImpacts: true,
      showForces: false,
      snap: true,
      smooth: true,
    },
    ui: {
      mode: 'senior',
      inspectorTab: 'props',
      fbd: defaultFbdSettings(),
      selectedId: null,
      selectedCoordId: null,
      selectedVertex: null,
      speed: 1,
      status: '就绪',
      coordTool: false,
      coordDraft: null,
    },
    runtime: emptyRuntime(scene),
    lab: { rows: [], activeGroup: '第 1 组' },
    annotations: [],
    compare: null,
  };
}

/** 建立 oldId → newId 映射，并同步重映射场景内所有引用 */
function regenerateIds(scene: Scene): Map<string, string> {
  const map = new Map<string, string>();
  const entities = Array.isArray(scene.entities) ? scene.entities : [];
  for (const e of entities) {
    const next = uid(e.type);
    map.set(e.id, next);
    e.id = next;
  }
  const coords = Array.isArray(scene.coordinateSystems) ? scene.coordinateSystems : [];
  for (const cs of coords) {
    const next = uid('coord');
    map.set(cs.id, next);
    cs.id = next;
    if (cs.attachedBodyId) cs.attachedBodyId = map.get(cs.attachedBodyId) ?? cs.attachedBodyId;
  }
  // 弹簧/绳的端点可能显式绑定了某个刚体：复制时同步换成新 ID
  for (const e of entities) {
    for (const key of ['aBody', 'bBody']) {
      const ref = e.params?.[key];
      if (typeof ref === 'string' && ref) e.params[key] = map.get(ref) ?? ref;
    }
  }
  return map;
}

function remapStateKeys<T>(states: Record<string, T>, map: Map<string, string>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [key, value] of Object.entries(states ?? {})) out[map.get(key) ?? key] = value;
  return out;
}

/**
 * 从当前实验复制：深拷贝后重新生成 ID，仿真状态与历史栈归零。
 * 复制品不与原文档共享任何对象引用（用于验收脚本断言）。
 */
export function duplicateDocument(source: ExperimentDocument, title?: string): ExperimentDocument {
  const copy = deepClone(source);
  const now = Date.now();
  copy.id = newDocumentId();
  copy.title = title ?? `${source.title} 副本`;
  copy.createdAt = now;
  copy.updatedAt = now;
  copy.schemaVersion = DOCUMENT_SCHEMA_VERSION;
  copy.revision = 1;
  copy.scene.meta.name = copy.title;

  const map = regenerateIds(copy.scene);
  // baseline / simulationScene 由 emptyRuntime 重新从副本场景生成，
  // 不会残留源文档的 ID，也不会与源文档共享引用。

  copy.simulation = {
    currentTime: 0,
    status: 'stopped',
    bodyStates: {},
  };
  copy.runtime = {
    ...emptyRuntime(copy.scene),
    // 视口、显示、UI 属于「实验配置」，复制时保留
    linkViews: {},
    states: {},
  };
  // 复制不应带入原文档的历史（历史里是带旧 ID 的 JSON 快照）
  copy.runtime.undo = [];
  copy.runtime.redo = [];
  // UI 选择态指向源文档的旧 ID：副本里这些 ID 已全部重新生成，必须清空
  copy.ui.selectedId = null;
  copy.ui.selectedCoordId = null;
  copy.ui.selectedVertex = null;
  copy.ui.coordTool = false;
  copy.ui.coordDraft = null;
  copy.ui.status = '就绪';
  // 引用完整性：bodyStates 的键按新 ID 重映射（当前为空，保留给未来扩展）
  copy.simulation.bodyStates = remapStateKeys(copy.simulation.bodyStates, map);
  // 数据表与讲解节点也要换新 ID；数据行里的 bodyId 同步重映射
  copy.lab = {
    activeGroup: copy.lab?.activeGroup || '第 1 组',
    rows: (copy.lab?.rows ?? []).map((row) => ({
      ...row,
      id: uid('lab'),
      bodyId: map.get(row.bodyId) ?? row.bodyId,
    })),
  };
  copy.annotations = (copy.annotations ?? []).map((a) => ({ ...a, id: uid('step') }));
  copy.compare = copy.compare ? JSON.parse(JSON.stringify(copy.compare)) : null;
  return copy;
}

/** 由旧版单场景 JSON（Scene）生成一份全新文档，供「打开旧文件」兼容使用 */
export function documentFromLegacyScene(scene: Scene, title?: string): ExperimentDocument {
  const raw = (scene && typeof scene === 'object' ? scene : {}) as Partial<Scene>;
  const metaName = raw.meta && typeof raw.meta === 'object' && typeof raw.meta.name === 'string' ? raw.meta.name : '';
  const doc = createBlankDocument(title ?? (metaName || '导入的实验'));
  doc.scene = deepClone(scene);
  // meta / world 来自任意 JSON：先判断是不是对象，再补数值，避免在字符串上赋属性
  doc.scene.meta = raw.meta && typeof raw.meta === 'object' ? { ...raw.meta, name: doc.title } : { name: doc.title };
  const world = raw.world && typeof raw.world === 'object' ? raw.world : ({} as Scene['world']);
  const gravity = Number.isFinite(world.gravity) ? world.gravity : 9.8;
  const fixedStep = Number.isFinite(world.fixedStep) && world.fixedStep > 0 ? world.fixedStep : 1 / 240;
  doc.scene.world = { gravity, fixedStep };
  doc.scene.coordinateSystems = Array.isArray(doc.scene.coordinateSystems) ? doc.scene.coordinateSystems : [];
  doc.physics.gravity = { x: 0, y: -doc.scene.world.gravity };
  doc.physics.fixedDeltaTime = doc.scene.world.fixedStep;
  doc.runtime = emptyRuntime(doc.scene);
  return doc;
}
