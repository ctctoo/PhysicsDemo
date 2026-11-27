/**
 * 文档迁移与规范化。
 *
 * 兼容三种输入：
 * 1. 当前版本 .physdemo 包装格式 { format, schemaVersion, document }；
 * 2. 裸 ExperimentDocument（早期 / 手工文件）；
 * 3. 旧版单场景 JSON（Scene，只有 meta/world/entities/coordinateSystems）。
 *
 * 缺失字段一律补默认值，不让旧文件在恢复时因为 undefined 崩掉；
 * 同时又不能把「旧文件」当成「当前版本」而跳过检查。
 */
import { defaultFbdSettings } from '../physics-state';
import { ENTITY_LABEL } from '../params';
import type { Entity, Scene, Vec2Model } from '../types';
import { createCoordinateSystem, type CoordinateSystem } from '../coordinates';
import { createBlankDocument, deepClone, documentFromLegacyScene, newDocumentId } from './DocumentFactory';
import { DOCUMENT_FORMAT, DOCUMENT_SCHEMA_VERSION, type ExperimentDocument } from './ExperimentDocument';

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const asRecord = (v: unknown): Record<string, unknown> => (isRecord(v) ? v : {});

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** 任意 JSON 都可能混进参数表；对象/数组会让 num()/str() 之外的下标访问出怪值，直接丢掉 */
function sanitizeParams(input: unknown): Record<string, number | string | boolean> {
  if (!isRecord(input)) return {};
  const out: Record<string, number | string | boolean> = {};
  for (const [key, value] of Object.entries(input)) {
    if (typeof value === 'number') {
      if (Number.isFinite(value)) out[key] = value;
    } else if (typeof value === 'string') {
      out[key] = value.slice(0, 200);
    } else if (typeof value === 'boolean') {
      out[key] = value;
    }
  }
  return out;
}

/** 数据表：只保留标量，行数与文字长度设上限，避免恶意/损坏文件撑爆内存 */
function sanitizeLab(input: unknown): ExperimentDocument['lab'] {
  const raw = asRecord(input);
  const activeGroup = typeof raw.activeGroup === 'string' && raw.activeGroup ? raw.activeGroup.slice(0, 40) : '第 1 组';
  const rowsRaw = Array.isArray(raw.rows) ? raw.rows.slice(0, 2000) : [];
  const rows = rowsRaw.flatMap((item) => {
    if (!isRecord(item)) return [];
    const id = typeof item.id === 'string' && item.id ? item.id : `lab-${Math.random().toString(36).slice(2, 9)}`;
    const num = (key: string): number => (isFiniteNumber(item[key]) ? (item[key] as number) : 0);
    return [{
      id,
      group: typeof item.group === 'string' && item.group ? item.group.slice(0, 40) : activeGroup,
      t: Math.max(0, num('t')),
      bodyId: typeof item.bodyId === 'string' ? item.bodyId : '',
      bodyName: typeof item.bodyName === 'string' ? item.bodyName.slice(0, 60) : '',
      v: num('v'),
      a: num('a'),
      x: num('x'),
      y: num('y'),
      e: num('e'),
      px: num('px'),
      py: num('py'),
      netF: num('netF'),
      note: typeof item.note === 'string' ? item.note.slice(0, 200) : '',
    }];
  });
  return { rows, activeGroup };
}

function sanitizeAnnotations(input: unknown): NonNullable<ExperimentDocument['annotations']> {
  if (!Array.isArray(input)) return [];
  return input.slice(0, 200).flatMap((item) => {
    if (!isRecord(item)) return [];
    const t = isFiniteNumber(item.t) ? Math.max(0, item.t) : -1;
    if (t < 0) return [];
    const camera = isRecord(item.camera) && isFiniteNumber(item.camera.zoom) && isFiniteNumber(item.camera.px) && isFiniteNumber(item.camera.py)
      ? { zoom: Math.min(4, Math.max(0.35, item.camera.zoom)), px: item.camera.px, py: item.camera.py }
      : undefined;
    return [{
      id: typeof item.id === 'string' && item.id ? item.id : `step-${Math.random().toString(36).slice(2, 9)}`,
      t,
      title: typeof item.title === 'string' ? item.title.slice(0, 80) : '讲解点',
      text: typeof item.text === 'string' ? item.text.slice(0, 600) : '',
      pause: typeof item.pause === 'boolean' ? item.pause : true,
      camera,
    }];
  });
}

