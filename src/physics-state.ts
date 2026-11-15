/**
 * 统一物理状态模型。
 *
 * 这是物理引擎、状态快照、受力分析、画布渲染四者之间唯一的「数据契约」：
 *   - 力只能由物理引擎（含约束求解器）产生，分析层不再根据位置反推支持力；
 *   - 每个计算步长产出一份 PhysicsSnapshot，画面、时间轴、受力分析都只读它；
 *   - 快照是纯数据（无 Planck 对象引用），可以回放、比较、导出。
 *
 * 坐标约定：世界坐标 x 向右、y 向上，力单位 N，角度为与 +x 轴的逆时针夹角（°）。
 */
import type { BodyState } from './types';

export interface Vec2 {
  x: number;
  y: number;
}

export const vec = (x = 0, y = 0): Vec2 => ({ x, y });
export const vadd = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });
export const vsub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
export const vscale = (a: Vec2, k: number): Vec2 => ({ x: a.x * k, y: a.y * k });
export const vdot = (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y;
export const vlen = (a: Vec2): number => Math.hypot(a.x, a.y);
export const vneg = (a: Vec2): Vec2 => ({ x: -a.x, y: -a.y });
export const vunit = (a: Vec2): Vec2 => {
  const d = vlen(a);
  return d > 1e-12 ? { x: a.x / d, y: a.y / d } : { x: 0, y: 0 };
};
/** 与 +x 轴的逆时针夹角（°）；零矢量返回 null */
export const vangle = (a: Vec2): number | null => {
  if (vlen(a) < 1e-9) return null;
  let deg = (Math.atan2(a.y, a.x) * 180) / Math.PI;
  if (deg < 0) deg += 360;
  return deg;
};

export type ForceType =
  | 'gravity'
  | 'normal'
  | 'friction'
  | 'tension'
  | 'spring'
  | 'electric'
  | 'external';

export interface ForceMeta {
  symbol: string;
  label: string;
  color: string;
}

/** 力的显示元数据。颜色只用于区分力，物体本身另有配色。 */
export const FORCE_META: Record<ForceType, ForceMeta> = {
  gravity: { symbol: 'G', label: '重力', color: '#C2410C' },
  normal: { symbol: 'N', label: '支持力', color: '#185FA5' },
  friction: { symbol: 'f', label: '摩擦力', color: '#7C3AED' },
  tension: { symbol: 'T', label: '绳 / 杆作用力', color: '#0F766E' },
  spring: { symbol: 'Fₛ', label: '弹簧弹力', color: '#B45309' },
  electric: { symbol: 'F电', label: '电场力', color: '#0891B2' },
  external: { symbol: 'F', label: '外力', color: '#DB2777' },
};

/** 力的类型排序：受力列表按重力 → 支持力 → 摩擦 → 弹簧 → 张力 → 电磁力 → 外力 */
const FORCE_ORDER: ForceType[] = [
  'gravity',
  'normal',
  'friction',
  'spring',
  'tension',
  'electric',
  'external',
];
export const forceOrder = (t: ForceType): number => FORCE_ORDER.indexOf(t);

export interface AppliedForce {
  id: string;
  type: ForceType;
  symbol: string;
  label: string;
  /** 世界坐标系下的力矢量（N） */
  vector: Vec2;
  magnitude: number;
  /** 与 +x 轴逆时针夹角（°）；零力为 null */
  angle: number | null;
  /** 真实作用点（世界坐标，m）。质点受力图统一从质心画，作用点留作力矩分析 */
  applicationPoint: Vec2;
  sourceId?: string;
  sourceLabel?: string;
}

export function makeForce(
  id: string,
  type: ForceType,
  vector: Vec2,
  applicationPoint: Vec2,
  opts: { sourceId?: string; sourceLabel?: string; symbol?: string; label?: string } = {}
): AppliedForce {
  const meta = FORCE_META[type];
  const magnitude = vlen(vector);
  return {
    id,
    type,
    symbol: opts.symbol ?? meta.symbol,
    label: opts.label ?? meta.label,
    vector: { ...vector },
    magnitude,
    angle: vangle(vector),
    applicationPoint: { ...applicationPoint },
    sourceId: opts.sourceId,
    sourceLabel: opts.sourceLabel,
  };
}

/** 接触约束的求解结果：法向支持力与切向摩擦力的来源 */
export interface ContactState {
  id: string;
  /** 这个接触力作用在哪个物体上 */
  bodyId: string;
  /** 接触另一方（组件 id）；固定面可能是合成路径，取该段所属组件 */
  otherId: string | null;
  otherLabel: string;
  /** 接触点（世界坐标，m） */
  point: Vec2;
  /** 作用在 body 上的法向力方向（单位向量） */
  normal: Vec2;
  /** 作用在 body 上的摩擦切向（单位向量），frictionForce 有符号 */
  tangent: Vec2;
  /** 法向力大小（N，恒 ≥ 0） */
  normalForce: number;
  /** 沿 tangent 的有符号摩擦力（N） */
  frictionForce: number;
  mu: number;
  kind: 'surface' | 'body';
}

/**
 * 一次碰撞事件：post-solve 的法向冲量显著大于稳态支持力冲量（mg·dt）时判定。
 * 接触冲量本身仍走 ContactState 的连续力；这里只挑出「撞了一下」的瞬时事件，
 * 供画布碰撞特效与碰撞前后速度读数使用。
 */
export interface ImpactEvent {
  /** 去重键：步号 + 物体 + 接触对，同一事件在重放时不会重复触发特效 */
  key: string;
  /** 受冲击的物体 */
  bodyId: string;
  otherId: string | null;
  otherLabel: string;
  /** 碰撞点（世界坐标） */
  point: Vec2;
  /** 作用在 body 上的冲量方向（单位向量） */
  normal: Vec2;
  /** 法向冲量（N·s） */
  impulse: number;
  /** 受冲击物体质量（kg） */
  mass: number;
  /** 碰撞前 / 后沿冲量方向的速度分量（m/s，含符号） */
  speedBefore: number;
  speedAfter: number;
  /** 该物体整体动能变化（J，负 = 损失） */
  energyDelta: number;
  kind: 'surface' | 'body';
}

export type AttachKind = 'body' | 'surface' | 'world';

export interface LinkEndViewData {
  x: number;
  y: number;
  attached: boolean;
  kind: AttachKind;
  bodyId: string | null;
  near: boolean;
}

export interface LinkViewData {
  a: LinkEndViewData;
  b: LinkEndViewData;
}

/** 连接件在这一瞬间的约束状态（弹簧形变量、绳/杆作用力） */
export interface LinkState extends LinkViewData {
  id: string;
  type: 'spring' | 'rope';
  /** 当前长度、自然长度、形变量（m）、沿 a→b 的有符号力（N） */
  length: number;
  restLength: number;
  extension: number;
  force: number;
  /** 绳/杆的松弛量（m）：>0 表示没绷紧、张力恒为 0 */
  slack: number;
}

/** 圆周运动：径向 / 切向坐标系所需信息 */
export interface CircularMotion {
  center: Vec2;
  radius: number;
  /** 由圆心指向物体（单位） */
  radial: Vec2;
  /** 与当前速度同向的切向（单位） */
  tangential: Vec2;
  speed: number;
  theta: number;
  omega: number;
  contact: boolean;
}

export interface PhysicsBody {
  id: string;
  name: string;
  type: 'block' | 'ball';
  mass: number;
  position: Vec2;
  velocity: Vec2;
  /** 由积分器前后速度差实测得到（m/s²） */
  acceleration: Vec2;
  rotation: number;
  angularVelocity: number;
  isStatic: boolean;
  friction: number;
  restitution: number;
  /** 当前实际作用在物体上的全部力 */
  forces: AppliedForce[];
  /** 当前接触约束 */
  contacts: ContactState[];
  /** 所有力的矢量和 */
  netForce: Vec2;
  netMagnitude: number;
  /** 由合力反推的加速度 a = ΣF/m，与画出来的箭头严格自洽 */
  theoreticalAcceleration: Vec2;
  /** 处于圆周约束时非空；否则按斜面 / 世界坐标分析 */
  circular: CircularMotion | null;
}

export interface PhysicsSnapshot {
  /** 第几个物理步长（t = index · fixedStep） */
  index: number;
  timestamp: number;
  fixedStep: number;
  gravity: number;
  bodies: Record<string, PhysicsBody>;
  /** 与 bodies[id].forces 指向同一批数组，便于按物体索引 */
  forces: Record<string, AppliedForce[]>;
  contacts: ContactState[];
  /** 本步发生的碰撞事件（可能为空数组）；时间轴回放时逐帧携带 */
  impacts: ImpactEvent[];
  links: Record<string, LinkState>;
  /** 接触约束是否已经过求解器（t=0 由一次「求解探针」得到，见 physics.ts） */
  solved: boolean;
}

export type FbdView = 'actual' | 'decompose' | 'net';
export type CoordKind = 'auto' | 'world' | 'tangent' | 'radial';

export interface FbdSettings {
  enabled: boolean;
  view: FbdView;
  /** 在「力的分解」视图中被分解的那个力 */
  selectedForceId: string | null;
  coord: CoordKind;
  showAllForces: boolean;
  showNet: boolean;
  showComponents: boolean;
  showAxes: boolean;
  showLabels: boolean;
  showValues: boolean;
  autoScale: boolean;
  /** 屏幕像素 / 牛顿。刻意与物理世界的 px/m 比例解耦 */
  vectorScale: number;
}

export const defaultFbdSettings = (): FbdSettings => ({
  enabled: false,
  view: 'actual',
  selectedForceId: null,
  coord: 'auto',
  showAllForces: true,
  showNet: false,
  showComponents: true,
  showAxes: true,
  showLabels: true,
  showValues: true,
  autoScale: true,
  vectorScale: 6,
});

/** 把快照投影回旧的 BodyState 视图，保证原有读数 / 画布 / 属性面板全部来自同一帧 */
export function bodyStatesOf(s: PhysicsSnapshot | null): Record<string, BodyState> {
  const out: Record<string, BodyState> = {};
  if (!s) return out;
  for (const [id, b] of Object.entries(s.bodies)) {
    out[id] = {
      x: b.position.x,
      y: b.position.y,
      angle: b.rotation,
      vx: b.velocity.x,
      vy: b.velocity.y,
    };
  }
  return out;
}

/** 从快照的 links 还原画布需要的连接视图 */
export function linkViewsOf(s: PhysicsSnapshot | null): Record<string, LinkViewData> {
  const out: Record<string, LinkViewData> = {};
  if (!s) return out;
  for (const [id, l] of Object.entries(s.links)) {
    out[id] = { a: l.a, b: l.b };
  }
  return out;
}
