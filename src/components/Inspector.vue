<script setup lang="ts">
import { computed, ref } from 'vue';
import { groupSelected, removeSelected, selectedEntity, state, ungroupSelected, updateParam, updateEntityParam, updateWorld, beginEdit, commitEdit, setParamLive, setTransformLive, setLinkEndBinding, withHistory } from '../store';
import { visibleFields, ENTITY_LABEL } from '../params';
import { num, bool, hasExplicitEnds, endBodyId } from '../scene';
import { bodyTag, effectiveFriction, effectiveRestitution, surfaceTag } from '../collision';
import MotionPanel from './MotionPanel.vue';
import ForcePanel from './ForcePanel.vue';
import CoordPanel from './CoordPanel.vue';
import ChartPanel from './ChartPanel.vue';

const entity = computed(() => selectedEntity());
const fields = computed(() => (entity.value ? visibleFields(entity.value.type, state.mode) : []));
const live = computed(() => (entity.value ? state.states[entity.value.id] : undefined));
const posX = computed(() => (live.value ? live.value.x : entity.value?.x ?? 0));
const posY = computed(() => (live.value ? live.value.y : entity.value?.y ?? 0));
const rotDeg = computed(() =>
  live.value ? (live.value.angle * 180) / Math.PI : entity.value?.rotation ?? 0
);

/**
 * 正在编辑的输入框。
 * 编辑期间把显示值"冻结"，输入框完全交给用户操作：
 * 否则 Vue 会把格式化后的值（toFixed / 归一化后的数字）回写，
 * 打断中间态输入——比如打 "2.5" 会被改成 "2.00"，后面的字符进不去。
 * 失焦后再恢复显示当前值。
 */
const draft = ref<{ id: string; text: string } | null>(null);

function beginText(id: string, current: string): void {
  draft.value = { id, text: current };
  beginEdit();
}

function endText(): void {
  draft.value = null;
  commitEdit();
}

function textOf(id: string, current: string): string {
  return draft.value?.id === id ? draft.value.text : current;
}

/**
 * 圆环的临界速度提示。
 * 物体是有半径的刚体，球心轨迹半径 L = R − r（内壁）/ R + r（外壁），
 * 与课本把物体当质点、直接用 R 的写法不同，这里把两个值都摆出来。
 */
const ringCritical = computed(() => {
  const e = entity.value;
  if (!e || e.type !== 'ring') return null;
  const R = num(e, 'radius', 1.2);
  const g = state.scene.world.gravity;
  const outer = String(e.params.wall ?? 'inner') === 'outer';

  let ballId: string | null = null;
  let r = 0.16;
  for (const o of state.scene.entities) {
    if (o.type !== 'ball' && o.type !== 'block') continue;
    const st = state.states[o.id];
    const px = st ? st.x : o.x;
    const py = st ? st.y : o.y;
    if (Math.hypot(px - e.x, py - e.y) < R) {
      ballId = o.id;
      r =
        o.type === 'ball'
          ? num(o, 'radius', 0.16)
          : Math.min(num(o, 'width', 0.45), num(o, 'height', 0.32)) / 2;
      break;
    }
  }

  const L = outer ? R + r : R - r;
  const v0 = outer ? Math.sqrt(g * L) : Math.sqrt(5 * g * L);
  return { ballId, v0, outer, L, R, g };
});

const ringHint = computed(() => {
  const c = ringCritical.value;
  if (!c) return null;
  if (c.outer) {
    return `桥顶最大速度 √(gL) = ${c.v0.toFixed(2)} m/s　L = R + r = ${c.L.toFixed(2)} m`;
  }
  return `过顶临界 v₀ = √(5gL) = ${c.v0.toFixed(2)} m/s　L = R − r = ${c.L.toFixed(2)} m\n课本按质点算 √(5gR) = ${Math.sqrt(5 * c.g * c.R).toFixed(2)} m/s`;
});

/** 一键把环内小球的初速设为「恰好过顶」临界值（内壁绳模型） */
function applyCriticalSpeed(): void {
  const c = ringCritical.value;
  if (!c || c.outer || !c.ballId) return;
  updateEntityParam(c.ballId, 'v0', Math.round(c.v0 * 100) / 100);
}

