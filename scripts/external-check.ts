/**
 * 手动恒力（external）回归：接通 physics-state 里预留的力类型后，
 * 力必须既真正作用于刚体，也登记进统一受力管线。
 * 运行：npm run check:external
 */
import { PhysicsEngine } from '../src/physics';
import { makeForce } from '../src/physics-state';
import type { Entity, Scene } from '../src/types';

const DT = 1 / 240;

function ball(id: string, params: Record<string, number>): Entity {
  return {
    id,
    type: 'ball',
    name: id,
    x: 0,
    y: 0,
    rotation: 0,
    params: { mass: 1, v0: 0, direction: 0, friction: 0, radius: 0.16, restitution: 0, charge: 0, ...params },
    style: { fill: '#fff', stroke: '#000' },
  };
}

function make(entities: Entity[], gravity = 0): PhysicsEngine {
  const sc: Scene = {
    schemaVersion: '1.0',
    meta: { name: 'external' },
    world: { gravity, fixedStep: DT },
    entities,
  };
  const e = new PhysicsEngine();
  e.build(sc, true);
  return e;
}

function advance(e: PhysicsEngine, seconds: number): void {
  for (let i = 0; i < Math.round(seconds / DT); i += 1) e.step(DT);
}

let failed = 0;
function check(name: string, want: number, got: number, tol = 0.03): void {
  const dev = want === 0 ? Math.abs(got) : Math.abs((got - want) / want);
  const ok = dev <= tol;
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  期望 ${want.toFixed(4)}  实际 ${got.toFixed(4)}`);
}
function assert(name: string, ok: boolean, detail = ''): void {
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`);
}

/* 1. Fx=10 N、m=1、无重力：a=10 m/s²，0.5s 位移 1.25 m */
{
  const e = make([ball('b', { fx: 10 })]);
  advance(e, 0.5);
  check('外力·x 位移 ½·(Fx/m)t²', 1.25, e.states['b'].x);
  check('外力·y 不动', 0, e.states['b'].y, 1e-6);

  const snap = e.snapshot(0, 0.5);
  const ext = (snap.forces['b'] ?? []).find((f) => f.type === 'external');
  assert('外力·登记进统一受力管线', !!ext, ext ? `F=(${ext.vector.x}, ${ext.vector.y}) N` : '未找到 external 力');
  check('外力·受力图数值', 10, ext?.magnitude ?? 0, 0.001);
  assert('外力·合力包含它', Math.abs((snap.bodies['b']?.netForce.x ?? 0) - 10) < 0.001);
}

/* 2. 重力 + 向上外力：a = (Fy − mg)/m */
{
  const e = make([ball('b', { fy: 4.9 })], 9.8);
  advance(e, 0.5);
  // 净加速度 −4.9 m/s²
  check('外力·与重力叠加后的位移', -0.6125, e.states['b'].y);
}

/* 3. 两个方向同时施加，且负方向生效 */
{
  const e = make([ball('b', { fx: -6, fy: 8 })]);
  advance(e, 0.5);
  check('外力·负 Fx', -0.75, e.states['b'].x);
  check('外力·正 Fy', 1.0, e.states['b'].y);
}

/* 4. 不设外力时不应凭空多出一个力 */
{
  const e = make([ball('b', {})], 9.8);
  advance(e, 0.1);
  const snap = e.snapshot(0, 0.1);
  assert('外力·默认不登记', !(snap.forces['b'] ?? []).some((f) => f.type === 'external'));
  const g = (snap.forces['b'] ?? []).find((f) => f.type === 'gravity');
  assert('重力仍正常登记', !!g);
}

/* 5. makeForce 的 external 元数据可被报告读取 */
{
  const f = makeForce('x', 'external', { x: 3, y: 4 }, { x: 0, y: 0 }, { label: '外力' });
  check('外力·元数据大小', 5, f.magnitude, 1e-9);
  assert('外力·元数据类型', f.type === 'external');
}

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);
