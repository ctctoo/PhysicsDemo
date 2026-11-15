/**
 * 报告生成的纯函数层：不碰 DOM、不导入 store，可在 Node 侧自检。
 * exporters.ts 只负责取数、下载与浏览器 API。
 */
import { FORCE_META, vlen } from './physics-state';
import type { AppliedForce, PhysicsBody, PhysicsSnapshot } from './physics-state';
import { ENTITY_LABEL } from './params';
import type { Entity } from './types';

export function safeFileName(name: string): string {
  const cleaned = (name || 'PhysicsDemo').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim();
  return cleaned.slice(0, 80) || 'PhysicsDemo';
}

/** 曲线 CSV 文本：带 BOM 由调用方添加，这里只负责数据行 */
export function csvText(
  ts: readonly number[],
  vs: readonly number[],
  label: string,
  unit: string
): string {
  const rows = [`t (s),${label} (${unit})`];
  const n = Math.min(ts.length, vs.length);
  for (let i = 0; i < n; i += 1) {
    if (!Number.isFinite(ts[i]) || !Number.isFinite(vs[i])) continue;
    rows.push(`${ts[i].toFixed(6)},${vs[i].toPrecision(8)}`);
  }
  return `${rows.join('\r\n')}\r\n`;
}

export interface Series {
  label: string;
  unit: string;
  color: string;
  ts: number[];
  vs: number[];
}

export interface ReportInput {
  title: string;
  generatedAt: string;
  experiment: string;
  gravity: number;
  fixedStep: number;
  time: number;
  entities: readonly Entity[];
  frame: PhysicsSnapshot | null;
  body: PhysicsBody | null;
  series: Series[];
  snapshotPng: string | null;
}

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmt(v: number | null | undefined, digits = 3): string {
  return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : '—';
}

/** 内联 SVG 折线：报告是单文件 HTML，不引用任何外部资源 */
function sparkline(s: Series): string {
  const w = 620;
  const h = 110;
  const pad = { l: 48, r: 12, t: 10, b: 20 };
  if (s.ts.length < 2) return `<p class="empty">${esc(s.label)}：尚未录制到数据</p>`;
  let vMin = Math.min(...s.vs);
  let vMax = Math.max(...s.vs);
  if (vMax - vMin < 1e-9) {
    vMin -= 1;
    vMax += 1;
  }
  const tMin = s.ts[0];
  const tSpan = Math.max(1e-9, s.ts[s.ts.length - 1] - tMin);
  const X = (t: number) => pad.l + ((t - tMin) / tSpan) * (w - pad.l - pad.r);
  const Y = (v: number) => pad.t + ((vMax - v) / (vMax - vMin)) * (h - pad.t - pad.b);
  const stride = Math.max(1, Math.ceil(s.ts.length / 600));
  const pts: string[] = [];
  for (let i = 0; i < s.ts.length; i += stride) pts.push(`${fmt(X(s.ts[i]), 1)},${fmt(Y(s.vs[i]), 1)}`);
  const last = s.ts.length - 1;
  pts.push(`${fmt(X(s.ts[last]), 1)},${fmt(Y(s.vs[last]), 1)}`);
  return `<div class="chart">
    <div class="chart-title">${esc(s.label)} <span>(${esc(s.unit)})</span></div>
    <svg viewBox="0 0 ${w} ${h}" width="100%" role="img" aria-label="${esc(s.label)} 随时间变化曲线">
      <rect x="${pad.l}" y="${pad.t}" width="${w - pad.l - pad.r}" height="${h - pad.t - pad.b}" fill="#FCFBF8" stroke="#E5E2D9"/>
      <polyline points="${pts.join(' ')}" fill="none" stroke="${s.color}" stroke-width="1.8" stroke-linejoin="round"/>
      <text x="4" y="${pad.t + 10}" font-size="11" fill="#5F5E5A">${fmt(vMax, 2)}</text>
      <text x="4" y="${h - pad.b}" font-size="11" fill="#5F5E5A">${fmt(vMin, 2)}</text>
      <text x="${pad.l}" y="${h - 4}" font-size="11" fill="#5F5E5A">${fmt(tMin, 2)} s</text>
      <text x="${w - pad.r}" y="${h - 4}" font-size="11" text-anchor="end" fill="#5F5E5A">${fmt(s.ts[last], 2)} s</text>
    </svg>
  </div>`;
}

function entityRows(entities: readonly Entity[]): string {
  if (!entities.length) return '<tr><td colspan="4" class="empty">场景为空</td></tr>';
  return entities
    .map((e) => {
      const params = Object.entries(e.params)
        .filter(([, v]) => typeof v === 'number')
        .slice(0, 5)
        .map(([k, v]) => `${esc(k)}=${fmt(v as number, 2)}`)
        .join('，');
      return `<tr><td>${esc(e.name)}</td><td>${esc(ENTITY_LABEL[e.type] ?? e.type)}</td>
        <td>(${fmt(e.x, 2)}, ${fmt(e.y, 2)})</td><td>${params || '—'}</td></tr>`;
    })
    .join('');
}

function forceRows(forces: readonly AppliedForce[]): string {
  if (!forces.length) return '<tr><td colspan="6" class="empty">当前时刻该物体没有受力记录</td></tr>';
  return forces
    .map(
      (f) => `<tr>
        <td>${esc(FORCE_META[f.type]?.label ?? f.label)}</td>
        <td>${esc(f.symbol)}</td>
        <td>${fmt(f.magnitude, 3)}</td>
        <td>${fmt(f.angle === null ? null : f.angle, 1)}${f.angle === null ? '' : '°'}</td>
        <td>(${fmt(f.vector.x, 3)}, ${fmt(f.vector.y, 3)})</td>
        <td>${esc(f.sourceLabel ?? '—')}</td>
      </tr>`
    )
    .join('');
}

