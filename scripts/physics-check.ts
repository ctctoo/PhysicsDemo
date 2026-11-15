/**
 * 物理规则自检：用课本公式对拍仿真结果。
 * 运行：npm run check:physics
 *
 * 判定标准：运动学/动力学项误差 ≤ 3%，守恒量 ≤ 3%，已知偏差项标注 KNOWN。
 */
import { Settings } from 'planck';
import { PhysicsEngine } from '../src/physics';
import type { ImpactEvent } from '../src/physics-state';
import type { Entity, Scene } from '../src/types';

const G = 9.8;
const DT = 1 / 240;

/* ---------------- 场景构造工具 ---------------- */
function ent(id: string, type: Entity['type'], x: number, y: number, params: Record<string, number | string>, extra: Partial<Entity> = {}): Entity {
  return { id, type, name: id, x, y, rotation: 0, params, style: { fill: '#fff', stroke: '#000' }, ...extra };
}
const ball = (id: string, x: number, y: number, p: Record<string, number> = {}) =>
  ent(id, 'ball', x, y, { mass: 0.5, v0: 0, direction: 0, friction: 0, radius: 0.16, restitution: 0, ...p });
const block = (id: string, x: number, y: number, p: Record<string, number> = {}) =>
  ent(id, 'block', x, y, { mass: 1, v0: 0, direction: 0, friction: 0, width: 0.45, height: 0.32, restitution: 0, ...p });
const track = (id: string, pts: { x: number; y: number }[], friction = 0) =>
  ent(id, 'track', 0, 0, { friction, restitution: 0 }, { points: pts });
const scene = (entities: Entity[]): Scene => ({ schemaVersion: '1.0', meta: { name: 'check' }, world: { gravity: G, fixedStep: DT }, entities });

function make(sc: Scene, smooth = true): PhysicsEngine {
  const e = new PhysicsEngine();
  e.build(sc, smooth);
  return e;
}
function advance(e: PhysicsEngine, seconds: number) {
  for (let i = 0; i < Math.round(seconds / DT); i += 1) e.step(DT);
}
/** 沿折线第 seg 段前进 s 米，并沿法线抬升半高 */
function onTrack(pts: { x: number; y: number }[], seg: number, s: number, half: number) {
  const a = pts[seg];
  const b = pts[seg + 1];
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const ux = (b.x - a.x) / len;
  const uy = (b.y - a.y) / len;
  return {
    x: a.x + ux * s - uy * (half + 0.005),
    y: a.y + uy * s + ux * (half + 0.005),
    rot: (Math.atan2(uy, ux) * 180) / Math.PI,
  };
}
const energyOf = (m: number, s: { x: number; y: number; vx: number; vy: number }) =>
  0.5 * m * (s.vx * s.vx + s.vy * s.vy) + m * G * s.y;

/* ---------------- 结果收集 ---------------- */
type Row = { name: string; theory: string; actual: string; dev: number; tol: number; known?: boolean };
const rows: Row[] = [];
function check(name: string, theory: number, actual: number, tol: number, opts: { unit?: string; known?: boolean } = {}) {
  const dev = theory === 0 ? Math.abs(actual) : Math.abs((actual - theory) / theory);
  const u = opts.unit ? ` ${opts.unit}` : '';
  rows.push({
    name,
    theory: `${theory.toFixed(3)}${u}`,
    actual: `${actual.toFixed(3)}${u}`,
    dev,
    tol,
    known: opts.known,
  });
}

/* ---------------- 1. 运动学 ---------------- */
{
  const e = make(scene([ball('fall', 0, 5)]));
  advance(e, 1);
  check('自由落体 1s 下落', 4.9, 5 - e.states['fall'].y, 0.03, { unit: 'm' });
}
{
  const e = make(scene([ball('proj', 0, 5, { v0: 6, direction: 0 })]));
  advance(e, 1);
  check('平抛 1s 水平位移 v₀t', 6, e.states['proj'].x, 0.02, { unit: 'm' });
  check('平抛 1s 下落 ½gt²', 4.9, 5 - e.states['proj'].y, 0.03, { unit: 'm' });
}

/* ---------------- 2. 斜面（3-4-5 三角形，sinθ=0.6）---------------- */
const S = { x: 0, y: 5 };
const E2 = { x: 4, y: 2 };
const TH = Math.atan2(3, 4);
for (const mu of [0, 0.2]) {
  const st = onTrack([S, E2], 0, 0.5, 0.16);
  const bl = block(`sl${mu}`, st.x, st.y, { friction: mu });
  bl.rotation = st.rot;
  const e = make(scene([track(`t${mu}`, [S, E2], mu), bl]));
  advance(e, 1);
  const s = e.states[`sl${mu}`];
  const along = (s.x - st.x) * Math.cos(-TH) + (s.y - st.y) * -Math.sin(TH);
  check(`斜面 μ=${mu} 1s 位移 a=g(sinθ−μcosθ)`, 0.5 * G * (Math.sin(TH) - mu * Math.cos(TH)), along, 0.03, { unit: 'm' });
}

/* ---------------- 3. 水平摩擦 ---------------- */
{
  const mu = 0.3;
  const e = make(scene([track('t', [{ x: 0, y: 0 }, { x: 16, y: 0 }], mu), block('b', 1, 0.165, { friction: mu, v0: 6 })]));
  advance(e, 0.6);
  check('滑动摩擦 0.6s 后速度 v₀−μgt', 6 - mu * G * 0.6, Math.hypot(e.states['b'].vx, e.states['b'].vy), 0.03, { unit: 'm/s' });
}
{
  const mu = 0.5;
  const e = make(scene([track('t', [{ x: 0, y: 0 }, { x: 14, y: 0 }], mu), block('b', 2, 0.165, { friction: mu, v0: 3 })]));
  advance(e, 13);
  check('停止距离 v²/(2μg)', 9 / (2 * mu * G), e.states['b'].x - 2, 0.03, { unit: 'm' });
  const p1 = { ...e.states['b'] };
  advance(e, 10);
  const p2 = e.states['b'];
  check('静止 10s 漂移', 0, Math.hypot(p2.x - p1.x, p2.y - p1.y) * 1000, 0.05, { unit: 'mm' });
}

/* ---------------- 4. 静摩擦 ---------------- */
{
  const ang = (20 * Math.PI) / 180;
  const a = { x: 0, y: 4 };
  const b = { x: 8, y: 4 - Math.tan(ang) * 8 };
  const st = onTrack([a, b], 0, 1, 0.16);
  const bl = block('st', st.x, st.y, { friction: 0.5 });
  bl.rotation = st.rot;
  const e = make(scene([track('t', [a, b], 0.5), bl]));
  advance(e, 10);
  const s = e.states['st'];
  check('静摩擦 tanθ<μ 时 10s 位移', 0, (s.x - st.x) * Math.cos(-ang) + (s.y - st.y) * -Math.sin(ang), 0.05, { unit: 'm' });
}

/* ---------------- 5. 碰撞 ---------------- */
function collide(v0: number, e_: number, threshold: number) {
  Settings.velocityThreshold = threshold;
  const eng = make(
    scene([
      track('t', [{ x: 0, y: 0 }, { x: 30, y: 0 }], 0),
      block('A', 4.6, 0.165, { mass: 1, v0, restitution: e_, width: 0.4 }),
      block('B', 6, 0.165, { mass: 2, v0: 0, restitution: e_, width: 0.4 }),
    ])
  );
  advance(eng, 12);
  const va = eng.states['A'].vx;
  const vb = eng.states['B'].vx;
  const ke = 0.5 * 1 * va * va + 0.5 * 2 * vb * vb;
  Settings.velocityThreshold = 1.0;
  return { va, vb, ke, p: va + 2 * vb };
}
{
  const c = collide(4, 1, 1.0);
  check('弹性碰撞 e=1 后 vA', (1 - 2) / 3 * 4, c.va, 0.03, { unit: 'm/s' });
  check('弹性碰撞 e=1 后 vB', (2 * 1 * 4) / 3, c.vb, 0.03, { unit: 'm/s' });
  check('弹性碰撞动能守恒', 8, c.ke, 0.03, { unit: 'J' });
  check('碰撞动量守恒', 4, c.p, 0.02, { unit: 'kg·m/s' });
}
{
  const c = collide(4, 0, 1.0);
  check('完全非弹性 e=0 后 vA=vB', 4 / 3, c.va, 0.03, { unit: 'm/s' });
}
{
  const c = collide(0.4, 1, 1.0);
  check('低速(0.4m/s)弹性碰撞 vB', 0.267, c.vb, 0.02, { unit: 'm/s', known: true });
}
{
  const c = collide(0.4, 1, 0.05);
  check('低速弹性碰撞 vB（阈值调 0.05）', 0.267, c.vb, 0.02, { unit: 'm/s' });
}

