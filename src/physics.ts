import { World, Vec2, Box, Circle, Chain, DistanceJoint, RopeJoint, Settings } from 'planck';
import type { BodyState, Entity, Scene, Vec2Model } from './types';
import { linkEnds, nearestPointOnEntity, num, str, bool } from './scene';
import { resolvePaths } from './paths';
import { arcStartAngle } from './extra-components';
import type { ArcOpening } from './extra-components';
import { radians } from './coordinates';
import { bodyTag, effectiveFriction, effectiveRestitution, surfaceTag } from './collision';
import type { CollideTag } from './collision';
import { ForceAggregator } from './force-aggregator';
import type { ForceResult } from './force-aggregator';
import {
  vadd,
  vscale,
  vlen,
  type AppliedForce,
  type ContactState,
  type ImpactEvent,
  type LinkState,
  type PhysicsBody,
  type PhysicsSnapshot,
  type Vec2 as V2,
} from './physics-state';

type LinkKind = 'spring' | 'rope';
type AttachKind = 'body' | 'surface' | 'world';

interface LinkEnd {
  body: any | null;
  bodyId: string | null;
  /** 刚体上的局部锚点 */
  local: { x: number; y: number };
  /** 静态锚点（吸附在表面或悬空）世界坐标 */
  fixed: { x: number; y: number };
  /** 当前世界坐标，随所连刚体移动，渲染用 */
  world: { x: number; y: number };
  kind: AttachKind;
}

interface Link {
  id: string;
  type: LinkKind;
  a: LinkEnd;
  b: LinkEnd;
  /** 自然长度（建链时两端实际距离） */
  L0: number;
  k: number;
  c: number;
  rigid: boolean;
  /** 本步的形变量（m）与沿 a→b 的有符号力（N），供快照冻结 */
  extension: number;
  force: number;
  /** 绳/杆的松弛量（m）：>0 表示没绷紧、张力为 0；弹簧恒为 0 */
  slack: number;
}

interface RopeJointRef {
  linkId: string;
  joint: any;
  bodyA: any;
  bodyB: any;
}

/** 连接件端点离刚体表面的吸附距离（米） */
const LINK_ATTACH_RADIUS = 0.45;
/** 连接件端点离固定面的吸附距离（米） */
const LINK_SURFACE_RADIUS = 0.4;
/** 运动中自由端捕获刚体的间隙（米） */
const LINK_CAPTURE_GAP = 0.12;
/** 弹簧线圈的碰撞厚度（米） */
const COIL_RADIUS = 0.03;
/** 地面/传送带实体顶面相对轨道面下调的距离，避免双层接触（米） */
const SURFACE_GAP = 0.03;

export interface LinkEndView {
  x: number;
  y: number;
  attached: boolean;
  kind: AttachKind;
  /** 吸附到的刚体 id（kind==='body' 时有效） */
  bodyId: string | null;
  /** 自由端附近有可接住的物体 */
  near: boolean;
}

export interface LinkView {
  a: LinkEndView;
  b: LinkEndView;
}

interface Belt {
  id: string;
  x1: number;
  x2: number;
  y: number;
  speed: number;
  mu: number;
}

interface Bead {
  id: string;
  ringId: string;
  body: any;
  cx: number;
  cy: number;
  /** 物体中心到圆心的约束半径 */
  L: number;
  theta: number;
  omega: number;
  mass: number;
  inner: boolean;
  contact: boolean;
  /** 本步解析约束给出的支持力（N）与方向 */
  normalForce: number;
  normalVector: V2;
  /** 半圆环：有效的极角区间；整圆没有限制 */
  arcBounds?: { min: number; max: number };
}

/**
 * 物理适配层。
 *
 * 圆环为什么单独处理：
 * 1) 几何上，直线轨道与闭合圆环底部相切时，物体球心必然穿过环壁，纯碰撞模型无法让物体"进入"圆环；
 * 2) 数值上，用关节或折线壁面做圆周约束时，半隐式欧拉会以 O((ω·dt)²) 的速率持续耗散能量
 *    （实测 240Hz 下每秒掉 13% 机械能），十秒后小球必然掉下来，与课本结论矛盾。
 *
 * 因此圆环内的物体改用 θ 单自由度解析积分（速度 Verlet）：
 *   θ'' = -(g/L)·cosθ,  支持力 N = m·L·ω² - m·g·sinθ
 * 能量守恒到机器精度，"最高点能否通过"的临界条件 L·ω² ≥ g·sinθ 也自然成立。
 * N < 0 时物体会真实脱离圆环，交回刚体引擎做抛体运动。
 */
export class PhysicsEngine {
  private world: any = null;
  private dynamicBodies = new Map<string, any>();
  private radiusMap = new Map<string, number>();
  /** 建体时的真实质量：圆环质点被设为 kinematic 后 getMass() 会变 0，必须留档 */
  private massMap = new Map<string, number>();
  private beads: Bead[] = [];
  private links: Link[] = [];
  private linkMap = new Map<string, Link>();
  private belts: Belt[] = [];
  private segments: { ax: number; ay: number; bx: number; by: number }[] = [];
  /** 接缝圆角段：只在过弯区启用无损导向，避免影响碰撞/弹簧/传送带 */
  private arcSegments: { ax: number; ay: number; bx: number; by: number }[] = [];
  /** 焊接/倒角后的轨道路径，连接件吸附表面时与碰撞面共用 */
  private pathPoints: Vec2Model[][] = [];
  private entityMap = new Map<string, Entity>();
  /** 被弹簧/绳连住的物体：不参与无损导向，否则会把弹簧做的功补掉 */
  private linkedBodies = new Set<string>();
  /** 过弯导向：步进前的速率与高度 */
  private guideSpeeds = new Map<string, { v: number; y: number }>();
  /** 上一次有效的轨道法线：矩形过圆角是角点接触，接触偶有中断，用它维持连续约束 */
  private lastRail = new Map<string, { nx: number; ny: number; mu: number }>();
  private gravity = 9.8;
  private fixedStep = 1 / 240;
  /** 确定性重放用的初始场景（t=0 关键快照） */
  private builtScene: Scene | null = null;
  private builtSmooth = true;

  /* ---------------- 统一受力数据管线 ---------------- */
  private aggregator = new ForceAggregator();
  private bodyIds = new Map<any, string>();
  private ropeJoints: RopeJointRef[] = [];
  private preVelocity = new Map<string, V2>();
  private accelerations: Record<string, V2> = {};
  private lastForces: ForceResult = { forces: {}, contacts: [] };
  private currentDt = 1 / 240;
  /** 本步发生的碰撞事件（step 开头清空，snapshot 带走） */
  private impacts: ImpactEvent[] = [];
  /** 自 build 起累计的步号，用于碰撞事件冷却与去重键 */
  private stepIndex = 0;
  /** 同一对接触的碰撞冷却（步号）：弹跳余波 6 步内不重复报 */
  private impactCooldown = new Map<string, number>();
  private forcesSolved = false;
  /** 本步由 post-solve 报告过的接触；睡眠接触需要从 manifold 冲量补读 */
  private reportedContacts = new Set<any>();

  states: Record<string, BodyState> = {};
  outOfBounds = false;

  get active(): boolean {
    return this.world !== null;
  }