/**
 * 组件改名。
 * 原来用 v-model 直写实体：既绕过撤销栈，又没有长度上限，
 * 与顶栏改名（走 workspace.rename，截断 80 字）的行为不一致。
 */
function renameEntity(ev: Event): void {
  const el = ev.target as HTMLInputElement;
  const e = entity.value;
  if (!e) return;
  const name = el.value.trim().slice(0, 40);
  if (!name) {
    el.value = e.name;
    return;
  }
  if (name === e.name) {
    el.value = name;
    return;
  }
  withHistory(() => {
    e.name = name;
  });
  el.value = name;
}

/** 重力输入：空串 / 非法内容不写入物理世界，直接把输入框回填成当前值 */
function setGravity(ev: Event): void {
  const el = ev.target as HTMLInputElement;
  const raw = el.value.trim();
  const value = Number(raw);
  if (raw === '' || !Number.isFinite(value)) {
    el.value = String(state.scene.world.gravity);
    return;
  }
  updateWorld('gravity', value);
  el.value = String(state.scene.world.gravity);
}

/** 离散修改（按钮、下拉、勾选）：一次操作一条历史 */
function setParam(key: string, raw: string, kind: string) {
  if (kind === 'boolean') {
    updateParam(key, raw === 'true');
    return;
  }
  if (kind === 'number') {
    if (raw.trim() === '' || raw.endsWith('.')) return;
    const value = Number(raw);
    if (!Number.isFinite(value)) return;
    updateParam(key, value);
    return;
  }
  updateParam(key, raw);
}

/** 连续修改（滑杆拖动、逐字输入）：过程中不记历史，松开时统一入栈 */
function setParamContinuous(key: string, raw: string): void {
  // 草稿与输入框保持同步：绑定值就等于用户当前输入，
  // Vue 重渲染时就不会把 value 写回、打断正在输入的内容。
  if (draft.value?.id === 'p:' + key) draft.value.text = raw;
  if (raw.trim() === '' || raw.endsWith('.')) return;
  const value = Number(raw);
  if (!Number.isFinite(value)) return;
  setParamLive(key, value);
}

function setTransform(key: 'x' | 'y' | 'rotation', raw: string) {
  if (draft.value?.id === key) draft.value.text = raw;
  if (raw.trim() === '' || raw.endsWith('.')) return;
  const value = Number(raw);
  if (!Number.isFinite(value)) return;
  setTransformLive(key, value);
}

/**
 * 弹簧/绳两端的连接状态。
 * 让"这个端点到底接到哪儿了"在面板上一目了然：
 * 已接到刚体 / 已接到固定面 / 已固定在该点 / 自动吸附（附近有物体会被接住）。
 */
/** 弹簧测力计读数：弹簧/绳的当前张力与形变量，直接取当前帧的连接状态 */
const gauge = computed(() => {
  const e = entity.value;
  if (!e || (e.type !== 'spring' && e.type !== 'rope')) return null;
  const link = state.frame?.links?.[e.id];
  if (!link) return null;
  return {
    force: Math.abs(link.force),
    extension: link.extension,
    slack: link.slack,
    range: 50,
  };
});

const linkStatus = computed(() => {  const e = entity.value;
  if (!e || (e.type !== 'spring' && e.type !== 'rope')) return null;
  const view = state.linkViews[e.id];
  const explicit = hasExplicitEnds(e);
  const describe = (
    end: { kind: string; bodyId: string | null; near: boolean } | undefined,
    which: 'a' | 'b'
  ) => {
    if (!end) return '未连接';
    if (end.kind === 'body') {
      const target = state.scene.entities.find((o) => o.id === end.bodyId);
      return `已接到「${target?.name ?? '物体'}」`;
    }
    if (end.kind === 'surface') return '已接到固定面';
    if (explicit && !endBodyId(e, which)) return '已固定在该点';
    return end.near ? '自动吸附（附近有物体会被接住）' : '自由端（悬空）';
  };
  return {
    a: describe(view?.a, 'a'),
    b: describe(view?.b, 'b'),
  };
});

/** 可以连接的可动刚体（球 / 滑块），不含自身 */
const linkBodies = computed(() => {
  const self = entity.value;
  return state.scene.entities.filter((o) => (o.type === 'block' || o.type === 'ball') && o.id !== self?.id);
});

