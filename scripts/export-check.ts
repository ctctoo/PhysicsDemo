/**
 * 实验报告 / CSV 导出回归（纯函数层，无需浏览器）。
 * 运行：npm run check:export
 */
import { buildReportHtml, csvText, safeFileName } from '../src/report-core';
import type { Series } from '../src/report-core';
import { makeForce } from '../src/physics-state';
import type { AppliedForce, PhysicsBody } from '../src/physics-state';
import type { Entity } from '../src/types';

let failed = 0;
function check(name: string, want: number | string, got: number | string): void {
  const ok = want === got;
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  期望 ${want}  实际 ${got}`);
}
function assert(name: string, ok: boolean, detail = ''): void {
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`);
}

/* 1 · CSV */
{
  const csv = csvText([0, 0.5, 1], [1, 2, 3], '速率 v', 'm/s');
  const lines = csv.trim().split('\r\n');
  check('CSV·表头', 't (s),速率 v (m/s)', lines[0]);
  check('CSV·数据行数', 4, lines.length);
  assert('CSV·CRLF 换行', csv.includes('\r\n'));
  assert('CSV·跳过非有限值', !csvText([0, NaN, 1], [1, 2, Infinity], 'x', 'm').includes('NaN'));
  assert('CSV·长度不等时不越界', csvText([0, 1], [1], 'x', 'm').trim().split('\r\n').length === 2);
}

/* 2 · 文件名 */
{
  check('文件名·去掉路径分隔符', 'a_b_c', safeFileName('a/b:c'));
  check('文件名·空值兜底', 'PhysicsDemo', safeFileName(''));
  assert('文件名·限制长度', safeFileName('x'.repeat(200)).length <= 80);
}

/* 3 · 报告内容 */
const entity: Entity = {
  id: 'b',
  type: 'ball',
  name: '<script>alert(1)</script>',
  x: 1.25,
  y: 2.5,
  rotation: 0,
  params: { mass: 1, v0: 0, fx: 10 },
  style: { fill: '#fff', stroke: '#000' },
};

const forces: AppliedForce[] = [
  makeForce('g', 'gravity', { x: 0, y: -9.8 }, { x: 1, y: 2 }),
  makeForce('x', 'external', { x: 10, y: 0 }, { x: 1, y: 2 }, { label: '外力' }),
];

const body: PhysicsBody = {
  id: 'b',
  name: '小球',
  type: 'ball',
  mass: 1,
  position: { x: 1.25, y: 2.5 },
  velocity: { x: 5, y: 0 },
  acceleration: { x: 10, y: -9.8 },
  rotation: 0,
  angularVelocity: 0,
  isStatic: false,
  friction: 0.2,
  restitution: 0.65,
  forces,
  contacts: [],
  netForce: { x: 10, y: -9.8 },
  netMagnitude: 14.0,
  theoreticalAcceleration: { x: 10, y: -9.8 },
  circular: null,
};

const series: Series[] = ['v', 'x', 'y', 'a', 'E'].map((k, i) => ({
  label: `量 ${k}`,
  unit: 'u',
  color: '#185FA5',
  ts: [0, 0.5, 1, 1.5],
  vs: [i, i + 1, i + 2, i + 1],
}));

const html = buildReportHtml({
  title: '实验报告',
  generatedAt: '2026-11-16',
  experiment: '斜面 <b>测试</b>',
  gravity: 9.8,
  fixedStep: 1 / 240,
  time: 1.5,
  entities: [entity],
  frame: null,
  body,
  series,
  snapshotPng: 'data:image/png;base64,AAAA',
});

{
  assert('报告·HTML 转义组件名', !html.includes('<script>alert'), '不含原始 script 标签');
  assert('报告·HTML 转义实验名', html.includes('斜面 &lt;b&gt;测试&lt;/b&gt;'));
  assert('报告·含 5 张曲线', (html.match(/<svg /g) ?? []).length === 5);
  assert('报告·无外部脚本', !html.includes('<script src') && !html.includes('http://'));
  assert('报告·含快照图', html.includes('data:image/png;base64,AAAA'));
  assert('报告·受力表含外力', html.includes('外力') && html.includes('10.000'));
  assert('报告·含运动状态', html.includes('1.25') && html.includes('5.00'));
  assert('报告·含打印样式', html.includes('@media print'));
}

/* 4 · 边界：未选中物体、无曲线数据、无截图时不崩 */
{
  const empty = buildReportHtml({
    title: '空报告',
    generatedAt: '2026-11-16',
    experiment: '空',
    gravity: 9.8,
    fixedStep: 1 / 240,
    time: 0,
    entities: [],
    frame: null,
    body: null,
    series: [{ label: 'v', unit: 'm/s', color: '#000', ts: [0], vs: [0] }],
    snapshotPng: null,
  });
  assert('边界·未选中物体有提示', empty.includes('未选中物体'));
  assert('边界·空曲线有提示', empty.includes('尚未录制到数据'));
  assert('边界·空场景有提示', empty.includes('场景为空'));
  assert('边界·空截图有提示', empty.includes('画布截图不可用'));
}

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);
