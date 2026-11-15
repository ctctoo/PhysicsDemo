/**
 * 电磁场叠加回归：
 * 多个场区重叠时按叠加原理合成（E 矢量相加、B 代数和），不能只有先声明的那个生效。
 * 运行：npm run check:field
 */
import { PhysicsEngine } from '../src/physics';
import type { Entity, Scene } from '../src/types';


const DT = 1 / 240;

function ent(
  id: string,
  type: Entity['type'],
  x: number,
  y: number,
  params: Record<string, number>
): Entity {
  return { id, type, name: id, x, y, rotation: 0, params, style: { fill: '#fff', stroke: '#000' } };
}

function field(id: string, x: number, y: number, w: number, h: number, E: number, edir: number, B = 0): Entity {
  return ent(id, 'efield', x, y, { width: w, height: h, E, edir, B });
}

function ball(id: string, x: number, y: number, mass: number, charge: number, v0 = 0, direction = 0): Entity {
  return ent(id, 'ball', x, y, { mass, charge, v0, direction, radius: 0.16, friction: 0, restitution: 0 });
}

function make(entities: Entity[], gravity = 0): PhysicsEngine {
  const sc: Scene = { schemaVersion: '1.0', meta: { name: 'field' }, world: { gravity, fixedStep: DT }, entities };
  const e = new PhysicsEngine();
  e.build(sc, true);
  return e;
}

function advance(e: PhysicsEngine, seconds: number): void {
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i += 1) e.step(DT);
}

let failed = 0;
function check(name: string, want: number, got: number, tol = 0.03): void {
  const dev = want === 0 ? Math.abs(got) : Math.abs((got - want) / want);
  const ok = dev <= tol;
  if (!ok) failed += 1;
  console.log(
    `${ok ? 'PASS' : 'FAIL'}  ${name}  期望 ${want.toFixed(4)}  实际 ${got.toFixed(4)}  偏差 ${(dev * 100).toFixed(2)}%`
  );
}

/* 1. 两个场区的 E 正交叠加：a = qE/m，E 合 = (10, 20) */
{
  const e = make([
    ball('b', 0, 0, 1, 1),
    field('f1', 0, 0, 6, 4, 10, 0), // → 10
    field('f2', 0, 0, 6, 4, 20, 90), // ↑ 20
  ]);
  advance(e, 0.5);
  const s = e.states['b'];
  check('叠加·x 位移 ½·(qE_x/m)t²', 1.25, s.x);
  check('叠加·y 位移 ½·(qE_y/m)t²', 2.5, s.y);
}

/* 2. 反向电场抵消：E=(10,0) 与 E=(−10,0) 合成为 0，物块纹丝不动 */
{
  const e = make([ball('b', 0, 0, 1, 1), field('f1', 0, 0, 6, 4, 10, 0), field('f2', 0, 0, 6, 4, 10, 180)]);
  advance(e, 0.5);
  const s = e.states['b'];
  check('抵消·x 位移为 0', 0, s.x, 1e-6);
  check('抵消·y 位移为 0', 0, s.y, 1e-6);
}

/* 3. 磁场代数和：B=2 与 B=3 重叠，应与单个 B=5 完全等价 */
{
  const mkBall = () => ball('b', 0, 0, 1, 1, 5, 0);
  const stacked = make([mkBall(), field('f1', 0, 0, 12, 12, 0, 0, 2), field('f2', 0, 0, 12, 12, 0, 0, 3)]);
  const single = make([mkBall(), field('f0', 0, 0, 12, 12, 0, 0, 5)]);
  let maxDiff = 0;
  for (let i = 0; i < Math.round(0.4 / DT); i += 1) {
    stacked.step(DT);
    single.step(DT);
    const a = stacked.states['b'];
    const b = single.states['b'];
    maxDiff = Math.max(maxDiff, Math.hypot(a.x - b.x, a.y - b.y));
  }
  // r = mv/(qB) = 5/5 = 1 m；v 沿 +x 时洛伦兹力指向 −y，圆心在 (0, −r)
  check('磁场·与单个 B=5 等价（最大位置偏差）', 0, maxDiff, 1e-3);
  let maxRadiusErr = 0;
  const circle = make([mkBall(), field('f0', 0, 0, 12, 12, 0, 0, 5)]);
  for (let i = 0; i < Math.round(0.8 / DT); i += 1) {
    circle.step(DT);
    const s = circle.states['b'];
    maxRadiusErr = Math.max(maxRadiusErr, Math.abs(Math.hypot(s.x, s.y + 1) - 1));
  }
  check('磁场·回旋半径 r=mv/(qB) 的全程误差', 0, maxRadiusErr, 0.02);
}

/* 4. 截图场景：大 B 场区里嵌一个小 E 场区，重叠处 E 与洛伦兹力都要生效 */
{
  const e = make([
    ball('b', 0, 0, 1, 1),
    field('bigB', 0, 0, 20, 16, 0, 0, 2), // 只加磁场
    field('smallE', 0, 0, 8, 6, 30, 90), // 只加电场（↑ 30）
  ]);
  const T = 0.05;
  advance(e, T);
  const s = e.states['b'];
  const speed = Math.hypot(s.vx, s.vy);
  check('截图场景·速率 |qE|/m·t（洛伦兹不做功）', 1.5, speed);
  // 只有 E 时速度纯竖直；合成磁场后必然发生偏转
  const turn = Math.atan2(Math.abs(s.vx), Math.abs(s.vy));
  const ok = turn > 0.02;
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  截图场景·速度被磁场偏转  偏转角 ${((turn * 180) / Math.PI).toFixed(2)}°`);
}

/* 5. 在场区外不应受力：单个场区之外自由飘 */
{
  const e = make([ball('b', 20, 20, 1, 1), field('f1', 0, 0, 6, 4, 10, 0)]);
  advance(e, 0.5);
  const s = e.states['b'];
  check('场外·x 不位移', 0, s.x - 20, 1e-6);
}

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);
