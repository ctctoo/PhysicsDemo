<script setup lang="ts">
import { state, stepOnce, toggleAnalysis, togglePlay, setDisplayFlag } from '../store';

async function toggleFullscreen(): Promise<void> {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch {
    state.status = '当前环境不允许全屏';
  }
}
</script>

<template>
  <header class="player-bar">
    <span class="brand">
      <i></i>
      PhysicsDemo 演示
    </span>
    <span class="name">{{ state.scene.meta.name || '未命名实验' }}</span>
    <div class="controls">
      <button class="pbtn primary" @click="togglePlay">{{ state.running ? '暂停' : '播放' }}</button>
      <button class="pbtn" :disabled="state.running" @click="stepOnce">单步</button>
      <button :class="['pbtn', { on: state.fbd.enabled }]" @click="toggleAnalysis">受力</button>
      <select
        class="pspeed"
        :value="state.speed"
        @change="setDisplayFlag('speed', Number(($event.target as HTMLSelectElement).value))"
      >
        <option :value="0.1">0.1x</option>
        <option :value="0.25">0.25x</option>
        <option :value="0.5">0.5x</option>
        <option :value="1">1x</option>
        <option :value="2">2x</option>
        <option :value="4">4x</option>
      </select>
      <button class="pbtn" @click="toggleFullscreen">全屏</button>
    </div>
  </header>
</template>

<style scoped>
.player-bar {
  flex: none;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 16px;
  background: #1f2937;
  color: #f9fafb;
}

.brand {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  color: #d1d5db;
}

.brand i {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: #34d399;
}

.name {
  font-size: 15px;
  font-weight: 500;
  max-width: 42vw;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.controls {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 6px;
}

.pbtn,
.pspeed {
  height: 32px;
  padding: 0 12px;
  border: 1px solid rgba(255, 255, 255, 0.22);
  border-radius: 7px;
  background: rgba(255, 255, 255, 0.06);
  color: #f3f4f6;
  font-family: inherit;
  font-size: 13px;
  cursor: pointer;
}

.pbtn.primary {
  background: #2563eb;
  border-color: #2563eb;
}

.pbtn.on {
  background: #f9fafb;
  color: #111827;
}

.pbtn:disabled {
  opacity: 0.4;
}

.pspeed {
  background: #111827;
  padding: 0 4px;
}
</style>
