<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
  annotation,
  beginStroke,
  beginTextDraft,
  cancelTextDraft,
  commitTextDraft,
  drawStroke,
  eraseAt,
  extendStroke,
  finishStroke,
} from '../annotation';

const host = ref<HTMLDivElement | null>(null);
const canvasRef = ref<HTMLCanvasElement | null>(null);
const textInput = ref<HTMLInputElement | null>(null);
let ctx: CanvasRenderingContext2D | null = null;
let ro: ResizeObserver | null = null;
let drawing = false;
let erasing = false;
let dpr = 1;

function resize(): void {
  const el = canvasRef.value;
  const parent = host.value?.parentElement;
  if (!el || !parent) return;
  dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, parent.clientWidth);
  const h = Math.max(1, parent.clientHeight);
  el.width = Math.floor(w * dpr);
  el.height = Math.floor(h * dpr);
  el.style.width = `${w}px`;
  el.style.height = `${h}px`;
  ctx = el.getContext('2d');
  draw();
}

function draw(): void {
  const el = canvasRef.value;
  if (!el || !ctx) return;
  const w = el.width / dpr;
  const h = el.height / dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  for (const stroke of annotation.strokes) drawStroke(ctx, stroke);
}

function pointOf(ev: PointerEvent): { x: number; y: number } {
  const el = canvasRef.value!;
  const rect = el.getBoundingClientRect();
  return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
}

function onDown(ev: PointerEvent): void {
  if (annotation.tool === 'none') return;
  ev.preventDefault();
  const p = pointOf(ev);
  if (annotation.tool === 'text') {
    beginTextDraft(p);
    void nextTick(() => textInput.value?.focus());
    return;
  }
  if (annotation.tool === 'eraser') {
    erasing = true;
    eraseAt(p);
    canvasRef.value?.setPointerCapture(ev.pointerId);
    return;
  }
  drawing = true;
  beginStroke(annotation.tool, p);
  canvasRef.value?.setPointerCapture(ev.pointerId);
}

function onMove(ev: PointerEvent): void {
  if (!drawing && !erasing) return;
  const p = pointOf(ev);
  if (erasing) eraseAt(p);
  else extendStroke(p);
}

function onUp(ev: PointerEvent): void {
  if (!drawing && !erasing) return;
  if (drawing) finishStroke();
  drawing = false;
  erasing = false;
  try {
    canvasRef.value?.releasePointerCapture(ev.pointerId);
  } catch {
    /* 指针已释放 */
  }
}

function onTextKey(ev: KeyboardEvent): void {
  if (ev.key === 'Enter') {
    ev.preventDefault();
    commitTextDraft();
  } else if (ev.key === 'Escape') {
    ev.preventDefault();
    cancelTextDraft();
  }
  ev.stopPropagation();
}

watch(() => annotation.version, draw);

onMounted(() => {
  resize();
  ro = new ResizeObserver(resize);
  if (host.value?.parentElement) ro.observe(host.value.parentElement);
});

onBeforeUnmount(() => {
  ro?.disconnect();
  drawing = false;
  erasing = false;
});
</script>

<template>
  <div ref="host" class="annotation-layer" :class="{ active: annotation.tool !== 'none' }">
    <canvas
      ref="canvasRef"
      data-annotation="1"
      :style="{ pointerEvents: annotation.tool === 'none' ? 'none' : 'auto' }"
      @pointerdown="onDown"
      @pointermove="onMove"
      @pointerup="onUp"
      @pointercancel="onUp"
      @lostpointercapture="onUp"
      @contextmenu.prevent
    ></canvas>
    <input
      v-if="annotation.textDraft"
      ref="textInput"
      v-model="annotation.textDraft.value"
      class="text-draft"
      :style="{ left: `${annotation.textDraft.x}px`, top: `${annotation.textDraft.y - 22}px`, color: annotation.color }"
      placeholder="输入批注，回车确认"
      aria-label="批注文字"
      @keydown="onTextKey"
      @blur="commitTextDraft"
    />
  </div>
</template>

<style scoped>
.annotation-layer {
  position: absolute;
  inset: 0;
  z-index: 5;
  pointer-events: none;
}

.annotation-layer canvas {
  display: block;
  touch-action: none;
  cursor: default;
}

.annotation-layer.active canvas {
  cursor: crosshair;
}

.text-draft {
  position: absolute;
  width: 220px;
  height: 30px;
  padding: 0 8px;
  border: 1.5px solid currentColor;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.96);
  font-family: inherit;
  font-size: 14px;
  outline: none;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.12);
}
</style>