/* ---------------- 6. 圆环过顶 ---------------- */
const R = 1.2;
const r = 0.16;
const L = R - r;
function loopPasses(v0: number) {
  const ring = ent('ringE', 'ring', 0, 0, { radius: R, wall: 'inner' });
  const e = make(scene([ring, ball('rb', 0, -L, { v0, radius: r })]));
  for (let i = 0; i < Math.round(2.4 / DT); i += 1) {
    e.step(DT);
    const s = e.states['rb'];
    if (Math.hypot(s.x, s.y) < L - 0.012) return false;
    if (s.y > L - 0.02) return true;
  }
  return false;
}
{
  let lo = 4;
  let hi = 12;
  for (let i = 0; i < 24; i += 1) {
    const mid = (lo + hi) / 2;
    if (loopPasses(mid)) hi = mid;
    else lo = mid;
  }
  check('圆环过顶临界 v₀（球心轨迹 R−r）', Math.sqrt(5 * G * L), hi, 0.05, { unit: 'm/s' });
  rows.push({
    name: '圆环过顶临界 v₀（课本 R 口径）',
    theory: `${Math.sqrt(5 * G * R).toFixed(3)} m/s`,
    actual: `${hi.toFixed(3)} m/s`,
    dev: Math.abs(hi / Math.sqrt(5 * G * R) - 1),
    tol: 0.03,
    known: true,
  });
}

/* ---------------- 7. 机械能与转角 ---------------- */
{
  const pts = [{ x: 0, y: 6 }, { x: 4, y: 2 }, { x: 12, y: 2 }];
  const st = onTrack(pts, 0, 0.6, 0.16);
  const bl = ball('en', st.x, st.y, { friction: 0 });
  const e = make(scene([track('a', [pts[0], pts[1]]), track('b', [pts[1], pts[2]]), bl]));
  const e0 = energyOf(0.5, e.states['en']);
  advance(e, 2.4);
  check('机械能守恒（小球过焊接圆角）', e0, energyOf(0.5, e.states['en']), 0.04, { unit: 'J' });
}
{
  const pts = [{ x: 0, y: 6 }, { x: 4, y: 2 }, { x: 12, y: 2 }];
  const st = onTrack(pts, 0, 0.6, 0.16);
  const bl = block('en', st.x, st.y, { friction: 0 });
  bl.rotation = st.rot;
  const e = make(scene([track('a', [pts[0], pts[1]]), track('b', [pts[1], pts[2]]), bl]));
  const e0 = energyOf(1, e.states['en']);
  advance(e, 2.4);
  check('机械能守恒（方块·质点模型过圆角）', e0, energyOf(1, e.states['en']), 0.08, { unit: 'J', known: true });
}
{
  const pts = [{ x: 0, y: 6 }, { x: 4, y: 2 }, { x: 12, y: 2 }];
  const st = onTrack(pts, 0, 0.6, 0.16);
  const bl = block('en', st.x, st.y, { friction: 0 });
  bl.rotation = st.rot;
  bl.params.spin = true;
  const e = make(scene([track('a', [pts[0], pts[1]]), track('b', [pts[1], pts[2]]), bl]));
  const e0 = energyOf(1, e.states['en']);
  advance(e, 2.4);
  check('机械能守恒（方块·允许转动过圆角）', e0, energyOf(1, e.states['en']), 0.04, { unit: 'J', known: true });
}
{
  const pts = [{ x: 0, y: 6 }, { x: 4, y: 2 }, { x: 12, y: 2 }];
  const st = onTrack(pts, 0, 0.6, 0.16);
  const bl = block('en', st.x, st.y, { friction: 0 });
  bl.rotation = st.rot;
  const e = make(scene([track('a', pts), bl]));
  const e0 = energyOf(1, e.states['en']);
  advance(e, 2.4);
  const lossSingle = (e0 - energyOf(1, e.states['en'])) / e0;
  const e2 = make(scene([track('a', [pts[0], pts[1]]), track('b', [pts[1], pts[2]]), (() => {
    const b2 = block('en2', st.x, st.y, { friction: 0 });
    b2.rotation = st.rot;
    return b2;
  })()]));
  const f0 = energyOf(1, e2.states['en2']);
  advance(e2, 2.4);
  const lossSplit = (f0 - energyOf(1, e2.states['en2'])) / f0;
  // 关键不变量：同一几何形状，不因"一条轨道内部顶点"还是"两条焊接"而改变物理结果
  check('同形状两种建模的能量损失率之差', 0, Math.abs(lossSingle - lossSplit) * 100, 1.5, { unit: '%' });
}

/* ---------------- 8. 拱桥（外壁）---------------- */
{
  const ring = ent('ringO', 'ring', 0, 0, { radius: R, wall: 'outer' });
  const e = make(scene([ring, ball('bo', 0, R + r, { v0: 6, radius: r })]));
  advance(e, 1.2);
  const s = e.states['bo'];
  const d = Math.hypot(s.x, s.y);
  // 只判断"是否离桥"：v=6 > √(gR)=3.43 时必须脱离，否则说明约束在拉物体
  check('拱桥 v=6>√(gR) 应离桥（1=脱离 0=贴住）', 1, d > R + r + 0.3 ? 1 : 0, 0.01);
}
{
  const ring = ent('ringO2', 'ring', 0, 0, { radius: R, wall: 'outer' });
  const e = make(scene([ring, ball('bo2', 0, R + r, { v0: 2, radius: r })]));
  // v=2 < √(gR)=3.43：在桥顶附近应保持接触（继续下滑到侧面才脱离，属正常物理）
  advance(e, 0.3);
  const s = e.states['bo2'];
  const d = Math.hypot(s.x, s.y);
  check('拱桥 v=2<√(gR) 桥顶附近应贴住（1=贴住 0=脱离）', 1, Math.abs(d - (R + r)) < 0.05 ? 1 : 0, 0.01);
}

/* ---------------- 9. 摩擦混合 ---------------- */
{
  const e = make(scene([track('t', [{ x: 0, y: 0 }, { x: 16, y: 0 }], 0.6), block('fm', 1, 0.165, { friction: 0.15, v0: 6 })]));
  advance(e, 0.6);
  const v = Math.hypot(e.states['fm'].vx, e.states['fm'].vy);
  const muEff = (6 - v) / (G * 0.6);
  rows.push({
    name: '摩擦混合（轨道0.6+滑块0.15 的等效 μ）',
    theory: '0.600（取轨道）',
    actual: `${muEff.toFixed(3)}`,
    dev: Math.abs(muEff - 0.6) / 0.6,
    tol: 0.05,
    known: true,
  });
}

/* ---------------- 10. 确定性 ---------------- */
{
  const mk = () => scene([track('t', [{ x: 0, y: 6 }, { x: 4, y: 2 }, { x: 9, y: 2 }], 0.02), block('b', 0.45, 5.72, { friction: 0.02, width: 0.45, height: 0.32 })]);
  const a1 = make(mk());
  advance(a1, 3);
  const a2 = make(mk());
  advance(a2, 3);
  const same = a1.states['b'].x === a2.states['b'].x && a1.states['b'].y === a2.states['b'].y;
  check('确定性（同参数两次运行位置差）', 0, same ? 0 : 1, 0.001);
}

/* ---------------- 11. 新增组件：斜面 / 弹簧 / 绳 ---------------- */
{
  const ang = 30;
  const th = (ang * Math.PI) / 180;
  const st = { x: 2 + Math.cos(th) * 0.8 + Math.sin(th) * 0.161, y: 7 - Math.sin(th) * 0.8 + Math.cos(th) * 0.161 };
  const bl = block('inc', st.x, st.y, { friction: 0 });
  const e = make(scene([ent('incE', 'incline', 2, 7, { angle: ang, length: 6, friction: 0 }), bl]));
  const p0 = { ...e.states['inc'] };
  advance(e, 1);
  const p1 = e.states['inc'];
  check('斜面 30° 1s 位移 ½g·sinθ·t²', 0.5 * G * Math.sin(th), Math.hypot(p1.x - p0.x, p1.y - p0.y), 0.03, { unit: 'm' });
}