  build(scene: Scene, smooth = true): void {
    this.destroy();

    // 接触引擎默认把相对速度 < 1 m/s 的碰撞一律按非弹性处理，
    // 会让「轻推一下」的弹性碰撞演示得出错误结论，这里放宽到 0.05。
    Settings.velocityThreshold = 0.05;

    const world = new World({ gravity: new Vec2(0, -scene.world.gravity) });
    world.setContinuousPhysics(true);
    this.world = world;
    this.gravity = scene.world.gravity;
    this.fixedStep = scene.world.fixedStep || 1 / 240;
    this.builtScene = scene;
    this.builtSmooth = smooth;

    for (const e of scene.entities) this.entityMap.set(e.id, e);

    // 接触约束求解结果（支持力、摩擦力、碰撞冲量）只能从这里拿到。
    // post-solve 的 ContactImpulse 是本步累计冲量，除以 dt 即本步的约束力。
    world.on('post-solve', (contact: any, impulse: any) => {
      this.reportedContacts.add(contact);
      const dbgN = (impulse.normalImpulses ?? []).reduce((a: number, b: number) => a + b, 0);
      if (dbgN > 0.5) console.log('[psolve-debug]', 'pn=', dbgN.toFixed(3), 'step=', this.stepIndex);
      this.collectContact(contact, impulse.normalImpulses ?? [], impulse.tangentImpulses ?? []);
    });

    this.buildTracks(world, scene, smooth);

    const rings: Entity[] = [];
    for (const e of scene.entities) {
      if (e.type === 'ring' || e.type === 'arc') rings.push(e);
      else if (e.type === 'wall') this.buildWall(world, e);
      else if (e.type === 'ground' || e.type === 'incline') this.buildStatic(world, e);
      else if (e.type === 'belt') this.buildBelt(world, e);
      else if (e.type === 'block' || e.type === 'ball') this.buildDynamic(world, e);
    }
    for (const ring of rings) this.attachRing(ring);
    this.buildLinks(world, scene);
    for (const link of this.links) {
      if (link.a.bodyId) this.linkedBodies.add(link.a.bodyId);
      if (link.b.bodyId) this.linkedBodies.add(link.b.bodyId);
    }
    this.placeBeads();
    this.capture();
  }

  private buildStatic(world: any, e: Entity): void {
    const mu = num(e, 'friction', 0.2);
    if (e.type !== 'ground') return; // 斜面由 buildTracks 统一建面，见下方注释

    // 地面顶面交给统一路径（这样它和斜面/轨道的接缝才能一起倒圆角），
    // 这里只保留「有厚度的实体」：顶面下移 SURFACE_GAP，避免与轨道面重复接触。
    const w = num(e, 'width', 18);
    const body = world.createBody({ type: 'static', position: new Vec2(e.x, e.y - 0.25 - SURFACE_GAP) });
    const fixture = body.createFixture(new Box(w / 2, 0.25), { friction: mu, restitution: 0 });
    fixture.setUserData(surfaceTag(mu, 0, false, e.id, e.name));
  }

  /**
   * 弹簧/绳：两端自动吸附最近的物体。
   * 优先级：可动刚体（吸到表面）→ 固定面（轨道/斜面/地面/挡板/传送带/圆环）→ 悬空固定点。
   * 不需要手动连线，摆放位置即连接关系；画布上拖动端点可精确落位。
   */
  private buildLinks(world: any, scene: Scene): void {
    for (const e of scene.entities) {
      if (e.type !== 'spring' && e.type !== 'rope') continue;
      const { a, b } = linkEnds(e);
      const endA = this.resolveLinkEnd(scene, a);
      const endB = this.resolveLinkEnd(scene, b, endA.body);
      // 两端吸到同一个刚体上没有意义
      if (endA.body && endB.body === endA.body) continue;

      // 自然长度按质心/锚点算，和施力时用的点一致
      const pa = this.linkAnchor(endA);
      const pb = this.linkAnchor(endB);
      const rest = Math.hypot(pb.x - pa.x, pb.y - pa.y);
      if (rest < 0.05) continue;

      const link: Link = {
        id: e.id,
        type: e.type,
        a: endA,
        b: endB,
        L0: rest,
        k: num(e, 'k', 20),
        c: 0,
        rigid: bool(e, 'rigid', false),
        extension: 0,
        force: 0,
        slack: 0,
      };

      if (e.type === 'rope') {
        const anchorA =
          endA.body ?? world.createBody({ type: 'static', position: new Vec2(endA.fixed.x, endA.fixed.y) });
        const anchorB =
          endB.body ?? world.createBody({ type: 'static', position: new Vec2(endB.fixed.x, endB.fixed.y) });
        /**
         * 物理锚点与弹簧统一取「质心」，而不是画面上吸附到的表面点。
         * 绳摆的摆长 L 与课本 T = 2π√(L/g) 都以质心为参考；用表面点会让
         * 实际摆长多出一个物体半径（周期偏短），而且关节在初始时刻就因为
         * 「表面点距 > 质心距」而绷紧，逼着物体先被瞬移拉一下。
         * 现在 end.world 与物理锚点是同一个质心点，画面、物理、受力箭头口径完全一致。
         */
        const la = endA.body ? new Vec2(0, 0) : anchorA.getLocalPoint(new Vec2(endA.fixed.x, endA.fixed.y));
        const lb = endB.body ? new Vec2(0, 0) : anchorB.getLocalPoint(new Vec2(endB.fixed.x, endB.fixed.y));

        let joint: any;
        if (link.rigid) {
          joint = world.createJoint(
            new DistanceJoint({
              bodyA: anchorA,
              bodyB: anchorB,
              localAnchorA: la,
              localAnchorB: lb,
              length: rest,
              frequencyHz: 0,
              dampingRatio: 0,
            })
          );
        } else {
          joint = world.createJoint(
            new RopeJoint({ bodyA: anchorA, bodyB: anchorB, localAnchorA: la, localAnchorB: lb, maxLength: rest })
          );
        }
        // 绳 / 轻杆的张力来自关节约束求解器，步进后读 getReactionForce
        this.ropeJoints.push({ linkId: e.id, joint, bodyA: anchorA, bodyB: anchorB });
      } else {
        // 阻尼比 ζ 按 c = 2ζ√(k·m_eff) 换算，m_eff 必须是这一阶振型的有效质量：
        // 两端都是刚体时取约化质量 m₁m₂/(m₁+m₂)，一端固定时取另一端质量。
        // 旧实现取两端质量的较小值，两体质量相差大时阻尼会偏大 √2 倍以上。
        const mA = endA.body?.getMass?.() ?? 0;
        const mB = endB.body?.getMass?.() ?? 0;
        const mEff = mA > 0 && mB > 0 ? (mA * mB) / (mA + mB) : Math.max(mA, mB, 1e-6);
        const damping = num(e, 'damping', 0);
        link.c = damping * 2 * Math.sqrt(link.k * mEff);
      }

      this.links.push(link);
      this.linkMap.set(link.id, link);
    }
  }

  /**
   * 连接件（弹簧/绳）两端的实际连接情况，供画布渲染。
   * 端点会吸附到刚体表面 / 固定面，运动中的自由端被物块"接住"后也会跟着走，
   * 画布要显示的就是这个真实连接，而不是组件参数上的静态位置。
   */
  getLinkViews(): Record<string, LinkView> {
    const out: Record<string, LinkView> = {};
    for (const link of this.links) {
      out[link.id] = {
        a: this.linkEndView(link.a),
        b: this.linkEndView(link.b),
      };
    }
    return out;
  }

  private linkEndView(end: LinkEnd): LinkEndView {
    // 自由端附近有物体时给个提示，让"即将接住"这件事看得见。
    // 吸附半径是 0.45 m，所以提示范围要更大一点，否则几乎看不到。
    const near = end.kind === 'world' && !!this.findLinkBody(end.fixed, 0.6);
    return {
      x: end.world.x,
      y: end.world.y,
      attached: end.kind === 'body',
      kind: end.kind,
      bodyId: end.bodyId,
      near,
    };
  }

