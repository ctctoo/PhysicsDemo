<script setup lang="ts">
import { computed } from 'vue';
import { markDirty, state, selectedBody, selectedEntity } from '../store';
import { resolveFrame, decompose, effectiveScale, fmtAngle, fmtSigned, dominantContactLabel, MAX_ARROW_PX } from '../analysis';
import { vlen, FORCE_META } from '../physics-state';
import type { AppliedForce, CoordKind, FbdView } from '../physics-state';

const body = computed(() => selectedBody());
const frame = computed(() => state.frame);
const entity = computed(() => selectedEntity());
const forces = computed<AppliedForce[]>(() => body.value?.forces ?? []);
const coord = computed(() => (body.value ? resolveFrame(body.value, state.fbd.coord) : null));
const contacts = computed(() => body.value?.contacts ?? []);
const links = computed(() => Object.values(frame.value?.links ?? {}));
const scaleNow = computed(() =>
  effectiveScale(frame.value, state.selectedId, state.fbd.autoScale, state.fbd.vectorScale)
);

const selectedForce = computed(
  () => forces.value.find((f) => f.id === state.fbd.selectedForceId) ?? forces.value[0] ?? null
);
const decomposition = computed(() =>
  selectedForce.value && coord.value ? decompose(selectedForce.value.vector, coord.value) : null
);
const netDecomposition = computed(() =>
  body.value && coord.value ? decompose(body.value.netForce, coord.value) : null
);

const views: { key: FbdView; label: string; title: string }[] = [
  { key: 'actual', label: '真实受力', title: '只画实际作用在物体上的力' },
  { key: 'decompose', label: '力的分解', title: '把选中的力投影到当前坐标系' },
  { key: 'net', label: '合力分析', title: '画所有力的矢量和与 a = ΣF/m' },
];
const coords: { key: CoordKind; label: string }[] = [
  { key: 'auto', label: '自动' },
  { key: 'world', label: 'x / y' },
  { key: 'tangent', label: '切向 / 法向' },
  { key: 'radial', label: '径向 / 切向' },
];

/**
 * 面板上的开关是直接写 state.fbd 的（v-model），不走 setDisplayFlag：
 * 画布靠 watch 重绘没问题，但这些配置不会触发脏标记 → 下次保存丢配置。
 * 所有控件在 change 时统一补一次标脏。
 */
function persistFbd(): void {
  markDirty('display');
}

function chooseView(key: FbdView): void {
  state.fbd.view = key;
  if (key === 'decompose' && !state.fbd.selectedForceId && forces.value.length) {
    state.fbd.selectedForceId = forces.value[0].id;
  }
  persistFbd();
}

function chooseForce(id: string): void {
  state.fbd.selectedForceId = id;
  state.fbd.view = 'decompose';
  state.fbd.showComponents = true;
  persistFbd();
}

function setShowValues(v: boolean): void {
  state.fbd.showValues = v;
  state.fbd.showLabels = v;
  persistFbd();
}

function setCoord(v: string): void {
  state.fbd.coord = v as CoordKind;
  persistFbd();
}

const n = (v: number, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : '—');
</script>