function sanitizeCompare(input: unknown): ExperimentDocument['compare'] {
  if (!isRecord(input)) return null;
  const patch = (value: unknown): Record<string, Record<string, number | string | boolean>> => {
    const out: Record<string, Record<string, number | string | boolean>> = {};
    if (!isRecord(value)) return out;
    for (const [entityId, params] of Object.entries(value)) {
      if (!isRecord(params)) continue;
      const clean: Record<string, number | string | boolean> = {};
      for (const [key, v] of Object.entries(params)) {
        if (typeof v === 'number' && Number.isFinite(v)) clean[key] = v;
        else if (typeof v === 'string') clean[key] = v.slice(0, 120);
        else if (typeof v === 'boolean') clean[key] = v;
      }
      out[entityId.slice(0, 80)] = clean;
    }
    return out;
  };
  return { a: patch(input.a), b: patch(input.b) };
}

function sanitizePoints(input: unknown): Vec2Model[] | null {
  if (!Array.isArray(input)) return null;
  const out: Vec2Model[] = [];
  for (const p of input) {
    if (!isRecord(p) || !isFiniteNumber(p.x) || !isFiniteNumber(p.y)) continue;
    out.push({ x: p.x, y: p.y });
  }
  return out;
}

/** 坐标系与实体同属外部输入：缺 id/原点、NaN 角度都会让绘制与命中测试错位 */
function sanitizeCoordinateSystems(input: unknown): CoordinateSystem[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: CoordinateSystem[] = [];
  for (const item of input) {
    if (!isRecord(item)) continue;
    const id = typeof item.id === 'string' && item.id ? item.id : '';
    if (!id || seen.has(id)) continue;
    if (!isRecord(item.origin) || !isFiniteNumber(item.origin.x) || !isFiniteNumber(item.origin.y)) continue;
    seen.add(id);
    const display = isRecord(item.display) ? item.display : {};
    const scale = isRecord(item.scale) ? item.scale : {};
    const bool = (key: string, fallback: boolean) =>
      typeof display[key] === 'boolean' ? (display[key] as boolean) : fallback;
    const color = (key: string, fallback: string) =>
      typeof display[key] === 'string' && (display[key] as string) ? (display[key] as string) : fallback;
    const unit = scale.unit === 'cm' || scale.unit === 'mm' ? scale.unit : 'm';
    const type = item.type === 'global' || item.type === 'rotated' || item.type === 'attached' ? item.type : 'global';
    out.push(
      createCoordinateSystem(id, { x: item.origin.x, y: item.origin.y }, isFiniteNumber(item.rotation) ? item.rotation : 0, {
        name: typeof item.name === 'string' && item.name ? item.name.slice(0, 80) : '坐标系',
        type,
        attachedBodyId: typeof item.attachedBodyId === 'string' ? item.attachedBodyId : undefined,
        display: {
          visible: bool('visible', true),
          showLabels: bool('showLabels', true),
          showTicks: bool('showTicks', true),
          showValues: bool('showValues', true),
          showGrid: bool('showGrid', false),
          showOrigin: bool('showOrigin', true),
          xColor: color('xColor', '#2F6FD0'),
          yColor: color('yColor', '#1D9E75'),
          axisLength: isFiniteNumber(display.axisLength) ? Math.min(20, Math.max(0.2, display.axisLength)) : 3,
        },
        scale: {
          tickInterval: isFiniteNumber(scale.tickInterval) && scale.tickInterval > 0 ? scale.tickInterval : 1,
          unit,
        },
      })
    );
  }
  return out;
}

/**
 * 实体结构校验。
 * 任意 JSON 都可能被拖进「导入」：缺 id、缺 type、坐标为 NaN、id 重复的实体会让
 * 命中测试 / 引擎各持一份互相矛盾的引用，必须在这里一次性清掉。
 */