  /**
   * 连接件端点 → 刚体时一律落在**质心**。
   *
   * 物理与画面用同一个点，口径统一：
   *   - 弹簧：课本的 T = 2π√(m/k) 以质心为参考；画到表面会让线圈长度和 L0 差一个半径。
   *   - 绳/轻杆：摆长 L 也是质心到悬点的距离。
   *   - 线圈碰撞、力臂、受力箭头的作用点都跟着一致，不会出现「画面连在边上、力作用在中心」。
   * 吸附判定仍按到表面的距离（findLinkBody），只是落点取质心。
   */
  private resolveLinkEnd(scene: Scene, p: Vec2Model, excludeBody?: any): LinkEnd {
    const hit = this.findLinkBody(p, LINK_ATTACH_RADIUS, excludeBody);
    if (hit) {
      const c = hit.body.getPosition();
      const center = { x: c.x, y: c.y };
      return {
        body: hit.body,
        bodyId: hit.id,
        local: { x: 0, y: 0 },
        fixed: { ...center },
        world: { ...center },
        kind: 'body',
      };
    }

    const surf = this.findSurfacePoint(scene, p);
    if (surf) {
      return {
        body: null,
        bodyId: null,
        local: { x: 0, y: 0 },
        fixed: surf,
        world: { x: surf.x, y: surf.y },
        kind: 'surface',
      };
    }

    const fixed = { x: p.x, y: p.y };
    return { body: null, bodyId: null, local: { x: 0, y: 0 }, fixed, world: { ...fixed }, kind: 'world' };
  }

  /** 离 p 最近的「可连接刚体」：按到刚体表面的距离算，端点落在物体内部也算贴着 */
  private findLinkBody(p: Vec2Model, maxGap: number, exclude?: any): { body: any; id: string } | null {
    let best: { body: any; id: string; d: number } | null = null;
    for (const [id, body] of this.dynamicBodies) {
      if (body === exclude) continue;
      if (!body.isDynamic?.()) continue;
      const bp = body.getPosition();
      const d = Math.max(0, Math.hypot(bp.x - p.x, bp.y - p.y) - this.visualRadius(id));
      if (d <= maxGap && (!best || d < best.d)) best = { body, id, d };
    }
    return best ? { body: best.body, id: best.id } : null;
  }

  /** 刚体外接半径：吸附判定时把「端点到质心」折合成「端点到表面」的距离 */
  private visualRadius(id: string): number {
    const e = this.entityMap.get(id);
    if (e?.type === 'ball') return num(e, 'radius', 0.16);
    if (e?.type === 'block') {
      return Math.hypot(num(e, 'width', 0.45) / 2, num(e, 'height', 0.32) / 2);
    }
    return this.radiusMap.get(id) ?? 0.2;
  }

  private findSurfacePoint(scene: Scene, p: Vec2Model): Vec2Model | null {
    let best: Vec2Model | null = null;
    let bestD = LINK_SURFACE_RADIUS;
    for (const e of scene.entities) {
      const q = nearestPointOnEntity(e, p, this.pathPoints);
      if (!q) continue;
      const d = Math.hypot(p.x - q.x, p.y - q.y);
      if (d <= bestD) {
        bestD = d;
        best = q;
      }
    }
    return best;
  }

  private updateLinkWorlds(): void {
    for (const link of this.links) {
      for (const end of [link.a, link.b]) {
        if (!end.body) continue;
        const p = end.body.getWorldPoint(new Vec2(end.local.x, end.local.y));
        end.world = { x: p.x, y: p.y };
      }
    }
  }

  /**
   * 运动中「接住」自由端：滑块滑到弹簧自由端时自动挂上，
   * 否则物体会直接穿过端点，弹簧永远不起作用。
   * 绳/杆的关节在 build 时已固定两端，不参与捕获。
   */
  private captureLinkEnds(): void {
    for (const link of this.links) {
      if (link.type !== 'spring') continue;
      for (const end of [link.a, link.b]) {
        if (end.body || end.kind !== 'world') continue;
        const other = end === link.a ? link.b : link.a;
        const hit = this.findLinkBody(end.fixed, LINK_CAPTURE_GAP, other.body);
        if (!hit) continue;
        // 与被吸附时的落点一致：挂到质心，画面和物理用同一个点
        const c = hit.body.getPosition();
        end.body = hit.body;
        end.bodyId = hit.id;
        end.local = { x: 0, y: 0 };
        end.world = { x: c.x, y: c.y };
        end.kind = 'body';
      }
    }
  }

  /**
   * 弹簧线圈的侧向碰撞。
   * 理想弹簧不是可压缩实体，但线圈画出来就是物理障碍：别的物体撞上线圈应被挡住，
   * 而不是穿过去。两端所连的刚体排除在外，否则弹簧会和自己打架。
   */
  private collideSpringCoils(): void {
    for (const link of this.links) {
      if (link.type !== 'spring') continue;
      const a = link.a.world;
      const b = link.b.world;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len2 = dx * dx + dy * dy;
      if (len2 < 1e-6) continue;
      const invLen = 1 / Math.sqrt(len2);

      for (const [id, body] of this.dynamicBodies) {
        if (id === link.a.bodyId || id === link.b.bodyId) continue;
        if (!body.isDynamic?.()) continue;
        const p = body.getPosition();
        const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
        const qx = a.x + t * dx;
        const qy = a.y + t * dy;
        let nx = p.x - qx;
        let ny = p.y - qy;
        let d = Math.hypot(nx, ny);
        const r = this.radiusMap.get(id) ?? 0.16;
        if (d >= r + COIL_RADIUS) continue;

        if (d < 1e-6) {
          nx = -dy * invLen;
          ny = dx * invLen;
        } else {
          nx /= d;
          ny /= d;
        }

        const pen = r + COIL_RADIUS - d;
        body.setPosition(new Vec2(p.x + nx * pen, p.y + ny * pen));
        const v = body.getLinearVelocity();
        const vn = v.x * nx + v.y * ny;
        if (vn < 0) {
          const e = 0.05;
          body.setLinearVelocity(new Vec2(v.x - (1 + e) * vn * nx, v.y - (1 + e) * vn * ny));
          /**
           * 线圈阻挡走的是位置/速度级修正，不经过接触求解器，
           * 受力管线里原本完全看不到它——学生只会看到物体莫名被挡住。
           * 这里把等效冲量 F = (1+e)·|vₙ|·m / Δt 登记成法向接触力，
           * 让「被线圈挡住」这件事在受力分析里可解释。
           */
          const jn = (1 + e) * -vn * (body.getMass() ?? 0);
          if (jn > 0 && Number.isFinite(jn) && this.currentDt > 0) {
            const feq = jn / this.currentDt;
            this.aggregator.add(id, 'normal', { x: nx * feq, y: ny * feq }, { x: p.x, y: p.y }, {
              id: `coil:${link.id}:${id}`,
              sourceId: link.id,
              sourceLabel: this.entityMap.get(link.id)?.name ?? '弹簧',
              label: '线圈阻挡',
            });
          }
        }
      }
    }
  }

  private stepLinks(): void {
    this.updateLinkWorlds();
    this.captureLinkEnds();
    this.applySpringForces();
    this.collideSpringCoils();
    this.measureRopeSlack();
  }

  /**
   * 绳/轻杆的松弛量 = 自然长度 − 当前质心锚点距。
   * 绳子只能拉不能推，锚点距小于自然长度时张力为 0，画面上就该是软的；
   * 旧实现无论松弛与否都画成一条绷紧的直线，学生看到的是「绳在推物体」。
   */
  private measureRopeSlack(): void {
    for (const link of this.links) {
      if (link.type !== 'rope') continue;
      const pa = this.linkAnchor(link.a);
      const pb = this.linkAnchor(link.b);
      const d = Math.hypot(pb.x - pa.x, pb.y - pa.y);
      link.extension = d - link.L0;
      link.slack = Math.max(0, -link.extension);
    }
  }