<template>
  <div class="force-panel">
    <div class="fp-title">受力分析 <span v-if="body">· {{ body.name }}</span></div>

    <div v-if="!body" class="fp-empty">
      <template v-if="!entity">先在画布中选中一个滑块或小球。</template>
      <template v-else>「{{ entity.name }}」不是可受力分析的刚体。请选择滑块或小球。</template>
      <div class="fp-empty-sub">运行实验 → 点击暂停（或直接点击物体）→ 选中物体即可查看这一瞬间的全部受力。</div>
    </div>

    <template v-else>
      <div class="fp-meta">
        <span>t = <b>{{ n(frame?.timestamp ?? 0, 3) }} s</b></span>
        <span>m = <b>{{ n(body.mass, 2) }} kg</b></span>
        <span class="fp-state" :class="{ paused: !state.running }">{{ state.running ? '运行中' : '已冻结' }}</span>
      </div>

      <div class="fp-group">分析视图</div>
      <div class="seg3">
        <button
          v-for="v in views"
          :key="v.key"
          :class="['seg3-btn', { on: state.fbd.view === v.key }]"
          :aria-pressed="state.fbd.view === v.key"
          :title="v.title"
          @click="chooseView(v.key)"
        >{{ v.label }}</button>
      </div>

      <div class="fp-group">受力列表 <span class="fp-count">{{ forces.length }} 个力</span></div>
      <div class="force-list">
        <button
          v-for="f in forces"
          :key="f.id"
          :class="['force-row', { picked: selectedForce?.id === f.id }]"
          :title="`点击分解 ${f.label}`"
          @click="chooseForce(f.id)"
        >
          <span class="f-sym" :style="{ color: FORCE_META[f.type].color }">{{ f.symbol }}</span>
          <span class="f-name">{{ f.label }}<em v-if="f.sourceLabel"> · {{ f.sourceLabel }}</em></span>
          <span class="f-val">{{ n(f.magnitude) }}<small> N</small></span>
          <span class="f-ang">{{ fmtAngle(f) }}</span>
        </button>
        <div v-if="!forces.length" class="fp-empty-sub">当前时刻没有记录到作用力。</div>
      </div>
      <div v-if="state.fbd.view === 'decompose'" class="fp-tip">点击上方某个力，画布会画出它在当前坐标系下的两个分量。</div>

      <div class="fp-group">运动状态</div>
      <div class="kv">
        <span>速度 v</span><b>{{ n(vlen(body.velocity)) }} m/s</b>
        <span>加速度 a<small>（积分器实测）</small></span><b>{{ n(vlen(body.acceleration)) }} m/s²</b>
        <span>合力 ΣF</span><b>{{ n(body.netMagnitude) }} N</b>
        <span>a = ΣF / m</span><b>{{ n(vlen(body.theoreticalAcceleration)) }} m/s²</b>
        <span>接触状态</span><b>{{ dominantContactLabel(body) }}</b>
      </div>

      <div class="fp-group">力的分解</div>
      <div class="coord-row">
        <span>坐标系</span>
        <select :value="state.fbd.coord" aria-label="受力分解使用的坐标系" @change="setCoord(($event.target as HTMLSelectElement).value)">
          <option v-for="c in coords" :key="c.key" :value="c.key">{{ c.label }}</option>
        </select>
      </div>
      <div class="frame-name">{{ coord?.label }}</div>
      <div v-if="decomposition" class="kv">
        <span>{{ selectedForce?.symbol }} · {{ coord?.e1Symbol }}</span><b>{{ fmtSigned(decomposition.c1) }} N</b>
        <span>{{ selectedForce?.symbol }} · {{ coord?.e2Symbol }}</span><b>{{ fmtSigned(decomposition.c2) }} N</b>
        <span>ΣF · {{ coord?.e1Symbol }}</span><b>{{ fmtSigned(netDecomposition?.c1 ?? 0) }} N</b>
        <span>ΣF · {{ coord?.e2Symbol }}</span><b>{{ fmtSigned(netDecomposition?.c2 ?? 0) }} N</b>
      </div>
      <div class="formula">
        <div v-for="(f, i) in coord?.formulas ?? []" :key="i">{{ f }}</div>
      </div>
      <div class="fp-note">{{ coord?.note }}</div>
      <div v-if="coord?.kind === 'radial'" class="fp-note strong">
        ΣFᵣ = −m·v²/r = {{ n(-(body.mass * (body.circular?.speed ?? 0) ** 2) / Math.max(1e-6, body.circular?.radius ?? 1)) }} N
        （指向圆心，是合力的效果，不是多出来的一种力）
      </div>

      <div class="fp-group">接触与约束</div>
      <div class="contact-list">
        <div v-for="c in contacts" :key="c.id" class="contact-row">
          <span>{{ c.otherLabel }}</span>
          <span>N {{ n(c.normalForce) }} N</span>
          <span>f {{ n(c.frictionForce) }} N</span>
        </div>
        <div v-if="!contacts.length" class="fp-empty-sub">无接触（空中）：不显示支持力与接触摩擦力。</div>
        <div v-for="l in links" :key="l.id" class="contact-row">
          <span>
            {{ l.type === 'spring' ? '弹簧' : l.slack > 0.02 ? '绳（松弛）' : '绳 / 杆' }}
          </span>
          <span v-if="l.type === 'spring'">Δx {{ fmtSigned(l.extension, 3) }} m</span>
          <span v-else>{{ l.slack > 0.02 ? `松弛 ${l.slack.toFixed(2)} m` : '绷紧' }}</span>
          <span v-if="l.type === 'spring'">F {{ fmtSigned(l.force) }} N</span>
          <span v-else>T {{ Math.abs(l.force).toFixed(2) }} N</span>
        </div>
      </div>

      <div class="fp-group">画布显示</div>
      <label class="sw"><input type="checkbox" v-model="state.fbd.showAllForces" @change="persistFbd" /><span>显示全部力</span></label>
      <label class="sw"><input type="checkbox" v-model="state.fbd.showNet" @change="persistFbd" /><span>显示合力</span></label>
      <label class="sw"><input type="checkbox" v-model="state.fbd.showComponents" @change="persistFbd" /><span>显示力的分解</span></label>
      <label class="sw"><input type="checkbox" v-model="state.fbd.showAxes" @change="persistFbd" /><span>显示切向与法向坐标系</span></label>
      <label class="sw">
        <input type="checkbox" :checked="state.fbd.showValues" @change="setShowValues(($event.target as HTMLInputElement).checked)" />
        <span>显示力的数值与角度</span>
      </label>
      <label class="sw"><input type="checkbox" v-model="state.fbd.autoScale" @change="persistFbd" /><span>矢量比例：自动</span></label>
      <div class="scale-row">
        <input
          type="range"
          min="0.2"
          max="24"
          step="0.2"
          :disabled="state.fbd.autoScale"
          :aria-label="state.fbd.autoScale ? '矢量比例（自动模式下不可调，取消上面的自动勾选后可手动设置）' : '矢量比例，每牛顿多少像素'"
          v-model.number="state.fbd.vectorScale"
          @change="persistFbd"
        />
        <span>{{ n(scaleNow, 1) }}<small> px/N{{ state.fbd.autoScale ? ' · 自动' : '' }}</small></span>
      </div>
      <!-- 禁用原因就地说明：原来只有滑杆置灰，原因藏在下方长文里 -->
      <div v-if="state.fbd.autoScale" class="fp-note">自动比例已开启：取消上面「矢量比例：自动」后即可手动调整 px/N。</div>
      <div class="fp-note">
        矢量比例以「屏幕像素 / 牛顿」为单位，与物理世界的米→像素比例完全独立：缩放画布只改变箭头起点，长度不变。
        超过 {{ MAX_ARROW_PX }} px 上限时整体按比例缩短（各力之间的长度比保持不变）。
      </div>
    </template>
  </div>
