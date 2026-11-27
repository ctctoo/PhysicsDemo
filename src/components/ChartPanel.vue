<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { endScrub, recordedFrames, renderRevision, seekToTime, state } from '../store';
import { startLoop } from '../loop';
import { vlen } from '../physics-state';
import { exportSeriesCsv, safeFileName } from '../exporters';
import type { PhysicsBody } from '../physics-state';
import { linearFit } from '../chart-fit';

type QuantKey = 'speed' | 'x' | 'y' | 'accel' | 'energy' | 'momentum' | 'force' | 'ek' | 'ep';
const QUANTS: { key: QuantKey; label: string; full: string; unit: string; get: (b: PhysicsBody, g: number) => number }[] = [
  { key: 'speed', label: 'v', full: '速率', unit: 'm/s', get: (b) => vlen(b.velocity) },
  { key: 'x', label: 'x', full: '位置 x', unit: 'm', get: (b) => b.position.x },
  { key: 'y', label: 'y', full: '位置 y', unit: 'm', get: (b) => b.position.y },
  { key: 'accel', label: '|a|', full: '加速度', unit: 'm/s²', get: (b) => vlen(b.acceleration) },
  {
    key: 'energy',
    label: 'E',
    full: '机械能',
    unit: 'J',
    get: (b, g) => 0.5 * b.mass * (b.velocity.x ** 2 + b.velocity.y ** 2) + b.mass * g * b.position.y,
  },
  { key: 'momentum', label: '|p|', full: '动量', unit: 'kg·m/s', get: (b) => b.mass * vlen(b.velocity) },
  { key: 'force', label: 'ΣF', full: '合力', unit: 'N', get: (b) => b.netMagnitude },
  { key: 'ek', label: 'Ek', full: '动能', unit: 'J', get: (b) => 0.5 * b.mass * (b.velocity.x ** 2 + b.velocity.y ** 2) },
  { key: 'ep', label: 'Ep', full: '重力势能', unit: 'J', get: (b, g) => b.mass * g * b.position.y },
];

const COLORS = ['#185FA5', '#0F6E56', '#B45309'];

const quantity = ref<QuantKey>('speed');
const fitOn = ref(false);
const chosen = ref<string[]>([]);
const host = ref<HTMLDivElement | null>(null);
const canvasRef = ref<HTMLCanvasElement | null>(null);
let ctx: CanvasRenderingContext2D | null = null;
let stopLoop: (() => void) | null = null;
let ro: ResizeObserver | null = null;
const size = { w: 260, h: 190 };
let dpr = 1;
let lastRev = -1;
let lastQty = '';
let lastSel = '';
let sizeDirty = true;
let dragging = false;

const M = { left: 42, right: 12, top: 14, bottom: 24 };

const bodies = computed(() =>
  state.scene.entities.filter((e) => e.type === 'block' || e.type === 'ball')
);
const nameOf = (id: string): string => bodies.value.find((b) => b.id === id)?.name ?? id;
const qMeta = computed(() => QUANTS.find((q) => q.key === quantity.value)!);

watch(
  () => state.selectedId,
  (id) => {
    if (id && !chosen.value.includes(id)) {
      chosen.value = [id, ...chosen.value].slice(0, 3);
    }
  },
  { immediate: true }
);

function toggleBody(id: string): void {
  if (chosen.value.includes(id)) {
    chosen.value = chosen.value.filter((x) => x !== id);
  } else {
    chosen.value = [...chosen.value, id].slice(-3);
  }
  sizeDirty = true;
}

function resize() {
  const el = canvasRef.value;
  const parent = host.value;
  if (!el || !parent) return;
  dpr = window.devicePixelRatio || 1;
  const w = parent.clientWidth;
  size.w = w;
  size.h = 190;
  el.width = Math.max(1, Math.floor(w * dpr));
  el.height = Math.max(1, Math.floor(size.h * dpr));
  el.style.width = `${w}px`;
  el.style.height = `${size.h}px`;
  sizeDirty = true;
}

interface Series {
  id: string;
  label: string;
  color: string;
  ts: number[];
  vs: number[];
}

function buildSeriesFor(id: string): Series | null {
  const q = qMeta.value;
  const frames = recordedFrames();
  const ts: number[] = [];
  const vs: number[] = [];
  for (const f of frames) {
    const b = f.bodies[id];
    if (!b) continue;
    const v = q.get(b, f.gravity);
    if (!Number.isFinite(v)) continue;
    ts.push(f.timestamp);
    vs.push(v);
  }
  if (!ts.length) return null;
  return { id, label: nameOf(id), color: COLORS[chosen.value.indexOf(id) % COLORS.length], ts, vs };
}

