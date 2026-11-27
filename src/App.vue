<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import TopBar from './components/TopBar.vue';
import PresentationBar from './components/PresentationBar.vue';
import PlayerBar from './components/PlayerBar.vue';
import DocumentTabBar from './components/DocumentTabBar.vue';
import Palette from './components/Palette.vue';
import StageCanvas from './components/StageCanvas.vue';
import Inspector from './components/Inspector.vue';
import TimelineBar from './components/TimelineBar.vue';
import LabDrawer from './components/LabDrawer.vue';
import HelpOverlay from './components/HelpOverlay.vue';
import { isHandled, isInteractiveTarget, isTypingTarget } from './keyboard';
import { annotation, clearAnnotations } from './annotation';
import { startLoop } from './loop';
import { workspace } from './workspace/WorkspaceManager';
import { onDesktopMenu, onDesktopOpenFile } from './platform/desktop';
import { isPlayerMode } from './player';
import {
  bumpRender,
  cancelCoordDraft,
  copySelected,
  deleteSelectedVertex,
  dismissStepCard,
  enterPresentation,
  exitPresentation,
  fixedStep,
  groupSelected,
  nudgeSelected,
  pasteClipboard,
  pause,
  play,
  redo,
  removeSelected,
  reset,
  seekToTime,
  select,
  selectMany,
  selectCoord,
  state,
  stepOnce,
  tick,
  toggleAnalysis,
  undo,
  ungroupSelected,
} from './store';

let stopLoop: (() => void) | null = null;
let last = 0;
const toast = ref('');
const toastSeq = ref(0);
const helpOpen = ref(false);
let toastTimer: ReturnType<typeof setTimeout> | null = null;
const view = workspace.view;

function frame(now: number) {
  if (!last) last = now;
  // 上限 1s 而非一帧：预览页隐藏时 RAF 停摆、定时器被节流到 ~1Hz，
  // 若仍按 0.05s 钳制，仿真会比墙钟慢约 20 倍（看起来像「物体不动」）。
  // 这里按真实间隔补步，tick 内部用动态步数上限兜住，保持实时节奏。
  const dt = Math.min(1, (now - last) / 1000);
  last = now;
  tick(dt);
}

/**
 * 快捷键的唯一入口。顺序即优先级：
 *   1) 已被更具体的组件处理（时间轴自身的方向键）→ 直接退出；
 *   2) 文档级命令（Ctrl+S）在任何焦点下都生效；
 *   3) 文本编辑上下文 → 其余快捷键一律让位，浏览器原生撤销/输入优先级最高；
 *   4) 带修饰键的编辑命令（撤销/复制/粘贴）；
 *   5) 单键命令，其中空格与方向键遇到按钮/滑杆等原生可交互元素时不再抢占。
 */
