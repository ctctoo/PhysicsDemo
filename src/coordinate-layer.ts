/**
 * 坐标系图层：绘制与命中检测。
 *
 * 独立成文件是为了让「坐标转换」(coordinates.ts) 保持纯函数，
 * 也让 StageCanvas.vue 只需少量调用点。这里只做屏幕适配，
 * 所有几何（手柄、刻度、基向量）都来自 coordinates.ts 的世界坐标数据。
 */
import {
  HANDLE_HIT_PX,
  basis,
  degrees,
  formatTick,
  handles,
  localToWorld,
  tickMarks,
  worldToLocal,
} from './coordinates';
import type { CoordinateSystem } from './coordinates';
import type { Vec2Model } from './types';

export interface CoordDrawCtx {
  ctx: CanvasRenderingContext2D;
  sx: (x: number) => number;
  sy: (y: number) => number;
  /** 每米对应的屏幕像素 */
  scale: number;
  width: number;
  height: number;
}

export type CoordHandleKind = 'origin' | 'xEnd' | 'yEnd' | 'rotate' | 'axis';

const TEXT = '#5F5E5A';
const MUTED = '#94918A';

/** 命中检测：p 是世界坐标，半径按屏幕像素换算，缩放后手感一致 */
export function hitCoordinate(cs: CoordinateSystem, p: Vec2Model, scale: number): CoordHandleKind | null {
  const h = handles(cs);
  const r = HANDLE_HIT_PX / scale;
  const d = (a: Vec2Model, b: Vec2Model) => Math.hypot(a.x - b.x, a.y - b.y);
  if (d(p, h.origin) <= r * 1.4) return 'origin';
  if (d(p, h.rotate) <= r) return 'rotate';
  if (d(p, h.xEnd) <= r) return 'xEnd';
  if (d(p, h.yEnd) <= r) return 'yEnd';

  const local = worldToLocal(p, cs);
  const L = cs.display.axisLength;
  const axisR = 6 / scale;
  if (Math.abs(local.y) <= axisR && Math.abs(local.x) <= L) return 'axis';
  if (Math.abs(local.x) <= axisR && Math.abs(local.y) <= L) return 'axis';
  return null;
}

/** 画一条从世界点 a 到 b 的线段并带正方向箭头 */
function axis(c: CoordDrawCtx, a: Vec2Model, b: Vec2Model, color: string, arrow: boolean): void {
  const { ctx } = c;
  const ax = c.sx(a.x);
  const ay = c.sy(a.y);
  const bx = c.sx(b.x);
  const by = c.sy(b.y);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(ax, ay);
  ctx.lineTo(bx, by);
  ctx.stroke();
  if (!arrow) return;
  const ang = Math.atan2(by - ay, bx - ax);
  const s = 7;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(bx, by);
  ctx.lineTo(bx - s * Math.cos(ang - 0.4), by - s * Math.sin(ang - 0.4));
  ctx.lineTo(bx - s * Math.cos(ang + 0.4), by - s * Math.sin(ang + 0.4));
  ctx.closePath();
  ctx.fill();
}

function drawGrid(c: CoordDrawCtx, cs: CoordinateSystem): void {
  const { ctx } = c;
  const step = Math.max(1e-6, cs.scale.tickInterval);
  const reach = 30;
  ctx.strokeStyle = 'rgba(47,111,208,0.13)';
  ctx.lineWidth = 0.5;
  ctx.beginPath();
  for (let v = -reach; v <= reach; v += 1) {
    const q = v * step;
    const a = localToWorld({ x: q, y: -reach * step }, cs);
    const b = localToWorld({ x: q, y: reach * step }, cs);
    ctx.moveTo(c.sx(a.x), c.sy(a.y));
    ctx.lineTo(c.sx(b.x), c.sy(b.y));
    const d = localToWorld({ x: -reach * step, y: q }, cs);
    const e = localToWorld({ x: reach * step, y: q }, cs);
    ctx.moveTo(c.sx(d.x), c.sy(d.y));
    ctx.lineTo(c.sx(e.x), c.sy(e.y));
  }
  ctx.stroke();
}

