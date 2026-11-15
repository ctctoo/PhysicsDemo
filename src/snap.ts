import type { Entity, Scene, Vec2Model } from './types';
import { blueprintPoints, inclineEnds, linkEnds, num } from './scene';
import { isSurfaceBlueprint } from './extra-components';

export type SnapKind = 'endpoint' | 'surface' | 'align' | 'grid';

export interface SnapResult {
  dx: number;
  dy: number;
  kind: SnapKind | null;
  marker: Vec2Model | null;
  guideX: number | null;
  guideY: number | null;
}

export const EMPTY_SNAP: SnapResult = { dx: 0, dy: 0, kind: null, marker: null, guideX: null, guideY: null };

/**
 * 阈值按屏幕像素定义，再换算成世界距离：
 * 放大时阈值自动变小（不会误吸），缩小时变大（仍然吸得住）。
 */
const PX = { endpoint: 13, surface: 10, align: 9, grid: 8 };
const HYSTERESIS = 1.6;

interface Segment {
  a: Vec2Model;
  b: Vec2Model;
}

export interface SnapTargets {
  endpoints: Vec2Model[];
  centers: Vec2Model[];
  segments: Segment[];
}

export interface SnapContext {
  targets: SnapTargets;
  /** 每米多少像素 */
  scale: number;
  grid: number;
  enabled: boolean;
  /** 上一次吸附结果，用于滞回（避免阈值边缘抖动） */
  last?: { point: Vec2Model; kind: SnapKind } | null;
}

/** 收集一次拖拽期间的吸附目标（对象数量很小，逐帧重算即可） */
export function collectTargets(scene: Scene, excludeId: string, paths: Vec2Model[][]): SnapTargets {
  const endpoints: Vec2Model[] = [];
  const centers: Vec2Model[] = [];
  const segments: Segment[] = [];

  for (const e of scene.entities) {
    if (e.id === excludeId) continue;
    if (e.type === 'track' && e.points && e.points.length >= 2) {
      endpoints.push(e.points[0], e.points[e.points.length - 1]);
    } else if (e.type === 'spring' || e.type === 'rope') {
      const { a, b } = linkEnds(e);
      endpoints.push(a, b);
    } else if (e.type === 'block' || e.type === 'ball') {
      // 只有"可移动物体"的中心对齐才有意义（挡板/圆环的中心是几何中心，不对齐）
      centers.push({ x: e.x, y: e.y });
    }

    if (e.type === 'incline') {
      const { a, b } = inclineEnds(e);
      segments.push({ a, b });
    } else if (e.type === 'ground') {
      const w = num(e, 'width', 18) / 2;
      // 左右两端也是画面上的边缘，能和半圆环/轨道端头对上
      endpoints.push({ x: e.x - w, y: e.y }, { x: e.x + w, y: e.y });
      segments.push({ a: { x: e.x - w, y: e.y }, b: { x: e.x + w, y: e.y } });
    } else if (e.type === 'block') {
      // 顶面可站人：让"把滑块叠到木板上"能精确落位
      const w = num(e, 'width', 0.45) / 2;
      const h = num(e, 'height', 0.32) / 2;
      segments.push({ a: { x: e.x - w, y: e.y + h }, b: { x: e.x + w, y: e.y + h } });
    } else if (e.type === 'wall') {
      const t = num(e, 'thickness', 0.3) / 2;
      const h = num(e, 'height', 1.4) / 2;
      segments.push({ a: { x: e.x - t, y: e.y + h }, b: { x: e.x + t, y: e.y + h } });
    } else if (e.type === 'belt') {
      const len = num(e, 'length', 4);
      endpoints.push({ x: e.x, y: e.y }, { x: e.x + len, y: e.y });
      segments.push({ a: { x: e.x, y: e.y }, b: { x: e.x + len, y: e.y } });
    }

    // 蓝图型表面组件（半圆环 / V 形谷 / 粗糙段 / 抛物线轨 / 台阶）：端点与表面都可作为吸附目标，
    // 否则拖组件到新表面上不会对齐，弹簧端点也挂不上去。
    // 场区与单摆不是可站立表面，不参与吸附。
    if (isSurfaceBlueprint(e.type)) {
      const bpPts = blueprintPoints(e);
      if (bpPts && bpPts.length >= 2) {
        endpoints.push(bpPts[0], bpPts[bpPts.length - 1]);
        for (let i = 0; i < bpPts.length - 1; i += 1) {
          segments.push({ a: bpPts[i], b: bpPts[i + 1] });
        }
      }
    }
  }

  for (const p of paths) {
    for (let i = 0; i < p.length - 1; i += 1) segments.push({ a: p[i], b: p[i + 1] });
  }

  return { endpoints, centers, segments };
}

