<script setup lang="ts">
import { computed } from 'vue';
import { workspace } from '../workspace/WorkspaceManager';
import { safeFileName } from '../document/DocumentSerializer';

const view = workspace.view;

const fileLabel = computed(() => {
  const tab = workspace.activeTab();
  return tab ? safeFileName(tab.title) : '—';
});

const timeLabel = computed(() => {
  if (!view.lastSavedAt) return '尚未保存';
  return new Date(view.lastSavedAt).toLocaleTimeString('zh-CN', { hour12: false });
});

const text = computed(() => {
  switch (view.saveState) {
    case 'saving':
    case 'saving-all':
      return '保存中…';
    case 'dirty':
      return '有未保存修改';
    case 'error':
      return `保存失败：${view.saveError || '未知错误'}`;
    case 'saved':
      return view.lastSavedAt ? `已保存 ${timeLabel.value}` : '尚未保存';
    default:
      return '就绪';
  }
});
</script>

<template>
  <div class="save-status" :title="`实验文件：${fileLabel} · 最后保存 ${timeLabel}\n${text}`">
    <span :class="['state-dot', view.saveState]"></span>
    <!-- 文本被省略号截断时，title 里有完整原因，读屏也能读到整句 -->
    <span :class="['state-text', { error: view.saveState === 'error' }]" role="status" aria-live="polite" :title="text">{{ text }}</span>
    <button v-if="view.saveState === 'error'" class="retry" title="重新尝试写入这次失败的保存" @click="workspace.retrySave()">重试</button>
    <span class="sep"></span>
    <button
      :class="['auto', { on: view.autoSaveEnabled }]"
      :aria-pressed="view.autoSaveEnabled"
      :title="view.autoSaveEnabled ? '点击暂停自动保存' : '点击开启自动保存'"
      @click="workspace.setAutoSave(!view.autoSaveEnabled)"
    >
      <span class="auto-full">{{ view.autoSaveEnabled ? '自动保存已开启' : '自动保存已暂停' }}</span>
      <span class="auto-short">{{ view.autoSaveEnabled ? '自动' : '手动' }}</span>
    </button>
  </div>
</template>

<style scoped>
.save-status {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  padding-left: 10px;
  white-space: nowrap;
  font-size: 11px;
  color: var(--text-3);
}

.state-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #16a34a;
}

.state-dot.dirty,
.state-dot.saving,
.state-dot.saving-all {
  background: var(--accent);
}

.state-dot.idle {
  background: var(--line-strong);
}

.state-dot.error {
  background: #c2410c;
}

.state-text {
  max-width: 190px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.state-text.error {
  color: #c2410c;
}

.retry,
.auto {
  border: none;
  background: transparent;
  color: var(--text-3);
  font-size: 11px;
  cursor: pointer;
  font-family: inherit;
  padding: 2px 4px;
}

.retry:hover,
.auto:hover {
  color: var(--text);
}

.auto.on {
  color: #15803d;
}

.sep {
  width: 0.5px;
  height: 14px;
  background: var(--line-strong);
}

.auto-short {
  display: none;
}

/*
 * 窄屏只收起文字、不隐藏开关本身：
 * 原来 1280px 以下直接 display:none，自动保存开关在笔记本上完全没有入口。
 */
@media (max-width: 1280px) {
  .state-text {
    max-width: 92px;
  }
  .auto-full {
    display: none;
  }
  .auto-short {
    display: inline;
  }
}
</style>
