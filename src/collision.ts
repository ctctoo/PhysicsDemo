/**
 * 碰撞参数的归属规则。
 *
 * 物理层（pre-solve 接触层）与属性面板（显示"实际生效值"）共用这一份实现，
 * 保证界面告诉用户的和仿真里算的永远是同一个值。
 *
 * 规则只有两条：
 *   摩擦 μ
 *     1. 物体 ↔ 固定面：取固定面的 μ（固定面是"地面"，摩擦属于地面）
 *     2. 物体 ↔ 物体：取 √(μ₁μ₂)，两边设成相同值即等于课本那个 μ
 *   恢复系数 e
 *     1. 物体 ↔ 固定面：固定面是刚体、质量无穷大，不参与取值 → 用物体自己的 e
 *     2. 物体 ↔ 物体：取两者较大值（课本里两球同种材质时设成相同值即可）
 *     3. 例外：缓冲垫这类"面自己规定回弹"的组件带 eOverride，用了它就以它为准
 */

export type FixtureKind = 'surface' | 'body';

export interface CollideTag {
  kind: FixtureKind;
  /** 接触面摩擦系数 */
  mu: number;
  /** 恢复系数 */
  e: number;
  /**
   * 面自己的回弹规定（缓冲垫）：有值时优先于物体的 e。
   * 没有它的普通固定面仍按"e 取物体自身值"处理。
   */
  eOverride?: number;
  /** 是否是可沿行的轨道面（质点模型过弯的无损约束只作用于这类接触） */
  rail?: boolean;
  /** 所属组件 id，供受力分析标注「这个支持力来自谁」 */
  id?: string;
  /** 所属组件名称 */
  label?: string;
}

/** 固定面（轨道/斜面/地面/挡板/传送带）的标签 */
export function surfaceTag(
  mu: number,
  e = 0,
  rail = false,
  id?: string,
  label?: string,
  eOverride?: number
): CollideTag {
  return { kind: 'surface', mu, e, rail, id, label, eOverride };
}

/** 可碰撞物体（滑块/小球）的标签 */
export function bodyTag(mu: number, e: number, id?: string, label?: string): CollideTag {
  return { kind: 'body', mu, e, id, label };
}

/** 接触对实际生效的恢复系数 */
export function effectiveRestitution(a: CollideTag, b: CollideTag): number {
  if (a.kind === 'surface' && a.eOverride !== undefined) return a.eOverride;
  if (b.kind === 'surface' && b.eOverride !== undefined) return b.eOverride;
  if (a.kind === 'surface' && b.kind === 'surface') return 0;
  if (a.kind === 'surface') return b.e;
  if (b.kind === 'surface') return a.e;
  return Math.max(a.e, b.e);
}

/** 接触对实际生效的摩擦系数 */
export function effectiveFriction(a: CollideTag, b: CollideTag): number {
  if (a.kind === 'surface' && b.kind === 'surface') return Math.max(a.mu, b.mu);
  if (a.kind === 'surface') return a.mu;
  if (b.kind === 'surface') return b.mu;
  return Math.sqrt(a.mu * b.mu);
}
