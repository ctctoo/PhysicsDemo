/**
 * 教材典型实验模板。
 *
 * 每个模板都是一道可以直接打开的中学物理题：参数按课本口径精确设定
 * （多数取 g=10 m/s² 使数字与课本一致），并附带课本结论 `expect`。
 * 所有模板都由 scripts/templates-check.ts 用课本公式对拍，保证「打开就是那道题」。
 *
 * 摆放约定（与 physics.ts 的碰撞面一致）：
 *  - track / incline 表面就在几何线上，物体质心 = 表面点 + 法向·(半高或半径)。
 *  - ground / belt 的 Box 顶面下移 SURFACE_GAP=0.03，质心 = y − 0.03 + 半高。
 *  - 质点模式（spin=false）的滑块碰撞体是「直径=高度」的圆盘，宽度只影响外观;
 *    需要真实箱体（如板块模型的木板）时必须 spin=true。
 */
import { createEntity, inclineEnds, linkEnds } from './scene';
import type { Entity, EntityType, Scene, Vec2Model } from './types';

const DT = 1 / 240;
const SURFACE_GAP = 0.03;

export type TemplateCategory = '运动学' | '动力学' | '圆周运动' | '碰撞与动量' | '振动';

export interface PhysicsTemplate {
  id: string;
  name: string;
  category: TemplateCategory;
  /** 题目描述（一句话） */
  desc: string;
  /** 课本结论 / 验证要点 */
  expect: string;
  gravity: number;
  build: () => Scene;
}

/* ---------------- 构造工具 ---------------- */

function ent(
  type: EntityType,
  x: number,
  y: number,
  params: Record<string, number | string | boolean> = {},
  name?: string,
  points?: Vec2Model[]
): Entity {
  const base = createEntity(type, x, y);
  base.params = { ...base.params, ...params };
  if (name) base.name = name;
  if (points) base.points = points;
  return base;
}

function scene(name: string, gravity: number, entities: Entity[]): Scene {
  return {
    schemaVersion: '1.0',
    meta: { name },
    world: { gravity, fixedStep: DT },
    entities,
    coordinateSystems: [],
  };
}

/** 斜面上距高端 s 处、沿法向抬升 half 的质心位置与朝向 */
function onIncline(inc: Entity, s: number, half: number): { x: number; y: number; rot: number } {
  const { a, b } = inclineEnds(inc);
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const ux = (b.x - a.x) / len;
  const uy = (b.y - a.y) / len;
  return {
    x: a.x + ux * s - uy * half,
    y: a.y + uy * s + ux * half,
    rot: (Math.atan2(uy, ux) * 180) / Math.PI,
  };
}

/** 折线轨道上距起点 s 处、沿法向抬升 half 的质心位置与朝向 */
function onTrack(pts: Vec2Model[], s: number, half: number): { x: number; y: number; rot: number } {
  const a = pts[0];
  const b = pts[1];
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const ux = (b.x - a.x) / len;
  const uy = (b.y - a.y) / len;
  return {
    x: a.x + ux * s - uy * half,
    y: a.y + uy * s + ux * half,
    rot: (Math.atan2(uy, ux) * 180) / Math.PI,
  };
}

const deg = (d: number) => (d * Math.PI) / 180;

/* ---------------- 模板清单 ---------------- */

