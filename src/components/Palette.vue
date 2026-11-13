<script setup lang="ts">
import { addEntity } from '../store';
import { BLUEPRINT_BY_TYPE } from '../extra-components';
import type { EntityType } from '../types';

const blueprintIcon = (t: EntityType): string => BLUEPRINT_BY_TYPE[t]?.icon ?? '';

const items: { type: EntityType; label: string; desc: string }[] = [
  { type: 'track', label: '轨道', desc: '折线/斜面导轨' },
  { type: 'incline', label: '斜面', desc: '可调倾角' },
  { type: 'ground', label: '地面', desc: '水平支撑面' },
  { type: 'belt', label: '传送带', desc: '可设带速' },
  { type: 'ring', label: '圆环', desc: '竖直圆轨道' },
  { type: 'arc', label: '半圆环', desc: '碗形谷/拱桥' },
  { type: 'valley', label: 'V 形谷', desc: '双斜面往返' },
  { type: 'rough', label: '粗糙段', desc: '局部摩擦做功' },
  { type: 'block', label: '滑块', desc: '可碰撞刚体' },
  { type: 'ball', label: '小球', desc: '圆形刚体' },
  { type: 'wall', label: '挡板', desc: '实心障碍物' },
  { type: 'spring', label: '弹簧', desc: '两端自动连接' },
  { type: 'rope', label: '绳', desc: '只能拉不可伸' },
];
</script>

<template>
  <aside class="panel palette">
    <div class="panel-title">组件库</div>
    <div class="list">
      <button v-for="item in items" :key="item.type" class="card" @click="addEntity(item.type)">
        <svg width="30" height="30" viewBox="0 0 30 30" aria-hidden="true">
          <template v-if="item.type === 'track'">
            <path d="M4 22 L14 12 L26 12" fill="none" stroke="#5F5E5A" stroke-width="2" stroke-linecap="round" />
          </template>
          <template v-else-if="item.type === 'incline'">
            <path d="M4 8 L22 22 L4 22 Z" fill="#F5F3EC" stroke="#5F5E5A" stroke-width="1.6" stroke-linejoin="round" />
          </template>
          <template v-else-if="item.type === 'ground'">
            <path d="M3 20 H27" stroke="#5F5E5A" stroke-width="2" stroke-linecap="round" />
            <path d="M7 20 l-4 6 M13 20 l-4 6 M19 20 l-4 6 M25 20 l-4 6" stroke="#C9C6BC" stroke-width="1" />
          </template>
          <template v-else-if="item.type === 'ring'">
            <circle cx="15" cy="15" r="9" fill="none" stroke="#5F5E5A" stroke-width="2" />
          </template>
          <template v-else-if="item.type === 'block'">
            <rect x="7" y="11" width="16" height="10" rx="1" fill="#E6F1FB" stroke="#378ADD" stroke-width="1.6" />
          </template>
          <template v-else-if="item.type === 'wall'">
            <rect x="12" y="6" width="6" height="18" rx="1" fill="#EDEAE1" stroke="#8A877E" stroke-width="1.6" />
          </template>
          <template v-else-if="item.type === 'spring'">
            <path d="M3 15 L7 15 L9 9 L13 21 L17 9 L21 21 L23 15 L27 15" fill="none" stroke="#B45309" stroke-width="1.8" stroke-linejoin="round" />
          </template>
          <template v-else-if="item.type === 'rope'">
            <path d="M3 10 Q15 20 27 10" fill="none" stroke="#8A877E" stroke-width="1.8" stroke-dasharray="4 3" />
          </template>
          <template v-else-if="blueprintIcon(item.type)">
            <path :d="blueprintIcon(item.type)" fill="none" stroke="#5F5E5A" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
          </template>
          <template v-else>
            <circle cx="15" cy="15" r="6" fill="#E1F5EE" stroke="#1D9E75" stroke-width="1.6" />
          </template>
        </svg>
        <span class="label">{{ item.label }}</span>
        <span class="desc">{{ item.desc }}</span>
      </button>
    </div>
    <div class="hint">点击组件加入画布<br />在画布中拖动可移动位置</div>
  </aside>
</template>

<style scoped>
.palette {
  border-right: 0.5px solid var(--line);
  background: var(--panel-2);
  overflow-y: auto;
}

.list {
  padding: 0 10px;
  display: grid;
  gap: 8px;
}

.card {
  display: grid;
  grid-template-columns: 30px 1fr;
  grid-template-rows: auto auto;
  gap: 0 8px;
  align-items: center;
  padding: 8px 10px;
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
  font-size: 12px;
  color: var(--text);
}

.desc {
  font-size: 11px;
  color: var(--text-3);
}
</style>
