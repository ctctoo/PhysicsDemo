/**
 * 阶段 2 两个 P2 组件的引擎级验收：可动斜劈 / 定滑轮。
 * 运行：npm run check:components2
 */
import { PhysicsEngine } from '../src/physics';
import type { Entity, Scene } from '../src/types';

const G = 9.8;
const DT = 1 / 240;

function ent(id: string, type: Entity['type'], x: number, y: number, params: Record<string, number | string>): Entity {
  return { id, type, name: id, x, y, rotation: 0, params, style: { fill: '#fff', stroke: '#000' } };
}

function make(entities: Entity[]): PhysicsEngine {
  const sc: Scene = { schemaVersion: '1.0', meta: { name: 'components2' }, world: { gravity: G, fixedStep: DT }, entities };
  const e = new PhysicsEngine();
  e.build(sc, true);
  return e;
}

function advance(e: PhysicsEngine, seconds: number): void {
  for (let i = 0; i < Math.round(seconds / DT); i += 1) e.step(DT);
}

let failed = 0;
function check(name: string, want: number, got: number, tol: number): void {
  const dev = want === 0 ? Math.abs(got) : Math.abs((got - want) / want);
  const ok = dev <= tol;
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  期望 ${want.toFixed(4)}  实际 ${got.toFixed(4)}  偏差 ${(dev * 100).toFixed(2)}%`);
}
function assert(name: string, ok: boolean, detail = ''): void {
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`);
}

/* ---------------- 1 · 阿特伍德机（理想定滑轮） ---------------- */
{
  const mA = 1;
  const mB = 2;
  const wy = 8;
  const wx = 5;
  const r = 0.35;
  const yA0 = 6;
  const yB0 = 5;
  const e = make([
    ent('A', 'ball', wx - r, yA0, { mass: mA, radius: 0.16, friction: 0, restitution: 0, v0: 0 }),
    ent('B', 'ball', wx + r, yB0, { mass: mB, radius: 0.16, friction: 0, restitution: 0, v0: 0 }),
    ent('P', 'pulley', wx, wy, { radius: r }),
  ]);
  const T = 0.5;
  advance(e, T);
  const a = ((mB - mA) * G) / (mA + mB);
  const sA = e.states['A'].y - yA0;
  const sB = e.states['B'].y - yB0;
  check('滑轮·轻物上升 ½at²', 0.5 * a * T * T, sA, 0.03);
  check('滑轮·重物下降 ½at²', -0.5 * a * T * T, sB, 0.03);
  check('滑轮·绳长守恒（两端位移等大反向）', 0, sA + sB, 0.005);
  check('滑轮·轻物速度 at', a * T, e.states['A'].vy, 0.03);
  check('滑轮·重物速度 −at', -a * T, e.states['B'].vy, 0.03);

  const snap = e.snapshot(0, T);
  const tension = (snap.forces['A'] ?? []).find((f) => f.type === 'tension');
  const wantT = (2 * mA * mB * G) / (mA + mB);
  check('滑轮·张力 T = 2m₁m₂g/(m₁+m₂)', wantT, tension?.magnitude ?? 0, 0.05);
  assert('滑轮·两端都登记张力', (snap.forces['B'] ?? []).some((f) => f.type === 'tension'));
  assert('滑轮·张力方向向上', (tension?.vector.y ?? 0) > 0);
}

/* ---------------- 2 · 等质量滑轮不加速 ---------------- */
{
  const e = make([
    ent('A', 'ball', 4.65, 6, { mass: 1, radius: 0.16, friction: 0, restitution: 0 }),
    ent('B', 'ball', 5.35, 6, { mass: 1, radius: 0.16, friction: 0, restitution: 0 }),
    ent('P', 'pulley', 5, 8, { radius: 0.35 }),
  ]);
  advance(e, 0.3);
  assert('滑轮·等质量时静止', Math.abs(e.states['A'].vy) < 1e-6 && Math.abs(e.states['B'].vy) < 1e-6);
}

/* ---------------- 3 · 可动斜劈：水平动量守恒 ---------------- */
{
  const groundY = 1.6;
  const len = 3;
  const angle = 30;
  const h = len * Math.tan((angle * Math.PI) / 180);
  const mW = 2;
  const mB = 1;
  // 斜边中点沿法线抬升一个球半径
  const nx = -Math.sin((angle * Math.PI) / 180);
  const ny = Math.cos((angle * Math.PI) / 180);
  const bx = 4 + len / 2 + nx * 0.17;
  const by = groundY + h / 2 + ny * 0.17;
  const e = make([
    ent('ground', 'ground', 9, groundY, { width: 18, friction: 0 }),
    ent('W', 'wedge', 4, groundY, { mass: mW, angle, length: len, friction: 0, restitution: 0 }),
    ent('ball', 'ball', bx, by, { mass: mB, radius: 0.16, friction: 0, restitution: 0, v0: 0 }),
  ]);
  advance(e, 0.8);
  const w = e.states['W'];
  const b = e.states['ball'];
  const p = mW * w.vx + mB * b.vx;
  check('斜劈·水平总动量守恒', 0, p, 0.08);
  assert('斜劈·确实被推动', Math.abs(w.vx) > 0.05, `v_w=${w.vx.toFixed(3)} m/s`);
  // 斜边左低右高：球沿斜面向左下运动，斜劈被反推向右
  assert('斜劈·球沿斜面下滑', b.vx < -0.05 && b.y < by - 0.2, `v_b=(${b.vx.toFixed(3)}, ${b.vy.toFixed(3)}), Δy=${(b.y - by).toFixed(3)}`);
  assert('斜劈·斜劈被反推向右', w.vx > 0.05, `v_w=${w.vx.toFixed(3)} m/s`);
  const snap = e.snapshot(0, 0.8);
  assert('斜劈·登记为刚体可受力', !!snap.bodies['W']);
}

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);
