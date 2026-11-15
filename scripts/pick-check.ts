/**
 * 命中测试回归：电场区覆盖物体时，点击必须优先命中被覆盖的物体。
 * 运行：npm run check:pick
 */
import { createEntity, hitTest, hitTestAtFrame } from '../src/scene';
import type { Entity, Scene } from '../src/types';

function mk(type: string, name: string, x: number, y: number, params: Record<string, number> = {}): Entity {
  const e = createEntity(type as Entity['type'], x, y);
  e.name = name;
  Object.assign(e.params, params);
  return e;
}

function scene(entities: Entity[]): Scene {
  return { schemaVersion: '1.0', meta: { name: 'pick' }, world: { gravity: 9.8, fixedStep: 1 / 240 }, entities };
}

let failed = 0;
function expect(label: string, got: Entity | null, want: Entity | null): void {
  const ok = got === want;
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}  -> ${got ? got.name : 'null'}${ok ? '' : `（期望 ${want ? want.name : 'null'}）`}`);
}

// 还原截图：斜面 + 滑块 + 挡板，外加两个大电场区
function build(areaFirst: boolean): { s: Scene; block: Entity; wall: Entity; f1: Entity; f2: Entity } {
  const slope = mk('track', '斜面', 0, 0);
  slope.points = [
    { x: 1, y: 7.5 },
    { x: 5, y: 4.2 },
  ];
  const flat = mk('track', '平轨', 0, 0);
  flat.points = [
    { x: 5, y: 4.2 },
    { x: 11.6, y: 4.2 },
  ];
  const block = mk('block', '滑块', 2.0, 6.6, { width: 0.45, height: 0.32 });
  const wall = mk('wall', '挡板', 8.0, 5.0, { height: 1.4, thickness: 0.3 });
  const f1 = mk('efield', '左场区', 3.5, 6.6, { width: 7, height: 4.6, E: 20, edir: 0 });
  const f2 = mk('efield', '右场区', 8.0, 6.6, { width: 5, height: 4.6, E: 20, edir: 180 });
  const areas = [f1, f2];
  const solids = [slope, flat, block, wall];
  return { s: scene(areaFirst ? [...areas, ...solids] : [...solids, ...areas]), block, wall, f1, f2 };
}

for (const areaFirst of [false, true]) {
  const tag = areaFirst ? '场区在前' : '场区在后';
  const { s, block, wall, f1 } = build(areaFirst);

  // 场区覆盖区域的判定自检
  console.log(`\n--- ${tag} ---`);
  expect(`${tag} · 点滑块中心`, hitTest(s, { x: block.x, y: block.y + 0.1 }), block);
  expect(`${tag} · 点滑块旁边一点点`, hitTest(s, { x: block.x + 0.1, y: block.y }), block);
  expect(`${tag} · 点挡板中心`, hitTest(s, { x: wall.x, y: wall.y }), wall);
  expect(`${tag} · 点场区空白`, hitTest(s, { x: 2.0, y: 4.8 }), f1);
  expect(`${tag} · 点全场区外的空白`, hitTest(s, { x: 20, y: 20 }), null);

  // 按帧命中（运行时实际走的路径），滑块已经移动到别处也要点得中
  const moved = [
    { x: block.x + 3, y: wall.y - 2 },
  ];
  expect(
    `${tag} · 按帧点“已移动”的滑块`,
    hitTestAtFrame(s, { bodies: { [block.id]: { position: moved[0], rotation: 0 } } }, { x: moved[0].x, y: moved[0].y }, 9, 50),
    block
  );
}

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);