/** 端点连接方式：'auto' = 自动吸附，'' = 固定在该点，其余 = 跟随该物体 */
function endBinding(which: 'a' | 'b'): string {
  const e = entity.value;
  if (!e) return 'auto';
  return hasExplicitEnds(e) ? endBodyId(e, which) : 'auto';
}

function onEndBinding(which: 'a' | 'b', ev: Event): void {
  const value = (ev.target as HTMLSelectElement).value;
  setLinkEndBinding(which, value);
}

/**
 * 碰撞时实际生效的 μ 与 e。
 * "弹性系数算谁的"这个问题，靠文字说明不如直接把生效值摆出来。
 * 规则与物理层共用 src/collision.ts，保证面板显示的与仿真算的完全一致。
 */
const collisionTable = computed(() => {
  const e = entity.value;
  if (!e || (e.type !== 'block' && e.type !== 'ball')) return null;

  const self = bodyTag(
    num(e, 'friction', 0.3),
    num(e, 'restitution', e.type === 'ball' ? 0.65 : 0.12)
  );

  const rows: { label: string; mu: number; e: number }[] = [];
  for (const o of state.scene.entities) {
    if (o.id === e.id) continue;
    if (o.type === 'block' || o.type === 'ball') {
      const other = bodyTag(
        num(o, 'friction', 0.3),
        num(o, 'restitution', o.type === 'ball' ? 0.65 : 0.12)
      );
      rows.push({
        label: `撞「${o.name}」`,
        mu: effectiveFriction(self, other),
        e: effectiveRestitution(self, other),
      });
    } else if (
      o.type === 'track' || o.type === 'incline' || o.type === 'ground' ||
      o.type === 'wall' || o.type === 'belt' || o.type === 'arc' || o.type === 'valley' ||
      o.type === 'rough' || o.type === 'parabola' || o.type === 'stairs'
    ) {
      const other = surfaceTag(num(o, 'friction', 0.05));
      rows.push({
        label: `${ENTITY_LABEL[o.type]}「${o.name}」`,
        mu: effectiveFriction(self, other),
        e: effectiveRestitution(self, other),
      });
    } else if (o.type === 'bumper') {
      // 缓冲垫自带恢复系数：撞它时 e 取垫子的值，而不是物体的值
      const other = surfaceTag(
        num(o, 'friction', 0.2),
        0,
        false,
        o.id,
        o.name,
        num(o, 'restitution', 0.8)
      );
      rows.push({
        label: `${ENTITY_LABEL[o.type]}「${o.name}」`,
        mu: effectiveFriction(self, other),
        e: effectiveRestitution(self, other),
      });
    }
  }
  return rows;
});
</script>