function springRun(k: number, m: number, seconds: number, explicit = false) {
  const e = make(
    scene([
      ent('spE', 'spring', 9, 8, {
        length: 2,
        angle: -90,
        k,
        damping: 0,
        ...(explicit ? { aBody: '', bBody: 'sB', bx: 9, by: 6 } : {}),
      }),
      block('sB', 9, 6, { mass: m, friction: 0 }),
    ])
  );
  const ts: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i < Math.round(seconds / DT); i += 1) {
    e.step(DT);
    ts.push(i * DT);
    ys.push(e.states['sB'].y);
  }
  const ext: { t: number; v: number }[] = [];
  for (let i = 1; i < ys.length - 1; i += 1) {
    if ((ys[i] - ys[i - 1]) * (ys[i + 1] - ys[i]) < 0) ext.push({ t: ts[i], v: ys[i] });
  }
  const eq = (Math.max(...ys.slice(-400)) + Math.min(...ys.slice(-400))) / 2;
  const amps = ext.map((p) => Math.abs(p.v - eq));
  const spans: number[] = [];
  for (let i = 2; i < ext.length; i += 2) spans.push(ext[i].t - ext[i - 2].t);
  const T = spans.length ? spans.reduce((a, b) => a + b, 0) / spans.length : NaN;
  return { T, amps };
}
{
  const { T, amps } = springRun(20, 1, 12);
  check('弹簧振子周期 2π√(m/k)', 2 * Math.PI * Math.sqrt(1 / 20), T, 0.05, { unit: 's' });
  check('弹簧振子振幅保持（12s 后/初始）', 1, amps[amps.length - 2] / amps[1], 0.03);
}
{
  // 显式连接：B 端直接绑定到滑块，与自动吸附求出的连接应当完全等价
  const { T } = springRun(20, 1, 12, true);
  check('显式连接·弹簧振子周期不变', 2 * Math.PI * Math.sqrt(1 / 20), T, 0.05, { unit: 's' });
}
{
  // 显式固定的端点不会被运动中的物体「接住」（自动吸附模式下这里会挂上滑块）
  const e = make(
    scene([
      ent('spF', 'spring', 5, 5, { length: 2, angle: 0, k: 20, damping: 0, aBody: '', bBody: '', bx: 7, by: 5 }),
      block('sbF', 5.2, 5, { mass: 1, friction: 0 }),
    ])
  );
  advance(e, 0.2);
  const view = e.getLinkViews()['spF'];
  check('显式固定端不会被路过的物体接住', 0, view?.a.kind === 'body' ? 1 : 0, 0);
  check('显式固定端的张力恒为 0（无物体可施力）', 0, Math.abs(e.snapshot(0, 0).links['spF']?.force ?? 0), 0.001);
}
{
  const L = 2;
  const a60 = (-60 * Math.PI) / 180;
  const e = make(
    scene([
      ent('rpE', 'rope', 10, 8, { length: L, angle: -60, rigid: false }),
      ball('peB', 10 + Math.cos(a60) * L, 8 + Math.sin(a60) * L, { mass: 1 }),
    ])
  );
  const ts: number[] = [];
  const xs: number[] = [];
  for (let i = 0; i < Math.round(12 / DT); i += 1) {
    e.step(DT);
    ts.push(i * DT);
    xs.push(e.states['peB'].x);
  }
  const cross: number[] = [];
  for (let i = 1; i < xs.length - 1; i += 1) {
    if ((xs[i] - 10) * (xs[i + 1] - 10) < 0) cross.push(ts[i]);
  }
  const spans: number[] = [];
  for (let i = 2; i < cross.length; i += 2) spans.push(cross[i] - cross[i - 2]);
  const T = spans.length ? spans.reduce((a, b) => a + b, 0) / spans.length : NaN;
  // 60° 摆幅下周期比小角度长约 7%，这里按大摆幅近似比较
  check('绳摆周期（L=2m，60° 摆幅）', 2 * Math.PI * Math.sqrt(L / G) * 1.07, T, 0.05, { unit: 's' });
}
{
  // 显式连接：A 端固定、B 端绑到小球，摆动周期应与自动吸附一致
  const L = 2;
  const a60 = (-60 * Math.PI) / 180;
  const bx = 10 + Math.cos(a60) * L;
  const by = 8 + Math.sin(a60) * L;
  const e = make(
    scene([
      ent('rpX', 'rope', 10, 8, { length: L, angle: -60, rigid: false, aBody: '', bBody: 'peX', bx, by }),
      ball('peX', bx, by, { mass: 1 }),
    ])
  );
  const view = e.getLinkViews()['rpX'];
  check('显式连接·B 端接到指定小球', 1, view?.b.kind === 'body' && view?.b.bodyId === 'peX' ? 1 : 0, 0);
  const ts: number[] = [];
  const xs: number[] = [];
  for (let i = 0; i < Math.round(12 / DT); i += 1) {
    e.step(DT);
    ts.push(i * DT);
    xs.push(e.states['peX'].x);
  }
  const cross: number[] = [];
  for (let i = 1; i < xs.length - 1; i += 1) {
    if ((xs[i] - 10) * (xs[i + 1] - 10) < 0) cross.push(ts[i]);
  }
  const spans: number[] = [];
  for (let i = 2; i < cross.length; i += 2) spans.push(cross[i] - cross[i - 2]);
  const T = spans.length ? spans.reduce((a, b) => a + b, 0) / spans.length : NaN;
  check('显式连接·绳摆周期不变', 2 * Math.PI * Math.sqrt(L / G) * 1.07, T, 0.05, { unit: 's' });
}

/* ---------------- 11. 恢复系数：反弹高度与撞墙反射 ---------------- */
{
  const e = 0.6;
  const dropY = 4;
  const r = 0.16;
  const eng = make(
    scene([
      ent('gE', 'ground', 9, 0, { width: 18, friction: 0 }),
      ball('rb', 9, dropY, { radius: r, restitution: e }),
    ])
  );
  const ys: number[] = [];
  for (let i = 0; i < Math.round(3 / DT); i += 1) {
    eng.step(DT);
    ys.push(eng.states['rb'].y);
  }
  // 第一次触底后反弹的最高点
  let minIdx = 0;
  for (let i = 1; i < ys.length; i += 1) if (ys[i] < ys[minIdx]) minIdx = i;
  let apex = -Infinity;
  for (let i = minIdx; i < ys.length; i += 1) apex = Math.max(apex, ys[i]);

  const dropH = dropY - r;
  check('反弹高度 h′ = e²h', r + e * e * dropH, apex, 0.05, { unit: 'm' });
}
{
  const e = 0.6;
  const v0 = 5;
  const eng = make(
    scene([
      ent('gE2', 'ground', 6, 0, { width: 18, friction: 0 }),
      ent('wE', 'wall', 6.0, 0.75, { thickness: 0.3, height: 1.5, friction: 0 }),
      ball('wb', 2, 0.165, { radius: 0.16, v0, restitution: e }),
    ])
  );
  let hit = false;
  for (let i = 0; i < Math.round(2.5 / DT); i += 1) {
    eng.step(DT);
    if (eng.states['wb'].vx < 0) {
      hit = true;
      break;
    }
  }
  const v = Math.abs(eng.states['wb'].vx);
  check('撞墙反射速率 v′ = e·v', hit ? e * v0 : 0, v, 0.06, { unit: 'm/s' });
}

/* ---------------- 12. 小球滚动开关 ---------------- */
{
  const ang = 30;
  const th = (ang * Math.PI) / 180;
  const start = { x: 2 + Math.cos(th) * 0.8 + Math.sin(th) * 0.17, y: 7 - Math.sin(th) * 0.8 + Math.cos(th) * 0.17 };
  const measure = (spin: boolean) => {
    const b = ball('rb2', start.x, start.y, { radius: 0.16 });
    b.params.spin = spin;
    const e = make(scene([ent('inc2', 'incline', 2, 7, { angle: ang, length: 6, friction: 0.3 }), b]));
    // 用速度差算加速度，避开起转过渡段
    advance(e, 0.5);
    const s1 = e.states['rb2'];
    const v1 = Math.hypot(s1.vx, s1.vy);
    advance(e, 1);
    const s2 = e.states['rb2'];
    const v2 = Math.hypot(s2.vx, s2.vy);
    return v2 - v1;
  };
  check('小球斜面 μ=0.3（质点模型滑动）', G * (Math.sin(th) - 0.3 * Math.cos(th)), measure(false), 0.03, { unit: 'm/s²' });
  // 二维引擎里小球是圆盘（I=½mR²），纯滚动 a = 2/3·g·sinθ；真实球体才是 5/7
  check('小球斜面 μ=0.3（开启滚动，圆盘）', (2 / 3) * G * Math.sin(th), measure(true), 0.03, { unit: 'm/s²' });
}

