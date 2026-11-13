/**
 * 受力分析层：纯函数，只读 PhysicsSnapshot，不接触物理引擎，也不推测受力。
 *
 * 三种坐标系：
 *   world    世界直角坐标 x / y
 *   tangent  沿面 / 法向（斜面、轨道、任意接触面），法向取自接触求解结果
 *   radial   径向 / 切向（圆周运动），径向取自圆环解析约束
 *
 * 教学要点：向心力不是一种独立的力，而是「径向合力」的效果。
 * 所以受力图里永远不会出现一条叫「向心力」的箭头，只在坐标系公式里
 * 给出 ΣF_r = mv²/r。
 */
import {
  vadd,
  vdot,
  vlen,
  vscale,
  vunit,
  type AppliedForce,
  type CoordKind,
  type PhysicsBody,
  type PhysicsSnapshot,
  type Vec2,
} from './physics-state';

export interface CoordFrame {
  kind: 'world' | 'tangent' | 'radial';
  label: string;
  e1: Vec2;
  e1Symbol: string;
  e1Label: string;
  e2: Vec2;
  e2Symbol: string;
  e2Label: string;
  /** 斜面倾角（rad）：法向与竖直方向的夹角 */
  theta: number | null;
  radius: number | null;
  speed: number | null;
  formulas: string[];
  note: string;
}

const WORLD: CoordFrame = {
  kind: 'world',
  label: '水平 / 竖直坐标系',
  e1: { x: 1, y: 0 },
  e1Symbol: 'x',
  e1Label: '水平 x',
  e2: { x: 0, y: 1 },
  e2Symbol: 'y',
  e2Label: '竖直 y',
  theta: null,
  radius: null,
  speed: null,
  formulas: ['ΣFₓ = m·aₓ', 'ΣFᵧ = m·aᵧ', 'F = √(Fₓ² + Fᵧ²)'],
  note: '世界坐标系。所有力都按同一个基准分解，适合自由飞行、碰撞与一般平面运动。',
};

/** 接触法线取「法向力最大」的那个接触，避免角点处瞬时小接触把坐标轴带偏 */
function surfaceNormal(body: PhysicsBody): Vec2 | null {
  let best: Vec2 | null = null;
  let bestN = -1;
  for (const c of body.contacts) {
    if (c.normalForce > bestN) {
      bestN = c.normalForce;
      best = c.normal;
    }
  }
  return bestN > 1e-6 ? best : null;
}

export function resolveFrame(body: PhysicsBody, requested: CoordKind): CoordFrame {
  const want = requested === 'auto' ? (body.circular ? 'radial' : 'tangent') : requested;

  if (want === 'radial' && body.circular) {
    const c = body.circular;
    return {
      kind: 'radial',
      label: '径向 / 切向坐标系',
      e1: c.radial,
      e1Symbol: 'r',
      e1Label: '径向 r（背离圆心）',
      e2: c.tangential,
      e2Symbol: 't',
      e2Label: '切向 t（沿速度）',
      theta: c.theta,
      radius: c.radius,
      speed: c.speed,
      formulas: [
        'ΣFᵣ = −m·v²/r',
        'ΣFₜ = m·aₜ',
        'aᵣ = v²/r（指向圆心）',
      ],
      note: '向心力是径向合力的效果，不是独立的一种力：受力图只画真实作用力（重力、支持力…），不画「向心力」。',
    };
  }

  if (want === 'tangent') {
    const n = surfaceNormal(body);
    if (n) {
      let t: Vec2 = { x: -n.y, y: n.x };
      if (vdot(t, body.velocity) < -1e-9) t = vscale(t, -1);
      if (vlen(body.velocity) < 1e-6 && t.x < 0) t = vscale(t, -1);
      const theta = Math.acos(Math.max(-1, Math.min(1, n.y)));
      return {
        kind: 'tangent',
        label: '沿面 / 法向坐标系',
        e1: t,
        e1Symbol: '∥',
        e1Label: '沿面（切向）',
        e2: n,
        e2Symbol: '⊥',
        e2Label: '法向（离开接触面）',
        theta,
        radius: null,
        speed: null,
        formulas: [
          'G∥ = m·g·sinθ',
          'G⊥ = m·g·cosθ',
          'ΣF⊥ = 0，ΣF∥ = m·a∥',
        ],
        note: `法向由接触求解结果给出（倾角 θ ≈ ${((theta * 180) / Math.PI).toFixed(1)}°）；支持力不一定等于 mg·cosθ，有额外法向作用力时会不同。`,
      };
    }
  }

  return WORLD;
}