  /**
   * 所有可站立表面（轨道 / 斜面 / 地面顶面 / 传送带顶面）先在 paths.ts 里
   * 统一切分交点、焊接、倒圆角，再按摩擦分段建成 Chain。
   *
   * 为什么不能像以前那样「每种组件各建一个静态体」：
   * 斜面低端落在水平线中间时，两条 Chain 各有一个自由端点，接缝处是个 45° 尖角；
   * 滑块滑到这里会以 45° 撞上水平面，非弹性碰撞一次吃掉约 50% 动能。
   * 统一成一条连续路径并倒圆角后，法线连续、支持力不做功，能量才能守恒。
   *
   * 分段的意义：斜面 μ=0.3、水平面 μ=0.02 焊在一起时，摩擦仍各归各，
   * 不会被路径第一个组件的值统一覆盖。相邻分段用 ghost 顶点衔接，
   * 否则分段处又会出现自由端点碰撞。
   */
  private buildTracks(world: any, scene: Scene, smooth: boolean): void {
    for (const path of resolvePaths(scene, smooth)) {
      if (path.points.length < 2) continue;
      const body = world.createBody({ type: 'static', position: new Vec2(0, 0) });
      const n = path.points.length - 1;
      const frictions =
        path.frictions?.length === n ? path.frictions : new Array<number>(n).fill(path.friction);

      let start = 0;
      while (start < n) {
        const mu = frictions[start];
        let end = start + 1;
        while (end < n && Math.abs(frictions[end] - mu) < 1e-6) end += 1;

        const verts = path.points.slice(start, end + 1).map((p) => new Vec2(p.x, p.y));
        const chain = new Chain(verts, false);
        if (start > 0) {
          chain.setPrevVertex(new Vec2(path.points[start - 1].x, path.points[start - 1].y));
        }
        if (end < n) {
          chain.setNextVertex(new Vec2(path.points[end + 1].x, path.points[end + 1].y));
        }
        const fixture = body.createFixture(chain, { friction: mu, restitution: 0 });
        const ownerId = path.edgeIds?.[start] ?? path.sourceIds?.[0];
        fixture.setUserData(surfaceTag(mu, 0, true, ownerId, this.entityMap.get(ownerId ?? '')?.name ?? '轨道'));
        start = end;
      }

      // 连接件吸附轨道时要用焊接/倒角后的路径，和碰撞面保持一致
      this.pathPoints.push(path.points);

      for (let i = 0; i < n; i += 1) {
        const a = path.points[i];
        const b = path.points[i + 1];
        const seg = { ax: a.x, ay: a.y, bx: b.x, by: b.y };
        this.segments.push(seg);
        if (path.arcs?.[i]) this.arcSegments.push(seg);
      }
    }

    // 摩擦与恢复系数的归属规则集中在这里（与属性面板共用 src/collision.ts 的同一份实现）：
    //   μ：固定面用自己的 μ；两物体接触取 √(μ₁μ₂)
    //   e：固定面是刚体、不参与取值 → 用物体自己的 e；两物体相撞取较大者
    // 不依赖引擎默认的混合器（默认是 max），避免"看起来对但其实是巧合"。
    world.on('pre-solve', (contact: any) => {
      const fa = contact.getFixtureA().getUserData?.() as CollideTag | undefined;
      const fb = contact.getFixtureB().getUserData?.() as CollideTag | undefined;
      if (!fa || !fb) return;
      contact.setFriction(effectiveFriction(fa, fb));
      contact.setRestitution(effectiveRestitution(fa, fb));
    });
  }

  private buildWall(world: any, e: Entity): void {
    const t = num(e, 'thickness', 0.3);
    const h = num(e, 'height', 1.4);
    const angle = (e.rotation * Math.PI) / 180;
    const body = world.createBody({ type: 'static', position: new Vec2(e.x, e.y), angle });
    const fixture = body.createFixture(new Box(t / 2, h / 2), {
      friction: num(e, 'friction', 0.3),
      restitution: 0,
    });
    fixture.setUserData(surfaceTag(num(e, 'friction', 0.3), 0, false, e.id, e.name));
  }

  private buildDynamic(world: any, e: Entity): void {
    const angle = (e.rotation * Math.PI) / 180;
    const friction = num(e, 'friction', 0);
    const restitution = num(e, 'restitution', e.type === 'ball' ? 0.65 : 0.12);
    let radius = 0.2;

    const body = world.createBody({
      type: 'dynamic',
      position: new Vec2(e.x, e.y),
      angle,
      linearDamping: 0,
      // 质点模型（滑块）：用角阻尼让滑块贴着轨道躺平、随轨道转向，但不会翻滚；
      // 允许转动（真实刚体）：不加角阻尼，物块会翻滚、会翻面。
      // 阻尼不能太大：实测 1.0 时过弯损失反而升到 7.7%（阻尼在跟"翻正"较劲），0.4 最优。
      angularDamping: e.type === 'block' && !bool(e, 'spin', false) ? 0.4 : 0,
      // 小球在质点模型下不滚动，转角无意义，直接锁死
      fixedRotation: e.type === 'ball' && !bool(e, 'spin', false),
      bullet: true,
    });

    if (e.type === 'ball') {
      radius = num(e, 'radius', 0.16);
      const mass = num(e, 'mass', 0.5);
      const density = mass / (Math.PI * radius * radius);
      const fixture = body.createFixture(new Circle(radius), { density, friction, restitution });
      fixture.setUserData(bodyTag(friction, restitution, e.id, e.name));
    } else {
      // 滑块一律用与画面一致的矩形碰撞体。
      // 早先这里用「直径＝高度的圆盘」：宽度只有画面的 0.32/0.45，
      // 两块贴住时画面上会互相压进去 0.13 m，看着就是穿模。
      // 矩形多一个「随轨道转向」的行为（角阻尼压住翻滚），过弯能量损失约 2%。
      const w = num(e, 'width', 0.45);
      const h = num(e, 'height', 0.32);
      radius = h / 2;
      const mass = num(e, 'mass', 1);
      const density = mass / Math.max(1e-4, w * h);
      const fixture = body.createFixture(new Box(w / 2, h / 2), { density, friction, restitution });
      fixture.setUserData(bodyTag(friction, restitution, e.id, e.name));
    }

    const v0 = num(e, 'v0', 0);
    const dir = (num(e, 'direction', 0) * Math.PI) / 180;
    body.setLinearVelocity(new Vec2(v0 * Math.cos(dir), v0 * Math.sin(dir)));

    this.dynamicBodies.set(e.id, body);
    this.bodyIds.set(body, e.id);
    this.radiusMap.set(e.id, radius);
    this.massMap.set(e.id, body.getMass());
  }