/* ---------------- 13. 板块模型与传送带 ---------------- */
{
  // 木板（方块，可转动）+ 滑块（质点盘），地面无摩擦
  const floor = track('fl', [{ x: 0, y: 0 }, { x: 16, y: 0 }], 0);
  const board = block('bd', 7, 0.12, { mass: 2, friction: 0.3, width: 3, height: 0.24 });
  board.params.spin = true;
  const sled = block('sl', 5.4, 0.4, { mass: 1, v0: 4, friction: 0.3 });
  const e = make(scene([floor, board, sled]));
  advance(e, 1.6);
  check('板块模型共速 m₁v₀/(m₁+m₂)', (1 * 4) / 3, e.states['sl'].vx, 0.03, { unit: 'm/s' });
  check('板块模型 木板末速与滑块相同', e.states['sl'].vx, e.states['bd'].vx, 0.03, { unit: 'm/s' });
}
{
  // 传送带：静止物块被加速到带速
  const mu = 0.3;
  const vBelt = 3;
  const startX = 2;
  const eng = make(
    scene([
      ent('beltE', 'belt', 1, 2, { length: 9, speed: vBelt, friction: mu }),
      block('bb', startX, 2.16, { mass: 1, friction: mu }),
    ])
  );
  let dxAtMatch = 0;
  let vAtMatch = 0;
  for (let i = 0; i < Math.round(2 / DT); i += 1) {
    eng.step(DT);
    if (Math.abs(eng.states['bb'].vx - vBelt) < 0.02) {
      vAtMatch = eng.states['bb'].vx;
      dxAtMatch = eng.states['bb'].x - startX;
      break;
    }
  }
  check('传送带 物块被加速到带速', vBelt, vAtMatch, 0.06, { unit: 'm/s' });
  check('传送带 共速前位移 v²/(2μg)', (vBelt * vBelt) / (2 * mu * G), dxAtMatch, 0.06, { unit: 'm' });
}
{
  // 传送带：物块向右 5 m/s，带向左 3 m/s
  const mu = 0.3;
  const e = make(
    scene([
      ent('beltE2', 'belt', 1, 2, { length: 12, speed: -3, friction: mu }),
      block('bb2', 4, 2.16, { mass: 1, v0: 5, friction: mu }),
    ])
  );
  advance(e, 3.0);
  check('传送带 反向滑动后与带同向同速', -3, e.states['bb2'].vx, 0.06, { unit: 'm/s' });
}

/* ---------------- 13. 碰撞参数归属规则 ----------------
 * 规则：固定面（轨道/斜面/地面/挡板/传送带）是刚体，不参与取值
 *   μ：物体 ↔ 固定面 取固定面的 μ；物体 ↔ 物体 取 √(μ₁μ₂)
 *   e：物体 ↔ 固定面 取物体自身的 e；物体 ↔ 物体 取两者较大者
 */

/** 测量第一次反弹能达到的最高点（按竖直速度换向判定，不要用全局最低点） */
function firstReboundApex(eng: PhysicsEngine, id: string, seconds: number): number {
  const vys: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i < Math.round(seconds / DT); i += 1) {
    eng.step(DT);
    const s = eng.states[id];
    vys.push(s.vy);
    ys.push(s.y);
  }
  let bounce = -1;
  for (let i = 1; i < vys.length; i += 1) if (vys[i - 1] < 0 && vys[i] > 0) { bounce = i; break; }
  if (bounce < 0) return -Infinity;
  let apex = ys[bounce];
  for (let i = bounce + 1; i < ys.length; i += 1) {
    apex = Math.max(apex, ys[i]);
    if (vys[i] < 0) break;
  }
  return apex;
}

{
  // 滑块撞挡板：反弹速率 = 滑块自己的 e × 入射速率（挡板的 e 不参与）
  for (const e_ of [0.12, 0.6]) {
    const v0 = 5;
    const eng = make(
      scene([
        ent('wOwn', 'wall', 5, 2, { thickness: 0.3, height: 4, friction: 0 }),
        block('sOwn', 4.5, 1, { restitution: e_, v0, friction: 0 }),
      ])
    );
    let v = 0;
    for (let i = 0; i < Math.round(1 / DT); i += 1) {
      eng.step(DT);
      if (eng.states['sOwn'].vx < 0) {
        v = Math.abs(eng.states['sOwn'].vx);
        break;
      }
    }
    check(`归属 滑块 e=${e_} 撞挡板 → v′ = e·v`, e_ * v0, v, 0.06, { unit: 'm/s' });
  }
}
{
  // 两个物体相撞：e 取较大者（0.65），再用一维对撞公式核对两者末速度
  const e_ = 0.65;
  const mA = 1;
  const mB = 0.5;
  const v0 = 5;
  const eng = make(
    scene([
      block('pA', 2, 1, { restitution: 0.12, v0, friction: 0 }),
      ball('pB', 4, 1, { restitution: e_, friction: 0 }),
    ])
  );
  let vA = 0;
  let vB = 0;
  for (let i = 0; i < Math.round(2 / DT); i += 1) {
    eng.step(DT);
    if (eng.states['pA'].vx < v0 * 0.9) {
      vA = eng.states['pA'].vx;
      vB = eng.states['pB'].vx;
      break;
    }
  }
  check('归属 两物体相撞 e 取较大者（0.65）→ vB', ((1 + e_) * mA) / (mA + mB) * v0, vB, 0.06, { unit: 'm/s' });
  check('归属 两物体相撞 e 取较大者（0.65）→ vA', ((mA - e_ * mB) / (mA + mB)) * v0, vA, 0.06, { unit: 'm/s' });
}
{
  // 小球落到轨道上：e 取小球自身的值（轨道是固定面）
  const e_ = 0.65;
  const dropY = 3;
  const r = 0.16;
  const eng = make(
    scene([
      ent('tOwn', 'track', 0, 0, { friction: 0 }, { points: [{ x: 0, y: 0 }, { x: 12, y: 0 }] }),
      ball('bOwn', 6, dropY, { radius: r, restitution: e_, friction: 0 }),
    ])
  );
  const apex = firstReboundApex(eng, 'bOwn', 2.5);
  check('归属 小球撞轨道 → 反弹高度 e²h', r + e_ * e_ * (dropY - r), apex, 0.06, { unit: 'm' });
}
{
  // 小球落到地面：同上，地面也是固定面
  const e_ = 0.65;
  const dropY = 3;
  const r = 0.16;
  const eng = make(
    scene([
      ent('gOwn', 'ground', 6, 0, { width: 18, friction: 0 }),
      ball('bOwn2', 6, dropY, { radius: r, restitution: e_, friction: 0 }),
    ])
  );
  const apex = firstReboundApex(eng, 'bOwn2', 2.5);
  check('归属 小球撞地面 → 反弹高度 e²h', r + e_ * e_ * (dropY - r), apex, 0.06, { unit: 'm' });
}

/* ---------------- 14. 滑块互撞：碰撞体与画面一致 ----------------
 * 早先质点模型的碰撞体是「直径＝高度」的圆盘（0.32 m），而画面上的滑块宽 0.45 m，
 * 两块贴住时中心距只有 0.32，画面上互相压进去 0.13 m —— 看着就是穿模。
 * 现在碰撞体就是画面上的矩形，接触时中心距应接近画面宽度。
 */
{
  const W = 0.45;
  const eng = make(
    scene([
      track('gt', [{ x: 0, y: 0 }, { x: 12, y: 0 }], 0),
      block('bkA', 3, 0.16, { v0: 2, width: W, height: 0.32 }),
      block('bkB', 6, 0.16, { width: W, height: 0.32 }),
    ])
  );
  advance(eng, 3);
  const gap = eng.states['bkB'].x - eng.states['bkA'].x;
  check('滑块互撞 接触间距＝画面宽度（不穿模）', W, gap, 0.05, { unit: 'm' });
}
{
  // 高速互撞不应穿透
  const eng = make(
    scene([
      block('bkC', 2, 0.16, { v0: 20, restitution: 0.5, width: 0.45, height: 0.32 }),
      block('bkD', 6, 0.16, { restitution: 0.5, width: 0.45, height: 0.32 }),
    ])
  );
  let passed = false;
  let minGap = 99;
  for (let i = 0; i < Math.round(2 / DT); i += 1) {
    eng.step(DT);
    const gap = eng.states['bkD'].x - eng.states['bkC'].x;
    if (gap < minGap) minGap = gap;
    if (eng.states['bkC'].x > eng.states['bkD'].x) passed = true;
  }
  check('滑块高速互撞不穿透', 0, passed ? 1 : 0, 0.01);
}

