/**
 * 新组件蓝图的几何 / 解析自检（零冲突独立脚本，不改 package.json）。
 *
 * 运行：
 *   npx esbuild scripts/components-check.ts --bundle --platform=node --format=cjs \
 *     --outfile=.audit/components-check.cjs --log-level=error && node .audit/components-check.cjs
 */
import { ENTITY_LABEL } from '../src/params';
import {
  BLUEPRINTS,
  BLUEPRINT_BY_TYPE,
  arcEndpoints,
  arcHeight,
  arcNormalForce,
  arcPoints,
  arcStartAngle,
  beadAccel,
  liftOffSpeed,
  polylineLength,
  speedFromEnergy,
  validateBlueprint,
} from '../src/extra-components';
import type { ArcSpec } from '../src/extra-components';
import { PhysicsEngine } from '../src/physics';
import type { Scene } from '../src/types';

type Row = { name: string; ok: boolean; detail: string };
const rows: Row[] = [];
const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps;
const check = (name: string, ok: boolean, detail = '') => rows.push({ name, ok, detail });

const G = 9.8;
const R = 1.2;
const spec: ArcSpec = { radius: R, sweep: 180, opening: 'up', wall: 'inner', samples: 48 };

/* ---------------- 1. 蓝图结构 ---------------- */
{
  const existing = new Set(Object.keys(ENTITY_LABEL));
  // 阶段 2 完成后，10 个蓝图已全部接入物理引擎
  const integrated = new Set(['arc', 'valley', 'rough', 'parabola', 'stairs', 'bumper', 'pendulum', 'efield', 'wedge', 'pulley']);
  const seen = new Set<string>();
  for (const bp of BLUEPRINTS) {
    check(`蓝图结构完整：${bp.label}`, validateBlueprint(bp).length === 0, validateBlueprint(bp).join('; '));
    check(`类型名 ${bp.type} 接入状态与蓝图一致`, integrated.has(bp.type) === existing.has(bp.type));
    check(`类型名 ${bp.type} 唯一`, !seen.has(bp.type));
    seen.add(bp.type);
    check(`${bp.label} 有集成清单与验收公式`, bp.integration.length >= 2 && bp.acceptance.length >= 2);
  }
  check('蓝图总数 = 10', BLUEPRINTS.length === 10, String(BLUEPRINTS.length));
  check('索引与清单一致', Object.keys(BLUEPRINT_BY_TYPE).length === BLUEPRINTS.length);
  const STRATEGIES = new Set(['static-chain', 'static-box', 'analytic-bead', 'constraint', 'dynamic-body', 'none']);
  check('每个蓝图都声明了已知的物理接入策略', BLUEPRINTS.every((b) => STRATEGIES.has(b.strategy)));
  check('未接入类型只剩 P2 阶段', BLUEPRINTS.filter((b) => !integrated.has(b.type)).every((b) => b.stage === 'P2'));
}

