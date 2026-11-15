<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import { isTypingTarget } from '../keyboard';
import type { TabView } from '../workspace/TabManager';

const props = defineProps<{ tab: TabView; active: boolean; index: number; renaming: boolean }>();
const emit = defineEmits<{
  (e: 'activate', id: string): void;
  (e: 'close', id: string): void;
  (e: 'context', payload: { id: string; x: number; y: number }): void;
  (e: 'rename', payload: { id: string; title: string }): void;
  (e: 'cancel-rename'): void;
  (e: 'dragstart', index: number): void;
  (e: 'dragend'): void;
  (e: 'drop', index: number): void;
}>();

const editing = ref(false);
const draft = ref('');
const input = ref<HTMLInputElement | null>(null);

function startRename(): void {
  draft.value = props.tab.title;
  editing.value = true;
  emit('activate', props.tab.id);
  nextTick(() => {
    input.value?.focus();
    input.value?.select();
  });
}

watch(
  () => props.renaming,
  (on) => {
    if (on && !editing.value) startRename();
  }
);

function commitRename(): void {
  if (!editing.value) return;
  editing.value = false;
  emit('rename', { id: props.tab.id, title: draft.value });
}

function cancelRename(): void {
  editing.value = false;
  emit('cancel-rename');
}

function onDragStart(ev: DragEvent): void {
  ev.dataTransfer?.setData('text/plain', String(props.index));
  if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'move';
  emit('dragstart', props.index);
}

function onDrop(ev: DragEvent): void {
  ev.preventDefault();
  emit('drop', props.index);
}

/**
 * 键盘等价操作：标签是 role="tab"，必须能用键盘激活与唤出菜单。
 * 方向键由 DocumentTabBar 统一处理（roving tabindex），这里只管本标签自己的键。
 */
function onTabKey(ev: KeyboardEvent): void {
  // 重命名输入框就在标签内部：空格 / 回车必须留给输入框
  if (isTypingTarget(ev.target)) return;
  if (ev.key === 'Enter' || ev.key === ' ') {
    ev.preventDefault();
    ev.stopPropagation();
    emit('activate', props.tab.id);
    return;
  }
  if ((ev.key === 'F10' && ev.shiftKey) || ev.key === 'ContextMenu') {
    ev.preventDefault();
    ev.stopPropagation();
    const rect = (ev.currentTarget as HTMLElement).getBoundingClientRect();
    emit('context', { id: props.tab.id, x: rect.left + 24, y: rect.bottom + 2 });
    return;
  }
  if (ev.key === 'Delete') {
    // 否则会冒泡到全局 Delete 去删画布对象
    ev.preventDefault();
    ev.stopPropagation();
    emit('close', props.tab.id);
  }
}
</script>

<template>
  <div
    :class="['doc-tab', { active, dirty: tab.dirty }]"
    :data-tab-id="tab.id"
    role="tab"
    :aria-selected="active"
    :tabindex="active ? 0 : -1"
    draggable="true"
    :title="`${tab.title} · 拖动调整顺序 · 右键更多操作（Shift+F10）`"
    @click="emit('activate', tab.id)"
    @dblclick.stop="startRename"
    @keydown="onTabKey"
    @contextmenu.prevent="emit('context', { id: tab.id, x: $event.clientX, y: $event.clientY })"
    @dragstart="onDragStart"
    @dragend="emit('dragend')"
    @dragover.prevent
    @drop="onDrop"
  >
    <span
      :class="['run-dot', tab.status]"
      :title="tab.status === 'running' ? '运行中' : tab.status === 'paused' ? '已暂停' : '未运行'"
      :aria-label="tab.status === 'running' ? '运行中' : tab.status === 'paused' ? '已暂停' : '未运行'"
      role="img"
    ></span>
    <input
      v-if="editing"
      ref="input"
      v-model="draft"
      class="tab-rename"
      spellcheck="false"
      @click.stop
      @keyup.enter="commitRename"
      @keyup.esc="cancelRename"
      @blur="commitRename"
    />
    <span v-else class="tab-title">{{ tab.title }}</span>
    <span v-if="tab.dirty" class="dirty-dot" title="存在未保存修改"></span>
    <button
      class="tab-close"
      :aria-label="`关闭标签「${tab.title}」（实验文件保留）`"
      title="关闭标签（实验文件保留）"
      @click.stop="emit('close', tab.id)"
    >×</button>
  </div>
</template>

<style scoped>
.doc-tab {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  min-width: 108px;
  max-width: 210px;
  padding: 0 6px 0 10px;
  margin-right: 4px;
  border: 0.5px solid var(--line);
  border-bottom: none;
  border-radius: 7px 7px 0 0;
  background: var(--panel-2);
  color: var(--text-2);
  font-size: 12px;
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
}

.doc-tab:hover {
  background: #fff;
}

.doc-tab.active {
  background: var(--panel);
  color: var(--text);
  border-color: var(--line-strong);
  box-shadow: inset 0 2px 0 var(--accent);
}

.tab-title {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
}

.run-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
  background: var(--line-strong);
}

.run-dot.running {
  background: #16a34a;
  box-shadow: 0 0 0 2px rgba(22, 163, 74, 0.16);
}

.run-dot.paused {
  background: var(--warn);
}

.dirty-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
  background: var(--accent);
}

/* 点击区从 18px 提到 22px：小屏上 18px 很难点中，且会把误点落到标签上 */
.tab-close {
  flex: none;
  width: 22px;
  height: 22px;
  line-height: 20px;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--text-3);
  font-size: 15px;
  cursor: pointer;
}

.tab-close:hover {
  background: var(--panel-2);
  color: var(--text);
}

.tab-rename {
  flex: 1;
  min-width: 60px;
  height: 20px;
  font-size: 12px;
  padding: 0 4px;
  border: 0.5px solid var(--accent);
  border-radius: 4px;
  background: #fff;
  color: var(--text);
  font-family: inherit;
  outline: none;
}
</style>
