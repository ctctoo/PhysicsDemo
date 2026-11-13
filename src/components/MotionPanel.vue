<script setup lang="ts">
import { computed } from 'vue';
import { state, selectedBody } from '../store';
import { vlen, vangle } from '../physics-state';

const body = computed(() => selectedBody());
const frame = computed(() => state.frame);

const energy = computed(() => {
  const b = body.value;
  if (!b) return null;
  const v2 = b.velocity.x * b.velocity.x + b.velocity.y * b.velocity.y;
  const ek = 0.5 * b.mass * v2;
  const ep = b.mass * (frame.value?.gravity ?? 9.8) * b.position.y;
  return { ek, ep, sum: ek + ep };
});

const n = (v: number, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : '—');
const ang = (x: number, y: number) => {
  const a = vangle({ x, y });
  return a === null ? '—' : `${a.toFixed(0)}°`;
};
</script>

<template>
  <div class="motion-panel">
    <div class="mp-title">运动 <span v-if="body">· {{ body.name }}</span></div>
    <div v-if="!body" class="mp-empty">选中滑块或小球可查看这一帧的运动状态与能量。</div>

    <template v-else>
      <div class="mp-meta">
        t = <b>{{ n(frame?.timestamp ?? 0, 3) }} s</b>
        <span>第 {{ frame?.index ?? 0 }} 步 · Δt = {{ n((frame?.fixedStep ?? 1 / 240) * 1000, 2) }} ms</span>
      </div>

      <div class="mp-group">位置与姿态</div>
      <div class="kv">
        <span>位置 x / y</span><b>{{ n(body.position.x) }} , {{ n(body.position.y) }} m</b>
        <span>转角 θ</span><b>{{ n((body.rotation * 180) / Math.PI, 1) }}°</b>
        <span>角速度 ω</span><b>{{ n(body.angularVelocity, 2) }} rad/s</b>
      </div>

      <div class="mp-group">速度</div>
      <div class="kv">
        <span>v<sub>x</sub> / v<sub>y</sub></span><b>{{ n(body.velocity.x) }} , {{ n(body.velocity.y) }} m/s</b>
        <span>速率 |v|</span><b>{{ n(vlen(body.velocity)) }} m/s</b>
        <span>方向</span><b>{{ ang(body.velocity.x, body.velocity.y) }}</b>
      </div>

      <div class="mp-group">加速度 <small>由积分器前后速度差实测</small></div>
      <div class="kv">
        <span>a<sub>x</sub> / a<sub>y</sub></span><b>{{ n(body.acceleration.x) }} , {{ n(body.acceleration.y) }} m/s²</b>
        <span>大小 |a|</span><b>{{ n(vlen(body.acceleration)) }} m/s²</b>
        <span>a = ΣF / m</span><b>{{ n(vlen(body.theoreticalAcceleration)) }} m/s²</b>
      </div>

      <div class="mp-group">受力与能量</div>
      <div class="kv">
        <span>合力 ΣF<sub>x</sub> / ΣF<sub>y</sub></span><b>{{ n(body.netForce.x) }} , {{ n(body.netForce.y) }} N</b>
        <span>|ΣF|</span><b>{{ n(body.netMagnitude) }} N</b>
        <span>动能 E<sub>k</sub></span><b>{{ n(energy?.ek ?? 0) }} J</b>
        <span>重力势能 E<sub>p</sub></span><b>{{ n(energy?.ep ?? 0) }} J</b>
        <span>机械能 E</span><b>{{ n(energy?.sum ?? 0) }} J</b>
      </div>

      <div v-if="body.circular" class="mp-group">圆周运动</div>
      <div v-if="body.circular" class="kv">
        <span>半径 r</span><b>{{ n(body.circular.radius) }} m</b>
        <span>线速度 v</span><b>{{ n(body.circular.speed) }} m/s</b>
        <span>向心加速度 v²/r</span><b>{{ n(body.circular.speed ** 2 / Math.max(1e-6, body.circular.radius)) }} m/s²</b>
        <span>角速度 ω</span><b>{{ n(body.circular.omega) }} rad/s</b>
      </div>

      <div class="mp-note">
        所有数值与画布中的物体位置、受力箭头同源于当前冻结的物理快照；拖动时间轴时它们会一起变化。
      </div>
    </template>
  </div>
</template>

<style scoped>
.motion-panel {
  overflow-y: auto;
  padding: 0 0 16px;
  flex: 1;
  min-height: 0;
}

.mp-title {
  font-size: 12px;
  font-weight: 500;
  padding: 10px 12px 6px;
}

.mp-title span {
  color: var(--accent);
}

.mp-empty {
  padding: 4px 12px;
  font-size: 12px;
  color: var(--text-3);
  line-height: 1.7;
}

.mp-meta {
  font-size: 11px;
  color: var(--text-2);
  padding: 0 12px 6px;
  font-variant-numeric: tabular-nums;
}

.mp-meta span {
  color: var(--text-3);
  margin-left: 8px;
}

.mp-group {
  font-size: 11px;
  color: var(--text-3);
  padding: 10px 12px 4px;
  border-top: 0.5px solid var(--line);
  margin-top: 8px;
}

.mp-group small {
  font-size: 10px;
}

.kv {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 4px 8px;
  padding: 2px 12px 4px;
  font-size: 11px;
  color: var(--text-2);
}

.kv b {
  color: var(--text);
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  text-align: right;
}

.mp-note {
  font-size: 10px;
  color: var(--text-3);
  line-height: 1.6;
  padding: 10px 12px 0;
}
</style>
