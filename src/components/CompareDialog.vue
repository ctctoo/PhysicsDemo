<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { state, setCompare } from '../store';
import { visibleFields } from '../params';
import { applyPatch, runScene, type CompareMetrics } from '../compare';

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ (e: 'close'): void }>();

const candidates = computed(() =>
  state.scene.entities.filter((e) => e.type === 'block' || e.type === 'ball')
);
const entityId = ref('');
const fieldKey = ref('mass');
const aValue = ref(1);
const bValue = ref(2);
const seconds = ref(3);
const busy = ref(false);
const resultA = ref<CompareMetrics | null>(null);
const resultB = ref<CompareMetrics | null>(null);

const entity = computed(() => state.scene.entities.find((e) => e.id === entityId.value) ?? null);
const fields = computed(() => {
  const e = entity.value;
  if (!e) return [];
  return visibleFields(e.type, state.mode).filter((f) => f.kind === 'number');
});

watch(
  () => props.open,
  (open) => {
    if (!open) return;
    if (!entityId.value || !candidates.value.some((e) => e.id === entityId.value)) {
      entityId.value = candidates.value[0]?.id ?? '';
    }
    const e = entity.value;
    if (e && !fields.value.some((f) => f.key === fieldKey.value)) {
      fieldKey.value = fields.value.find((f) => f.key === 'mass')?.key ?? fields.value[0]?.key ?? '';
    }
    syncValue();
  }
);

watch([entityId, fieldKey], syncValue);

function syncValue(): void {
  const e = entity.value;
  const key = fieldKey.value;
  if (!e || !key) return;
  const current = Number(e.params[key] ?? 0);
  aValue.value = current;
  bValue.value = Number((current * 2 || current + 1).toFixed(3));
  resultA.value = null;
  resultB.value = null;
}

function run(): void {
  const e = entity.value;
  if (!e || !fieldKey.value) return;
  busy.value = true;
  resultA.value = null;
  resultB.value = null;
  const patchA = { [e.id]: { [fieldKey.value]: aValue.value } };
  const patchB = { [e.id]: { [fieldKey.value]: bValue.value } };
  // 让浏览器先画出「计算中」，再同步跑两段仿真
  window.setTimeout(() => {
    try {
      resultA.value = runScene(applyPatch(state.scene, patchA), seconds.value, e.id, `A · ${fieldKey.value}=${aValue.value}`);
      resultB.value = runScene(applyPatch(state.scene, patchB), seconds.value, e.id, `B · ${fieldKey.value}=${bValue.value}`);
      setCompare({ a: patchA, b: patchB });
    } finally {
      busy.value = false;
    }
  }, 30);
}

function close(): void {
  emit('close');
}
</script>

<template>
  <div v-if="open" class="compare-mask" @click.self="close">
    <section class="compare" role="dialog" aria-label="A/B 参数对照">
      <header>
        <h3>参数对照 · 控制变量</h3>
        <button class="x" aria-label="关闭" @click="close">×</button>
      </header>

      <div v-if="!candidates.length" class="empty">场景里还没有滑块或小球。</div>
      <template v-else>
        <div class="grid">
          <label>物体
            <select v-model="entityId">
              <option v-for="e in candidates" :key="e.id" :value="e.id">{{ e.name }}</option>
            </select>
          </label>
          <label>变量
            <select v-model="fieldKey">
              <option v-for="f in fields" :key="f.key" :value="f.key">{{ f.label }} ({{ f.unit }})</option>
            </select>
          </label>
          <label>A 值
            <input v-model.number="aValue" type="number" step="0.1" />
          </label>
          <label>B 值
            <input v-model.number="bValue" type="number" step="0.1" />
          </label>
          <label>对照时长
            <span class="dur"><input v-model.number="seconds" type="number" min="0.2" max="20" step="0.5" /> s</span>
          </label>
          <button class="run" :disabled="busy" @click="run">{{ busy ? '计算中…' : '运行 A / B' }}</button>
        </div>

        <table v-if="resultA && resultB">
          <thead><tr><th>末态</th><th>A</th><th>B</th><th>差值 (B−A)</th></tr></thead>
          <tbody>
            <tr><td>速率 v / m·s⁻¹</td><td>{{ resultA.v.toFixed(3) }}</td><td>{{ resultB.v.toFixed(3) }}</td><td>{{ (resultB.v - resultA.v).toFixed(3) }}</td></tr>
            <tr><td>位置 x / m</td><td>{{ resultA.x.toFixed(3) }}</td><td>{{ resultB.x.toFixed(3) }}</td><td>{{ (resultB.x - resultA.x).toFixed(3) }}</td></tr>
            <tr><td>位置 y / m</td><td>{{ resultA.y.toFixed(3) }}</td><td>{{ resultB.y.toFixed(3) }}</td><td>{{ (resultB.y - resultA.y).toFixed(3) }}</td></tr>
            <tr><td>机械能 E / J</td><td>{{ resultA.e.toFixed(3) }}</td><td>{{ resultB.e.toFixed(3) }}</td><td>{{ (resultB.e - resultA.e).toFixed(3) }}</td></tr>
            <tr><td>合力 ΣF / N</td><td>{{ resultA.netF.toFixed(3) }}</td><td>{{ resultB.netF.toFixed(3) }}</td><td>{{ (resultB.netF - resultA.netF).toFixed(3) }}</td></tr>
          </tbody>
        </table>
        <p v-else class="note">改一个参数、其余不变，从 t=0 各跑一次；结果只读，不改当前实验。</p>
      </template>
    </section>
  </div>
</template>

<style scoped>
.compare-mask {
  position: fixed;
  inset: 0;
  z-index: 90;
  background: rgba(20, 20, 18, 0.35);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
}

.compare {
  width: min(620px, 94vw);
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
  margin-bottom: 10px;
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

.grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
  align-items: end;
}

label {
  display: grid;
  gap: 4px;
  font-size: 11px;
  color: var(--text-3);
}

select,
input {
  height: 30px;
  border: 0.5px solid var(--line-strong);
  border-radius: 6px;
  padding: 0 7px;
  font-family: inherit;
  font-size: 12px;
  color: var(--text);
  background: #fff;
}

.dur {
  display: flex;
  align-items: center;
  gap: 4px;
}

.dur input {
  width: 70px;
}

.run {
  height: 30px;
  border: none;
  border-radius: 6px;
  background: var(--accent);
  color: #fff;
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
}

.run:disabled {
  opacity: 0.6;
}

table {
  width: 100%;
  border-collapse: collapse;
  margin-top: 14px;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

th,
td {
  padding: 6px 8px;
  border-bottom: 0.5px solid var(--line);
  text-align: right;
}

th:first-child,
td:first-child {
  text-align: left;
  color: var(--text-2);
}

th {
  color: var(--text-3);
  font-weight: 500;
  background: var(--panel-2);
}

.note,
.empty {
  font-size: 11px;
  color: var(--text-3);
  line-height: 1.7;
  margin: 12px 0 0;
}
</style>
