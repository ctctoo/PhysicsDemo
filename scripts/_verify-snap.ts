/* 临时验证：整块拖拽时蓝图组件（半圆环）的边缘端点吸附 */
import { collectTargets, snapEntity } from '../src/snap';
import type { Entity, Scene } from '../src/types';

const style = { fill: 'none', stroke: '#000' };
function ent(id: string, type: Entity['type'], x: number, y: number, params: Record<string, number>, extra: Partial<Entity> = {}): Entity {
  return { id, type, name: id, x, y, rotation: 0, params, style, ...extra };
}
const mkScene = (entities: Entity[]): Scene => ({ schemaVersion: '1.0', meta: { name: 'snap' }, world: { gravity: 9.8, fixedStep: 1 / 240 }, entities });

let fails = 0;
function ok(cond: boolean, msg: string): void {
  if (!cond) fails += 1;
  console.log(`${cond ? 'OK  ' : 'FAIL'} ${msg}`);
}

const SCALE = 44; // 44 px/m，13 px 阈值 ≈ 0.295 m

/* 1. 半圆环边缘 → 轨道端点（端点对端点） */
{
  const rail = ent('rail', 'track', 0, 0, { friction: 0 }, { points: [{ x: 5, y: 5 }, { x: 9, y: 5 }] });
  const arc = ent('arc', 'arc', 2, 4.5, { radius: 1, sweep: 180, opening: 'up', samples: 48 });
  const scene = mkScene([rail, arc]);
  const targets = collectTargets(scene, 'arc', []);
  // 圆心在 (4, 4.9)、R=1 → 两端点 (3, 4.9) 与 (5, 4.9)；右端点距轨道左端 (5,5) 0.1 m
  const anchors = [{ x: 3, y: 4.9 }, { x: 5, y: 4.9 }];
  const res = snapEntity({ targets, scale: SCALE, grid: 0, enabled: true }, { x: 4, y: 4.9 }, { anchors });
  ok(res.kind === 'endpoint', `半圆环边缘吸到轨道端点（kind=${res.kind}）`);
  ok(Math.abs(res.dy - 0.1) < 1e-9, `纵向偏移修正 +0.1 m（实际 ${res.dy.toFixed(4)}）`);
  ok(Math.abs(res.dx) < 1e-9, `横向无需修正（实际 ${res.dx.toFixed(4)}）`);
}

/* 2. 半圆环边缘 → 长轨道表面（端点太远，走 surface） */
{
  const rail = ent('rail', 'track', 0, 0, { friction: 0 }, { points: [{ x: 0, y: 5 }, { x: 20, y: 5 }] });
  const arc = ent('arc', 'arc', 9, 4.5, { radius: 1, sweep: 180, opening: 'up', samples: 48 });
  const scene = mkScene([rail, arc]);
  // 轨道线段由 resolvePaths 焊接后传进来，测试里直接给折线
  const targets = collectTargets(scene, 'arc', [[{ x: 0, y: 5 }, { x: 20, y: 5 }]]);
  const anchors = [{ x: 9, y: 5.12 }, { x: 11, y: 5.12 }];
  const res = snapEntity({ targets, scale: SCALE, grid: 0, enabled: true }, { x: 9, y: 5.12 }, { anchors });
  ok(res.kind === 'surface', `半圆环边缘贴到轨道表面（kind=${res.kind}）`);
  ok(Math.abs(res.dy + 0.12) < 1e-9, `纵向偏移修正 −0.12 m（实际 ${res.dy.toFixed(4)}）`);
}

/* 3. 轨道拖拽行为保持不变（端点对端点） */
{
  const rail = ent('rail', 'track', 0, 0, { friction: 0 }, { points: [{ x: 5, y: 5 }, { x: 9, y: 5 }] });
  const other = ent('other', 'track', 0, 0, { friction: 0 }, { points: [{ x: 9.1, y: 5 }, { x: 12, y: 5 }] });
  const scene = mkScene([rail, other]);
  const targets = collectTargets(scene, 'other', []);
  const res = snapEntity({ targets, scale: SCALE, grid: 0, enabled: true }, { x: 0, y: 0 }, {
    points: [{ x: 9.1, y: 5 }, { x: 12, y: 5 }],
  });
  ok(res.kind === 'endpoint', `轨道拼接仍是端点吸附（kind=${res.kind}）`);
  ok(Math.abs(res.dx + 0.1) < 1e-9, `横向偏移修正 −0.1 m（实际 ${res.dx.toFixed(4)}）`);
}

/* 4. 地面左右端是端点目标 */
{
  const ground = ent('g', 'ground', 8, 1.6, { width: 18, friction: 0.3 });
  const scene = mkScene([ground]);
  const targets = collectTargets(scene, 'x', []);
  // width 18 → 左端 (8-9)=-1，右端 (8+9)=17
  ok(
    targets.endpoints.some((p) => Math.abs(p.x + 1) < 1e-9 && Math.abs(p.y - 1.6) < 1e-9),
    '地面左端点已进入吸附目标'
  );
  ok(
    targets.endpoints.some((p) => Math.abs(p.x - 17) < 1e-9 && Math.abs(p.y - 1.6) < 1e-9),
    '地面右端点已进入吸附目标'
  );
}

/* 5. 没有 anchors 的普通组件仍走「底面贴表面」 */
{
  const rail = ent('rail', 'track', 0, 0, { friction: 0 }, { points: [{ x: 0, y: 5 }, { x: 20, y: 5 }] });
  const block = ent('b', 'block', 6, 5.2, { width: 0.45, height: 0.32, friction: 0 });
  const scene = mkScene([rail, block]);
  const targets = collectTargets(scene, 'b', [[{ x: 0, y: 5 }, { x: 20, y: 5 }]]);
  // 半高 0.16，底边 5.04，距轨道面 0.04
  const res = snapEntity({ targets, scale: SCALE, grid: 0, enabled: true }, { x: 6, y: 5.2 }, { halfHeight: 0.16 });
  ok(res.kind === 'surface', `滑块仍按底面贴表面（kind=${res.kind}）`);
  ok(Math.abs(res.dy + 0.04) < 1e-9, `纵向偏移修正 −0.04 m（实际 ${res.dy.toFixed(4)}）`);
}

console.log(fails === 0 ? '\n吸附验证全部通过' : `\n${fails} 项失败`);
if (fails > 0) process.exitCode = 1;