function drawOne(c: CoordDrawCtx, cs: CoordinateSystem, selected: boolean): void {
  if (!cs.display.visible) return;
  const { ctx } = c;
  const { ex, ey } = basis(cs);
  const L = Math.max(0.2, cs.display.axisLength);
  const O = cs.origin;
  const positiveX = { x: O.x + ex.x * L, y: O.y + ex.y * L };
  const negativeX = { x: O.x - ex.x * L, y: O.y - ex.y * L };
  const positiveY = { x: O.x + ey.x * L, y: O.y + ey.y * L };
  const negativeY = { x: O.x - ey.x * L, y: O.y - ey.y * L };

  if (cs.display.showGrid) drawGrid(c, cs);

  axis(c, negativeX, positiveX, cs.display.xColor, true);
  axis(c, negativeY, positiveY, cs.display.yColor, true);

  if (cs.display.showTicks) {
    ctx.lineWidth = 1;
    ctx.font = '10px sans-serif';
    for (const mark of tickMarks(cs)) {
      const w = localToWorld(mark.at, cs);
      const X = c.sx(w.x);
      const Y = c.sy(w.y);
      const color = mark.axis === 'x' ? cs.display.xColor : cs.display.yColor;
      ctx.strokeStyle = color;
      ctx.beginPath();
      if (mark.axis === 'x') {
        ctx.moveTo(X, Y - 4);
        ctx.lineTo(X, Y + 4);
      } else {
        ctx.moveTo(X - 4, Y);
        ctx.lineTo(X + 4, Y);
      }
      ctx.stroke();
      if (cs.display.showValues) {
        ctx.fillStyle = MUTED;
        ctx.textAlign = mark.axis === 'x' ? 'center' : 'right';
        ctx.textBaseline = mark.axis === 'x' ? 'top' : 'middle';
        ctx.fillText(
          `${mark.value < 0 ? '−' : ''}${formatTick(Math.abs(mark.value), cs.scale.unit)}`,
          X + (mark.axis === 'x' ? 0 : -7),
          Y + (mark.axis === 'x' ? 6 : 0)
        );
      }
    }
  }

  if (cs.display.showLabels) {
    ctx.font = '12px sans-serif';
    ctx.fillStyle = cs.display.xColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('X', c.sx(positiveX.x) + 12, c.sy(positiveX.y) - 10);
    ctx.fillStyle = cs.display.yColor;
    ctx.fillText('Y', c.sx(positiveY.x) - 10, c.sy(positiveY.y) - 10);
  }

  if (cs.display.showOrigin) {
    ctx.fillStyle = TEXT;
    ctx.beginPath();
    ctx.arc(c.sx(O.x), c.sy(O.y), 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = '11px sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.fillText('O', c.sx(O.x) - 6, c.sy(O.y) + 4);
    ctx.fillStyle = MUTED;
    ctx.textAlign = 'left';
    ctx.fillText(cs.name, c.sx(O.x) + 8, c.sy(O.y) + 4);
  }

  if (selected) drawHandles(c, cs);
}

function dot(c: CoordDrawCtx, p: Vec2Model, r: number, fill: string, ring = false): void {
  const { ctx } = c;
  ctx.beginPath();
  ctx.arc(c.sx(p.x), c.sy(p.y), r, 0, Math.PI * 2);
  if (ring) {
    ctx.strokeStyle = fill;
    ctx.lineWidth = 2;
    ctx.stroke();
  } else {
    ctx.fillStyle = fill;
    ctx.fill();
  }
}

function drawHandles(c: CoordDrawCtx, cs: CoordinateSystem): void {
  const { ctx } = c;
  const h = handles(cs);
  const O = c.sx(h.origin.x);
  const Y0 = c.sy(h.origin.y);
  ctx.fillStyle = '#fff';
  ctx.strokeStyle = '#185FA5';
  ctx.lineWidth = 1.4;
  ctx.fillRect(O - 5, Y0 - 5, 10, 10);
  ctx.strokeRect(O - 5, Y0 - 5, 10, 10);
  dot(c, h.xEnd, 5, cs.display.xColor);
  dot(c, h.yEnd, 5, cs.display.yColor);
  dot(c, h.rotate, 7, '#B45309', true);
  dot(c, h.rotate, 2.5, '#B45309');
}

/** 图层入口：多个坐标系按创建顺序绘制，选中的最后画（手柄在最上层） */
export function drawCoordinateSystems(c: CoordDrawCtx, systems: CoordinateSystem[], selectedId: string | null): void {
  for (const cs of systems) if (cs.id !== selectedId) drawOne(c, cs, false);
  const selected = systems.find((cs) => cs.id === selectedId);
  if (selected) drawOne(c, selected, true);
}

/** 两步创建时的预览：虚线 X 轴 + 自动生成的 Y 轴 + 角度标注 */
export function drawCoordDraft(c: CoordDrawCtx, draft: { origin: Vec2Model; rotation: number }): void {
  const { ctx } = c;
  const L = 3;
  const ex = { x: Math.cos(draft.rotation), y: Math.sin(draft.rotation) };
  const ey = { x: -ex.y, y: ex.x };
  const O = draft.origin;
  const lines: { p: Vec2Model; color: string }[] = [
    { p: { x: O.x + ex.x * L, y: O.y + ex.y * L }, color: '#2F6FD0' },
    { p: { x: O.x + ey.x * L, y: O.y + ey.y * L }, color: '#1D9E75' },
  ];
  ctx.save();
  ctx.setLineDash([6, 4]);
  ctx.lineWidth = 1.4;
  for (const l of lines) {
    ctx.strokeStyle = l.color;
    ctx.beginPath();
    ctx.moveTo(c.sx(O.x), c.sy(O.y));
    ctx.lineTo(c.sx(l.p.x), c.sy(l.p.y));
    ctx.stroke();
  }
  ctx.restore();
  ctx.fillStyle = '#185FA5';
  ctx.beginPath();
  ctx.arc(c.sx(O.x), c.sy(O.y), 4, 0, Math.PI * 2);
  ctx.fill();
  ctx.font = '11px sans-serif';
  ctx.fillStyle = TEXT;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(`X 轴 ${degrees(draft.rotation).toFixed(1)}° · 松开确认`, c.sx(O.x) + 10, c.sy(O.y) - 14);
}
