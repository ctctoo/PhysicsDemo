<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { endScrub, recordedFrames, renderRevision, seekToTime, selectedBody, state } from '../store';
import { startLoop } from '../loop';
import { vlen } from '../physics-state';
import { exportSeriesCsv, safeFileName } from '../exporters';
import type { PhysicsBody } from '../physics-state';

type QuantKey = 'speed' | 'x' | 'y' | 'accel' | 'energy';
const QUANTS: { key: QuantKey; label: string; unit: string; get: (b: PhysicsBody, g: number) => number }[] = [
  { key: 'speed', label: '速率 v', unit: 'm/s', get: (b) => vlen(b.velocity) },
  { key: 'x', label: '位置 x', unit: 'm', get: (b) => b.position.x },
  { key: 'y', label: '位置 y', unit: 'm', get: (b) => b.position.y },
  { key: 'accel', label: '加速度 |a|', unit: 'm/s²', get: (b) => vlen(b.acceleration) },
  {
    key: 'energy',
    label: '机械能 E',
    unit: 'J',
    get: (b, g) => 0.5 * b.mass * (b.velocity.x ** 2 + b.velocity.y ** 2) + b.mass * g * b.position.y,
  },
];

const quantity = ref<QuantKey>('speed');
const body = computed(() => selectedBody());
const host = ref<HTMLDivElement | null>(null);
const canvasRef = ref<HTMLCanvasElement | null>(null);
let ctx: CanvasRenderingContext2D | null = null;
let stopLoop: (() => void) | null = null;
let ro: ResizeObserver | null = null;
const size = { w: 260, h: 190 };
let dpr = 1;
let lastRev = -1;
let lastQty: QuantKey | '' = '';
let lastSel: string | null | undefined = undefined;
let sizeDirty = true;
let dragging = false;

const M = { left: 40, right: 12, top: 14, bottom: 24 };

function resize() {
  const el = canvasRef.value;
  const parent = host.value;
  if (!el || !parent) return;
  dpr = window.devicePixelRatio || 1;
  const w = parent.clientWidth;
  const h = 190;
  size.w = w;
  size.h = h;
  el.width = Math.max(1, Math.floor(w * dpr));
  el.height = Math.max(1, Math.floor(h * dpr));
  el.style.width = `${w}px`;
  el.style.height = `${h}px`;
  sizeDirty = true;
}

interface Series {
  ts: number[];
  vs: number[];
  tMin: number;
  tMax: number;
  vMin: number;
  vMax: number;
}

function buildSeries(): Series | null {
  const id = state.selectedId;
  if (!id) return null;
  const q = QUANTS.find((k) => k.key === quantity.value)!;
  const frames = recordedFrames();
  const ts: number[] = [];
  const vs: number[] = [];
  let vMin = Infinity;
  let vMax = -Infinity;
  for (const f of frames) {
    const b = f.bodies[id];
    if (!b) continue;
    const v = q.get(b, f.gravity);
    if (!Number.isFinite(v)) continue;
    ts.push(f.timestamp);
    vs.push(v);
    if (v < vMin) vMin = v;
    if (v > vMax) vMax = v;
  }
  if (!ts.length) return null;
  const tMin = ts[0];
  const tMax = ts[ts.length - 1];
  if (vMin === vMax) {
    const pad = Math.max(1, Math.abs(vMin) * 0.1);
    vMin -= pad;
    vMax += pad;
  } else {
    const pad = (vMax - vMin) * 0.08;
    vMin -= pad;
    vMax += pad;
  }
  return { ts, vs, tMin, tMax, vMin, vMax };
}