<template>
  <aside class="panel inspector">
    <div class="tabs" role="tablist" aria-label="属性面板视图">
      <button
        v-for="t in [{ k: 'props', label: '属性' }, { k: 'motion', label: '运动' }, { k: 'force', label: '受力分析' }, { k: 'chart', label: '曲线' }]"
        :key="t.k"
        role="tab"
        :aria-selected="state.inspectorTab === t.k"
        :class="['tab', { on: state.inspectorTab === t.k }]"
        @click="state.inspectorTab = t.k as 'props' | 'motion' | 'force' | 'chart'"
      >{{ t.label }}</button>
    </div>

    <MotionPanel v-if="state.inspectorTab === 'motion'" />
    <ForcePanel v-else-if="state.inspectorTab === 'force'" />
    <ChartPanel v-else-if="state.inspectorTab === 'chart'" />
    <CoordPanel v-else-if="state.selectedCoordId" />
    <div v-else class="props-body">
    <div class="panel-title">属性</div>

    <div v-if="state.selectedIds.length > 1" class="multi">
      <span class="multi-count">已选 {{ state.selectedIds.length }} 个对象</span>
      <button class="btn" @click="groupSelected">编组</button>
      <button class="btn" @click="ungroupSelected">解组</button>
      <div class="multi-note">拖动 / 删除 / 复制作用于全组；Ctrl+G 编组，Ctrl+Shift+G 解组</div>
    </div>

    <template v-if="entity">
      <div class="head">
        <span class="dot" :style="{ background: entity.style.stroke }"></span>
        <input
          :value="entity.name"
          class="name-input"
          maxlength="40"
          aria-label="组件名称"
          @change="renameEntity"
          @keyup.enter="($event.target as HTMLInputElement).blur()"
        />
        <span class="type">{{ ENTITY_LABEL[entity.type] }}</span>
      </div>

      <div class="group">位置</div>
      <div v-if="entity.type === 'arc'" class="note">x / y 是圆心；半径、圆心角、开口朝向与自转角都在下方「参数」里调整，自转角可取任意角度</div>
      <div v-else-if="entity.type === 'valley'" class="note">x / y 是 V 形谷左端点；谷底由「半宽」「谷深」决定</div>
      <div v-else-if="entity.type === 'rough'" class="note">x / y 是粗糙段起点；长度与摩擦在「参数」里调整</div>
      <div v-else-if="entity.type === 'parabola'" class="note">x / y 是抛物线顶点；水平跨度与曲率系数在「参数」里调整</div>
      <div v-else-if="entity.type === 'stairs'" class="note">x / y 是最低一级台阶的左下端；级数、每级高宽在「参数」里调整</div>
      <div v-else-if="entity.type === 'bumper'" class="note">x / y 是缓冲垫中心；撞它的物体按垫子自己的恢复系数反弹</div>
      <div v-else-if="entity.type === 'pendulum'" class="note">x / y 是悬挂点；摆角从竖直向下量起，摆长与初始摆角在「参数」里调整</div>
      <div v-else-if="entity.type === 'efield'" class="note">x / y 是场区中心；只对带电荷量的物体施力（电荷量在物体属性里设置）。多个场区重叠时按叠加原理合成：E 矢量相加、B 代数和</div>
      <template v-if="entity.type === 'track'">
        <div class="note">位置由 {{ entity.points?.length ?? 0 }} 个控制点决定，拖动或方向键移动整条轨道</div>
      </template>
      <template v-else>
        <div class="field-row">
          <label>x</label>
          <input type="number" step="0.1" :value="textOf('x', posX.toFixed(2))" @focus="beginText('x', posX.toFixed(2))" @input="setTransform('x', ($event.target as HTMLInputElement).value)" @blur="endText()" />
          <span class="unit">m</span>
        </div>
        <div class="field-row">
          <label>y</label>
          <input type="number" step="0.1" :value="textOf('y', posY.toFixed(2))" @focus="beginText('y', posY.toFixed(2))" @input="setTransform('y', ($event.target as HTMLInputElement).value)" @blur="endText()" />
          <span class="unit">m</span>
        </div>
      </template>
      <div v-if="entity.type === 'block' && bool(entity, 'spin', false)" class="field-row">
        <label>朝向</label>
        <input type="number" step="1" :value="textOf('rotation', rotDeg.toFixed(1))" @focus="beginText('rotation', rotDeg.toFixed(1))" @input="setTransform('rotation', ($event.target as HTMLInputElement).value)" @blur="endText()" />
        <span class="unit">°</span>
      </div>
      <div v-if="entity.type === 'wall'" class="field-row">
        <label>朝向</label>
        <input type="number" step="1" :value="textOf('rotation', rotDeg.toFixed(1))" @focus="beginText('rotation', rotDeg.toFixed(1))" @input="setTransform('rotation', ($event.target as HTMLInputElement).value)" @blur="endText()" />
        <span class="unit">°</span>
      </div>

      <div class="divider"></div>
      <div class="group">参数</div>

      <div v-if="collisionTable && collisionTable.length && state.mode === 'senior'" class="eff">
        <div class="eff-title">碰撞时实际生效</div>
        <div class="eff-row eff-head">
          <span>对方</span><span>μ</span><span>e</span>
        </div>
        <div v-for="r in collisionTable" :key="r.label" class="eff-row">
          <span class="eff-label">{{ r.label }}</span>
          <span>{{ r.mu.toFixed(2) }}</span>
          <span>{{ r.e.toFixed(2) }}</span>
        </div>
        <div class="eff-note">
          固定面是刚体，只提供地面：e 取物体自身的值，μ 取接触面的值；两个物体相撞取 e 较大者、μ 取 √(μ₁μ₂)。
        </div>
      </div>

      <template v-for="f in fields" :key="f.key">
        <div class="field-row">
          <label :title="f.hint">{{ f.label }}</label>
          <select
            v-if="f.kind === 'select'"
            :value="entity.params[f.key]"
            @change="setParam(f.key, ($event.target as HTMLSelectElement).value, 'string')"
          >
            <option v-for="opt in f.options" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
          </select>
          <input
            v-else-if="f.kind === 'boolean'"
            type="checkbox"
            class="checkbox"
            :checked="!!entity.params[f.key]"
            @change="setParam(f.key, String(($event.target as HTMLInputElement).checked), 'boolean')"
          />
          <input
            v-else
            type="number"
            :min="f.min"
            :max="f.max"
            :step="f.step"
            :aria-label="f.label"
            :title="f.min !== undefined || f.max !== undefined ? `取值范围 ${f.min ?? '-∞'} ~ ${f.max ?? '+∞'}${f.unit ? ' ' + f.unit : ''}，超出会被自动裁剪` : undefined"
            :value="textOf('p:' + f.key, String(entity.params[f.key] ?? ''))"
            @focus="beginText('p:' + f.key, String(entity.params[f.key] ?? ''))"
            @input="setParamContinuous(f.key, ($event.target as HTMLInputElement).value)"
            @change="commitEdit"
            @blur="endText()"
          />
          <span class="unit">{{ f.kind === 'select' || f.kind === 'boolean' ? '' : f.unit }}</span>
        </div>
        <div v-if="f.kind === 'number'" class="slider-row">
          <input
            type="range"
            class="slider"
            :min="f.min"
            :max="f.max"
            :step="f.step"
            :aria-label="`${f.label}（滑杆）`"
            :value="entity.params[f.key]"
            @pointerdown="beginEdit"
            @input="setParamContinuous(f.key, ($event.target as HTMLInputElement).value)"
            @change="commitEdit"
          />
        </div>
        <div v-if="f.hint" class="note">{{ f.hint }}</div>
        <div v-if="f.key === 'restitution'" class="quick">
          <button class="chip" @click="setParam('restitution', '0', 'number')">不反弹 0</button>
          <button class="chip" @click="setParam('restitution', '0.12', 'number')">木块 0.12</button>
          <button class="chip" @click="setParam('restitution', '0.65', 'number')">弹性球 0.65</button>
          <button class="chip" @click="setParam('restitution', '1', 'number')">完全弹性 1</button>
        </div>
      </template>

      <template v-if="entity.type === 'spring' || entity.type === 'rope'">
        <div class="divider"></div>
        <div class="group">两端连接</div>
        <div class="field-row">
          <label>A 端</label>
          <select :value="endBinding('a')" @change="onEndBinding('a', $event)">
            <option value="auto">自动吸附</option>
            <option value="">固定在该点</option>
            <option v-for="o in linkBodies" :key="o.id" :value="o.id">跟随「{{ o.name }}」</option>
          </select>
        </div>
        <div class="field-row">
          <label>B 端</label>
          <select :value="endBinding('b')" @change="onEndBinding('b', $event)">
            <option value="auto">自动吸附</option>
            <option value="">固定在该点</option>
            <option v-for="o in linkBodies" :key="o.id" :value="o.id">跟随「{{ o.name }}」</option>
          </select>
        </div>
        <div class="note">
          也可以直接在画布上拖动两端的 A / B 圆点：拖到滑块或小球上会连上它，拖到空白处即固定在该点。
        </div>
      </template>

      <div v-if="linkStatus" class="note link-note">
        A 端：{{ linkStatus.a }}<br />
        B 端：{{ linkStatus.b }}
      </div>

      <div v-if="gauge" class="gauge">
        <div class="gauge-head">
          <span>测力计读数</span>
          <b>{{ gauge.force.toFixed(2) }} N</b>
        </div>
        <div class="gauge-bar"><i :style="{ width: `${Math.min(100, (gauge.force / gauge.range) * 100)}%` }"></i></div>
        <div class="gauge-foot">
          <span>形变 {{ (gauge.extension * 100).toFixed(1) }} cm</span>
          <span v-if="gauge.slack > 1e-4">松弛 {{ gauge.slack.toFixed(3) }} m</span>
          <span v-else>已绷紧</span>
        </div>
      </div>

      <div v-if="ringHint" class="note ring-note">{{ ringHint }}</div>
      <button
        v-if="ringCritical && !ringCritical.outer && ringCritical.ballId"
        class="mini-btn"
        title="把环内小球的初速度设为恰好通过最高点的临界值"
        @click="applyCriticalSpeed"
      >把环内小球初速设为临界值</button>

      <div v-if="entity.type === 'track'" class="note track-note">
        控制点 {{ entity.points?.length ?? 0 }} 个 · 拖动端点手柄改变形状<br />
        双击线段插入控制点，选中控制点后按 Delete 删除<br />
        端点拖到另一条轨道端点附近会自动吸附并焊接，配合顶部「平滑」消除接缝弹跳
      </div>

      <div class="divider"></div>
      <div class="field-row">
        <button class="btn danger" @click="removeSelected">删除该组件</button>
      </div>
    </template>

    <template v-else>
      <div class="group">全局</div>
      <div class="field-row">
        <label>重力 g</label>
        <input
          type="number"
          step="0.1"
          min="-50"
          max="50"
          :value="state.scene.world.gravity"
          aria-label="重力加速度"
          @change="setGravity"
        />
        <span class="unit">m/s²</span>
      </div>
      <div class="field-row g-quick">
        <span class="g-quick-label">快捷</span>
        <button
          class="chip"
          :class="{ on: state.scene.world.gravity === 9.8 }"
          @click="updateWorld('gravity', 9.8)"
        >9.8</button>
        <button
          class="chip"
          :class="{ on: state.scene.world.gravity === 10 }"
          title="课本常用 g=10 m/s²，数字与教材一致"
          @click="updateWorld('gravity', 10)"
        >10（课本）</button>
      </div>
      <div class="field-row">
        <label>固定步长</label>
        <span class="value">{{ (1 / 240).toFixed(4) }} s</span>
      </div>
      <div class="field-row">
        <label>模式</label>
        <span class="value">{{ state.mode === 'senior' ? '高中（全参数）' : '初中（基础参数）' }}</span>
      </div>
      <div class="divider"></div>
      <div class="hint">
        点击画布中的组件查看参数。<br /><br />
        初中模式下隐藏弹性、尺寸等进阶参数，避免课堂干扰；高中模式全量开放，用于临界条件探究。
      </div>
    </template>
    </div>
  </aside>