function pxToWorld(px: number, scale: number): number {
  return px / Math.max(1, scale);
}

function dist(a: Vec2Model, b: Vec2Model): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** 点到线段的最近点 */
function closestOnSegment(p: Vec2Model, s: Segment): { point: Vec2Model; dist: number } {
  const dx = s.b.x - s.a.x;
  const dy = s.b.y - s.a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-9) return { point: { ...s.a }, dist: dist(p, s.a) };
  let t = ((p.x - s.a.x) * dx + (p.y - s.a.y) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const q = { x: s.a.x + t * dx, y: s.a.y + t * dy };
  return { point: q, dist: dist(p, q) };
}

function keepHysteresis(ctx: SnapContext, p: Vec2Model): SnapResult | null {
  if (!ctx.last) return null;
  const limit = pxToWorld(PX[ctx.last.kind] * HYSTERESIS, ctx.scale);
  if (dist(p, ctx.last.point) <= limit) {
    return {
      dx: ctx.last.point.x - p.x,
      dy: ctx.last.point.y - p.y,
      kind: ctx.last.kind,
      marker: ctx.last.point,
      guideX: null,
      guideY: null,
    };
  }
  return null;
}

/** 顶点/单点拖拽：端点优先，其次网格（逐轴） */
export function snapVertex(ctx: SnapContext, p: Vec2Model): SnapResult {
  if (!ctx.enabled) return EMPTY_SNAP;

  const hold = keepHysteresis(ctx, p);
  if (hold) return hold;

  let best: { point: Vec2Model; d: number } | null = null;
  for (const q of ctx.targets.endpoints) {
    const d = dist(p, q);
    if (!best || d < best.d) best = { point: q, d };
  }
  if (best && best.d <= pxToWorld(PX.endpoint, ctx.scale)) {
    return {
      dx: best.point.x - p.x,
      dy: best.point.y - p.y,
      kind: 'endpoint',
      marker: { ...best.point },
      guideX: null,
      guideY: null,
    };
  }

  if (ctx.grid > 0) {
    const gx = Math.round(p.x / ctx.grid) * ctx.grid;
    const gy = Math.round(p.y / ctx.grid) * ctx.grid;
    const nearX = Math.abs(gx - p.x) <= pxToWorld(PX.grid, ctx.scale);
    const nearY = Math.abs(gy - p.y) <= pxToWorld(PX.grid, ctx.scale);
    if (nearX || nearY) {
      return {
        dx: nearX ? gx - p.x : 0,
        dy: nearY ? gy - p.y : 0,
        kind: 'grid',
        marker: { x: nearX ? gx : p.x, y: nearY ? gy : p.y },
        guideX: null,
        guideY: null,
      };
    }
  }

  return EMPTY_SNAP;
}

/**
 * 单个自由端点（弹簧/绳的两端）：
 * 端点优先（接另一条轨道/连接件）→ 贴到部件表面 → 与可动物体中心对齐 → 网格。
 * 与整体拖拽的区别：这里吸附的是「点」本身，不区分底边/顶边。
 */
