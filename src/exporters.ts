/**
 * 教学交付导出：实验报告、曲线数据、画布截图。
 *
 * 数据一律取自当前活动帧 `state.frame` 与录制快照，和画布 / 受力面板同源；
 * 纯函数（HTML / CSV 生成）在 report-core.ts，便于 Node 侧自检。
 */
import { vlen } from './physics-state';
import type { PhysicsBody } from './physics-state';
import { buildReportHtml, csvText, safeFileName } from './report-core';
import type { Series } from './report-core';
import { recordedFrames, selectedBody, state } from './store';

export { safeFileName };

/* ---------------- 通用下载 ---------------- */

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  // 立刻 revoke 在部分浏览器会截断下载，延后一个宏任务
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadText(text: string, filename: string, mime = 'text/plain;charset=utf-8'): void {
  downloadBlob(new Blob([text], { type: mime }), filename);
}

/* ---------------- 曲线 CSV ---------------- */

/** 带 UTF-8 BOM，Windows Excel 直接打开不乱码 */
export function exportSeriesCsv(
  ts: readonly number[],
  vs: readonly number[],
  label: string,
  unit: string,
  filename: string
): void {
  downloadText(`\uFEFF${csvText(ts, vs, label, unit)}`, filename, 'text/csv;charset=utf-8');
}

/* ---------------- 画布截图 ---------------- */

export function stageCanvas(): HTMLCanvasElement | null {
  return document.querySelector<HTMLCanvasElement>('canvas[data-stage="main"]');
}

export function exportStagePng(filename: string): void {
  const canvas = stageCanvas();
  if (!canvas) {
    state.status = '画布尚未就绪，无法导出截图';
    return;
  }
  canvas.toBlob((blob) => {
    if (!blob) {
      state.status = '截图导出失败';
      return;
    }
    downloadBlob(blob, filename);
    state.status = '已导出画布截图';
  }, 'image/png');
}

/* ---------------- 实验报告 ---------------- */

/** 与 ChartPanel 的 5 个量完全一致，避免两处口径漂移 */
function collectSeries(id: string): Series[] {
  const defs: { label: string; unit: string; color: string; get: (b: PhysicsBody, g: number) => number }[] = [
    { label: '速率 v', unit: 'm/s', color: '#185FA5', get: (b) => vlen(b.velocity) },
    { label: '位置 x', unit: 'm', color: '#0F6E56', get: (b) => b.position.x },
    { label: '位置 y', unit: 'm', color: '#B45309', get: (b) => b.position.y },
    { label: '加速度 |a|', unit: 'm/s²', color: '#7C3AED', get: (b) => vlen(b.acceleration) },
    {
      label: '机械能 E',
      unit: 'J',
      color: '#C2410C',
      get: (b, g) => 0.5 * b.mass * vlen(b.velocity) ** 2 + b.mass * g * b.position.y,
    },
  ];
  const frames = recordedFrames();
  return defs.map((d) => {
    const ts: number[] = [];
    const vs: number[] = [];
    for (const f of frames) {
      const b = f.bodies[id];
      if (!b) continue;
      const v = d.get(b, f.gravity);
      if (!Number.isFinite(v)) continue;
      ts.push(f.timestamp);
      vs.push(v);
    }
    return { label: d.label, unit: d.unit, color: d.color, ts, vs };
  });
}

/** 从当前工作区组装并下载实验报告（自包含 HTML，可打印为 PDF） */
export function exportCurrentReport(): void {
  const scene = state.scene;
  const frame = state.frame;
  const body = selectedBody();
  const id = body?.id ?? state.selectedId;
  const name = safeFileName(scene.meta.name || 'PhysicsDemo');
  const snapshotPng = (() => {
    const canvas = stageCanvas();
    try {
      return canvas ? canvas.toDataURL('image/png') : null;
    } catch {
      return null;
    }
  })();
  const html = buildReportHtml({
    title: `${scene.meta.name || 'PhysicsDemo'} · 实验报告`,
    generatedAt: new Date().toLocaleString('zh-CN'),
    experiment: scene.meta.name || '未命名实验',
    gravity: frame?.gravity ?? scene.world.gravity,
    fixedStep: frame?.fixedStep ?? scene.world.fixedStep,
    time: state.time,
    entities: scene.entities,
    frame,
    body,
    series: id ? collectSeries(id) : [],
    snapshotPng,
  });
  downloadText(html, `${name}-实验报告.html`, 'text/html;charset=utf-8');
  state.status = '已导出实验报告';
}