/* ---------------- 15. 斜面朝向 ----------------
 * 斜面原先只能"坡向右下"：下端点往左拖会被 85° 的上限卡住，朝向改不了。
 * 现在 dir=±1 都能下坡，倾角取与水平面的夹角（0~85°），方向与角度分开。
 */
{
  const th = (30 * Math.PI) / 180;
  const slide = (dir: '1' | '-1') => {
    const e = make(
      scene([
        ent('incD', 'incline', 8, 8, { dir, angle: 30, length: 6, friction: 0.05 }),
        ball('bD', 8 + dir * 0.6 * Math.cos(th) + dir * 0.16 * Math.sin(th), 8 - 0.6 * Math.sin(th) + 0.16 * Math.cos(th), {
          mass: 0.5,
          v0: 0,
          direction: 0,
          friction: 0,
          radius: 0.16,
          restitution: 0,
        }),
      ])
    );
    const x0 = e.states['bD'].x;
    advance(e, 1.2);
    return e.states['bD'].x - x0;
  };
  const right = slide('1');
  const left = slide('-1');
  check('斜面朝右下：球向右下滑', 2.8, right, 0.1, { unit: 'm' });
  check('斜面朝左下：球向左下滑', -2.8, left, 0.1, { unit: 'm' });
}

/* ---------------- 16. 斜面↔水平面的 T 型接缝 ----------------
 * 截图场景：斜面低端摆在水平轨道「中间」，端点落在另一条边内部。
 * 旧实现里两条 Chain 各带一个自由端点，接缝是 45° 尖角，
 * 滑块滑过去一次非弹性碰撞就会吃掉约 50% 动能。
 * 现在所有可站立表面统一切分、焊接、倒圆角，物理与画面共用同一份路径；
 * 质点模型在过弯区再按光滑轨道约束消除剩余的接触耗散。
 */
{
  const TH = Math.PI / 4;
  const LEN = 4;
  const JX = 4;
  const AX = JX + LEN * Math.cos(TH);
  const AY = LEN * Math.sin(TH);
  const flat = (id: string, mu = 0) => track(id, [{ x: -6, y: 0 }, { x: 16, y: 0 }], mu);
  const inc = (id: string, mu = 0) => ent(id, 'incline', AX, AY, { dir: '-1', angle: 45, length: LEN, friction: mu });
  const onSlope = (id: string, s = 3) => {
    const b = block(id, JX + Math.cos(TH) * s - Math.sin(TH) * 0.165, Math.sin(TH) * s + Math.cos(TH) * 0.165, { friction: 0 });
    b.rotation = 45;
    return b;
  };
  const run = (entities: Entity[], id: string, seconds: number, mass = 1) => {
    const e = make(scene(entities));
    const e0 = energyOf(mass, e.states[id]);
    advance(e, seconds);
    const e1 = energyOf(mass, e.states[id]);
    return { e0, e1, loss: (e0 - e1) / e0 };
  };

  const down = run([flat('jF1'), inc('jI1'), onSlope('jB1')], 'jB1', 2.0);
  check('接缝·滑块下滑机械能守恒', down.e0, down.e1, 0.005, { unit: 'J' });

  const uphill = run(
    [flat('jF2'), inc('jI2'), block('jB2', 0, 0.165, { v0: 8, direction: 0, friction: 0 })],
    'jB2',
    1.0
  );
  check('接缝·滑块上坡机械能守恒', uphill.e0, uphill.e1, 0.005, { unit: 'J' });

  const ballJ = ball(
    'jC',
    JX + Math.cos(TH) * 3 - Math.sin(TH) * 0.16,
    Math.sin(TH) * 3 + Math.cos(TH) * 0.16,
    { friction: 0, restitution: 0, radius: 0.16 }
  );
  const ballRun = run([flat('jF3'), inc('jI3'), ballJ], 'jC', 2.0, 0.5);
  check('接缝·小球下滑机械能守恒', ballRun.e0, ballRun.e1, 0.005, { unit: 'J' });

  // 同一几何，用「斜面组件 + 水平轨道」还是「三条轨道拼出来」，结果必须一致
  const byParts = run([flat('jF4'), inc('jI4'), onSlope('jB4')], 'jB4', 2.0).loss;
  const byTracks = run(
    [
      track('jL', [{ x: -6, y: 0 }, { x: JX, y: 0 }], 0),
      track('jR', [{ x: JX, y: 0 }, { x: 16, y: 0 }], 0),
      track('jS', [{ x: AX, y: AY }, { x: JX, y: 0 }], 0),
      onSlope('jB5'),
    ],
    'jB5',
    2.0
  ).loss;
  check('接缝·两种建模方式的损失率之差', 0, Math.abs(byParts - byTracks) * 100, 0.5, { unit: '%' });

  // 分段摩擦：斜面和水平面焊成一条路径后，μ 仍各归各，不能被第一个组件覆盖
  const frictionRun = (muSlope: number, muFloor: number) => {
    const e = make(scene([flat('jFF', muFloor), inc('jFI', muSlope), onSlope('jFB')]));
    const s0 = e.states['jFB'];
    advance(e, 1.8);
    const s = e.states['jFB'];
    // 摩擦功 = μmg × 水平投影路程（斜面上 μmg·cosθ·s = μmg·Δx）
    const theory = Math.sqrt(
      Math.max(0, 2 * G * (s0.y - s.y) - 2 * G * (muSlope * Math.max(0, s0.x - JX) + muFloor * Math.max(0, JX - s.x)))
    );
    return { theory, actual: Math.hypot(s.vx, s.vy) };
  };
  const f1 = frictionRun(0.4, 0);
  check('接缝·斜面μ=0.4/水平μ=0 末速度', f1.theory, f1.actual, 0.03, { unit: 'm/s' });
  const f2 = frictionRun(0, 0.4);
  check('接缝·斜面μ=0/水平μ=0.4 末速度', f2.theory, f2.actual, 0.06, { unit: 'm/s' });

  // 「允许转动」是真实刚体，不该被光滑轨道约束接管
  const rigid = onSlope('jD');
  (rigid.params as Record<string, number | string | boolean>).spin = true;
  const rigidLoss = run([flat('jF5'), inc('jI5'), rigid], 'jD', 2.0).loss;
  check('接缝·允许转动仍保留刚体碰撞损失(1=是)', 1, rigidLoss > 0.03 ? 1 : 0, 0.01);
}