function sanitizeEntities(input: unknown): Entity[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: Entity[] = [];
  for (const item of input) {
    if (!isRecord(item)) continue;
    const { id, type, x, y } = item;
    if (typeof id !== 'string' || !id) continue;
    if (typeof type !== 'string' || !Object.prototype.hasOwnProperty.call(ENTITY_LABEL, type)) continue;
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (seen.has(id)) continue;
    const points = sanitizePoints(item.points);
    // 轨道只剩 1 个有效点时既画不出线也没有碰撞面，留着只会制造幽灵实体
    if (type === 'track' && (!points || points.length < 2)) continue;
    seen.add(id);
    const style = isRecord(item.style) ? item.style : {};
    const fill = typeof style.fill === 'string' && style.fill ? style.fill : '#fff';
    const stroke = typeof style.stroke === 'string' && style.stroke ? style.stroke : '#000';
    const label = (ENTITY_LABEL as Record<string, string>)[type];
    out.push({
      ...(item as unknown as Entity),
      name: typeof item.name === 'string' && item.name ? item.name.slice(0, 80) : label,
      rotation: Number.isFinite(item.rotation) ? (item.rotation as number) : 0,
      points: points ?? undefined,
      params: sanitizeParams(item.params),
      style: { fill, stroke },
    } as Entity);
  }
  return out;
}

/** 场景级规范化：scene 与 runtime.baseline 共用，避免两条路径对坏数据的容忍度不同 */
function normalizeScene(input: unknown, title: string, fallback?: Scene): Scene {
  if (!isRecord(input) || !Array.isArray(input.entities)) {
    return fallback ? deepClone(fallback) : { schemaVersion: '1.0', meta: { name: title }, world: { gravity: 9.8, fixedStep: 1 / 240 }, entities: [], coordinateSystems: [] };
  }
  const meta = isRecord(input.meta) && typeof input.meta.name === 'string' && input.meta.name ? input.meta.name : title;
  const world = isRecord(input.world) ? input.world : {};
  const gravity = isFiniteNumber(world.gravity) ? world.gravity : 9.8;
  const fixedStep = isFiniteNumber(world.fixedStep) && world.fixedStep > 0 ? world.fixedStep : 1 / 240;
  return {
    schemaVersion: typeof input.schemaVersion === 'string' ? input.schemaVersion : '1.0',
    meta: { name: meta.slice(0, 80) },
    world: { gravity, fixedStep },
    entities: sanitizeEntities(input.entities),
    coordinateSystems: sanitizeCoordinateSystems(input.coordinateSystems),
  };
}