function onKey(ev: KeyboardEvent) {
  if (isHandled(ev)) return;
  const mod = ev.ctrlKey || ev.metaKey;
  const key = ev.key.toLowerCase();

  if (mod && key === 's') {
    ev.preventDefault();
    if (ev.shiftKey) void workspace.saveAll();
    else void workspace.saveEverywhere();
    return;
  }
  if (mod && key === 'o') {
    ev.preventDefault();
    void workspace.openFileDialog();
    return;
  }

  // 输入框里的 Ctrl+Z / Ctrl+Y 属于文本编辑，必须留给浏览器
  if (isTypingTarget(ev.target)) return;

  // 帮助浮层打开时只响应关闭键，其余快捷键不穿透到画布
  if (helpOpen.value) {
    if (ev.key === 'Escape' || ev.key === '?') {
      ev.preventDefault();
      helpOpen.value = false;
    }
    return;
  }
  if (ev.key === '?') {
    ev.preventDefault();
    helpOpen.value = true;
    return;
  }

  /**
   * 演示模式：只放行播放、单步、受力与退出；编辑类命令全部拦下。
   * 这样老师误触 R / Delete / Ctrl+Z 也不会改坏正在讲的实验。
   */
  if (state.presentation.active) {
    if (ev.key === 'Escape' || key === 'p') {
      ev.preventDefault();
      if (annotation.strokes.length && !window.confirm('退出演示会清除批注，继续？')) return;
      clearAnnotations();
      exitPresentation();
      return;
    }
    const allowed = ev.code === 'Space' || key === 'f' || ev.key === '.' || ev.key === ',';
    if (state.presentation.locked && !allowed) {
      ev.preventDefault();
      return;
    }
  }

  if (isPlayerMode) {
    const allowed = ev.code === 'Space' || key === 'f' || ev.key === '.' || ev.key === ',';
    if (!allowed) {
      ev.preventDefault();
      return;
    }
  }

  if (mod && key === 'z') {
    ev.preventDefault();
    if (ev.shiftKey) redo();
    else undo();
    return;
  }
  if (mod && key === 'y') {
    ev.preventDefault();
    redo();
    return;
  }
  if (mod && key === 'c') {
    ev.preventDefault();
    copySelected();
    return;
  }
  if (mod && key === 'v') {
    ev.preventDefault();
    pasteClipboard();
    return;
  }
  if (mod && key === 'a') {
    ev.preventDefault();
    selectMany(state.scene.entities.map((e) => e.id));
    return;
  }
  if (mod && key === 'g') {
    ev.preventDefault();
    if (ev.shiftKey) ungroupSelected();
    else groupSelected();
    return;
  }

  if (key === 'p') {
    ev.preventDefault();
    enterPresentation();
    return;
  }

  if (ev.code === 'Space') {
    // 焦点在按钮/滑杆上时，空格是它们的原生激活键，不能拿来播放
    if (isInteractiveTarget(ev.target)) return;
    ev.preventDefault();
    if (state.running) pause();
    else play();
    return;
  }
  if (key === 'f') {
    ev.preventDefault();
    toggleAnalysis();
    return;
  }
  if (key === 'm') {
    // 标尺 / 量角器：纯画布叠加，不写文档、不影响物理
    ev.preventDefault();
    state.measureTool = !state.measureTool;
    state.measure = null;
    bumpRender();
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
    if (isInteractiveTarget(ev.target)) return;
    ev.preventDefault();
    if (!deleteSelectedVertex()) removeSelected();
    return;
  }
  if (ev.key === 'Escape') {
    if (state.measureTool || state.measure) {
      state.measureTool = false;
      state.measure = null;
      bumpRender();
      return;
    }
    if (state.coordDraft || state.coordTool) cancelCoordDraft();
    else if (state.selectedCoordId) selectCoord(null);
    else if (state.selectedVertex !== null) state.selectedVertex = null;
    else if (state.selectedId) select(null);
    else state.selectedIds = [];
    return;
  }
  if (ev.key.startsWith('Arrow')) {
    // 滑杆 / 下拉框 / 输入框用方向键做原生操作
    if (isInteractiveTarget(ev.target)) return;
    ev.preventDefault();
    const step = ev.shiftKey ? 0.5 : 0.1;
    const dx = ev.key === 'ArrowLeft' ? -step : ev.key === 'ArrowRight' ? step : 0;
    const dy = ev.key === 'ArrowDown' ? -step : ev.key === 'ArrowUp' ? step : 0;
    nudgeSelected(dx, dy);
    return;
  }
  // 重置走 withHistory，误按 R 也能 Ctrl+Z 回来
  if (key === 'r') reset();
}

function onVisibility() {
  if (document.visibilityState === 'hidden') void workspace.flushAll();
}

function onBeforeUnload(ev: BeforeUnloadEvent) {
  // 会话信息是同步的；完整文档写入是 best-effort（浏览器卸载不等待 Promise）
  workspace.persistSession();
  void workspace.flushAll();
  /**
   * 有未落盘的修改时必须让浏览器弹出「离开此页面？」。
   * 自定义文案浏览器已忽略，但 preventDefault + returnValue 是触发提示的唯一途径。
   */
  if (workspace.hasUnsaved()) {
    ev.preventDefault();
    ev.returnValue = '';
  }
}

