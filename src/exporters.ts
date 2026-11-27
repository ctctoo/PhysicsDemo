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
import { renderStage } from './render-registry';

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
  void stagePngBlob().then((blob) => {
    if (!blob) {
      state.status = '画布尚未就绪，无法导出截图';
      return;
    }
    downloadBlob(blob, filename);
    state.status = '已导出画布截图';
  });
}

export interface StageImageOptions {
  /** 透明底：用于 PPT / 学案叠放 */
  transparent?: boolean;
  /** 带上课堂批注（演示模式下才有） */
  annotations?: boolean;
}

/**
 * 把当前画布导出成 PNG。
 * 同步重绘一次（去掉选中框、网格等编辑装饰），再叠加批注层；完成后恢复原画面。
 */
export async function stagePngBlob(opts: StageImageOptions = {}): Promise<Blob | null> {
  const main = stageCanvas();
  if (!main) return null;
  renderStage({ transparent: opts.transparent, clean: true });
  const out = document.createElement('canvas');
  out.width = main.width;
  out.height = main.height;
  const ctx = out.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(main, 0, 0);
  if (opts.annotations !== false) {
    const ink = document.querySelector<HTMLCanvasElement>('canvas[data-annotation]');
    if (ink) ctx.drawImage(ink, 0, 0, out.width, out.height);
  }
  const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, 'image/png'));
  // 恢复屏幕画面：导出只是临时重绘，不改变用户看到的帧
  renderStage({});
  return blob;
}

/** 复制当前画面到剪贴板；不支持 ClipboardItem 时降级为下载 */
export async function copyStagePng(opts: StageImageOptions = {}): Promise<void> {
  const blob = await stagePngBlob(opts);
  if (!blob) {
    state.status = '画布尚未就绪，无法复制';
    return;
  }
  try {
    const ClipboardItemCtor = (window as unknown as { ClipboardItem?: typeof ClipboardItem }).ClipboardItem;
    if (!navigator.clipboard?.write || !ClipboardItemCtor) throw new Error('clipboard unsupported');
    await navigator.clipboard.write([new ClipboardItemCtor({ 'image/png': blob })]);
    state.status = '已复制画面，可直接粘贴到 PPT / Word';
  } catch {
    downloadBlob(blob, `${safeFileName(state.scene.meta.name)}-画面.png`);
    state.status = '当前环境不支持剪贴板图片，已改为下载 PNG';
  }
}

/** 导出透明底 PNG，专用于课件叠放 */
export function exportTransparentPng(filename: string): void {
  void stagePngBlob({ transparent: true }).then((blob) => {
    if (!blob) {
      state.status = '画布尚未就绪，无法导出';
      return;
    }
    downloadBlob(blob, filename);
    state.status = '已导出透明底画布';
  });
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
    labRows: state.labRows,
  });
  downloadText(html, `${name}-实验报告.html`, 'text/html;charset=utf-8');
  state.status = '已导出实验报告';
}