/** 生成自包含 HTML：可离线打开、可直接打印为 PDF */
export function buildReportHtml(d: ReportInput): string {
  const body = d.body;
  const forces = body?.forces ?? [];
  const net = body?.netForce ?? null;
  const energy = body
    ? 0.5 * body.mass * vlen(body.velocity) ** 2 + body.mass * d.gravity * body.position.y
    : null;
  const chartHtml = d.series.length ? d.series.map(sparkline).join('') : '<p class="empty">选中物体后可记录曲线</p>';
  const png = d.snapshotPng
    ? `<figure class="stage"><img src="${d.snapshotPng}" alt="实验画布截图"/><figcaption>导出时刻的画布（含受力矢量与轨迹）</figcaption></figure>`
    : '<p class="empty">画布截图不可用</p>';

  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"/>
<title>${esc(d.title)}</title>
<style>
  body{font-family:-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;color:#2C2C2A;background:#fff;margin:0;padding:32px;line-height:1.6}
  .wrap{max-width:900px;margin:0 auto}
  h1{font-size:24px;font-weight:500;margin:0 0 4px}
  h2{font-size:16px;font-weight:500;margin:32px 0 10px;padding-bottom:6px;border-bottom:1px solid #E5E2D9}
  .sub{color:#5F5E5A;font-size:13px;margin-bottom:24px}
  table{width:100%;border-collapse:collapse;font-size:13px;margin:8px 0 16px}
  th,td{text-align:left;padding:6px 8px;border-bottom:1px solid #ECEAE3}
  th{color:#5F5E5A;font-weight:500;background:#FAF9F5}
  .kv{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin:12px 0}
  .kv div{background:#F7F6F2;padding:10px 12px;border-radius:8px}
  .kv span{display:block;color:#5F5E5A;font-size:12px}
  .kv strong{font-size:17px;font-weight:500}
  .chart{margin:14px 0 22px}
  .chart-title{font-size:13px;margin-bottom:4px}.chart-title span{color:#5F5E5A}
  .stage img{max-width:100%;border:1px solid #E5E2D9;border-radius:8px}
  figcaption{font-size:12px;color:#5F5E5A;margin-top:6px}
  .empty{color:#8A877F;font-size:13px}
  footer{margin-top:36px;padding-top:12px;border-top:1px solid #E5E2D9;color:#8A877F;font-size:12px}
  @media print{body{padding:0}.wrap{max-width:none}h2{break-after:avoid}.chart,figure,table{break-inside:avoid}}
</style></head><body><div class="wrap">
<h1>${esc(d.title)}</h1>
<div class="sub">实验「${esc(d.experiment)}」 · 生成于 ${esc(d.generatedAt)} · 数据取自同一帧物理快照</div>

<h2>1 · 实验设置</h2>
<div class="kv">
  <div><span>仿真时刻</span><strong>${fmt(d.time, 3)} s</strong></div>
  <div><span>重力加速度</span><strong>${fmt(d.gravity, 2)} m/s²</strong></div>
  <div><span>固定步长</span><strong>1/${Math.round(1 / (d.fixedStep || 1 / 240))} s</strong></div>
</div>
<table><thead><tr><th>对象</th><th>类型</th><th>位置 (m)</th><th>主要参数</th></tr></thead>
<tbody>${entityRows(d.entities)}</tbody></table>

<h2>2 · ${body ? esc(body.name) + ' 的运动状态' : '运动状态'}</h2>
${body ? `<div class="kv">
  <div><span>质量</span><strong>${fmt(body.mass, 3)} kg</strong></div>
  <div><span>位置</span><strong>(${fmt(body.position.x, 2)}, ${fmt(body.position.y, 2)}) m</strong></div>
  <div><span>速度</span><strong>(${fmt(body.velocity.x, 2)}, ${fmt(body.velocity.y, 2)}) m/s</strong></div>
  <div><span>加速度</span><strong>(${fmt(body.acceleration.x, 2)}, ${fmt(body.acceleration.y, 2)}) m/s²</strong></div>
  <div><span>合力</span><strong>${fmt(body.netMagnitude, 3)} N</strong></div>
  <div><span>机械能</span><strong>${fmt(energy, 3)} J</strong></div>
</div>
<p class="sub">合力矢量 ${net ? `(${fmt(net.x, 3)}, ${fmt(net.y, 3)}) N` : '—'}；a = ΣF/m 与画出的受力箭头来自同一份快照。</p>` : '<p class="empty">未选中物体。选中滑块或小球后重新导出即可包含瞬时运动状态与受力列表。</p>'}

<h2>3 · 受力分析</h2>
<table><thead><tr><th>力</th><th>符号</th><th>大小 (N)</th><th>方向</th><th>分量 (N)</th><th>来源</th></tr></thead>
<tbody>${forceRows(forces)}</tbody></table>

<h2>4 · 过程曲线</h2>
${chartHtml}

<h2>5 · 画布快照</h2>
${png}

<footer>PhysicsDemo · 报告中的受力、运动量与曲线均由物理引擎快照产生，未做插值或重算。可用浏览器「打印 → 另存为 PDF」归档。</footer>
</div></body></html>`;
}
