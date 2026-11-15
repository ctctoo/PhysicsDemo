/**
 * 新组件蓝图（Component Blueprint）—— 与受力分析 agent 并行期间产出的零冲突设计稿。
 *
 * 本文件不修改任何现有文件：不扩展 EntityType、不改 params.ts / Palette.vue /
 * StageCanvas.vue / physics.ts。它把「新增一个物理组件需要什么」结构化，
 * 并提供可直接复用的几何与解析函数，等共享文件空闲后按 integration 清单接上即可。
 *
 * 设计原则（沿用项目既有约定）：
 *  1. 几何生成函数返回【世界坐标点列】，渲染与碰撞共用，避免"画的线和撞的面不一致"。
 *  2. 曲线按等弦长采样（圆弧按等角度采样天然等弦长），与 paths.ts 的
 *     resampleByArcLength 口径一致，接触法线不会在小段之间突变。
 *  3. 圆弧类运动沿用 PhysicsEngine.Bead 的解析单自由度积分，
 *     不用关节/折线壁近似——后者会持续耗散能量，与课本结论矛盾。
 *  4. 参数用世界单位（米、度），角度只在界面层转换；内部公式一律弧度。
 *  5. 每个蓝图自带 acceptance（可执行的验收公式），集成时直接转成自检用例。
 */
import type { Vec2Model } from './types';

export type Stage = 'P0' | 'P1' | 'P2';

/** 物理接入策略，对应 physics.ts 里已有的几条通路 */
export type PhysicsStrategy =
  | 'static-chain' // 生成折线 → 交给 paths.ts 统一切分/焊接/倒圆角
  | 'static-box' // 静态凸体（有厚度、可挡住）
  | 'analytic-bead' // 解析单自由度（复用 Bead，能量严格守恒）
  | 'constraint' // 关节约束（绳/杆/滑轮）
  | 'dynamic-body' // 可动刚体
  | 'none'; // 纯标注/显示层

export interface BlueprintField {
  key: string;
  label: string;
  unit?: string;
  kind: 'number' | 'select' | 'boolean';
  min?: number;
  max?: number;
  step?: number;
  options?: { label: string; value: string }[];
  hint?: string;
  /** 'junior' 表示初中/高中都显示 */
  mode: 'junior' | 'senior';
}

export interface Blueprint {
  /** 待加入 EntityType 的新类型名 */
  type: string;
  label: string;
  desc: string;
  /** 30×30 viewBox 的 SVG path，供 Palette.vue 复用 */
  icon: string;
  style: { fill: string; stroke: string };
  defaults: Record<string, number | string | boolean>;
  fields: BlueprintField[];
  strategy: PhysicsStrategy;
  /** 世界坐标点列；(x, y) 是组件锚点 */
  geometry: (params: Record<string, number | string | boolean>, x: number, y: number) => Vec2Model[];
  /** 集成时要改哪些共享文件、改什么 */
  integration: string[];
  /** 验收公式（课本结论，集成后转成 physics-check 用例） */
  acceptance: string[];
  stage: Stage;
}

/* ------------------------------------------------------------------ *
 * 圆弧 / 半圆环：几何 + 解析运动
 * ------------------------------------------------------------------ */

export type ArcOpening = 'up' | 'down' | 'left' | 'right';
export type ArcWall = 'inner' | 'outer';

export interface ArcSpec {
  radius: number;
  /** 圆心角（度），180 = 半圆 */
  sweep: number;
  opening: ArcOpening;
  wall: ArcWall;
  samples: number;
  /** 在「开口朝向」基础上的额外自转角（弧度），让圆弧可以摆到任意姿态 */
  rotation?: number;
}

/** 开口方向决定起始极角；sweep 为正表示逆时针扫过 */
export function arcStartAngle(opening: ArcOpening): number {
  switch (opening) {
    case 'up':
      return Math.PI; // 下半圆：碗
    case 'down':
      return 0; // 上半圆：拱桥
    case 'left':
      return -Math.PI / 2;
    case 'right':
      return Math.PI / 2;
  }
}

