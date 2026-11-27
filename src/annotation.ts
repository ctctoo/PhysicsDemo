/**
 * 课堂批注：屏幕坐标的临时笔迹。
 *
 * 不写文档、不进撤销栈、不影响物理；退出演示时清空。
 * 演示模式锁定镜头，因此屏幕坐标不会与物体错位。
 */
import { reactive } from 'vue';

export type AnnotationTool = 'none' | 'pen' | 'arrow' | 'rect' | 'text' | 'eraser';

export interface StrokePoint {
  x: number;
  y: number;
}

export interface AnnotationStroke {
  id: string;
  tool: Exclude<AnnotationTool, 'none' | 'eraser'>;
  color: string;
  width: number;
  points: StrokePoint[];
  text?: string;
}

export const ANNOTATION_COLORS = ['#e11d48', '#f59e0b', '#2563eb', '#ffffff', '#111827'];

export const annotation = reactive({
  tool: 'none' as AnnotationTool,
  color: ANNOTATION_COLORS[0],
  width: 4,
  strokes: [] as AnnotationStroke[],
  redoStack: [] as AnnotationStroke[],
  /** 递增信号：画布据此重绘（比深度 watch 便宜） */
  version: 0,
  /** 文字输入草稿：由覆盖层渲染成小输入框 */
  textDraft: null as { x: number; y: number; value: string } | null,
});

let seq = 0;

function touch(): void {
  annotation.version += 1;
}

export function setAnnotationTool(tool: AnnotationTool): void {
  annotation.tool = tool;
  annotation.textDraft = null;
  touch();
}

export function setAnnotationColor(color: string): void {
  annotation.color = color;
  if (annotation.tool === 'none' || annotation.tool === 'eraser') annotation.tool = 'pen';
  touch();
}

export function setAnnotationWidth(width: number): void {
  annotation.width = width;
  touch();
}

export function beginStroke(tool: AnnotationStroke['tool'], p: StrokePoint): void {
  annotation.redoStack = [];
  annotation.strokes.push({
    id: `ink-${Date.now().toString(36)}-${(seq += 1)}`,
    tool,
    color: annotation.color,
    width: annotation.width,
    points: [{ ...p }],
  });
  touch();
}

export function extendStroke(p: StrokePoint): void {
  const stroke = annotation.strokes[annotation.strokes.length - 1];
  if (!stroke) return;
  if (stroke.tool === 'pen') {
    const last = stroke.points[stroke.points.length - 1];
    if (last && Math.hypot(p.x - last.x, p.y - last.y) < 1.5) return;
    stroke.points.push({ ...p });
  } else {
    stroke.points[1] = { ...p };
  }
  touch();
}

export function finishStroke(): void {
  const stroke = annotation.strokes[annotation.strokes.length - 1];
  if (!stroke) return;
  // 点一下没拖动：删掉，避免留下一个看不见的点
  if (stroke.points.length < 2 && stroke.tool !== 'pen') {
    annotation.strokes.pop();
  }
  touch();
}

export function addText(p: StrokePoint, text: string): void {
  const value = text.trim();
  if (!value) return;
  annotation.redoStack = [];
  annotation.strokes.push({
    id: `ink-${Date.now().toString(36)}-${(seq += 1)}`,
    tool: 'text',
    color: annotation.color,
    width: annotation.width,
    points: [{ ...p }],
    text: value.slice(0, 120),
  });
  touch();
}

/** 橡皮：擦掉与点击位置距离小于阈值（按线宽放宽）的整条笔迹 */
export function eraseAt(p: StrokePoint, radius = 14): void {
  const before = annotation.strokes.length;
  annotation.strokes = annotation.strokes.filter((s) => {
    if (s.tool === 'text') {
      return Math.hypot((s.points[0]?.x ?? 0) - p.x, (s.points[0]?.y ?? 0) - p.y) > radius + 10;
    }
    for (let i = 1; i < s.points.length; i += 1) {
      if (distanceToSegment(p, s.points[i - 1], s.points[i]) <= radius + s.width / 2) return false;
    }
    if (s.points.length === 1) {
      return Math.hypot(s.points[0].x - p.x, s.points[0].y - p.y) > radius;
    }
    return true;
  });
  if (annotation.strokes.length !== before) touch();
}

function distanceToSegment(p: StrokePoint, a: StrokePoint, b: StrokePoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-9) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

export function undoAnnotation(): void {
  const stroke = annotation.strokes.pop();
  if (!stroke) return;
  annotation.redoStack.push(stroke);
  touch();
}

export function redoAnnotation(): void {
  const stroke = annotation.redoStack.pop();
  if (!stroke) return;
  annotation.strokes.push(stroke);
  touch();
}

export function clearAnnotations(): void {
  if (!annotation.strokes.length) return;
  annotation.strokes = [];
  annotation.redoStack = [];
  touch();
}

export function beginTextDraft(p: StrokePoint): void {
  annotation.textDraft = { x: p.x, y: p.y, value: '' };
  touch();
}

export function commitTextDraft(): void {
  const draft = annotation.textDraft;
  annotation.textDraft = null;
  if (draft) addText({ x: draft.x, y: draft.y }, draft.value);
  touch();
}

export function cancelTextDraft(): void {
  annotation.textDraft = null;
  touch();
}

export function drawStroke(ctx: CanvasRenderingContext2D, s: AnnotationStroke): void {
  ctx.save();
  ctx.strokeStyle = s.color;
  ctx.fillStyle = s.color;
  ctx.lineWidth = s.width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (s.tool === 'text') {
    const p = s.points[0];
    ctx.font = '600 18px -apple-system, "PingFang SC", sans-serif';
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    if (p) ctx.strokeText(s.text ?? '', p.x, p.y);
    ctx.fillStyle = s.color;
    if (p) ctx.fillText(s.text ?? '', p.x, p.y);
    ctx.restore();
    return;
  }
  if (s.tool === 'pen') {
    if (s.points.length === 1) {
      const p = s.points[0];
      ctx.beginPath();
      ctx.arc(p.x, p.y, s.width / 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }
    ctx.beginPath();
    ctx.moveTo(s.points[0].x, s.points[0].y);
    for (let i = 1; i < s.points.length; i += 1) ctx.lineTo(s.points[i].x, s.points[i].y);
    ctx.stroke();
    ctx.restore();
    return;
  }
  const a = s.points[0];
  const b = s.points[1] ?? s.points[0];
  if (!a || !b) {
    ctx.restore();
    return;
  }
  if (s.tool === 'rect') {
    ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
    ctx.restore();
    return;
  }
  // 箭头
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
  const angle = Math.atan2(b.y - a.y, b.x - a.x);
  const head = Math.max(10, s.width * 3);
  ctx.beginPath();
  ctx.moveTo(b.x, b.y);
  ctx.lineTo(b.x - head * Math.cos(angle - 0.42), b.y - head * Math.sin(angle - 0.42));
  ctx.lineTo(b.x - head * Math.cos(angle + 0.42), b.y - head * Math.sin(angle + 0.42));
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}