function draw() {
  const el = canvasRef.value;
  if (!el) return;
  if (!ctx) ctx = el.getContext('2d');
  if (!ctx) return;
  const c = ctx;
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, size.w, size.h);
  c.fillStyle = '#FCFBF8';
  c.fillRect(0, 0, size.w, size.h);

  const q = QUANTS.find((k) => k.key === quantity.value)!;
  const plotW = size.w - M.left - M.right;
  const plotH = size.h - M.top - M.bottom;

  if (!body.value) {
    hint(c, '选中滑块或小球，查看它随时间变化的曲线。');
    return;
  }
  const s = buildSeries();
  if (!s) {
    hint(c, '该物体还没有录制数据。');
    return;
  }

  const spanT = Math.max(1e-6, s.tMax - s.tMin);
  const spanV = s.vMax - s.vMin;
  const X = (t: number) => M.left + ((t - s.tMin) / spanT) * plotW;
  const Y = (v: number) => M.top + ((s.vMax - v) / spanV) * plotH;

  // 网格与刻度
  c.strokeStyle = '#ECEAE3';
  c.fillStyle = '#A9A69E';
  c.lineWidth = 1;
  c.font = '10px sans-serif';
  c.textAlign = 'right';
  c.textBaseline = 'middle';
  const rows = 4;
  for (let i = 0; i <= rows; i++) {
    const v = s.vMin + (spanV * i) / rows;
    const y = Y(v);
    c.beginPath();
    c.moveTo(M.left, y);
    c.lineTo(M.left + plotW, y);
    c.stroke();
    c.fillText(fmt(v), M.left - 5, y);
  }
  c.textAlign = 'center';
  c.textBaseline = 'top';
  const cols = 4;
  for (let i = 0; i <= cols; i++) {
    const t = s.tMin + (spanT * i) / cols;
    const x = X(t);
    c.beginPath();
    c.moveTo(x, M.top);
    c.lineTo(x, M.top + plotH);
    c.stroke();
    c.fillText(`${t.toFixed(1)}`, x, M.top + plotH + 5);
  }

  // 轴标题
  c.fillStyle = '#5F5E5A';
  c.textAlign = 'left';
  c.textBaseline = 'top';
  c.fillText(`${q.label} (${q.unit})`, M.left, 2);
  c.textAlign = 'right';
  c.fillText('t (s)', M.left + plotW, M.top + plotH + 5);

  // 曲线（按像素列降采样，保留端点）
  const n = s.ts.length;
  const maxPts = Math.max(2, Math.floor(plotW * 2));
  const stride = Math.max(1, Math.ceil(n / maxPts));
  c.strokeStyle = '#185FA5';
  c.lineWidth = 1.6;
  c.lineJoin = 'round';
  c.beginPath();
  let started = false;
  for (let i = 0; i < n; i += stride) {
    const x = X(s.ts[i]);
    const y = Y(s.vs[i]);
    if (!started) {
      c.moveTo(x, y);
      started = true;
    } else c.lineTo(x, y);
  }
  const lx = X(s.ts[n - 1]);
  const ly = Y(s.vs[n - 1]);
  c.lineTo(lx, ly);
  c.stroke();

  // 当前时间光标，与时间轴 / 画布同源
  const t = state.time;
  if (t >= s.tMin && t <= s.tMax) {
    const x = X(t);
    c.strokeStyle = '#C2410C';
    c.lineWidth = 1;
    c.beginPath();
    c.moveTo(x, M.top);
    c.lineTo(x, M.top + plotH);
    c.stroke();
    const b = body.value;
    if (b) {
      const v = q.get(b, state.frame?.gravity ?? 9.8);
      if (Number.isFinite(v)) {
        c.fillStyle = '#C2410C';
        c.beginPath();
        c.arc(x, Y(v), 3, 0, Math.PI * 2);
        c.fill();
      }
    }
  }

  if (n < 2) {
    c.fillStyle = '#A9A69E';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.font = '11px sans-serif';
    c.fillText('按 Space 播放或单步，录制一段仿真后曲线会展开', size.w / 2, size.h / 2);
  }
}

function hint(c: CanvasRenderingContext2D, text: string) {
  c.fillStyle = '#8A877F';
  c.font = '11px sans-serif';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  const words = text.split('');
  // 窄面板下简单按宽度折行
  const maxW = size.w - 24;
  let line = '';
  const lines: string[] = [];
  for (const ch of words) {
    if (c.measureText(line + ch).width > maxW) {
      lines.push(line);
      line = ch;
    } else line += ch;
  }
  if (line) lines.push(line);
  const lh = 16;
  const y0 = size.h / 2 - ((lines.length - 1) * lh) / 2;
  lines.forEach((l, i) => c.fillText(l, size.w / 2, y0 + i * lh));
}

function fmt(v: number): string {
  const a = Math.abs(v);
  if (a >= 100) return v.toFixed(0);
  if (a >= 10) return v.toFixed(1);
  return v.toFixed(2);
}

/** 当前这条曲线导出为 CSV，数据与图上画的是同一组快照点 */
function exportCsv() {
  const s = buildSeries();
  if (!s || !s.ts.length) {
    window.alert('当前还没有可导出的曲线数据，请先播放或单步录制一段仿真。');
    return;
  }
  const q = QUANTS.find((k) => k.key === quantity.value)!;
  exportSeriesCsv(
    s.ts,
    s.vs,
    q.label,
    q.unit,
    `${safeFileName(state.scene.meta.name)}-${q.key}.csv`
  );
}

