<script setup lang="ts">
import { computed, ref } from 'vue';
import {
  beginEdit,
  commitEdit,
  patchCoordinateSystem,
  removeCoordinateSystem,
  selectCoord,
  selectedCoordinateSystem,
  state,
} from '../store';
import { degrees, localToWorld, radians, worldToLocal, type LengthUnit } from '../coordinates';
import type { CoordinateSystemType } from '../coordinates';

const cs = computed(() => selectedCoordinateSystem());
const testWorld = ref({ x: 1, y: 1 });
const testLocal = ref({ x: 1, y: 1 });

/** 能被「随物体运动」跟随的物体：有独立刚体的那几类（单摆的摆球由组件内部生成，不在此列） */
const FOLLOWABLE = new Set(['block', 'ball', 'wedge']);
const bodies = computed(() =>
  state.scene.entities.filter((e) => FOLLOWABLE.has(e.type)).map((e) => ({ id: e.id, name: e.name }))
);

function setAttachedBody(ev: Event): void {
  const id = (ev.target as HTMLSelectElement).value;
  patchCoordinateSystem({ attachedBodyId: id || undefined });
}

/** 输入框清空时会短暂出现 NaN，避免把 NaN 渲染到读数里 */
const safePoint = (p: { x: number; y: number }) => ({
  x: Number.isFinite(p.x) ? p.x : 0,
  y: Number.isFinite(p.y) ? p.y : 0,
});
const localOfTest = computed(() => (cs.value ? worldToLocal(safePoint(testWorld.value), cs.value) : { x: 0, y: 0 }));
const worldOfTest = computed(() => (cs.value ? localToWorld(safePoint(testLocal.value), cs.value) : { x: 0, y: 0 }));
const roundTrip = computed(() => (cs.value ? worldToLocal(worldOfTest.value, cs.value) : { x: 0, y: 0 }));

const val = (ev: Event): string => (ev.target as HTMLInputElement).value;
const checked = (ev: Event): boolean => (ev.target as HTMLInputElement).checked;

/**
 * 数值输入的中间态草稿。
 * 这里过去用 `num()` 把非法输入一律当 0：清空输入框再输入 "1.2" 的瞬间，
 * 坐标系原点会被写到 (0,0)，画布跟着闪一下。现在非法内容不写模型，
 * 失焦后由草稿清理把输入框回填成真实值。
 */
const draft = ref<Record<string, string>>({});

function textOf(key: string, model: string): string {
  return draft.value[key] ?? model;
}

function beginNum(key: string, model: string): void {
  draft.value = { ...draft.value, [key]: model };
  beginEdit();
}

