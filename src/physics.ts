import { World, Vec2, Box, Circle, Chain, Polygon, DistanceJoint, RopeJoint, Settings } from 'planck';
import type { BodyState, Entity, Scene, Vec2Model } from './types';
import { linkEnds, nearestPointOnEntity, num, str, bool, hasExplicitEnds, endBodyId, pendulumEnds, pendulumBobId } from './scene';
import { resolvePaths } from './paths';
import { arcPoints, arcStartAngle } from './extra-components';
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

/**
 * 碰撞过滤位。
 *
 * 半圆环/圆环平时走解析约束（Bead），没有实体碰撞面；但被绳/弹簧连着的物体
 * 不能交给解析约束——它会把这具刚体设成 kinematic，绳关节和弹簧力全部失效，
 * 绳子会被画面拉到远超设定长度。这类物体改走真实碰撞面，
 * 过滤位保证只有它们会与圆环外壳接触，普通物体仍是原来的解析模型。
 */
const CAT_DEFAULT = 0x0001;
const CAT_LINKED = 0x0002;
/** 整圆实体壳：普通物体与它碰撞，解析质点通过过滤位明确排除，避免双重约束 */
const CAT_RING = 0x0004;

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
  /** 用户显式指定的端点：不再按距离自动吸附，也不会被运动中的物体「接住」 */
  explicit?: boolean;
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

/** 圆环/半圆环的解析约束参数：build 时登记，运行中每步用它接管进入环内的物体 */
interface RingSpec {
  id: string;
  x: number;
  y: number;
  R: number;
  inner: boolean;
  arcBounds?: { min: number; max: number };
}

/** 连接件端点离刚体表面的吸附距离（米） */
const LINK_ATTACH_RADIUS = 0.45;
/** 连接件端点离固定面的吸附距离（米） */
const LINK_SURFACE_RADIUS = 0.4;
/** 运动中自由端捕获刚体的间隙（米） */
const LINK_CAPTURE_GAP = 0.12;
/** 弹簧线圈的碰撞厚度（米） */
const COIL_RADIUS = 0.03;
/** 运行中接管圆环物体后，用几帧把半径平滑过渡到壁（避免单帧瞬移） */
const BEAD_BLEND_STEPS = 6;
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

/**
 * 电磁场区域（矩形）：匀强电场 E 与垂直纸面的磁场 B。
 * E 用「大小 + 方向角」表达，B 用带符号的 z 分量（正＝向外 ⊙）。
 */
interface FieldSpec {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  ex: number;
  ey: number;
  B: number;
}

/**
 * 叠加后的合场。
 * 多个场区重叠时按叠加原理合成：E 矢量相加、B（垂直纸面分量）代数和。
 * ids 保留参与叠加的场区，受力图据此显示来源。
 */
interface CombinedField {
  ex: number;
  ey: number;
  B: number;
  ids: string[];
}

/**
 * 理想定滑轮：轮体本身不参与碰撞，两端物体由一根不可伸长绳耦合。
 * 绳长约束 (y_w − y_A) + (y_w − y_B) = rest，等价于 v_A.y + v_B.y = 0，
 * 用冲量法求解张力，重力自然给出阿特伍德加速度 a = (m_B − m_A)g/(m_A + m_B)。
 */
