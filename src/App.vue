<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue';
import TopBar from './components/TopBar.vue';
import Palette from './components/Palette.vue';
import StageCanvas from './components/StageCanvas.vue';
import Inspector from './components/Inspector.vue';
import TimelineBar from './components/TimelineBar.vue';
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

onMounted(() => {
  raf = requestAnimationFrame(frame);
  window.addEventListener('keydown', onKey);
});

onBeforeUnmount(() => {
  cancelAnimationFrame(raf);
  window.removeEventListener('keydown', onKey);
});
</script>

<template>
  <div class="app">
    <TopBar />
    <div class="app-body">
      <Palette />
      <StageCanvas />
      <Inspector />
    </div>
    <TimelineBar />
  </div>
</template>