function parseNum(raw: string): number | null {
  if (raw.trim() === '' || raw.endsWith('.')) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function liveNum(key: string, ev: Event, apply: (n: number) => void): void {
  const raw = val(ev);
  draft.value = { ...draft.value, [key]: raw };
  const n = parseNum(raw);
  if (n === null) return;
  apply(n);
}

function endNum(key: string): void {
  if (!(key in draft.value)) return;
  const next = { ...draft.value };
  delete next[key];
  draft.value = next;
  commitEdit();
}

function setName(ev: Event) {
  patchCoordinateSystem({ name: val(ev) });
}
const applyOriginX = (n: number) => {
  if (cs.value) patchCoordinateSystem({ origin: { x: n, y: cs.value.origin.y } }, false);
};
const applyOriginY = (n: number) => {
  if (cs.value) patchCoordinateSystem({ origin: { x: cs.value.origin.x, y: n } }, false);
};
const applyRotation = (n: number) => patchCoordinateSystem({ rotation: radians(n) }, false);
const applyAxisLength = (n: number) =>
  patchCoordinateSystem({ display: { axisLength: Math.max(0.2, Math.min(12, n)) } }, false);
const applyTick = (n: number) => patchCoordinateSystem({ scale: { tickInterval: Math.max(0.01, n) } }, false);

function setUnit(ev: Event) {
  patchCoordinateSystem({ scale: { unit: val(ev) as LengthUnit } });
}
function setType(ev: Event) {
  patchCoordinateSystem({ type: val(ev) as CoordinateSystemType });
}
function switchCoord(ev: Event) {
  selectCoord(val(ev));
}
function toggle(key: 'visible' | 'showTicks' | 'showValues' | 'showGrid' | 'showLabels' | 'showOrigin', ev: Event) {
  patchCoordinateSystem({ display: { [key]: checked(ev) } });
}
const fmt = (v: number) => v.toFixed(3);
</script>

<template>
  <div v-if="cs" class="coord-panel">
    <div class="panel-title">坐标系属性</div>
    <div class="row">
      <label>当前坐标系</label>
      <select :value="cs.id" aria-label="当前坐标系" @change="switchCoord">
        <option v-for="c in state.scene.coordinateSystems ?? []" :key="c.id" :value="c.id">
          {{ c.name }} · {{ degrees(c.rotation).toFixed(0) }}°
        </option>
      </select>
    </div>

    <div class="group">基本信息</div>
    <div class="row">
      <label>名称</label>
      <input :value="cs.name" aria-label="坐标系名称" @change="setName" />
    </div>
    <div class="row">
      <label>类型</label>
      <select :value="cs.type" aria-label="坐标系类型" @change="setType">
        <option value="global">全局直角坐标系</option>
        <option value="rotated">自定义旋转坐标系</option>
        <option value="attached">随物体运动</option>
      </select>
    </div>
    <template v-if="cs.type === 'attached'">
      <div class="row">
        <label>跟随物体</label>
        <select :value="cs.attachedBodyId ?? ''" aria-label="跟随物体" @change="setAttachedBody">
          <option value="">（未选择）</option>
          <option v-for="b in bodies" :key="b.id" :value="b.id">{{ b.name }}</option>
        </select>
      </div>
      <div class="note">
        原点跟随所选物体；X 轴沿「物体相对旋转中心」的径向、Y 轴自动沿切向 —— 适合圆周运动。<br />
        旋转中心取下方填写的原点位置（切回全局坐标系时也用它）。
        <template v-if="!bodies.length">当前场景还没有可跟随的物体。</template>
      </div>
    </template>

    <div class="group">原点位置（世界坐标，m）</div>
    <div class="row two">
      <div>
        <label>X</label>
        <input
          type="number"
          step="0.1"
          aria-label="原点 X"
          :value="textOf('originX', fmt(cs.origin.x))"
          @focus="beginNum('originX', fmt(cs.origin.x))"
          @input="liveNum('originX', $event, applyOriginX)"
          @blur="endNum('originX')"
        />
      </div>
      <div>
        <label>Y</label>
        <input
          type="number"
          step="0.1"
          aria-label="原点 Y"
          :value="textOf('originY', fmt(cs.origin.y))"
          @focus="beginNum('originY', fmt(cs.origin.y))"
          @input="liveNum('originY', $event, applyOriginY)"
          @blur="endNum('originY')"
        />
      </div>
    </div>

    <div class="group">坐标轴方向</div>
    <div class="row">
      <label>旋转角 θ</label>
      <input
        type="number"
        step="1"
        aria-label="旋转角"
        :value="textOf('rotation', degrees(cs.rotation).toFixed(1))"
        @focus="beginNum('rotation', degrees(cs.rotation).toFixed(1))"
        @input="liveNum('rotation', $event, applyRotation)"
        @blur="endNum('rotation')"
      />
    </div>
    <div class="note">当前 {{ degrees(cs.rotation).toFixed(1) }}°；X 轴蓝、Y 轴绿（逆时针 90°）。拖动旋转手柄可直接改，Shift 吸附 15°。</div>
    <div class="row">
      <label>轴显示长度</label>
      <input
        type="number"
        step="0.5"
        min="0.2"
        max="12"
        aria-label="轴显示长度"
        :value="textOf('axisLength', String(cs.display.axisLength))"
        @focus="beginNum('axisLength', String(cs.display.axisLength))"
        @input="liveNum('axisLength', $event, applyAxisLength)"
        @blur="endNum('axisLength')"
      />
    </div>

    <div class="group">坐标显示</div>
    <label class="check"><input type="checkbox" :checked="cs.display.visible" @change="toggle('visible', $event)" />显示坐标系</label>
    <label class="check"><input type="checkbox" :checked="cs.display.showTicks" @change="toggle('showTicks', $event)" />显示刻度</label>
    <label class="check"><input type="checkbox" :checked="cs.display.showValues" @change="toggle('showValues', $event)" />显示数值</label>
    <label class="check"><input type="checkbox" :checked="cs.display.showGrid" @change="toggle('showGrid', $event)" />显示辅助网格</label>
    <label class="check"><input type="checkbox" :checked="cs.display.showLabels" @change="toggle('showLabels', $event)" />显示坐标轴名称</label>
    <label class="check"><input type="checkbox" :checked="cs.display.showOrigin" @change="toggle('showOrigin', $event)" />标注原点 O</label>

    <div class="group">单位与比例</div>
    <div class="row">
      <label>长度单位</label>
      <select :value="cs.scale.unit" aria-label="长度单位" @change="setUnit">
        <option value="m">m</option>
        <option value="cm">cm</option>
        <option value="mm">mm</option>
      </select>
    </div>
    <div class="row">
      <label>每格代表</label>
      <input
        type="number"
        step="0.1"
        min="0.01"
        aria-label="每格代表的世界单位"
        :value="textOf('tick', String(cs.scale.tickInterval))"
        @focus="beginNum('tick', String(cs.scale.tickInterval))"
        @input="liveNum('tick', $event, applyTick)"
        @blur="endNum('tick')"
      />
    </div>
    <div class="note">每格按世界单位（米）存储，长度单位只影响标签文字；轴的显示长度是视觉属性，与坐标数值无关。</div>

    <div class="group">双向坐标换算（实时校验）</div>
    <div class="row two">
      <div><label>世界 X</label><input type="number" step="0.1" v-model.number="testWorld.x" /></div>
      <div><label>世界 Y</label><input type="number" step="0.1" v-model.number="testWorld.y" /></div>
    </div>
    <div class="calc">→ 局部 ({{ fmt(localOfTest.x) }}, {{ fmt(localOfTest.y) }})</div>
    <div class="row two">
      <div><label>局部 X</label><input type="number" step="0.1" v-model.number="testLocal.x" /></div>
      <div><label>局部 Y</label><input type="number" step="0.1" v-model.number="testLocal.y" /></div>
    </div>
    <div class="calc">→ 世界 ({{ fmt(worldOfTest.x) }}, {{ fmt(worldOfTest.y) }})</div>
    <div class="calc">往返还原 ({{ fmt(roundTrip.x) }}, {{ fmt(roundTrip.y) }})</div>

    <button class="danger" @click="removeCoordinateSystem()">删除坐标系</button>
    <div class="note">坐标系是标注实体，不参与碰撞与物理计算；Esc 取消选择，Delete 删除。当前共 {{ state.scene.coordinateSystems?.length ?? 0 }} 个坐标系。</div>
  </div>
</template>

<style scoped>
.coord-panel { padding: 12px; overflow-y: auto; }
.panel-title { font-size: 13px; font-weight: 500; margin-bottom: 10px; }
.group { font-size: 11px; color: var(--text-3); margin: 14px 0 6px; border-top: 0.5px solid var(--line); padding-top: 8px; }
.row { display: flex; align-items: center; gap: 8px; margin: 6px 0; }
.row label { font-size: 12px; color: var(--text-2); width: 84px; flex: none; }
.row input, .row select { flex: 1; min-width: 0; height: 26px; font-size: 12px; font-family: inherit; border: 0.5px solid var(--line-strong); border-radius: 5px; padding: 0 6px; background: #fff; color: var(--text); }
.row.two { gap: 8px; }
.row.two > div { display: flex; align-items: center; gap: 6px; flex: 1; min-width: 0; }
.row.two label { width: 44px; }
.check { display: flex; align-items: center; gap: 7px; font-size: 12px; margin: 5px 0; color: var(--text-2); }
.note { font-size: 11px; color: var(--text-3); line-height: 1.6; margin: 6px 0; }
.calc { font-size: 11px; color: var(--text-2); font-family: var(--font-mono, monospace); margin: 4px 0 8px 90px; }
.danger { margin-top: 14px; width: 100%; height: 28px; font-size: 12px; font-family: inherit; color: #A32D2D; background: #FCEBEB; border: 0.5px solid #F09595; border-radius: 6px; cursor: pointer; }
</style>
