/**
 * 坐标系转换服务自检（独立于物理自检，不改动 package.json）。
 *
 * 运行：
 *   npx esbuild scripts/coordinate-check.ts --bundle --platform=node --format=cjs \
 *     --outfile=.audit/coordinate-check.cjs --log-level=error && node .audit/coordinate-check.cjs
 */
import {
  basis,
  createCoordinateSystem,
  decomposeVector,
  degrees,
  formatTick,
  fromMeters,
  gravityComponents,
  handles,
  localToWorld,
  localVectorToWorld,
  normalizeRotation,
  radians,
  resolveOrigin,
  resolveRotation,
  snapAngle,
  tickMarks,
  toMeters,
  worldToLocal,
  worldVectorToLocal,
} from '../src/coordinates';
import type { Vec2Model } from '../src/types';

type Row = { name: string; ok: boolean; detail: string };
const rows: Row[] = [];
const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps;
const pNear = (a: Vec2Model, b: Vec2Model, eps = 1e-9) => near(a.x, b.x, eps) && near(a.y, b.y, eps);
function check(name: string, ok: boolean, detail = '') {
  rows.push({ name, ok, detail });
}

const cs = createCoordinateSystem('cs1', { x: 2, y: 3 }, radians(30));

/* 1. 双向转换是互逆的 */
{
  const p = { x: 5.3, y: -1.7 };
  check('点：worldToLocal(localToWorld(p)) = p', pNear(worldToLocal(localToWorld(p, cs), cs), p));
  check('点：localToWorld(worldToLocal(p, cs)) = p', pNear(localToWorld(worldToLocal(p, cs), cs), p));

  const v = { x: -3.2, y: 4.4 };
  check('矢量：local(world(v)) = v', pNear(localVectorToWorld(worldVectorToLocal(v, cs), cs), v));
}

/* 2. 矢量不减原点、点要减原点 */
{
  const moved = { ...cs, origin: { x: 100, y: -50 } };
  const v = { x: 3, y: 4 };
  check('矢量转换与原点无关', pNear(worldVectorToLocal(v, cs), worldVectorToLocal(v, moved)));
  const p = { x: 7, y: 9 };
  const a = worldToLocal(p, cs);
  const b = worldToLocal(p, moved);
  const c = Math.cos(cs.rotation);
  const s = Math.sin(cs.rotation);
  check('点转换随原点平移（Δx=-98, Δy=+53）',
    near(b.x - a.x, -98 * c + 53 * s) && near(b.y - a.y, 98 * s + 53 * c));
}

/* 3. 基向量正交归一，Y 轴是 X 轴逆时针 90° */
{
  const { ex, ey } = basis(cs);
  check('|ex| = |ey| = 1', near(Math.hypot(ex.x, ex.y), 1) && near(Math.hypot(ey.x, ey.y), 1));
  check('ex · ey = 0', near(ex.x * ey.x + ex.y * ey.y, 0));
  check('ey = rotate90(ex)', pNear(ey, { x: -ex.y, y: ex.x }));
  check('世界矢量 (1,0) 在 30° 系下为 (cos30, -sin30)',
    pNear(worldVectorToLocal({ x: 1, y: 0 }, cs), { x: Math.cos(radians(30)), y: -Math.sin(radians(30)) }));
}

/* 4. 斜面坐标系：X 沿斜面向下，重力分解为 g·sinα 与 -g·cosα */
{
  const alpha = radians(30);
  const slope = createCoordinateSystem('slope', { x: 1, y: 5 }, -alpha, { type: 'rotated' });
  const g = gravityComponents(slope, 9.8);
  check('斜面 Gx/m = g·sin30° = 4.900', near(g.x, 9.8 * Math.sin(alpha), 1e-9), g.x.toFixed(4));
  check('斜面 Gy/m = -g·cos30° = -8.487', near(g.y, -9.8 * Math.cos(alpha), 1e-9), g.y.toFixed(4));
  check('分解前后模长不变 |g\'| = g', near(Math.hypot(g.x, g.y), 9.8, 1e-9));

  const d = decomposeVector({ x: 0, y: -9.8 }, slope);
  check('decomposeVector 与 gravityComponents 一致', near(d.x, g.x) && near(d.y, g.y));
  check('decomposeVector 的 magnitude = 9.8', near(d.magnitude, 9.8));
  // 反变换回世界系应还原重力
  check('局部分量还原回世界矢量', pNear(localVectorToWorld(g, slope), { x: 0, y: -9.8 }, 1e-9));
}