/** 补齐所有可选字段；Physics/Scene 两边口径保持一致（引擎读 scene.world.gravity） */
export function normalizeDocument(input: ExperimentDocument): ExperimentDocument {
  const blank = createBlankDocument('未命名实验');
  const doc = input as ExperimentDocument;
  doc.schemaVersion = DOCUMENT_SCHEMA_VERSION;
  doc.id = typeof doc.id === 'string' && doc.id ? doc.id : newDocumentId();
  const rawScene = isRecord(doc.scene) ? doc.scene : null;
  const sceneTitle = rawScene && isRecord(rawScene.meta) && typeof rawScene.meta.name === 'string' ? rawScene.meta.name : '';
  doc.title =
    typeof doc.title === 'string' && doc.title.trim()
      ? doc.title.trim().slice(0, 80)
      : sceneTitle.slice(0, 80) || '未命名实验';
  doc.createdAt = Number.isFinite(doc.createdAt) ? doc.createdAt : Date.now();
  doc.updatedAt = Number.isFinite(doc.updatedAt) ? doc.updatedAt : doc.createdAt;
  doc.revision = Number.isFinite(doc.revision) ? doc.revision : 1;

  // scene 与 baseline 共用同一套规范化：meta/world 是原始 JSON 时不能直接赋属性
  const scene = normalizeScene(doc.scene, doc.title, blank.scene);
  scene.meta.name = doc.title;
  doc.scene = scene;

  const p = asRecord(doc.physics);
  doc.physics = {
    gravity: { x: 0, y: -scene.world.gravity },
    frictionEnabled: typeof p.frictionEnabled === 'boolean' ? p.frictionEnabled : true,
    fixedDeltaTime: scene.world.fixedStep,
    simulationMode: p.simulationMode === '2d-rigid-planck' ? p.simulationMode : '2d-rigid-planck',
  };

  const s = asRecord(doc.simulation);
  doc.simulation = {
    currentTime: isFiniteNumber(s.currentTime) ? Math.max(0, s.currentTime) : 0,
    status: s.status === 'running' || s.status === 'paused' ? 'paused' : 'stopped',
    bodyStates: isRecord(s.bodyStates) ? (s.bodyStates as ExperimentDocument['simulation']['bodyStates']) : {},
    checkpointId: typeof s.checkpointId === 'string' ? s.checkpointId : undefined,
  };
  // 恢复后一律暂停，绝不自动开始运行
  doc.simulation.status = 'paused';

  const v = asRecord(doc.viewport);
  doc.viewport = {
    zoom: isFiniteNumber(v.zoom) ? Math.min(4, Math.max(0.35, v.zoom)) : 1,
    offsetX: isFiniteNumber(v.offsetX) ? v.offsetX : 0,
    offsetY: isFiniteNumber(v.offsetY) ? v.offsetY : 0,
  };

  const d = asRecord(doc.display);
  const flag = (key: string, fallback: boolean) => (typeof d[key] === 'boolean' ? (d[key] as boolean) : fallback);
  doc.display = {
    showGrid: flag('showGrid', true),
    showVectors: flag('showVectors', true),
    showTrails: flag('showTrails', true),
    showImpacts: flag('showImpacts', true),
    showForces: flag('showForces', defaultFbdSettings().enabled),
    snap: flag('snap', true),
    smooth: flag('smooth', true),
  };

  const u = asRecord(doc.ui);
  const fbdRaw = asRecord(u.fbd);
  const fbd = defaultFbdSettings();
  fbd.enabled = typeof fbdRaw.enabled === 'boolean' ? fbdRaw.enabled : fbd.enabled;
  fbd.view = fbdRaw.view === 'decompose' || fbdRaw.view === 'net' ? fbdRaw.view : 'actual';
  fbd.selectedForceId = typeof fbdRaw.selectedForceId === 'string' ? fbdRaw.selectedForceId : null;
  fbd.coord =
    fbdRaw.coord === 'world' || fbdRaw.coord === 'tangent' || fbdRaw.coord === 'radial' ? fbdRaw.coord : 'auto';
  fbd.showAllForces = typeof fbdRaw.showAllForces === 'boolean' ? fbdRaw.showAllForces : fbd.showAllForces;
  fbd.showNet = typeof fbdRaw.showNet === 'boolean' ? fbdRaw.showNet : fbd.showNet;
  fbd.showComponents = typeof fbdRaw.showComponents === 'boolean' ? fbdRaw.showComponents : fbd.showComponents;
  fbd.showAxes = typeof fbdRaw.showAxes === 'boolean' ? fbdRaw.showAxes : fbd.showAxes;
  fbd.showLabels = typeof fbdRaw.showLabels === 'boolean' ? fbdRaw.showLabels : fbd.showLabels;
  fbd.showValues = typeof fbdRaw.showValues === 'boolean' ? fbdRaw.showValues : fbd.showValues;
  fbd.autoScale = typeof fbdRaw.autoScale === 'boolean' ? fbdRaw.autoScale : fbd.autoScale;
  fbd.vectorScale = isFiniteNumber(fbdRaw.vectorScale) && fbdRaw.vectorScale > 0 ? Math.min(40, fbdRaw.vectorScale) : fbd.vectorScale;
  const selectedVertex = Number.isInteger(u.selectedVertex) && (u.selectedVertex as number) >= 0 ? (u.selectedVertex as number) : null;
  doc.ui = {
    mode: u.mode === 'junior' ? 'junior' : 'senior',
    inspectorTab:
      u.inspectorTab === 'motion' || u.inspectorTab === 'force' || u.inspectorTab === 'chart'
        ? u.inspectorTab
        : 'props',
    fbd,
    selectedId: typeof u.selectedId === 'string' ? u.selectedId : null,
    selectedCoordId: typeof u.selectedCoordId === 'string' ? u.selectedCoordId : null,
    selectedVertex,
    speed: isFiniteNumber(u.speed) ? Math.min(4, Math.max(0.1, u.speed)) : 1,
    status: typeof u.status === 'string' ? u.status.slice(0, 120) : '已暂停',
    coordTool: false,
    coordDraft: null,
  };

  const r = asRecord(doc.runtime);
  const trail = Array.isArray(r.trail)
    ? r.trail
        .filter((p): p is { x: number; y: number } => isRecord(p) && isFiniteNumber(p.x) && isFiniteNumber(p.y))
        .map((p) => ({ x: p.x, y: p.y }))
        .slice(-600)
    : [];
  const simulationScene =
    isRecord(r.simulationScene) && Array.isArray(r.simulationScene.entities)
      ? normalizeScene(r.simulationScene, doc.title)
      : null;
  doc.runtime = {
    // baseline 决定按 R 后的世界：任意字符串/数组都必须退回当前场景，不能原样收下
    baseline: normalizeScene(r.baseline, doc.title, scene),
    simulationScene,
    engineIndex: isFiniteNumber(r.engineIndex) ? Math.max(0, Math.floor(r.engineIndex)) : 0,
    frame: r.frame && isRecord(r.frame) ? (r.frame as unknown as ExperimentDocument['runtime']['frame']) : null,
    undo: Array.isArray(r.undo) ? r.undo.filter((x): x is string => typeof x === 'string').slice(-60) : [],
    redo: Array.isArray(r.redo) ? r.redo.filter((x): x is string => typeof x === 'string').slice(-60) : [],
    trail,
    linkViews: isRecord(r.linkViews) ? (r.linkViews as unknown as ExperimentDocument['runtime']['linkViews']) : {},
    states: isRecord(r.states) ? (r.states as unknown as ExperimentDocument['runtime']['states']) : {},
    recordedTime: isFiniteNumber(r.recordedTime) ? Math.max(0, r.recordedTime) : 0,
    timelineSpan: isFiniteNumber(r.timelineSpan) && r.timelineSpan > 0 ? r.timelineSpan : 10,
    scrubbing: false,
    running: false,
  };
  doc.lab = sanitizeLab(doc.lab);
  doc.annotations = sanitizeAnnotations(doc.annotations);
  doc.compare = sanitizeCompare(doc.compare);
  return doc;
}