/**
 * 圆弧点列，(x, y) 是【圆心】。等角度采样 = 等弦长，天然满足碰撞面均匀。
 * 半圆开口向上时两端点为 (x±R, y)，最低点 (x, y−R)，两端与水平轨道相切。
 */
export function arcPoints(cx: number, cy: number, spec: ArcSpec): Vec2Model[] {
  const R = Math.max(0.05, spec.radius);
  const sweep = (Math.min(360, Math.max(5, spec.sweep)) * Math.PI) / 180;
  const n = Math.max(2, Math.floor(spec.samples));
  // 自转角叠在开口朝向上：4 个基准方向的组合 + 任意角度 = 可以摆到任何姿态
  const start = arcStartAngle(spec.opening) + (spec.rotation ?? 0);
  const out: Vec2Model[] = [];
  for (let i = 0; i <= n; i += 1) {
    const a = start + (sweep * i) / n;
    out.push({ x: cx + R * Math.cos(a), y: cy + R * Math.sin(a) });
  }
  return out;
}

export function arcEndpoints(pts: Vec2Model[]): { a: Vec2Model; b: Vec2Model } {
  return { a: pts[0], b: pts[pts.length - 1] };
}

/** 采样折线的长度，用于校验 R·Δθ */
export function polylineLength(pts: Vec2Model[]): number {
  let s = 0;
  for (let i = 1; i < pts.length; i += 1) s += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  return s;
}

/**
 * 偏角 φ 对应的高度（相对各自基准）。
 *  inner（凹形碗）：φ 从【最低点】量起，h = R(1−cosφ)，端点 φ=π/2 时 h=R
 *  outer（凸形拱桥）：φ 从【最高点】量起，h = R·cosφ，端点 φ=π/2 时 h=0
 */
export function arcHeight(R: number, phi: number, wall: ArcWall): number {
  return wall === 'inner' ? R * (1 - Math.cos(phi)) : R * Math.cos(phi);
}

/** 由高度差和机械能守恒求速率：v² = v₀² + 2g(h₀ − h) */
export function speedFromEnergy(v0: number, h0: number, h: number, g = 9.8): number {
  return Math.sqrt(Math.max(0, v0 * v0 + 2 * g * (h0 - h)));
}

/**
 * 圆弧上的法向支持力。
 *  inner（碗，支持力指向圆心/向上）：N = m(v²/R + g·cosφ)，最低点 N = mg + mv²/R
 *  outer（拱桥，支持力背离圆心）：N = m(g·cosφ − v²/R)，N<0 表示真实脱离
 * 从碗边缘静止滑到最低点 v²=2gR，代入得 N = 3mg（课本经典结论）。
 */
export function arcNormalForce(m: number, v: number, R: number, phi: number, wall: ArcWall, g = 9.8): number {
  const base = g * Math.cos(phi);
  return wall === 'inner' ? m * ((v * v) / R + base) : m * (base - (v * v) / R);
}

/** 凸形拱桥顶点的脱离临界速率 √(gR) */
export function liftOffSpeed(R: number, g = 9.8): number {
  return Math.sqrt(g * R);
}

/** 与 PhysicsEngine.stepBeads 完全一致的切向加速度（θ 从水平正方向逆时针） */
export function beadAccel(theta: number, L: number, g = 9.8): number {
  return -(g / L) * Math.cos(theta);
}

/* ------------------------------------------------------------------ *
 * 组件蓝图清单
 * ------------------------------------------------------------------ */

const n = (p: Record<string, number | string | boolean>, key: string, fallback: number): number => {
  const v = p[key];
  const x = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(x) ? x : fallback;
};

const SURFACE_FIELDS: BlueprintField[] = [
  { key: 'friction', label: '表面摩擦', unit: 'μ', kind: 'number', min: 0, max: 1, step: 0.01, mode: 'junior' },
];

