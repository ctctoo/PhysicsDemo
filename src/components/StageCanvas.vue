<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
  engine,
  hasSimulation,
  inspectEntity,
  pick,
  rebuild,
  select,
  selectMany,
  toggleSelect,
  selectVertex,
  state,
  touch,
  beginEdit,
  endEdit,
  coordinateSystems,
  beginCoordDraft,
  updateCoordDraft,
  commitCoordDraft,
  cancelCoordDraft,
  withHistory,
  selectCoord,
  markViewportDirty,
  bumpRender,
  renderRevision,
} from '../store';
import { startLoop } from '../loop';
import AnnotationLayer from './AnnotationLayer.vue';
import { registerStageRenderer, type StageRenderOptions } from '../render-registry';
import { isPlayerMode } from '../player';
import { drawCoordinateSystems, drawCoordDraft, hitCoordinate } from '../coordinate-layer';
import type { CoordHandleKind } from '../coordinate-layer';
import { basis, degrees, normalizeRotation, snapAngle } from '../coordinates';
import type { CoordinateSystem } from '../coordinates';
import {
  decompose,
  effectiveScale,
  resolveFrame,
  screenArrowDelta,
  velocityArrowPixels,
  type CoordFrame,
} from '../analysis';
import { FORCE_META, vlen, vscale, type AppliedForce, type Vec2 } from '../physics-state';
import { blueprintPoints, entityBounds, num, bool, inclineEnds, linkEnds, hasExplicitEnds, endBodyId, syncLinkGeometry, pendulumEnds, pendulumBobId } from '../scene';
import { resolvePaths } from '../paths';
import { collectTargets, snapEntity, snapPoint, snapVertex } from '../snap';
import type { SnapKind, SnapTargets } from '../snap';
import type { Entity, Vec2Model } from '../types';

const host = ref<HTMLDivElement | null>(null);
const canvasRef = ref<HTMLCanvasElement | null>(null);

const cam = { scale: 50, ox: 28, oy: 480, w: 800, h: 520 };
const base = { scale: 50, ox: 28, oy: 480 };
/** 视口归属当前实验文档：切换标签时由 restoreRuntime 原地写回，绝不替换对象 */
const view = state.viewport;

const WORLD_W = 18;
const WORLD_H = 10;
const GRID_SNAP = 0.5;
/** 超过这个像素位移才算「拖动」：低于阈值的一次按下-抬起只是选择 */
const DRAG_THRESHOLD = 3;

/** 演示模式把画布上的标注字号整体放大；返回 CSS 像素值 */
function fpx(base: number): number {
  const scale = state.presentation.active ? state.presentation.fontScale : 1;
  return Math.max(9, Math.round(base * scale));
}
/** 命中容差按屏幕像素计，缩放后手感一致（世界单位会随缩放变松/变紧） */
const HIT_PX = 10;

/** 当前按下的指针（含两指缩放用），key 为 pointerId */
const pointers = new Map<number, { x: number; y: number }>();
let panning: { pointerId: number; x: number; y: number; px: number; py: number } | null = null;
/** 双指缩放：锚定缩放开始时中心点对应的世界坐标，中心移动即自然形成双指平移 */
let pinch: { dist: number; wx: number; wy: number; zoom: number } | null = null;

let ctx: CanvasRenderingContext2D | null = null;
let stopLoop: (() => void) | null = null;
let ro: ResizeObserver | null = null;
let lastDpr = 0;

function applyView(): void {
  cam.scale = base.scale * view.zoom;
  cam.ox = base.ox + view.px;
  cam.oy = base.oy + view.py;
  // 视口变化（缩放 / 平移 / 双指）也必须让画布重绘
  bumpRender();
}

/**
 * 面板上的开关直接 v-model 到 state.fbd / state.showXxx，不经过 store 的 setDisplayFlag，
 * 所以画布要自己盯着这些「只影响画面」的字段：改动即失效，而不是等 500ms 兜底心跳。
 */
watch(
  () => [
    state.showGrid,
    state.showVectors,
    state.showTrail,
    state.showImpacts,
    state.snap,
    state.smooth,
    state.running,
    state.selectedId,
    state.selectedIds.join(','),
    state.selectedCoordId,
    state.selectedVertex,
    state.trail.length,
    state.fbd.enabled,
    state.fbd.view,
    state.fbd.coord,
    state.fbd.showAllForces,
    state.fbd.showNet,
    state.fbd.showComponents,
    state.fbd.showAxes,
    state.fbd.showValues,
    state.fbd.autoScale,
    state.fbd.vectorScale,
    state.fbd.selectedForceId,
  ],
  () => bumpRender()
);

/** 切换文档 / 撤销 / 重置都会换掉 scene 对象：上一个场景的碰撞特效不能留在新画布上 */
watch(
  () => state.scene,
  () => {
    impactPulses.clear();
    bodyFlashes.clear();
    bumpRender();
  }
);

/** 标尺 / 量角器：开启后在画布上拖一条线段，读数画在画布上，不写进文档也不影响物理 */
const measureTitle = computed(() =>
  state.measureTool
    ? '关闭标尺（Esc 清除测量线）'
    : '标尺 / 量角器：在画布上拖一条线，读长度与倾角'
);

function toggleMeasure(): void {
  state.measureTool = !state.measureTool;
  if (state.measureTool) state.measure = null;
  bumpRender();
}

function fitView(): void {
  view.zoom = 1;
  view.px = 0;
  view.py = 0;
  applyView();
  markViewportDirty();
}

/**
 * 一次指针会话。
 * pointerId 用于多指归属（第二根手指不会接管第一根的拖动），
 * active 用于区分「点击」与「拖动」：只有真正拖动过才允许销毁冻结解算、重建引擎。
 */
type Drag =
  | {
      kind: 'body';
      pointerId: number;
      active: boolean;
      startClient: { x: number; y: number };
      id: string;
      start: Vec2Model;
      origin: { x: number; y: number };
      points: Vec2Model[] | null;
      /** 不带 points 的组件（半圆环 / V 形谷 / 粗糙段 / 斜面）的关键边缘点，用于端点吸附 */
      anchors: Vec2Model[] | null;
      targets: SnapTargets;
      /** 多选拖动：除主选中外，其它选中实体的初始位姿（按同一 dx/dy 平移） */
      group: {
        id: string;
        x: number;
        y: number;
        points: Vec2Model[] | null;
        params: Record<string, string | number | boolean>;
      }[];
      /** pointercancel / 中途失去捕获时用来还原 */
      before: {
        x: number;
        y: number;
        points: Vec2Model[] | null;
        params: Record<string, string | number | boolean>;
      };
    }
  | {
      kind: 'vertex';
      pointerId: number;
      active: boolean;
      startClient: { x: number; y: number };
      id: string;
      index: number;
      targets: SnapTargets;
      before: {
        x: number;
        y: number;
        points: Vec2Model[] | null;
        params: Record<string, string | number | boolean>;
      };
    }
  | {
      kind: 'link-end';
      pointerId: number;
      active: boolean;
      startClient: { x: number; y: number };
      id: string;
      which: 'a' | 'b';
      targets: SnapTargets;
      /** 首次真正拖动时把另一端按当前连接冻结（只做一次） */
      froze: boolean;
      before: {
        x: number;
        y: number;
        points: Vec2Model[] | null;
        params: Record<string, string | number | boolean>;
      };
    }
  | { kind: 'coord-draft'; pointerId: number }
  | {
      kind: 'coord';
      pointerId: number;
      id: string;
      handle: CoordHandleKind;
      start: Vec2Model;
      origin: Vec2Model;
      rotation: number;
      before: { origin: Vec2Model; rotation: number; axisLength: number };
    };

let drag: Drag | null = null;
/** 框选会话独立于 drag：空白按下时先不清除选择，松开才决定是"点空白"还是"框选" */
let marquee: { pointerId: number; x0: number; y0: number; x1: number; y1: number; additive: boolean } | null = null;
/** 标尺拖拽中的起点；松开后结果留在 state.measure 里 */
let measureDrag: { pointerId: number; a: Vec2Model } | null = null;

/**
 * 框选命中规则：**完全包含**（窗口选择语义，类似 CAD / 设计工具）。
 * 用相交的话，铺满全场景的地面会在每次框选时都被选中，
 * 之后一拖就把地面带着走了 —— 完全包含能天然避开这类"背景物件"。
 */
function entitiesInMarquee(m: { x0: number; y0: number; x1: number; y1: number }): string[] {
  const a = toWorld(Math.min(m.x0, m.x1), Math.min(m.y0, m.y1));
  const b = toWorld(Math.max(m.x0, m.x1), Math.max(m.y0, m.y1));
  const ids: string[] = [];
  for (const e of state.scene.entities) {
    const bb = entityBounds(e);
    if (bb.minX < a.x || bb.maxX > b.x || bb.minY < a.y || bb.maxY > b.y) continue;
    ids.push(e.id);
  }
  return ids;
}
let lastSnap: { point: Vec2Model; kind: SnapKind } | null = null;

function sx(x: number): number {
  return cam.ox + x * cam.scale;
}

function sy(y: number): number {
  return cam.oy - y * cam.scale;
}

function toWorld(px: number, py: number): Vec2Model {
  return { x: (px - cam.ox) / cam.scale, y: (cam.oy - py) / cam.scale };
}

function resize(): void {
  const el = canvasRef.value;
  const parent = host.value;
  if (!el || !parent) return;
  const dpr = window.devicePixelRatio || 1;
  lastDpr = dpr;
  const w = parent.clientWidth;
  const h = parent.clientHeight;
  cam.w = w;
  cam.h = h;
  el.width = Math.max(1, Math.floor(w * dpr));
  el.height = Math.max(1, Math.floor(h * dpr));
  el.style.width = `${w}px`;
  el.style.height = `${h}px`;

  const pad = 30;
  // 视口极窄时 (w - 2*pad) 会变负 → scale 为负 → 坐标系镜像，这里兜一个正下限
  const s = Math.max(4, Math.min((w - pad * 2) / WORLD_W, (h - pad * 2) / WORLD_H));
  base.scale = s;
  base.ox = (w - WORLD_W * s) / 2;
  base.oy = h - (h - WORLD_H * s) / 2;
  applyView();
}

function live(id: string) {
  return state.states[id] ?? null;
}

function currentPos(e: Entity): { x: number; y: number; angle: number; vx: number; vy: number } {
  const s = live(e.id);
  if (s) return { x: s.x, y: s.y, angle: s.angle, vx: s.vx, vy: s.vy };
  return { x: e.x, y: e.y, angle: (e.rotation * Math.PI) / 180, vx: 0, vy: 0 };
}

function drawArrow(x1: number, y1: number, x2: number, y2: number, color: string) {
  if (!ctx) return;
  const len = Math.hypot(x2 - x1, y2 - y1);
  if (len < 4) return;
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  const a = Math.atan2(y2 - y1, x2 - x1);
  const head = 7;
  ctx.beginPath();
  ctx.moveTo(x2, y2);
  ctx.lineTo(x2 - head * Math.cos(a - 0.4), y2 - head * Math.sin(a - 0.4));
  ctx.lineTo(x2 - head * Math.cos(a + 0.4), y2 - head * Math.sin(a + 0.4));
  ctx.closePath();
  ctx.fill();
}

function drawGrid() {
  if (!ctx || !state.showGrid) return;
  const tl = toWorld(0, 0);
  const br = toWorld(cam.w, cam.h);
  const step = cam.scale >= 26 ? 1 : cam.scale >= 9 ? 5 : 10;
  const x0 = Math.floor(tl.x / step) * step;
  const x1 = Math.ceil(br.x / step) * step;
  const y0 = Math.floor(br.y / step) * step;
  const y1 = Math.ceil(tl.y / step) * step;

  for (let x = x0; x <= x1; x += step) {
    ctx.strokeStyle = Math.abs(x % 5) < 1e-6 ? '#DCD9CF' : '#EFEDE5';
    ctx.lineWidth = 0.5;
    ctx.beginPath();
    ctx.moveTo(sx(x), sy(y0));
    ctx.lineTo(sx(x), sy(y1));
    ctx.stroke();
  }
  for (let y = y0; y <= y1; y += step) {
    ctx.strokeStyle = Math.abs(y % 5) < 1e-6 ? '#DCD9CF' : '#EFEDE5';
    ctx.lineWidth = 0.5;
    ctx.beginPath();
    ctx.moveTo(sx(x0), sy(y));
    ctx.lineTo(sx(x1), sy(y));
    ctx.stroke();
  }
}