/**
 * 版本闸门。
 * 过去 migrateDocument 从不看 schemaVersion，直接把版本号改写成当前版本：
 * 未来版本的文件会被「静默降级」当成本版本解析，丢字段都不知道。
 */
function assertSchemaVersion(version: unknown): void {
  if (version === undefined || version === null) return; // 早期文件没有版本号，按最老版本处理
  const value = Number(version);
  if (!Number.isFinite(value)) throw new Error(`实验文件的版本号无效：${String(version)}`);
  if (value > DOCUMENT_SCHEMA_VERSION) {
    throw new Error(
      `实验文件版本 ${value} 高于当前程序支持的 ${DOCUMENT_SCHEMA_VERSION}，请升级 PhysicsDemo 后再打开`
    );
  }
}

export function migrateDocument(input: unknown): ExperimentDocument {
  if (!isRecord(input)) throw new Error('实验文件不是有效的 JSON 对象');
  let raw: unknown = input;
  if (isRecord(input.document)) {
    if (input.format !== undefined && input.format !== DOCUMENT_FORMAT) {
      throw new Error(`未知的实验文件格式：${String(input.format)}`);
    }
    assertSchemaVersion(input.schemaVersion);
    raw = input.document;
  }
  if (!isRecord(raw)) throw new Error('实验文件缺少文档内容');
  // 旧版单场景：没有 id / scene 包装，只有 entities
  if (!isRecord(raw.scene) && Array.isArray(raw.entities)) {
    // 单场景同样有版本闸门：过去这里漏检，未来版本的旧格式会被静默降级
    assertSchemaVersion(raw.schemaVersion);
    return normalizeDocument(documentFromLegacyScene(raw as unknown as Scene));
  }
  if (!isRecord(raw.scene)) throw new Error('实验文件缺少 scene（画布内容）');
  assertSchemaVersion(raw.schemaVersion);
  return normalizeDocument(deepClone(raw) as unknown as ExperimentDocument);
}
