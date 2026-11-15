<script setup lang="ts">
import { computed, ref } from 'vue';
import { endScrub, fixedStep, seekToTime, selectedBody, state, stepOnce, togglePlay } from '../store';

const rail = ref<HTMLDivElement | null>(null);
let dragging = false;

/** timelineSpan 恒 ≥ 10，但除零保护仍然必要：读档异常时不能把样式写成 NaN% */
const progress = computed(() => {
  const span = state.timelineSpan > 0 ? state.timelineSpan : 0;
  if (!span) return 0;
  return Math.max(0, Math.min(100, (state.time / span) * 100));
});
const body = computed(() => selectedBody());

const reading = computed(() => {
  const b = body.value;
  if (!b) return null;
  const v = Math.hypot(b.velocity.x, b.velocity.y);
  const g = state.frame?.gravity ?? 9.8;
  const ek = 0.5 * b.mass * v * v;
  const ep = b.mass * g * b.position.y;
  return { v, ek, sum: ek + ep, net: b.netMagnitude };
});

function timeAt(ev: PointerEvent): number {
  const el = rail.value;
  if (!el) return 0;
  const rect = el.getBoundingClientRect();
  const r = Math.max(0, Math.min(1, (ev.clientX - rect.left) / Math.max(1, rect.width)));
  return r * state.timelineSpan;
}

function onDown(ev: PointerEvent): void {
  const el = rail.value;
  if (!el) return;
  dragging = true;
  el.setPointerCapture(ev.pointerId);
  seekToTime(timeAt(ev), false);
}

function onMove(ev: PointerEvent): void {
  if (dragging) seekToTime(timeAt(ev), false);
}

function onUp(ev: PointerEvent): void {
  if (!dragging) return;
  dragging = false;
  const t = timeAt(ev);
  rail.value?.releasePointerCapture(ev.pointerId);
  endScrub(t);
}

function stepBack(): void {
  seekToTime(Math.max(0, state.time - fixedStep()), true);
}

function onRailKey(ev: KeyboardEvent): void {
  if (ev.key === 'ArrowLeft') stepBack();
  else if (ev.key === 'ArrowRight') stepOnce();
  else if (ev.key === 'Home') seekToTime(0, true);
  else if (ev.key === 'End') seekToTime(state.recordedTime, true);
  else return;
  // 必须阻断冒泡：否则同一次方向键还会触发全局「微调选中物体」
  ev.preventDefault();
  ev.stopPropagation();
}
</script>

<template>
  <footer class="timeline">
    <span class="tag">时间轴</span>

    <div class="transport">
      <button
        class="tbtn primary"
        :aria-label="state.running ? '暂停仿真' : '播放仿真'"
        :title="state.running ? '暂停 (Space)' : '播放 (Space)'"
        @click="togglePlay"
      >
        {{ state.running ? '❚❚' : '▶' }}
      </button>
      <button
        class="tbtn"
        :disabled="state.running"
        :title="state.running ? '运行中无法后退，请先暂停' : '后退一个物理步长'"
        aria-label="后退一个物理步长"
        @click="stepBack"
      >‹</button>
      <button
        class="tbtn"
        :disabled="state.running"
        :title="state.running ? '运行中无法单步，请先暂停' : '单步：前进一个物理步长 (.)'"
        aria-label="前进一个物理步长"
        @click="stepOnce"
      >›</button>
    </div>

    <div class="track">
      <div class="ticks">
        <span v-for="i in 5" :key="i">{{ ((i - 1) * state.timelineSpan) / 4 }} s</span>
      </div>
      <div
        ref="rail"
        class="rail"
        role="slider"
        :aria-valuemin="0"
        :aria-valuemax="state.timelineSpan"
        :aria-valuenow="Number(state.time.toFixed(3))"
        :aria-valuetext="`${state.time.toFixed(3)} 秒，共录制 ${state.recordedTime.toFixed(3)} 秒`"
        aria-label="仿真时间（左右方向键单步，Home/End 跳到首尾）"
        tabindex="0"
        @pointerdown="onDown"
        @pointermove="onMove"
        @pointerup="onUp"
        @pointercancel="onUp"
        @keydown="onRailKey"
      >
        <div class="fill" :style="{ width: progress + '%' }"></div>
        <div class="head" :style="{ left: progress + '%' }"></div>
      </div>
    </div>

    <div class="readout">
      <span class="t">{{ state.time.toFixed(3) }} / {{ state.timelineSpan.toFixed(3) }} s</span>
      <span class="badge" :class="{ paused: !state.running }">{{ state.scrubbing ? '预览中' : state.running ? '运行中' : '已暂停' }}</span>
      <template v-if="reading">
        <span class="v">v {{ reading.v.toFixed(2) }} m/s</span>
        <span class="v opt" :title="`合力 ΣF ${reading.net.toFixed(2)} N`">ΣF {{ reading.net.toFixed(2) }} N</span>
        <span class="v opt" :title="`机械能 E机 ${reading.sum.toFixed(2)} J`">E机 {{ reading.sum.toFixed(2) }} J</span>
      </template>
      <span v-else class="none">选中物体查看读数</span>
    </div>
  </footer>