  /** 整圆与半圆环共用解析约束；半圆环额外限制极角区间，滑出端点就交回刚体引擎 */
  private attachRing(ring: Entity): void {
    const isArc = ring.type === 'arc';
    const R = num(ring, 'radius', 1.2);
    const inner = str(ring, 'wall', 'inner') !== 'outer';
    let arcBounds: { min: number; max: number } | undefined;
    if (isArc) {
      const start = arcStartAngle(str(ring, 'opening', 'up') as ArcOpening);
      arcBounds = { min: start, max: start + radians(num(ring, 'sweep', 180)) };
    }

    for (const [id, body] of this.dynamicBodies) {
      const r = this.radiusMap.get(id) ?? 0.2;
      const p = body.getPosition();
      const d = Math.hypot(p.x - ring.x, p.y - ring.y);
      const L = inner ? Math.max(0.12, R - r) : R + r;

      if (inner && d > R + 0.05) continue;
      if (!inner && Math.abs(d - L) > 0.8) continue;

      let theta = Math.atan2(p.y - ring.y, p.x - ring.x);
      if (arcBounds) {
        while (theta < arcBounds.min) theta += Math.PI * 2;
        while (theta >= arcBounds.min + Math.PI * 2) theta -= Math.PI * 2;
        if (theta > arcBounds.max + 0.02) continue;
      }
      const v = body.getLinearVelocity();
      const vt = v.x * -Math.sin(theta) + v.y * Math.cos(theta);
      const mass = body.getMass();

      body.setKinematic();
      this.beads.push({
        id,
        ringId: ring.id,
        body,
        cx: ring.x,
        cy: ring.y,
        L,
        theta,
        omega: vt / L,
        mass,
        inner,
        contact: true,
        normalForce: 0,
        normalVector: { x: 0, y: 0 },
        arcBounds,
      });
    }
  }

  private stepBeads(dt: number): void {
    for (const bead of this.beads) {
      if (!bead.contact) continue;
      const g = this.gravity;
      const k = g / bead.L;

      bead.omega += (-k * Math.cos(bead.theta) * dt) / 2;
      bead.theta += bead.omega * dt;
      bead.omega += (-k * Math.cos(bead.theta) * dt) / 2;

      // 半圆环：滑出圆弧端点即离开轨道，交回刚体引擎做抛体运动
      if (
        bead.arcBounds &&
        (bead.theta < bead.arcBounds.min - 0.02 || bead.theta > bead.arcBounds.max + 0.02)
      ) {
        bead.contact = false;
        bead.normalForce = 0;
        bead.normalVector = { x: 0, y: 0 };
        bead.body.setDynamic();
        bead.body.setLinearVelocity(this.beadVelocity(bead));
        continue;
      }

      // 内壁：绳模型，支持力只能指向圆心 N = m(Lω² − g·sinθ)
      // 外壁：拱桥/杆模型，支持力只能背离圆心 N = m(g·sinθ − Lω²)
      // N < 0 即无法维持接触，物体真实脱离圆周运动
      const v2 = bead.L * bead.omega * bead.omega;
      const normal = bead.mass * (bead.inner ? v2 - g * Math.sin(bead.theta) : g * Math.sin(bead.theta) - v2);
      if (normal < 0) {
        // 支持力只能推不能拉：N<0 即脱离，本帧不再有圆环接触力
        bead.contact = false;
        bead.normalForce = 0;
        bead.normalVector = { x: 0, y: 0 };
        bead.body.setDynamic();
        bead.body.setLinearVelocity(this.beadVelocity(bead));
        continue;
      }

      // 内壁指向圆心、外壁背离圆心：这是解析约束直接给出的支持力，
      // 不是由位置「推测」出来的 mg·cosθ。
      const radial = { x: Math.cos(bead.theta), y: Math.sin(bead.theta) };
      const dir = bead.inner ? vscale(radial, -1) : radial;
      bead.normalForce = normal;
      bead.normalVector = dir;
      const p = {
        x: bead.cx + bead.L * Math.cos(bead.theta),
        y: bead.cy + bead.L * Math.sin(bead.theta),
      };
      this.aggregator.add(bead.id, 'normal', vscale(dir, normal), p, {
        id: `normal:ring:${bead.ringId}:${bead.id}`,
        sourceId: bead.ringId,
        sourceLabel: this.entityMap.get(bead.ringId)?.name ?? '圆环',
        label: bead.inner ? '圆环支持力' : '桥面支持力',
      });
    }
    this.placeBeads();
  }

  private beadVelocity(bead: Bead): any {
    return new Vec2(
      -bead.L * bead.omega * Math.sin(bead.theta),
      bead.L * bead.omega * Math.cos(bead.theta)
    );
  }

  private placeBeads(): void {
    for (const bead of this.beads) {
      if (!bead.contact) continue;
      bead.body.setPosition(
        new Vec2(bead.cx + bead.L * Math.cos(bead.theta), bead.cy + bead.L * Math.sin(bead.theta)),
        bead.theta + Math.PI / 2
      );
      bead.body.setLinearVelocity(this.beadVelocity(bead));
    }
  }

  /**
   * 弹簧的物理作用点：刚体端取质心，固定面/悬空端取锚点。
   * 不用物体表面锚点算长度——那会让"球心轨迹"比课本模型短一截，
   * 周期偏小 3%、振幅还会缓慢爬升。质心才对得上 T = 2π√(m/k)。
   */
  private linkAnchor(end: LinkEnd): { x: number; y: number } {
    if (end.body) {
      const p = end.body.getPosition();
      return { x: p.x, y: p.y };
    }
    return { x: end.fixed.x, y: end.fixed.y };
  }

  /**
   * 弹簧用每步施力实现，而不是关节软约束。
   * 实测关节版 12 秒振幅衰减 38%（软约束的数值阻尼），施力版为 0。
   *
   * 两端可以分别挂在刚体、固定面或悬空点上：
   * 只有刚体端能受力，固定面/悬空端当作世界坐标的锚点。
   */
  private applySpringForces(): void {
    for (const link of this.links) {
      link.extension = 0;
      link.force = 0;
      if (link.type !== 'spring') continue;
      const pa = this.linkAnchor(link.a);
      const pb = this.linkAnchor(link.b);
      const dx = pb.x - pa.x;
      const dy = pb.y - pa.y;
      const d = Math.hypot(dx, dy) || 1e-6;
      const nx = dx / d;
      const ny = dy / d;

      let f = -link.k * (d - link.L0);
      if (link.c > 0) {
        const va = link.a.body ? link.a.body.getLinearVelocity() : new Vec2(0, 0);
        const vb = link.b.body ? link.b.body.getLinearVelocity() : new Vec2(0, 0);
        f -= link.c * ((vb.x - va.x) * nx + (vb.y - va.y) * ny);
      }
      if (!Number.isFinite(f)) continue;
      const limit = 4000;
      f = Math.max(-limit, Math.min(limit, f));
      link.extension = d - link.L0;
      link.force = f;

      const label = this.entityMap.get(link.id)?.name ?? '弹簧';
      const opts = (id: string) => ({
        id: `spring:${link.id}:${id}`,
        sourceId: link.id,
        sourceLabel: label,
      });
      if (link.b.body) {
        link.b.body.applyForce(new Vec2(nx * f, ny * f), new Vec2(pb.x, pb.y), true);
        const id = this.bodyIds.get(link.b.body);
        if (id) this.aggregator.add(id, 'spring', { x: nx * f, y: ny * f }, pb, opts(id));
      }
      if (link.a.body) {
        link.a.body.applyForce(new Vec2(-nx * f, -ny * f), new Vec2(pa.x, pa.y), true);
        const id = this.bodyIds.get(link.a.body);
        if (id) this.aggregator.add(id, 'spring', { x: -nx * f, y: -ny * f }, pa, opts(id));
      }
    }
  }

  private buildBelt(world: any, e: Entity): void {
    const len = num(e, 'length', 4);
    const y = e.y;
    const body = world.createBody({ type: 'static', position: new Vec2(e.x + len / 2, y - 0.1 - SURFACE_GAP) });
    // 接触摩擦置零：切向摩擦由 applyBeltFriction 按带速手动施加，才能表达"皮带在动"
    const fixture = body.createFixture(new Box(len / 2, 0.1), { friction: 0, restitution: 0 });
    fixture.setUserData(surfaceTag(0, 0, true, e.id, e.name));
    this.belts.push({ id: e.id, x1: e.x, x2: e.x + len, y, speed: num(e, 'speed', 2), mu: num(e, 'friction', 0.3) });
  }