</template>

<style scoped>
.inspector {
  border-left: 0.5px solid var(--line);
  overflow: hidden;
  padding-bottom: 0;
}

.tabs {
  flex: none;
  display: flex;
  border-bottom: 0.5px solid var(--line);
  background: var(--panel-2);
}

.tab {
  flex: 1;
  height: 32px;
  font-size: 11px;
  font-family: inherit;
  color: var(--text-2);
  background: transparent;
  border: none;
  border-bottom: 2px solid transparent;
  cursor: pointer;
  white-space: nowrap;
}

.tab:hover {
  color: var(--accent);
}

.tab.on {
  color: var(--accent);
  border-bottom-color: var(--accent);
  background: var(--panel);
}

.props-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding-bottom: 12px;
}

.multi {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin: 0 12px 10px;
  padding: 8px 10px;
  border: 0.5px solid var(--line);
  border-radius: 6px;
  background: var(--hover);
}

.multi-count {
  font-size: 12px;
  font-weight: 500;
  color: var(--accent);
}

.multi-note {
  flex-basis: 100%;
  font-size: 11px;
  line-height: 1.5;
  color: var(--text-3);
}

.multi .btn {
  padding: 2px 8px;
  font-size: 11px;
}

.head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 12px 6px;
}

.dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
}

