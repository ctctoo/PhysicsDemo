<script setup lang="ts">
import { onMounted, ref } from 'vue';

const emit = defineEmits<{ (e: 'close'): void }>();
const closeBtn = ref<HTMLButtonElement | null>(null);

const groups: { title: string; rows: [string, string][] }[] = [
  {
    title: '播放与仿真',
    rows: [
      ['Space', '播放 / 暂停'],
      ['.', '单步前进一个物理步长'],
      [',', '单步后退'],
      ['R', '重置回编辑态（可 Ctrl+Z 撤销）'],
      ['F', '冻结并进入受力分析'],
      ['P', '进入 / 退出演示模式（演示中 Esc 也退出）'],
    ],
  },
  {
    title: '编辑组件',
    rows: [
      ['Ctrl+Z', '撤销'],
      ['Ctrl+Shift+Z / Ctrl+Y', '重做'],
      ['Ctrl+C / Ctrl+V', '复制 / 粘贴选中（多选时整组）'],
      ['Ctrl+A', '全选画布对象'],
      ['Shift+单击', '加选 / 取消加选'],
      ['空白处拖动', '框选（完全圈住的组件才会选中）'],
      ['Ctrl+G / Ctrl+Shift+G', '编组 / 解组'],
      ['Delete / Backspace', '删除选中组件或控制点'],
      ['方向键', '微移选中组件（Shift 大步）'],
      ['Esc', '取消选择 / 退出当前工具'],
    ],
  },
  {
    title: '画布与文档',
    rows: [
      ['滚轮', '缩放画布'],
      ['Alt / 中键拖拽', '平移画布'],
      ['双击轨道线段', '插入控制点'],
      ['M', '标尺 / 量角器：拖一条线读长度与倾角'],
      ['Ctrl+S', '保存当前实验（已绑定文件时同时写盘）'],
      ['Ctrl+O', '从磁盘打开实验'],
      ['Ctrl+Shift+S', '全部保存'],
      ['?', '打开 / 关闭本帮助'],
    ],
  },
];

onMounted(() => closeBtn.value?.focus());
</script>

<template>
  <div class="help-backdrop" @click.self="emit('close')">
    <div class="help" role="dialog" aria-modal="true" aria-label="快捷键与上手指南">
      <div class="help-head">
        <span class="help-title">快捷键 &amp; 上手指南</span>
        <button ref="closeBtn" class="help-close" aria-label="关闭帮助" @click="emit('close')">✕</button>
      </div>

      <div class="help-body">
        <div class="steps">
          <div class="steps-title">三步开始一道课本实验</div>
          <ol>
            <li>从左侧组件库拖入组件，或点顶部「新建」选一道<b>课本例题模板</b>，一键还原题目场景。</li>
            <li>点画布中的组件，在右侧<b>属性</b>面板调参数；重力 g 可一键切 <b>9.8 / 10</b>，圆环可一键设<b>过顶临界速度</b>。</li>
            <li>按 <b>Space</b> 播放观察；点物体或按 <b>F</b> 看受力分析，切到「运动」标签看实时读数。</li>
          </ol>
        </div>

        <div class="cols">
          <section v-for="g in groups" :key="g.title" class="col">
            <div class="col-title">{{ g.title }}</div>
            <div v-for="r in g.rows" :key="r[0]" class="row">
              <kbd>{{ r[0] }}</kbd>
              <span>{{ r[1] }}</span>
            </div>
          </section>
        </div>
      </div>

      <div class="help-foot">按 Esc 或 ? 关闭</div>
    </div>
  </div>
</template>

<style scoped>
.help-backdrop {
  position: fixed;
  inset: 0;
  z-index: 120;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(28, 28, 26, 0.42);
  padding: 24px;
}

.help {
  width: min(720px, 100%);
  max-height: 86vh;
  display: flex;
  flex-direction: column;
  background: var(--panel);
  border: 0.5px solid var(--line-strong);
  border-radius: 12px;
  box-shadow: 0 18px 50px rgba(0, 0, 0, 0.28);
  overflow: hidden;
}

.help-head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 18px;
  border-bottom: 0.5px solid var(--line);
}

.help-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--text);
}

.help-close {
  width: 26px;
  height: 26px;
  border: 0.5px solid var(--line);
  border-radius: 6px;
  background: var(--panel-2);
  color: var(--text-2);
  font-size: 13px;
  cursor: pointer;
  font-family: inherit;
}

.help-close:hover {
  color: var(--accent);
  border-color: var(--accent);
}

.help-close:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.help-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 16px 18px;
}

.steps {
  border: 0.5px solid var(--line);
  border-radius: 8px;
  background: var(--accent-soft);
  padding: 12px 14px;
  margin-bottom: 16px;
}

.steps-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--accent);
  margin-bottom: 6px;
}

.steps ol {
  margin: 0;
  padding-left: 18px;
  font-size: 12px;
  line-height: 1.85;
  color: var(--text-2);
}

.steps b {
  color: var(--text);
  font-weight: 600;
}

.cols {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: 16px;
}

.col-title {
  font-size: 11px;
  color: var(--text-3);
  letter-spacing: 0.04em;
  margin-bottom: 6px;
  padding-bottom: 4px;
  border-bottom: 0.5px solid var(--line);
}

.row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  font-size: 12px;
  line-height: 1.9;
  color: var(--text-2);
}

kbd {
  flex: none;
  min-width: 52px;
  text-align: center;
  font-family: inherit;
  font-size: 11px;
  color: var(--text);
  background: var(--panel-2);
  border: 0.5px solid var(--line-strong);
  border-bottom-width: 1.5px;
  border-radius: 4px;
  padding: 1px 5px;
  white-space: nowrap;
}

.help-foot {
  flex: none;
  padding: 10px 18px;
  border-top: 0.5px solid var(--line);
  font-size: 11px;
  color: var(--text-3);
  text-align: center;
}
</style>