function loop() {
  const rev = renderRevision();
  if (rev !== lastRev || quantity.value !== lastQty || state.selectedId !== lastSel || sizeDirty) {
    lastRev = rev;
    lastQty = quantity.value;
    lastSel = state.selectedId;
    sizeDirty = false;
    draw();
  }
}

function timeAt(clientX: number): number | null {
  const el = canvasRef.value;
  if (!el) return null;
  const s = buildSeries();
  if (!s || s.ts.length < 2) return null;
  const rect = el.getBoundingClientRect();
  const plotW = size.w - M.left - M.right;
  const frac = (clientX - rect.left - M.left) / plotW;
  const clamped = Math.max(0, Math.min(1, frac));
  return s.tMin + clamped * (s.tMax - s.tMin);
}

function onDown(ev: PointerEvent) {
  const t = timeAt(ev.clientX);
  if (t === null) return;
  dragging = true;
  canvasRef.value?.setPointerCapture(ev.pointerId);
  seekToTime(t, false);
}
function onMove(ev: PointerEvent) {
  if (!dragging) return;
  const t = timeAt(ev.clientX);
  if (t !== null) seekToTime(t, false);
}
function onUp(ev: PointerEvent) {
  if (!dragging) return;
  dragging = false;
  const t = timeAt(ev.clientX);
  if (t !== null) endScrub(t);
}

onMounted(() => {
  resize();
  ro = new ResizeObserver(resize);
  if (host.value) ro.observe(host.value);
  stopLoop = startLoop(loop);
});

onBeforeUnmount(() => {
  stopLoop?.();
  ro?.disconnect();
});
</script>

<template>
  <div class="chart-panel">
    <div class="cp-title">
      曲线 <span v-if="body">· {{ body.name }}</span>
      <button class="cp-export" title="把当前曲线的时间与数值导出为 CSV" @click="exportCsv">导出 CSV</button>
    </div>
    <div class="cp-quants">
      <button
        v-for="q in QUANTS"
        :key="q.key"
        :class="['cp-chip', { on: quantity === q.key }]"
        :aria-pressed="quantity === q.key"
        @click="quantity = q.key"
      >{{ q.label }}</button>
    </div>
    <div ref="host" class="cp-host">
      <canvas
        ref="canvasRef"
        class="cp-canvas"
        aria-label="所选物体随时间变化的曲线，点击或拖动可定位仿真时间"
        @pointerdown="onDown"
        @pointermove="onMove"
        @pointerup="onUp"
        @pointercancel="onUp"
      ></canvas>
    </div>
    <div class="cp-note">
      曲线取自录制到的每一帧物理快照，与画布、运动面板同源；橙色竖线是当前时刻，点击或拖动曲线区域可定位时间。
    </div>
  </div>
</template>

<style scoped>
.chart-panel {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding-bottom: 14px;
}

.cp-title {
  font-size: 12px;
  font-weight: 500;
  padding: 10px 12px 6px;
}

.cp-title span {
  color: var(--accent);
}

.cp-export {
  float: right;
  font-family: inherit;
  font-size: 10px;
  color: var(--text-2);
  background: var(--panel-2);
  border: 0.5px solid var(--line);
  border-radius: 5px;
  padding: 2px 7px;
  cursor: pointer;
}

.cp-export:hover {
  color: var(--accent);
  border-color: var(--accent);
}

.cp-quants {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  padding: 0 12px 8px;
}

.cp-chip {
  flex: 1 1 calc(33% - 4px);
  height: 24px;
  font-size: 11px;
  font-family: inherit;
  color: var(--text-2);
  background: var(--panel-2);
  border: 0.5px solid var(--line);
  border-radius: 5px;
  cursor: pointer;
  white-space: nowrap;
}

.cp-chip:hover {
  color: var(--accent);
  border-color: #b5d4f4;
}

.cp-chip.on {
  color: var(--accent);
  border-color: var(--accent);
  background: var(--accent-soft);
  font-weight: 600;
}

.cp-host {
  margin: 0 12px;
  border: 0.5px solid var(--line);
  border-radius: 7px;
  overflow: hidden;
  background: #fcfbf8;
}

.cp-canvas {
  display: block;
  width: 100%;
  cursor: crosshair;
  touch-action: none;
}

.cp-note {
  font-size: 10px;
  color: var(--text-3);
  line-height: 1.6;
  padding: 9px 12px 0;
}
</style>