export function snapPoint(ctx: SnapContext, p: Vec2Model): SnapResult {
  if (!ctx.enabled) return EMPTY_SNAP;

  const hold = keepHysteresis(ctx, p);
  if (hold) return hold;

  let best: { point: Vec2Model; d: number } | null = null;
  for (const q of ctx.targets.endpoints) {
    const d = dist(p, q);
    if (!best || d < best.d) best = { point: q, d };
  }
  if (best && best.d <= pxToWorld(PX.endpoint, ctx.scale)) {
    return {
      dx: best.point.x - p.x,
      dy: best.point.y - p.y,
      kind: 'endpoint',
      marker: { ...best.point },
      guideX: null,
      guideY: null,
    };
  }

  let near: { point: Vec2Model; d: number } | null = null;
  for (const s of ctx.targets.segments) {
    const c = closestOnSegment(p, s);
    if (!near || c.dist < near.d) near = { point: c.point, d: c.dist };
  }
  if (near && near.d <= pxToWorld(PX.surface, ctx.scale)) {
    return {
      dx: near.point.x - p.x,
      dy: near.point.y - p.y,
      kind: 'surface',
      marker: { ...near.point },
      guideX: null,
      guideY: null,
    };
  }

  let align: { point: Vec2Model; d: number } | null = null;
  for (const c of ctx.targets.centers) {
    const d = dist(p, c);
    if (!align || d < align.d) align = { point: c, d };
  }
  if (align && align.d <= pxToWorld(PX.align, ctx.scale)) {
    return {
      dx: align.point.x - p.x,
      dy: align.point.y - p.y,
      kind: 'align',
      marker: { ...align.point },
      guideX: null,
      guideY: null,
    };
  }

  if (ctx.grid > 0) {
    const gx = Math.round(p.x / ctx.grid) * ctx.grid;
    const gy = Math.round(p.y / ctx.grid) * ctx.grid;
    const nearX = Math.abs(gx - p.x) <= pxToWorld(PX.grid, ctx.scale);
    const nearY = Math.abs(gy - p.y) <= pxToWorld(PX.grid, ctx.scale);
    if (nearX || nearY) {
      return {
        dx: nearX ? gx - p.x : 0,
        dy: nearY ? gy - p.y : 0,
        kind: 'grid',
        marker: { x: nearX ? gx : p.x, y: nearY ? gy : p.y },
        guideX: null,
        guideY: null,
      };
    }
  }

  return EMPTY_SNAP;
}

/**
 * 整体拖拽：
 * 轨道 / 蓝图组件 → 端点对端点（拼轨道、对齐半圆环边缘）；
 * 其他组件 → 底面贴轨道/斜面/地面（surface）→ 与其他组件中心对齐（align）→ 网格。
 *
 * `anchors` 用来表达「不带 points 但有关键边缘」的组件（半圆环 / V 形谷 / 粗糙段 / 斜面）：
 * 它们的开口两端就是画面上看到的边缘，拖整块时应能吸到别的端点或表面上。
 */
