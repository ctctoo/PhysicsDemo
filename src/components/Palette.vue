<script setup lang="ts">
import { computed, ref } from 'vue';
import { addEntity } from '../store';
import Outliner from './Outliner.vue';
import { workspace } from '../workspace/WorkspaceManager';
import { CATEGORIES, itemsOf, type CatalogItem, type ComponentCategory } from '../component-catalog';

/** 折叠状态放在会话内即可：组件库是"常用工具抽屉"，不需要写进文档 */
const collapsed = ref<Set<ComponentCategory>>(new Set());
const search = ref('');

/** 按名称、说明或类型名过滤；搜索时所有分组临时展开，避免"明明有却找不到" */
function items(cat: ComponentCategory): CatalogItem[] {
  const list = itemsOf(cat);
  const q = search.value.trim().toLowerCase();
  if (!q) return list;
  return list.filter(
    (i) => i.label.toLowerCase().includes(q) || i.desc.toLowerCase().includes(q) || i.type.includes(q)
  );
}
const searching = computed(() => search.value.trim().length > 0);

function toggle(key: ComponentCategory): void {
  const next = new Set(collapsed.value);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  collapsed.value = next;
}

/**
 * 添加后必须给一句反馈：新组件会落在自动挑选的空位上，
 * 未必就在用户当时盯着的位置，没有提示会被误判成「点了没反应」。
 */
function add(item: CatalogItem): void {
  addEntity(item.type);
  workspace.view.notice = `已添加「${item.label}」，可在右侧属性面板调整参数`;
}
</script>

<template>
  <aside class="panel palette">
    <div class="panel-title">组件库</div>
    <div class="palette-search">
      <input v-model="search" type="search" placeholder="搜索组件…" aria-label="搜索组件" spellcheck="false" />
      <button v-if="searching" class="clear" title="清空搜索" @click="search = ''">×</button>
    </div>
    <div class="groups">
      <section v-for="cat in CATEGORIES" :key="cat.key" class="group" v-show="!searching || items(cat.key).length">
        <button class="group-head" :title="cat.desc" @click="toggle(cat.key)">
          <span class="caret" :class="{ off: collapsed.has(cat.key) && !searching }">▾</span>
          <span class="group-label">{{ cat.label }}</span>
          <span class="group-count">{{ items(cat.key).length }}</span>
        </button>
        <div v-show="!collapsed.has(cat.key) || searching" class="list">
          <button
            v-for="item in items(cat.key)"
            :key="item.type"
            class="card"
            :title="`添加${item.label}：${item.desc}`"
            @click="add(item)"
          >
            <svg width="30" height="30" viewBox="0 0 30 30" aria-hidden="true" v-html="item.icon" />
            <span class="label">{{ item.label }}<i v-if="item.isNew" class="new">新</i></span>
            <span class="desc">{{ item.desc }}</span>
          </button>
        </div>
      </section>
    </div>
    <Outliner />
    <div class="hint">点击组件加入画布<br />在画布中拖动可移动位置</div>
  </aside>
</template>

<style scoped>
.palette {
  border-right: 0.5px solid var(--line);
  background: var(--panel-2);
  overflow-y: auto;
}

.palette-search {
  position: relative;
  padding: 0 10px 8px;
}

.palette-search input {
  width: 100%;
  box-sizing: border-box;
  font-family: inherit;
  font-size: 11px;
  padding: 5px 22px 5px 8px;
  border: 0.5px solid var(--line);
  border-radius: 5px;
  background: var(--panel);
  color: var(--text-1);
}

.palette-search .clear {
  position: absolute;
  right: 14px;
  top: 3px;
  border: none;
  background: transparent;
  color: var(--text-3);
  font-size: 14px;
  cursor: pointer;
}

.groups {
  padding: 0 10px 8px;
  display: grid;
  gap: 10px;
}

.group {
  display: grid;
  gap: 6px;
}

.group-head {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 2px 0;
  background: transparent;
  border: none;
  cursor: pointer;
  font-family: inherit;
  color: var(--text-3);
  font-size: 11px;
  letter-spacing: 0.03em;
  text-align: left;
}

.group-head:hover .group-label {
  color: var(--accent);
}

.caret {
  font-size: 9px;
  transition: transform 0.12s;
}

.caret.off {
  transform: rotate(-90deg);
}

.group-label {
  flex: 1;
}

.group-count {
  font-size: 10px;
  color: var(--text-3);
  opacity: 0.8;
}

.list {
  display: grid;
  gap: 6px;
}

.card {
  position: relative;
  display: grid;
  grid-template-columns: 30px 1fr;
  grid-template-rows: auto auto;
  gap: 0 8px;
  align-items: center;
  padding: 6px 9px;
  background: var(--panel);
  border: 0.5px solid var(--line);
  border-radius: var(--radius);
  cursor: pointer;
  text-align: left;
  font-family: inherit;
  transition: border-color 0.12s, background 0.12s;
}

.card:hover {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.card svg {
  grid-row: span 2;
}

.label {
  display: block;
  font-size: 12px;
  color: var(--text);
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 「新」角标绝对定位：窄面板下不再把标题挤成两行 */
.new {
  position: absolute;
  top: 4px;
  right: 2px;
  font-style: normal;
  font-size: 9px;
  line-height: 1;
  padding: 1px 3px;
  border-radius: 3px;
  color: #fff;
  background: #1d9e75;
}

.desc {
  font-size: 11px;
  color: var(--text-3);
}

.hint {
  padding: 4px 12px 12px;
  font-size: 11px;
  color: var(--text-3);
  line-height: 1.6;
}
</style>