.name-input {
  flex: 1;
  min-width: 0;
  border: none;
  background: transparent;
  font-size: 13px;
  font-weight: 500;
  color: var(--text);
  padding: 2px 0;
  font-family: inherit;
}

.name-input:focus {
  outline: none;
  border-bottom: 0.5px solid var(--accent);
}

.type {
  font-size: 11px;
  color: var(--text-3);
  border: 0.5px solid var(--line);
  border-radius: 4px;
  padding: 1px 5px;
}

.group {
  font-size: 11px;
  color: var(--text-3);
  padding: 8px 12px 2px;
}

.value {
  font-size: 12px;
  color: var(--text);
}

.checkbox {
  width: 15px;
  height: 15px;
  accent-color: var(--accent);
  cursor: pointer;
  margin-left: auto;
  margin-right: 22px;
}

.note {
  font-size: 11px;
  color: var(--text-3);
  padding: 0 12px 4px 12px;
  line-height: 1.5;
}

.track-note {
  padding-top: 10px;
  line-height: 1.7;
}

.ring-note {
  padding-top: 10px;
  line-height: 1.7;
  color: var(--accent);
  white-space: pre-line;
}

.link-note {
  padding-top: 10px;
  line-height: 1.7;
}

.gauge {
  margin: 8px 12px 4px;
  padding: 9px 10px;
  border: 0.5px solid var(--line);
  border-radius: 7px;
  background: var(--panel-2);
}