export function snapEntity(
  ctx: SnapContext,
  want: Vec2Model,
  opts: { points?: Vec2Model[] | null; anchors?: Vec2Model[] | null; halfHeight?: number } = {}
): SnapResult {
  if (!ctx.enabled) return EMPTY_SNAP;

  const anchors = opts.anchors?.length ? opts.anchors : null;
  const probe = opts.points?.length ? opts.points[0] : anchors ? anchors[0] : want;
  const hold = keepHysteresis(ctx, probe);
  if (hold) return hold;

  // 1) 轨道：端点对端点
  if (opts.points && opts.points.length >= 2) {
    let best: { d: number; dx: number; dy: number; point: Vec2Model } | null = null;
    for (const p of [opts.points[0], opts.points[opts.points.length - 1]]) {
      for (const q of ctx.targets.endpoints) {
        const d = dist(p, q);
        if (!best || d < best.d) best = { d, dx: q.x - p.x, dy: q.y - p.y, point: q };
      }
    }
    if (best && best.d <= pxToWorld(PX.endpoint, ctx.scale)) {
      return { dx: best.dx, dy: best.dy, kind: 'endpoint', marker: { ...best.point }, guideX: null, guideY: null };
    }
  } else if (anchors) {
    // 1b) 蓝图组件：边缘端点先找别的端点
    let best: { d: number; from: Vec2Model; point: Vec2Model } | null = null;
    for (const p of anchors) {
      for (const q of ctx.targets.endpoints) {
        const d = dist(p, q);
        if (!best || d < best.d) best = { d, from: p, point: q };
      }
    }
    if (best && best.d <= pxToWorld(PX.endpoint, ctx.scale)) {
      return {
        dx: best.point.x - best.from.x,
        dy: best.point.y - best.from.y,
        kind: 'endpoint',
        marker: { ...best.point },
        guideX: null,
        guideY: null,
      };
    }

    // 1c) 找不到端点就贴到目标表面（边缘贴轨道/地面/斜面）
    let near: { d: number; from: Vec2Model; point: Vec2Model } | null = null;
    for (const p of anchors) {
      for (const s of ctx.targets.segments) {
        const c = closestOnSegment(p, s);
        if (!near || c.dist < near.d) near = { d: c.dist, from: p, point: c.point };
      }
    }
    if (near && near.d <= pxToWorld(PX.surface, ctx.scale)) {
      return {
        dx: near.point.x - near.from.x,
        dy: near.point.y - near.from.y,
        kind: 'surface',
        marker: { ...near.point },
        guideX: null,
        guideY: null,
      };
    }
  } else {
    // 2) 底面贴表面
    const bottom = { x: want.x, y: want.y - (opts.halfHeight ?? 0) };
    let best: { d: number; point: Vec2Model } | null = null;
    for (const s of ctx.targets.segments) {
      const c = closestOnSegment(bottom, s);
      if (!best || c.dist < best.d) best = { d: c.dist, point: c.point };
    }
    if (best && best.d <= pxToWorld(PX.surface, ctx.scale)) {
      return {
        dx: best.point.x - bottom.x,
        dy: best.point.y - bottom.y,
        kind: 'surface',
        marker: { ...best.point },
        guideX: null,
        guideY: null,
      };
    }

    // 3) 中心对齐（逐轴，可同时给出参考线）
    let dx = 0;
    let dy = 0;
    let guideX: number | null = null;
    let guideY: number | null = null;
    let bestX = pxToWorld(PX.align, ctx.scale);
    let bestY = bestX;

    for (const c of ctx.targets.centers) {
      const ddx = Math.abs(c.x - want.x);
      if (ddx <= bestX) {
        bestX = ddx;
        dx = c.x - want.x;
        guideX = c.x;
      }
      const ddy = Math.abs(c.y - want.y);
      if (ddy <= bestY) {
        bestY = ddy;
        dy = c.y - want.y;
        guideY = c.y;
      }
    }
    if (guideX !== null || guideY !== null) {
      return { dx, dy, kind: 'align', marker: null, guideX, guideY };
    }
  }

  // 4) 网格
  if (ctx.grid > 0) {
    const gx = Math.round(want.x / ctx.grid) * ctx.grid;
    const gy = Math.round(want.y / ctx.grid) * ctx.grid;
    const nearX = Math.abs(gx - want.x) <= pxToWorld(PX.grid, ctx.scale);
    const nearY = Math.abs(gy - want.y) <= pxToWorld(PX.grid, ctx.scale);
    if (nearX || nearY) {
      return {
        dx: nearX ? gx - want.x : 0,
        dy: nearY ? gy - want.y : 0,
        kind: 'grid',
        marker: { x: nearX ? gx : want.x, y: nearY ? gy : want.y },
        guideX: null,
        guideY: null,
      };
    }
  }

  return EMPTY_SNAP;
}