  /**
   * 传送带摩擦：F = clamp(−m·Δv/dt, ±μmg)。
   * 相对滑动时被 μmg 截断 → a=μg；接近共速时正好抵消 → 与带同速保持。
   */
  private applyBeltFriction(dt: number): void {
    for (const belt of this.belts) {
      for (const [id, body] of this.dynamicBodies) {
        const p = body.getPosition();
        if (p.x < belt.x1 || p.x > belt.x2) continue;
        const r = this.radiusMap.get(id) ?? 0.16;
        if (Math.abs(p.y - r - belt.y) > 0.07) continue;
        const v = body.getLinearVelocity();
        if (Math.abs(v.y) > 0.6) continue;

        const m = body.getMass();
        const vr = v.x - belt.speed;
        if (Math.abs(vr) < 1e-4) continue;

        const cap = belt.mu * m * this.gravity;
        const need = (-m * vr) / dt;
        const f = Math.max(-cap, Math.min(cap, need));
        if (!Number.isFinite(f)) continue;
        body.applyForce(new Vec2(f, 0), new Vec2(p.x, belt.y), true);
        const bodyId = this.bodyIds.get(body);
        if (bodyId) {
          this.aggregator.add(bodyId, 'friction', { x: f, y: 0 }, { x: p.x, y: belt.y }, {
            id: `friction:belt:${belt.id}:${bodyId}`,
            sourceId: belt.id,
            sourceLabel: this.entityMap.get(belt.id)?.name ?? '传送带',
            label: '传送带摩擦',
          });
        }
      }
    }
  }

  /**
   * 找到物体正贴着的「可沿行轨道面」的世界法线（指向物体）。
   * 只要同时碰到挡板、另一个物体或非轨道面，就返回 null：那些是真实碰撞，不介入。
   */
  private railNormal(body: any): { nx: number; ny: number; mu: number } | null {
    let nx = 0;
    let ny = 0;
    let mu = 0;
    let count = 0;
    for (let ce = body.getContactList(); ce; ce = ce.next) {
      const contact = ce.contact;
      if (!contact.isTouching()) continue;
      const fa = contact.getFixtureA();
      const fb = contact.getFixtureB();
      const bodyIsA = fa.getBody() === body;
      const other = bodyIsA ? fb : fa;
      const tag = other.getUserData?.() as CollideTag | undefined;
      if (!tag?.rail || other.getBody().isDynamic?.()) return null;
      const wm = contact.getWorldManifold(null);
      if (!wm || wm.pointCount === 0) continue;
      const sign = bodyIsA ? -1 : 1;
      nx += sign * wm.normal.x;
      ny += sign * wm.normal.y;
      mu = Math.max(mu, tag.mu);
      count += 1;
    }
    if (!count) return null;
    const len = Math.hypot(nx, ny);
    return len > 1e-6 ? { nx: nx / len, ny: ny / len, mu } : null;
  }

  /** 物体中心是否处在接缝圆角附近 */
  private nearArc(x: number, y: number, radius = 1.2): boolean {
    for (const s of this.arcSegments) {
      const dx = s.bx - s.ax;
      const dy = s.by - s.ay;
      const l2 = dx * dx + dy * dy;
      if (l2 < 1e-12) continue;
      let t = ((x - s.ax) * dx + (y - s.ay) * dy) / l2;
      t = Math.max(0, Math.min(1, t));
      if (Math.hypot(x - (s.ax + t * dx), y - (s.ay + t * dy)) < radius) return true;
    }
    return false;
  }

  private guideEligible(id: string): boolean {
    const e = this.entityMap.get(id);
    if (!e || (e.type !== 'block' && e.type !== 'ball')) return false;
    return !bool(e, 'spin', false) && !this.linkedBodies.has(id);
  }

  private beforeGuide(): void {
    this.guideSpeeds.clear();
    for (const [id, body] of this.dynamicBodies) {
      if (!this.guideEligible(id) || !body.isDynamic?.()) continue;
      const v = body.getLinearVelocity();
      this.guideSpeeds.set(id, { v: Math.hypot(v.x, v.y), y: body.getPosition().y });
    }
  }

  /**
   * 质点模型过接缝圆角的无损约束。
   *
   * 刚体求解器把「光滑轨道」近似成一连串非弹性碰撞：每碰到圆角的一小段边，
   * 法向速度就被吃掉一点，45° 尖角一次就能损失近 50% 动能，倒圆角后仍会累计 8~13%。
   * 理想光滑轨道的支持力不做功，速率只该被重力和摩擦改变。
   *
   * 所以在过弯区、且与轨道面接触时，把速度转回轨道切向，并按
   *   v² = v₀² + 2gΔy − 2μg·|t_x|·Δs
   * 恢复守恒速率。摩擦功按接触面的 μ 显式扣除，不会被当成数值耗散补回来。
   * 撞挡板/连弹簧/踩传送带/垂直撞击/自由飞行/开启「允许转动」都不介入。
   */
  private afterGuide(dt: number): void {
    for (const [id, st] of this.guideSpeeds) {
      const body = this.dynamicBodies.get(id);
      if (!body?.isDynamic?.()) continue;
      // 接触瞬时中断时用上一次的法线维持约束：否则这几个"悬空帧"不施加摩擦，
      // 有摩擦的轨道会被凭空补回能量。光滑轨道（μ=0）不需要，自由飞行本就守恒。
      const live = this.railNormal(body);
      const prev = this.lastRail.get(id);
      const rail = live ?? (prev && prev.mu > 0 ? prev : null);
      if (!rail) continue;
      if (live) this.lastRail.set(id, live);
      const p = body.getPosition();
      if (this.belts.some((b) => p.x >= b.x1 && p.x <= b.x2 && Math.abs(p.y - b.y) < 0.5)) continue;
      if (!this.nearArc(p.x, p.y)) continue;

      const v = body.getLinearVelocity();
      const speed = Math.hypot(v.x, v.y);
      if (speed < 0.05) continue;
      let tx = -rail.ny;
      let ty = rail.nx;
      if (tx * v.x + ty * v.y < 0) {
        tx = -tx;
        ty = -ty;
      }
      // 速度几乎垂直于轨道（垂直落地、正面撞击）时不介入，保留真实碰撞
      if ((v.x * tx + v.y * ty) / speed < 0.7) continue;

      const frictionLoss = 2 * rail.mu * this.gravity * Math.abs(tx) * speed * dt;
      const target = Math.sqrt(Math.max(0, st.v * st.v + 2 * this.gravity * (st.y - p.y) - frictionLoss));
      const out = Math.min(target, speed * 1.3);
      body.setLinearVelocity(new Vec2(tx * out, ty * out));
      if (this.entityMap.get(id)?.type !== 'block') continue;

      // 滑块姿态贴合轨道；矩形 180° 对称，取与当前角最接近的等价角，避免突然翻面
      body.setAngularVelocity(0);
      let angle = Math.atan2(ty, tx);
      const cur = body.getAngle();
      while (angle - cur > Math.PI / 2) angle -= Math.PI;
      while (angle - cur < -Math.PI / 2) angle += Math.PI;
      body.setTransform(new Vec2(p.x, p.y), angle);
    }
  }