</template>

<style scoped>
.force-panel {
  overflow-y: auto;
  padding: 0 0 16px;
  flex: 1;
  min-height: 0;
}

.fp-title {
  font-size: 12px;
  font-weight: 500;
  color: var(--text);
  padding: 10px 12px 6px;
}

.fp-title span {
  color: var(--accent);
}

.fp-empty {
  padding: 8px 12px;
  font-size: 12px;
  color: var(--text-2);
  line-height: 1.7;
}

.fp-empty-sub {
  font-size: 11px;
  color: var(--text-3);
  line-height: 1.6;
  padding: 4px 0;
}

.fp-meta {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 11px;
  color: var(--text-2);
  padding: 0 12px 4px;
  flex-wrap: wrap;
}

.fp-meta b {
  font-variant-numeric: tabular-nums;
  color: var(--text);
}

.fp-state {
  margin-left: auto;
  border: 0.5px solid var(--line);
  border-radius: 4px;
  padding: 1px 5px;
  color: #1d9e75;
}

.fp-state.paused {
  color: var(--warn);
  background: #fdf3e7;
  border-color: #f0dcc0;
}

.fp-group {
  font-size: 11px;
  color: var(--text-3);
  padding: 12px 12px 4px;
  border-top: 0.5px solid var(--line);
  margin-top: 8px;
}