export const BLUEPRINTS: Blueprint[] = [
  {
    type: 'arc',
    label: '半圆环',
    desc: '圆弧轨道/碗形谷/拱桥',
    icon: 'M4 9 A11 11 0 0 0 26 9',
    style: { fill: 'none', stroke: '#5F5E5A' },
    defaults: { radius: 1.2, sweep: 180, opening: 'up', wall: 'inner', friction: 0, tilt: 0 },
    fields: [
      { key: 'radius', label: '半径', unit: 'm', kind: 'number', min: 0.3, max: 4, step: 0.05, mode: 'junior' },
      { key: 'sweep', label: '圆心角', unit: '°', kind: 'number', min: 30, max: 360, step: 5, hint: '180＝半圆，360＝整圆（等价于圆环组件）', mode: 'junior' },
      {
        key: 'tilt', label: '自转角', unit: '°', kind: 'number',
        min: -180, max: 180, step: 1, mode: 'junior',
        hint: '在开口朝向上继续旋转，任意姿态；正值为逆时针',
      },
      {
        key: 'opening', label: '开口朝向', kind: 'select', mode: 'junior',
        options: [
          { label: '向上（碗形谷）', value: 'up' },
          { label: '向下（拱桥）', value: 'down' },
          { label: '向左', value: 'left' },
          { label: '向右', value: 'right' },
        ],
      },
      {
        key: 'wall', label: '壁面模型', kind: 'select', mode: 'junior',
        options: [
          { label: '内壁（凹形，绳模型）', value: 'inner' },
          { label: '外壁（凸形，拱桥/杆模型）', value: 'outer' },
        ],
        hint: '内壁支持力指向圆心；外壁速度过大时 N<0 会真实脱离',
      },
      {
        key: 'friction', label: '表面摩擦', unit: 'μ', kind: 'number',
        min: 0, max: 1, step: 0.01, mode: 'junior',
        hint: '解析约束模型暂不计摩擦（预留）；需要摩擦演示请用 V 形谷或粗糙段',
      },
    ],
    strategy: 'analytic-bead',
    geometry: (p, x, y) =>
      arcPoints(x, y, {
        radius: n(p, 'radius', 1.2),
        sweep: n(p, 'sweep', 180),
        opening: (p.opening as ArcOpening) ?? 'up',
        wall: (p.wall as ArcWall) ?? 'inner',
        samples: n(p, 'samples', 48),
        rotation: (n(p, 'tilt', 0) * Math.PI) / 180,
      }),
    integration: [
      'types.ts: EntityType 增加 arc；Scene 无需改（沿用 entities）',
      'scene.ts: STYLE[arc]、createEntity(arc) 默认参数、entityBounds(arc) 用 arcPoints 包围盒、hitTest 用点到圆弧距离',
      'params.ts: PARAM_SCHEMA.arc 直接用 Blueprint.fields（结构兼容 ParamField）',
      'Palette.vue: items 增加一项，SVG 用 Blueprint.icon',
      'StageCanvas.vue: drawArc 直接画 geometry() 点列；选中时显示圆心/半径/开口手柄',
      'physics.ts: 扩展 attachRing → attachArc，按角度区间判断物体是否在弧上；Bead 增加 thetaMin/thetaMax，滑出端点时 setDynamic 交回刚体引擎',
      'paths.ts: 弧端点与水平轨道相切时纳入统一焊接（复用 T 型交点切分）',
      'physics-check.ts: 增加 N=3mg、√(gR) 脱离、弧长 R·Δθ 三项',
    ],
    acceptance: [
      '半圆采样折线长度 → R·π（采样 48 段误差 <0.1%），相邻弦长相等',
      '从碗边缘静止滑到最低点：v = √(2gR)，N = 3mg',
      '凸形拱桥顶点：v = √(gR) 时 N = 0，v 更大时 N < 0 并脱离',
      '内壁 N<0 或滑出圆弧角度区间时交回刚体引擎，不凭空粘住',
      '解析积分 10 s 机械能漂移 < 0.1%（与现有圆环 Bead 同级）',
    ],
    stage: 'P0',
  },
  {
    type: 'valley',
    label: 'V 形谷',
    desc: '双斜面往返/能量守恒',
    icon: 'M3 7 L15 24 L27 7',
    style: { fill: 'none', stroke: '#5F5E5A' },
    defaults: { halfWidth: 3, depth: 2, friction: 0 },
    fields: [
      { key: 'halfWidth', label: '半宽', unit: 'm', kind: 'number', min: 0.5, max: 10, step: 0.1, mode: 'junior' },
      { key: 'depth', label: '谷深', unit: 'm', kind: 'number', min: 0.2, max: 8, step: 0.1, mode: 'junior' },
      ...SURFACE_FIELDS,
    ],
    strategy: 'static-chain',
    geometry: (p, x, y) => {
      const w = n(p, 'halfWidth', 3);
      const d = n(p, 'depth', 2);
      return [{ x, y }, { x: x + w, y: y - d }, { x: x + 2 * w, y }];
    },
    integration: [
      'scene.ts: createEntity(valley) / entityBounds / hitTest',
      'params.ts + Palette.vue: 按蓝图接入',
      'StageCanvas.vue: 直接画三点折线；谷底手柄调 depth',
      'physics.ts / paths.ts: 把 geometry() 折线并入 collectPieces，自动享受 T 型切分 + 圆角 + 分段摩擦',
    ],
    acceptance: ['μ=0 时从一侧高 h 静止释放，回到另一侧高度 h（误差 <1%）', '谷底圆角后过弯无能量损失（复用第二十二节的过弯约束）', 'μ>0 时每往返一次损失 4μmg·cosθ·s'],
    stage: 'P0',
  },
  {
    type: 'parabola',
    label: '抛物线轨',
    desc: '平抛/斜抛轨迹对照',
    icon: 'M3 8 Q15 30 27 8',
    style: { fill: 'none', stroke: '#5F5E5A' },
    defaults: { span: 6, curvature: 0.25, friction: 0 },
    fields: [
      { key: 'span', label: '水平跨度', unit: 'm', kind: 'number', min: 1, max: 20, step: 0.2, mode: 'junior' },
      { key: 'curvature', label: '曲率系数', unit: '1/m', kind: 'number', min: 0.01, max: 2, step: 0.01, hint: 'y = y₀ − a(x−x₀)²', mode: 'senior' },
      ...SURFACE_FIELDS,
    ],
    strategy: 'static-chain',
    geometry: (p, x, y) => {
      const span = n(p, 'span', 6);
      const a = n(p, 'curvature', 0.25);
      const pts: Vec2Model[] = [];
      const N = 40;
      for (let i = 0; i <= N; i += 1) {
        const u = (i / N - 0.5) * span;
        pts.push({ x: x + span / 2 + u, y: y - a * u * u });
      }
      return pts;
    },
    integration: [
      '几何直接生成点列，物理走 paths.ts 的 static-chain 通路',
      '按弧长等分重采样（resampleByArcLength）后再建碰撞面',
      '配合「轨迹」开关做实验曲线与理论抛物线对照',
    ],
    acceptance: ['采样点严格满足 y = y₀ − a(x−x₀)²', '平抛小球轨迹 y = gx²/(2v₀²) 与 a = g/(2v₀²) 的轨道重合'],
    stage: 'P0',
  },
  {
    type: 'rough',
    label: '粗糙段',
    desc: '局部摩擦做功分段',
    icon: 'M3 18 H27 M6 14 l3 4 M12 14 l3 4 M18 14 l3 4',
    style: { fill: '#EFE9DA', stroke: '#8A877E' },
    defaults: { length: 2, friction: 0.5 },
    fields: [
      { key: 'length', label: '段长', unit: 'm', kind: 'number', min: 0.2, max: 12, step: 0.1, mode: 'junior' },
      ...SURFACE_FIELDS,
    ],
    strategy: 'static-chain',
    geometry: (p, x, y) => [{ x, y }, { x: x + n(p, 'length', 2), y }],
    integration: [
      '并入 collectPieces 后，分段摩擦由 paths.ts 的 frictions 数组自动保留',
      '与光滑轨道拼接处无需额外处理（统一焊接 + 圆角）',
      'StageCanvas.vue 画斜纹填充区分粗糙段',
    ],
    acceptance: ['滑块以 v₀ 通过长 L 的粗糙段：v² = v₀² − 2μgL', '段外 μ=0 时速率不变，拼接处不额外损失能量'],
    stage: 'P0',
  },
  {
    type: 'stairs',
    label: '台阶',
    desc: '多次碰撞与能量损失',
    icon: 'M3 22 H10 V16 H17 V10 H27',
    style: { fill: 'none', stroke: '#5F5E5A' },
    defaults: { steps: 3, rise: 0.4, run: 1, friction: 0 },
    fields: [
      { key: 'steps', label: '级数', kind: 'number', min: 1, max: 12, step: 1, mode: 'junior' },
      { key: 'rise', label: '每级高', unit: 'm', kind: 'number', min: 0.1, max: 2, step: 0.05, mode: 'junior' },
      { key: 'run', label: '每级宽', unit: 'm', kind: 'number', min: 0.2, max: 4, step: 0.1, mode: 'junior' },
      ...SURFACE_FIELDS,
    ],
    strategy: 'static-chain',
    geometry: (p, x, y) => {
      const s = Math.max(1, Math.floor(n(p, 'steps', 3)));
      const rise = n(p, 'rise', 0.4);
      const run = n(p, 'run', 1);
      const pts: Vec2Model[] = [{ x, y }];
      for (let i = 0; i < s; i += 1) {
        pts.push({ x: x + (i + 1) * run, y: y + i * rise });
        pts.push({ x: x + (i + 1) * run, y: y + (i + 1) * rise });
      }
      return pts;
    },
    integration: ['折线并入 static-chain；直角处按 smooth 开关决定是否倒圆角', '需要真实碰撞损失时关闭平滑'],
    acceptance: ['台阶总数 s，总升高 s·rise，总水平 s·run', '关闭平滑时每级碰撞按物体自身 e 损失能量'],
    stage: 'P0',
  },
  {
    type: 'wedge',
    label: '可动斜劈',
    desc: '动量守恒与相对运动',
    icon: 'M4 22 L24 22 L24 8 Z',
    style: { fill: '#F1EFE8', stroke: '#8A877E' },
    defaults: { mass: 2, angle: 30, length: 3, friction: 0 },
    fields: [
      { key: 'mass', label: '斜劈质量', unit: 'kg', kind: 'number', min: 0.1, max: 20, step: 0.1, mode: 'senior' },
      { key: 'angle', label: '倾角', unit: '°', kind: 'number', min: 5, max: 80, step: 1, mode: 'junior' },
      { key: 'length', label: '底边长', unit: 'm', kind: 'number', min: 0.5, max: 8, step: 0.1, mode: 'junior' },
      ...SURFACE_FIELDS,
    ],
    strategy: 'dynamic-body',
    geometry: (p, x, y) => {
      const L = n(p, 'length', 3);
      const h = L * Math.tan((n(p, 'angle', 30) * Math.PI) / 180);
      return [{ x, y }, { x: x + L, y }, { x: x + L, y: y + h }, { x, y }];
    },
    integration: [
      'physics.ts: 建动态刚体（Polygon），与地面接触、可水平滑动；斜边作为其 fixture',
      '与滑块接触时走物体↔物体摩擦规则（√(μ₁μ₂)）',
      '注意：动态斜面不能进 paths.ts 的静态焊接路径',
    ],
    acceptance: ['水平方向动量守恒 m₁v₁ + m₂v₂ = 0', 'μ=0 时系统机械能守恒'],
    stage: 'P2',
  },
  {
    type: 'pulley',
    label: '定滑轮',
    desc: '绳约束/阿特伍德机',
    icon: 'M15 6 a5 5 0 1 0 0.01 0 M15 6 V3 M9 11 V24 M21 11 V24',
    style: { fill: 'none', stroke: '#8A877E' },
    defaults: { radius: 0.35 },
    fields: [{ key: 'radius', label: '轮半径', unit: 'm', kind: 'number', min: 0.1, max: 1.5, step: 0.05, mode: 'junior' }],
    strategy: 'constraint',
    geometry: (p, x, y) => {
      const r = n(p, 'radius', 0.35);
      const pts: Vec2Model[] = [];
      for (let i = 0; i <= 36; i += 1) {
        const a = (i / 36) * Math.PI * 2;
        pts.push({ x: x + r * Math.cos(a), y: y + r * Math.sin(a) });
      }
      return pts;
    },
    integration: [
      'physics.ts: 用两段 RopeJoint + 一个静态轮体实现等长约束，或复用 Bead 的解析绳模型',
      '绳两端自动吸附最近物体（复用 buildLinks 的 resolveLinkEnd）',
      '理想滑轮：绳张力处处相等、无转动惯量',
    ],
    acceptance: ['阿特伍德机 a = (m₂−m₁)g/(m₁+m₂)', '绳长约束：两端位移大小相等、方向相反'],
    stage: 'P2',
  },
  {
    type: 'bumper',
    label: '弹性缓冲垫',
    desc: '自带恢复系数的挡板',
    icon: 'M6 6 V24 M10 8 q6 7 0 14 M16 8 q6 7 0 14',
    style: { fill: '#E8F1E6', stroke: '#1D9E75' },
    defaults: { height: 1.4, thickness: 0.24, restitution: 0.8, friction: 0.2 },
    fields: [
      { key: 'height', label: '高度', unit: 'm', kind: 'number', min: 0.2, max: 6, step: 0.1, mode: 'junior' },
      { key: 'thickness', label: '厚度', unit: 'm', kind: 'number', min: 0.05, max: 1, step: 0.01, mode: 'junior' },
      {
        key: 'restitution', label: '恢复系数', unit: 'e', kind: 'number',
        min: 0, max: 1, step: 0.01, mode: 'junior',
        hint: '缓冲垫自己的回弹规定：撞它的物体按这个 e 反弹（h′ = e²h），不取物体自身的 e',
      },
      { key: 'friction', label: '表面摩擦', unit: 'μ', kind: 'number', min: 0, max: 1, step: 0.01, mode: 'junior' },
    ],
    strategy: 'static-box',
    geometry: (p, x, y) => {
      const h = n(p, 'height', 1.4);
      const t = n(p, 'thickness', 0.24);
      return [
        { x: x - t / 2, y: y - h / 2 },
        { x: x + t / 2, y: y - h / 2 },
        { x: x + t / 2, y: y + h / 2 },
        { x: x - t / 2, y: y + h / 2 },
      ];
    },
    integration: [
      'physics.ts: 静态 Box，fixture 的 CollideTag 带 eOverride',
      'collision.ts: effectiveRestitution 优先使用面的 eOverride',
    ],
    acceptance: ['从 h 静止落下反弹到 h′ = e²h（误差 <3%）', '同一物体撞普通挡板仍用物体自身的 e'],
    stage: 'P0',
  },
  {
    type: 'pendulum',
    label: '单摆',
    desc: '摆长/周期/张力',
    icon: 'M15 4 V18 M15 18 a4 4 0 1 0 0.01 0',
    style: { fill: 'none', stroke: '#8A877E' },
    defaults: { length: 1.2, angle0: 30, radius: 0.12, mass: 0.5 },
    fields: [
      { key: 'length', label: '摆长', unit: 'm', kind: 'number', min: 0.3, max: 8, step: 0.05, mode: 'junior' },
      { key: 'angle0', label: '初始摆角', unit: '°', kind: 'number', min: 0, max: 85, step: 1, mode: 'junior' },
      { key: 'radius', label: '摆球半径', unit: 'm', kind: 'number', min: 0.03, max: 0.4, step: 0.01, mode: 'junior' },
      { key: 'mass', label: '摆球质量', unit: 'kg', kind: 'number', min: 0.05, max: 10, step: 0.05, mode: 'junior' },
    ],
    strategy: 'constraint',
    geometry: (p, x, y) => {
      const L = n(p, 'length', 1.2);
      const a = (n(p, 'angle0', 30) * Math.PI) / 180 - Math.PI / 2;
      return [{ x, y }, { x: x + L * Math.cos(a), y: y + L * Math.sin(a) }];
    },
    integration: [
      'physics.ts: 静态悬点 + 动态摆球 + 刚化摆线（DistanceJoint），张力由关节求解器给出',
      '摆球登记为被连接刚体，圆环解析约束不会接管它',
    ],
    acceptance: ['小角周期 T = 2π√(L/g)', '最低点张力最大，最高点最小', '摆线不做功，机械能守恒'],
    stage: 'P0',
  },
  {
    type: 'efield',
    label: '电磁场',
    desc: '匀强电场/磁场区域',
    icon: 'M4 6 H26 M4 15 H26 M4 24 H26 M9 6 V24 M15 6 V24 M21 6 V24',
    style: { fill: 'rgba(8,145,178,0.07)', stroke: '#0891B2' },
    defaults: { width: 6, height: 4, E: 20, edir: 90, B: 0 },
    fields: [
      { key: 'width', label: '场区宽', unit: 'm', kind: 'number', min: 1, max: 20, step: 0.5, mode: 'junior' },
      { key: 'height', label: '场区高', unit: 'm', kind: 'number', min: 1, max: 20, step: 0.5, mode: 'junior' },
      {
        key: 'E', label: '电场强度 E', unit: 'N/C', kind: 'number',
        min: 0, max: 200, step: 5, mode: 'junior',
        hint: '带电体受电场力 F = qE；场区里的物体会按电荷量被推动。与其他场区重叠时 E 矢量叠加',
      },
      { key: 'edir', label: '电场方向', unit: '°', kind: 'number', min: 0, max: 360, step: 15, mode: 'junior', hint: '0° 指向 +x（向右），90° 指向上' },
      {
        key: 'B', label: '磁感应强度 B', unit: 'T', kind: 'number',
        min: -2, max: 2, step: 0.05, mode: 'senior',
        hint: '正值垂直纸面向外 ⊙，负值向里 ⊗；洛伦兹力 F = qvB，做匀速圆周运动 r = mv/(qB)。与其他场区重叠时 B 直接相加',
      },
    ],
    strategy: 'none',
    geometry: (p, x, y) => {
      const w = n(p, 'width', 6) / 2;
      const h = n(p, 'height', 4) / 2;
      return [
        { x: x - w, y: y - h },
        { x: x + w, y: y - h },
        { x: x + w, y: y + h },
        { x: x - w, y: y + h },
      ];
    },
    integration: [
      'physics.ts: 每步对场区内的带电体施加 qE，磁场按精确速度旋转施加（不做功）',
      '受力分析里登记为独立的「电场力 / 洛伦兹力」条目',
    ],
    acceptance: ['匀强电场中 a = qE/m（与重力同型）', '磁場中 r = mv/(qB)、T = 2πm/(qB) 且速率不变', 'q = 0 的物体完全不受场影响'],
    stage: 'P0',
  },
];

