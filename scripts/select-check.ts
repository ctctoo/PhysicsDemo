/**
 * 多选 / 编组 / 批量编辑专项验收（Node 侧，无浏览器）。
 *
 * 运行：
 *   npx esbuild scripts/select-check.ts --bundle --platform=node --format=cjs \
 *     --outfile=.audit/select-check.cjs --log-level=error && node .audit/select-check.cjs
 *
 * 覆盖：单选写回 selectedIds、Shift 加选/取消、框选去重、编组后整组选中、
 * 解组、多选删除、多选复制粘贴（新组 id 且组内共享）、多选方向键微移。
 */

const mem = new Map<string, string>();
(globalThis as unknown as { localStorage: unknown }).localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => mem.set(k, v),
  removeItem: (k: string) => mem.delete(k),
};

import {
  addEntity,
  copySelected,
  groupSelected,
  nudgeSelected,
  pasteClipboard,
  removeSelected,
  select,
  selectMany,
  state,
  toggleSelect,
  ungroupSelected,
} from '../src/store';

let passed = 0;
let failed = 0;

function check(name: string, ok: boolean, detail = ''): void {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function near(a: number, b: number, tol = 1e-9): boolean {
  return Math.abs(a - b) <= tol;
}

/** 造两个滑块，返回 id */
function twoBlocks(): [string, string] {
  state.scene.entities.splice(0, state.scene.entities.length);
  addEntity('block');
  const a = state.selectedId!;
  addEntity('block');
  const b = state.selectedId!;
  return [a, b];
}

console.log('\n== 多选与编组 ==');

{
  const [a, b] = twoBlocks();
  select(a);
  check('单选 → selectedIds 只有它', state.selectedIds.length === 1 && state.selectedIds[0] === a);

  toggleSelect(b);
  check('Shift 加选 → 两个都在', state.selectedIds.length === 2 && state.selectedIds.includes(b), `${state.selectedIds.length}`);
  check('主选中是最新加入的那个', state.selectedId === b);

  toggleSelect(b);
  check('再次 Shift 点已选项 → 取消加选', state.selectedIds.length === 1 && state.selectedIds[0] === a);
  check('取消后主选中回落到剩下的那个', state.selectedId === a);

  selectMany([a, a, b]);
  check('框选去重', state.selectedIds.length === 2);

  select(null);
  check('点空白清空多选', state.selectedIds.length === 0 && state.selectedId === null);
}

{
  const [a, b] = twoBlocks();
  selectMany([a, b]);
  groupSelected();
  const ea = state.scene.entities.find((e) => e.id === a)!;
  const eb = state.scene.entities.find((e) => e.id === b)!;
  const key = ea.params.group;
  check('编组写入组 id', typeof key === 'string' && key !== '' && eb.params.group === key, String(key));
  check('编组后整组保持选中', state.selectedIds.length === 2);

  select(null);
  select(b);
  check('点组内任一对象 → 整组选中', state.selectedIds.length === 2 && state.selectedIds.includes(a));
  check('点击的那一个是主选中', state.selectedId === b);

  ungroupSelected();
  check('解组清除组 id', !ea.params.group && !eb.params.group);
  select(null);
  select(a);
  check('解组后点一个只选一个', state.selectedIds.length === 1);
}

{
  const [a] = twoBlocks();
  select(a);
  state.status = '';
  groupSelected();
  check('只选一个时不出组', !state.scene.entities.find((e) => e.id === a)!.params.group);
  check('并给出提示', /两个/.test(state.status), state.status);
}

console.log('\n== 批量编辑 ==');

{
  const [a, b] = twoBlocks();
  const ea = state.scene.entities.find((e) => e.id === a)!;
  const eb = state.scene.entities.find((e) => e.id === b)!;
  selectMany([a, b]);
  const x0 = ea.x;
  const y0 = eb.y;
  nudgeSelected(0.5, 0.25);
  check('多选方向键：两个都移动', near(ea.x, x0 + 0.5) && near(eb.y, y0 + 0.25), `(${ea.x.toFixed(2)}, ${eb.y.toFixed(2)})`);

  const before = state.scene.entities.length;
  removeSelected();
  check('多选删除：两个一起消失', state.scene.entities.length === before - 2);
  check('删除后选择清空', state.selectedIds.length === 0 && state.selectedId === null);
}

{
  const [a, b] = twoBlocks();
  selectMany([a, b]);
  groupSelected();
  const oldGroup = state.scene.entities.find((e) => e.id === a)!.params.group as string;
  copySelected();
  pasteClipboard();

  const added = state.scene.entities.slice(2);
  check('粘贴出两个对象', added.length === 2, `${added.length}`);
  check('粘贴后整组选中', state.selectedIds.length === 2 && state.selectedIds.every((id) => added.some((e) => e.id === id)));
  const g1 = added[0].params.group;
  const g2 = added[1].params.group;
  check('粘贴件保留"同组"关系', typeof g1 === 'string' && g1 === g2, String(g1));
  check('组 id 已重新生成，不与原组混选', g1 !== oldGroup, `${String(g1)} vs ${oldGroup}`);
  check('粘贴件相对位置保持', near(added[0].x - added[1].x, state.scene.entities[0].x - state.scene.entities[1].x, 1e-6));
}

console.log(`\n结果：${passed} 通过 / ${failed} 失败`);
if (failed) process.exitCode = 1;
