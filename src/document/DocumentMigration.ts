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
import type { Scene } from '../types';
import { createBlankDocument, deepClone, documentFromLegacyScene, emptyRuntime, newDocumentId } from './DocumentFactory';
import { DOCUMENT_FORMAT, DOCUMENT_SCHEMA_VERSION, type ExperimentDocument } from './ExperimentDocument';

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 补齐所有可选字段；Physics/Scene 两边口径保持一致（引擎读 scene.world.gravity） */
export function normalizeDocument(input: ExperimentDocument): ExperimentDocument {
  const blank = createBlankDocument('未命名实验');
  const doc = input as ExperimentDocument;
  doc.schemaVersion = DOCUMENT_SCHEMA_VERSION;
  doc.id = typeof doc.id === 'string' && doc.id ? doc.id : newDocumentId();
  doc.title = typeof doc.title === 'string' && doc.title ? doc.title : doc.scene?.meta?.name ?? '未命名实验';
  doc.createdAt = Number.isFinite(doc.createdAt) ? doc.createdAt : Date.now();
  doc.updatedAt = Number.isFinite(doc.updatedAt) ? doc.updatedAt : doc.createdAt;
  doc.revision = Number.isFinite(doc.revision) ? doc.revision : 1;

  const scene = doc.scene ?? blank.scene;
  scene.schemaVersion = typeof scene.schemaVersion === 'string' ? scene.schemaVersion : '1.0';
  scene.meta = scene.meta ?? { name: doc.title };
  scene.meta.name = doc.title;
  scene.world = scene.world ?? { gravity: 9.8, fixedStep: 1 / 240 };
  scene.world.gravity = Number.isFinite(scene.world.gravity) ? scene.world.gravity : 9.8;
  scene.world.fixedStep = Number.isFinite(scene.world.fixedStep) ? scene.world.fixedStep : 1 / 240;
  scene.entities = Array.isArray(scene.entities) ? scene.entities : [];
  scene.coordinateSystems = Array.isArray(scene.coordinateSystems) ? scene.coordinateSystems : [];
  doc.scene = scene;

  const p = doc.physics ?? blank.physics;
  doc.physics = {
    gravity: p.gravity ?? { x: 0, y: -scene.world.gravity },
    frictionEnabled: p.frictionEnabled ?? true,
    fixedDeltaTime: Number.isFinite(p.fixedDeltaTime) ? p.fixedDeltaTime : scene.world.fixedStep,
    simulationMode: p.simulationMode ?? '2d-rigid-planck',
  };
  // scene.world 是物理引擎的唯一输入；文档里的矢量只是同一份配置的镜像
  doc.physics.gravity = { x: 0, y: -scene.world.gravity };
  doc.physics.fixedDeltaTime = scene.world.fixedStep;

  const s = doc.simulation ?? blank.simulation;
  doc.simulation = {
    currentTime: Number.isFinite(s.currentTime) ? s.currentTime : 0,
    status: s.status === 'running' || s.status === 'paused' ? 'paused' : (s.status ?? 'stopped'),
    bodyStates: isRecord(s.bodyStates) ? (s.bodyStates as ExperimentDocument['simulation']['bodyStates']) : {},
    checkpointId: s.checkpointId,
  };
  // 恢复后一律暂停，绝不自动开始运行
  doc.simulation.status = 'paused';

  const v = doc.viewport ?? blank.viewport;
  doc.viewport = {
    zoom: Number.isFinite(v.zoom) ? Math.min(4, Math.max(0.35, v.zoom)) : 1,
    offsetX: Number.isFinite(v.offsetX) ? v.offsetX : 0,
    offsetY: Number.isFinite(v.offsetY) ? v.offsetY : 0,
  };

  const d = doc.display ?? blank.display;
  doc.display = {
    showGrid: d.showGrid ?? true,
    showVectors: d.showVectors ?? true,
    showTrails: d.showTrails ?? true,
    showImpacts: d.showImpacts ?? true,
    showForces: d.showForces ?? defaultFbdSettings().enabled,
    snap: d.snap ?? true,
    smooth: d.smooth ?? true,
  };

  const u = doc.ui ?? blank.ui;
  doc.ui = {
    mode: u.mode === 'junior' ? 'junior' : 'senior',
    inspectorTab: u.inspectorTab ?? 'props',
    fbd: { ...defaultFbdSettings(), ...(u.fbd ?? {}) },
    selectedId: u.selectedId ?? null,
    selectedCoordId: u.selectedCoordId ?? null,
    selectedVertex: u.selectedVertex ?? null,
    speed: Number.isFinite(u.speed) ? u.speed : 1,
    status: u.status ?? '已暂停',
    coordTool: false,
    coordDraft: null,
  };

  const r = doc.runtime ?? emptyRuntime(scene);
  doc.runtime = {
    baseline: r.baseline ?? deepClone(scene),
    simulationScene: r.simulationScene ?? null,
    engineIndex: Number.isFinite(r.engineIndex) ? Math.max(0, Math.floor(r.engineIndex)) : 0,
    frame: r.frame ?? null,
    undo: Array.isArray(r.undo) ? r.undo : [],
    redo: Array.isArray(r.redo) ? r.redo : [],
    trail: Array.isArray(r.trail) ? r.trail : [],
    linkViews: isRecord(r.linkViews) ? r.linkViews : {},
    states: isRecord(r.states) ? r.states : {},
    recordedTime: Number.isFinite(r.recordedTime) ? r.recordedTime : 0,
    timelineSpan: Number.isFinite(r.timelineSpan) ? r.timelineSpan : 10,
    scrubbing: false,
    running: false,
  };
  return doc;
}

export function migrateDocument(input: unknown): ExperimentDocument {
  if (!isRecord(input)) throw new Error('实验文件不是有效的 JSON 对象');
  let raw: unknown = input;
  if (isRecord(input.document)) {
    if (input.format !== undefined && input.format !== DOCUMENT_FORMAT) {
      throw new Error(`未知的实验文件格式：${String(input.format)}`);
    }
    raw = input.document;
  }
  if (!isRecord(raw)) throw new Error('实验文件缺少文档内容');
  // 旧版单场景：没有 id / scene 包装，只有 entities
  if (!isRecord(raw.scene) && Array.isArray(raw.entities)) {
    return normalizeDocument(documentFromLegacyScene(raw as unknown as Scene));
  }
  if (!isRecord(raw.scene)) throw new Error('实验文件缺少 scene（画布内容）');
  return normalizeDocument(deepClone(raw) as unknown as ExperimentDocument);
}
