<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import {
  engine,
  hasSimulation,
  inspectEntity,
  pick,
  rebuild,
  select,
  selectVertex,
  state,
  touch,
  beginEdit,
  endEdit,
  coordinateSystems,
  beginCoordDraft,
  updateCoordDraft,
  commitCoordDraft,
  selectCoord,
  markViewportDirty,
} from '../store';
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
import { blueprintPoints, entityBounds, num, bool, inclineEnds, linkEnds } from '../scene';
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
let panning: { x: number; y: number; px: number; py: number } | null = null;

const WORLD_W = 18;
const WORLD_H = 10;
const GRID_SNAP = 0.5;

let ctx: CanvasRenderingContext2D | null = null;
let raf = 0;
let ro: ResizeObserver | null = null;

function applyView(): void {
  cam.scale = base.scale * view.zoom;
  cam.ox = base.ox + view.px;
  cam.oy = base.oy + view.py;
}

function fitView(): void {
  view.zoom = 1;
  view.px = 0;
  view.py = 0;
  applyView();
  markViewportDirty();
}

type Drag =
  | {
      kind: 'body';
      id: string;
      start: Vec2Model;
      origin: { x: number; y: number };
      points: Vec2Model[] | null;
      targets: SnapTargets;
    }
  | { kind: 'vertex'; id: string; index: number; targets: SnapTargets }
  | { kind: 'coord-draft' }
  | {
      kind: 'coord';
      id: string;
      handle: CoordHandleKind;
      start: Vec2Model;
      origin: Vec2Model;
      rotation: number;
    };

let drag: Drag | null = null;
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
  const w = parent.clientWidth;
  const h = parent.clientHeight;
  cam.w = w;
  cam.h = h;
  el.width = Math.max(1, Math.floor(w * dpr));
  el.height = Math.max(1, Math.floor(h * dpr));
  el.style.width = `${w}px`;
  el.style.height = `${h}px`;

  const pad = 30;
  const s = Math.min((w - pad * 2) / WORLD_W, (h - pad * 2) / WORLD_H);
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
  const paths = resolvePaths(state.scene, state.smooth);
  framePaths = paths.map((p) => p.points);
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
  ctx.font = '11px sans-serif';
  ctx.fillText(`R=${r.toFixed(2)}m`, sx(e.x) + 6, sy(e.y) - 6);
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
  ctx.font = '11px sans-serif';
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

/** 端点标记：实心＝接到刚体，方块＝接到固定面，空心＝自由端（还没被接住） */
function drawLinkEnd(p: Vec2Model, kind: string, color: string, near = false) {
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

  drawLinkEnd(a, aKind, e.style.stroke, aNear);
  drawLinkEnd(b, bKind, e.style.stroke, bNear);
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
    ctx.font = '10px -apple-system, "PingFang SC", sans-serif';
    ctx.fillStyle = '#A9A69E';
    ctx.textAlign = 'center';
    const label = `松弛 ${slack.toFixed(2)} m`;
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(255,255,255,0.95)';
    ctx.strokeText(label, (X1 + X2) / 2, (Y1 + Y2) / 2 - 5);
    ctx.fillText(label, (X1 + X2) / 2, (Y1 + Y2) / 2 - 5);
  }
  ctx.restore();

  drawLinkEnd(a, aKind, e.style.stroke, aNear);
  drawLinkEnd(b, bKind, e.style.stroke, bNear);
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
  ctx.font = '11px sans-serif';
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
  if (!e) return;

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
    ctx.font = '11px sans-serif';
    ctx.fillText('拖动改倾角', X + 8, Y + 16);
    return;
  }

  let b = entityBounds(e);
  if (e.type === 'block' || e.type === 'ball') {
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

function drawImpacts() {
  if (!ctx) return;
  const now = performance.now();
  if (state.frame && (state.frame.impacts?.length ?? 0) > 0) {
    console.log('[impact-debug]', state.frame.index, 'impacts:', state.frame.impacts.length, JSON.stringify(state.frame.impacts[0]));
  }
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
    ctx.font = '11px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText(p.text, X, Y - 16 - 10 * k);
  }
  ctx.restore();
}

