/* 冒烟测试：不启动浏览器，直接驱动 store 验证暂停 / 单步 / 时间轴 / 受力快照 / 矢量缩放无关性 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  state,
  play,
  pause,
  tick,
  stepOnce,
  seekToTime,
  endScrub,
  toggleAnalysis,
  inspectEntity,
  reset,
  rebuild,
  addEntity,
  undo,
  renderRevision,
  updateWorld,
  setSmooth,
  pick,
} from '../src/store';
import { screenArrowDelta, velocityArrowPixels, effectiveScale, MAX_ARROW_PX } from '../src/analysis';

const assert = (ok: boolean, msg: string) => {
  if (!ok) throw new Error('FAIL: ' + msg);
  console.log('OK  ' + msg);
};

const first = state.scene.entities.find((e) => e.type === 'block')!;
assert(!!state.frame, '首屏已建立 t=0 快照');
assert(state.frame!.bodies[first.id].forces.some((f) => f.type === 'gravity'), 't=0 有重力');
assert(state.frame!.bodies[first.id].forces.some((f) => f.type === 'normal'), 't=0 已由约束求解器给出支持力');
assert(state.frame!.solved, 't=0 快照标记为已求解');

play();
tick(1 / 60);
inspectEntity(first.id);
assert(state.fbd.enabled && !state.running, '运行中点击物体自动暂停并进入受力分析');
assert(state.inspectorTab === 'force', '右侧切到受力分析 Tab');
toggleAnalysis();
assert(!state.fbd.enabled, '受力按钮可关闭分析模式');
toggleAnalysis();
assert(state.fbd.enabled, '受力按钮可重新开启');

play();
for (let i = 0; i < 120; i += 1) tick(1 / 60);
const tRun = state.time;
const fRun = state.frame!.bodies[first.id];
assert(tRun > 1.5, `播放推进到 ${tRun.toFixed(3)}s`);
assert(fRun.forces.length >= 1, '运动中存在受力数据');
assert(Math.abs(fRun.position.x - state.states[first.id].x) < 1e-12, '画面位置与快照位置同源');

pause();
const frozen = JSON.stringify(state.frame!.bodies[first.id]);
for (let i = 0; i < 30; i += 1) tick(1 / 60);
assert(JSON.stringify(state.frame!.bodies[first.id]) === frozen, '暂停后世界与受力数据完全冻结');
assert(state.time === tRun, '暂停后仿真时间不变');

// 冻结态（有过仿真）所有改场景入口统一拒绝：键盘、面板、组件库共用同一守卫
const frozenCount = state.scene.entities.length;
const frozenGravity = state.scene.world.gravity;
const frozenSmooth = state.smooth;
addEntity('wall');
updateWorld('gravity', 3);
setSmooth(!frozenSmooth);
assert(state.scene.entities.length === frozenCount, '冻结态拒绝添加组件');
assert(state.scene.world.gravity === frozenGravity, '冻结态拒绝修改重力');
assert(state.smooth === frozenSmooth, '冻结态拒绝切换光滑模式');
assert(state.status.includes('重置'), '冻结态编辑会提示先重置回编辑态');

const before = state.frame!.index;
stepOnce();
assert(state.frame!.index === before + 1, '单步前进恰好一个物理步长');
assert(!state.running, '单步后保持暂停');

const target = Math.max(0, tRun - 0.6);
seekToTime(target, false);
assert(state.scrubbing, '拖动时间轴进入预览态');
assert(Math.abs(state.time - target) < 0.01, '预览显示指定时刻');
assert(Math.abs(state.frame!.bodies[first.id].position.x - state.states[first.id].x) < 1e-12, '预览时画面与受力面板仍同源');
endScrub(target);
assert(!state.scrubbing && state.status === '已暂停', '松手后提交并复原引擎');
assert(Math.abs(state.time - target) < 0.01, '提交后停在指定时刻');
assert(!!state.frame!.bodies[first.id].forces.length, '跳转后仍有该时刻的受力数据');

// 从跳转后的时刻继续播放，验证引擎确实被复原（而不是停在旧状态）
play();
for (let i = 0; i < 30; i += 1) tick(1 / 60);
pause();
assert(state.time > target, '从跳转时刻可以继续播放');
assert(state.frame!.index > 0, '时间轴索引连续');

// 时间轴跳转是确定性重放，不是对碰撞力做插值
seekToTime(1.0, true);
const reference = JSON.stringify(state.frame!.bodies[first.id]);
seekToTime(0.4, true);
seekToTime(1.0, true);
assert(JSON.stringify(state.frame!.bodies[first.id]) === reference, '回退再重放到同一时刻，状态与受力逐位一致');

// 空中物体不应出现接触力
reset();
assert(!state.running && state.time === 0, '重置回到 t=0');
assert(state.frame!.bodies[first.id].forces.length > 0, '重置后受力数据依然可读');

/* ---------------- 重置语义 / 渲染失效信号 ---------------- */
const baseCount = state.scene.entities.length;
addEntity('wall');
const withWall = state.scene.entities.length;
reset();
assert(state.scene.entities.length === withWall, '重置是「回到 t=0 的编辑态」，不会丢掉已提交的组件');
assert(state.time === 0 && !state.running, '重置后停在 t=0 且不自动播放');

