import type { Entity, EntityType, Scene, Vec2Model } from './types';
import { ENTITY_LABEL } from './params';
import { BLUEPRINT_BY_TYPE } from './extra-components';

let seq = 0;

export function uid(prefix: string): string {
  seq += 1;
  return `${prefix}-${seq}-${Math.random().toString(36).slice(2, 6)}`;
}

export const STYLE: Record<EntityType, { fill: string; stroke: string }> = {
  track: { fill: 'none', stroke: '#5F5E5A' },
  ring: { fill: 'none', stroke: '#5F5E5A' },
  arc: { fill: 'none', stroke: '#5F5E5A' },
  valley: { fill: 'none', stroke: '#5F5E5A' },
  rough: { fill: '#EFE9DA', stroke: '#8A877E' },
  block: { fill: '#E6F1FB', stroke: '#378ADD' },
  ball: { fill: '#E1F5EE', stroke: '#1D9E75' },
  wall: { fill: '#EDEAE1', stroke: '#8A877E' },
  ground: { fill: '#F1EFE8', stroke: '#5F5E5A' },
  incline: { fill: '#EAE7DC', stroke: '#5F5E5A' },
  spring: { fill: 'none', stroke: '#B45309' },
  rope: { fill: 'none', stroke: '#8A877E' },
  belt: { fill: '#E8E5DC', stroke: '#5F5E5A' },
};

/** 弹簧/绳的两端：A 为组件锚点，B 沿「方向」延伸「长度」 */
export function linkEnds(e: Entity): { a: Vec2Model; b: Vec2Model } {
  const len = num(e, 'length', 2);
  const ang = (num(e, 'angle', 0) * Math.PI) / 180;
  return { a: { x: e.x, y: e.y }, b: { x: e.x + len * Math.cos(ang), y: e.y + len * Math.sin(ang) } };
}

/**
 * 斜面的两端：A 为高端（组件位置），B 为低端。
 *
 * 下坡方向由 dir 决定：1＝坡向右下，-1＝坡向左下。
 * 倾角取的是与水平面的夹角（0~85°），和方向分开，含义始终一致。
 */
export function inclineEnds(e: Entity): { a: Vec2Model; b: Vec2Model } {
  const len = num(e, 'length', 5);
  const th = (num(e, 'angle', 30) * Math.PI) / 180;
  const dir = num(e, 'dir', 1) < 0 ? -1 : 1;
  return { a: { x: e.x, y: e.y }, b: { x: e.x + dir * len * Math.cos(th), y: e.y - len * Math.sin(th) } };
}

export function createEntity(type: EntityType, x: number, y: number): Entity {
  const base: Entity = {
    id: uid(type),
    type,
    name: ENTITY_LABEL[type],
    x,
    y,
    rotation: 0,
    style: { ...STYLE[type] },
    params: {},
  };

  if (type === 'track') {
    base.points = [
      { x: x - 2, y },
      { x: x + 2, y },
    ];
    base.params = { friction: 0.05 };
  }
  if (type === 'ring') {
    base.params = { radius: 1.2, wall: 'inner' };
  }
  if (type === 'arc') {
    base.params = { radius: 1.2, sweep: 180, opening: 'up', wall: 'inner', friction: 0 };
  }
  if (type === 'valley') {
    base.params = { halfWidth: 3, depth: 2, friction: 0 };
  }
  if (type === 'rough') {
    base.params = { length: 2, friction: 0.5 };
  }
  if (type === 'block') {
    base.params = {
      mass: 1,
      v0: 0,
      direction: 0,
      spin: false,
      friction: 0.3,
      width: 0.45,
      height: 0.32,
      restitution: 0.12,
    };
  }
  if (type === 'ball') {
    base.params = {
      mass: 0.5,
      v0: 0,
      direction: 0,
      spin: false,
      friction: 0.3,
      radius: 0.16,
      restitution: 0.65,
    };
  }
  if (type === 'wall') {
    base.params = { thickness: 0.3, height: 1.4, friction: 0.3 };
  }
  if (type === 'ground') {
    base.params = { width: 18, friction: 0.3 };
  }
  if (type === 'incline') {
    base.params = { dir: '1', angle: 30, length: 5, friction: 0.1 };
  }
  if (type === 'spring') {
    base.params = { length: 2, angle: 0, k: 20, damping: 0 };
  }
  if (type === 'rope') {
    base.params = { length: 2, angle: 0, rigid: false };
  }
  if (type === 'belt') {
    base.params = { length: 4, speed: 2, friction: 0.3 };
  }
  return base;
}

