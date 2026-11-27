<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { recordedFrames, selectedBody, state } from '../store';
import { downloadText } from '../exporters';
import { safeFileName } from '../report-core';

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ (e: 'close'): void }>();

interface Dot {
  i: number;
  t: number;
  s: number;
  ds: number;
  v: number;
}

const interval = ref(0.02);
const dots = ref<Dot[]>([]);
const bodyName = ref('');

const body = computed(() => selectedBody());

watch(
  () => props.open,
  (open) => {
    if (open) build();
  }
);

function build(): void {
  dots.value = [];
  const b = body.value;
  if (!b) return;
  bodyName.value = b.name;
  const frames = recordedFrames();
  if (frames.length < 3) return;
  const dt = frames[0].fixedStep || state.scene.world.fixedStep;
  const step = Math.max(1, Math.round(interval.value / dt));
  const picked: { t: number; x: number; y: number }[] = [];
  for (let i = 0; i < frames.length; i += step) {
    const bf = frames[i].bodies[b.id];
    if (!bf) continue;
    picked.push({ t: frames[i].timestamp, x: bf.position.x, y: bf.position.y });
  }
  if (picked.length < 3) return;
  const dist: number[] = [0];
  for (let i = 1; i < picked.length; i += 1) {
    dist.push(dist[i - 1] + Math.hypot(picked[i].x - picked[i - 1].x, picked[i].y - picked[i - 1].y));
  }
  const out: Dot[] = [];
  for (let i = 0; i < picked.length; i += 1) {
    const prev = dist[Math.max(0, i - 1)];
    const next = dist[Math.min(dist.length - 1, i + 1)];
    const span = (Math.min(dist.length - 1, i + 1) - Math.max(0, i - 1)) * interval.value;
    out.push({
      i: i + 1,
      t: picked[i].t,
      s: dist[i] * 100,
      ds: i === 0 ? 0 : (dist[i] - dist[i - 1]) * 100,
      v: span > 0 ? (next - prev) / span : 0,
    });
  }
  dots.value = out;
}

function exportCsv(): void {
  if (!dots.value.length) return;
  const lines = ['点号,t(s),s(cm),Δs(cm),v(m/s)'];
  for (const d of dots.value) lines.push(`${d.i},${d.t.toFixed(4)},${d.s.toFixed(2)},${d.ds.toFixed(2)},${d.v.toFixed(4)}`);
  downloadText(`\uFEFF${lines.join('\r\n')}\r\n`, `${safeFileName(state.scene.meta.name)}-纸带.csv`, 'text/csv;charset=utf-8');
}

const maxS = computed(() => dots.value[dots.value.length - 1]?.s || 1);

function close(): void {
  emit('close');
}
</script>

<template>
  <div v-if="open" class="ticker-mask" @click.self="close">
    <section class="ticker" role="dialog" aria-label="打点计时器纸带">
      <header>
        <h3>打点计时器 · 纸带</h3>
        <button class="x" aria-label="关闭" @click="close">×</button>
      </header>

      <div v-if="!body" class="empty">先在画布上选中一个滑块或小球，再打开纸带。</div>
      <template v-else>
        <div class="bar">
          <span>对象：{{ bodyName }}</span>
          <label>打点间隔
            <select v-model.number="interval" @change="build">
              <option :value="0.02">0.02 s（50 Hz）</option>
              <option :value="0.04">0.04 s（25 Hz）</option>
              <option :value="0.1">0.1 s</option>
            </select>
          </label>
          <button @click="build">重新采样</button>
          <button :disabled="!dots.length" @click="exportCsv">导出 CSV</button>
        </div>

        <div v-if="!dots.length" class="empty">录制时间太短：先播放 0.2 s 以上再打开。</div>
        <template v-else>
          <div class="strip" :title="`纸带长度 ${maxS.toFixed(1)} cm`">
            <i
              v-for="d in dots"
              :key="d.i"
              :style="{ left: `${(d.s / maxS) * 100}%` }"
              :title="`第 ${d.i} 点 · ${d.t.toFixed(3)} s`"
            ></i>
          </div>
          <div class="scroll">
            <table>
              <thead><tr><th>点号</th><th>t / s</th><th>s / cm</th><th>Δs / cm</th><th>v / m·s⁻¹</th></tr></thead>
              <tbody>
                <tr v-for="d in dots" :key="d.i">
                  <td>{{ d.i }}</td><td>{{ d.t.toFixed(3) }}</td><td>{{ d.s.toFixed(2) }}</td>
                  <td>{{ d.ds.toFixed(2) }}</td><td>{{ d.v.toFixed(3) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p class="note">瞬时速度取相邻两点的中心差分 v=(s₊−s₋)/(2Δt)；位移沿运动轨迹累计，弯道也适用。</p>
        </template>
      </template>
    </section>
  </div>
</template>

<style scoped>
.ticker-mask {
  position: fixed;
  inset: 0;
  z-index: 90;
  background: rgba(20, 20, 18, 0.35);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
}

.ticker {
  width: min(680px, 94vw);
  max-height: 86vh;
  overflow: auto;
  background: #fff;
  border-radius: 12px;
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.24);
  padding: 16px 18px 18px;
}

header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}

h3 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
}

.x {
  border: none;
  background: transparent;
  font-size: 20px;
  color: var(--text-3);
  cursor: pointer;
}

.bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 11px;
  color: var(--text-2);
  margin-bottom: 10px;
}

.bar label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.bar select,
.bar button {
  height: 26px;
  border: 0.5px solid var(--line-strong);
  border-radius: 5px;
  background: #fff;
  font-family: inherit;
  font-size: 11px;
  color: var(--text-2);
  padding: 0 7px;
  cursor: pointer;
}

.strip {
  position: relative;
  height: 46px;
  margin: 8px 0 14px;
  border-radius: 6px;
  background: repeating-linear-gradient(90deg, #faf9f4, #faf9f4 10px, #f3f1e8 10px, #f3f1e8 11px);
  border: 0.5px solid var(--line);
}

.strip i {
  position: absolute;
  top: 50%;
  width: 7px;
  height: 7px;
  margin-left: -3.5px;
  margin-top: -3.5px;
  border-radius: 50%;
  background: #2c2c2a;
}

.scroll {
  max-height: 42vh;
  overflow: auto;
  border: 0.5px solid var(--line);
  border-radius: 7px;
}

table {
  width: 100%;
  border-collapse: collapse;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

th,
td {
  padding: 5px 8px;
  border-bottom: 0.5px solid var(--line);
  text-align: right;
}

th {
  position: sticky;
  top: 0;
  background: var(--panel-2);
  color: var(--text-3);
  font-weight: 500;
}

.note,
.empty {
  font-size: 11px;
  color: var(--text-3);
  line-height: 1.7;
  margin: 10px 0 0;
}
</style>
