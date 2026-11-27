<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';
import { recordLabRow, removeLabRow, clearLabRows, setLabGroup, state, updateLabNote, seekToTime, select } from '../store';
import { downloadText } from '../exporters';
import { safeFileName } from '../report-core';

const auto = ref(false);
let timer: ReturnType<typeof setInterval> | null = null;

const rows = computed(() => state.labRows);
const groups = computed(() => [...new Set(rows.value.map((r) => r.group))]);

function record(): void {
  recordLabRow();
}

function toggleAuto(): void {
  if (auto.value) {
    stopAuto();
    return;
  }
  auto.value = true;
  recordLabRow();
  timer = setInterval(() => {
    if (state.running) recordLabRow();
  }, 100);
}

function stopAuto(): void {
  auto.value = false;
  if (timer !== null) {
    clearInterval(timer);
    timer = null;
  }
}

function clearAll(): void {
  if (!rows.value.length) return;
  if (!window.confirm(`确定清空 ${rows.value.length} 行数据？此操作不能撤销。`)) return;
  clearLabRows();
}

function jump(t: number, bodyId: string): void {
  seekToTime(t, true);
  if (bodyId) select(bodyId);
}

function csv(): string {
  const head = ['序号', '组别', 't(s)', '物体', 'v(m/s)', 'a(m/s²)', 'x(m)', 'y(m)', 'E(J)', 'px(kg·m/s)', 'py(kg·m/s)', 'ΣF(N)', '备注'];
  const lines = rows.value.map((r, i) =>
    [i + 1, r.group, r.t.toFixed(4), r.bodyName, r.v.toFixed(4), r.a.toFixed(4), r.x.toFixed(4), r.y.toFixed(4), r.e.toFixed(4), r.px.toFixed(4), r.py.toFixed(4), r.netF.toFixed(4), r.note]
      .map((v) => `"${String(v).replace(/"/g, '""')}"`)
      .join(',')
  );
  return [head.join(','), ...lines].join('\r\n');
}

function exportCsv(): void {
  downloadText(`\uFEFF${csv()}`, `${safeFileName(state.scene.meta.name)}-数据.csv`, 'text/csv;charset=utf-8');
  state.status = '已导出数据 CSV';
}

onBeforeUnmount(stopAuto);
</script>

<template>
  <section class="lab" aria-label="实验数据表">
    <header class="lab-head">
      <span class="lab-title">实验数据 <b>{{ rows.length }}</b> 行</span>
      <label class="group">
        组别
        <input :value="state.labGroup" list="lab-groups" @change="setLabGroup(($event.target as HTMLInputElement).value)" />
        <datalist id="lab-groups">
          <option v-for="g in groups" :key="g" :value="g"></option>
        </datalist>
      </label>
      <button class="lbtn primary" :disabled="!state.frame" @click="record">记录当前帧</button>
      <button :class="['lbtn', { on: auto }]" @click="toggleAuto">{{ auto ? '停止连续' : '连续记录 0.1s' }}</button>
      <button class="lbtn" :disabled="!rows.length" @click="exportCsv">导出 CSV</button>
      <button class="lbtn danger" :disabled="!rows.length" @click="clearAll">清空</button>
      <button class="lbtn" title="收起数据表" @click="state.labOpen = false">收起</button>
    </header>

    <div v-if="!rows.length" class="lab-empty">
      先播放或暂停到某一时刻，点「记录当前帧」。每行都来自同一帧快照，和曲线、受力面板同一口径。
    </div>
    <div v-else class="lab-scroll">
      <table>
        <thead>
          <tr>
            <th>#</th><th>组别</th><th>t / s</th><th>物体</th><th>v / m·s⁻¹</th><th>a / m·s⁻²</th>
            <th>x / m</th><th>y / m</th><th>E / J</th><th>p / kg·m·s⁻¹</th><th>ΣF / N</th><th>备注</th><th></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(r, i) in rows" :key="r.id" @click="jump(r.t, r.bodyId)">
            <td class="idx">{{ i + 1 }}</td>
            <td>{{ r.group }}</td>
            <td class="num">{{ r.t.toFixed(3) }}</td>
            <td>{{ r.bodyName }}</td>
            <td class="num">{{ r.v.toFixed(2) }}</td>
            <td class="num">{{ r.a.toFixed(2) }}</td>
            <td class="num">{{ r.x.toFixed(2) }}</td>
            <td class="num">{{ r.y.toFixed(2) }}</td>
            <td class="num">{{ r.e.toFixed(2) }}</td>
            <td class="num">{{ Math.hypot(r.px, r.py).toFixed(2) }}</td>
            <td class="num">{{ r.netF.toFixed(2) }}</td>
            <td @click.stop>
              <input class="note" :value="r.note" placeholder="现象 / 备注" @change="updateLabNote(r.id, ($event.target as HTMLInputElement).value)" />
            </td>
            <td @click.stop><button class="del" :aria-label="`删除第 ${i + 1} 行`" @click="removeLabRow(r.id)">×</button></td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style scoped>
.lab {
  flex: none;
  max-height: 220px;
  display: flex;
  flex-direction: column;
  background: var(--panel);
  border-top: 0.5px solid var(--line);
  min-height: 0;
}

.lab-head {
  flex: none;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 6px 12px;
  border-bottom: 0.5px solid var(--line);
  background: var(--panel-2);
}

.lab-title {
  font-size: 12px;
  color: var(--text-2);
}

.lab-title b {
  color: var(--text);
  font-variant-numeric: tabular-nums;
}

.group {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--text-3);
}

.group input {
  width: 80px;
  height: 24px;
  border: 0.5px solid var(--line);
  border-radius: 5px;
  padding: 0 6px;
  font-family: inherit;
  font-size: 11px;
  background: #fff;
  color: var(--text);
}

.lbtn {
  height: 24px;
  padding: 0 9px;
  border: 0.5px solid var(--line-strong);
  border-radius: 5px;
  background: var(--panel);
  color: var(--text-2);
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;
}

.lbtn.primary {
  background: var(--accent-soft);
  border-color: #b5d4f4;
  color: var(--accent);
}

.lbtn.on {
  background: #b45309;
  border-color: #b45309;
  color: #fff;
}

.lbtn:disabled {
  opacity: 0.4;
  cursor: default;
}

.lbtn.danger {
  color: #b91c1c;
}

.lab-empty {
  padding: 18px 14px;
  font-size: 12px;
  color: var(--text-3);
}

.lab-scroll {
  overflow: auto;
  min-height: 0;
}

table {
  width: 100%;
  border-collapse: collapse;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

th {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--panel-2);
  color: var(--text-3);
  font-weight: 500;
  text-align: left;
  padding: 5px 8px;
  white-space: nowrap;
  border-bottom: 0.5px solid var(--line);
}

td {
  padding: 3px 8px;
  border-bottom: 0.5px solid var(--line);
  color: var(--text-2);
  white-space: nowrap;
}

tbody tr {
  cursor: pointer;
}

tbody tr:hover td {
  background: var(--accent-soft);
}

.idx {
  color: var(--text-3);
}

.num {
  text-align: right;
}

.note {
  width: 150px;
  height: 22px;
  border: 0.5px solid transparent;
  border-radius: 4px;
  background: transparent;
  font-family: inherit;
  font-size: 11px;
  color: var(--text);
}

.note:hover,
.note:focus {
  border-color: var(--line);
  background: #fff;
  outline: none;
}

.del {
  border: none;
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
  font-size: 14px;
}
</style>