export function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function num(e: Entity, key: string, fallback = 0): number {
  const v = e.params[key];
  if (typeof v === 'number') return Number.isFinite(v) ? v : fallback;
  // 下拉框/输入框存下来的值可能是数字字符串，"1" 与 1 应当等价
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

export function str(e: Entity, key: string, fallback = ''): string {
  const v = e.params[key];
  return typeof v === 'string' ? v : fallback;
}

export function bool(e: Entity, key: string, fallback = false): boolean {
  const v = e.params[key];
  return typeof v === 'boolean' ? v : fallback;
}

/** 蓝图型组件的世界坐标点列：包围盒、命中、绘制共用同一份几何 */
export function blueprintPoints(e: Entity): Vec2Model[] | null {
  const bp = BLUEPRINT_BY_TYPE[e.type];
  return bp ? bp.geometry(e.params, e.x, e.y) : null;
}

const BLUEPRINT_TYPES: EntityType[] = ['arc', 'valley', 'rough'];

export function entityBounds(e: Entity): { minX: number; minY: number; maxX: number; maxY: number } {
  if (BLUEPRINT_TYPES.includes(e.type)) {
    const pts = blueprintPoints(e);
    if (pts?.length) {
      const xs = pts.map((p) => p.x);
      const ys = pts.map((p) => p.y);
      return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
    }
  }
  if (e.type === 'track' && e.points?.length) {
    const xs = e.points.map((p) => p.x);
    const ys = e.points.map((p) => p.y);
    return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
  }
  if (e.type === 'ring') {
    const r = num(e, 'radius', 1.2);
    return { minX: e.x - r, minY: e.y - r, maxX: e.x + r, maxY: e.y + r };
  }
  if (e.type === 'ball') {
    const r = num(e, 'radius', 0.16);
    return { minX: e.x - r, minY: e.y - r, maxX: e.x + r, maxY: e.y + r };
  }
  if (e.type === 'wall') {
    const t = num(e, 'thickness', 0.3) / 2;
    const h = num(e, 'height', 1.4) / 2;
    const a = (e.rotation * Math.PI) / 180;
    const ex = Math.abs(t * Math.cos(a)) + Math.abs(h * Math.sin(a));
    const ey = Math.abs(t * Math.sin(a)) + Math.abs(h * Math.cos(a));
    return { minX: e.x - ex, minY: e.y - ey, maxX: e.x + ex, maxY: e.y + ey };
  }
  if (e.type === 'belt') {
    const len = num(e, 'length', 4);
    return { minX: e.x, minY: e.y - 0.2, maxX: e.x + len, maxY: e.y + 0.1 };
  }
  if (e.type === 'ground') {
    const w = num(e, 'width', 18) / 2;
    return { minX: e.x - w, minY: e.y - 0.45, maxX: e.x + w, maxY: e.y + 0.1 };
  }
  if (e.type === 'incline') {
    const { a, b } = inclineEnds(e);
    return { minX: Math.min(a.x, b.x), minY: b.y, maxX: Math.max(a.x, b.x), maxY: a.y };
  }
  if (e.type === 'spring' || e.type === 'rope') {
    const { a, b } = linkEnds(e);
    return {
      minX: Math.min(a.x, b.x) - 0.1,
      minY: Math.min(a.y, b.y) - 0.1,
      maxX: Math.max(a.x, b.x) + 0.1,
      maxY: Math.max(a.y, b.y) + 0.1,
    };
  }
  const w = num(e, 'width', 0.45) / 2;
  const h = num(e, 'height', 0.32) / 2;
  return { minX: e.x - w, minY: e.y - h, maxX: e.x + w, maxY: e.y + h };
}

export function createDefaultScene(): Scene {
  const slope = Math.atan2(4.2 - 7.5, 5 - 1);
  const blockCenterX = 1.6;
  const blockCenterY = 7.5 + (blockCenterX - 1) * ((4.2 - 7.5) / 4);
  const nx = Math.sin(-slope);
  const ny = Math.cos(-slope);

  const slopeTrack: Entity = {
    id: uid('track'),
    type: 'track',
    name: '斜面',
    x: 0,
    y: 0,
    rotation: 0,
    points: [
      { x: 1, y: 7.5 },
      { x: 5, y: 4.2 },
    ],
    params: { friction: 0.04 },
    style: { ...STYLE.track },
  };

  const flatTrack: Entity = {
    id: uid('track'),
    type: 'track',
    name: '平轨',
    x: 0,
    y: 0,
    rotation: 0,
    points: [
      { x: 5, y: 4.2 },
      { x: 11.6, y: 4.2 },
    ],
    params: { friction: 0.04 },
    style: { ...STYLE.track },
  };

  const wall: Entity = {
    id: uid('wall'),
    type: 'wall',
    name: '挡板',
    x: 11.68,
    y: 4.9,
    rotation: 0,
    params: { thickness: 0.3, height: 1.4, friction: 0.3 },
    style: { ...STYLE.wall },
  };

  const block: Entity = {
    id: uid('block'),
    type: 'block',
    name: '滑块',
    x: blockCenterX + nx * 0.17,
    y: blockCenterY + ny * 0.17,
    rotation: (slope * 180) / Math.PI,
    params: {
      mass: 1,
      v0: 0,
      direction: 0,
      spin: false,
      friction: 0.3,
      width: 0.45,
      height: 0.32,
      restitution: 0.12,
    },
    style: { ...STYLE.block },
  };

  const ring: Entity = {
    id: uid('ring'),
    type: 'ring',
    name: '竖直圆环',
    x: 15.4,
    y: 5.4,
    rotation: 0,
    params: { radius: 1.2, wall: 'inner' },
    style: { ...STYLE.ring },
  };

  const ball: Entity = {
    id: uid('ball'),
    type: 'ball',
    name: '小球',
    x: 15.4,
    y: 5.4 - 1.2 + 0.16,
    rotation: 0,
    params: {
      mass: 0.5,
      v0: 8,
      direction: 0,
      spin: false,
      friction: 0.3,
      radius: 0.16,
      restitution: 0.65,
    },
    style: { ...STYLE.ball },
  };

  return {
    schemaVersion: '1.0',
    meta: { name: '斜面滑行 + 竖直圆环临界' },
    world: { gravity: 9.8, fixedStep: 1 / 240 },
    entities: [slopeTrack, flatTrack, wall, block, ring, ball],
  };
}

export function hitTest(scene: Scene, p: Vec2Model, tolerance = 0.18): Entity | null {
  for (let i = scene.entities.length - 1; i >= 0; i -= 1) {
    const e = scene.entities[i];
    if (e.type === 'track' && e.points?.length) {
      for (let k = 0; k < e.points.length - 1; k += 1) {
        if (distanceToSegment(p, e.points[k], e.points[k + 1]) < tolerance) return e;
      }
      continue;
    }
    if (BLUEPRINT_TYPES.includes(e.type)) {
      const pts = blueprintPoints(e);
      if (pts) {
        for (let k = 0; k < pts.length - 1; k += 1) {
          if (distanceToSegment(p, pts[k], pts[k + 1]) < tolerance) return e;
        }
        continue;
      }
    }
    if (e.type === 'ring') {
      const r = num(e, 'radius', 1.2);
      const d = Math.hypot(p.x - e.x, p.y - e.y);
      if (Math.abs(d - r) < tolerance) return e;
      continue;
    }
    const b = entityBounds(e);
    if (p.x >= b.minX - tolerance && p.x <= b.maxX + tolerance && p.y >= b.minY - tolerance && p.y <= b.maxY + tolerance) {
      return e;
    }
  }
  return null;
}

export function nearestOnSegment(p: Vec2Model, a: Vec2Model, b: Vec2Model): Vec2Model {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return { x: a.x, y: a.y };
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return { x: a.x + t * dx, y: a.y + t * dy };
}

export function distanceToSegment(p: Vec2Model, a: Vec2Model, b: Vec2Model): number {
  const q = nearestOnSegment(p, a, b);
  return Math.hypot(p.x - q.x, p.y - q.y);
}

/**
 * 点到「可连接表面」的最近点。
 * 轨道用已经焊接/倒角后的路径（与物理碰撞面一致），其余按各自的碰撞几何取点。
 * 返回 null 表示该类型不提供可连接表面（滑块/小球走刚体吸附，弹簧/绳不互相连接）。
 */
export function nearestPointOnEntity(
  e: Entity,
  p: Vec2Model,
  paths: Vec2Model[][] = []
): Vec2Model | null {
  if (e.type === 'track') {
    const list = paths.length ? paths : e.points ? [e.points] : [];
    let best: Vec2Model | null = null;
    let bestD = Infinity;
    for (const pts of list) {
      for (let i = 0; i < pts.length - 1; i += 1) {
        const q = nearestOnSegment(p, pts[i], pts[i + 1]);
        const d = Math.hypot(p.x - q.x, p.y - q.y);
        if (d < bestD) {
          bestD = d;
          best = q;
        }
      }
    }
    return best;
  }
  if (e.type === 'incline') {
    const { a, b } = inclineEnds(e);
    return nearestOnSegment(p, a, b);
  }
  if (e.type === 'ground') {
    const w = num(e, 'width', 18) / 2;
    return nearestOnSegment(p, { x: e.x - w, y: e.y }, { x: e.x + w, y: e.y });
  }
  if (e.type === 'belt') {
    const len = num(e, 'length', 4);
    return nearestOnSegment(p, { x: e.x, y: e.y }, { x: e.x + len, y: e.y });
  }
  if (e.type === 'wall') {
    const hx = num(e, 'thickness', 0.3) / 2;
    const hy = num(e, 'height', 1.4) / 2;
    const ang = (e.rotation * Math.PI) / 180;
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    const dx = p.x - e.x;
    const dy = p.y - e.y;
    const lx = dx * c + dy * s;
    const ly = -dx * s + dy * c;
    const qx = Math.max(-hx, Math.min(hx, lx));
    const qy = Math.max(-hy, Math.min(hy, ly));
    return { x: e.x + qx * c - qy * s, y: e.y + qx * s + qy * c };
  }
  if (e.type === 'ring') {
    const r = num(e, 'radius', 1.2);
    const dx = p.x - e.x;
    const dy = p.y - e.y;
    const d = Math.hypot(dx, dy);
    if (d < 1e-9) return { x: e.x + r, y: e.y };
    return { x: e.x + (dx / d) * r, y: e.y + (dy / d) * r };
  }
  if (BLUEPRINT_TYPES.includes(e.type)) {
    const pts = blueprintPoints(e);
    if (!pts || pts.length < 2) return null;
    let best = pts[0];
    let bestD = Infinity;
    for (let i = 0; i < pts.length - 1; i += 1) {
      const q = nearestOnSegment(p, pts[i], pts[i + 1]);
      const d = Math.hypot(p.x - q.x, p.y - q.y);
      if (d < bestD) {
        bestD = d;
        best = q;
      }
    }
    return best;
  }
  return null;
}