function drawTracks() {
  if (!ctx) return;
  const all = resolvePaths(state.scene, state.smooth);
  framePaths = all.map((p) => p.points);
  const hidden = new Set(state.scene.entities.filter((e) => e.hidden).map((e) => e.id));
  const paths = hidden.size ? all.filter((p) => !p.sourceIds.every((id) => hidden.has(id))) : all;
  ctx.strokeStyle = '#5F5E5A';
  ctx.lineWidth = Math.min(7, Math.max(2, 0.06 * cam.scale));
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  for (const path of paths) {
    ctx.beginPath();
    path.points.forEach((p, i) => {
      if (i === 0) ctx!.moveTo(sx(p.x), sy(p.y));
      else ctx!.lineTo(sx(p.x), sy(p.y));
    });
    ctx.stroke();
  }
}

/** 半圆环 / 任意圆弧：几何点列来自蓝图，与碰撞解析共用同一份数据 */
function drawArc(e: Entity) {
  if (!ctx) return;
  const pts = blueprintPoints(e);
  if (!pts || pts.length < 2) return;
  ctx.strokeStyle = e.style.stroke;
  ctx.lineWidth = Math.min(6, Math.max(2, 0.05 * cam.scale));
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.beginPath();
  pts.forEach((p, i) => {
    if (i === 0) ctx!.moveTo(sx(p.x), sy(p.y));
    else ctx!.lineTo(sx(p.x), sy(p.y));
  });
  ctx.stroke();
  if (state.selectedId === e.id) {
    ctx.fillStyle = '#185FA5';
    ctx.beginPath();
    ctx.arc(sx(e.x), sy(e.y), 4, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawRing(e: Entity) {
  if (!ctx) return;
  const r = num(e, 'radius', 1.2);
  ctx.strokeStyle = e.style.stroke;
  ctx.lineWidth = Math.min(6, Math.max(2, 0.05 * cam.scale));
  ctx.beginPath();
  ctx.arc(sx(e.x), sy(e.y), r * cam.scale, 0, Math.PI * 2);
  ctx.stroke();

  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = '#C9C6BC';
  ctx.lineWidth = 0.5;
  ctx.beginPath();
  ctx.moveTo(sx(e.x), sy(e.y));
  ctx.lineTo(sx(e.x + r), sy(e.y));
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.fillStyle = '#94918A';
  ctx.font = `${fpx(11)}px sans-serif`;
  ctx.fillText(`R=${r.toFixed(2)}m`, sx(e.x) + 6, sy(e.y) - 6);

  /**
   * 过顶临界提示（内壁 / 绳模型）：
   * 物体贴在环上、跑到最高点附近时速度低于 √(gR)，就会提前脱离轨道 ——
   * 这是课本最爱考的临界条件，直接在画布上点出来，比事后看曲线更直观。
   */
  if (e.params.wall === 'outer') return;
  const g = Math.abs(state.scene.world.gravity);
  if (g <= 0) return;
  const vc = Math.sqrt(g * r);
  let worst: { v: number; x: number; y: number } | null = null;
  for (const b of Object.values(state.states)) {
    const dx = b.x - e.x;
    const dy = b.y - e.y;
    if (Math.abs(Math.hypot(dx, dy) - r) > 0.3) continue; // 不在环上
    if (dy < r * 0.65) continue; // 不在最高点附近
    const v = Math.hypot(b.vx, b.vy);
    if (v >= vc) continue;
    if (!worst || v < worst.v) worst = { v, x: b.x, y: b.y };
  }
  if (!worst) return;
  const words = `过顶需 v ≥ √(gR) = ${vc.toFixed(2)} m/s，当前 ${worst.v.toFixed(2)} m/s`;
  ctx.font = `${fpx(11)}px sans-serif`;
  const tw = ctx.measureText(words).width + 10;
  const tx = sx(e.x) - tw / 2;
  const ty = sy(e.y + r) - 26;
  ctx.fillStyle = 'rgba(254,243,199,0.96)';
  ctx.fillRect(tx, ty, tw, 17);
  ctx.strokeStyle = '#B45309';
  ctx.lineWidth = 1;
  ctx.strokeRect(tx, ty, tw, 17);
  ctx.fillStyle = '#92400E';
  ctx.textAlign = 'center';
  ctx.fillText(words, sx(e.x), ty + 12);
  ctx.textAlign = 'left';
}

let framePaths: Vec2Model[][] = [];

function nearestTrackAngle(x: number, y: number, maxDist = 0.8): number | null {
  let bestD = Infinity;
  let angle: number | null = null;
  for (const pts of framePaths) {
    for (let i = 0; i < pts.length - 1; i += 1) {
      const a = pts[i];
      const b = pts[i + 1];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len2 = dx * dx + dy * dy;
      if (len2 < 1e-9) continue;
      let t = ((x - a.x) * dx + (y - a.y) * dy) / len2;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(x - (a.x + t * dx), y - (a.y + t * dy));
      if (d < bestD) {
        bestD = d;
        angle = Math.atan2(dy, dx);
      }
    }
  }
  return bestD <= maxDist ? angle : null;
}

/** 可动斜劈：三角形与动态碰撞体完全一致，位置/姿态取当前刚体 */
function drawWedge(e: Entity) {
  if (!ctx) return;
  const s = currentPos(e);
  const len = num(e, 'length', 3);
  const h = len * Math.tan((num(e, 'angle', 30) * Math.PI) / 180);
  ctx.save();
  ctx.translate(sx(s.x), sy(s.y));
  ctx.rotate(-s.angle);
  const L = len * cam.scale;
  const H = h * cam.scale;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(L, 0);
  ctx.lineTo(L, -H);
  ctx.closePath();
  ctx.fillStyle = e.style.fill;
  ctx.fill();
  ctx.strokeStyle = e.style.stroke;
  ctx.lineWidth = 1.4;
  ctx.stroke();
  ctx.restore();
  ctx.fillStyle = '#94918A';
  ctx.font = `${fpx(11)}px sans-serif`;
  ctx.fillText(`${num(e, 'angle', 30)}° 可动`, sx(s.x) + 6, sy(s.y) - 6);
}

/** 定滑轮：轮 + 支架 + 两侧垂下的绳头；真正的等长约束由物理层实现 */
function drawPulley(e: Entity) {
  if (!ctx) return;
  const r = num(e, 'radius', 0.35) * cam.scale;
  const cx = sx(e.x);
  const cy = sy(e.y);
  ctx.strokeStyle = e.style.stroke;
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx, cy - r);
  ctx.lineTo(cx, cy - r - 10);
  ctx.moveTo(cx - r, cy);
  ctx.lineTo(cx - r, cy + r * 1.6);
  ctx.moveTo(cx + r, cy);
  ctx.lineTo(cx + r, cy + r * 1.6);
  ctx.stroke();
  ctx.fillStyle = e.style.stroke;
  ctx.beginPath();
  ctx.arc(cx, cy, 2, 0, Math.PI * 2);
  ctx.fill();
}

function drawGround(e: Entity) {
  if (!ctx) return;
  const w = num(e, 'width', 18);
  const x1 = e.x - w / 2;
  const x2 = e.x + w / 2;
  // 顶面交给 drawTracks 统一绘制：倒圆角之后"看到的线"才是物体撞到的面
  ctx.strokeStyle = '#C9C6BC';
  ctx.lineWidth = 1;
  const step = 0.5;
  for (let x = x1; x <= x2; x += step) {
    ctx.beginPath();
    ctx.moveTo(sx(x), sy(e.y));
    ctx.lineTo(sx(x + 0.18), sy(e.y - 0.26));
    ctx.stroke();
  }
}

function drawIncline(e: Entity) {
  if (!ctx) return;
  const { a, b } = inclineEnds(e);
  ctx.beginPath();
  ctx.moveTo(sx(a.x), sy(a.y));
  ctx.lineTo(sx(b.x), sy(b.y));
  ctx.lineTo(sx(a.x), sy(b.y));
  ctx.closePath();
  ctx.fillStyle = e.style.fill;
  ctx.fill();

  // 斜边由 drawTracks 统一绘制（含接缝圆角），这里只画楔形填充与倾角标注
  ctx.fillStyle = '#94918A';
  ctx.font = `${fpx(11)}px sans-serif`;
  const left = num(e, 'dir', 1) < 0;
  ctx.fillText(`${num(e, 'angle', 30)}° ${left ? '↙' : '↘'}`, sx(b.x) + (left ? 8 : -30), sy(b.y) - 6);
}

/**
 * 连接件两端的实际位置。
 * 优先用物理层算出的连接情况（端点吸附到物体表面、运动中自由端被接住），
 * 拿不到时退回组件参数上的静态位置。
 */
function linkPoints(e: Entity): {
  a: Vec2Model;
  b: Vec2Model;
  aKind: string;
  bKind: string;
  aNear: boolean;
  bNear: boolean;
} {
  const view = state.linkViews[e.id];
  if (view) {
    return {
      a: { x: view.a.x, y: view.a.y },
      b: { x: view.b.x, y: view.b.y },
      aKind: view.a.kind,
      bKind: view.b.kind,
      aNear: view.a.near,
      bNear: view.b.near,
    };
  }
  const { a, b } = linkEnds(e);
  return { a, b, aKind: 'world', bKind: 'world', aNear: false, bNear: false };
}

/** 端点标记：实心＝接到刚体，方块＝接到固定面，空心＝自由端，带芯圆＝用户固定在此点 */
function drawLinkEnd(p: Vec2Model, kind: string, color: string, near = false, pinned = false) {
  if (!ctx) return;
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.4;
  const X = sx(p.x);
  const Y = sy(p.y);
  if (kind === 'body') {
    ctx.beginPath();
    ctx.arc(X, Y, 3, 0, Math.PI * 2);
    ctx.fill();
  } else if (kind === 'surface') {
    ctx.fillRect(X - 2.5, Y - 2.5, 5, 5);
  } else if (pinned) {
    // 用户显式固定的端点：小芯 + 外圈，和「自动吸附」的空心端区分开
    ctx.beginPath();
    ctx.arc(X, Y, 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(X, Y, 4.5, 0, Math.PI * 2);
    ctx.stroke();
  } else {
    // 自由端：空心圆表示"还没接住"，靠近物体时用强调色提示即将接上
    ctx.strokeStyle = near ? '#D85A30' : color;
    ctx.beginPath();
    ctx.arc(X, Y, near ? 5 : 3.5, 0, Math.PI * 2);
    ctx.stroke();
    if (near) {
      ctx.strokeStyle = 'rgba(216,90,48,0.45)';
      ctx.beginPath();
      ctx.arc(X, Y, 9, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
}

function drawSpring(e: Entity) {
  if (!ctx) return;
  const { a, b, aKind, bKind, aNear, bNear } = linkPoints(e);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const amp = Math.min(0.16, len / 8);
  const coils = 10;

  ctx.strokeStyle = e.style.stroke;
  ctx.lineWidth = 1.8;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(sx(a.x), sy(a.y));
  for (let i = 1; i < coils; i += 1) {
    const t = i / coils;
    const sign = i % 2 === 0 ? 1 : -1;
    const px = a.x + dx * t + -uy * amp * sign;
    const py = a.y + dy * t + ux * amp * sign;
    ctx.lineTo(sx(px), sy(py));
  }
  ctx.lineTo(sx(b.x), sy(b.y));
  ctx.stroke();

  drawLinkEnd(a, aKind, e.style.stroke, aNear, hasExplicitEnds(e) && !endBodyId(e, 'a'));
  drawLinkEnd(b, bKind, e.style.stroke, bNear, hasExplicitEnds(e) && !endBodyId(e, 'b'));
}

function drawRope(e: Entity) {
  if (!ctx) return;
  const { a, b, aKind, bKind, aNear, bNear } = linkPoints(e);
  const rigid = bool(e, 'rigid', false);
  // 绳只能拉不能推：松弛时张力恒为 0，画成绷紧直线会让学生以为绳在推物体
  const slack = state.frame?.links[e.id]?.slack ?? 0;
  const loose = !rigid && slack > 0.02;
  const X1 = sx(a.x);
  const Y1 = sy(a.y);
  const X2 = sx(b.x);
  const Y2 = sy(b.y);

  ctx.save();
  ctx.globalAlpha = loose ? 0.4 : 1;
  ctx.strokeStyle = e.style.stroke;
  ctx.lineWidth = loose ? 1.2 : 1.6;
  ctx.setLineDash(rigid ? [] : loose ? [3, 6] : [7, 4]);
  ctx.beginPath();
  ctx.moveTo(X1, Y1);
  ctx.lineTo(X2, Y2);
  ctx.stroke();
  ctx.setLineDash([]);
  if (loose) {
    ctx.globalAlpha = 1;
    ctx.font = `${fpx(10)}px -apple-system, "PingFang SC", sans-serif`;
    ctx.fillStyle = '#A9A69E';
    ctx.textAlign = 'center';
    const label = `松弛 ${slack.toFixed(2)} m`;
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(255,255,255,0.95)';
    ctx.strokeText(label, (X1 + X2) / 2, (Y1 + Y2) / 2 - 5);
    ctx.fillText(label, (X1 + X2) / 2, (Y1 + Y2) / 2 - 5);
  }
  ctx.restore();

  drawLinkEnd(a, aKind, e.style.stroke, aNear, hasExplicitEnds(e) && !endBodyId(e, 'a'));
  drawLinkEnd(b, bKind, e.style.stroke, bNear, hasExplicitEnds(e) && !endBodyId(e, 'b'));
}

function drawBelt(e: Entity) {
  if (!ctx) return;
  const len = num(e, 'length', 4);
  const speed = num(e, 'speed', 2);
  const x1 = e.x;
  const x2 = e.x + len;
  const y = e.y;

  ctx.fillStyle = e.style.fill;
  ctx.strokeStyle = e.style.stroke;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.rect(sx(x1), sy(y), (x2 - x1) * cam.scale, Math.max(4, 0.2 * cam.scale));
  ctx.fill();
  ctx.stroke();

  // 顶面同样交给 drawTracks，保持与物理碰撞面一致
  const dir = speed >= 0 ? 1 : -1;
  ctx.strokeStyle = '#8A877E';
  ctx.lineWidth = 1.4;
  ctx.lineJoin = 'round';
  for (let x = x1 + 0.5; x < x2 - 0.3; x += 0.85) {
    const X = sx(x);
    const Y = sy(y) + 8;
    ctx.beginPath();
    ctx.moveTo(X - 3 * dir, Y - 3.5);
    ctx.lineTo(X + 2.5 * dir, Y);
    ctx.lineTo(X - 3 * dir, Y + 3.5);
    ctx.stroke();
  }

  ctx.fillStyle = '#94918A';
  ctx.font = `${fpx(11)}px sans-serif`;
  ctx.fillText(`${speed.toFixed(1)} m/s`, sx(x1) + 4, sy(y) - 6);
}

function drawBlock(e: Entity) {
  if (!ctx) return;
  const s = currentPos(e);
  const w = num(e, 'width', 0.45);
  const h = num(e, 'height', 0.32);
  // 碰撞体就是与画面一致的矩形，姿态直接用刚体角度：
  // 质点模型下角阻尼会把滑块压平并随轨道转向，真实刚体模式则是它自己的转动。
  ctx.save();
  ctx.translate(sx(s.x), sy(s.y));
  ctx.rotate(-s.angle);
  ctx.fillStyle = e.style.fill;
  ctx.strokeStyle = e.style.stroke;
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.rect((-w / 2) * cam.scale, (-h / 2) * cam.scale, w * cam.scale, h * cam.scale);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawWall(e: Entity) {
  if (!ctx) return;
  const t = num(e, 'thickness', 0.3);
  const h = num(e, 'height', 1.4);
  ctx.save();
  ctx.translate(sx(e.x), sy(e.y));
  ctx.rotate((-e.rotation * Math.PI) / 180);
  ctx.fillStyle = e.style.fill;
  ctx.strokeStyle = e.style.stroke;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.rect((-t / 2) * cam.scale, (-h / 2) * cam.scale, t * cam.scale, h * cam.scale);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawBall(e: Entity) {
  if (!ctx) return;
  const s = currentPos(e);
  const r = num(e, 'radius', 0.16);
  ctx.beginPath();
  ctx.arc(sx(s.x), sy(s.y), r * cam.scale, 0, Math.PI * 2);
  ctx.fillStyle = e.style.fill;
  ctx.fill();
  ctx.strokeStyle = e.style.stroke;
  ctx.lineWidth = 1.4;
  ctx.stroke();
  ctx.fillStyle = e.style.stroke;
  ctx.beginPath();
  ctx.arc(sx(s.x), sy(s.y), 2, 0, Math.PI * 2);
  ctx.fill();
}

/** 弹性缓冲垫：挡板外形 + 面向物体的弹簧纹 + 恢复系数标注 */
function drawBumper(e: Entity) {
  if (!ctx) return;
  const t = num(e, 'thickness', 0.24);
  const h = num(e, 'height', 1.4);
  const X = sx(e.x - t / 2);
  const Y = sy(e.y + h / 2);
  const W = Math.max(3, t * cam.scale);
  const H = h * cam.scale;

  ctx.fillStyle = e.style.fill;
  ctx.strokeStyle = e.style.stroke;
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.rect(X, Y, W, H);
  ctx.fill();
  ctx.stroke();

  // 弹簧纹：一段段折线，视觉上表明"这里会回弹"
  const seg = Math.max(3, Math.round(h / 0.22));
  ctx.strokeStyle = e.style.stroke;
  ctx.lineWidth = 1.2;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (let i = 0; i <= seg; i += 1) {
    const py = Y + (H * i) / seg;
    const px = X + (i % 2 === 0 ? W * 0.22 : W * 0.78);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.stroke();

  const eNow = num(e, 'restitution', 0.8);
  ctx.fillStyle = '#1D9E75';
  ctx.font = `${fpx(11)}px sans-serif`;
  ctx.fillText(`e=${eNow.toFixed(2)}`, X + W + 6, Y + 12);
}

/** 单摆：悬点 + 摆线 + 摆球（摆球位置来自物理状态，暂停/播放都一致） */
function drawPendulum(e: Entity) {
  if (!ctx) return;
  const { pivot, bob, radius } = pendulumEnds(e);
  const st = state.states[pendulumBobId(e)];
  const bx = st ? st.x : bob.x;
  const by = st ? st.y : bob.y;

  ctx.strokeStyle = '#8A877E';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(sx(pivot.x), sy(pivot.y));
  ctx.lineTo(sx(bx), sy(by));
  ctx.stroke();

  // 悬点：实心小圆 + 外环，和"固定在该点"的连接件端点视觉一致
  ctx.beginPath();
  ctx.arc(sx(pivot.x), sy(pivot.y), 3.5, 0, Math.PI * 2);
  ctx.fillStyle = '#5F5E5A';
  ctx.fill();
  ctx.beginPath();
  ctx.arc(sx(pivot.x), sy(pivot.y), 6, 0, Math.PI * 2);
  ctx.strokeStyle = '#8A877E';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(sx(bx), sy(by), radius * cam.scale, 0, Math.PI * 2);
  ctx.fillStyle = '#E1F5EE';
  ctx.fill();
  ctx.strokeStyle = '#1D9E75';
  ctx.lineWidth = 1.4;
  ctx.stroke();

  ctx.fillStyle = '#94918A';
  ctx.font = `${fpx(11)}px sans-serif`;
  ctx.fillText(`L=${num(e, 'length', 1.2).toFixed(2)}m`, sx(pivot.x) + 8, sy(pivot.y) - 8);
}

/**
 * 电磁场区域：虚线框 + 电场箭头（沿 E 方向）+ 磁场符号（⊙ 向外 / ⊗ 向里）。
 * 场区只对带电体施力，画成"半透明区域"而不是实体，避免看起来像障碍物。
 */
function drawEField(e: Entity) {
  if (!ctx) return;
  const w = num(e, 'width', 6);
  const h = num(e, 'height', 4);
  const X = sx(e.x - w / 2);
  const Y = sy(e.y + h / 2);
  const W = w * cam.scale;
  const H = h * cam.scale;

  ctx.fillStyle = e.style.fill;
  ctx.fillRect(X, Y, W, H);
  ctx.setLineDash([5, 4]);
  ctx.strokeStyle = e.style.stroke;
  ctx.lineWidth = 1.2;
  ctx.strokeRect(X, Y, W, H);
  ctx.setLineDash([]);

  const E = num(e, 'E', 0);
  if (E > 0) {
    const dir = (num(e, 'edir', 90) * Math.PI) / 180;
    const ux = Math.cos(dir);
    const uy = Math.sin(dir);
    const gap = 1.1;
    const len = 0.34;
    const color = 'rgba(8,145,178,0.65)';
    for (let gx = -w / 2 + gap / 2; gx < w / 2; gx += gap) {
      for (let gy = -h / 2 + gap / 2; gy < h / 2; gy += gap) {
        const cx = e.x + gx;
        const cy = e.y + gy;
        drawArrow(
          sx(cx - (ux * len) / 2),
          sy(cy - (uy * len) / 2),
          sx(cx + (ux * len) / 2),
          sy(cy + (uy * len) / 2),
          color
        );
      }
    }
  }

  const B = num(e, 'B', 0);
  if (B !== 0) {
    const gap = 1.4;
    ctx.strokeStyle = 'rgba(8,145,178,0.55)';
    ctx.lineWidth = 1;
    for (let gx = -w / 2 + gap / 2; gx < w / 2; gx += gap) {
      for (let gy = -h / 2 + gap / 2; gy < h / 2; gy += gap) {
        const px = sx(e.x + gx);
        const py = sy(e.y + gy);
        ctx.beginPath();
        ctx.arc(px, py, 3, 0, Math.PI * 2);
        ctx.stroke();
        if (B > 0) {
          ctx.beginPath();
          ctx.arc(px, py, 1, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(8,145,178,0.55)';
          ctx.fill();
        } else {
          ctx.beginPath();
          ctx.moveTo(px - 2.1, py - 2.1);
          ctx.lineTo(px + 2.1, py + 2.1);
          ctx.moveTo(px + 2.1, py - 2.1);
          ctx.lineTo(px - 2.1, py + 2.1);
          ctx.stroke();
        }
      }
    }
  }

  ctx.fillStyle = '#0891B2';
  ctx.font = `${fpx(11)}px sans-serif`;
  const bits: string[] = [];
  if (E > 0) bits.push(`E=${E.toFixed(0)} N/C`);
  if (B !== 0) bits.push(`B=${B.toFixed(2)} T ${B > 0 ? '⊙' : '⊗'}`);
  if (bits.length) ctx.fillText(bits.join('  '), X + 4, Y + 13);
}

function drawVectors(e: Entity) {
  if (!ctx || !state.showVectors) return;
  if (e.type !== 'block' && e.type !== 'ball') return;
  const s = live(e.id);
  if (!s) return;
  const v = Math.hypot(s.vx, s.vy);
  if (v < 0.05) return;
  // 终点不再用 sx(x + v·Δt) 求，那会把 cam.scale 乘进箭头长度。
  // 方向取单位矢量、长度按屏幕像素定，缩放画布时箭头长度保持不变。
  const x1 = sx(s.x);
  const y1 = sy(s.y);
  const d = screenArrowDelta({ x: s.vx / v, y: s.vy / v }, velocityArrowPixels(v));
  drawArrow(x1, y1, x1 + d.x, y1 + d.y, '#D85A30');
}

function drawTrail() {
  if (!ctx || !state.showTrail || state.trail.length < 2) return;
  ctx.strokeStyle = 'rgba(29,158,117,0.6)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  state.trail.forEach((p, i) => {
    if (i === 0) ctx!.moveTo(sx(p.x), sy(p.y));
    else ctx!.lineTo(sx(p.x), sy(p.y));
  });
  ctx.stroke();
}

function drawSelection() {
  if (!ctx || !state.selectedId) return;
  const e = state.scene.entities.find((x) => x.id === state.selectedId);
  if (!e || e.hidden) return;

  if (e.type === 'track' && e.points) {
    for (let i = 0; i < e.points.length; i += 1) {
      const p = e.points[i];
      const X = sx(p.x);
      const Y = sy(p.y);
      const active = state.selectedVertex === i;
      ctx.beginPath();
      ctx.rect(X - (active ? 5 : 4), Y - (active ? 5 : 4), active ? 10 : 8, active ? 10 : 8);
      ctx.fillStyle = active ? '#185FA5' : '#ffffff';
      ctx.strokeStyle = '#185FA5';
      ctx.lineWidth = active ? 2 : 1.2;
      ctx.fill();
      ctx.stroke();
    }
    return;
  }

  if (e.type === 'incline') {
    // 下端点把手：拖动即可改倾角
    const { b } = inclineEnds(e);
    const X = sx(b.x);
    const Y = sy(b.y);
    const active = state.selectedVertex === 1;
    ctx.beginPath();
    ctx.rect(X - (active ? 5 : 4), Y - (active ? 5 : 4), active ? 10 : 8, active ? 10 : 8);
    ctx.fillStyle = active ? '#185FA5' : '#ffffff';
    ctx.strokeStyle = '#185FA5';
    ctx.lineWidth = active ? 2 : 1.2;
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#94918A';
    ctx.font = `${fpx(11)}px sans-serif`;
    ctx.fillText('拖动改倾角', X + 8, Y + 16);
    return;
  }

  if (e.type === 'spring' || e.type === 'rope') {
    // 两端都可拖：把手画在端点上，标签区分 A / B（检视态不可编辑，就不画可拖把手）
    if (hasSimulation()) return;
    const { a, b } = linkPoints(e);
    for (const [p, label] of [[a, 'A'], [b, 'B']] as const) {
      const X = sx(p.x);
      const Y = sy(p.y);
      ctx.beginPath();
      ctx.arc(X, Y, 6.5, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = '#185FA5';
      ctx.lineWidth = 1.5;
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#185FA5';
      ctx.font = `${fpx(10)}px sans-serif`;
      ctx.fillText(label, X + 9, Y - 9);
    }
    return;
  }

  let b = entityBounds(e);
  if (e.type === 'pendulum') {
    // 摆球在帧里的 id 是 `${id}#bob`：选择框必须跟着当前摆角走，而不是初始位置
    const { pivot, bob: rest, radius } = pendulumEnds(e);
    const st = state.states[pendulumBobId(e)];
    const bob = st ? { x: st.x, y: st.y } : rest;
    b = {
      minX: Math.min(pivot.x, bob.x - radius),
      minY: Math.min(pivot.y, bob.y - radius),
      maxX: Math.max(pivot.x, bob.x + radius),
      maxY: Math.max(pivot.y, bob.y + radius),
    };
  } else if (e.type === 'block' || e.type === 'ball') {
    const s = currentPos(e);
    const w = e.type === 'ball' ? num(e, 'radius', 0.16) * 2 : num(e, 'width', 0.45);
    const h = e.type === 'ball' ? num(e, 'radius', 0.16) * 2 : num(e, 'height', 0.32);
    b = { minX: s.x - w / 2, maxX: s.x + w / 2, minY: s.y - h / 2, maxY: s.y + h / 2 };
  }
  const pad = 8;
  ctx.setLineDash([4, 3]);
  ctx.strokeStyle = '#185FA5';
  ctx.lineWidth = 1;
  ctx.strokeRect(
    sx(b.minX) - pad,
    sy(b.maxY) - pad,
    (b.maxX - b.minX) * cam.scale + pad * 2,
    (b.maxY - b.minY) * cam.scale + pad * 2
  );
  ctx.setLineDash([]);
}

/** 碰撞特效：扩散圆环 + 放射线 + 碰撞前后速度读数（0.5 s 渐隐） */
interface ImpactPulse {
  x: number;
  y: number;
  t0: number;
  strength: number;
  text: string;
  dir: Vec2Model;
}
const impactPulses = new Map<string, ImpactPulse>();
const bodyFlashes = new Map<string, number>();
const IMPACT_DURATION = 0.5;
const FLASH_DURATION = 0.2;

/**
 * 特效是按 performance.now() 渐隐的动画，不是状态变化。
 * 脏渲染下如果只看版本号，暂停时一次碰撞只会画出第一帧就「跳着消失」，
 * 所以有存活特效时必须继续按帧重绘。
 */
function hasLiveEffects(): boolean {
  if (!state.showImpacts) return false;
  if (!impactPulses.size && !bodyFlashes.size) return false;
  const now = performance.now();
  for (const p of impactPulses.values()) {
    if ((now - p.t0) / 1000 <= IMPACT_DURATION) return true;
  }
  for (const t0 of bodyFlashes.values()) {
    if ((now - t0) / 1000 <= FLASH_DURATION) return true;
  }
  return false;
}

function drawImpacts() {
  if (!ctx || !state.showImpacts) return;
  const now = performance.now();
  for (const ev of state.frame?.impacts ?? []) {
    if (impactPulses.has(ev.key)) continue;
    const dv = Math.abs(ev.speedAfter - ev.speedBefore);
    impactPulses.set(ev.key, {
      x: ev.point.x,
      y: ev.point.y,
      t0: now,
      strength: Math.min(1, dv / 5),
      text: `碰撞 ${ev.speedBefore.toFixed(1)} → ${ev.speedAfter.toFixed(1)} m/s`,
      dir: { x: ev.normal.x, y: ev.normal.y },
    });
    bodyFlashes.set(ev.bodyId, now);
    if (impactPulses.size > 24) {
      const oldest = impactPulses.keys().next().value;
      if (oldest) impactPulses.delete(oldest);
    }
  }

  ctx.save();
  for (const [key, p] of impactPulses) {
    const age = (now - p.t0) / 1000;
    if (age > IMPACT_DURATION) {
      impactPulses.delete(key);
      continue;
    }
    const k = age / IMPACT_DURATION;
    const X = sx(p.x);
    const Y = sy(p.y);
    ctx.globalAlpha = 1 - k;
    ctx.strokeStyle = '#D85A30';
    ctx.lineWidth = 2.2 * (1 - k) + 0.8;
    ctx.beginPath();
    ctx.arc(X, Y, 5 + 22 * k * (0.45 + p.strength), 0, Math.PI * 2);
    ctx.stroke();
    if (p.strength > 0.22) {
      const len = 6 + 12 * k;
      const base = Math.atan2(-p.dir.y, p.dir.x);
      for (let i = 0; i < 6; i += 1) {
        const a = base + (i - 2.5) * 0.45;
        ctx.beginPath();
        ctx.moveTo(X + Math.cos(a) * 7, Y + Math.sin(a) * 7);
        ctx.lineTo(X + Math.cos(a) * (7 + len), Y + Math.sin(a) * (7 + len));
        ctx.stroke();
      }
    }
    ctx.globalAlpha = Math.max(0, 1 - k * 1.3);
    ctx.fillStyle = '#8A4A12';
    ctx.font = `${fpx(11)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText(p.text, X, Y - 16 - 10 * k);
  }
  ctx.restore();
}

/** 受撞物体的描边闪光：0.2 s 内在物体外接圆上画一圈渐隐高亮 */
function drawBodyFlashes() {
  if (!ctx || !state.showImpacts) return;
  const now = performance.now();
  for (const [id, t0] of bodyFlashes) {
    const age = (now - t0) / 1000;
    if (age > FLASH_DURATION) {
      bodyFlashes.delete(id);
      continue;
    }
    const b = state.frame?.bodies[id];
    const e = state.scene.entities.find((x) => x.id === id);
    if (!b || !e) continue;
    ctx.save();
    ctx.globalAlpha = 1 - age / FLASH_DURATION;
    ctx.strokeStyle = '#D85A30';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(sx(b.position.x), sy(b.position.y), halfHeightOf(e) * cam.scale + 7, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
}

function drawSnapHint() {
  if (!ctx || !state.snapHint) return;
  const h = state.snapHint;

  if (h.guideX !== null) {
    ctx.strokeStyle = 'rgba(24,95,165,0.55)';
    ctx.lineWidth = 1;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(sx(h.guideX), 0);
    ctx.lineTo(sx(h.guideX), cam.h);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  if (h.guideY !== null) {
    ctx.strokeStyle = 'rgba(24,95,165,0.55)';
    ctx.lineWidth = 1;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(0, sy(h.guideY));
    ctx.lineTo(cam.w, sy(h.guideY));
    ctx.stroke();
    ctx.setLineDash([]);
  }

  if (h.kind === 'align') return;

  const X = sx(h.x);
  const Y = sy(h.y);
  const color = h.kind === 'endpoint' ? '#D85A30' : h.kind === 'surface' ? '#1D9E75' : '#A9A69E';
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 1.5;

  if (h.kind === 'endpoint') {
    ctx.beginPath();
    ctx.arc(X, Y, 8, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(X - 12, Y);
    ctx.lineTo(X + 12, Y);
    ctx.moveTo(X, Y - 12);
    ctx.lineTo(X, Y + 12);
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.arc(X, Y, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(X, Y, 8, 0, Math.PI * 2);
    ctx.stroke();
  }
}

/**
 * 受力图的箭头：长度 = 力(N) × px/N，纯屏幕空间。
 * 起点由 sx/sy 决定（随缩放移动），长度由 screenArrowDelta 决定（不随缩放变化）；
 * 线宽、箭头、标注字号、坐标轴长度同样都是 CSS 像素常量。
 * 超出 MAX_ARROW_PX 时整体按比例缩短，各力之间的长度比不变。
 */
function fbdArrow(
  x1: number,
  y1: number,
  v: Vec2,
  color: string,
  scale: number,
  opts: { width?: number; dashed?: boolean; alpha?: number; label?: string; head?: number } = {}
): void {
  if (!ctx) return;
  const d = screenArrowDelta(v, scale);
  const { x: dx, y: dy } = d;
  const len = Math.hypot(dx, dy);
  if (len < 2) return;
  const x2 = x1 + dx;
  const y2 = y1 + dy;
  ctx.save();
  ctx.globalAlpha = opts.alpha ?? 1;
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = opts.width ?? 2;
  ctx.lineCap = 'round';
  if (opts.dashed) ctx.setLineDash([5, 4]);
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  ctx.setLineDash([]);
  const a = Math.atan2(y2 - y1, x2 - x1);
  const head = opts.head ?? Math.min(11, Math.max(7, len * 0.22));
  ctx.beginPath();
  ctx.moveTo(x2, y2);
  ctx.lineTo(x2 - head * Math.cos(a - 0.38), y2 - head * Math.sin(a - 0.38));
  ctx.lineTo(x2 - head * Math.cos(a + 0.38), y2 - head * Math.sin(a + 0.38));
  ctx.closePath();
  ctx.fill();

  if (opts.label) {
    ctx.font = `600 ${fpx(11)}px -apple-system, "PingFang SC", sans-serif`;
    ctx.textAlign = dx >= 0 ? 'left' : 'right';
    const tx = x2 + (dx >= 0 ? 6 : -6);
    const ty = y2 + (dy >= 0 ? 12 : -6);
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(255,255,255,0.95)';
    ctx.strokeText(opts.label, tx, ty);
    ctx.fillText(opts.label, tx, ty);
  }
  ctx.restore();
}

/** 切向 / 法向（或径向 / 切向）坐标轴，独立于世界网格 */
function fbdAxes(cx: number, cy: number, frame: CoordFrame): void {
  const axes: { e: Vec2; label: string; color: string }[] = [
    { e: frame.e1, label: frame.e1Symbol, color: '#8A877E' },
    { e: frame.e2, label: frame.e2Symbol, color: '#A9A69E' },
  ];
  for (const ax of axes) {
    fbdArrow(cx, cy, ax.e, ax.color, 42, {
      width: 1.2,
      dashed: true,
      alpha: 0.75,
      head: 6,
      label: ax.label,
    });
  }
}

/** 力的分解辅助线：v₁、v₂ 与合力构成平行四边形 */
function fbdParallelogram(cx: number, cy: number, full: Vec2, d: { v1: Vec2; v2: Vec2 }, scale: number): void {
  if (!ctx) return;
  const px = (v: Vec2) => {
    const delta = screenArrowDelta(v, scale);
    return { x: cx + delta.x, y: cy + delta.y };
  };
  const tip = px(full);
  const p1 = px(d.v1);
  const p2 = px(d.v2);
  ctx.save();
  ctx.strokeStyle = 'rgba(44,44,42,0.45)';
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(p1.x, p1.y);
  ctx.lineTo(tip.x, tip.y);
  ctx.moveTo(p2.x, p2.y);
  ctx.lineTo(tip.x, tip.y);
  ctx.stroke();
  ctx.restore();
}

/**
 * 画布受力可视化：全部数据来自 state.frame.bodies[id]，与物体位置同源。
 * 视图 A 真实受力 / 视图 B 力的分解 / 视图 C 合力分析。
 * 绝不画「向心力」——那是径向合力的效果，不是独立的一种力。
 */
function drawFBD(): void {
  if (!ctx || !state.fbd.enabled) return;
  const id = state.selectedId;
  const body = id ? state.frame?.bodies[id] ?? null : null;
  if (!body) return;

  const fbd = state.fbd;
  const coord = resolveFrame(body, fbd.coord);
  const scale = effectiveScale(state.frame, id, fbd.autoScale, fbd.vectorScale);
  const cx = sx(body.position.x);
  const cy = sy(body.position.y);

  // 质点受力图的公共起点（所有力都从质心画出）
  ctx.save();
  ctx.fillStyle = '#fff';
  ctx.strokeStyle = '#185FA5';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.arc(cx, cy, 3.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();

  if (fbd.showAxes) fbdAxes(cx, cy, coord);

  const labelOf = (f: AppliedForce): string => {
    if (!fbd.showLabels) return '';
    if (!fbd.showValues) return f.symbol;
    const ang = f.angle === null ? '' : ` ${f.angle.toFixed(0)}°`;
    return `${f.symbol} ${f.magnitude.toFixed(1)}N${ang}`;
  };
  const drawForce = (f: AppliedForce, alpha = 1, dashed = false, width = 2): void =>
    fbdArrow(cx, cy, f.vector, FORCE_META[f.type].color, scale, {
      alpha,
      dashed,
      width,
      label: alpha < 0.5 ? '' : labelOf(f),
    });

  const selected = body.forces.find((f) => f.id === fbd.selectedForceId) ?? body.forces[0] ?? null;
  const netLabel = () => {
    if (!fbd.showLabels) return '';
    if (!fbd.showValues) return 'ΣF';
    const a = Math.atan2(body.netForce.y, body.netForce.x);
    let deg = (a * 180) / Math.PI;
    if (deg < 0) deg += 360;
    return `ΣF ${body.netMagnitude.toFixed(1)}N ${body.netMagnitude > 1e-6 ? `${deg.toFixed(0)}°` : ''}`;
  };

  if (fbd.view === 'actual') {
    if (fbd.showAllForces) for (const f of body.forces) drawForce(f);
  } else if (fbd.view === 'decompose') {
    if (fbd.showAllForces) {
      for (const f of body.forces) if (f !== selected) drawForce(f, 0.25, true, 1.2);
    }
    if (selected) {
      drawForce(selected, 0.6, true, 1.6);
      if (fbd.showComponents) {
        const d = decompose(selected.vector, coord);
        fbdParallelogram(cx, cy, selected.vector, d, scale);
        fbdArrow(cx, cy, d.v1, '#0F766E', scale, {
          width: 2.2,
          label: fbd.showLabels ? `${selected.symbol}${coord.e1Symbol} ${fbd.showValues ? `${Math.abs(d.c1).toFixed(1)}N` : ''}` : '',
        });
        fbdArrow(cx, cy, d.v2, '#7C3AED', scale, {
          width: 2.2,
          label: fbd.showLabels ? `${selected.symbol}${coord.e2Symbol} ${fbd.showValues ? `${Math.abs(d.c2).toFixed(1)}N` : ''}` : '',
        });
      }
    }
  } else {
    if (fbd.showAllForces) for (const f of body.forces) drawForce(f, 0.22, true, 1.2);
    if (fbd.showComponents && coord.kind !== 'world') {
      const d = decompose(body.netForce, coord);
      fbdParallelogram(cx, cy, body.netForce, d, scale);
      fbdArrow(cx, cy, d.v1, '#0F766E', scale, { width: 1.8, dashed: true, alpha: 0.75 });
      fbdArrow(cx, cy, d.v2, '#7C3AED', scale, { width: 1.8, dashed: true, alpha: 0.75 });
    }
    fbdArrow(cx, cy, body.netForce, '#1F2937', scale, { width: 3.2, label: netLabel() });
    // a = ΣF/m：用独立的加速度比例画，避免与力箭头长度混淆；碰撞瞬间也不会冲出画布
    const a = body.theoreticalAcceleration;
    const accScale = Math.min(8, 90 / Math.max(1, vlen(a)));
    fbdArrow(cx, cy, a, '#1D9E75', accScale, {
      width: 2,
      dashed: true,
      alpha: 0.9,
      label: fbd.showLabels ? (fbd.showValues ? `a ${vlen(a).toFixed(1)}m/s²` : 'a') : '',
    });
  }

  if (fbd.showNet && fbd.view !== 'net') {
    fbdArrow(cx, cy, body.netForce, '#1F2937', scale, { width: 2.6, alpha: 0.9, label: netLabel() });
  }

  // 合力公式注记
  if (fbd.view === 'net' && fbd.showLabels && fbd.showValues && ctx) {
    ctx.save();
    ctx.font = `${fpx(11)}px -apple-system, "PingFang SC", sans-serif`;
    ctx.fillStyle = '#2c2c2a';
    ctx.textAlign = 'left';
    const text = `ΣF = ΣFᵢ = ${body.netMagnitude.toFixed(2)} N　a = ΣF/m = ${vlen(body.theoreticalAcceleration).toFixed(2)} m/s²`;
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(255,255,255,0.95)';
    ctx.strokeText(text, cx + 10, cy - 58);
    ctx.fillText(text, cx + 10, cy - 58);
    ctx.restore();
  }
}

/** 空画布引导：告诉用户两条上手路径（拖组件 / 开课本模板），并提示快捷键帮助 */
function drawEmptyHint() {
  if (!ctx) return;
  const cx = cam.w / 2;
  const cy = cam.h / 2;
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  ctx.fillStyle = '#5F5E5A';
  ctx.font = `600 ${fpx(15)}px sans-serif`;
  ctx.fillText('画布是空的，从这里开始', cx, cy - 46);

  ctx.fillStyle = '#8A877F';
  ctx.font = `${fpx(12)}px sans-serif`;
  ctx.fillText('① 从左侧组件库把组件拖进来，搭出你的实验', cx, cy - 14);
  ctx.fillText('② 或点顶部「新建」，选一道课本例题模板，一键还原题目场景', cx, cy + 8);

  ctx.fillStyle = '#185FA5';
  ctx.font = `${fpx(12)}px sans-serif`;
  ctx.fillText('按 ? 查看全部快捷键', cx, cy + 44);
  ctx.restore();
}

/** 多选时除主选中外的其它实体：画一圈浅色虚线框，让"这一组"看得见 */
function drawMultiSelection() {
  if (!ctx || state.selectedIds.length < 2) return;
  ctx.save();
  ctx.setLineDash([4, 3]);
  ctx.strokeStyle = 'rgba(24,95,165,0.5)';
  ctx.lineWidth = 1.2;
  for (const id of state.selectedIds) {
    if (id === state.selectedId) continue;
    const e = state.scene.entities.find((x) => x.id === id);
    if (!e || e.hidden) continue;
    const b = entityBounds(e);
    // 只用 sx/sy 换算（与箭头绘制同口径）：缩放只改起点，不在这里二次乘 scale
    ctx.strokeRect(sx(b.minX), sy(b.maxY), sx(b.maxX) - sx(b.minX), sy(b.minY) - sy(b.maxY));
  }
  ctx.restore();
}

/** 框选橡皮筋：屏幕坐标直接画，不参与世界变换 */
function drawMarquee() {
  if (!ctx || !marquee) return;
  const x = Math.min(marquee.x0, marquee.x1);
  const y = Math.min(marquee.y0, marquee.y1);
  const w = Math.abs(marquee.x1 - marquee.x0);
  const h = Math.abs(marquee.y1 - marquee.y0);
  ctx.save();
  ctx.fillStyle = 'rgba(24,95,165,0.08)';
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = 'rgba(24,95,165,0.7)';
  ctx.lineWidth = 1;
  ctx.setLineDash([5, 3]);
  ctx.strokeRect(x, y, w, h);
  ctx.restore();
}

/** 标尺 / 量角器：一条带端点的线段 + 长度与倾角读数 */
function drawMeasure() {
  if (!ctx || !state.measure) return;
  const { a, b } = state.measure;
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const ang = degrees(Math.atan2(b.y - a.y, b.x - a.x));
  ctx.save();
  ctx.strokeStyle = '#B45309';
  ctx.lineWidth = 1.6;
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.moveTo(sx(a.x), sy(a.y));
  ctx.lineTo(sx(b.x), sy(b.y));
  ctx.stroke();
  ctx.fillStyle = '#B45309';
  for (const q of [a, b]) {
    ctx.beginPath();
    ctx.arc(sx(q.x), sy(q.y), 3, 0, Math.PI * 2);
    ctx.fill();
  }
  const midX = (sx(a.x) + sx(b.x)) / 2;
  const midY = (sy(a.y) + sy(b.y)) / 2;
  const text = `${len.toFixed(2)} m · ${ang.toFixed(1)}°`;
  ctx.font = `${fpx(11)}px sans-serif`;
  ctx.textAlign = 'center';
  const w = ctx.measureText(text).width + 10;
  ctx.fillStyle = 'rgba(255,255,255,0.94)';
  ctx.fillRect(midX - w / 2, midY - 23, w, 17);
  ctx.strokeStyle = 'rgba(180,83,9,0.35)';
  ctx.lineWidth = 1;
  ctx.strokeRect(midX - w / 2, midY - 23, w, 17);
  ctx.fillStyle = '#B45309';
  ctx.fillText(text, midX, midY - 11);
  ctx.restore();
}

function draw(opts: StageRenderOptions = {}) {
  const canvas = canvasRef.value;
  if (!canvas) return;
  if (!ctx) ctx = canvas.getContext('2d');
  if (!ctx) return;
  const dpr = window.devicePixelRatio || 1;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cam.w, cam.h);
  if (!opts.transparent) {
    ctx.fillStyle = '#FCFBF8';
    ctx.fillRect(0, 0, cam.w, cam.h);
  }

  if (!opts.clean) drawGrid();

  if (!opts.clean && state.scene.entities.length === 0) drawEmptyHint();

  for (const e of state.scene.entities) {
    if (e.hidden) continue;
    if (e.type === 'efield') drawEField(e);
    else if (e.type === 'pulley') drawPulley(e);
    else if (e.type === 'ground') drawGround(e);
    else if (e.type === 'incline') drawIncline(e);
    else if (e.type === 'belt') drawBelt(e);
  }

  drawTracks();

  for (const e of state.scene.entities) {
    if (e.hidden) continue;
    if (e.type === 'ring') drawRing(e);
    else if (e.type === 'arc') drawArc(e);
    else if (e.type === 'wedge') drawWedge(e);
    else if (e.type === 'block') drawBlock(e);
    else if (e.type === 'ball') drawBall(e);
    else if (e.type === 'wall') drawWall(e);
    else if (e.type === 'bumper') drawBumper(e);
  }

  for (const e of state.scene.entities) {
    if (e.hidden) continue;
    if (e.type === 'spring') drawSpring(e);
    else if (e.type === 'rope') drawRope(e);
    else if (e.type === 'pendulum') drawPendulum(e);
  }

  // 坐标系图层：在物理对象之上、矢量与受力箭头之下（标注不参与碰撞）
  const coordCtx = { ctx, sx, sy, scale: cam.scale, width: cam.w, height: cam.h };
  drawCoordinateSystems(coordCtx, coordinateSystems().map(liveCoord), state.selectedCoordId);
  if (state.coordDraft) drawCoordDraft(coordCtx, state.coordDraft);

  drawTrail();
  if (!state.fbd.enabled) for (const e of state.scene.entities) if (!e.hidden) drawVectors(e);
  if (!opts.clean) {
    drawMultiSelection();
    drawSelection();
    drawMarquee();
  }
  drawMeasure();
  drawFBD();
  drawImpacts();
  drawBodyFlashes();
  if (!opts.clean) drawSnapHint();

  if (opts.clean) return;

  ctx.save();
  if (state.coordTool || state.coordDraft) {
    // 顶栏状态文字在窄屏会被 CSS 隐藏，工具提示必须画在画布上
    ctx.fillStyle = '#185FA5';
    ctx.font = `${fpx(12)}px sans-serif`;
    ctx.fillText('坐标系工具 · 单击定原点，拖动定 X 轴方向 · Shift 吸附 15° · Esc 取消', 12, cam.h - 28);
    ctx.fillStyle = '#5F5E5A';
    ctx.font = `${fpx(11)}px sans-serif`;
    ctx.fillText(
      state.coordDraft
        ? `原点已定 · 当前 X 轴 ${degrees(state.coordDraft.rotation).toFixed(1)}° · 松开确认`
        : '等待单击确定原点',
      12,
      cam.h - 10
    );
  } else {
    ctx.fillStyle = '#A9A69E';
    ctx.font = `${fpx(11)}px sans-serif`;
    const tip = state.smooth ? '连接处：平滑过渡' : '连接处：保留折角';
    const mode = hasSimulation()
      ? '仿真已冻结 · 点击物体进行受力分析 · 重置后可编辑组件'
      : `滚轮缩放 · Alt/中键拖拽平移 · ${tip}`;
    ctx.fillText(mode, 12, cam.h - 10);
  }
  if (state.fbd.enabled) {
    ctx.fillStyle = '#185FA5';
    ctx.fillText('受力分析模式', 12, 18);
  }
  ctx.restore();
}

function onWheel(ev: WheelEvent) {
  ev.preventDefault();
  // 演示模式锁定镜头：批注使用屏幕坐标，缩放会让笔迹与物体错位
  if ((state.presentation.active && state.presentation.locked) || isPlayerMode) return;
  const el = canvasRef.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  const mx = ev.clientX - rect.left;
  const my = ev.clientY - rect.top;
  const wx = (mx - cam.ox) / cam.scale;
  const wy = (cam.oy - my) / cam.scale;

  // deltaMode: 0=像素、1=行、2=页。Firefox 默认按「行」给 deltaY，不归一会一格跳十几倍
  const unit = ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? cam.h : 1;
  const factor = Math.exp(-ev.deltaY * unit * 0.0015);
  const next = Math.min(4, Math.max(0.35, view.zoom * factor));
  // 已经顶到缩放上下限：用钳制后的值重算锚点会让光标位置一格格漂移
  if (next === view.zoom) return;
  view.zoom = next;
  cam.scale = base.scale * view.zoom;
  view.px = mx - wx * cam.scale - base.ox;
  view.py = my + wy * cam.scale - base.oy;
  applyView();
  markViewportDirty();
}

function halfHeightOf(e: Entity): number {
  if (e.type === 'block') return num(e, 'height', 0.32) / 2;
  if (e.type === 'ball') return num(e, 'radius', 0.16);
  if (e.type === 'wall') return num(e, 'height', 1.4) / 2;
  if (e.type === 'ring') return num(e, 'radius', 1.2);
  return 0;
}

/**
 * 脏渲染：只有在「版本号变了 / 画布尺寸变了 / 跨屏导致 DPR 变了」时才真正重画。
 * 暂停且无操作时不再以 60fps 全量重画网格、实体、坐标系与文字。
 * 500ms 的兜底心跳用于兜住可能漏标的写入（宁可多画一帧，也不要留下花屏）。
 */
let lastDrawnRev = -1;
let lastDrawnSize = '';
let lastDrawnAt = 0;

function loop() {
  const el = canvasRef.value;
  const dpr = window.devicePixelRatio || 1;
  if (el && dpr !== lastDpr) resize();

  const sizeKey = `${cam.w}x${cam.h}`;
  const rev = renderRevision();
  const now = Date.now();
  if (rev !== lastDrawnRev || sizeKey !== lastDrawnSize || now - lastDrawnAt > 500 || hasLiveEffects()) {
    draw();
    lastDrawnRev = rev;
    lastDrawnSize = sizeKey;
    lastDrawnAt = now;
  }
}

/** 弹簧/绳端点命中：返回被按住的端，未命中返回 null */
function hitLinkEnd(e: Entity, clientX: number, clientY: number): 'a' | 'b' | null {
  if (e.type !== 'spring' && e.type !== 'rope') return null;
  const el = canvasRef.value;
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  const mx = clientX - rect.left;
  const my = clientY - rect.top;
  const { a, b } = linkPoints(e);
  if (Math.hypot(mx - sx(a.x), my - sy(a.y)) <= 10) return 'a';
  if (Math.hypot(mx - sx(b.x), my - sy(b.y)) <= 10) return 'b';
  return null;
}

/** 端点落点附近的动态刚体（球/滑块）：吸附半径按屏幕像素计，与对象大小无关地好点 */
function nearestAttachableBody(selfId: string, p: Vec2Model, gapPx = 14): Entity | null {
  let best: { e: Entity; d: number } | null = null;
  const gap = gapPx / Math.max(1e-6, cam.scale);
  for (const e of state.scene.entities) {
    if (e.id === selfId) continue;
    if (e.type !== 'block' && e.type !== 'ball') continue;
    const st = state.states[e.id];
    const cx = st ? st.x : e.x;
    const cy = st ? st.y : e.y;
    const r =
      e.type === 'ball'
        ? num(e, 'radius', 0.16)
        : Math.hypot(num(e, 'width', 0.45) / 2, num(e, 'height', 0.32) / 2);
    const d = Math.hypot(p.x - cx, p.y - cy) - r;
    if (d <= gap && (!best || d < best.d)) best = { e, d };
  }
  return best?.e ?? null;
}

function hitHandle(e: Entity, clientX: number, clientY: number): number {  const el = canvasRef.value;
  if (!el) return -1;
  const rect = el.getBoundingClientRect();
  const mx = clientX - rect.left;
  const my = clientY - rect.top;

  // 斜面：下端点是可拖的把手，拖它改倾角与斜面长（顶端就是组件位置，拖动整体移动）
  if (e.type === 'incline') {
    const { b } = inclineEnds(e);
    if (Math.hypot(mx - sx(b.x), my - sy(b.y)) <= 10) return 1;
    return -1;
  }

  if (e.type !== 'track' || !e.points) return -1;
  for (let i = 0; i < e.points.length; i += 1) {
    const X = sx(e.points[i].x);
    const Y = sy(e.points[i].y);
    if (Math.hypot(mx - X, my - Y) <= 9) return i;
  }
  return -1;
}

/**
 * 坐标系命中。
 * axis 不再降级成 origin：轴很长，一旦等价于「拖动原点」，
 * 轴下方的物体就永远点不中，只能先 Esc 取消坐标选中。
 */
/**
 * 「随物体运动」坐标系的实时解析：原点取物体当前位置，X 轴沿「物体相对旋转中心」的径向
 * （圆周运动分析里就是课本的径向-切向分解）。
 *
 * 只影响绘制与命中，**不写回文档** —— 文档里保存的 origin 是旋转中心基准，
 * 一旦被逐帧覆盖，切回全局坐标系时就找不到原来的位置了。
 */
function liveCoord(cs: CoordinateSystem): CoordinateSystem {
  if (cs.type !== 'attached' || !cs.attachedBodyId) return cs;
  const body = state.states[cs.attachedBodyId] ?? state.states[`${cs.attachedBodyId}#bob`];
  if (!body) return cs;
  const radial = { x: body.x - cs.origin.x, y: body.y - cs.origin.y };
  const hasRadial = Math.hypot(radial.x, radial.y) > 0.05;
  return {
    ...cs,
    origin: { x: body.x, y: body.y },
    rotation: hasRadial ? normalizeRotation(Math.atan2(radial.y, radial.x)) : cs.rotation,
  };
}

function coordHitAt(p: Vec2Model): { cs: CoordinateSystem; handle: CoordHandleKind } | null {
  const list = coordinateSystems().map(liveCoord);
  const sel = list.find((c) => c.id === state.selectedCoordId);
  if (sel) {
    const h = hitCoordinate(sel, p, cam.scale);
    if (h && h !== 'axis') return { cs: sel, handle: h };
  }
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const cs = list[i];
    const h = hitCoordinate(cs, p, cam.scale);
    if (h) return { cs, handle: h };
  }
  return null;
}

/**
 * 进入编辑态。
 * 只在指针真正越过拖拽阈值后调用：单纯「点一下选中」不应该 destroy 掉冻结的解算结果
 * （接触状态、弹簧形变量、当前加速度全在引擎里，一销毁就只能退回初始数据）。
 */
function enterEditMode(): void {
  beginEdit();
  state.running = false;
  engine.destroy();
  state.states = {};
  lastSnap = null;
  bumpRender();
}

/** 双指开始：锚定中心点对应的世界坐标，缩放与平移用同一套变换 */
function startPinch(): void {
  const el = canvasRef.value;
  if (!el) return;
  const pts = [...pointers.values()];
  if (pts.length < 2) return;
  cancelDrag();
  panning = null;
  const rect = el.getBoundingClientRect();
  const mx = (pts[0].x + pts[1].x) / 2 - rect.left;
  const my = (pts[0].y + pts[1].y) / 2 - rect.top;
  const scale0 = base.scale * view.zoom;
  pinch = {
    dist: Math.max(1, Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y)),
    wx: (mx - (base.ox + view.px)) / scale0,
    wy: (base.oy + view.py - my) / scale0,
    zoom: view.zoom,
  };
  el.style.cursor = 'grabbing';
}

function updatePinch(): void {
  const el = canvasRef.value;
  if (!el || !pinch) return;
  const pts = [...pointers.values()];
  if (pts.length < 2) return;
  const rect = el.getBoundingClientRect();
  const mx = (pts[0].x + pts[1].x) / 2 - rect.left;
  const my = (pts[0].y + pts[1].y) / 2 - rect.top;
  const dist = Math.max(1, Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y));
  const zoom = Math.min(4, Math.max(0.35, pinch.zoom * (dist / pinch.dist)));
  view.zoom = zoom;
  const scale = base.scale * zoom;
  view.px = mx - pinch.wx * scale - base.ox;
  view.py = my + pinch.wy * scale - base.oy;
  applyView();
}

/** 回滚一次未完成的拖动：还原按下时的几何，且不产生撤销记录 */
function revertDrag(session: Drag): void {
  if (session.kind === 'body' || session.kind === 'vertex' || session.kind === 'link-end') {
    const entity = state.scene.entities.find((x) => x.id === session.id);
    if (entity) {
      entity.x = session.before.x;
      entity.y = session.before.y;
      if (session.before.points) entity.points = session.before.points.map((q) => ({ ...q }));
      entity.params = { ...session.before.params };
    }
    if (session.kind === 'body') {
      for (const g of session.group) {
        const other = state.scene.entities.find((x) => x.id === g.id);
        if (!other) continue;
        other.x = g.x;
        other.y = g.y;
        if (g.points) other.points = g.points.map((q) => ({ ...q }));
        other.params = { ...g.params };
      }
    }
    lastSnap = null;
    state.snapHint = null;
    endEdit();
    if (session.active) rebuild();
    return;
  }
  if (session.kind === 'coord') {
    const cs = coordinateSystems().find((c) => c.id === session.id);
    if (cs) {
      cs.origin = { ...session.before.origin };
      cs.rotation = session.before.rotation;
      cs.display.axisLength = session.before.axisLength;
    }
    endEdit();
    return;
  }
  cancelCoordDraft();
}

/** 中断当前拖动（系统手势 / 第二根手指按下 / 失去指针捕获） */
function cancelDrag(): void {
  const session = drag;
  if (!session) return;
  drag = null;
  revertDrag(session);
}

function beginPointer(ev: PointerEvent) {
  const el = canvasRef.value;
  if (!el) return;

  // 演示（锁定时）/ 只读播放器：只允许「点一下看受力」，不建立任何拖动会话
  if ((state.presentation.active && state.presentation.locked) || isPlayerMode) {
    if (ev.button !== 0) return;
    const rect = el.getBoundingClientRect();
    const p = toWorld(ev.clientX - rect.left, ev.clientY - rect.top);
    const hit = pick(p, HIT_PX, cam.scale);
    if (hasSimulation()) inspectEntity(hit?.id ?? null);
    else select(hit?.id ?? null);
    return;
  }

  pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });

  // 第二根手指：放弃单指会话，改做双指缩放 + 平移
  if (pointers.size >= 2) {
    startPinch();
    el.setPointerCapture(ev.pointerId);
    return;
  }
  if (pinch) return;
  // 右键留给浏览器菜单（模板已 preventDefault），不能顺手开始拖动
  if (ev.button === 2) return;

  const rect = el.getBoundingClientRect();

  if (ev.button === 1 || ev.altKey) {
    panning = { pointerId: ev.pointerId, x: ev.clientX, y: ev.clientY, px: view.px, py: view.py };
    el.setPointerCapture(ev.pointerId);
    el.style.cursor = 'grabbing';
    return;
  }
  if (ev.button !== 0) return;

  const p = toWorld(ev.clientX - rect.left, ev.clientY - rect.top);

  // 标尺 / 量角器：拖出一条线段，实时显示长度与倾角（纯叠加，不影响物理）
  if (state.measureTool) {
    measureDrag = { pointerId: ev.pointerId, a: { ...p } };
    state.measure = { a: { ...p }, b: { ...p } };
    el.setPointerCapture(ev.pointerId);
    el.style.cursor = 'crosshair';
    bumpRender();
    return;
  }

  // 坐标系工具：按下定原点，拖动定 X 轴正方向，松开确认
  if (state.coordTool) {
    beginCoordDraft(p);
    drag = { kind: 'coord-draft', pointerId: ev.pointerId };
    el.setPointerCapture(ev.pointerId);
    el.style.cursor = 'crosshair';
    return;
  }

  const ch = coordHitAt(p);
  const hit = pick(p, HIT_PX, cam.scale);

  // 手柄优先；轴只有在其下方没有物体时才抢点击（否则轴会挡住整片区域的物体）
  if (ch && (ch.handle !== 'axis' || !hit)) {
    if (ch.handle === 'axis') {
      selectCoord(ch.cs.id);
      return;
    }
    if (ch.cs.type === 'attached' && (ch.handle === 'origin' || ch.handle === 'rotate')) {
      // 随物体运动的坐标系：原点与方向由物体实时决定，拖动只会和每帧重新解析打架
      selectCoord(ch.cs.id);
      state.status = '随物体运动的坐标系由物体位置决定，原点/方向不可拖动（轴端仍可调长度）';
      return;
    }
    beginEdit();
    selectCoord(ch.cs.id);
    drag = {
      kind: 'coord',
      pointerId: ev.pointerId,
      id: ch.cs.id,
      handle: ch.handle,
      start: p,
      origin: { x: ch.cs.origin.x, y: ch.cs.origin.y },
      rotation: ch.cs.rotation,
      before: {
        origin: { ...ch.cs.origin },
        rotation: ch.cs.rotation,
        axisLength: ch.cs.display.axisLength,
      },
    };
    el.setPointerCapture(ev.pointerId);
    return;
  }

  /**
   * 已经跑起来的实验处于「暂停 & 检视」态：点击只做选择，不摧毁物理世界。
   * 需要编辑组件时按「重置」回到编辑态即可。
   */
  if (hasSimulation()) {
    const id = hit?.id ?? null;
    // 冻结态点空白处也要能取消坐标系选中（inspectEntity 只在 id 变化时调用 select）
    if (!id && state.selectedCoordId) selectCoord(null);
    inspectEntity(id);
    return;
  }

  /**
   * 弹簧/绳两端：端点优先于整块拖动。
   * 不需要先选中组件——直接按住端点就能拖，靠近球/滑块时松手即连接。
   */
  for (let i = state.scene.entities.length - 1; i >= 0; i -= 1) {
    const e = state.scene.entities[i];
    if (e.hidden || e.locked) continue;
    const end = hitLinkEnd(e, ev.clientX, ev.clientY);
    if (!end) continue;
    select(e.id);
    drag = {
      kind: 'link-end',
      pointerId: ev.pointerId,
      active: false,
      startClient: { x: ev.clientX, y: ev.clientY },
      id: e.id,
      which: end,
      targets: collectTargets(state.scene, e.id, framePaths),
      froze: false,
      before: {
        x: e.x,
        y: e.y,
        points: e.points ? e.points.map((q) => ({ ...q })) : null,
        params: { ...e.params },
      },
    };
    el.setPointerCapture(ev.pointerId);
    return;
  }

  const selected = state.scene.entities.find((x) => x.id === state.selectedId);
  if (selected && !selected.locked) {
    const handle = hitHandle(selected, ev.clientX, ev.clientY);
    if (handle >= 0) {
      selectVertex(handle);
      drag = {
        kind: 'vertex',
        pointerId: ev.pointerId,
        active: false,
        startClient: { x: ev.clientX, y: ev.clientY },
        id: selected.id,
        index: handle,
        targets: collectTargets(state.scene, selected.id, framePaths),
        before: {
          x: selected.x,
          y: selected.y,
          points: selected.points ? selected.points.map((q) => ({ ...q })) : null,
          params: { ...selected.params },
        },
      };
      el.setPointerCapture(ev.pointerId);
      return;
    }
  }

  if (!hit) {
    if (!hasSimulation()) {
      // 空白拖框选择；只点一下不拖，pointerup 里按"取消选择"处理
      marquee = {
        pointerId: ev.pointerId,
        x0: ev.clientX - rect.left,
        y0: ev.clientY - rect.top,
        x1: ev.clientX - rect.left,
        y1: ev.clientY - rect.top,
        additive: ev.shiftKey,
      };
      el.setPointerCapture(ev.pointerId);
      return;
    }
    select(null);
    return;
  }

  // Shift + 点击：加选（组操作），不进入拖动会话
  if (ev.shiftKey && !hasSimulation()) {
    toggleSelect(hit.id);
    return;
  }

  select(hit.id);
  if (hit.locked) {
    state.status = `「${hit.name}」已锁定：解锁后可拖动或修改`;
    return;
  }
  /**
   * 蓝图型组件（半圆环 / V 形谷 / 粗糙段）与斜面没有 entity.points，
   * 但它们的开口两端就是画面上的「边缘」。整块拖动时把这些点登记为吸附锚点，
   * 否则只能按「底边中点贴表面」处理，边缘永远吸不上别的组件。
   */
  const anchors = (() => {
    const bp = blueprintPoints(hit);
    if (bp && bp.length >= 2) {
      return [
        { x: bp[0].x, y: bp[0].y },
        { x: bp[bp.length - 1].x, y: bp[bp.length - 1].y },
      ];
    }
    if (hit.type === 'incline') {
      const { a, b } = inclineEnds(hit);
      return [
        { x: a.x, y: a.y },
        { x: b.x, y: b.y },
      ];
    }
    return null;
  })();
  drag = {
    kind: 'body',
    pointerId: ev.pointerId,
    active: false,
    startClient: { x: ev.clientX, y: ev.clientY },
    id: hit.id,
    start: p,
    origin: { x: hit.x, y: hit.y },
    points: hit.points ? hit.points.map((q) => ({ ...q })) : null,
    anchors,
    targets: collectTargets(state.scene, hit.id, framePaths),
    group:
      state.selectedIds.length > 1 && state.selectedIds.includes(hit.id)
        ? state.scene.entities
            .filter((e) => state.selectedIds.includes(e.id) && e.id !== hit.id)
            .map((e) => ({
              id: e.id,
              x: e.x,
              y: e.y,
              points: e.points ? e.points.map((q) => ({ ...q })) : null,
              params: { ...e.params },
            }))
        : [],
    before: {
      x: hit.x,
      y: hit.y,
      points: hit.points ? hit.points.map((q) => ({ ...q })) : null,
      params: { ...hit.params },
    },
  };
  el.setPointerCapture(ev.pointerId);
}

function onPointerMove(ev: PointerEvent) {
  const el = canvasRef.value;
  if (!el) return;
  if (pointers.has(ev.pointerId)) pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });

  if (pinch) {
    updatePinch();
    return;
  }

  if (panning) {
    if (ev.pointerId !== panning.pointerId) return;
    view.px = panning.px + (ev.clientX - panning.x);
    view.py = panning.py + (ev.clientY - panning.y);
    applyView();
    return;
  }

  // 标尺：只更新终点，不动物体
  if (measureDrag) {
    if (ev.pointerId !== measureDrag.pointerId) return;
    const mRect = el.getBoundingClientRect();
    const q = toWorld(ev.clientX - mRect.left, ev.clientY - mRect.top);
    state.measure = { a: { ...measureDrag.a }, b: q };
    el.style.cursor = 'crosshair';
    bumpRender();
    return;
  }

  // 框选：只更新橡皮筋矩形，不动任何实体
  if (marquee) {
    if (ev.pointerId !== marquee.pointerId) return;
    const mRect = el.getBoundingClientRect();
    marquee.x1 = ev.clientX - mRect.left;
    marquee.y1 = ev.clientY - mRect.top;
    el.style.cursor = 'crosshair';
    bumpRender();
    return;
  }

  // 其他指针（另一根手指）不得推进当前会话
  if (drag && ev.pointerId !== drag.pointerId) return;

  /**
   * 点击与拖拽分离：位移不足阈值时什么都不做，
   * 这样「点一下看看受力」不会销毁冻结的引擎状态。
   */
  if (drag && (drag.kind === 'body' || drag.kind === 'vertex' || drag.kind === 'link-end') && !drag.active) {
    const moved = Math.hypot(ev.clientX - drag.startClient.x, ev.clientY - drag.startClient.y);
    if (moved < DRAG_THRESHOLD) return;
    drag.active = true;
    enterEditMode();
  }

  const rect = el.getBoundingClientRect();
  const p = toWorld(ev.clientX - rect.left, ev.clientY - rect.top);

  if (drag && drag.kind === 'coord-draft') {
    const d = state.coordDraft;
    if (d) {
      const dx = p.x - d.origin.x;
      const dy = p.y - d.origin.y;
      // updateCoordDraft 内部已经 bumpRender（草稿方向每帧都在变）
      if (Math.hypot(dx, dy) > 0.05) updateCoordDraft(Math.atan2(dy, dx), ev.shiftKey);
    }
    return;
  }

  if (drag && drag.kind === 'coord') {
    const d = drag;
    const cs = coordinateSystems().find((c) => c.id === d.id);
    if (cs) {
      if (d.handle === 'origin' || d.handle === 'axis') {
        cs.origin = { x: d.origin.x + (p.x - d.start.x), y: d.origin.y + (p.y - d.start.y) };
      } else if (d.handle === 'rotate') {
        let a = Math.atan2(p.y - cs.origin.y, p.x - cs.origin.x);
        if (ev.shiftKey) a = snapAngle(a, 15);
        cs.rotation = normalizeRotation(a);
      } else {
        const b = basis(cs);
        const dir = d.handle === 'xEnd' ? b.ex : b.ey;
        const L = (p.x - cs.origin.x) * dir.x + (p.y - cs.origin.y) * dir.y;
        cs.display.axisLength = Math.max(0.5, Math.min(12, L));
      }
    }
    bumpRender();
    el.style.cursor = 'crosshair';
    return;
  }

  if (!drag) {
    if (state.measureTool || state.coordTool) {
      el.style.cursor = 'crosshair';
      return;
    }
    const hoverCoord = coordHitAt(p);
    if (hoverCoord) {
      el.style.cursor = hoverCoord.handle === 'rotate' ? 'crosshair' : 'move';
      return;
    }
    if (hasSimulation()) {
      el.style.cursor = pick(p, HIT_PX, cam.scale) ? 'pointer' : 'default';
      return;
    }
    for (let i = state.scene.entities.length - 1; i >= 0; i -= 1) {
      if (hitLinkEnd(state.scene.entities[i], ev.clientX, ev.clientY)) {
        el.style.cursor = 'crosshair';
        return;
      }
    }
    const selected = state.scene.entities.find((x) => x.id === state.selectedId);
    if (selected && hitHandle(selected, ev.clientX, ev.clientY) >= 0) {
      el.style.cursor = 'crosshair';
      return;
    }
    el.style.cursor = pick(p, HIT_PX, cam.scale) ? 'move' : 'default';
    return;
  }

  if (!drag || (drag.kind !== 'body' && drag.kind !== 'vertex' && drag.kind !== 'link-end')) return;
  const active = drag;
  const entity = state.scene.entities.find((x) => x.id === active.id);
  if (!entity) {
    // 实体已在拖拽中被删除：结束会话，否则下一次 move 还会接着找它
    drag = null;
    endEdit();
    return;
  }

  if (drag.kind === 'link-end') {
    /**
     * 首次真正拖动时把两端冻结成显式坐标：
     * 之前走自动吸附，若只改一端而另一端继续自动找最近物体，松手后它会跳到别处。
     */
    if (!drag.froze) {
      if (!hasExplicitEnds(entity)) {
        const view = state.linkViews[entity.id];
        const ends = linkEnds(entity);
        entity.x = view?.a?.x ?? ends.a.x;
        entity.y = view?.a?.y ?? ends.a.y;
        entity.params.bx = view?.b?.x ?? ends.b.x;
        entity.params.by = view?.b?.y ?? ends.b.y;
        entity.params.aBody = view?.a?.kind === 'body' && view.a.bodyId ? view.a.bodyId : '';
        entity.params.bBody = view?.b?.kind === 'body' && view.b.bodyId ? view.b.bodyId : '';
      }
      drag.froze = true;
    }

    const snapCtx = { targets: drag.targets, scale: cam.scale, grid: GRID_SNAP, enabled: state.snap, last: lastSnap };
    const res = snapPoint(snapCtx, p);
    let q = { x: p.x + res.dx, y: p.y + res.dy };
    // 落点附近有球/滑块时优先连上它，落点取物体中心（与物理锚点同一口径）
    const target = nearestAttachableBody(entity.id, q);
    if (target) {
      const st = state.states[target.id];
      q = { x: st ? st.x : target.x, y: st ? st.y : target.y };
    }
    if (drag.which === 'a') {
      entity.x = q.x;
      entity.y = q.y;
    } else {
      entity.params.bx = q.x;
      entity.params.by = q.y;
    }
    entity.params[`${drag.which}Body`] = target ? target.id : '';
    syncLinkGeometry(entity);
    lastSnap = target
      ? { point: q, kind: 'endpoint' }
      : res.kind
        ? { point: q, kind: res.kind }
        : null;
    engine.destroy();
    state.states = {};
    rebuild();
    state.snapHint = target
      ? { x: q.x, y: q.y, kind: 'endpoint', guideX: null, guideY: null }
      : res.kind
        ? { x: q.x, y: q.y, kind: res.kind, guideX: res.guideX, guideY: res.guideY }
        : null;
    bumpRender();
    el.style.cursor = 'crosshair';
    return;
  }

  if (drag.kind === 'vertex' && entity.type === 'incline') {
    // 拖斜面的下端点：反算朝向、倾角与斜面长（高端固定在组件位置）
    const snapCtx = { targets: drag.targets, scale: cam.scale, grid: GRID_SNAP, enabled: state.snap, last: lastSnap };
    const res = snapPoint(snapCtx, p);
    const foot = { x: p.x + res.dx, y: p.y + res.dy };
    const dx = foot.x - entity.x;
    const dy = foot.y - entity.y;
    const len = Math.max(0.5, Math.min(14, Math.hypot(dx, dy)));
    // 下端点在左还是右 → 朝向；与水平面的夹角取绝对值，含义与面板上的「倾角」一致
    const prevDir = num(entity, 'dir', 1) < 0 ? -1 : 1;
    const dir = Math.abs(dx) < 1e-6 ? prevDir : dx > 0 ? 1 : -1;
    const ang = Math.max(0, Math.min(85, (Math.atan2(-dy, Math.abs(dx)) * 180) / Math.PI));
    entity.params.length = Math.round(len * 10) / 10;
    entity.params.angle = Math.round(ang);
    entity.params.dir = String(dir);
    lastSnap = res.kind ? { point: foot, kind: res.kind } : null;
    state.snapHint = res.kind ? { x: foot.x, y: foot.y, kind: res.kind, guideX: res.guideX, guideY: res.guideY } : null;
    state.running = false;
    engine.destroy();
    state.states = {};
    rebuild();
    el.style.cursor = 'crosshair';
    return;
  }

  if (drag.kind === 'vertex' && entity.points) {
    /**
     * 拖拽途中按 Delete 会 splice 掉顶点，旧索引此时指向别的点，
     * 继续写入会「跳变」甚至向数组末尾追加一个新点。这里直接放弃这次拖动。
     */
    if (drag.index < 0 || drag.index >= entity.points.length) {
      const stale = drag;
      drag = null;
      endEdit();
      if (stale.active) rebuild();
      state.status = '顶点已被删除，拖动已取消';
      return;
    }
    const snapCtx = { targets: drag.targets, scale: cam.scale, grid: GRID_SNAP, enabled: state.snap, last: lastSnap };
    const res = snapVertex(snapCtx, p);
    const point = { x: p.x + res.dx, y: p.y + res.dy };
    entity.points[drag.index] = point;
    lastSnap = res.kind ? { point, kind: res.kind } : null;
    state.snapHint = res.kind
      ? { x: point.x, y: point.y, kind: res.kind, guideX: res.guideX, guideY: res.guideY }
      : null;
    bumpRender();
    el.style.cursor = 'crosshair';
    return;
  }

  if (drag.kind === 'body') {
    let dx = p.x - drag.start.x;
    let dy = p.y - drag.start.y;

    const want = { x: drag.origin.x + dx, y: drag.origin.y + dy };
    const wantPoints = drag.points ? drag.points.map((q) => ({ x: q.x + dx, y: q.y + dy })) : null;
    const wantAnchors = drag.anchors ? drag.anchors.map((q) => ({ x: q.x + dx, y: q.y + dy })) : null;
    const snapCtx = { targets: drag.targets, scale: cam.scale, grid: GRID_SNAP, enabled: state.snap, last: lastSnap };
    const res = snapEntity(snapCtx, want, {
      points: wantPoints,
      anchors: wantAnchors,
      halfHeight: halfHeightOf(entity),
    });
    dx += res.dx;
    dy += res.dy;

    const probe = wantPoints?.[0] ?? wantAnchors?.[0] ?? want;
    lastSnap = res.kind ? { point: { x: probe.x + res.dx, y: probe.y + res.dy }, kind: res.kind } : null;
    state.snapHint = res.kind
      ? {
          x: res.marker?.x ?? probe.x + res.dx,
          y: res.marker?.y ?? probe.y + res.dy,
          kind: res.kind,
          guideX: res.guideX,
          guideY: res.guideY,
        }
      : null;

    entity.x = drag.origin.x + dx;
    entity.y = drag.origin.y + dy;
    if (entity.type === 'track' && drag.points) {
      entity.points = drag.points.map((q) => ({ x: q.x + dx, y: q.y + dy }));
    }
    // 弹簧/绳若已进入显式模式，B 端存的是绝对坐标，必须跟着整体平移
    const bbx = drag.before.params.bx;
    const bby = drag.before.params.by;
    if (typeof bbx === 'number' && typeof bby === 'number') {
      entity.params.bx = bbx + dx;
      entity.params.by = bby + dy;
    }
    // 多选：其余选中实体按完全相同的增量平移，避免逐个吸附造成相对位移漂移
    for (const g of drag.group) {
      const other = state.scene.entities.find((x) => x.id === g.id);
      if (!other) continue;
      other.x = g.x + dx;
      other.y = g.y + dy;
      if (other.type === 'track' && g.points) {
        other.points = g.points.map((q) => ({ x: q.x + dx, y: q.y + dy }));
      }
      const gbx = g.params.bx;
      const gby = g.params.by;
      if (typeof gbx === 'number' && typeof gby === 'number') {
        other.params.bx = gbx + dx;
        other.params.by = gby + dy;
      }
    }
    bumpRender();
  }
  el.style.cursor = 'move';
}

function releaseCapture(el: HTMLCanvasElement | null, pointerId: number): void {
  if (!el) return;
  try {
    if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId);
  } catch {
    /* 捕获已被系统回收 */
  }
  el.style.cursor = 'default';
}

function onPointerUp(ev: PointerEvent) {
  const el = canvasRef.value;
  pointers.delete(ev.pointerId);

  if (pinch) {
    if (pointers.size < 2) {
      pinch = null;
      // 缩放/平移结束写一次，不随每帧触发保存
      markViewportDirty();
      releaseCapture(el, ev.pointerId);
    }
    return;
  }

  if (panning) {
    if (ev.pointerId !== panning.pointerId) return;
    panning = null;
    markViewportDirty();
    releaseCapture(el, ev.pointerId);
    return;
  }

  if (measureDrag && ev.pointerId === measureDrag.pointerId) {
    const a = measureDrag.a;
    measureDrag = null;
    releaseCapture(el, ev.pointerId);
    // 只是一次点击（没拖出距离）：当作清空测量
    if (state.measure && Math.hypot(state.measure.b.x - a.x, state.measure.b.y - a.y) < 0.05) {
      state.measure = null;
    } else if (state.measure) {
      const len = Math.hypot(state.measure.b.x - a.x, state.measure.b.y - a.y);
      state.status = `测量：${len.toFixed(2)} m`;
    }
    bumpRender();
    return;
  }

  if (marquee && ev.pointerId === marquee.pointerId) {
    const m = marquee;
    marquee = null;
    releaseCapture(el, ev.pointerId);
    const moved = Math.hypot(m.x1 - m.x0, m.y1 - m.y0);
    if (moved < DRAG_THRESHOLD) {
      // 空白处单击：取消选择（Shift 单击空白保持原选择）
      if (!m.additive) select(null);
    } else {
      const ids = entitiesInMarquee(m);
      selectMany(m.additive ? [...state.selectedIds, ...ids] : ids);
      state.status = ids.length ? `框选 ${ids.length} 个对象` : '框选范围内没有对象';
    }
    bumpRender();
    return;
  }

  if (!drag || ev.pointerId !== drag.pointerId) return;
  const session = drag;
  drag = null;
  releaseCapture(el, ev.pointerId);

  if (session.kind === 'coord-draft') {
    commitCoordDraft();
    return;
  }
  if (session.kind === 'coord') {
    // 坐标系不进物理世界，编辑不需要 rebuild，也不该重置冻结的仿真
    touch();
    endEdit();
    return;
  }
  if (!session.active) {
    // 只是一次点击：选择已在 pointerdown 完成，不重建、不写盘、不丢冻结帧
    lastSnap = null;
    state.snapHint = null;
    bumpRender();
    return;
  }
  lastSnap = null;
  state.snapHint = null;
  touch();
  endEdit();
  rebuild();
}

/**
 * pointercancel 的语义是「取消」，不是「提交」。
 * 过去它和 pointerup 共用一个处理函数：系统手势或触控中断会凭空生成一个坐标系。
 */
function onPointerCancel(ev: PointerEvent) {
  const el = canvasRef.value;
  pointers.delete(ev.pointerId);

  // 框选只画了一根橡皮筋：取消即丢弃，不改动选择
  if (measureDrag && ev.pointerId === measureDrag.pointerId) {
    measureDrag = null;
    state.measure = null;
    releaseCapture(el, ev.pointerId);
    bumpRender();
    return;
  }
  if (marquee && ev.pointerId === marquee.pointerId) {
    marquee = null;
    releaseCapture(el, ev.pointerId);
    bumpRender();
    return;
  }

  if (pinch) {
    if (pointers.size < 2) {
      pinch = null;
      markViewportDirty();
      releaseCapture(el, ev.pointerId);
    }
    return;
  }
  if (panning) {
    if (ev.pointerId !== panning.pointerId) return;
    panning = null;
    markViewportDirty();
    releaseCapture(el, ev.pointerId);
    return;
  }
  if (!drag || ev.pointerId !== drag.pointerId) return;
  const session = drag;
  drag = null;
  releaseCapture(el, ev.pointerId);
  revertDrag(session);
  state.status = '拖动已取消';
}

/** 指针捕获被系统或其它元素夺走时，会话不能残留，否则下一次点击会「接着上次拖」 */
function onLostCapture(ev: PointerEvent) {
  // 双指缩放期间任何一根手指失去捕获，都要结束缩放（否则 move 会一直被 updatePinch 吞掉）
  if (pinch) {
    pointers.delete(ev.pointerId);
    if (pointers.size < 2) {
      pinch = null;
      markViewportDirty();
    }
    return;
  }
  if (panning && panning.pointerId === ev.pointerId) {
    panning = null;
    markViewportDirty();
    return;
  }
  if (marquee && marquee.pointerId === ev.pointerId) {
    marquee = null;
    bumpRender();
    return;
  }
  if (measureDrag && measureDrag.pointerId === ev.pointerId) {
    measureDrag = null;
    bumpRender();
    return;
  }
  if (!drag || drag.pointerId !== ev.pointerId) return;
  const session = drag;
  drag = null;
  revertDrag(session);
}

function onDoubleClick(ev: MouseEvent) {
  const el = canvasRef.value;
  if (!el || hasSimulation() || isPlayerMode || (state.presentation.active && state.presentation.locked)) return;
  const entity = state.scene.entities.find((x) => x.id === state.selectedId);
  if (!entity || entity.type !== 'track' || !entity.points || entity.points.length < 2) return;

  const rect = el.getBoundingClientRect();
  const p = toWorld(ev.clientX - rect.left, ev.clientY - rect.top);

  let best = { index: -1, dist: Infinity, point: p };
  for (let i = 0; i < entity.points.length - 1; i += 1) {
    const a = entity.points[i];
    const b = entity.points[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy || 1;
    let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
    t = Math.max(0.05, Math.min(0.95, t));
    const proj = { x: a.x + t * dx, y: a.y + t * dy };
    const dist = Math.hypot(p.x - proj.x, p.y - proj.y);
    if (dist < best.dist) best = { index: i, dist, point: proj };
  }
  if (best.index < 0 || best.dist > HIT_PX / cam.scale) return;

  // 双击插点过去是直接 splice：删除顶点能撤销、插入不能，同一个编辑动作两套规则
  withHistory(() => {
    entity.points!.splice(best.index + 1, 0, { x: best.point.x, y: best.point.y });
  });
  selectVertex(best.index + 1);
  touch();
  if (!state.running) rebuild();
}

onMounted(() => {
  resize();
  registerStageRenderer((opts) => draw(opts));
  ro = new ResizeObserver(() => resize());
  if (host.value) ro.observe(host.value);
  canvasRef.value?.addEventListener('wheel', onWheel, { passive: false });
  stopLoop = startLoop(loop);
});

onBeforeUnmount(() => {
  registerStageRenderer(null);
  stopLoop?.();
  ro?.disconnect();
  // 过去只停了 rAF：反复挂载会把 wheel 监听一层层叠上去
  canvasRef.value?.removeEventListener('wheel', onWheel);
  pointers.clear();
  drag = null;
  panning = null;
  pinch = null;
});
</script>

<template>
  <div ref="host" class="stage">
    <canvas
      ref="canvasRef"
      data-stage="main"
      tabindex="0"
      aria-label="实验画布：点击选中物体，拖动移动，滚轮缩放，Alt 或中键拖拽平移；方向键微调选中对象"
      @pointerdown="beginPointer"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerCancel"
      @lostpointercapture="onLostCapture"
      @contextmenu.prevent
      @dblclick="onDoubleClick"
    ></canvas>
    <AnnotationLayer v-if="state.presentation.active" />
    <button class="fit measure-btn" :class="{ on: state.measureTool }" :title="measureTitle" @click="toggleMeasure">
      标尺
    </button>
    <button class="fit" @click="fitView">适应窗口</button>
  </div>
</template>

<style scoped>
.stage {
  position: relative;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: #fcfbf8;
}

canvas {
  display: block;
  touch-action: none;
}

/* 画布可以聚焦（方向键微调选中对象），键盘进入时要能看见焦点 */
canvas:focus {
  outline: none;
}

canvas:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.fit {
  position: absolute;
  right: 12px;
  bottom: 12px;
  z-index: 8;
  height: 24px;
  padding: 0 10px;
  font-size: 11px;
  color: var(--text-2);
  background: rgba(255, 255, 255, 0.9);
  border: 0.5px solid var(--line-strong);
  border-radius: 6px;
  cursor: pointer;
  font-family: inherit;
}

.fit:hover {
  color: var(--text);
  border-color: var(--text-3);
}

.measure-btn {
  right: 84px;
}

.measure-btn.on {
  color: #fff;
  background: #b45309;
  border-color: #b45309;
}
</style>