</template>

<style scoped>
.timeline {
  height: 52px;
  flex: none;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 0 14px;
  background: var(--panel);
  border-top: 0.5px solid var(--line);
}

.tag {
  font-size: 11px;
  color: var(--text-3);
  white-space: nowrap;
}

.transport {
  display: flex;
  gap: 3px;
  flex: none;
}

.tbtn {
  width: 24px;
  height: 24px;
  font-size: 11px;
  font-family: inherit;
  color: var(--text-2);
  background: var(--panel);
  border: 0.5px solid var(--line-strong);
  border-radius: 5px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.tbtn:hover {
  border-color: var(--accent);
  color: var(--accent);
}

.tbtn.primary {
  background: var(--accent-soft);
  border-color: #b5d4f4;
  color: var(--accent);
}

/* 运行中单步不可用：明确置灰，不要点了才「静默暂停」 */
.tbtn:disabled {
  opacity: 0.35;
  cursor: default;
}

.tbtn:disabled:hover {
  border-color: var(--line-strong);
  color: var(--text-2);
}

.track {
  flex: 1;
  min-width: 120px;
}

.ticks {
  display: flex;
  justify-content: space-between;
  font-size: 10px;
  color: var(--text-3);
  margin-bottom: 3px;
  font-variant-numeric: tabular-nums;
}

.rail {
  position: relative;
  height: 10px;
  cursor: pointer;
  touch-action: none;
}

.rail::before {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  top: 3px;
  height: 3px;
  background: var(--line-strong);
  border-radius: 2px;
}

.rail:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.fill {
  position: absolute;
  left: 0;
  top: 3px;
  height: 3px;
  background: var(--accent);
  border-radius: 2px;
}

.head {
  position: absolute;
  top: -1px;
  width: 9px;
  height: 11px;
  margin-left: -4px;
  border-radius: 2px;
  background: var(--accent);
}

.readout {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 12px;
  color: var(--text-2);
  white-space: nowrap;
}

.readout .t {
  font-variant-numeric: tabular-nums;
  color: var(--text);
}

.badge {
  font-size: 10px;
  color: #1d9e75;
  border: 0.5px solid #bfe5d8;
  background: #edf9f4;
  padding: 1px 5px;
  border-radius: 4px;
}

.badge.paused {
  color: var(--warn);
  border-color: #f0dcc0;
  background: #fdf3e7;
}

.readout .v {
  font-variant-numeric: tabular-nums;
}

.none {
  color: var(--text-3);
  font-size: 11px;
}

/* 窄屏优先保留速度；合力与机械能收起但保留 tooltip，避免长期看不到取值 */
@media (max-width: 1280px) {
  .readout .opt {
    display: none;
  }
}
</style>
