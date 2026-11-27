<script setup lang="ts">
import { computed } from 'vue';
import { state, stepOnce, toggleAnalysis, togglePlay, setDisplayFlag, exitPresentation, setPresentationLocked } from '../store';
import {
  ANNOTATION_COLORS,
  annotation,
  clearAnnotations,
  redoAnnotation,
  setAnnotationColor,
  setAnnotationTool,
  undoAnnotation,
} from '../annotation';

const tools = [
  { key: 'pen', label: '笔', title: '自由画笔' },
  { key: 'arrow', label: '→', title: '箭头' },
  { key: 'rect', label: '□', title: '矩形框' },
  { key: 'text', label: '文', title: '文字' },
  { key: 'eraser', label: '擦', title: '橡皮（整笔擦除）' },
] as const;

const title = computed(() => state.scene.meta.name || '未命名实验');

function onTool(key: (typeof tools)[number]['key']): void {
  setAnnotationTool(annotation.tool === key ? 'none' : key);
}

async function toggleFullscreen(): Promise<void> {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch {
    state.status = '当前环境不允许全屏，可用系统快捷键 F11';
  }
}

function exit(): void {
  if (annotation.strokes.length && !window.confirm('退出演示会清除批注，继续？')) return;
  clearAnnotations();
  exitPresentation();
}
</script>

<template>
  <header class="pbar">
    <div class="ptitle">
      <span class="dot"></span>
      <span class="name">{{ title }}</span>
      <span class="badge">演示</span>
    </div>

    <div class="pcontrols">
      <button class="pbtn primary" :aria-label="state.running ? '暂停' : '播放'" @click="togglePlay">
        {{ state.running ? '暂停' : '播放' }}
      </button>
      <button class="pbtn" :disabled="state.running" title="前进一个物理步长 (.)" @click="stepOnce">单步</button>
      <button :class="['pbtn', { on: state.fbd.enabled }]" :aria-pressed="state.fbd.enabled" title="受力分析 (F)" @click="toggleAnalysis">受力</button>
      <select
        class="pspeed"
        :value="state.speed"
        title="播放倍速"
        @change="setDisplayFlag('speed', Number(($event.target as HTMLSelectElement).value))"
      >
        <option :value="0.1">0.1x</option>
        <option :value="0.25">0.25x</option>
        <option :value="0.5">0.5x</option>
        <option :value="1">1x</option>
        <option :value="2">2x</option>
        <option :value="4">4x</option>
      </select>
      <span class="psep"></span>
      <button :class="['pbtn', { on: annotation.tool !== 'none' }]" title="批注工具" @click="setAnnotationTool(annotation.tool === 'none' ? 'pen' : 'none')">批注</button>
      <button :class="['pbtn', { on: state.presentation.locked }]" :aria-pressed="state.presentation.locked" title="锁定后画布只可查看，不能拖动" @click="setPresentationLocked(!state.presentation.locked)">
        {{ state.presentation.locked ? '已锁定' : '可编辑' }}
      </button>
      <button class="pbtn" title="进入 / 退出系统全屏" @click="toggleFullscreen">全屏</button>
      <button class="pbtn exit" title="退出演示 (Esc)" @click="exit">退出</button>
    </div>

    <div v-if="annotation.tool !== 'none'" class="inkbar">
      <button
        v-for="t in tools"
        :key="t.key"
        :class="['inkbtn', { on: annotation.tool === t.key }]"
        :title="t.title"
        @click="onTool(t.key)"
      >{{ t.label }}</button>
      <span class="psep"></span>
      <button
        v-for="c in ANNOTATION_COLORS"
        :key="c"
        class="swatch"
        :class="{ on: annotation.color === c }"
        :style="{ background: c }"
        :aria-label="`批注颜色 ${c}`"
        @click="setAnnotationColor(c)"
      ></button>
      <button class="inkbtn" title="撤销一笔" @click="undoAnnotation">撤销</button>
      <button class="inkbtn" title="重做" @click="redoAnnotation">重做</button>
      <button class="inkbtn danger" title="清空批注" @click="clearAnnotations">清空</button>
      <span class="inktip">批注不写入实验文件；退出演示时清除</span>
    </div>
  </header>
</template>

<style scoped>
.pbar {
  flex: none;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 14px;
  padding: 7px 16px;
  background: #1f2937;
  color: #f9fafb;
  position: relative;
  z-index: 40;
}

.ptitle {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: #34d399;
}

.name {
  font-size: 14px;
  font-weight: 500;
  max-width: 32vw;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.badge {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.14);
  color: #d1d5db;
}

.pcontrols {
  margin-left: auto;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.pbtn {
  height: 30px;
  padding: 0 12px;
  border: 1px solid rgba(255, 255, 255, 0.22);
  border-radius: 7px;
  background: rgba(255, 255, 255, 0.06);
  color: #f3f4f6;
  font-family: inherit;
  font-size: 13px;
  cursor: pointer;
  white-space: nowrap;
}

.pbtn:hover {
  background: rgba(255, 255, 255, 0.14);
}

.pbtn.primary {
  background: #2563eb;
  border-color: #2563eb;
}

.pbtn.on {
  background: #f9fafb;
  color: #111827;
  border-color: #f9fafb;
}

.pbtn:disabled {
  opacity: 0.4;
  cursor: default;
}

.pbtn.exit {
  border-color: rgba(248, 113, 113, 0.55);
  color: #fecaca;
}

.pspeed {
  height: 30px;
  border-radius: 7px;
  border: 1px solid rgba(255, 255, 255, 0.22);
  background: #111827;
  color: #f3f4f6;
  font-family: inherit;
  font-size: 13px;
  padding: 0 4px;
}

.psep {
  width: 1px;
  height: 18px;
  background: rgba(255, 255, 255, 0.2);
  margin: 0 2px;
}

.inkbar {
  flex-basis: 100%;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding-top: 6px;
  border-top: 1px solid rgba(255, 255, 255, 0.12);
}

.inkbtn {
  height: 26px;
  padding: 0 9px;
  border: 1px solid rgba(255, 255, 255, 0.22);
  border-radius: 6px;
  background: transparent;
  color: #e5e7eb;
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
}

.inkbtn.on {
  background: #f9fafb;
  color: #111827;
}

.inkbtn.danger {
  color: #fecaca;
  border-color: rgba(248, 113, 113, 0.45);
}

.swatch {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  border: 2px solid rgba(255, 255, 255, 0.35);
  cursor: pointer;
  padding: 0;
}

.swatch.on {
  border-color: #f9fafb;
  transform: scale(1.12);
}

.inktip {
  margin-left: auto;
  font-size: 11px;
  color: #9ca3af;
}
</style>
