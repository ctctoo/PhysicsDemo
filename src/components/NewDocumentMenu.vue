<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import { TEMPLATE_CATEGORIES, templatesByCategory } from '../templates';

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{
  (e: 'blank'): void;
  (e: 'copy'): void;
  (e: 'template', id: string): void;
  (e: 'close'): void;
}>();

const menuEl = ref<HTMLDivElement | null>(null);
const categories = TEMPLATE_CATEGORIES;

function items(): HTMLElement[] {
  return Array.from(menuEl.value?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
}

/** 展开后焦点进入第一项，用户不必先 Tab 一遍才能用方向键 */
watch(
  () => props.open,
  (open) => {
    if (!open) return;
    void nextTick(() => items()[0]?.focus());
  }
);

function onKey(ev: KeyboardEvent): void {
  if (ev.key === 'Escape') {
    ev.preventDefault();
    ev.stopPropagation();
    emit('close');
    return;
  }
  if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return;
  ev.preventDefault();
  const list = items();
  const current = list.indexOf(document.activeElement as HTMLElement);
  const next = ev.key === 'ArrowDown' ? (current + 1) % list.length : (current - 1 + list.length) % list.length;
  list[next]?.focus();
}
</script>

<template>
  <div
    v-if="open"
    ref="menuEl"
    class="new-menu"
    role="menu"
    aria-label="新建实验"
    @click.stop
    @keydown="onKey"
  >
    <button class="opt" role="menuitem" @click="emit('blank')">
      <span class="opt-title">空白实验</span>
      <span class="opt-desc">创建全新的空白画布 · 推荐默认</span>
    </button>
    <button class="opt" role="menuitem" @click="emit('copy')">
      <span class="opt-title">从当前实验复制</span>
      <span class="opt-desc">复制物体、轨迹、坐标系与实验配置，ID 全部重新生成</span>
    </button>

    <div class="section-head">从教材模板新建 · 打开就是那道题</div>
    <div v-for="cat in categories" :key="cat" class="tpl-group">
      <div class="tpl-cat">{{ cat }}</div>
      <button
        v-for="tpl in templatesByCategory(cat)"
        :key="tpl.id"
        class="opt tpl"
        role="menuitem"
        :title="tpl.expect"
        @click="emit('template', tpl.id)"
      >
        <span class="opt-title">{{ tpl.name }}</span>
        <span class="opt-desc">{{ tpl.desc }}</span>
      </button>
    </div>

    <div class="tip">新实验在独立标签中打开，不会覆盖当前实验。模板参数按课本口径设定，结论见悬停提示。</div>
  </div>
</template>

<style scoped>
.new-menu {
  position: absolute;
  top: 32px;
  left: 0;
  z-index: 40;
  width: 300px;
  max-height: 72vh;
  overflow-y: auto;
  padding: 6px;
  background: var(--panel);
  border: 0.5px solid var(--line-strong);
  border-radius: 8px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.12);
}

.section-head {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-2);
  padding: 8px 10px 4px;
  margin-top: 4px;
  border-top: 0.5px solid var(--line);
}

.tpl-group {
  margin-bottom: 2px;
}

.tpl-cat {
  font-size: 10px;
  color: var(--text-3);
  padding: 4px 10px 2px;
  letter-spacing: 0.04em;
}

.tpl {
  padding: 6px 10px;
}

.opt {
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 100%;
  padding: 8px 10px;
  border: none;
  border-radius: 6px;
  background: transparent;
  text-align: left;
  cursor: pointer;
  font-family: inherit;
}

.opt:hover,
.opt:focus-visible {
  background: var(--accent-soft);
}

.opt-title {
  font-size: 12px;
  color: var(--text);
  font-weight: 500;
}

.opt-desc {
  font-size: 11px;
  color: var(--text-3);
  line-height: 1.5;
}

.tip {
  font-size: 11px;
  color: var(--text-3);
  border-top: 0.5px solid var(--line);
  padding: 7px 10px 3px;
  margin-top: 4px;
  line-height: 1.5;
}
</style>