  /**
   * 一个物理步长的完整管线：
   *   外力（重力/弹簧/传送带） → 约束求解（接触/关节/圆环解析） → Force Aggregator
   *   → 积分器（位置/速度/加速度） → PhysicsSnapshot（由 store 在步末取走）
   *
   * 受力分析绝不参与计算，只在步末读取 lastForces；画出来的箭头与刚体状态
   * 因此必然来自同一步，不会出现「画面停了、力还是上一帧」的问题。
   */
  step(dt: number): void {
    if (!this.world) return;
    this.currentDt = dt;
    this.stepIndex += 1;
    this.impacts = [];
    this.forcesSolved = true;
    this.aggregator.begin(dt, this.gravity);
    this.reportedContacts.clear();

    this.preVelocity.clear();
    for (const [id, body] of this.dynamicBodies) {
      const v = body.getLinearVelocity();
      this.preVelocity.set(id, { x: v.x, y: v.y });
    }

    this.addGravityForces();
    this.stepLinks();
    this.applyBeltFriction(dt);
    this.beforeGuide();
    this.world.step(dt, 8, 3);       // 回调中采集接触冲量 → 支持力 / 接触摩擦力
    this.collectSleepingContacts();  // 静止物体睡眠后不再触发 post-solve，补读求解器保存的冲量
    this.afterGuide(dt);
    this.stepBeads(dt);        // 圆环解析约束 → 支持力
    this.addJointReactions(dt); // 绳 / 轻杆关节反力
    // 积分完再同步一次连接件端点：否则快照里的端点还是步进前的质心，
    // 与同一帧的刚体位置差一个步长（约 0.01 m），画面上是一帧滞后。
    this.updateLinkWorlds();

    this.capture();
    this.lastForces = this.aggregator.result();
    if (this.stepIndex % 60 === 0) console.log('[step-debug]', this.stepIndex, 'world=', !!this.world, 'bodies=', this.dynamicBodies.size);

    // 加速度取积分器前后速度差的实测值；合力 / m 另存一份用于教学对照
    this.accelerations = {};
    for (const [id, body] of this.dynamicBodies) {
      const v = body.getLinearVelocity();
      const prev = this.preVelocity.get(id) ?? { x: v.x, y: v.y };
      this.accelerations[id] = { x: (v.x - prev.x) / dt, y: (v.y - prev.y) / dt };
    }
  }

  private addGravityForces(): void {
    for (const [id, body] of this.dynamicBodies) {
      const mass = this.massMap.get(id) ?? 0;
      if (mass <= 0) continue;
      const p = body.getPosition();
      this.aggregator.addGravity(id, mass, { x: p.x, y: p.y });
    }
  }

  /**
   * post-solve：把约束求解器给出的累计冲量换算成力。
   * 法线方向 n 由 A 指向 B，求解器把 P=(Pn·n + Pt·t) 加到 B、从 A 减去，
   * 所以 A 侧取 −P、B 侧取 +P。两个动态物体相撞时两侧各登记一份，可分别分析。
   */
  private collectContact(contact: any, normals: number[], tangents: number[]): void {
    const fa = contact.getFixtureA();
    const fb = contact.getFixtureB();
    const bodyA = fa.getBody();
    const bodyB = fb.getBody();
    const idA = this.bodyIds.get(bodyA) ?? null;
    const idB = this.bodyIds.get(bodyB) ?? null;
    if (!idA && !idB) return;

    const wm: any = contact.getWorldManifold(null);
    if (!wm) return;
    const count = Math.min(wm.pointCount ?? 0, normals.length, tangents.length);
    if (!count) return;

    const n = { x: wm.normal.x, y: wm.normal.y };
    const t = { x: n.y, y: -n.x }; // 与 planck 的 crossVec2Num(n, 1) 一致
    let pn = 0;
    let pt = 0;
    let px = 0;
    let py = 0;
    for (let i = 0; i < count; i += 1) {
      pn += normals[i];
      pt += tangents[i];
      const p = wm.points[i];
      px += p.x;
      py += p.y;
    }
    if (!Number.isFinite(pn) || !Number.isFinite(pt)) return;
    const point = { x: px / count, y: py / count };
    const inv = 1 / this.currentDt;
    const tagA = fa.getUserData?.() as CollideTag | undefined;
    const tagB = fb.getUserData?.() as CollideTag | undefined;
    const mu = contact.getFriction?.() ?? 0;
    const pair = `${idA ?? 'static'}~${idB ?? 'static'}`;

    const emit = (
      ownId: string | null,
      sign: number,
      otherId: string | null,
      otherLabel: string,
      kind: 'surface' | 'body'
    ): void => {
      if (!ownId) return;
      const c: ContactState = {
        id: `${pair}:${ownId}`,
        bodyId: ownId,
        otherId,
        otherLabel,
        point: { ...point },
        normal: vscale(n, sign),
        tangent: vscale(t, sign),
        normalForce: Math.max(0, pn * inv),
        frictionForce: pt * inv,
        mu,
        kind,
      };
      this.aggregator.addContact(c);
    };

    const nameOf = (tag?: CollideTag, id?: string | null): string =>
      tag?.label ?? (id ? this.entityMap.get(id)?.name ?? '物体' : '固定面');

    emit(idA, -1, tagB?.id ?? idB, nameOf(tagB, idB), idB ? 'body' : 'surface');
    emit(idB, 1, tagA?.id ?? idA, nameOf(tagA, idA), idA ? 'body' : 'surface');

    // 碰撞事件：把法向冲量换算成该物体的速度变化，显著大于稳态支持力
    //（g·dt ≈ 0.04 m/s）才算「撞了一下」。弹跳余波用 6 步冷却去重，
    // 同一接触在 25 ms 内只报一次，避免连续小冲量刷屏。
    const massA = idA ? this.massMap.get(idA) ?? 0 : 0;
    const massB = idB ? this.massMap.get(idB) ?? 0 : 0;
    const recordImpact = (
      ownId: string | null,
      mass: number,
      sign: number,
      otherId: string | null,
      otherLabel: string,
      kind: 'surface' | 'body'
    ): void => {
      if (!ownId || mass <= 0) return;
      if (pn / mass <= 0.15) return;
      console.log('[recordImpact]', ownId, 'dv=', (pn / mass).toFixed(2), 'step=', this.stepIndex);
      const cooldownKey = `${pair}:${ownId}`;
      const last = this.impactCooldown.get(cooldownKey) ?? -99;
      if (this.stepIndex - last < 6) return;
      this.impactCooldown.set(cooldownKey, this.stepIndex);

      const body = this.dynamicBodies.get(ownId);
      const prev = this.preVelocity.get(ownId) ?? { x: 0, y: 0 };
      const now = body?.getLinearVelocity() ?? { x: 0, y: 0 };
      const dir = vscale(n, sign);
      this.impacts.push({
        key: `${this.stepIndex}:${ownId}:${pair}`,
        bodyId: ownId,
        otherId,
        otherLabel,
        point: { ...point },
        normal: dir,
        impulse: pn,
        mass,
        speedBefore: prev.x * dir.x + prev.y * dir.y,
        speedAfter: now.x * dir.x + now.y * dir.y,
        energyDelta: 0.5 * mass * (now.x ** 2 + now.y ** 2 - prev.x ** 2 - prev.y ** 2),
        kind,
      });
    };
    recordImpact(idA, massA, -1, tagB?.id ?? idB, nameOf(tagB, idB), idB ? 'body' : 'surface');
    recordImpact(idB, massB, 1, tagA?.id ?? idA, nameOf(tagA, idA), idA ? 'body' : 'surface');
  }