/**
 * 参与「统一轨道面」的蓝图类型：几何点列会被 paths.ts 收集、切分、焊接、倒圆角，
 * 也参与吸附与命中。其余蓝图（缓冲垫/单摆/电磁场）各有独立物理与渲染。
 */
export const SURFACE_BLUEPRINT_TYPES = ['arc', 'valley', 'rough', 'parabola', 'stairs'] as const;
const SURFACE_SET: ReadonlySet<string> = new Set(SURFACE_BLUEPRINT_TYPES);
export function isSurfaceBlueprint(type: string): boolean {
  return SURFACE_SET.has(type);
}

export const BLUEPRINT_BY_TYPE: Record<string, Blueprint> = Object.fromEntries(
  BLUEPRINTS.map((b) => [b.type, b])
);

/** 蓝图自检用的结构校验，集成前先跑一遍 */
export function validateBlueprint(bp: Blueprint): string[] {
  const issues: string[] = [];
  const keys = new Set(bp.fields.map((f) => f.key));
  for (const k of Object.keys(bp.defaults)) {
    if (!keys.has(k)) issues.push(`defaults 里的 ${k} 没有对应字段`);
  }
  for (const f of bp.fields) {
    if (!(f.key in bp.defaults)) issues.push(`字段 ${f.key} 缺少默认值`);
    if (!f.label || !f.kind || !f.mode) issues.push(`字段 ${f.key} 定义不完整`);
    if (f.kind === 'select' && !(f.options?.length ?? 0)) issues.push(`字段 ${f.key} 是下拉但没选项`);
  }
  if (!bp.integration.length) issues.push('缺少集成清单');
  if (!bp.acceptance.length) issues.push('缺少验收公式');
  const pts = bp.geometry(bp.defaults, 0, 0);
  if (pts.length < 2) issues.push('geometry 少于 2 个点');
  if (pts.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y))) issues.push('geometry 出现非有限坐标');
  return issues;
}
