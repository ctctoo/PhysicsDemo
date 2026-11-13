/**
 * Force Aggregator：一个物理步长内所有实际受力的唯一汇集点。
 *
 * 关键分工：
 *   - 重力、弹力、传送带摩擦、圆环解析支持力由「外力计算」阶段直接写入；
 *   - 支持力 / 接触摩擦力 / 碰撞冲量 / 绳杆张力只能由约束求解器给出，
 *     在 world.step 之后通过 post-solve 冲量与关节反力写入；
 *   - 分析模块只读 result()，绝不根据物体位置反推 N = mg·cosθ 之类的结论。
 *
 * 冲量 → 力：F = J / dt。Planck 的 ContactImpulse 是「本步累计冲量」
 * （含 warm starting），除以固定步长即为这一步的约束力，静止时正好是 mg。
 */
import {
  makeForce,
  vscale,
  FORCE_META,
  forceOrder,
  type AppliedForce,
  type ContactState,
  type ForceType,
  type Vec2,
} from './physics-state';

export interface ForceResult {
  forces: Record<string, AppliedForce[]>;
  contacts: ContactState[];
}

export class ForceAggregator {
  private dt = 1 / 240;
  private gravity = 9.8;
  private byBody = new Map<string, AppliedForce[]>();
  private contacts: ContactState[] = [];

  begin(dt: number, gravity: number): void {
    this.dt = dt > 0 ? dt : 1 / 240;
    this.gravity = gravity;
    this.byBody.clear();
    this.contacts.length = 0;
  }

  /** 重力属于引擎施加的外力，对每个动态刚体都登记一次（含圆环内的质点） */
  addGravity(bodyId: string, mass: number, point: Vec2): void {
    this.add(bodyId, 'gravity', { x: 0, y: -mass * this.gravity }, point);
  }

  add(
    bodyId: string,
    type: ForceType,
    vector: Vec2,
    point: Vec2,
    opts: {
      id?: string;
      sourceId?: string;
      sourceLabel?: string;
      symbol?: string;
      label?: string;
    } = {}
  ): AppliedForce | null {
    if (!Number.isFinite(vector.x) || !Number.isFinite(vector.y)) return null;
    const meta = FORCE_META[type];
    const f = makeForce(opts.id ?? `${type}:${bodyId}`, type, vector, point, {
      sourceId: opts.sourceId,
      sourceLabel: opts.sourceLabel,
      symbol: opts.symbol ?? meta.symbol,
      label: opts.label ?? meta.label,
    });
    const list = this.byBody.get(bodyId) ?? [];
    list.push(f);
    this.byBody.set(bodyId, list);
    return f;
  }

  /**
   * 登记一个接触。法向与切向会各自成为一条 AppliedForce：
   * 空中没有任何接触条目 → 受力图自然不会出现支持力和摩擦；
   * 摩擦为零时仍登记 0 N 的摩擦力，让「光滑面上 f = 0」看得见。
   */
  addContact(c: ContactState): void {
    this.contacts.push(c);
    const src = { sourceId: c.otherId ?? undefined, sourceLabel: c.otherLabel };
    const suffix = c.id;
    this.add(c.bodyId, 'normal', vscale(c.normal, c.normalForce), c.point, {
      ...src,
      id: `normal:${suffix}`,
      label: c.kind === 'body' ? '接触压力' : '支持力',
      symbol: c.kind === 'body' ? 'N' : 'N',
    });
    this.add(c.bodyId, 'friction', vscale(c.tangent, c.frictionForce), c.point, {
      ...src,
      id: `friction:${suffix}`,
      label: c.kind === 'surface' && c.mu === 0 ? '接触摩擦（光滑）' : '摩擦力',
    });
  }

  result(): ForceResult {
    const forces: Record<string, AppliedForce[]> = {};
    for (const [id, list] of this.byBody) {
      forces[id] = [...list].sort((a, b) => forceOrder(a.type) - forceOrder(b.type));
    }
    return { forces, contacts: [...this.contacts] };
  }
}