/** 受撞物体的描边闪光：0.2 s 内在物体外接圆上画一圈渐隐高亮 */
function drawBodyFlashes() {
  if (!ctx) return;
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
    ctx.font = '600 11px -apple-system, "PingFang SC", sans-serif';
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
    ctx.font = '11px -apple-system, "PingFang SC", sans-serif';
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

function draw() {
  const canvas = canvasRef.value;
  if (!canvas) return;
  if (!ctx) ctx = canvas.getContext('2d');
  if (!ctx) return;
  const dpr = window.devicePixelRatio || 1;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cam.w, cam.h);
  ctx.fillStyle = '#FCFBF8';
  ctx.fillRect(0, 0, cam.w, cam.h);

  drawGrid();

  for (const e of state.scene.entities) {
    if (e.type === 'ground') drawGround(e);
    else if (e.type === 'incline') drawIncline(e);
    else if (e.type === 'belt') drawBelt(e);
  }

  drawTracks();

  for (const e of state.scene.entities) {
    if (e.type === 'ring') drawRing(e);
    else if (e.type === 'arc') drawArc(e);
    else if (e.type === 'block') drawBlock(e);
    else if (e.type === 'ball') drawBall(e);
    else if (e.type === 'wall') drawWall(e);
  }

  for (const e of state.scene.entities) {
    if (e.type === 'spring') drawSpring(e);
    else if (e.type === 'rope') drawRope(e);
  }

  // 坐标系图层：在物理对象之上、矢量与受力箭头之下（标注不参与碰撞）
  const coordCtx = { ctx, sx, sy, scale: cam.scale, width: cam.w, height: cam.h };
  drawCoordinateSystems(coordCtx, coordinateSystems(), state.selectedCoordId);
  if (state.coordDraft) drawCoordDraft(coordCtx, state.coordDraft);

  drawTrail();
  if (!state.fbd.enabled) for (const e of state.scene.entities) drawVectors(e);
  drawSelection();
  drawFBD();
  drawImpacts();
  drawBodyFlashes();
  drawSnapHint();

  ctx.save();
  if (state.coordTool || state.coordDraft) {
    // 顶栏状态文字在窄屏会被 CSS 隐藏，工具提示必须画在画布上
    ctx.fillStyle = '#185FA5';
    ctx.font = '12px sans-serif';
    ctx.fillText('坐标系工具 · 单击定原点，拖动定 X 轴方向 · Shift 吸附 15° · Esc 取消', 12, cam.h - 28);
    ctx.fillStyle = '#5F5E5A';
    ctx.font = '11px sans-serif';
    ctx.fillText(
      state.coordDraft
        ? `原点已定 · 当前 X 轴 ${degrees(state.coordDraft.rotation).toFixed(1)}° · 松开确认`
        : '等待单击确定原点',
      12,
      cam.h - 10
    );
  } else {
    ctx.fillStyle = '#A9A69E';
    ctx.font = '11px sans-serif';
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
  const el = canvasRef.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  const mx = ev.clientX - rect.left;
  const my = ev.clientY - rect.top;
  const wx = (mx - cam.ox) / cam.scale;
  const wy = (cam.oy - my) / cam.scale;

  const factor = Math.exp(-ev.deltaY * 0.0015);
  view.zoom = Math.min(4, Math.max(0.35, view.zoom * factor));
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

function loop() {
  draw();
  raf = requestAnimationFrame(loop);
}

function hitHandle(e: Entity, clientX: number, clientY: number): number {
  const el = canvasRef.value;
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

/** 坐标系命中：选中项的手柄优先，其次任意坐标系的轴/手柄 */
function coordHitAt(p: Vec2Model): { cs: CoordinateSystem; handle: CoordHandleKind } | null {
  const list = coordinateSystems();
  const sel = list.find((c) => c.id === state.selectedCoordId);
  if (sel) {
    const h = hitCoordinate(sel, p, cam.scale);
    if (h && h !== 'axis') return { cs: sel, handle: h };
  }
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const cs = list[i];
    const h = hitCoordinate(cs, p, cam.scale);
    if (h) return { cs, handle: h === 'axis' ? 'origin' : h };
  }
  return null;
}

function beginPointer(ev: PointerEvent) {
  const el = canvasRef.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();

  if (ev.button === 1 || ev.altKey) {
    panning = { x: ev.clientX, y: ev.clientY, px: view.px, py: view.py };
    el.setPointerCapture(ev.pointerId);
    el.style.cursor = 'grabbing';
    return;
  }

  const p = toWorld(ev.clientX - rect.left, ev.clientY - rect.top);

  // 坐标系工具：按下定原点，拖动定 X 轴正方向，松开确认
  if (state.coordTool && ev.button === 0) {
    beginCoordDraft(p);
    drag = { kind: 'coord-draft' };
    el.setPointerCapture(ev.pointerId);
    el.style.cursor = 'crosshair';
    return;
  }

  // 坐标系是标注层，暂停检视态也允许编辑（不会触碰物理世界）
  const ch = coordHitAt(p);
  if (ch && ev.button === 0) {
    beginEdit();
    selectCoord(ch.cs.id);
    drag = {
      kind: 'coord',
      id: ch.cs.id,
      handle: ch.handle,
      start: p,
      origin: { x: ch.cs.origin.x, y: ch.cs.origin.y },
      rotation: ch.cs.rotation,
    };
    el.setPointerCapture(ev.pointerId);
    return;
  }

  /**
   * 已经跑起来的实验处于「暂停 & 检视」态：点击只做选择，不再摧毁物理世界。
   * 原来的实现会 engine.destroy() + 清空 states，一点击就把冻结的位置、
   * 接触状态、弹簧形变量全部丢掉，受力分析只能退回初始数据。
   * 需要编辑组件时按「重置」回到编辑态即可。
   */
  if (hasSimulation()) {
    const id = pick(p)?.id ?? null;
    // 冻结态点空白处也要能取消坐标系选中（inspectEntity 只在 id 变化时调用 select）
    if (!id && state.selectedCoordId) selectCoord(null);
    inspectEntity(id);
    return;
  }

  const selected = state.scene.entities.find((x) => x.id === state.selectedId);
  if (selected) {
    const handle = hitHandle(selected, ev.clientX, ev.clientY);
    if (handle >= 0) {
      beginEdit();
      selectVertex(handle);
      state.running = false;
      engine.destroy();
      state.states = {};
      lastSnap = null;
      drag = {
        kind: 'vertex',
        id: selected.id,
        index: handle,
        targets: collectTargets(state.scene, selected.id, framePaths),
      };
      el.setPointerCapture(ev.pointerId);
      return;
    }
  }

  const hit = pick(p);
  if (!hit) {
    select(null);
    return;
  }

  beginEdit();
  state.running = false;
  engine.destroy();
  state.states = {};
  select(hit.id);
  lastSnap = null;
  drag = {
    kind: 'body',
    id: hit.id,
    start: p,
    origin: { x: hit.x, y: hit.y },
    points: hit.points ? hit.points.map((q) => ({ ...q })) : null,
    targets: collectTargets(state.scene, hit.id, framePaths),
  };
  el.setPointerCapture(ev.pointerId);
}

function onPointerMove(ev: PointerEvent) {
  const el = canvasRef.value;
  if (!el) return;

  if (panning) {
    view.px = panning.px + (ev.clientX - panning.x);
    view.py = panning.py + (ev.clientY - panning.y);
    applyView();
    return;
  }

  const rect = el.getBoundingClientRect();
  const p = toWorld(ev.clientX - rect.left, ev.clientY - rect.top);

  if (drag && drag.kind === 'coord-draft') {
    const d = state.coordDraft;
    if (d) {
      const dx = p.x - d.origin.x;
      const dy = p.y - d.origin.y;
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
    el.style.cursor = 'crosshair';
    return;
  }

  if (!drag) {
    if (state.coordTool) {
      el.style.cursor = 'crosshair';
      return;
    }
    const hoverCoord = coordHitAt(p);
    if (hoverCoord) {
      el.style.cursor = hoverCoord.handle === 'rotate' ? 'crosshair' : 'move';
      return;
    }
    if (hasSimulation()) {
      el.style.cursor = pick(p) ? 'pointer' : 'default';
      return;
    }
    const selected = state.scene.entities.find((x) => x.id === state.selectedId);
    if (selected && hitHandle(selected, ev.clientX, ev.clientY) >= 0) {
      el.style.cursor = 'crosshair';
      return;
    }
    el.style.cursor = pick(p) ? 'move' : 'default';
    return;
  }

  if (!drag || (drag.kind !== 'body' && drag.kind !== 'vertex')) return;
  const active = drag;
  const entity = state.scene.entities.find((x) => x.id === active.id);
  if (!entity) return;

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
    const snapCtx = { targets: drag.targets, scale: cam.scale, grid: GRID_SNAP, enabled: state.snap, last: lastSnap };
    const res = snapVertex(snapCtx, p);
    const point = { x: p.x + res.dx, y: p.y + res.dy };
    entity.points[drag.index] = point;
    lastSnap = res.kind ? { point, kind: res.kind } : null;
    state.snapHint = res.kind
      ? { x: point.x, y: point.y, kind: res.kind, guideX: res.guideX, guideY: res.guideY }
      : null;
    el.style.cursor = 'crosshair';
    return;
  }

  if (drag.kind === 'body') {
    let dx = p.x - drag.start.x;
    let dy = p.y - drag.start.y;

    const want = { x: drag.origin.x + dx, y: drag.origin.y + dy };
    const wantPoints = drag.points ? drag.points.map((q) => ({ x: q.x + dx, y: q.y + dy })) : null;
    const snapCtx = { targets: drag.targets, scale: cam.scale, grid: GRID_SNAP, enabled: state.snap, last: lastSnap };
    const res = snapEntity(snapCtx, want, {
      points: wantPoints,
      halfHeight: halfHeightOf(entity),
    });
    dx += res.dx;
    dy += res.dy;

    const probe = wantPoints?.[0] ?? want;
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
  }
  el.style.cursor = 'move';
}

function onPointerUp(ev: PointerEvent) {
  const el = canvasRef.value;
  if (panning) {
    panning = null;
    // 平移结束才写一次，不随每一帧触发保存
    markViewportDirty();
    if (el) {
      el.releasePointerCapture(ev.pointerId);
      el.style.cursor = 'default';
    }
    return;
  }
  if (!drag) return;
  const kind = drag.kind;
  drag = null;
  if (kind === 'coord-draft') {
    commitCoordDraft();
    if (el) {
      el.releasePointerCapture(ev.pointerId);
      el.style.cursor = 'default';
    }
    return;
  }
  if (kind === 'coord') {
    // 坐标系不进物理世界，编辑不需要 rebuild，也不该重置冻结的仿真
    touch();
    endEdit();
    if (el) el.releasePointerCapture(ev.pointerId);
    return;
  }
  lastSnap = null;
  state.snapHint = null;
  touch();
  endEdit();
  if (el) {
    el.releasePointerCapture(ev.pointerId);
    rebuild();
  }
}

function onDoubleClick(ev: MouseEvent) {
  const el = canvasRef.value;
  if (!el || hasSimulation()) return;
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
  if (best.index < 0 || best.dist > 14 / cam.scale) return;

  entity.points.splice(best.index + 1, 0, { x: best.point.x, y: best.point.y });
  touch();
  if (!state.running) rebuild();
}

onMounted(() => {
  resize();
  ro = new ResizeObserver(() => resize());
  if (host.value) ro.observe(host.value);
  canvasRef.value?.addEventListener('wheel', onWheel, { passive: false });
  raf = requestAnimationFrame(loop);
});

onBeforeUnmount(() => {
  cancelAnimationFrame(raf);
  ro?.disconnect();
});
</script>

<template>
  <div ref="host" class="stage">
    <canvas
      ref="canvasRef"
      @pointerdown="beginPointer"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerUp"
      @dblclick="onDoubleClick"
    ></canvas>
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

.fit {
  position: absolute;
  right: 12px;
  bottom: 12px;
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
</style>
