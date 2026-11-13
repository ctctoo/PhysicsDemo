<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted } from 'vue';
import DocumentTab from './DocumentTab.vue';
import NewDocumentMenu from './NewDocumentMenu.vue';
import SaveStatus from './SaveStatus.vue';
import { workspace } from '../workspace/WorkspaceManager';
import { safeFileName } from '../document/DocumentSerializer';

const view = workspace.view;
const ctxId = computed(() => view.contextMenu?.tabId ?? '');
let dragFrom = -1;

function closeMenus(): void {
  view.contextMenu = null;
  view.newMenuOpen = false;
}

function onKey(ev: KeyboardEvent): void {
  if (ev.key === 'Escape') closeMenus();
}

onMounted(() => {
  window.addEventListener('click', closeMenus);
  window.addEventListener('keydown', onKey);
});
onBeforeUnmount(() => {
  window.removeEventListener('click', closeMenus);
  window.removeEventListener('keydown', onKey);
});

function openContext(payload: { id: string; x: number; y: number }): void {
  view.newMenuOpen = false;
  view.contextMenu = { tabId: payload.id, x: payload.x, y: payload.y };
}

function beginRename(id: string): void {
  view.contextMenu = null;
  view.renameId = id;
}

async function copyTab(id: string): Promise<void> {
  view.contextMenu = null;
  await workspace.activate(id);
  await workspace.createCopy();
}

async function saveTab(id: string): Promise<void> {
  view.contextMenu = null;
  if (id === view.activeId) {
    await workspace.saveCurrent();
  } else {
    const doc = workspace.documentOf(id);
    if (doc) await workspace.autosave.saveNow(doc, 'manual');
  }
}

async function locateFile(id: string): Promise<void> {
  view.contextMenu = null;
  const doc = workspace.documentOf(id);
  const name = doc ? safeFileName(doc.title) : '未知文件';
  const info = `${name} · 文档 ID ${id} · 浏览器运行时存储于 IndexedDB（physicsdemo-workspace）`;
  view.notice = info;
  try {
    await navigator.clipboard?.writeText(info);
  } catch {
    /* 剪贴板不可用时仍显示提示 */
  }
}

function onDrop(index: number): void {
  if (dragFrom >= 0) workspace.reorder(dragFrom, index);
  dragFrom = -1;
}
</script>

<template>
  <div class="tabbar">
    <div class="tabs-scroll">
      <div class="tabs">
        <DocumentTab
          v-for="(tab, i) in view.tabs"
          :key="tab.id"
          :tab="tab"
          :index="i"
          :active="tab.id === view.activeId"
          :renaming="view.renameId === tab.id"
          @activate="workspace.activate($event)"
          @close="workspace.closeTab($event)"
          @context="openContext"
          @rename="workspace.rename($event.id, $event.title)"
          @cancel-rename="view.renameId = null"
          @dragstart="dragFrom = $event"
          @drop="onDrop"
        />
      </div>
    </div>

    <div class="new-wrap" @click.stop>
      <button
        class="new-btn"
        title="新建实验（空白 / 从当前复制）"
        @click.stop="view.newMenuOpen = !view.newMenuOpen; view.contextMenu = null"
      >+</button>
      <NewDocumentMenu
        :open="view.newMenuOpen"
        @blank="workspace.createBlank()"
        @copy="workspace.createCopy()"
        @close="view.newMenuOpen = false"
      />
    </div>

    <SaveStatus />

    <div
      v-if="view.contextMenu"
      class="ctx-menu"
      :style="{ left: `${view.contextMenu.x}px`, top: `${view.contextMenu.y}px` }"
      @click.stop
    >
      <button @click="beginRename(ctxId)">重命名</button>
      <button @click="copyTab(ctxId)">复制实验</button>
      <button @click="saveTab(ctxId)">保存当前实验</button>
      <button @click="locateFile(ctxId)">在文件管理器中定位</button>
      <div class="ctx-sep"></div>
      <button @click="workspace.closeTab(ctxId); view.contextMenu = null">关闭当前标签</button>
      <button @click="workspace.closeOthers(ctxId); view.contextMenu = null">关闭其他标签</button>
      <div class="ctx-tip">关闭标签不会删除磁盘上的实验文件</div>
    </div>
  </div>
</template>

<style scoped>
.tabbar {
  position: relative;
  flex: none;
  height: 36px;
  display: flex;
  align-items: flex-end;
  gap: 8px;
  padding: 4px 12px 0;
  background: var(--panel-2);
  border-bottom: 0.5px solid var(--line-strong);
  z-index: 20;
}

.tabs-scroll {
  flex: 1;
  min-width: 0;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: thin;
}

.tabs-scroll::-webkit-scrollbar {
  height: 4px;
}

.tabs-scroll::-webkit-scrollbar-thumb {
  background: var(--line-strong);
  border-radius: 2px;
}

.tabs {
  display: flex;
  align-items: flex-end;
  min-width: max-content;
  height: 32px;
}

.new-wrap {
  position: relative;
  flex: none;
  margin-bottom: 3px;
}

.new-btn {
  width: 26px;
  height: 26px;
  border: 0.5px solid var(--line-strong);
  border-radius: 6px;
  background: var(--panel);
  color: var(--text-2);
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
  font-family: inherit;
}

.new-btn:hover {
  color: var(--accent);
  border-color: var(--accent);
}

.ctx-menu {
  position: fixed;
  z-index: 60;
  width: 208px;
  padding: 5px;
  background: var(--panel);
  border: 0.5px solid var(--line-strong);
  border-radius: 8px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.14);
}

.ctx-menu button {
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

.ctx-menu button:hover {
  background: var(--accent-soft);
  color: var(--accent);
}

.ctx-sep {
  height: 0.5px;
  background: var(--line);
  margin: 4px 2px;
}

.ctx-tip {
  font-size: 10px;
  color: var(--text-3);
  padding: 4px 9px 3px;
  line-height: 1.5;
}
</style>