interface PulleySpec {
  id: string;
  x: number;
  y: number;
  r: number;
  aId: string | null;
  bId: string | null;
  rest: number;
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
  /** 接管瞬间的实际半径：用它平滑过渡到 L，避免一帧内瞬移到壁上 */
  captureL?: number;
  /** 剩余过渡步数 */
  blend?: number;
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
  /** 圆环 / 半圆环的解析约束参数（运行中要能接管刚落入环内的物体） */
  private rings: RingSpec[] = [];
  /**
   * 滑出半圆环端点后还在碗口附近的物体：确认甩到环外之前不重新接管。
   * （落回碗里时应该能再接住，所以这里只是暂缓，不是永久拒绝。）
   */
  private detached = new Set<string>();
  /**
   * 因为支持力 N < 0 而真实脱离的物体（过顶临界、拱桥飞出）。
   * 这是物理结论，不是几何擦边：脱离后已经交回刚体引擎做抛体运动，
   * 绝不能下一步又被解析约束抓回去。
   */
  private released = new Set<string>();
  private links: Link[] = [];
  private linkMap = new Map<string, Link>();
  private belts: Belt[] = [];
  private fields: FieldSpec[] = [];
  /** 理想定滑轮的等长约束；两端物体登记进 pulleyBodies，不参与过弯导向 */
  private pulleys: PulleySpec[] = [];
  private pulleyBodies = new Set<string>();
  /** 本步处在电磁场里的带电体：这类物体不能再走"按重力势能补速率"的过弯导向 */
  private fieldBodies = new Set<string>();
  private segments: { ax: number; ay: number; bx: number; by: number }[] = [];
  /** 接缝圆角段：只在过弯区启用无损导向，避免影响碰撞/弹簧/传送带 */
  private arcSegments: { ax: number; ay: number; bx: number; by: number }[] = [];
  /** 焊接/倒角后的轨道路径，连接件吸附表面时与碰撞面共用 */
  private pathPoints: Vec2Model[][] = [];
  private entityMap = new Map<string, Entity>();
  /** 被弹簧/绳连住的物体：不参与无损导向，否则会把弹簧做的功补掉 */
  private linkedBodies = new Set<string>();
  /**
   * 需要圆环实体外壳的刚体：绳/弹簧/单摆连接件，以及显式开启真实转动的球。
   * 这些物体不能交给解析质点模型（会废掉关节或转动），只能走真实碰撞面。
   */
  private shellBodies = new Set<string>();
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
      this.collectContact(contact, impulse.normalImpulses ?? [], impulse.tangentImpulses ?? []);
    });

    this.buildTracks(world, scene, smooth);

    const rings: Entity[] = [];
    for (const e of scene.entities) {
      if (e.type === 'ring' || e.type === 'arc') rings.push(e);
      else if (e.type === 'wall' || e.type === 'bumper') this.buildWall(world, e);
      else if (e.type === 'ground' || e.type === 'incline') this.buildStatic(world, e);
      else if (e.type === 'belt') this.buildBelt(world, e);
      else if (e.type === 'block' || e.type === 'ball') this.buildDynamic(world, e);
      else if (e.type === 'wedge') this.buildWedge(world, e);
      else if (e.type === 'efield') this.fields.push(this.buildField(e));
      else if (e.type === 'pulley') this.buildPulley(world, e);
    }
    // 连接件先建：圆环接管前要知道哪些物体被绳/弹簧连着（它们不能变成 Bead）
    this.buildLinks(world, scene);
    // 单摆内部带一个动态摆球，同样属于「被连接刚体」，必须在圆环接管前登记
    this.buildPendulums(world, scene);
    for (const link of this.links) {
      if (link.a.bodyId) this.linkedBodies.add(link.a.bodyId);
      if (link.b.bodyId) this.linkedBodies.add(link.b.bodyId);
    }
    this.markLinkedFilters();
    this.attachPulleys();
    for (const ring of rings) this.attachRing(world, ring);
    this.placeBeads();
    this.capture();
  }

  private buildField(e: Entity): FieldSpec {
    const E = num(e, 'E', 0);
    const dir = (num(e, 'edir', 90) * Math.PI) / 180;
    return {
      id: e.id,
      x: e.x,
      y: e.y,
      w: num(e, 'width', 6),
      h: num(e, 'height', 4),
      ex: E * Math.cos(dir),
      ey: E * Math.sin(dir),
      B: num(e, 'B', 0),
    };
  }

  /**
   * 可动斜劈：动态三角形刚体。斜边就是可站立斜面，底面在地面上滑动。
   * 刻意不进 paths.ts 的静态焊接路径——它是会动的，焊进 Chain 就等于固定住了。
   */
  private buildWedge(world: any, e: Entity): void {
    const len = Math.max(0.2, num(e, 'length', 3));
    const h = len * Math.tan((num(e, 'angle', 30) * Math.PI) / 180);
    const mass = Math.max(0.05, num(e, 'mass', 2));
    const friction = num(e, 'friction', 0);
    const restitution = num(e, 'restitution', 0);
    const body = world.createBody({
      type: 'dynamic',
      position: new Vec2(e.x, e.y),
      angle: (e.rotation * Math.PI) / 180,
      linearDamping: 0,
      // 斜劈保持水平：被滑块撞一下就翻倒的话，课本的动量守恒模型没法演示
      angularDamping: 0.4,
      bullet: true,
    });
    const area = Math.max(1e-4, (len * h) / 2);
    const fixture = body.createFixture(
      new Polygon([new Vec2(0, 0), new Vec2(len, 0), new Vec2(len, h)]),
      { density: mass / area, friction, restitution }
    );
    fixture.setUserData(bodyTag(friction, restitution, e.id, e.name));
    this.dynamicBodies.set(e.id, body);
    this.bodyIds.set(body, e.id);
    this.radiusMap.set(e.id, Math.max(len, h) / 2);
    this.massMap.set(e.id, body.getMass());
  }

  /** 轮体只是绕绳的几何标记：设为 sensor，避免物体撞到轮缘（理想滑轮不接触） */
  private buildPulley(world: any, e: Entity): void {
    const r = Math.max(0.05, num(e, 'radius', 0.35));
    const wheel = world.createBody({ type: 'static', position: new Vec2(e.x, e.y) });
    wheel.createFixture(new Circle(r), { isSensor: true });
    this.pulleys.push({ id: e.id, x: e.x, y: e.y, r, aId: null, bId: null, rest: 0 });
  }

  /** 所有刚体建完后，把轮左右两侧最近的物体接到同一根绳上 */
  private attachPulleys(): void {
    for (const p of this.pulleys) {
      const candidates: { id: string; x: number; y: number }[] = [];
      for (const [id, body] of this.dynamicBodies) {
        const pos = body.getPosition();
        if (pos.y > p.y - p.r) continue; // 绳两端必须垂在轮下方
        candidates.push({ id, x: pos.x, y: pos.y });
      }
      const nearest = (targetX: number, exclude?: string) => {
        let best: { id: string; x: number; y: number } | null = null;
        let bestD = Infinity;
        for (const c of candidates) {
          if (c.id === exclude) continue;
          const d = Math.abs(c.x - targetX);
          if (d < bestD) {
            bestD = d;
            best = c;
          }
        }
        return bestD <= p.r + 1.5 ? best : null;
      };
      const a = nearest(p.x - p.r);
      const b = nearest(p.x + p.r, a?.id);
      if (!a || !b) continue;
      p.aId = a.id;
      p.bId = b.id;
      p.rest = (p.y - a.y) + (p.y - b.y);
      this.pulleyBodies.add(a.id);
      this.pulleyBodies.add(b.id);
    }
  }

  /**
   * 理想绳约束：按冲量法解 v_A.y + v_B.y = 0 并登记张力。
   * 绳只能拉不能推，λ < 0（绳会松弛）时不施加约束。
   */
  private stepPulleys(dt: number): void {
    for (const p of this.pulleys) {
      if (!p.aId || !p.bId) continue;
      const A = this.dynamicBodies.get(p.aId);
      const B = this.dynamicBodies.get(p.bId);
      const mA = this.massMap.get(p.aId) ?? 0;
      const mB = this.massMap.get(p.bId) ?? 0;
      if (!A || !B || mA <= 0 || mB <= 0) continue;
      const invA = 1 / mA;
      const invB = 1 / mB;
      const wa = invA / (invA + invB);

      const pa = A.getPosition();
      const pb = B.getPosition();
      const err = (p.y - pa.y) + (p.y - pb.y) - p.rest;
      if (Math.abs(err) > 1e-9) {
        A.setPosition(new Vec2(pa.x, pa.y + err * wa));
        B.setPosition(new Vec2(pb.x, pb.y + err * (1 - wa)));
      }

      const va = A.getLinearVelocity();
      const vb = B.getLinearVelocity();
      const lambda = Math.max(0, -(va.y + vb.y) / (invA + invB));
      if (lambda <= 0) continue;
      A.setLinearVelocity(new Vec2(va.x, va.y + lambda * invA));
      B.setLinearVelocity(new Vec2(vb.x, vb.y + lambda * invB));
      const T = lambda / dt;
      const label = this.entityMap.get(p.id)?.name ?? '定滑轮';
      const pa2 = A.getPosition();
      const pb2 = B.getPosition();
      this.aggregator.add(p.aId, 'tension', { x: 0, y: T }, { x: pa2.x, y: pa2.y }, {
        id: `tension:${p.id}:${p.aId}`,
        sourceId: p.id,
        sourceLabel: label,
        symbol: 'T',
        label: '绳张力',
      });
      this.aggregator.add(p.bId, 'tension', { x: 0, y: T }, { x: pb2.x, y: pb2.y }, {
        id: `tension:${p.id}:${p.bId}`,
        sourceId: p.id,
        sourceLabel: label,
        symbol: 'T',
        label: '绳张力',
      });
    }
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
   * 弹簧/绳：两端连接。
   *
   * 自动模式（默认）：按距离吸附最近的物体 / 固定面 / 悬空点，摆放位置即连接关系。
   * 显式模式：用户拖过端点或在面板里选过连接方式后，每端严格按 params.aBody / bBody
   * 绑定到指定刚体，未绑定的端固定在世界坐标上，不再自动吸附或被路过物体接住。
   */
  private buildLinks(world: any, scene: Scene): void {
    for (const e of scene.entities) {
      if (e.type !== 'spring' && e.type !== 'rope') continue;
      const { a, b } = linkEnds(e);
      const explicit = hasExplicitEnds(e);
      const endA = explicit ? this.resolvePinnedEnd(e, 'a', a) : this.resolveLinkEnd(scene, a);
      const endB = explicit ? this.resolvePinnedEnd(e, 'b', b) : this.resolveLinkEnd(scene, b, endA.body);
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
        // 两端都固定在世界上时没有可求解的动力学：planck 不会初始化该关节的
        // 约束矢量，之后读反力会崩。这种绳只作静态展示，不建关节、张力恒为 0。
        if (endA.body || endB.body) {
          // 绳 / 轻杆的张力来自关节约束求解器，步进后读 getReactionForce
          this.ropeJoints.push({ linkId: e.id, joint, bodyA: anchorA, bodyB: anchorB });
        } else {
          world.destroyJoint(joint);
        }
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
   * 单摆：静态悬点 + 动态摆球 + 刚化摆线（DistanceJoint）。
   *
   * 为什么不用现有「绳」组件拼：单摆是一个组件，摆长、初始摆角、摆球质量都在同一处调；
   * 摆球作为组件内部刚体登记，受力分析、张力读数、轨迹都走既有管线。
   * 摆球同时登记为「被连接刚体」：圆环解析约束绝不能把它设成 kinematic，
   * 否则摆线张力会被废掉（与绳吊球是同一个坑）。
   */
  private buildPendulums(world: any, scene: Scene): void {
    for (const e of scene.entities) {
      if (e.type !== 'pendulum') continue;
      const { pivot, bob, length, radius } = pendulumEnds(e);
      const bobId = pendulumBobId(e);
      const mass = Math.max(0.01, num(e, 'mass', 0.5));
      const density = mass / (Math.PI * radius * radius);
      const body = world.createBody({
        type: 'dynamic',
        position: new Vec2(bob.x, bob.y),
        linearDamping: 0,
        angularDamping: 0,
        fixedRotation: true,
        bullet: true,
      });
      const fixture = body.createFixture(new Circle(radius), { density, friction: 0, restitution: 0 });
      fixture.setUserData(bodyTag(0, 0, bobId, `${e.name}·摆球`));

      this.dynamicBodies.set(bobId, body);
      this.bodyIds.set(body, bobId);
      this.radiusMap.set(bobId, radius);
      this.massMap.set(bobId, body.getMass());
      // 合成实体：让受力面板、运动面板与画布按同一个名字/类型查到摆球
      this.entityMap.set(bobId, { ...e, id: bobId, type: 'ball', name: `${e.name}·摆球` });

      const anchor = world.createBody({ type: 'static', position: new Vec2(pivot.x, pivot.y) });
      const joint = world.createJoint(
        new DistanceJoint({
          bodyA: anchor,
          bodyB: body,
          localAnchorA: new Vec2(0, 0),
          localAnchorB: new Vec2(0, 0),
          length,
          frequencyHz: 0,
          dampingRatio: 0,
        })
      );
      this.ropeJoints.push({ linkId: e.id, joint, bodyA: anchor, bodyB: body });

      const link: Link = {
        id: e.id,
        type: 'rope',
        a: { body: null, bodyId: null, local: { x: 0, y: 0 }, fixed: { ...pivot }, world: { ...pivot }, kind: 'world', explicit: true },
        b: {
          body,
          bodyId: bobId,
          local: { x: 0, y: 0 },
          fixed: { ...bob },
          world: { ...bob },
          kind: 'body',
          explicit: true,
        },
        L0: length,
        k: 0,
        c: 0,
        rigid: true,
        extension: 0,
        force: 0,
        slack: 0,
      };
      this.links.push(link);
      this.linkMap.set(link.id, link);
      this.linkedBodies.add(bobId);
    }
  }

  /**
   * 电磁场力的施加。
   *
   * 电场：F = qE，与重力同为恒力，直接 applyForce。
   * 磁场：F = qv×B（B 垂直纸面），洛伦兹力不做功、只改变速度方向。
   *   如果也按「每步加一次力」处理，半隐式欧拉会让速率缓慢增长（半径越转越大），
   *   与「匀强磁场里做匀速圆周运动」的课本结论矛盾。
   *   这里按精确解把速度旋转 ωΔt（ω = qB/m），速率严格不变，
   *   半径与周期精确等于 r = mv/(qB)、T = 2πm/(qB)；受力图里的洛伦兹力按 qvB 登记。
   */
  /**
   * 世界坐标点所在的所有匀强场区。
   *
   * 多个场区可能重叠（例如一个只加 B 的大区域里再放一个只加 E 的小区域），
   * 匀强场按叠加原理叠加，所以这里必须返回全部覆盖该点的场区，
   * 不能像过去那样「找到第一个就返回」——那样重叠区只有先声明的那个场生效。
   */
  private fieldsAt(x: number, y: number): FieldSpec[] {
    const out: FieldSpec[] = [];
    for (const f of this.fields) {
      if (Math.abs(x - f.x) <= f.w / 2 && Math.abs(y - f.y) <= f.h / 2) out.push(f);
    }
    return out;
  }

  /**
   * 叠加后的合场：E 按矢量相加，B 按「垂直纸面分量」代数和。
   * 返回 null 表示该点不在任何场区内。
   */
  private combinedFieldAt(x: number, y: number): CombinedField | null {
    const list = this.fieldsAt(x, y);
    if (!list.length) return null;
    let ex = 0;
    let ey = 0;
    let B = 0;
    for (const f of list) {
      ex += f.ex;
      ey += f.ey;
      B += f.B;
    }
    return { ex, ey, B, ids: list.map((f) => f.id) };
  }

  /** 受力图里的场区名字：单个场区用它自己的名字，叠加时标明是合场 */
  private fieldLabel(ids: string[]): string {
    if (ids.length === 1) return this.entityMap.get(ids[0])?.name ?? '电磁场';
    const names = ids.map((id) => this.entityMap.get(id)?.name ?? '电磁场');
    return `合场（${names.join(' + ')}）`;
  }

  private applyFieldForces(): void {
    this.fieldBodies.clear();
    if (!this.fields.length) return;
    for (const [id, body] of this.dynamicBodies) {
      if (!body.isDynamic?.()) continue;
      const e = this.entityMap.get(id);
      const q = e ? num(e, 'charge', 0) : 0;
      if (!q) continue;
      const p = body.getPosition();
      const field = this.combinedFieldAt(p.x, p.y);
      if (!field) continue;
      const mass = this.massMap.get(id) ?? 0;
      if (mass <= 0) continue;
      this.fieldBodies.add(id);
      const fieldName = this.fieldLabel(field.ids);
      // id 用全部场区的组合键保证唯一；sourceId 取主场区，下游按实体 id 定位仍可用
      const sourceKey = field.ids.join('+');
      const sourceId = field.ids[0];

      if (field.ex !== 0 || field.ey !== 0) {
        const fx = q * field.ex;
        const fy = q * field.ey;
        if (Number.isFinite(fx) && Number.isFinite(fy)) {
          body.applyForce(new Vec2(fx, fy), new Vec2(p.x, p.y), true);
          this.aggregator.add(id, 'electric', { x: fx, y: fy }, { x: p.x, y: p.y }, {
            id: `electric:${sourceKey}:${id}`,
            sourceId,
            sourceLabel: fieldName,
            symbol: 'F电',
            label: '电场力',
          });
        }
      }

      if (field.B !== 0) {
        const v = body.getLinearVelocity();
        // F = q v × B ẑ = qB(v_y, −v_x)：速度按 −ωΔt 旋转（ω = qB/m）
        const omega = (q * field.B) / mass;
        const phi = Math.max(-0.35, Math.min(0.35, omega * this.currentDt));
        const cs = Math.cos(phi);
        const sn = Math.sin(phi);
        body.setLinearVelocity(new Vec2(v.x * cs + v.y * sn, -v.x * sn + v.y * cs));
        const fb = { x: q * field.B * v.y, y: -q * field.B * v.x };
        if (Number.isFinite(fb.x) && Number.isFinite(fb.y)) {
          this.aggregator.add(id, 'electric', fb, { x: p.x, y: p.y }, {
            id: `lorentz:${sourceKey}:${id}`,
            sourceId,
            sourceLabel: fieldName,
            symbol: 'F洛',
            label: '洛伦兹力',
          });
        }
      }
    }
  }

  /**
   * 手动施加的恒力：接通 physics-state 里预留的 external 力类型。
   *
   * 必须与场力一样登记进统一受力管线，否则受力图、合力与实验报告都会漏掉它。
   * 处于圆环解析约束下的物体由 stepBeads 直接给速度，applyForce 不会生效，
   * 这里跳过，避免出现「画了箭头但物体不动」的不一致。
   */
  private applyExternalForces(): void {
    for (const [id, body] of this.dynamicBodies) {
      if (!body.isDynamic?.()) continue;
      const e = this.entityMap.get(id);
      if (!e) continue;
      const fx = num(e, 'fx', 0);
      const fy = num(e, 'fy', 0);
      if ((!fx && !fy) || !Number.isFinite(fx) || !Number.isFinite(fy)) continue;
      if (this.beads.some((b) => b.id === id && b.contact)) continue;
      const p = body.getPosition();
      // 外力做功不能被引擎的「轨道能量兜正」误当成接触损失补掉
      this.fieldBodies.add(id);
      body.applyForce(new Vec2(fx, fy), new Vec2(p.x, p.y), true);
      this.aggregator.add(id, 'external', { x: fx, y: fy }, { x: p.x, y: p.y }, {
        id: `external:${id}`,
        sourceId: id,
        sourceLabel: '手动施加',
        symbol: 'F外',
        label: '外力',
      });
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
    // 显式指定的固定端不会被接住，不再提示。
    const near = end.kind === 'world' && !end.explicit && !!this.findLinkBody(end.fixed, 0.6);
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

  /**
   * 显式端点：绑定到用户指定的刚体（质心作为物理锚点），否则固定在给定世界坐标。
   * 若引用的物体已被删除或不再是动态刚体，退化为固定点，不报错也不乱吸。
   */
  private resolvePinnedEnd(e: Entity, which: 'a' | 'b', p: Vec2Model): LinkEnd {
    const bodyId = endBodyId(e, which);
    const body = bodyId ? this.dynamicBodies.get(bodyId) : null;
    if (body) {
      const c = body.getPosition();
      const center = { x: c.x, y: c.y };
      return {
        body,
        bodyId,
        local: { x: 0, y: 0 },
        fixed: { ...center },
        world: { ...center },
        kind: 'body',
        explicit: true,
      };
    }
    return {
      body: null,
      bodyId: null,
      local: { x: 0, y: 0 },
      fixed: { x: p.x, y: p.y },
      world: { x: p.x, y: p.y },
      kind: 'world',
      explicit: true,
    };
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
        // 用户显式固定的端点保持钉住，不被运动中的物体拽走
        if (end.explicit) continue;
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
    const isBumper = e.type === 'bumper';
    const t = num(e, 'thickness', isBumper ? 0.24 : 0.3);
    const h = num(e, 'height', 1.4);
    const mu = num(e, 'friction', isBumper ? 0.2 : 0.3);
    const angle = isBumper ? 0 : (e.rotation * Math.PI) / 180;
    const body = world.createBody({ type: 'static', position: new Vec2(e.x, e.y), angle });
    const fixture = body.createFixture(new Box(t / 2, h / 2), { friction: mu, restitution: 0 });
    // 缓冲垫自带回弹规定：e 由面决定，而不是由撞上来的物体决定
    const eOverride = isBumper ? num(e, 'restitution', 0.8) : undefined;
    fixture.setUserData(surfaceTag(mu, 0, false, e.id, e.name, eOverride));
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
  private attachRing(world: any, ring: Entity): void {
    const isArc = ring.type === 'arc';
    const R = num(ring, 'radius', 1.2);
    const inner = str(ring, 'wall', 'inner') !== 'outer';
    let arcBounds: { min: number; max: number } | undefined;
    if (isArc) {
      // 与 arcPoints 完全一致：基准朝向 + 自转角，否则解析约束的极角区间会和画面对不上
      const start = arcStartAngle(str(ring, 'opening', 'up') as ArcOpening) + radians(num(ring, 'tilt', 0));
      arcBounds = { min: start, max: start + radians(num(ring, 'sweep', 180)) };
    }

    const spec: RingSpec = { id: ring.id, x: ring.x, y: ring.y, R, inner, arcBounds };
    this.rings.push(spec);

    /**
     * 半圆环已经并入 paths.ts 的统一表面：链接刚体直接和那条 Chain 接触。
     * 这里再建一层同点列的外壳，会得到两条重合的接触记录，摩擦也会施加两次。
     * 整圆不是可站立表面，必须单独建一圈实体壳：否则从环外飞来的普通投射物
     * 会先穿过环壁再被解析约束吸进去，画面上看起来就是「穿环」。
     */
    if (!isArc) this.buildRingShell(world, ring, R);
    for (const [id, body] of this.dynamicBodies) {
      if (this.shellBodies.has(id)) continue;
      this.tryAttachBead(spec, id, body);
    }
  }

  /**
   * 整圆的实体外壳：与画布同一份点列，普通物体和 CAT_LINKED 物体都会碰它。
   * 解析质点并不是由外壳托住的，接管时会把自身过滤位排除 CAT_RING，
   * 所以同一物体不会同时吃到「解析约束 + 外壳接触」两份约束。
   */
  private buildRingShell(world: any, ring: Entity, R: number): void {
    const pts = arcPoints(ring.x, ring.y, {
      radius: R,
      sweep: 360,
      opening: 'up',
      wall: 'inner',
      samples: 64,
    });
    if (!pts || pts.length < 2) return;
    const verts = pts.map((p) => new Vec2(p.x, p.y));
    // 闭合链去掉与首点重复的末点
    verts.pop();
    const mu = num(ring, 'friction', 0);
    const body = world.createBody({ type: 'static', position: new Vec2(0, 0) });
    const fixture = body.createFixture(new Chain(verts, true), { friction: mu, restitution: 0 });
    fixture.setUserData(surfaceTag(mu, 0, false, ring.id, ring.name));
    fixture.setFilterData({
      categoryBits: CAT_RING,
      maskBits: CAT_DEFAULT | CAT_LINKED,
      groupIndex: 0,
    });
  }

  /** 解析质点接管时排除整圆外壳，交回刚体引擎时恢复 */
  private setBeadFilter(body: any, attached: boolean): void {
    for (let f = body.getFixtureList(); f; f = f.getNext()) {
      f.setFilterData({
        categoryBits: CAT_DEFAULT,
        maskBits: attached ? 0xffff & ~CAT_RING : 0xffff,
        groupIndex: 0,
      });
    }
  }

  /**
   * 把需要真实碰撞面的刚体标成 CAT_LINKED，使它们能与圆环外壳接触。
   * 除绳/弹簧/单摆外，显式开启「允许转动」的球也不走解析质点：
   * 质点模型把姿态强行设成 θ+π/2，会悄悄抹掉用户打开的自转。
   */
  private markLinkedFilters(): void {
    const mark = (id: string) => {
      const body = this.dynamicBodies.get(id);
      if (!body) return;
      this.shellBodies.add(id);
      for (let f = body.getFixtureList(); f; f = f.getNext()) {
        f.setFilterData({ categoryBits: CAT_DEFAULT | CAT_LINKED, maskBits: 0xffff, groupIndex: 0 });
      }
    };
    for (const id of this.linkedBodies) mark(id);
    for (const id of this.dynamicBodies.keys()) {
      const e = this.entityMap.get(id);
      if (e && bool(e, 'spin', false)) mark(id);
    }
  }

  /**
   * 把一个刚体挂到圆环解析约束上。
   * build 时对「已经在环内」的物体调用一次；运行中由 captureBeads() 每步调用，
   * 这样从碗口落进来的球、滑出弧端点后又落回的球都能重新接管，
   * 而不是因为没有实体碰撞面直接穿过半圆环。
   *
   * 接管时只保留切向速度：径向分量相当于被壁挡住（完全非弹性），
   * 与 e=0 的接触一致，不会凭空多出能量。
   */
  private tryAttachBead(spec: RingSpec, id: string, body: any, strict = false): boolean {
    // 打开「允许转动」的球必须保留刚体姿态，不能被质点模型接管
    const entity = this.entityMap.get(id);
    if (entity && bool(entity, 'spin', false)) return false;
    const r = this.radiusMap.get(id) ?? 0.2;
    const p = body.getPosition();
    const d = Math.hypot(p.x - spec.x, p.y - spec.y);
    const L = spec.inner ? Math.max(0.12, spec.R - r) : spec.R + r;

    if (spec.inner && d > spec.R + 0.05) return false;
    if (!spec.inner && Math.abs(d - L) > 0.8) return false;
    /**
     * 接管必须「已经贴到壁附近」：解析约束接管后会把球心放到 L 上，
     * 如果球还在环内老远（比如从碗口自由落体到半途），接管就等于凭空瞬移。
     * 运行中窗口按径向速度自适应，保证快速下落的球也不会被漏掉一步跨过；
     * 真正落位再由 placeBeads 的 BEAD_BLEND_STEPS 过渡完成。
     *
     * build 时也必须检查：过去对「圆心附近」的球直接接管，重建后球会瞬移到环壁。
     * 现在只接管本来就贴着壁摆放的物体；其余物体留在刚体世界，先与实体壳
     * 正常碰撞，等贴壁后由 captureBeads 平滑接管。
     */
    if (strict) {
      const vNow = body.getLinearVelocity();
      const radial =
        d > 1e-6 ? Math.abs((vNow.x * (p.x - spec.x) + vNow.y * (p.y - spec.y)) / d) : 0;
      const win = Math.max(0.05, radial * Math.max(this.currentDt, 1e-6) * 1.5);
      if (Math.abs(d - L) > win) return false;
    } else if (Math.abs(d - L) > 0.08) {
      return false;
    }

    let theta = Math.atan2(p.y - spec.y, p.x - spec.x);
    if (spec.arcBounds) {
      // O(1) 取模归一化到 [min, min+2π)：原来的 while 循环在 theta/min 为
      // Infinity 时会永远减不到头，engine.step 死循环 → 整个仿真卡死、重置无效。
      const min = spec.arcBounds.min;
      const TWO_PI = Math.PI * 2;
      if (Number.isFinite(theta) && Number.isFinite(min)) {
        theta = min + ((((theta - min) % TWO_PI) + TWO_PI) % TWO_PI);
      }
      if (theta > spec.arcBounds.max + 0.02) return false;
    }
    const v = body.getLinearVelocity();
    const vt = v.x * -Math.sin(theta) + v.y * Math.cos(theta);
    const mass = body.getMass();

    this.setBeadFilter(body, true);
    body.setKinematic();
    this.beads.push({
      id,
      ringId: spec.id,
      body,
      cx: spec.x,
      cy: spec.y,
      L,
      theta,
      omega: vt / L,
      mass,
      inner: spec.inner,
      contact: true,
      normalForce: 0,
      normalVector: { x: 0, y: 0 },
      arcBounds: spec.arcBounds,
      // 运行中接管：从当前位置的半径平滑收到 L，几帧内贴合，肉眼看不到跳变
      captureL: strict ? d : undefined,
      blend: strict ? BEAD_BLEND_STEPS : undefined,
    });
    return true;
  }

  /** 运行中接管新进入环内的物体（整圆内部没有可站立表面，不接管就会直接穿过去） */
  private captureBeads(): void {
    if (!this.rings.length) return;
    const active = new Set<string>();
    for (const bead of this.beads) if (bead.contact) active.add(bead.id);
    for (const spec of this.rings) {
      for (const [id, body] of this.dynamicBodies) {
        if (active.has(id)) continue;
        // 绳/弹簧/单摆与开启转动的球走真实碰撞面，不能被解析约束接管
        if (this.shellBodies.has(id)) continue;
        if (!body.isDynamic?.()) continue;
        const key = `${spec.id}:${id}`;
        if (this.released.has(key)) continue;
        if (this.detached.has(key)) {
          // 刚脱离（过顶临界 / 滑出弧端点）：必须先真正甩到环外才能再接管，
          // 否则球在最高点脱离后会立刻被抓回来，抛体运动根本不会发生。
          const p = body.getPosition();
          const d = Math.hypot(p.x - spec.x, p.y - spec.y);
          if (d <= spec.R + 0.05) continue;
          this.detached.delete(key);
        }
        if (this.tryAttachBead(spec, id, body, true)) active.add(id);
      }
    }
  }

  private stepBeads(dt: number): void {
    for (const bead of this.beads) {
      if (!bead.contact) continue;
      const g = this.gravity;
      const k = g / bead.L;
      const entity = this.entityMap.get(bead.id);
      const charge = entity ? num(entity, 'charge', 0) : 0;
      const mass = bead.mass;

      /**
       * 重力切向分量之外，电场切向分量也改变角速度。
       * 磁场力始终沿径向（速度沿切向），只进入支持力，不做功。
       */
      const alphaAt = (theta: number): number => {
        let alpha = -k * Math.cos(theta);
        if (!charge || mass <= 0) return alpha;
        const px = bead.cx + bead.L * Math.cos(theta);
        const py = bead.cy + bead.L * Math.sin(theta);
        const field = this.combinedFieldAt(px, py);
        if (!field) return alpha;
        const tx = -Math.sin(theta);
        const ty = Math.cos(theta);
        return alpha + (charge * (field.ex * tx + field.ey * ty)) / (mass * bead.L);
      };

      bead.omega += (alphaAt(bead.theta) * dt) / 2;
      bead.theta += bead.omega * dt;
      bead.omega += (alphaAt(bead.theta) * dt) / 2;

      // 半圆环：滑出圆弧端点即离开轨道，交回刚体引擎做抛体运动
      if (
        bead.arcBounds &&
        (bead.theta < bead.arcBounds.min - 0.02 || bead.theta > bead.arcBounds.max + 0.02)
      ) {
        bead.contact = false;
        bead.normalForce = 0;
        bead.normalVector = { x: 0, y: 0 };
        this.setBeadFilter(bead.body, false);
        bead.body.setDynamic();
        bead.body.setLinearVelocity(this.beadVelocity(bead));
        this.detached.add(`${bead.ringId}:${bead.id}`);
        continue;
      }

      const p = {
        x: bead.cx + bead.L * Math.cos(bead.theta),
        y: bead.cy + bead.L * Math.sin(bead.theta),
      };
      const radial = { x: Math.cos(bead.theta), y: Math.sin(bead.theta) };
      const velocity = this.beadVelocity(bead);
      const field = charge ? this.combinedFieldAt(p.x, p.y) : null;
      const forceE = field ? { x: charge * field.ex, y: charge * field.ey } : null;
      const forceB =
        field && field.B !== 0
          ? { x: charge * field.B * velocity.y, y: -charge * field.B * velocity.x }
          : null;
      // 场力的径向分量由壁面支持力承担：内壁时向外为正，外壁时符号相反
      const fieldRadial =
        (forceE?.x ?? 0) * radial.x + (forceE?.y ?? 0) * radial.y +
        (forceB?.x ?? 0) * radial.x + (forceB?.y ?? 0) * radial.y;

      // 内壁：绳模型，支持力指向圆心；外壁：拱桥/杆模型，支持力背离圆心
      // N < 0 即无法维持接触，物体真实脱离圆周运动
      const v2 = bead.L * bead.omega * bead.omega;
      const base = bead.mass * (bead.inner ? v2 - g * Math.sin(bead.theta) : g * Math.sin(bead.theta) - v2);
      const normal = base + (bead.inner ? fieldRadial : -fieldRadial);
      if (normal < 0) {
        // 支持力只能推不能拉：N<0 即脱离，本帧不再有圆环接触力
        bead.contact = false;
        bead.normalForce = 0;
        bead.normalVector = { x: 0, y: 0 };
        this.setBeadFilter(bead.body, false);
        bead.body.setDynamic();
        bead.body.setLinearVelocity(this.beadVelocity(bead));
        // 物理脱离（过顶临界 / 拱桥飞出）：永久交回刚体，不再被解析约束接管
        this.released.add(`${bead.ringId}:${bead.id}`);
        continue;
      }

      // 内壁指向圆心、外壁背离圆心：这是解析约束直接给出的支持力，
      // 不是由位置「推测」出来的 mg·cosθ。
      const dir = bead.inner ? vscale(radial, -1) : radial;
      bead.normalForce = normal;
      bead.normalVector = dir;
      this.aggregator.add(bead.id, 'normal', vscale(dir, normal), p, {
        id: `normal:ring:${bead.ringId}:${bead.id}`,
        sourceId: bead.ringId,
        sourceLabel: this.entityMap.get(bead.ringId)?.name ?? '圆环',
        label: bead.inner ? '圆环支持力' : '桥面支持力',
      });
      if (field) {
        const fieldName = this.fieldLabel(field.ids);
        const sourceKey = field.ids.join('+');
        const sourceId = field.ids[0];
        if (forceE && (forceE.x !== 0 || forceE.y !== 0)) {
          this.aggregator.add(bead.id, 'electric', forceE, p, {
            id: `electric:${sourceKey}:${bead.id}`,
            sourceId,
            sourceLabel: fieldName,
            symbol: 'F电',
            label: '电场力',
          });
        }
        if (forceB && (forceB.x !== 0 || forceB.y !== 0)) {
          this.aggregator.add(bead.id, 'electric', forceB, p, {
            id: `lorentz:${sourceKey}:${bead.id}`,
            sourceId,
            sourceLabel: fieldName,
            symbol: 'F洛',
            label: '洛伦兹力',
          });
        }
      }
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
      // 接管后的几帧里，半径从 captureL 线性收到 L：球是「滑到壁上」而不是一帧跳过去
      let L = bead.L;
      if (bead.blend && bead.blend > 0 && bead.captureL !== undefined) {
        bead.blend -= 1;
        L = bead.L + (bead.captureL - bead.L) * (bead.blend / BEAD_BLEND_STEPS);
        if (bead.blend <= 0) bead.captureL = undefined;
      }
      bead.body.setPosition(
        new Vec2(bead.cx + L * Math.cos(bead.theta), bead.cy + L * Math.sin(bead.theta)),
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
    if (this.fieldBodies.has(id) || this.pulleyBodies.has(id)) return false;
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
      // O(1) 取与 cur 最接近的 π 周期等价角：原 while 循环在 cur 为 Infinity
      // （bead 角度累加溢出）时死循环，卡死 engine.step。取模对巨值/Infinity 都安全。
      if (Number.isFinite(angle) && Number.isFinite(cur)) {
        let d = (angle - cur) % Math.PI;
        if (d > Math.PI / 2) d -= Math.PI;
        else if (d < -Math.PI / 2) d += Math.PI;
        angle = cur + d;
      }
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
    /** 先接管再施场力：被接管的物体由解析模型在 stepBeads 里统一处理，
     *  否则同一步会同时吃到 applyFieldForces 和解析场的两份力。 */
    this.captureBeads();
    this.applyFieldForces();    // 电磁场：qE 与洛伦兹力（速度旋转，不做功）
    this.applyExternalForces(); // 手动施加的恒力（external），lastForces 里可见
    this.beforeGuide();
    this.world.step(dt, 8, 3);       // 回调中采集接触冲量 → 支持力 / 接触摩擦力
    this.collectSleepingContacts();  // 静止物体睡眠后不再触发 post-solve，补读求解器保存的冲量
    this.afterGuide(dt);
    this.stepBeads(dt);        // 圆环解析约束 → 支持力
    this.stepPulleys(dt);      // 理想定滑轮：绳长约束与张力
    this.addJointReactions(dt); // 绳 / 轻杆关节反力
    // 积分完再同步一次连接件端点：否则快照里的端点还是步进前的质心，
    // 与同一帧的刚体位置差一个步长（约 0.01 m），画面上是一帧滞后。
    this.updateLinkWorlds();

    this.capture();
    this.lastForces = this.aggregator.result();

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
      let r: V2 | null = null;
      try {
        r = ref.joint.getReactionForce(invDt);
      } catch {
        // 关节未被求解器初始化时（典型：两端都锚在静态世界点），planck 的
        // getReactionForce 会读未定义矢量抛错。降级为「本步无张力」即可，
        // 绝不能让一次受力读取炸掉整个 step / rebuild，否则播放与重置全部卡死。
        continue;
      }
      if (!r || !Number.isFinite(r.x) || !Number.isFinite(r.y)) continue;
      const link = this.linkMap.get(ref.linkId);
      const ent = this.entityMap.get(ref.linkId);
      const isPendulum = ent?.type === 'pendulum';
      const label = isPendulum ? ent!.name : ent?.name ?? (link?.rigid ? '轻杆' : '绳');
      const a = ref.joint.getAnchorA();
      const b = ref.joint.getAnchorB();
      const push = (body: any, vector: V2, point: V2): void => {
        const id = this.bodyIds.get(body);
        if (!id) return;
        this.aggregator.add(id, 'tension', vector, point, {
          id: `tension:${ref.linkId}:${id}`,
          sourceId: ref.linkId,
          sourceLabel: label,
          label: isPendulum ? '摆线张力' : link?.rigid ? '轻杆作用力' : '绳张力',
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
    this.rings = [];
    this.detached.clear();
    this.released.clear();
    this.links = [];
    this.linkMap.clear();
    this.ropeJoints = [];
    this.belts = [];
    this.fields = [];
    this.pulleys = [];
    this.pulleyBodies.clear();
    this.fieldBodies.clear();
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
