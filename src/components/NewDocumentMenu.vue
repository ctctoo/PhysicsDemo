<script setup lang="ts">
defineProps<{ open: boolean }>();
const emit = defineEmits<{
  (e: 'blank'): void;
  (e: 'copy'): void;
  (e: 'close'): void;
}>();
</script>

<template>
  <div v-if="open" class="new-menu" @click.stop>
    <button class="opt" @click="emit('blank')">
      <span class="opt-title">空白实验</span>
      <span class="opt-desc">创建全新的空白画布 · 推荐默认</span>
    </button>
    <button class="opt" @click="emit('copy')">
      <span class="opt-title">从当前实验复制</span>
      <span class="opt-desc">复制物体、轨迹、坐标系与实验配置，ID 全部重新生成</span>
    </button>
    <div class="tip">新实验在独立标签中打开，不会覆盖当前实验。</div>
  </div>
</template>

<style scoped>
.new-menu {
  position: absolute;
  top: 32px;
  left: 0;
  z-index: 40;
  width: 248px;
  padding: 6px;
  background: var(--panel);
  border: 0.5px solid var(--line-strong);
  border-radius: 8px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.12);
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

.opt:hover {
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