.fp-count {
  float: right;
}

.seg3 {
  display: flex;
  gap: 4px;
  padding: 0 12px;
}

.seg3-btn {
  flex: 1;
  height: 26px;
  font-size: 11px;
  font-family: inherit;
  border: 0.5px solid var(--line-strong);
  border-radius: 5px;
  background: var(--panel);
  color: var(--text-2);
  cursor: pointer;
  white-space: nowrap;
}

.seg3-btn:hover {
  border-color: var(--accent);
}

.seg3-btn.on {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;
}

.force-list {
  padding: 2px 12px 0;
}

.force-row {
  width: 100%;
  display: grid;
  grid-template-columns: 22px 1fr auto 40px;
  align-items: center;
  gap: 6px;
  padding: 5px 6px;
  border: 0.5px solid transparent;
  border-radius: 5px;
  background: transparent;
  font-family: inherit;
  font-size: 11px;
  color: var(--text-2);
  text-align: left;
  cursor: pointer;
}

.force-row:hover {
  background: var(--panel-2);
}

.force-row.picked {
  border-color: #b5d4f4;
  background: var(--accent-soft);
}

.f-sym {
  font-size: 13px;
  font-weight: 600;
  text-align: center;
}

.f-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.f-name em {
  font-style: normal;
  color: var(--text-3);
}

.f-val {
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
  font-variant-numeric: tabular-nums;
}

.f-val small {
  font-weight: 400;
  color: var(--text-3);
  font-size: 10px;
}

.f-ang {
  text-align: right;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}

.fp-tip {
  font-size: 10px;
  color: var(--accent);
  padding: 4px 12px 0;
  line-height: 1.5;
}

.kv {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 3px 8px;
  padding: 2px 12px 4px;
  font-size: 11px;
  color: var(--text-2);
}

.kv span small {
  color: var(--text-3);
  font-size: 10px;
}

.kv b {
  color: var(--text);
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  text-align: right;
}

.coord-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 2px 12px;
  font-size: 11px;
  color: var(--text-2);
}

.coord-row select {
  flex: 1;
  height: 24px;
  font-size: 11px;
  font-family: inherit;
  border: 0.5px solid var(--line);
  border-radius: 5px;
  background: #fff;
  color: var(--text);
  padding: 0 4px;
}

.frame-name {
  font-size: 11px;
  color: var(--accent);
  padding: 6px 12px 2px;
}

.formula {
  margin: 4px 12px 0;
  padding: 7px 8px;
  border: 0.5px solid var(--line);
  border-radius: 6px;
  background: var(--panel-2);
  font-size: 11px;
  color: var(--text);
  line-height: 1.8;
  font-variant-numeric: tabular-nums;
}

.fp-note {
  font-size: 10px;
  color: var(--text-3);
  line-height: 1.6;
  padding: 6px 12px 0;
}

.fp-note.strong {
  color: var(--warn);
}

.contact-list {
  padding: 2px 12px 0;
}

.contact-row {
  display: grid;
  grid-template-columns: 1fr auto auto;
  gap: 8px;
  font-size: 11px;
  color: var(--text-2);
  line-height: 1.9;
  font-variant-numeric: tabular-nums;
}

.contact-row span:first-child {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sw {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 3px 12px;
  font-size: 11px;
  color: var(--text-2);
  cursor: pointer;
}

.sw input {
  width: 14px;
  height: 14px;
  accent-color: var(--accent);
  margin: 0;
}

.scale-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 2px 12px 0;
}

.scale-row input {
  flex: 1;
  accent-color: var(--accent);
  cursor: pointer;
}

.scale-row input:disabled {
  opacity: 0.4;
  cursor: default;
}

.scale-row span {
  width: 102px;
  flex: none;
  text-align: right;
  font-size: 11px;
  color: var(--text);
  font-variant-numeric: tabular-nums;
}

.scale-row small {
  color: var(--text-3);
  font-size: 10px;
}
</style>
