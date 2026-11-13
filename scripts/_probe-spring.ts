import { PhysicsEngine } from '../src/physics';
import type { Entity, Scene } from '../src/types';

const G = 9.8;
const DT = 1 / 240;

function ent(id: string, type: Entity['type'], x: number, y: number, params: Record<string, number | string | boolean>, extra: Partial<Entity> = {}): Entity {
  return { id, type, name: id, x, y, rotation: 0, params, style: { fill: '#fff', stroke: '#000' }, ...extra };
}
const scene = (entities: Entity[]): Scene => ({ schemaVersion: '1.0', meta: { name: 'probe' }, world: { gravity: G, fixedStep: DT }, entities });
const advance = (e: PhysicsEngine, s: number) => { for (let i = 0; i < Math.round(s / DT); i += 1) e.step(DT); };

function report(label: string, e: PhysicsEngine) {
  const anyE = e as any;
  console.log(`\n[${label}]`);
  console.log('  attractions:', anyE.springs.length, 'beads:', anyE.beads.length);
  for (const s of anyE.springs) {
    console.log('  spring', {
      aBody: !!s.aBody, bBody: !!s.bBody,
      aWorld: [s.aBody ? s.aBody.getPosition().x : s.ax, s.aBody ? s.aBody.getPosition().y : s.ay].map((n: number) => +n.toFixed(3)),
      bWorld: [s.bBody ? s.bBody.getPosition().x : s.bx, s.bBody ? s.bBody.getPosition().y : s.by].map((n: number) => +n.toFixed(3)),
      L0: +s.L0.toFixed(3), k: s.k,
    });
  }
}

/* 1. 弹簧一端贴着轨道表面、另一端贴着滑块 */
{
  const track = ent('tr', 'track', 0, 0, { friction: 0 }, { points: [{ x: 0, y: 0.5 }, { x: 12, y: 0.5 }] });
  const block = ent('bk', 'block', 3, 0.665, { mass: 1, friction: 0, width: 0.45, height: 0.32 });
  // 弹簧 A 端放在轨道面上 (0.5)，B 端放在滑块中心
  const spring = ent('sp', 'spring', 6, 0.5, { length: 3, angle: 180, k: 20, damping: 0 });
  const e = new PhysicsEngine();
  e.build(scene([track, block, spring]), true);
  report('弹簧一端在轨道面、一端在滑块中心', e);
  const x0 = e.states['bk'].x;
  advance(e, 1);
  console.log('  1s 后滑块 x 位移:', +(e.states['bk'].x - x0).toFixed(3));
}

/* 2. 滑块从侧面撞向悬空弹簧的线圈（弹簧两端都不接触任何物体） */
{
  const floor = ent('fl', 'track', 0, 0, { friction: 0 }, { points: [{ x: 0, y: 0 }, { x: 16, y: 0 }] });
  const block = ent('bk', 'block', 2, 0.165, { mass: 1, v0: 4, friction: 0, width: 0.45, height: 0.32 });
  // 线圈横在 x=6..8, y=0.5 附近
  const spring = ent('sp', 'spring', 6, 0.5, { length: 2, angle: 0, k: 20, damping: 0 });
  const e = new PhysicsEngine();
  e.build(scene([floor, block, spring]), true);
  report('滑块撞悬空弹簧线圈', e);
  advance(e, 2);
  console.log('  2s 后滑块位置:', +e.states['bk'].x.toFixed(3), +e.states['bk'].y.toFixed(3), '（直接穿过 x=6..8）');
  console.log('  弹簧是否施加过力: 无（aBody/bBody 都是 null）');
}

/* 3. 两滑块之间放弹簧，看是否真的连上 */
{
  const floor = ent('fl', 'track', 0, 0, { friction: 0 }, { points: [{ x: 0, y: 0 }, { x: 16, y: 0 }] });
  const b1 = ent('b1', 'block', 4, 0.165, { mass: 1, friction: 0, width: 0.45, height: 0.32 });
  const b2 = ent('b2', 'block', 8, 0.165, { mass: 1, friction: 0, width: 0.45, height: 0.32 });
  const spring = ent('sp', 'spring', 4, 0.165, { length: 4, angle: 0, k: 20, damping: 0 });
  const e = new PhysicsEngine();
  e.build(scene([floor, b1, b2, spring]), true);
  report('两滑块间弹簧', e);
}

/* 4. 弹簧端点离物体 0.7m（阈值内）与 0.9m（阈值外） */
for (const d of [0.7, 0.9]) {
  const block = ent('bk', 'block', 3, 3, { mass: 1 });
  const spring = ent('sp', 'spring', 3 + d, 3, { length: 2, angle: 0, k: 20 });
  const e = new PhysicsEngine();
  e.build(scene([block, spring]), true);
  report(`弹簧 A 端离滑块中心 ${d}m`, e);
}

/* 5. 竖直悬挂：弹簧上端焊在天花板（挡板）上、下端挂滑块 */
{
  const wall = ent('wl', 'wall', 6, 6, { thickness: 3, height: 0.3, friction: 0 });
  const block = ent('bk', 'block', 6, 3, { mass: 1, width: 0.3, height: 0.3 });
  const spring = ent('sp', 'spring', 6, 6, { length: 3, angle: -90, k: 20 });
  const e = new PhysicsEngine();
  e.build(scene([wall, block, spring]), true);
  report('弹簧一端在天花板挡板上', e);
}
