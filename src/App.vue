<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import TopBar from './components/TopBar.vue';
import DocumentTabBar from './components/DocumentTabBar.vue';
import Palette from './components/Palette.vue';
import StageCanvas from './components/StageCanvas.vue';
import Inspector from './components/Inspector.vue';
import TimelineBar from './components/TimelineBar.vue';
import { workspace } from './workspace/WorkspaceManager';
import {
  cancelCoordDraft,
  copySelected,
  deleteSelectedVertex,
  fixedStep,
  nudgeSelected,
  pasteClipboard,
  pause,
  play,
  redo,
  removeSelected,
  reset,
  seekToTime,
  selectCoord,
  state,
  stepOnce,
  tick,
  toggleAnalysis,
  undo,
} from './store';

let raf = 0;
let last = 0;
const toast = ref('');
let toastTimer: ReturnType<typeof setTimeout> | null = null;
const view = workspace.view;

function frame(now: number) {
  if (!last) last = now;
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  tick(dt);
  raf = requestAnimationFrame(frame);
}

function onKey(ev: KeyboardEvent) {
  const tag = (ev.target as HTMLElement | null)?.tagName ?? '';
  const typing = tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA';

  const mod = ev.ctrlKey || ev.metaKey;
  if (mod && ev.key.toLowerCase() === 's') {
    ev.preventDefault();
    if (ev.shiftKey) void workspace.saveAll();
    else void workspace.saveCurrent();
    return;
  }
  if (mod && ev.key.toLowerCase() === 'z') {
    ev.preventDefault();
    if (ev.shiftKey) redo();
    else undo();
    return;
  }
  if (mod && ev.key.toLowerCase() === 'y') {
    ev.preventDefault();
    redo();
    return;
  }
  if (typing) return;

  if (mod && ev.key.toLowerCase() === 'c') {
    ev.preventDefault();
    copySelected();
    return;
  }
  if (mod && ev.key.toLowerCase() === 'v') {
    ev.preventDefault();
    pasteClipboard();
    return;
  }

  if (ev.code === 'Space') {
    ev.preventDefault();
    if (state.running) pause();
    else play();
    return;
  }
  if (ev.key === 'f' || ev.key === 'F') {
    ev.preventDefault();
    toggleAnalysis();
    return;
  }
  if (ev.key === '.') {
    ev.preventDefault();
    stepOnce();
    return;
  }
  if (ev.key === ',') {
    ev.preventDefault();
    seekToTime(Math.max(0, state.time - fixedStep()), true);
    return;
  }
  if (ev.key === 'Delete' || ev.key === 'Backspace') {
    ev.preventDefault();
    if (!deleteSelectedVertex()) removeSelected();
    return;
  }
  if (ev.key === 'Escape') {
    if (state.coordDraft || state.coordTool) cancelCoordDraft();
    else if (state.selectedCoordId) selectCoord(null);
    else if (state.selectedVertex !== null) state.selectedVertex = null;
    else state.selectedId = null;
    return;
  }
  if (ev.key.startsWith('Arrow')) {
    ev.preventDefault();
    const step = ev.shiftKey ? 0.5 : 0.1;
    const dx = ev.key === 'ArrowLeft' ? -step : ev.key === 'ArrowRight' ? step : 0;
    const dy = ev.key === 'ArrowDown' ? -step : ev.key === 'ArrowUp' ? step : 0;
    nudgeSelected(dx, dy);
    return;
  }
  if (ev.key === 'r' || ev.key === 'R') reset();
}

function onVisibility() {
  if (document.visibilityState === 'hidden') void workspace.flushAll();
}

function onBeforeUnload() {
  // 会话信息是同步的；完整文档写入是 best-effort（浏览器卸载不等待 Promise）
  workspace.persistSession();
  void workspace.flushAll();
}

function onPageHide() {
  workspace.persistSession();
  void workspace.flushAll();
  workspace.recovery.markCleanExit();
}

watch(
  () => view.notice,
  (text) => {
    if (!text) return;
    toast.value = text;
    if (toastTimer !== null) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.value = '';
      toastTimer = null;
    }, 3800);
  }
);

onMounted(() => {
  raf = requestAnimationFrame(frame);
  window.addEventListener('keydown', onKey);
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('beforeunload', onBeforeUnload);
  window.addEventListener('pagehide', onPageHide);
  void workspace.init();
});

onBeforeUnmount(() => {
  cancelAnimationFrame(raf);
  window.removeEventListener('keydown', onKey);
  document.removeEventListener('visibilitychange', onVisibility);
  window.removeEventListener('beforeunload', onBeforeUnload);
  window.removeEventListener('pagehide', onPageHide);
  if (toastTimer !== null) clearTimeout(toastTimer);
});
</script>

<template>
  <div class="app">
    <TopBar />
    <DocumentTabBar />
    <div v-if="view.recoveryTitle" class="recovery">
      <span>检测到上次未正常退出，可从最近一次有效检查点恢复「{{ view.recoveryTitle }}」。</span>
      <button class="btn" @click="workspace.recover()">恢复检查点</button>
      <button class="btn" @click="workspace.dismissRecovery()">忽略</button>
    </div>
    <div class="app-body">
      <Palette />
      <StageCanvas />
      <Inspector />
    </div>
    <TimelineBar />
    <div v-if="toast" class="toast">{{ toast }}</div>
  </div>
</template>

<style scoped>
.recovery {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 14px;
  background: #fff7ed;
  border-bottom: 0.5px solid #fed7aa;
  color: #9a3412;
  font-size: 12px;
}

.recovery span {
  flex: 1;
}

.toast {
  position: fixed;
  bottom: 58px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 80;
  max-width: 70vw;
  padding: 8px 14px;
  border-radius: 7px;
  background: rgba(44, 44, 42, 0.92);
  color: #fff;
  font-size: 12px;
  line-height: 1.5;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.18);
  pointer-events: none;
}
</style>