  /**
   * 静止物体会被求解器置为睡眠，此后不再触发 post-solve，但其接触 manifold
   * 仍保留上一次求解的累计冲量（稳态下恒等于 mg·dt）。直接读取它，而不是
   * 用「合力为零 → N = mg」这种反推：数据依然来自约束求解器。
   */
  private collectSleepingContacts(): void {
    for (const [, body] of this.dynamicBodies) {
      for (let ce = body.getContactList(); ce; ce = ce.next) {
        const contact = ce.contact;
        if (!contact.isTouching() || this.reportedContacts.has(contact)) continue;
        const m = contact.getManifold();
        const normals: number[] = [];
        const tangents: number[] = [];
        for (let i = 0; i < m.pointCount; i += 1) {
          normals.push(m.points[i].normalImpulse);
          tangents.push(m.points[i].tangentImpulse);
        }
        if (normals.length) this.collectContact(contact, normals, tangents);
      }
    }
  }

  /** 绳 / 轻杆的作用力只能由关节求解器给出；getReactionForce 返回作用在 bodyB 上的力 */
  private addJointReactions(dt: number): void {
    const invDt = 1 / dt;
    for (const ref of this.ropeJoints) {
      if (!ref.joint?.getReactionForce) continue;
      const r = ref.joint.getReactionForce(invDt);
      if (!r || !Number.isFinite(r.x) || !Number.isFinite(r.y)) continue;
      const link = this.linkMap.get(ref.linkId);
      const label = this.entityMap.get(ref.linkId)?.name ?? (link?.rigid ? '轻杆' : '绳');
      const a = ref.joint.getAnchorA();
      const b = ref.joint.getAnchorB();
      const push = (body: any, vector: V2, point: V2): void => {
        const id = this.bodyIds.get(body);
        if (!id) return;
        this.aggregator.add(id, 'tension', vector, point, {
          id: `tension:${ref.linkId}:${id}`,
          sourceId: ref.linkId,
          sourceLabel: label,
          label: link?.rigid ? '轻杆作用力' : '绳张力',
        });
        if (link) link.force = vlen(vector);
      };
      push(ref.bodyB, { x: r.x, y: r.y }, { x: b.x, y: b.y });
      push(ref.bodyA, { x: -r.x, y: -r.y }, { x: a.x, y: a.y });
    }
  }

  /**
   * t=0 的支持力 / 摩擦力也需要一次约束求解，但又不能让物体真的前进一个步长。
   *
   * 做法：正常步进一次 → 留下这一步的力数据 → 用同一场景重建世界。
   * 重建后是精确的初态（没有任何求解残留），而力数据正是「从初态出发的第一步」
   * 求解出的结果。因此 t=0 的受力图与真正播放时第一帧完全一致，且不影响
   * 确定性重放与物理自检（自检脚本不调用本方法）。
   */
  primeInitialForces(): void {
    if (!this.world || !this.builtScene) return;
    this.step(this.fixedStep);
    const forces = this.aggregator.result();
    this.build(this.builtScene, this.builtSmooth);
    this.lastForces = forces;
    this.accelerations = {};
    this.forcesSolved = true;
    this.capture();
  }

  /** 步末产出快照：纯数据，可冻结、回放、导出，不含任何 Planck 对象引用 */
  snapshot(index: number, timestamp: number): PhysicsSnapshot {
    const forces = this.lastForces.forces;
    const beadMap = new Map(this.beads.map((b) => [b.id, b]));
    const bodies: Record<string, PhysicsBody> = {};
    const allForces: Record<string, AppliedForce[]> = {};

    for (const [id, body] of this.dynamicBodies) {
      const e = this.entityMap.get(id);
      const p = body.getPosition();
      const v = body.getLinearVelocity();
      const mass = Math.max(1e-6, this.massMap.get(id) ?? 0);
      const list = forces[id] ?? [];
      allForces[id] = list;

      let net: V2 = { x: 0, y: 0 };
      for (const f of list) net = vadd(net, f.vector);

      const bead = beadMap.get(id);
      let circular: PhysicsBody['circular'] = null;
      if (bead && bead.contact) {
        const radial = { x: Math.cos(bead.theta), y: Math.sin(bead.theta) };
        let tangential = { x: -radial.y, y: radial.x };
        if (bead.omega < 0) tangential = vscale(tangential, -1);
        circular = {
          center: { x: bead.cx, y: bead.cy },
          radius: bead.L,
          radial,
          tangential,
          speed: Math.abs(bead.L * bead.omega),
          theta: bead.theta,
          omega: bead.omega,
          contact: true,
        };
      }

      bodies[id] = {
        id,
        name: e?.name ?? id,
        type: e?.type === 'ball' ? 'ball' : 'block',
        mass,
        position: { x: p.x, y: p.y },
        velocity: { x: v.x, y: v.y },
        acceleration: { ...(this.accelerations[id] ?? { x: 0, y: 0 }) },
        rotation: body.getAngle(),
        angularVelocity: body.getAngularVelocity(),
        isStatic: false,
        friction: e ? num(e, 'friction', 0.3) : 0.3,
        restitution: e ? num(e, 'restitution', 0) : 0,
        forces: list,
        contacts: this.lastForces.contacts.filter((c) => c.bodyId === id),
        netForce: net,
        netMagnitude: vlen(net),
        theoreticalAcceleration: vscale(net, 1 / mass),
        circular,
      };
    }

    const links: Record<string, LinkState> = {};
    for (const link of this.links) {
      links[link.id] = {
        id: link.id,
        type: link.type,
        a: this.linkEndView(link.a),
        b: this.linkEndView(link.b),
        length: link.L0 + link.extension,
        restLength: link.L0,
        extension: link.extension,
        force: link.force,
        slack: link.slack,
      };
    }

    return {
      index,
      timestamp,
      fixedStep: this.fixedStep,
      gravity: this.gravity,
      bodies,
      forces: allForces,
      contacts: this.lastForces.contacts,
      impacts: this.impacts,
      links,
      solved: this.forcesSolved,
    };
  }

  /** 确定性重放：从保存的初始场景重建世界，回到与首次运行逐位相同的 t=0 */
  replayFrom(scene: Scene, smooth: boolean): void {
    this.destroy();
    this.build(scene, smooth);
    this.primeInitialForces();
  }

  capture(): void {
    const next: Record<string, BodyState> = {};
    for (const [id, body] of this.dynamicBodies) {
      const p = body.getPosition();
      const v = body.getLinearVelocity();
      next[id] = { x: p.x, y: p.y, angle: body.getAngle(), vx: v.x, vy: v.y };
      if (p.y < -30 || Math.abs(p.x) > 200) this.outOfBounds = true;
    }
    this.states = next;
  }

  writeBack(scene: Scene): void {
    for (const e of scene.entities) {
      const s = this.states[e.id];
      if (!s) continue;
      e.x = s.x;
      e.y = s.y;
      e.rotation = (s.angle * 180) / Math.PI;
    }
  }

  destroy(): void {
    this.world = null;
    this.dynamicBodies.clear();
    this.radiusMap.clear();
    this.massMap.clear();
    this.bodyIds.clear();
    this.beads = [];
    this.links = [];
    this.linkMap.clear();
    this.ropeJoints = [];
    this.belts = [];
    this.segments = [];
    this.arcSegments = [];
    this.pathPoints = [];
    this.entityMap.clear();
    this.linkedBodies.clear();
    this.guideSpeeds.clear();
    this.lastRail.clear();
    this.preVelocity.clear();
    this.reportedContacts.clear();
    this.impacts = [];
    this.impactCooldown.clear();
    this.stepIndex = 0;
    this.accelerations = {};
    this.lastForces = { forces: {}, contacts: [] };
    this.forcesSolved = false;
    this.states = {};
    this.outOfBounds = false;
  }
}