/* ---------------- 2. 半圆环几何 ---------------- */
{
  const pts = arcPoints(3, 5, spec);
  const { a, b } = arcEndpoints(pts);
  check('采样点数 = samples + 1', pts.length === spec.samples + 1, String(pts.length));
  check('碗形半圆左端点 (cx−R, cy)', near(a.x, 3 - R) && near(a.y, 5), `${a.x.toFixed(3)},${a.y.toFixed(3)}`);
  check('碗形半圆右端点 (cx+R, cy)', near(b.x, 3 + R) && near(b.y, 5), `${b.x.toFixed(3)},${b.y.toFixed(3)}`);
  const lowest = Math.min(...pts.map((p) => p.y));
  check('最低点 y = cy − R', near(lowest, 5 - R, 1e-6), lowest.toFixed(4));

  const L = polylineLength(pts);
  check('半圆折线长 → πR（48 段误差 <0.1%）', Math.abs(L / (Math.PI * R) - 1) < 0.001, `${L.toFixed(5)} / ${(Math.PI * R).toFixed(5)}`);

  const chords: number[] = [];
  for (let i = 1; i < pts.length; i += 1) chords.push(Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  check('相邻弦长相等（碰撞面均匀）', Math.max(...chords) - Math.min(...chords) < 1e-9);

  const bridge = arcPoints(0, 0, { ...spec, opening: 'down' });
  check('拱桥半圆最高点 y = +R', near(Math.max(...bridge.map((p) => p.y)), R, 1e-6));
  check('开口方向与起始极角一致',
    near(arcStartAngle('up'), Math.PI) && near(arcStartAngle('down'), 0) &&
    near(arcStartAngle('left'), -Math.PI / 2) && near(arcStartAngle('right'), Math.PI / 2));

  const quarter = arcPoints(0, 0, { ...spec, sweep: 90 });
  check('90° 圆弧长度 → (π/2)R', Math.abs(polylineLength(quarter) / ((Math.PI / 2) * R) - 1) < 0.001);
}

/* ---------------- 3. 半圆环解析（课本结论） ---------------- */
{
  // 碗：从边缘 φ₀=π/2 静止释放，滑到最低点 φ=0
  const h0 = arcHeight(R, Math.PI / 2, 'inner');
  const h1 = arcHeight(R, 0, 'inner');
  check('碗边缘高度 = R，最低点 = 0', near(h0, R) && near(h1, 0));
  const v = speedFromEnergy(0, h0, h1, G);
  check('最低点速率 v = √(2gR)', near(v, Math.sqrt(2 * G * R)), v.toFixed(5));
  const N = arcNormalForce(1, v, R, 0, 'inner', G);
  check('最低点支持力 N = 3mg', near(N, 3 * G), N.toFixed(4));
  check('静止放在碗边缘时 N = 0', near(arcNormalForce(1, 0, R, Math.PI / 2, 'inner', G), 0, 1e-9));

  // 拱桥：顶点 φ=0
  check('拱桥顶点静止时 N = mg', near(arcNormalForce(1, 0, R, 0, 'outer', G), G));
  const vc = liftOffSpeed(R, G);
  check('脱离临界速率 √(gR)', near(vc, Math.sqrt(G * R)));
  check('临界速率处 N = 0', near(arcNormalForce(1, vc, R, 0, 'outer', G), 0, 1e-9));
  check('超过临界速率 N < 0（应脱离）', arcNormalForce(1, vc * 1.5, R, 0, 'outer', G) < 0);
  check('低于临界速率 N > 0（应贴住）', arcNormalForce(1, vc * 0.5, R, 0, 'outer', G) > 0);

  check('碗底切向加速度为 0（平衡位置）', near(beadAccel(-Math.PI / 2, 2, G), 0, 1e-9));
  check('解析加速度公式与 Bead 一致', near(beadAccel(Math.PI, 2, G), G / 2));
}

/* ---------------- 4. 其余蓝图的几何契约 ---------------- */
{
  const by = BLUEPRINT_BY_TYPE;

  const valley = by.valley.geometry(by.valley.defaults, 0, 4);
  check('V 形谷三点、左右等高', valley.length === 3 && near(valley[0].y, valley[2].y));
  check('V 形谷谷底深度 = depth', near(valley[0].y - valley[1].y, Number(by.valley.defaults.depth)));

  const rough = by.rough.geometry(by.rough.defaults, 1, 2);
  check('粗糙段长度正确', near(rough[1].x - rough[0].x, Number(by.rough.defaults.length)));

  const a = Number(by.parabola.defaults.curvature);
  const par = by.parabola.geometry(by.parabola.defaults, 0, 5);
  const u = par[10].x - 3; // span=6，中心 x=3
  check('抛物线点满足 y = y₀ − a·u²', near(par[10].y, 5 - a * u * u, 1e-9), `${par[10].y.toFixed(4)}`);

  const stairs = by.stairs.geometry(by.stairs.defaults, 0, 0);
  const top = Math.max(...stairs.map((p) => p.y));
  check('台阶总升高 = steps·rise', near(top, Number(by.stairs.defaults.steps) * Number(by.stairs.defaults.rise)));

  const pend = by.pendulum.geometry(by.pendulum.defaults, 2, 8);
  check('单摆摆长正确', near(Math.hypot(pend[1].x - pend[0].x, pend[1].y - pend[0].y), Number(by.pendulum.defaults.length)));

  const wedge = by.wedge.geometry(by.wedge.defaults, 0, 0);
  check('斜劈轮廓闭合', wedge.length >= 3 && near(wedge[0].x, wedge[wedge.length - 1].x) && near(wedge[0].y, wedge[wedge.length - 1].y));

  const pulley = by.pulley.geometry(by.pulley.defaults, 0, 0);
  check('滑轮采样点都在半径上', pulley.every((p) => near(Math.hypot(p.x, p.y), Number(by.pulley.defaults.radius), 1e-9)));

  const bump = by.bumper.geometry(by.bumper.defaults, 2, 3);
  const bw = Math.max(...bump.map((p) => p.x)) - Math.min(...bump.map((p) => p.x));
  const bh = Math.max(...bump.map((p) => p.y)) - Math.min(...bump.map((p) => p.y));
  check('缓冲垫尺寸 = 厚×高', near(bw, Number(by.bumper.defaults.thickness)) && near(bh, Number(by.bumper.defaults.height)));

  const field = by.efield.geometry(by.efield.defaults, 1, 2);
  const fw = Math.max(...field.map((p) => p.x)) - Math.min(...field.map((p) => p.x));
  check('电磁场区域尺寸 = 宽×高', near(fw, Number(by.efield.defaults.width)) && field.length === 4);
}

/* ---------------- 5. 引擎级：半圆环解析约束确实接入 ---------------- */
{
  const R = 1.2;
  const r = 0.16;
  const L = R - r;
  const cx = 6;
  const cy = 6.5;
  const sc: Scene = {
    schemaVersion: '1.0',
    meta: { name: 'arc-runtime' },
    world: { gravity: G, fixedStep: 1 / 240 },
    entities: [
      {
        id: 'arcE', type: 'arc', name: '半圆环', x: cx, y: cy, rotation: 0,
        params: { radius: R, sweep: 180, opening: 'up', wall: 'inner', friction: 0 },
        style: { fill: 'none', stroke: '#5F5E5A' },
      },
      {
        id: 'bE', type: 'ball', name: '小球', x: cx - L, y: cy, rotation: 0,
        params: { mass: 0.5, v0: 0, direction: 0, spin: false, friction: 0, radius: r, restitution: 0 },
        style: { fill: '#E1F5EE', stroke: '#1D9E75' },
      },
    ],
  };
  const e = new PhysicsEngine();
  e.build(sc, true);
  const dt = 1 / 240;
  let maxDeviation = 0;
  let maxEnergyDrift = 0;
  const E0 = G * cy;
  for (let i = 0; i < 96; i += 1) {
    e.step(dt);
    const s = e.states['bE'];
    if (!s) continue;
    maxDeviation = Math.max(maxDeviation, Math.abs(Math.hypot(s.x - cx, s.y - cy) - L));
    const E = 0.5 * (s.vx * s.vx + s.vy * s.vy) + G * s.y;
    maxEnergyDrift = Math.max(maxEnergyDrift, Math.abs(E - E0));
  }
  check('半圆环接入引擎：球心始终在 R−r 圆弧上', maxDeviation < 0.02, maxDeviation.toFixed(5));
  check('半圆环接入引擎：0.4 s 机械能守恒', maxEnergyDrift < 0.02, maxEnergyDrift.toFixed(5));
  const s = e.states['bE'];
  const speedAtBottom = Math.hypot(s.vx, s.vy);
  check('半圆环接入引擎：小球确实下滑并获得速度', speedAtBottom > 0.5, speedAtBottom.toFixed(3));
}

/* ---------------- 输出 ---------------- */
const fail = rows.filter((r) => !r.ok);
for (const r of rows) console.log(`${r.ok ? 'OK  ' : 'FAIL'}  ${r.name}${r.detail ? `  [${r.detail}]` : ''}`);
console.log('-'.repeat(78));
console.log(`组件蓝图自检：${rows.length} 项，通过 ${rows.length - fail.length}，失败 ${fail.length}`);
if (fail.length) throw new Error(`组件蓝图自检失败 ${fail.length} 项`);