function onPageHide() {
  workspace.persistSession();
  if (!workspace.hasUnsaved()) {
    workspace.recovery.markCleanExit();
    return;
  }
  /**
   * 有未保存修改时先把写入排空，**成功之后**再清「异常退出」标记。
   * 直接清标记会在写盘被浏览器打断时丢掉崩溃恢复；而只在「本来就没有脏数据」时清，
   * 又会让「正常关闭且保存成功」也误报一次上次异常退出。
   */
  void workspace
    .flushAll()
    .then(() => {
      if (!workspace.hasUnsaved()) workspace.recovery.markCleanExit();
    })
    .catch(() => {
      /* 写盘失败：保留「异常退出」标记，下次启动仍可尝试崩溃恢复 */
    });
}

/**
 * 桌面壳（electron/main.cjs）在用户选择「保存并退出」后会调用这个钩子。
 * 浏览器里没有该全局，因此只在被注入时生效。
 *
 * flushAll 自带并发守卫（正在写时直接返回），所以用轮询等它真正落地，
 * 避免「保存并退出」时把还没写完的改动丢掉。
 */
async function desktopFlushBeforeQuit(): Promise<void> {
  workspace.persistSession();
  const deadline = Date.now() + 1500;
  while (Date.now() < deadline) {
    await workspace.flushAll();
    if (!workspace.hasUnsaved()) return;
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
}

function installDesktopHooks() {
  (window as unknown as { __physicsdemoFlush?: () => Promise<void> }).__physicsdemoFlush =
    desktopFlushBeforeQuit;
}

function removeDesktopHooks() {
  delete (window as unknown as { __physicsdemoFlush?: () => Promise<void> }).__physicsdemoFlush;
}

watch(
  () => view.notice,
  (text) => {
    if (!text) return;
    toast.value = text;
    // 连续两次相同文案也要重新出现，靠序号强制替换节点
    toastSeq.value += 1;
    if (toastTimer !== null) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.value = '';
      toastTimer = null;
    }, 3800);
  }
);

function onDesktopAction(action: string): void {
  if (action === 'open' || action === 'import') void workspace.openFileDialog();
  else if (action === 'save') void workspace.saveEverywhere();
  else if (action === 'save-as') void workspace.saveAsFile();
  else if (action === 'export') void workspace.exportCurrent();
  else if (action === 'help') helpOpen.value = true;
}

function onDragOver(ev: DragEvent): void {
  if (ev.dataTransfer?.types.includes('Files')) ev.preventDefault();
}

function onDrop(ev: DragEvent): void {
  const file = ev.dataTransfer?.files?.[0];
  if (!file) return;
  ev.preventDefault();
  void file.text().then((text) => workspace.openFromText(text, ''));
}

let offMenu: (() => void) | null = null;
let offDesktopOpen: (() => void) | null = null;

onMounted(() => {
  stopLoop = startLoop(frame);
  window.addEventListener('keydown', onKey);
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('beforeunload', onBeforeUnload);
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('dragover', onDragOver);
  window.addEventListener('drop', onDrop);
  offMenu = onDesktopMenu(onDesktopAction);
  offDesktopOpen = onDesktopOpenFile((file) => void workspace.openFromText(file.text, file.path));
  // iPad / 浏览器清缓存前先申请持久化存储；被拒绝也不阻塞
  void navigator.storage?.persist?.().catch(() => {});
  if (!isPlayerMode) {
    installDesktopHooks();
    void workspace.init();
  }
});

onBeforeUnmount(() => {
  stopLoop?.();
  offMenu?.();
  offDesktopOpen?.();
  window.removeEventListener('keydown', onKey);
  document.removeEventListener('visibilitychange', onVisibility);
  window.removeEventListener('beforeunload', onBeforeUnload);
  window.removeEventListener('pagehide', onPageHide);
  window.removeEventListener('dragover', onDragOver);
  window.removeEventListener('drop', onDrop);
  removeDesktopHooks();
  if (toastTimer !== null) clearTimeout(toastTimer);
});
</script>