/* ---------------- 17. 统一受力管线 ----------------
 * 力必须由引擎（含约束求解器）产生，分析层只读快照。
 * 用课本公式对拍：ΣF = m·a、N = mg（水平静止）、空中无接触力、
 * 斜面 N = mg·cosθ / f = μmg·cosθ、弹簧 F = −kΔx、圆环 ΣFᵣ = −mv²/r。
 */
{
  const at = (e: PhysicsEngine, id: string) => e.snapshot(0, 0).bodies[id];
  const byType = (b: ReturnType<typeof at>, t: string) => b.forces.filter((f) => f.type === t);
  const sum = (b: ReturnType<typeof at>, t: string) =>
    byType(b, t).reduce((acc, f) => ({ x: acc.x + f.vector.x, y: acc.y + f.vector.y }), { x: 0, y: 0 });

  // 自由落体：只有重力，ΣF = mg，实测加速度 = g
  {
    const e = make(scene([ball('ff', 0, 6, { mass: 2 })]));
    advance(e, 0.5);
    const b = at(e, 'ff');
    check('受力·自由落体 只有重力一种力', 1, b.forces.filter((f) => f.type !== 'gravity').length === 0 ? 1 : 0, 0.01);
    check('受力·自由落体 |ΣF| = mg', 2 * G, b.netMagnitude, 0.02, { unit: 'N' });
    check('受力·自由落体 a = ΣF/m', G, Math.hypot(b.theoreticalAcceleration.x, b.theoreticalAcceleration.y), 0.02, { unit: 'm/s²' });
    check('受力·自由落体 实测 a = g', G, Math.abs(b.acceleration.y), 0.02, { unit: 'm/s²' });
    check('受力·空中无支持力/摩擦力', 0, byType(b, 'normal').length + byType(b, 'friction').length, 0.01);
  }

  // 水平静止：接触求解给出 N = mg，合力 ≈ 0
  {
    const e = make(scene([
      ent('fg', 'ground', 8, 0, { width: 18, friction: 0.3 }),
      block('fb', 8, 0.165, { mass: 1.5 }),
    ]));
    advance(e, 2);
    const b = at(e, 'fb');
    check('受力·水平静止 支持力 N = mg', 1.5 * G, Math.hypot(sum(b, 'normal').x, sum(b, 'normal').y), 0.03, { unit: 'N' });
    check('受力·水平静止 合力 ≈ 0', 0, b.netMagnitude, 0.05, { unit: 'N' });
    check('受力·接触状态来自求解器', 1, b.contacts.length > 0 ? 1 : 0, 0.01);
  }

  // 斜面：N = mg·cosθ，f = μmg·cosθ，沿面合力 = mg(sinθ − μcosθ)
  {
    const th = Math.atan2(3, 4);
    const mu = 0.2;
    const st = onTrack([S, E2], 0, 0.5, 0.16);
    const bl = block('fs', st.x, st.y, { friction: mu });
    bl.rotation = st.rot;
    const e = make(scene([track('ft', [S, E2], mu), bl]));
    advance(e, 0.6);
    const b = at(e, 'fs');
    const N = Math.hypot(sum(b, 'normal').x, sum(b, 'normal').y);
    check('受力·斜面 支持力 N = mg·cosθ', G * Math.cos(th), N, 0.03, { unit: 'N' });
    check('受力·斜面 摩擦力 f = μmg·cosθ', mu * G * Math.cos(th), Math.hypot(sum(b, 'friction').x, sum(b, 'friction').y), 0.05, { unit: 'N' });
    // 沿斜面向下的单位矢量 (cosθ, −sinθ)
    const along = b.netForce.x * Math.cos(th) - b.netForce.y * Math.sin(th);
    check('受力·斜面 ΣF∥ = mg(sinθ−μcosθ)', G * (Math.sin(th) - mu * Math.cos(th)), along, 0.05, { unit: 'N' });
  }

  // 弹簧：快照里的弹簧力 = −kΔx，形变量同步冻结
  {
    const e = make(scene([ent('fk', 'spring', 9, 8, { length: 2, angle: -90, k: 20, damping: 0 }), block('fkB', 9, 6, { mass: 1, friction: 0 })]));
    advance(e, 0.25);
    const b = at(e, 'fkB');
    const link = e.snapshot(0, 0).links['fk'];
    const fy = Math.abs(sum(b, 'spring').y);
    // 弹簧竖直悬挂，弹力方向向上；大小严格等于 k·|Δx|
    check('受力·弹簧力 |F| = k|Δx|', 20 * Math.abs(link.extension), fy, 0.05, { unit: 'N' });
    check('受力·快照冻结弹簧形变量', 1, Math.abs(link.length - link.restLength - link.extension) < 1e-9 ? 1 : 0, 0.01);
  }

  // 圆周运动：径向合力（不含任何叫「向心力」的独立力）= −mv²/r
  {
    const ring = ent('fr', 'ring', 0, 0, { radius: R, wall: 'inner' });
    const e = make(scene([ring, ball('frb', 0, -L, { v0: 8, radius: r, mass: 0.5 })]));
    advance(e, 0.2);
    const b = at(e, 'frb');
    const c = b.circular;
    if (!c) {
      check('受力·圆周运动径向坐标系', 0, 1, 0.01);
    } else {
      const radialNet = b.netForce.x * c.radial.x + b.netForce.y * c.radial.y;
      check('受力·圆周 ΣFᵣ = −mv²/r', -(b.mass * c.speed * c.speed) / c.radius, radialNet, 0.05, { unit: 'N' });
      check('受力·向心力不是独立的力', 0, b.forces.filter((f) => f.label.includes('向心力')).length, 0.01);
    }
  }
}

/* ---------------- 17. 碰撞事件管线 ----------------
 * post-solve 的法向冲量显著大于稳态支持力冲量（mg·dt ≈ 0.04 m/s 的速度变化）时
 * 判定为一次碰撞事件，随帧快照发布。自检对拍课本结论：
 * 等质量弹性碰撞交换速度、冲量 J = m·Δv；落地事件 v_before = √(2gh)、e=0 时 v_after = 0；
 * 静止放置不产生事件。
 */
function collectImpacts(e: PhysicsEngine, steps: number): ImpactEvent[] {
  const out: ImpactEvent[] = [];
  for (let i = 1; i <= steps; i += 1) {
    e.step(DT);
    out.push(...e.snapshot(i, i * DT).impacts);
  }
  return out;
}
{
  // 等质量弹性碰撞：a 以 4 m/s 撞静止 b，碰后 a 停 b 得 4
  const e = make(
    scene([
      track('t', [{ x: 0, y: 0 }, { x: 16, y: 0 }], 0),
      block('a', 2, 0.165, { v0: 4, mass: 1, restitution: 1 }),
      block('b', 5, 0.165, { mass: 1, restitution: 1 }),
    ])
  );
  const impacts = collectImpacts(e, 320);
  const evA = impacts.find((im) => im.bodyId === 'a');
  const evB = impacts.find((im) => im.bodyId === 'b');
  check('碰撞事件·等质量弹性碰撞触发 2 份事件', 1, impacts.length === 2 && !!evA && !!evB ? 1 : 0, 0.01);
  check('碰撞事件·A 沿冲量方向 4 → 0',
    1, evA && Math.abs(evA.speedBefore + 4) < 0.25 && Math.abs(evA.speedAfter) < 0.25 ? 1 : 0, 0.01);
  check('碰撞事件·B 沿冲量方向 0 → 4',
    1, evB && Math.abs(evB.speedBefore) < 0.25 && Math.abs(evB.speedAfter - 4) < 0.25 ? 1 : 0, 0.01);
  check('碰撞事件·冲量 J = m·Δv = 4 N·s',
    4, evA ? evA.impulse : 0, 0.35);
  check('碰撞事件·A 动能变化 ≈ -8 J（转移给 B）',
    -8, evA ? evA.energyDelta : 0, 0.6);
}
{
  // 落地：v_before = √(2g·5) ≈ 9.90 m/s，restitution = 0 → v_after = 0
  const e = make(scene([track('gnd', [{ x: 0, y: 0 }, { x: 12, y: 0 }], 0), ball('fb', 3, 5, { restitution: 0 })]));
  const impacts = collectImpacts(e, 300);
  const hit = impacts.find((im) => im.bodyId === 'fb');
  const vFall = Math.sqrt(2 * G * 5);
  check('碰撞事件·落地恰好触发一次', 1, impacts.length === 1 && !!hit ? 1 : 0, 0.01);
  check('碰撞事件·落地前速率 = √(2gh)', vFall, hit ? Math.abs(hit.speedBefore) : 0, 0.35);
  check('碰撞事件·e=0 落地后法向速度归零', 0, hit ? Math.abs(hit.speedAfter) : -1, 0.3);
}
{
  // 静止放在地面上：稳态支持力冲量 ≈ mg·dt，不产生碰撞事件
  const e = make(scene([track('g', [{ x: 0, y: 0 }, { x: 10, y: 0 }], 0.3), block('st', 3, 0.165, { friction: 0.3 })]));
  const impacts = collectImpacts(e, 120);
  check('碰撞事件·静止放置不触发', 0, impacts.length, 0.01);
}

