<script setup lang="ts">
import { ref } from 'vue';
import { loadScene, pause, play, redo, reset, serializeScene, setCoordTool, setSmooth, setSnap, state, stepOnce, toggleAnalysis, undo } from '../store';

const fileInput = ref<HTMLInputElement | null>(null);

function togglePlay() {
  if (state.running) pause();
  else play();
}

function saveFile() {
  const blob = new Blob([serializeScene()], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${state.scene.meta.name || 'scene'}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

function openFile() {
  fileInput.value?.click();
}

async function onFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  try {
    loadScene(await file.text());
  } catch (err) {
    state.status = `载入失败：${(err as Error).message}`;
  }
  input.value = '';
}
</script>

<template>
  <header class="topbar">
    <div class="brand">
      <span class="logo"></span>
      <span class="name">PhysicsDemo</span>
      <input v-model="state.scene.meta.name" class="scene-name" spellcheck="false" />
    </div>

    <div class="controls">
      <button class="btn primary" @click="togglePlay">{{ state.running ? '暂停' : '播放' }}</button>
      <button class="btn" title="前进一个物理步长 (.)" @click="stepOnce">单步</button>
      <button
        :class="['btn', { on: state.fbd.enabled }]"
        title="冻结实验并进入受力分析 (F)；运行中点击物体也会自动暂停"
        @click="toggleAnalysis"
      >受力</button>
      <button class="btn" @click="reset">重置</button>
      <select v-model.number="state.speed" class="speed" title="播放倍速">
        <option :value="0.25">0.25x</option>
        <option :value="0.5">0.5x</option>
        <option :value="1">1x</option>
        <option :value="2">2x</option>
      </select>
      <span class="sep"></span>
      <button class="btn" :disabled="state.undoCount === 0" title="撤销 (Ctrl+Z)" @click="undo">撤销</button>
      <button class="btn" :disabled="state.redoCount === 0" title="重做 (Ctrl+Shift+Z)" @click="redo">重做</button>
    </div>

    <div class="right">
      <div class="seg">
        <button :class="['seg-btn', { on: state.mode === 'junior' }]" @click="state.mode = 'junior'">初中</button>
        <button :class="['seg-btn', { on: state.mode === 'senior' }]" @click="state.mode = 'senior'">高中</button>
      </div>
      <button
        :class="['btn', { on: state.coordTool }]"
        title="在画布中单击定原点、拖动定 X 轴方向；Esc 取消"
        @click="setCoordTool(!state.coordTool)"
      >坐标系</button>
      <button :class="['btn', { on: state.showGrid }]" @click="state.showGrid = !state.showGrid">网格</button>
      <button :class="['btn', { on: state.showVectors }]" @click="state.showVectors = !state.showVectors">矢量</button>
      <button :class="['btn', { on: state.showTrail }]" @click="state.showTrail = !state.showTrail">轨迹</button>
      <span class="sep"></span>
      <button
        :class="['btn', { on: state.snap }]"
        title="拖动轨道端点时自动对齐到相邻轨道端点"
        @click="setSnap(!state.snap)"
      >吸附</button>
      <button
        :class="['btn', { on: state.smooth }]"
        title="拼接处用圆弧过渡，小球经过不弹跳"
        @click="setSmooth(!state.smooth)"
      >平滑</button>
      <button class="btn" @click="saveFile">保存</button>
      <button class="btn" @click="openFile">打开</button>
      <input ref="fileInput" type="file" accept="application/json" hidden @change="onFile" />
      <span class="status">{{ state.status }}</span>
    </div>
  </header>
</template>

<style scoped>
.topbar {
  height: 44px;
  flex: none;
  display: flex;
  align-items: center;
  gap: 18px;
  padding: 0 14px;
  background: var(--panel);
  border-bottom: 0.5px solid var(--line);
}

.brand {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.logo {
  width: 14px;
  height: 14px;
  border-radius: 50%;
  border: 2px solid var(--accent);
  display: inline-block;
}

.name {
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
}

.scene-name {
  font-size: 12px;
  color: var(--text-2);
  border: none;
  border-left: 0.5px solid var(--line);
  padding: 2px 6px;
  background: transparent;
  font-family: inherit;
  width: 190px;
  border-radius: 0 4px 4px 0;
}

.scene-name:hover {
  background: var(--panel-2);
}

.scene-name:focus {
  outline: none;
  background: var(--panel-2);
  color: var(--text);
}

.btn:disabled {
  opacity: 0.35;
  cursor: default;
}

.btn:disabled:hover {
  color: var(--text-2);
  border-color: var(--line-strong);
}

.controls {
  display: flex;
  align-items: center;
  gap: 6px;
}

.speed {
  height: 26px;
  font-size: 12px;
  border: 0.5px solid var(--line-strong);
  border-radius: 6px;
  background: #fff;
  color: var(--text-2);
  padding: 0 4px;
  font-family: inherit;
}

.right {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 6px;
}

.seg {
  display: flex;
  border: 0.5px solid var(--line-strong);
  border-radius: 6px;
  overflow: hidden;
}

.seg-btn {
  height: 26px;
  padding: 0 10px;
  font-size: 12px;
  border: none;
  background: var(--panel);
  color: var(--text-2);
  cursor: pointer;
  font-family: inherit;
}

.seg-btn.on {
  background: var(--text);
  color: #fff;
}

.status {
  font-size: 11px;
  color: var(--text-3);
  margin-left: 4px;
  white-space: nowrap;
  max-width: 130px;
  overflow: hidden;
  text-overflow: ellipsis;
}

@media (max-width: 1400px) {
  .status {
    display: none;
  }
}

@media (max-width: 1200px) {
  .brand .name {
    display: none;
  }
  .scene-name {
    width: 120px;
  }
}

.sep {
  width: 0.5px;
  height: 16px;
  background: var(--line-strong);
  margin: 0 2px;
}
</style>