.gauge-head,
.gauge-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  color: var(--text-3);
}

.gauge-head b {
  font-size: 14px;
  color: var(--text);
  font-variant-numeric: tabular-nums;
}

.gauge-bar {
  height: 6px;
  margin: 6px 0;
  border-radius: 999px;
  background: #e7e4da;
  overflow: hidden;
}

.gauge-bar i {
  display: block;
  height: 100%;
  background: linear-gradient(90deg, #0f6e56, #b45309);
  transition: width 0.1s linear;
}

.quick {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 2px 12px 6px;
}

.slider-row {
  padding: 0 12px 2px 12px;
}

.slider {
  width: 100%;
  height: 14px;
  margin: 0;
  accent-color: var(--accent);
  cursor: pointer;
}

.slider::-webkit-slider-thumb {
  width: 12px;
  height: 12px;
  cursor: grab;
}

.eff {
  margin: 4px 12px 8px;
  padding: 7px 8px;
  border: 0.5px solid var(--line);
  border-radius: 6px;
  background: var(--panel-2);
}

.eff-title {
  font-size: 11px;
  color: var(--text-2);
  margin-bottom: 4px;
}

.eff-row {
  display: grid;
  grid-template-columns: 1fr 34px 34px;
  align-items: center;
  font-size: 11px;
  color: var(--text);
  line-height: 1.7;
}

.eff-row > span:not(.eff-label) {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.eff-head {
  color: var(--text-3);
  border-bottom: 0.5px solid var(--line);
  margin-bottom: 2px;
  padding-bottom: 2px;
}

.eff-label {
  color: var(--text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.eff-note {
  margin-top: 5px;
  padding-top: 4px;
  border-top: 0.5px solid var(--line);
  font-size: 10px;
  line-height: 1.5;
  color: var(--text-3);
}

.chip {
  flex: 1 1 calc(50% - 3px);
  height: 22px;
  font-size: 11px;
  color: var(--text-2);
  background: var(--panel-2);
  border: 0.5px solid var(--line);
  border-radius: 5px;
  cursor: pointer;
  font-family: inherit;
  white-space: nowrap;
}

.chip:hover {
  color: var(--accent);
  border-color: #b5d4f4;
  background: var(--accent-soft);
}

.danger {
  color: #a32d2d;
  border-color: #f0d5d5;
  width: 100%;
  justify-content: center;
}

.danger:hover {
  background: #fcebeb;
  border-color: #e2b5b5;
  color: #a32d2d;
}

.chip.on {
  color: var(--accent);
  border-color: var(--accent);
  background: var(--accent-soft);
  font-weight: 600;
}

.g-quick {
  align-items: center;
  gap: 6px;
}

.g-quick-label {
  font-size: 11px;
  color: var(--text-3);
}

.g-quick .chip {
  flex: 0 0 auto;
  padding: 0 10px;
}

.mini-btn {
  display: block;
  width: calc(100% - 24px);
  margin: 2px 12px 8px;
  height: 26px;
  font-size: 11px;
  font-family: inherit;
  color: var(--accent);
  background: var(--accent-soft);
  border: 0.5px solid #b5d4f4;
  border-radius: 6px;
  cursor: pointer;
}

.mini-btn:hover {
  border-color: var(--accent);
}
</style>
