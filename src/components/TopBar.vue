<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import {
  pause,
  play,
  redo,
  reset,
  serializeScene,
  setCoordTool,
  setDisplayFlag,
  setSmooth,
  setSnap,
  state,
  stepOnce,
  toggleAnalysis,
  undo,
} from '../store';
import { workspace } from '../workspace/WorkspaceManager';

const fileInput = ref<HTMLInputElement | null>(null);
const saveAsOpen = ref(false);
const saveAsTitle = ref('');
const view = workspace.view;

const activeTitle = computed(() => workspace.activeTab()?.title ?? '未命名实验');

function togglePlay() {
  if (state.running) pause();
  else play();
}

/** 顶栏改名在失焦 / 回车时提交，避免逐字触发自动保存 */
function onNameChange(event: Event) {
  const el = event.target as HTMLInputElement;
  const name = el.value.trim();
  if (name && view.activeId) void workspace.rename(view.activeId, name);
  else el.value = state.scene.meta.name;
}

function onFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  void workspace.importFile(file);
  input.value = '';
}

function openFilePicker() {
  fileInput.value?.click();
  view.fileMenuOpen = false;
}

function openSaveAs() {
  saveAsTitle.value = `${activeTitle.value} 另存`;
  saveAsOpen.value = true;
}

function confirmSaveAs() {
  saveAsOpen.value = false;
  void workspace.saveAs(saveAsTitle.value);
}

/** 旧版场景 JSON 仍可导出；主保存格式是 .physdemo */
function exportLegacyScene() {
  const blob = new Blob([serializeScene()], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${state.scene.meta.name || 'scene'}.json`;
  a.click();
  URL.revokeObjectURL(url);
  view.fileMenuOpen = false;
}

function openRecent(id: string) {
  void workspace.openExisting(id);
  view.fileMenuOpen = false;
}

function removeRecent(id: string) {
  void workspace.deleteDocument(id);
}

function closeMenu() {
  view.fileMenuOpen = false;
}

onMounted(() => window.addEventListener('click', closeMenu));
onBeforeUnmount(() => window.removeEventListener('click', closeMenu));
</script>

<template>
  <header class="topbar">
    <div class="brand">
      <span class="logo"></span>
      <span class="name">PhysicsDemo</span>
      <input
        :value="state.scene.meta.name"
        class="scene-name"
        spellcheck="false"
        title="当前实验名称（回车或失焦后生效，并同步标签标题）"
        @change="onNameChange"
        @keyup.enter="($event.target as HTMLInputElement).blur()"
      />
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
      <select
        :value="state.speed"
        class="speed"
        title="播放倍速"
        @change="setDisplayFlag('speed', Number(($event.target as HTMLSelectElement).value))"
      >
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
        <button :class="['seg-btn', { on: state.mode === 'junior' }]" @click="setDisplayFlag('mode', 'junior')">初中</button>
        <button :class="['seg-btn', { on: state.mode === 'senior' }]" @click="setDisplayFlag('mode', 'senior')">高中</button>
      </div>
      <button
        :class="['btn', { on: state.coordTool }]"
        title="在画布中单击定原点、拖动定 X 轴方向；Esc 取消"
        @click="setCoordTool(!state.coordTool)"
      >坐标系</button>
      <button :class="['btn', { on: state.showGrid }]" @click="setDisplayFlag('showGrid', !state.showGrid)">网格</button>
      <button :class="['btn', { on: state.showVectors }]" @click="setDisplayFlag('showVectors', !state.showVectors)">矢量</button>
      <button :class="['btn', { on: state.showTrail }]" @click="setDisplayFlag('showTrail', !state.showTrail)">轨迹</button>
      <button :class="['btn', { on: state.showImpacts }]" @click="setDisplayFlag('showImpacts', !state.showImpacts)" title="碰撞时的扩散圆环、放射线与碰撞前后速度读数">碰撞特效</button>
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
      <button class="btn" title="保存当前实验 (Ctrl+S)" @click="workspace.saveCurrent()">保存</button>
      <div class="file-wrap">
        <button class="btn" title="文件操作" @click.stop="view.fileMenuOpen = !view.fileMenuOpen">文件 ▾</button>
        <div v-if="view.fileMenuOpen" class="file-menu" @click.stop>
          <button class="mi" @click="workspace.saveAll()">全部保存</button>
          <button class="mi" @click="openSaveAs">另存为…</button>
          <div v-if="saveAsOpen" class="save-as">
            <input v-model="saveAsTitle" spellcheck="false" @keyup.enter="confirmSaveAs" />
            <button class="btn" @click="confirmSaveAs">确定</button>
          </div>
          <button class="mi" @click="openFilePicker">导入（新标签打开）</button>
          <button class="mi" @click="workspace.exportCurrent()">导出 .physdemo</button>
          <button class="mi" @click="exportLegacyScene">导出旧版场景 JSON</button>
          <div class="menu-sep"></div>
          <button class="mi" @click="workspace.setAutoSave(!view.autoSaveEnabled)">
            {{ view.autoSaveEnabled ? '暂停自动保存' : '开启自动保存' }}
          </button>
          <div class="menu-sep"></div>
          <div class="menu-label">最近打开的实验</div>
          <div v-if="!view.recent.length" class="menu-empty">暂无记录</div>
          <div v-for="m in view.recent.slice(0, 6)" :key="m.id" class="recent-row">
            <button class="recent-name" :title="`${m.title} · ${m.entityCount} 个对象`" @click="openRecent(m.id)">
              {{ m.title }}
            </button>
            <button class="recent-del" title="删除实验文件（打开的标签会阻止删除）" @click="removeRecent(m.id)">×</button>
          </div>
        </div>
      </div>
      <input ref="fileInput" type="file" accept=".physdemo,.json,application/json" hidden @change="onFile" />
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
  position: relative;
  z-index: 30;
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

.file-wrap {
  position: relative;
}

.file-menu {
  position: absolute;
  top: 30px;
  right: 0;
  z-index: 50;
  width: 246px;
  padding: 6px;
  background: var(--panel);
  border: 0.5px solid var(--line-strong);
  border-radius: 8px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.14);
}

.mi {
  display: block;
  width: 100%;
  padding: 6px 9px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--text-2);
  font-size: 12px;
  text-align: left;
  cursor: pointer;
  font-family: inherit;
}

.mi:hover {
  background: var(--accent-soft);
  color: var(--accent);
}

.menu-sep {
  height: 0.5px;
  background: var(--line);
  margin: 5px 2px;
}

.menu-label {
  font-size: 10px;
  color: var(--text-3);
  padding: 2px 9px 5px;
  letter-spacing: 0.04em;
}

.menu-empty {
  font-size: 11px;
  color: var(--text-3);
  padding: 2px 9px 6px;
}

.recent-row {
  display: flex;
  align-items: center;
  gap: 4px;
}

.recent-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--text-2);
  font-size: 12px;
  text-align: left;
  padding: 5px 9px;
  cursor: pointer;
  font-family: inherit;
}

.recent-name:hover {
  background: var(--accent-soft);
  color: var(--accent);
}

.recent-del {
  border: none;
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
  font-size: 14px;
  padding: 2px 6px;
}

.recent-del:hover {
  color: #c2410c;
}

.save-as {
  display: flex;
  gap: 4px;
  padding: 4px 6px 6px;
}

.save-as input {
  flex: 1;
  min-width: 0;
  height: 24px;
  font-size: 12px;
  padding: 0 6px;
  border: 0.5px solid var(--line);
  border-radius: 5px;
  font-family: inherit;
  color: var(--text);
}
</style>