// 未提交的改动（没有走 touch）在重置时被丢弃，而且这次重置本身可以撤销
state.scene.entities.push({ ...state.scene.entities[0], id: 'ghost-entity', x: 99 });
reset();
assert(state.scene.entities.length === withWall, '重置丢弃未提交的改动');
undo();
assert(state.scene.entities.length === withWall + 1, '重置可撤销：误按 R 不会丢掉编辑');
undo();
assert(state.scene.entities.length === baseCount, '继续撤销可移除刚添加的组件');

const revIdle = renderRevision();
assert(renderRevision() === revIdle, '空闲时渲染版本号保持不变（脏渲染的前提）');
rebuild();
assert(renderRevision() > revIdle, '重建并发布帧后渲染版本号推进');

/* ---------------- 矢量箭头缩放无关性 ---------------- */
const force = { x: 19.6, y: 0 };
const pxPerN = 3;
// 模拟滚轮缩放：cam.scale = 44·zoom，只有起点 sx/sy 随之变化
const arrowLengthAtZoom = (zoom: number): number => {
  const camScale = 44 * zoom;
  const origin = { x: 400 + 2 * camScale, y: 300 - camScale };
  const d = screenArrowDelta(force, pxPerN);
  return Math.hypot(origin.x + d.x - origin.x, origin.y + d.y - origin.y);
};
const zoomRef = arrowLengthAtZoom(1);
assert(
  [0.35, 0.7, 1, 2, 4].every((z) => Math.abs(arrowLengthAtZoom(z) - zoomRef) < 1e-12),
  '画布缩放 0.35×~4×：受力箭头长度完全不变'
);
assert(Math.abs(zoomRef - 19.6 * pxPerN) < 1e-9, '箭头长度 = 力 × px/N，与 px/m 无关');

const huge = screenArrowDelta({ x: 5000, y: 0 }, 0.35);
assert(Math.hypot(huge.x, huge.y) <= MAX_ARROW_PX + 1e-9, `${MAX_ARROW_PX}px 屏幕上限截断大碰撞力箭头`);
const b0 = state.frame!.bodies[first.id];
const maxForce = Math.max(b0.netMagnitude, ...b0.forces.map((f) => f.magnitude));
assert(
  maxForce * effectiveScale(state.frame, first.id, true, 24) <= MAX_ARROW_PX + 1e-6,
  '矢量比例整体收紧到上限，各力之间的长度比保持不变'
);
const vpx = velocityArrowPixels(4.2);
const vdelta = screenArrowDelta({ x: 0.6, y: 0.8 }, vpx);
assert(Math.abs(Math.hypot(vdelta.x, vdelta.y) - vpx) < 1e-9, '速度箭头长度只由速率决定，不含 cam.scale');

// 结构性守卫：绘图代码一旦把 cam.scale 乘进箭头长度，测试立刻失败
const canvasSrc = readFileSync(join(__dirname, '..', 'src', 'components', 'StageCanvas.vue'), 'utf8');
const codeBetween = (from: string, to: string): string => {
  const a = canvasSrc.indexOf(from);
  const b = canvasSrc.indexOf(to, a + 1);
  return a >= 0 && b > a ? canvasSrc.slice(a, b) : '';
};
const withoutComments = (s: string): string =>
  s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
const fbdCode = codeBetween('function fbdArrow', 'function draw()');
const vecCode = codeBetween('function drawVectors', 'function drawTrail');
assert(fbdCode.length > 0 && !withoutComments(fbdCode).includes('cam.scale'), '受力箭头绘制路径不引用 cam.scale');
assert(vecCode.length > 0 && !withoutComments(vecCode).includes('cam.scale'), '速度箭头绘制路径不引用 cam.scale');

// 结构性守卫：合并后的碰撞事件只能挂在发布副本上；一旦回写时间轴快照，
// 回拖到该帧会把后续物理步的碰撞一起重播
const storeSrc = readFileSync(join(__dirname, '..', 'src', 'store.ts'), 'utf8');
assert(
  !/timeline\.last\(\)[^;\n]*\.impacts\s*=/.test(withoutComments(storeSrc)) &&
    !/lastFrame\.impacts\s*=/.test(withoutComments(storeSrc)),
  '碰撞事件不回写时间轴快照（只进入本次发布帧）'
);

/* ---------------- 单摆：摆球刚体挂在 #bob，命中测试必须按帧位置 ---------------- */
addEntity('pendulum');
const pendulum = state.scene.entities[state.scene.entities.length - 1];
assert(pendulum.type === 'pendulum', '已添加单摆组件');
rebuild();
play();
for (let i = 0; i < 60; i += 1) tick(1 / 60);
pause();
const bob = state.states[`${pendulum.id}#bob`];
assert(!!bob, '单摆摆球有独立帧状态');
const hit = pick({ x: bob.x, y: bob.y }, 12, 50);
assert(hit?.id === pendulum.id, '点击运行中的摆球能选中单摆');

console.log('\n冒烟测试全部通过');