export interface Decomposition {
  c1: number;
  c2: number;
  v1: Vec2;
  v2: Vec2;
}

/** 把某个力（或合力）投影到坐标系的两根轴上，v1 + v2 严格等于原矢量 */
export function decompose(v: Vec2, frame: CoordFrame): Decomposition {
  const c1 = vdot(v, frame.e1);
  const c2 = vdot(v, frame.e2);
  return { c1, c2, v1: vscale(frame.e1, c1), v2: vscale(frame.e2, c2) };
}

export function sumForces(forces: AppliedForce[]): Vec2 {
  let out: Vec2 = { x: 0, y: 0 };
  for (const f of forces) out = vadd(out, f.vector);
  return out;
}

export function accFromNet(net: Vec2, mass: number): Vec2 {
  return mass > 1e-9 ? vscale(net, 1 / mass) : { x: 0, y: 0 };
}

/** 自动矢量比例：让最大的力约 72 px，且与画布的 px/m 比例完全无关 */
export function autoVectorScale(snapshot: PhysicsSnapshot | null, bodyId: string | null): number {
  if (!snapshot || !bodyId) return 6;
  const b = snapshot.bodies[bodyId];
  if (!b) return 6;
  let max = 0;
  for (const f of b.forces) max = Math.max(max, f.magnitude);
  max = Math.max(max, b.netMagnitude);
  if (max < 1e-6) return 6;
  return Math.max(0.35, Math.min(24, 72 / max));
}

/**
 * 矢量箭头在屏幕上的长度上限（CSS 像素）。
 * 所有箭头都按「px/N」或「px/(m/s)」绘制，单位与 px/m 无关，
 * 因此滚轮缩放、放大组件尺寸都不会改变箭头长度，也不会把画布撑满。
 */
export const MAX_ARROW_PX = 132;

/**
 * 物理量 → 屏幕像素增量，纯屏幕空间。
 *
 * 函数签名刻意不含 cam.scale / zoom / px-per-meter：
 * 缩放只改变箭头的起点（由画布的 sx/sy 负责），不改变 dx/dy。
 * y 轴取负号是因为物理 y 向上、画布 y 向下。
 * 超过上限时按比例整体缩短，保证同一物体上各力的长度比仍然成立。
 */
export function screenArrowDelta(vector: Vec2, pxPerUnit: number, maxPixels = MAX_ARROW_PX): Vec2 {
  const dx = vector.x * pxPerUnit;
  const dy = -vector.y * pxPerUnit;
  const len = Math.hypot(dx, dy);
  if (len <= maxPixels || len < 1e-9) return { x: dx, y: dy };
  const k = maxPixels / len;
  return { x: dx * k, y: dy * k };
}

/** 速度箭头的屏幕像素长度，只由速率决定，不含 cam.scale */
export function velocityArrowPixels(speed: number): number {
  return Math.min(96, 12 + speed * 9);
}

export function effectiveScale(
  snapshot: PhysicsSnapshot | null,
  bodyId: string | null,
  auto: boolean,
  manual: number,
  maxPixels = MAX_ARROW_PX
): number {
  let scale = auto ? autoVectorScale(snapshot, bodyId) : Math.max(0.05, manual);
  // 再按「最大力 × px/N ≤ 上限」收紧一次：整体缩放，保持各力之间的比例。
  // 碰撞瞬间接触力可达数千牛，旧实现的 0.35 下限会让箭头冲出画布。
  if (snapshot && bodyId) {
    const b = snapshot.bodies[bodyId];
    if (b) {
      let max = b.netMagnitude;
      for (const f of b.forces) max = Math.max(max, f.magnitude);
      if (max > 1e-6) scale = Math.min(scale, maxPixels / max);
    }
  }
  return Math.max(0.001, scale);
}

/** 角度 / 数值格式化：零力不显示角度，避免"0 N 指向 0°"这种误导 */
export function fmtAngle(f: AppliedForce): string {
  return f.angle === null ? '—' : `${f.angle.toFixed(0)}°`;
}

export function fmtSigned(v: number, digits = 2): string {
  const s = Math.abs(v) < 1e-9 ? 0 : v;
  return `${s >= 0 ? '+' : '−'}${Math.abs(s).toFixed(digits)}`;
}

export function dominantContactLabel(body: PhysicsBody): string {
  let label = '无接触';
  let best = -1;
  for (const c of body.contacts) {
    if (c.normalForce > best) {
      best = c.normalForce;
      label = c.otherLabel;
    }
  }
  return best > 1e-6 ? label : '无接触（空中）';
}

export { vlen, vunit };
