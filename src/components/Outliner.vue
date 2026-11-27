<script setup lang="ts">
import { computed, ref } from 'vue';
import {
  alignSelected,
  distributeSelected,
  renameEntity,
  select,
  state,
  toggleEntityHidden,
  toggleEntityLock,
  toggleSelect,
} from '../store';
import { ENTITY_LABEL } from '../params';

const open = ref(true);
const list = computed(() => state.scene.entities);
const multi = computed(() => state.selectedIds.length);

function onClick(id: string, ev: MouseEvent): void {
  if (ev.shiftKey) toggleSelect(id);
  else select(id);
}

function rename(id: string, current: string): void {
  const name = window.prompt('对象名称', current);
  if (name !== null) renameEntity(id, name);
}
</script>

<template>
  <section class="outliner">
    <button class="head" @click="open = !open">
      <span class="caret" :class="{ off: !open }">▾</span>
      <span>对象</span>
      <span class="count">{{ list.length }}</span>
    </button>

    <div v-if="open" class="body">
      <div v-if="multi > 1" class="align">
        <span>对齐</span>
        <button title="左对齐" @click="alignSelected('left')">⇤</button>
        <button title="水平居中" @click="alignSelected('centerX')">↔</button>
        <button title="右对齐" @click="alignSelected('right')">⇥</button>
        <button title="顶对齐" @click="alignSelected('top')">⇧</button>
        <button title="垂直居中" @click="alignSelected('centerY')">↕</button>
        <button title="底对齐" @click="alignSelected('bottom')">⇩</button>
        <button title="水平等距" @click="distributeSelected('x')">H</button>
        <button title="垂直等距" @click="distributeSelected('y')">V</button>
      </div>

      <div v-if="!list.length" class="empty">还没有对象</div>
      <div
        v-for="e in list"
        :key="e.id"
        :class="['row', { on: state.selectedIds.includes(e.id), hidden: e.hidden, locked: e.locked }]"
        @click="onClick(e.id, $event)"
        @dblclick="rename(e.id, e.name)"
      >
        <span class="type">{{ ENTITY_LABEL[e.type] ?? e.type }}</span>
        <span class="name" :title="e.name">{{ e.name }}</span>
        <button
          :class="['mini', { on: e.locked }]"
          :title="e.locked ? '解锁（允许拖动/删除）' : '锁定（防止误改）'"
          :aria-label="`${e.locked ? '解锁' : '锁定'} ${e.name}`"
          @click.stop="toggleEntityLock(e.id)"
        >{{ e.locked ? '锁' : '解' }}</button>
        <button
          :class="['mini', { on: e.hidden }]"
          :title="e.hidden ? '显示（隐藏时仍参与物理）' : '隐藏（仍参与物理）'"
          :aria-label="`${e.hidden ? '显示' : '隐藏'} ${e.name}`"
          @click.stop="toggleEntityHidden(e.id)"
        >{{ e.hidden ? '隐' : '显' }}</button>
      </div>
      <div v-if="list.some((e) => e.hidden)" class="tip">隐藏只影响画面，物体仍参与碰撞与受力。</div>
    </div>
  </section>
</template>

<style scoped>
.outliner {
  border-top: 0.5px solid var(--line);
  background: var(--panel-2);
}

.head {
  width: 100%;
  height: 30px;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 10px;
  border: none;
  background: transparent;
  color: var(--text-3);
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;
  letter-spacing: 0.04em;
}

.caret {
  transition: transform 0.12s;
}

.caret.off {
  transform: rotate(-90deg);
}

.count {
  margin-left: auto;
  font-variant-numeric: tabular-nums;
}

.body {
  padding: 0 6px 8px;
  max-height: 220px;
  overflow-y: auto;
}

.align {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 2px 2px 6px;
  font-size: 10px;
  color: var(--text-3);
}

.align button {
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0.5px solid var(--line);
  border-radius: 4px;
  background: var(--panel);
  color: var(--text-2);
  font-size: 10px;
  cursor: pointer;
}

.row {
  display: flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 4px;
  border-radius: 4px;
  cursor: pointer;
  font-size: 11px;
}

.row:hover {
  background: var(--panel);
}

.row.on {
  background: var(--accent-soft);
  color: var(--accent);
}

.row.hidden .name,
.row.hidden .type {
  opacity: 0.42;
  text-decoration: line-through;
}

.type {
  flex: none;
  font-size: 9px;
  color: var(--text-3);
  background: var(--panel);
  border: 0.5px solid var(--line);
  border-radius: 3px;
  padding: 0 3px;
}

.name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mini {
  flex: none;
  width: 20px;
  height: 18px;
  padding: 0;
  border: 0.5px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--text-3);
  font-family: inherit;
  font-size: 9px;
  cursor: pointer;
}

.mini:hover {
  border-color: var(--line-strong);
  background: var(--panel);
}

.mini.on {
  color: #b45309;
  border-color: #fed7aa;
  background: #fff7ed;
}

.empty,
.tip {
  font-size: 10px;
  color: var(--text-3);
  padding: 4px 6px;
  line-height: 1.5;
}
</style>