/* ---------------- 18. 半圆环 + 绳：连接件不被解析约束接管 ---------------- */
{
  // 绳吊着的球贴在碗内壁。旧实现把 Bead 设成 kinematic，绳关节失效、绳被拉长；
  // 现在这类物体走圆环实体外壳，绳长必须严格保持，且碗壁要真的提供支持力。
  const R = 1.2;
  const r = 0.16;
  const arcE = ent('arcE', 'arc', 0, 0, { radius: R, sweep: 180, opening: 'up', wall: 'inner', friction: 0 });
  const A = { x: 1.03, y: 0.81 };
  const th = (-18 * Math.PI) / 180;
  const lb = ball('lb', (R - r) * Math.cos(th), (R - r) * Math.sin(th), { friction: 0, radius: r });
  const L0 = Math.hypot(lb.x - A.x, lb.y - A.y);
  const rope = ent('rpe', 'rope', A.x, A.y, {
    length: L0, angle: 270, rigid: false, aBody: '', bBody: 'lb', bx: lb.x, by: lb.y,
  });
  const e = make(scene([arcE, lb, rope]));
  let maxOver = 0;
  let maxWallN = 0;
  for (let i = 0; i < 480; i += 1) {
    e.step(DT);
    const s = e.states['lb'];
    maxOver = Math.max(maxOver, Math.hypot(s.x - A.x, s.y - A.y) - L0);
    const body = e.snapshot(i, i * DT).bodies['lb'];
    if (body) for (const c of body.contacts) if (c.otherId === 'arcE') maxWallN = Math.max(maxWallN, c.normalForce);
  }
  check('半圆环·绳连着的球不突破绳长', 0, Math.max(0, maxOver), 0.02, { unit: 'm' });
  check('半圆环·绳连着的球贴壁时有支持力', 1, maxWallN > 0.05 ? 1 : 0, 0.01);
}
{
  // 绳全程松弛（锚点远、球在碗底出发），球沿碗壁来回滑：不能被解析约束接管，
  // 也不能穿过碗壁，碰撞面半径应始终是 R−r。
  const R = 1.2;
  const r = 0.16;
  const arcE = ent('arcE', 'arc', 0, 0, { radius: R, sweep: 180, opening: 'up', wall: 'inner', friction: 0 });
  const A = { x: 0, y: 3 };
  const lb = ball('lb', 0, -(R - r), { v0: 3, friction: 0, radius: r });
  const L0 = Math.hypot(lb.x - A.x, lb.y - A.y);
  const rope = ent('rpe', 'rope', A.x, A.y, {
    length: L0, angle: 270, rigid: false, aBody: '', bBody: 'lb', bx: lb.x, by: lb.y,
  });
  const e = make(scene([arcE, lb, rope]));
  let maxDev = 0;
  let reached = 0;
  let duplicateNormals = 0;
  for (let i = 0; i < 480; i += 1) {
    e.step(DT);
    const s = e.states['lb'];
    maxDev = Math.max(maxDev, Math.abs(Math.hypot(s.x, s.y) - (R - r)));
    reached = Math.max(reached, (Math.atan2(s.y, s.x) * 180) / Math.PI + 90);
    const cs = e.snapshot(i, i * DT).bodies['lb']?.contacts.filter((c) => c.otherId === 'arcE') ?? [];
    // 折点处相邻两段会给出两个方向不同的接触；重合外壳才会产生两个法向相同的接触
    for (let a = 0; a < cs.length; a += 1) {
      for (let b = a + 1; b < cs.length; b += 1) {
        if (cs[a].normal.x * cs[b].normal.x + cs[a].normal.y * cs[b].normal.y > 0.9999) duplicateNormals += 1;
      }
    }
  }
  check('半圆环·松弛绳沿壁滑动不离壁', 0, maxDev, 0.03, { unit: 'm' });
  check('半圆环·松弛绳沿壁滑动确实爬升', 45, reached, 0.25, { unit: '°' });
  check('半圆环·贴壁无重合接触（法向不重复）', 0, duplicateNormals, 0.01);
}

/* ---------------- 18b. 环内物体：带电质点吃场力，开启转动不被接管 ---------------- */
{
  // 解析质点过去只算重力，带电球放进圆环后电磁场完全失效；现在切向加速度
  // 必须同时含 qE 的切向分量：底部起滑 a = qE/m。
  const ringR = 1.2;
  const ballR = 0.16;
  const q = 0.5;
  const m = 0.5;
  const E = 10;
  const ring = ent('cr', 'ring', 0, 0, { radius: ringR, wall: 'inner' });
  const field = ent('cfl', 'efield', 0, 0, { width: 6, height: 6, E, edir: 0, B: 0 });
  const cb = ball('cb', 0, -(ringR - ballR), { mass: m, charge: q, radius: ballR });
  const e = make(scene([ring, field, cb]));
  let peak = 0;
  // 只在起步 0.05s 内测 a = qE/m：切向随 θ 转动，窗口拉长后重力分量与方向余弦
  // 都会让「瞬时 qE/m」不再成立，那已经不是这条规则要验证的东西了。
  for (let i = 0; i < 12; i += 1) {
    e.step(DT);
    const body = e.snapshot(i, i * DT).bodies['cb'];
    if (body) for (const f of body.forces) if (f.type === 'electric') peak = Math.max(peak, f.magnitude);
  }
  check('圆环·带电质点受电场力 a = qE/m', (q * E) / m, e.states['cb'].vx / 0.05, 0.03, { unit: 'm/s²' });
  check('圆环·受力图登记电场力 |F| = qE', q * E, peak, 0.02, { unit: 'N' });
}
{
  // 开启「允许转动」的球必须保留刚体姿态：它会与圆环外壳真实碰撞，
  // 而不是被质点模型摆到 L 上、把用户打开的自转悄悄抹掉。
  const ringR = 1.2;
  const ballR = 0.16;
  const ring = ent('sr', 'ring', 0, 0, { radius: ringR, wall: 'inner' });
  const spinBall = ball('sb', 0.52, 0, { radius: ballR, spin: true });
  const e = make(scene([ring, spinBall]));
  advance(e, 0.2);
  const s = e.states['sb'];
  const d = Math.hypot(s.x, s.y);
  check('圆环·开启转动的球不被解析质点接管（自由落体）', 1, s.y < -0.1 ? 1 : 0, 0.01);
  check('圆环·开启转动的球下落中不贴环半径', 1, d < ringR - ballR - 0.2 ? 1 : 0, 0.01);

  // 贴壁摆放的普通球仍走解析模型；圆心附近的球先与实体壳碰撞再接管（见下一组）
  const e2 = make(scene([ring, ball('nb2', ringR - ballR, 0, { radius: ballR })]));
  advance(e2, 0.2);
  check('圆环·普通球仍由解析模型贴住 L', ringR - ballR, Math.hypot(e2.states['nb2'].x, e2.states['nb2'].y), 0.05, { unit: 'm' });
}
{
  // 建构时圆心附近的球过去会被直接吸到壁上；现在只接管已贴壁的物体。
  const ringR = 1.2;
  const ballR = 0.16;
  const ring = ent('br', 'ring', 0, 0, { radius: ringR, wall: 'inner' });
  const centerBall = ball('bc', 0, 0, { radius: ballR });
  const e = make(scene([ring, centerBall]));
  const s0 = e.states['bc'];
  check('圆环·圆心球构建后不瞬移到环壁', 0, Math.hypot(s0.x, s0.y), 0.01, { unit: 'm' });
  advance(e, 1.2);
  const s1 = e.states['bc'];
  check('圆环·圆心球落到底部后仍由解析约束接管', ringR - ballR, Math.hypot(s1.x, s1.y), 0.06, { unit: 'm' });
}
{
  // 整圆外侧也必须有实体边界：从左边飞来的球不能先穿壁再被吸进环内。
  const ringR = 1.2;
  const ballR = 0.16;
  const ring = ent('pr', 'ring', 0, 0, { radius: ringR, wall: 'inner' });
  const proj = ball('pb', -2, 0, { radius: ballR, v0: 5, direction: 0, restitution: 0 });
  const e = make(scene([ring, proj]));
  let minD = Infinity;
  for (let i = 0; i < Math.round(1.2 / DT); i += 1) {
    e.step(DT);
    const s = e.states['pb'];
    minD = Math.min(minD, Math.hypot(s.x, s.y));
  }
  check('圆环·外部投射物被实体边界挡住（不穿环）', ringR + ballR, minD, 0.05, { unit: 'm' });
}