export const TEMPLATES: PhysicsTemplate[] = [
  {
    id: 'free-fall',
    name: '自由落体',
    category: '运动学',
    desc: '小球从 20 m 高处静止释放，落到地面。',
    expect: 'h = ½gt²：1 s 下落 5 m，落地约 2 s（g=10）。',
    gravity: 10,
    build: () =>
      scene('自由落体', 10, [
        ent('ground', 4, 0, { width: 12, friction: 0.3 }, '地面'),
        ent('ball', 4, 20, { v0: 0, friction: 0, restitution: 0.4 }, '小球'),
      ]),
  },
  {
    id: 'projectile',
    name: '平抛运动',
    category: '运动学',
    desc: '小球从 5 m 高处以 10 m/s 水平抛出。',
    expect: '水平 x=v₀t、竖直 h=½gt²：落地 t=1 s，射程 10 m（g=10）。',
    gravity: 10,
    build: () =>
      scene('平抛运动', 10, [
        ent('ground', 8, 0, { width: 18, friction: 0.3 }, '地面'),
        ent('ball', 2, 5, { v0: 10, direction: 0, friction: 0, restitution: 0.4 }, '小球'),
      ]),
  },
  {
    id: 'vertical-throw',
    name: '竖直上抛',
    category: '运动学',
    desc: '小球以 20 m/s 从地面竖直上抛，落回原处。',
    expect: '最大高度 H=v₀²/2g=20 m，上升 2 s、全程 4 s（g=10）。',
    gravity: 10,
    build: () =>
      scene('竖直上抛', 10, [
        ent('ground', 4, 0, { width: 12, friction: 0.3 }, '地面'),
        ent('ball', 4, 0.16 - SURFACE_GAP, { v0: 20, direction: 90, friction: 0, restitution: 0.4 }, '小球'),
      ]),
  },
  {
    id: 'incline-slide',
    name: '斜面下滑（37°）',
    category: '动力学',
    desc: '滑块从 37° 斜面顶端静止下滑，μ=0.25。',
    expect: 'a=g(sin37°−μcos37°)≈4.0 m/s²，1 s 下滑约 2 m（g=10）。',
    gravity: 10,
    build: () => {
      const inc = ent('incline', 2, 5, { dir: '1', angle: 37, length: 5, friction: 0.25 }, '斜面');
      const st = onIncline(inc, 0.5, 0.16);
      const bl = ent('block', st.x, st.y, { v0: 0, friction: 0.25, spin: false }, '滑块');
      bl.rotation = st.rot;
      return scene('斜面下滑（37°）', 10, [inc, ent('ground', 8, 0, { width: 16, friction: 0.3 }, '地面'), bl]);
    },
  },
  {
    id: 'incline-flat',
    name: '光滑斜面接水平面',
    category: '动力学',
    desc: '滑块从 3 m 高的光滑斜面滑下，经无缝接缝进入光滑水平面。',
    expect: '机械能守恒：到底端 v=√(2gΔh)=7.67 m/s，接缝不损失能量（g=9.8）。',
    gravity: 9.8,
    build: () => {
      const slope: Vec2Model[] = [{ x: 1, y: 6 }, { x: 5, y: 3 }];
      const flat: Vec2Model[] = [{ x: 5, y: 3 }, { x: 13, y: 3 }];
      const st = onTrack(slope, 0.5, 0.16);
      const bl = ent('block', st.x, st.y, { v0: 0, friction: 0, spin: false }, '滑块');
      bl.rotation = st.rot;
      return scene('光滑斜面接水平面', 9.8, [
        ent('track', 0, 0, { friction: 0 }, '斜面', slope),
        ent('track', 0, 0, { friction: 0 }, '水平面', flat),
        bl,
      ]);
    },
  },
  {
    id: 'ring-critical',
    name: '竖直圆环·恰好过顶',
    category: '圆周运动',
    desc: '小球在半径 0.8 m 的竖直圆环内壁运动，初速取临界值。',
    expect: '恰好过最高点：顶点 N≈0，v顶=√(g(R−r))=2.53 m/s;课本口径 √(5gR)=6.32（g=10）。',
    gravity: 10,
    build: () => {
      const R = 0.8;
      const r = 0.16;
      const v0 = Math.sqrt(5 * 10 * (R - r));
      return scene('竖直圆环·恰好过顶', 10, [
        ent('ring', 6, 2, { radius: R, wall: 'inner' }, '竖直圆环'),
        ent('ball', 6, 2 - R + r, { mass: 0.5, v0, direction: 0, radius: r, friction: 0, restitution: 0 }, '小球'),
      ]);
    },
  },
  {
    id: 'rope-circle',
    name: '绳拴小球·竖直圆周',
    category: '圆周运动',
    desc: '长 1 m 的绳拴小球在竖直面内做圆周运动，初速取临界值。',
    expect: '恰好过顶：顶点绳张力 T≈0，v顶=√(gL)=3.16 m/s，v₀=√(5gL)=7.07（g=10）。',
    gravity: 10,
    build: () => {
      const L = 1;
      const rope = ent('rope', 6, 4, { length: L, angle: -90, rigid: false }, '绳');
      const { b } = linkEnds(rope);
      const v0 = Math.sqrt(5 * 10 * L);
      return scene('绳拴小球·竖直圆周', 10, [
        rope,
        ent('ball', b.x, b.y, { mass: 0.5, v0, direction: 0, friction: 0, restitution: 0 }, '小球'),
      ]);
    },
  },
  {
    id: 'bridge-liftoff',
    name: '拱桥·脱离临界',
    category: '圆周运动',
    desc: '小球以 3 m/s 通过半径 1 m 的凸形拱桥顶点。',
    expect: '顶点 N=m(g−v²/R)；临界 v=√(gR)=3.16 m/s，超过即脱离做平抛（g=10）。',
    gravity: 10,
    build: () => {
      const R = 1;
      const r = 0.16;
      return scene('拱桥·脱离临界', 10, [
        ent('arc', 6, 2, { radius: R, sweep: 180, opening: 'down', wall: 'outer', friction: 0 }, '拱桥'),
        ent('ball', 6, 2 + R + r, { mass: 0.5, v0: 3, direction: 0, radius: r, friction: 0, restitution: 0 }, '小球'),
      ]);
    },
  },
  {
    id: 'bowl-3mg',
    name: '半圆碗·N=3mg',
    category: '圆周运动',
    desc: '小球从半径 1 m 的光滑半圆碗边缘静止滑下。',
    expect: '最低点 v=√(2g(R−r))=4.10 m/s，支持力 N=3mg=15 N（g=10，m=0.5）。',
    gravity: 10,
    build: () => {
      const R = 1;
      const r = 0.16;
      return scene('半圆碗·N=3mg', 10, [
        ent('arc', 6, 2, { radius: R, sweep: 180, opening: 'up', wall: 'inner', friction: 0 }, '半圆碗'),
        ent('ball', 6 - (R - r), 2, { mass: 0.5, v0: 0, radius: r, friction: 0, restitution: 0 }, '小球'),
      ]);
    },
  },
  {
    id: 'elastic-collision',
    name: '弹性碰撞·速度交换',
    category: '碰撞与动量',
    desc: '光滑水平面上，等质量两球发生完全弹性碰撞（e=1）。',
    expect: '等质量弹性碰撞交换速度：碰后 A 停、B 以 4 m/s 前进（g=10）。',
    gravity: 10,
    build: () =>
      scene('弹性碰撞·速度交换', 10, [
        ent('track', 0, 0, { friction: 0 }, '光滑水平面', [{ x: 0, y: 0 }, { x: 12, y: 0 }]),
        ent('ball', 2, 0.16, { mass: 0.5, v0: 4, direction: 0, friction: 0, restitution: 1 }, '入射球 A'),
        ent('ball', 4, 0.16, { mass: 0.5, v0: 0, friction: 0, restitution: 1 }, '靶球 B'),
      ]),
  },
  {
    id: 'block-plank',
    name: '板块模型·共速',
    category: '碰撞与动量',
    desc: '光滑地面上，滑块以 3 m/s 滑上静止木板，μ=0.2。',
    expect: '共速 v=m₁v₀/(m₁+m₂)=1 m/s;木板须为真实刚体（允许转动）（g=10）。',
    gravity: 10,
    build: () =>
      scene('板块模型·共速', 10, [
        ent('track', 0, 0, { friction: 0 }, '光滑地面', [{ x: 0, y: 0 }, { x: 16, y: 0 }]),
        ent('block', 7, 0.12, { mass: 2, friction: 0.2, width: 3, height: 0.24, spin: true, v0: 0 }, '木板'),
        ent('block', 5.8, 0.4, { mass: 1, v0: 3, direction: 0, friction: 0.2, spin: false }, '滑块'),
      ]),
  },
  {
    id: 'belt',
    name: '传送带·共速',
    category: '动力学',
    desc: '静止滑块放上以 2 m/s 运行的传送带，μ=0.25。',
    expect: 'a=μg=2.5 m/s²，0.8 s 共速 v=2 m/s，滑动位移 0.8 m（g=10）。',
    gravity: 10,
    build: () =>
      scene('传送带·共速', 10, [
        ent('belt', 2, 1, { length: 6, speed: 2, friction: 0.25 }, '传送带'),
        ent('block', 2.5, 1.16, { mass: 1, v0: 0, friction: 0.3, spin: false }, '滑块'),
      ]),
  },
  {
    id: 'spring-osc',
    name: '竖直弹簧振子',
    category: '振动',
    desc: 'm=1 kg 的滑块挂在 k=20 N/m 的弹簧下端，从自然长度处静止释放。',
    expect: 'T=2π√(m/k)=1.40 s，振幅=mg/k=0.5 m，平衡位置在自然长度下方 0.5 m（g=10）。',
    gravity: 10,
    build: () => {
      const sp = ent('spring', 4, 6, { length: 2, angle: -90, k: 20, damping: 0 }, '弹簧');
      const { b } = linkEnds(sp);
      return scene('竖直弹簧振子', 10, [
        sp,
        ent('block', b.x, b.y, { mass: 1, friction: 0, spin: false, v0: 0 }, '滑块'),
      ]);
    },
  },
  {
    id: 'pendulum',
    name: '单摆（小角度）',
    category: '振动',
    desc: '长 1 m 的绳拴小球，拉开 10° 静止释放。',
    expect: '小角度 T=2π√(L/g)=1.99 s，周期与摆幅、质量无关（g=10）。',
    gravity: 10,
    build: () => {
      const L = 1;
      const rope = ent('rope', 6, 4, { length: L, angle: -80, rigid: false }, '绳');
      const { b } = linkEnds(rope);
      return scene('单摆（小角度）', 10, [
        rope,
        ent('ball', b.x, b.y, { mass: 0.5, v0: 0, friction: 0, restitution: 0 }, '小球'),
      ]);
    },
  },
];

export const TEMPLATE_BY_ID: Record<string, PhysicsTemplate> = Object.fromEntries(
  TEMPLATES.map((t) => [t.id, t])
);

export const TEMPLATE_CATEGORIES: TemplateCategory[] = ['运动学', '动力学', '圆周运动', '碰撞与动量', '振动'];

export function templatesByCategory(cat: TemplateCategory): PhysicsTemplate[] {
  return TEMPLATES.filter((t) => t.category === cat);
}

/** 由模板生成一份全新场景（每次调用重新生成 ID，互不共享引用） */
export function buildTemplateScene(id: string): Scene | null {
  const tpl = TEMPLATE_BY_ID[id];
  return tpl ? tpl.build() : null;
}