<template>
  <div class="app" :class="{ presenting: state.presentation.active, player: isPlayerMode }">
    <PlayerBar v-if="isPlayerMode" />
    <PresentationBar v-else-if="state.presentation.active" />
    <TopBar v-else @help="helpOpen = true" />
    <DocumentTabBar v-if="!isPlayerMode && !state.presentation.active" />
    <div v-if="view.recoveryTitle" class="recovery">
      <span>检测到上次未正常退出，可从最近一次有效检查点恢复「{{ view.recoveryTitle }}」。</span>
      <button class="btn" @click="workspace.recover()">恢复检查点</button>
      <button class="btn" @click="workspace.dismissRecovery()">忽略</button>
    </div>
    <div
      class="app-body"
      :class="{
        presenting: state.presentation.active,
        'show-palette': state.mobilePanel === 'palette',
        'show-inspector': state.mobilePanel === 'inspector',
      }"
    >
      <Palette v-if="!isPlayerMode && !state.presentation.active" />
      <StageCanvas />
      <Inspector v-if="!isPlayerMode && !state.presentation.active" />
    </div>
    <LabDrawer v-if="state.labOpen && !state.presentation.active && !isPlayerMode" />
    <TimelineBar />
    <div v-if="state.stepCard" class="step-card" role="dialog" aria-label="讲解点">
      <div class="sc-top">
        <span class="sc-badge">讲解点 · {{ state.stepCard.t.toFixed(2) }} s</span>
        <button class="sc-close" aria-label="关闭讲解点" @click="state.stepCard = null">×</button>
      </div>
      <h3>{{ state.stepCard.title }}</h3>
      <p v-if="state.stepCard.text">{{ state.stepCard.text }}</p>
      <div class="sc-actions">
        <button class="sc-btn primary" @click="dismissStepCard(); play()">继续播放</button>
        <button class="sc-btn" @click="state.stepCard = null">留在当前帧</button>
      </div>
    </div>
    <div v-if="toast" :key="toastSeq" class="toast" role="status" aria-live="polite">{{ toast }}</div>
    <HelpOverlay v-if="helpOpen" @close="helpOpen = false" />
  </div>
</template>

<style scoped>
.app-body.presenting {
  grid-template-columns: minmax(0, 1fr);
}

.recovery {
  flex: none;  display: flex;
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

.step-card {
  position: fixed;
  right: 22px;
  bottom: 70px;
  width: min(380px, 88vw);
  z-index: 70;
  padding: 14px 16px;
  border-radius: 12px;
  background: #fff;
  border: 1px solid #e4e1d8;
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.18);
}

.sc-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 6px;
}

.sc-badge {
  font-size: 11px;
  color: #b45309;
  background: #fef3c7;
  padding: 2px 8px;
  border-radius: 999px;
}

.sc-close {
  border: none;
  background: transparent;
  color: #94918a;
  font-size: 18px;
  cursor: pointer;
}

.step-card h3 {
  margin: 4px 0 8px;
  font-size: 16px;
  font-weight: 600;
  color: #2c2c2a;
}

.step-card p {
  margin: 0 0 12px;
  font-size: 13px;
  line-height: 1.7;
  color: #5f5e5a;
  white-space: pre-wrap;
}

.sc-actions {
  display: flex;
  gap: 8px;
}

.sc-btn {
  height: 30px;
  padding: 0 12px;
  border: 0.5px solid #d3d1c7;
  border-radius: 7px;
  background: #fff;
  color: #5f5e5a;
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
}

.sc-btn.primary {
  background: #185fa5;
  border-color: #185fa5;
  color: #fff;
}

.toast {
  position: fixed;  bottom: 58px;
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