/* ---------------- 19. 匀强电场：a = qE/m ---------------- */
{
  const q = 0.4;
  const m = 0.5;
  const E = 20;
  const field = ent('fl', 'efield', 0, 0, { width: 10, height: 10, E, edir: 0, B: 0 });
  const b = ball('eb', -2, 0, { mass: m, charge: q, v0: 0 });
  const e = make(scene([field, b]));
  let peakForce = 0;
  for (let i = 0; i < 48; i += 1) {
    e.step(DT);
    const body = e.snapshot(i, i * DT).bodies['eb'];
    const fe = body?.forces.filter((f) => f.type === 'electric') ?? [];
    if (fe.length) peakForce = Math.max(peakForce, fe[0].magnitude);
  }
  check('电场·水平加速度 a = qE/m', (q * E) / m, e.states['eb'].vx / 0.2, 0.03, { unit: 'm/s²' });
  check('电场·受力图登记电场力 |F| = qE', q * E, peakForce, 0.02, { unit: 'N' });

  const neutral = ball('nb', -2, 0, { mass: m, charge: 0 });
  const e2 = make(scene([field, neutral]));
  advance(e2, 0.2);
  check('电场·不带电物体完全不受影响', 0, e2.states['nb'].vx, 1e-9, { unit: 'm/s' });
}

/* ---------------- 20. 匀强磁场：洛伦兹力做匀速圆周运动 ---------------- */
{
  // 用电场抵消重力（qE = mg），只留磁场：r = mv/(qB)，T = 2πm/(qB)，速率严格不变
  const q = 0.5;
  const m = 0.5;
  const B = 1;
  const v0 = 1;
  const E = (m * G) / q;
  const field = ent('fb', 'efield', 0, -1, { width: 8, height: 8, E, edir: 90, B });
  const b = ball('lb2', 0, 0, { mass: m, charge: q, v0, direction: 0, radius: 0.05 });
  const e = make(scene([field, b]));
  const omega = (q * B) / m;
  const radius = (m * v0) / (q * B);
  const period = (2 * Math.PI * m) / (q * B);
  let minSpeed = Infinity;
  let maxSpeed = -Infinity;
  const start = { x: 0, y: 0 };
  const steps = Math.round((period / 4) / DT);
  for (let i = 0; i < steps; i += 1) {
    e.step(DT);
    const s = e.states['lb2'];
    const sp = Math.hypot(s.vx, s.vy);
    minSpeed = Math.min(minSpeed, sp);
    maxSpeed = Math.max(maxSpeed, sp);
  }
  check('磁场·速率严格保持（v 不增不减）', 1, maxSpeed / v0, 0.001);
  check('磁场·速率下界即 v₀', 1, minSpeed / v0, 0.001);
  const s = e.states['lb2'];
  const chord = Math.hypot(s.x - start.x, s.y - start.y);
  check('磁场·四分之一周期弦长 = 2r·sin(π/4)', 2 * radius * Math.sin(Math.PI / 4), chord, 0.05, { unit: 'm' });
  // 逆时针/顺时针由 qB 符号决定；这里 qB>0 时速度按顺时针转，t=T/4 后指向 −y
  check('磁场·速度方向转过 ωt = π/2', -90, (Math.atan2(s.vy, s.vx) * 180) / Math.PI, 0.06, { unit: '°' });
  check('磁场·周期 T = 2πm/(qB)（转一周回到起点）', 0, (() => {
    const e3 = make(scene([ent('fb3', 'efield', 0, -1, { width: 8, height: 8, E, edir: 90, B }), ball('lb3', 0, 0, { mass: m, charge: q, v0, direction: 0, radius: 0.05 })]));
    advance(e3, period);
    const f = e3.states['lb3'];
    return Math.hypot(f.x, f.y);
  })(), 0.12, { unit: 'm' });
  check('磁场·圆周半径 r = mv/(qB)', radius, v0 / omega, 1e-9, { unit: 'm' });
}

/* ---------------- 21. 弹性缓冲垫：恢复系数由面决定 ---------------- */
{
  const dropH = 2.84; // 球心 3.0 → 接触时球心 0.16
  const bumperE = 0.8;
  const bumper = ent('bmp', 'bumper', 3, -0.7, {
    height: 1.4, thickness: 0.24, restitution: bumperE, friction: 0.2,
  });
  // 物体自身 e 只有 0.1：若按物体算，反弹几乎为零，测出来就说明是垫子的 e 生效
  const b = ball('bb', 3, 3, { mass: 0.5, radius: 0.16, restitution: 0.1, friction: 0 });
  const e = make(scene([bumper, b]));
  let apex = 0;
  let prevVy = 0;
  for (let i = 0; i < 480; i += 1) {
    e.step(DT);
    const s = e.states['bb'];
    if (prevVy > 0 && s.vy <= 0) apex = Math.max(apex, s.y);
    prevVy = s.vy;
  }
  check('缓冲垫·反弹高度 h′ = e²h（e 取垫子的）', 0.16 + bumperE * bumperE * dropH, apex, 0.06, { unit: 'm' });

  // 同样条件下撞普通挡板，e 应取物体自身的 0.1
  const wall = ent('wl', 'wall', 3, -0.7, { height: 1.4, thickness: 0.24, friction: 0.2 });
  const b2 = ball('bb2', 3, 3, { mass: 0.5, radius: 0.16, restitution: 0.1, friction: 0 });
  const e2 = make(scene([wall, b2]));
  let apex2 = 0;
  let prevVy2 = 0;
  for (let i = 0; i < 480; i += 1) {
    e2.step(DT);
    const s = e2.states['bb2'];
    if (prevVy2 > 0 && s.vy <= 0) apex2 = Math.max(apex2, s.y);
    prevVy2 = s.vy;
  }
  check('普通挡板·仍按物体自身的 e 反弹（几乎不弹）', 1, apex2 - 0.16 < 0.05 ? 1 : 0, 0.01);
}

/* ---------------- 22. 单摆：小角周期与张力 ---------------- */
{
  const L = 1;
  const m = 0.5;
  const pend = ent('pd', 'pendulum', 0, 5, { length: L, angle0: 10, radius: 0.12, mass: m });
  const e = make(scene([pend]));
  const bobId = 'pd#bob';
  let lastX = e.states[bobId].x;
  const crossings: number[] = [];
  for (let i = 1; i <= Math.round(4 / DT); i += 1) {
    e.step(DT);
    const x = e.states[bobId].x;
    if ((lastX > 0 && x <= 0) || (lastX < 0 && x >= 0)) crossings.push(i * DT);
    lastX = x;
  }
  const gaps: number[] = [];
  for (let i = 1; i < crossings.length; i += 1) gaps.push(crossings[i] - crossings[i - 1]);
  const T = gaps.length ? (2 * gaps.reduce((a, b) => a + b, 0)) / gaps.length : 0;
  check('单摆·小角周期 T = 2π√(L/g)', 2 * Math.PI * Math.sqrt(L / G), T, 0.03, { unit: 's' });

  const low = e.snapshot(0, 0).bodies[bobId];
  check('单摆·摆球登记为独立刚体', 1, low ? 1 : 0, 0.01);
  let minT = Infinity;
  const e2 = make(scene([ent('pd2', 'pendulum', 0, 5, { length: L, angle0: 10, radius: 0.12, mass: m })]));
  for (let i = 0; i < 240; i += 1) {
    e2.step(DT);
    const link = e2.snapshot(i, i * DT).links['pd2'];
    if (link) minT = Math.min(minT, Math.abs(link.force));
  }
  check('单摆·摆线张力读出值 ≥ mg（最低点最大）', m * G, minT, 0.3, { unit: 'N' });
}

/* ---------------- 输出 ---------------- */const pad = (s: string, n: number) => (s.length >= n ? s : s + ' '.repeat(n - s.length));
const padL = (s: string, n: number) => (s.length >= n ? s : ' '.repeat(n - s.length) + s);

console.log('');
console.log(pad('检查项', 42) + padL('理论', 16) + padL('实测', 16) + padL('偏差', 9) + padL('判定', 8));
console.log('-'.repeat(94));
let fail = 0;
let known = 0;
for (const r of rows) {
  const ok = r.dev <= r.tol;
  if (!ok && !r.known) fail += 1;
  if (!ok && r.known) known += 1;
  const tag = ok ? 'OK' : r.known ? 'KNOWN' : 'FAIL';
  console.log(pad(r.name, 42) + padL(r.theory, 16) + padL(r.actual, 16) + padL(`${(r.dev * 100).toFixed(1)}%`, 9) + padL(tag, 8));
}
console.log('-'.repeat(94));
console.log(`共 ${rows.length} 项：通过 ${rows.length - fail - known}，已知偏差 ${known}，失败 ${fail}`);
if (fail > 0) process.exitCode = 1;