function buildAll(): Series[] {
  return chosen.value.map(buildSeriesFor).filter((s): s is Series => !!s);
}

const primary = computed(() => (chosen.value.length ? buildSeriesFor(chosen.value[0]) : null));
const fitInfo = computed(() => {
  if (!fitOn.value) return null;
  const s = primary.value;
  if (!s || s.ts.length < 2) return null;
  return { ...linearFit(s.ts, s.vs), unit: qMeta.value.unit };
});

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

  const q = qMeta.value;
  const plotW = size.w - M.left - M.right;
  const plotH = size.h - M.top - M.bottom;

  if (!chosen.value.length) {
    hint(c, '选中滑块或小球，查看它随时间变化的曲线。');
    return;
  }
  const list = buildAll();
  if (!list.length) {
    hint(c, '该物体还没有录制数据。');
    return;
  }

  let tMin = Infinity;
  let tMax = -Infinity;
  let vMin = Infinity;
  let vMax = -Infinity;
  for (const s of list) {
    for (let i = 0; i < s.ts.length; i += 1) {
      if (s.ts[i] < tMin) tMin = s.ts[i];
      if (s.ts[i] > tMax) tMax = s.ts[i];
      if (s.vs[i] < vMin) vMin = s.vs[i];
      if (s.vs[i] > vMax) vMax = s.vs[i];
    }
  }
  if (!Number.isFinite(tMin)) return;
  if (vMin === vMax) {
    const pad = Math.max(1, Math.abs(vMin) * 0.1);
    vMin -= pad;
    vMax += pad;
  } else {
    const pad = (vMax - vMin) * 0.08;
    vMin -= pad;
    vMax += pad;
  }
  const spanT = Math.max(1e-6, tMax - tMin);
  const spanV = vMax - vMin;
  const X = (t: number) => M.left + ((t - tMin) / spanT) * plotW;
  const Y = (v: number) => M.top + ((vMax - v) / spanV) * plotH;

  // 网格与刻度
  c.strokeStyle = '#ECEAE3';
  c.fillStyle = '#A9A69E';
  c.lineWidth = 1;
  c.font = '10px sans-serif';
  c.textAlign = 'right';
  c.textBaseline = 'middle';
  const rows = 4;
  for (let i = 0; i <= rows; i++) {
    const v = vMin + (spanV * i) / rows;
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
    const t = tMin + (spanT * i) / cols;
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
  c.fillText(`${q.full} (${q.unit})`, M.left, 2);
  c.textAlign = 'right';
  c.fillText('t (s)', M.left + plotW, M.top + plotH + 5);

  // 曲线：按像素列降采样，保留端点
  for (const s of list) {
    const n = s.ts.length;
    const maxPts = Math.max(2, Math.floor(plotW * 2));
    const stride = Math.max(1, Math.ceil(n / maxPts));
    c.strokeStyle = s.color;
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
    c.lineTo(X(s.ts[n - 1]), Y(s.vs[n - 1]));
    c.stroke();
  }

  // 线性拟合（只对主选物体）
  if (fitOn.value && primary.value && primary.value.ts.length >= 2) {
    const fit = linearFit(primary.value.ts, primary.value.vs);
    const y1 = fit.k * tMin + fit.b;
    const y2 = fit.k * tMax + fit.b;
    c.save();
    c.setLineDash([5, 4]);
    c.strokeStyle = 'rgba(194,65,12,0.85)';
    c.lineWidth = 1.2;
    c.beginPath();
    c.moveTo(X(tMin), Y(y1));
    c.lineTo(X(tMax), Y(y2));
    c.stroke();
    c.restore();
  }

  // 当前时间光标
  const t = state.time;
  if (t >= tMin && t <= tMax) {
    const x = X(t);
    c.strokeStyle = '#C2410C';
    c.lineWidth = 1;
    c.beginPath();
    c.moveTo(x, M.top);
    c.lineTo(x, M.top + plotH);
    c.stroke();
    for (const s of list) {
      const b = state.frame?.bodies[s.id];
      if (!b) continue;
      const v = q.get(b, state.frame?.gravity ?? 9.8);
      if (!Number.isFinite(v)) continue;
      c.fillStyle = s.color;
      c.beginPath();
      c.arc(x, Y(v), 3, 0, Math.PI * 2);
      c.fill();
    }
  }

  if (list.every((s) => s.ts.length < 2)) {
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
  const maxW = size.w - 24;
  let line = '';
  const lines: string[] = [];
  for (const ch of text) {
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

/** 当前主选曲线导出为 CSV，数据与图上画的是同一组快照点 */
function exportCsv() {
  const s = primary.value;
  if (!s || !s.ts.length) {
    window.alert('当前还没有可导出的曲线数据，请先播放或单步录制一段仿真。');
    return;
  }
  const q = qMeta.value;
  exportSeriesCsv(
    s.ts,
    s.vs,
    `${s.label} ${q.full}`,
    q.unit,
    `${safeFileName(state.scene.meta.name)}-${q.key}.csv`
  );
}

function loop() {
  const rev = renderRevision();
  const sel = chosen.value.join(',');
  if (rev !== lastRev || quantity.value !== lastQty || sel !== lastSel || sizeDirty) {
    lastRev = rev;
    lastQty = quantity.value;
    lastSel = sel;
    sizeDirty = false;
    draw();
  }
}

function timeAt(clientX: number): number | null {
  const el = canvasRef.value;
  if (!el) return null;
  const list = buildAll();
  if (!list.length) return null;
  let tMin = Infinity;
  let tMax = -Infinity;
  for (const s of list) {
    if (s.ts.length) {
      tMin = Math.min(tMin, s.ts[0]);
      tMax = Math.max(tMax, s.ts[s.ts.length - 1]);
    }
  }
  if (!Number.isFinite(tMin) || tMax <= tMin) return null;
  const rect = el.getBoundingClientRect();
  const plotW = size.w - M.left - M.right;
  const frac = (clientX - rect.left - M.left) / plotW;
  const clamped = Math.max(0, Math.min(1, frac));
  return tMin + clamped * (tMax - tMin);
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
      曲线
      <button class="cp-export" title="把主选曲线的时间与数值导出为 CSV" @click="exportCsv">导出 CSV</button>
    </div>

    <div class="cp-bodies">
      <button
        v-for="b in bodies"
        :key="b.id"
        :class="['cp-body', { on: chosen.includes(b.id) }]"
        :title="chosen.includes(b.id) ? '点击从图中移除' : '加入图中（最多 3 个）'"
        @click="toggleBody(b.id)"
      >
        <i v-if="chosen.includes(b.id)" :style="{ background: COLORS[chosen.indexOf(b.id) % COLORS.length] }"></i>
        {{ b.name }}
      </button>
      <span v-if="!bodies.length" class="cp-tip">场景里还没有滑块或小球</span>
    </div>

    <div class="cp-quants">
      <button
        v-for="q in QUANTS"
        :key="q.key"
        :class="['cp-chip', { on: quantity === q.key }]"
        :aria-pressed="quantity === q.key"
        :title="q.full"
        @click="quantity = q.key"
      >{{ q.label }}</button>
    </div>

    <div class="cp-fit">
      <label>
        <input v-model="fitOn" type="checkbox" />
        线性拟合
      </label>
      <span v-if="fitInfo" class="fit-read">
        y = {{ fitInfo.k.toFixed(3) }}t + {{ fitInfo.b.toFixed(3) }} · R² = {{ fitInfo.r2.toFixed(4) }}
      </span>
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
      曲线取自录制到的每一帧物理快照，与画布、运动面板同源；橙色竖线是当前时刻。可同时对比 3 个物体，拟合显示斜率、截距与 R²。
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

.cp-bodies {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  padding: 0 12px 7px;
}

.cp-body {
  height: 22px;
  padding: 0 7px;
  border: 0.5px solid var(--line);
  border-radius: 999px;
  background: var(--panel-2);
  color: var(--text-2);
  font-family: inherit;
  font-size: 10px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.cp-body.on {
  border-color: var(--accent);
  color: var(--accent);
  background: var(--accent-soft);
}

.cp-body i {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  display: inline-block;
}

.cp-tip {
  font-size: 10px;
  color: var(--text-3);
}

.cp-quants {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 0 12px 7px;
}

.cp-chip {
  flex: 1 1 calc(20% - 4px);
  height: 22px;
  font-size: 10px;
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

.cp-fit {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 12px 7px;
  font-size: 10px;
  color: var(--text-2);
}

.cp-fit label {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  cursor: pointer;
}

.fit-read {
  color: #C2410C;
  font-variant-numeric: tabular-nums;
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