/* 5. 单位：内部永远用米，unit 只影响标签 */
{
  check('toMeters(25, cm) = 0.25', near(toMeters(25, 'cm'), 0.25));
  check('fromMeters(0.25, cm) = 25', near(fromMeters(0.25, 'cm'), 25));
  check('toMeters(500, mm) = 0.5', near(toMeters(500, 'mm'), 0.5));
  check('刻度标签 0.5 m → 50 cm', formatTick(0.5, 'cm') === '50');
  check('刻度标签 1 m → 1000 mm', formatTick(1, 'mm') === '1000');
}

/* 6. 角度工具 */
{
  check('normalizeRotation(370°) = 10°', near(degrees(normalizeRotation(radians(370))), 10, 1e-9));
  check('normalizeRotation(-190°) = 170°', near(degrees(normalizeRotation(radians(-190))), 170, 1e-9));
  check('snapAngle(17°, 15°) = 15°', near(degrees(snapAngle(radians(17), 15)), 15, 1e-9));
  check('snapAngle(23°, 15°) = 30°', near(degrees(snapAngle(radians(23), 15)), 30, 1e-9));
}

/* 7. 手柄与刻度（纯世界坐标，不含屏幕像素） */
{
  const h = handles(cs);
  check('X 轴端手柄距原点 = axisLength', near(Math.hypot(h.xEnd.x - cs.origin.x, h.xEnd.y - cs.origin.y), cs.display.axisLength));
  check('Y 轴端手柄距原点 = axisLength', near(Math.hypot(h.yEnd.x - cs.origin.x, h.yEnd.y - cs.origin.y), cs.display.axisLength));
  check('X/Y 轴端互相垂直', near(
    (h.xEnd.x - cs.origin.x) * (h.yEnd.x - cs.origin.x) + (h.xEnd.y - cs.origin.y) * (h.yEnd.y - cs.origin.y), 0, 1e-9));
  check('旋转手柄不与轴端重合', !pNear(h.rotate, h.xEnd) && !pNear(h.rotate, h.yEnd));

  const marks = tickMarks({ ...cs, display: { ...cs.display, axisLength: 2 }, scale: { tickInterval: 0.5, unit: 'm' } });
  check('刻度数量（2m / 0.5m，两轴正负）= 16', marks.length === 16, String(marks.length));
  check('刻度含 ±2 m', marks.some((m) => m.axis === 'x' && m.value === 2) && marks.some((m) => m.axis === 'y' && m.value === -2));
  check('刻度点是局部坐标，转成世界后第一格正确',
    pNear(localToWorld({ x: 0.5, y: 0 }, cs), { x: cs.origin.x + 0.5 * Math.cos(cs.rotation), y: cs.origin.y + 0.5 * Math.sin(cs.rotation) }));
}

/* 8. 默认/类型与 attached 预留 */
{
  const g0 = createCoordinateSystem('g0', { x: 0, y: 0 }, 0);
  check('旋转 0 自动判定为 global', g0.type === 'global');
  const r0 = createCoordinateSystem('r0', { x: 0, y: 0 }, radians(30));
  check('旋转 30° 自动判定为 rotated', r0.type === 'rotated');
  check('默认显示设置完整', g0.display.showTicks && g0.display.showLabels && g0.display.visible);

  const attached = createCoordinateSystem('a0', { x: 1, y: 1 }, 0, { type: 'attached', attachedBodyId: 'b1' });
  check('attached 原点可跟随物体', pNear(resolveOrigin(attached, { x: 7, y: 9 }), { x: 7, y: 9 }));
  check('非 attached 原点不被物体位置影响', pNear(resolveOrigin(cs, { x: 7, y: 9 }), cs.origin));
  check('attached 径向可决定 X 轴方向', near(degrees(resolveRotation(attached, { x: 0, y: 1 })), 90, 1e-9));
  check('未给径向时沿用保存的 rotation', near(resolveRotation(cs), cs.rotation));
}

/* ---------------- 输出 ---------------- */
const fail = rows.filter((r) => !r.ok);
for (const r of rows) console.log(`${r.ok ? 'OK  ' : 'FAIL'}  ${r.name}${r.detail ? `  [${r.detail}]` : ''}`);
console.log('-'.repeat(72));
console.log(`坐标系自检：${rows.length} 项，通过 ${rows.length - fail.length}，失败 ${fail.length}`);
// 用抛错而非 process.exitCode：脚本不需要 @types/node 也能类型检查通过
if (fail.length) throw new Error(`坐标系自检失败 ${fail.length} 项`);
