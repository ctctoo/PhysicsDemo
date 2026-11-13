<script setup lang="ts">
import { computed, ref } from 'vue';
import { patchCoordinateSystem, removeCoordinateSystem, selectCoord, selectedCoordinateSystem, state } from '../store';
import { degrees, localToWorld, radians, worldToLocal, type LengthUnit } from '../coordinates';
import type { CoordinateSystemType } from '../coordinates';

const cs = computed(() => selectedCoordinateSystem());
const testWorld = ref({ x: 1, y: 1 });
const testLocal = ref({ x: 1, y: 1 });

/** 输入框清空时会短暂出现 NaN，避免把 NaN 渲染到读数里 */
const safePoint = (p: { x: number; y: number }) => ({
  x: Number.isFinite(p.x) ? p.x : 0,
  y: Number.isFinite(p.y) ? p.y : 0,
});
const localOfTest = computed(() => (cs.value ? worldToLocal(safePoint(testWorld.value), cs.value) : { x: 0, y: 0 }));
const worldOfTest = computed(() => (cs.value ? localToWorld(safePoint(testLocal.value), cs.value) : { x: 0, y: 0 }));
const roundTrip = computed(() => (cs.value ? worldToLocal(worldOfTest.value, cs.value) : { x: 0, y: 0 }));

const val = (ev: Event): string => (ev.target as HTMLInputElement).value;
const num = (v: string): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const checked = (ev: Event): boolean => (ev.target as HTMLInputElement).checked;

function setName(ev: Event) {
  patchCoordinateSystem({ name: val(ev) });
}
function setOrigin(axis: 'x' | 'y', ev: Event) {
  const c = cs.value;
  if (!c) return;
  patchCoordinateSystem({ origin: { x: axis === 'x' ? num(val(ev)) : c.origin.x, y: axis === 'y' ? num(val(ev)) : c.origin.y } });
}
function setRotation(ev: Event) {
  patchCoordinateSystem({ rotation: radians(num(val(ev))) });
}
function setAxisLength(ev: Event) {
  patchCoordinateSystem({ display: { axisLength: Math.max(0.2, Math.min(12, num(val(ev)))) } });
}
function setTick(ev: Event) {
  patchCoordinateSystem({ scale: { tickInterval: Math.max(0.01, num(val(ev))) } });
}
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
      <select :value="cs.id" @change="switchCoord">
        <option v-for="c in state.scene.coordinateSystems ?? []" :key="c.id" :value="c.id">
          {{ c.name }} · {{ degrees(c.rotation).toFixed(0) }}°
        </option>
      </select>
    </div>

    <div class="group">基本信息</div>
    <div class="row">
      <label>名称</label>
      <input :value="cs.name" @change="setName" />
    </div>
    <div class="row">
      <label>类型</label>
      <select :value="cs.type" @change="setType">
        <option value="global">全局直角坐标系</option>
        <option value="rotated">自定义旋转坐标系</option>
        <option value="attached">随物体运动（预留，暂不生效）</option>
      </select>
    </div>

    <div class="group">原点位置（世界坐标，m）</div>
    <div class="row two">
      <div><label>X</label><input type="number" step="0.1" :value="fmt(cs.origin.x)" @change="setOrigin('x', $event)" /></div>
      <div><label>Y</label><input type="number" step="0.1" :value="fmt(cs.origin.y)" @change="setOrigin('y', $event)" /></div>
    </div>

    <div class="group">坐标轴方向</div>
    <div class="row">
      <label>旋转角 θ</label>
      <input type="number" step="1" :value="degrees(cs.rotation).toFixed(1)" @change="setRotation" />
    </div>
    <div class="note">当前 {{ degrees(cs.rotation).toFixed(1) }}°；X 轴蓝、Y 轴绿（逆时针 90°）。拖动旋转手柄可直接改，Shift 吸附 15°。</div>
    <div class="row">
      <label>轴显示长度</label>
      <input type="number" step="0.5" min="0.2" max="12" :value="cs.display.axisLength" @change="setAxisLength" />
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
      <select :value="cs.scale.unit" @change="setUnit">
        <option value="m">m</option>
        <option value="cm">cm</option>
        <option value="mm">mm</option>
      </select>
    </div>
    <div class="row">
      <label>每格代表</label>
      <input type="number" step="0.1" min="0.01" :value="cs.scale.tickInterval" @change="setTick" />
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
