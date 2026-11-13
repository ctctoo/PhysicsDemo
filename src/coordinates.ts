/**
 * 坐标系（标注实体 / AnnotationEntity）与坐标转换服务。
 *
 * 这是纯数据 + 纯函数模块：不依赖 Vue、画布或物理引擎，也不修改任何现有文件。
 * 受力分析、矢量、轨迹、运动学、圆周运动模块都可以直接复用它。
 *
 * 四条设计约束：
 *  1. 坐标系没有质量、不参与碰撞、不进物理世界；它只描述「参考系」。
 *     因此它独立定义，不塞进 Entity / EntityType。后续集成时以
 *     `Scene.coordinateSystems?: CoordinateSystem[]` 挂载（可选字段，旧场景兼容）。
 *  2. 一切位置用【世界坐标】保存，单位米，Y 轴向上（与 planck 世界一致）。
 *     Canvas 像素 Y 向下只在渲染适配层处理；模型里不保存任何屏幕像素值，
 *     否则画布缩放/平移后坐标会错位。刻度所需的像素比例由渲染层按相机
 *     scale 现场计算并作为参数传入，不写进本模型。
 *  3. 角度内部一律【弧度】，界面显示时再转角度。
 *  4. 点变换要减原点，矢量变换【不减原点】——受力分析最容易在这里写错。
 *
 * 坐标约定：rotation 是 X 轴正方向与世界 X 轴的夹角（逆时针为正）。
 *   ex = ( cosθ,  sinθ )
 *   ey = (-sinθ,  cosθ )
 * 世界点 P 的局部坐标：
 *   x' =  (x-x₀)cosθ + (y-y₀)sinθ
 *   y' = -(x-x₀)sinθ + (y-y₀)cosθ
 */
import type { Vec2Model } from './types';

export type CoordinateSystemType = 'global' | 'rotated' | 'attached';
export type LengthUnit = 'm' | 'cm' | 'mm';

export interface CoordinateDisplay {
  visible: boolean;
  /** 是否显示 X / Y 轴名称 */
  showLabels: boolean;
  /** 是否显示刻度线 */
  showTicks: boolean;
  /** 是否显示坐标数值 */
  showValues: boolean;
  /** 是否显示随坐标系旋转的辅助网格 */
  showGrid: boolean;
  /** 是否标注原点 O */
  showOrigin: boolean;
  xColor: string;
  yColor: string;
  /** 轴的【显示长度】，世界单位米。纯粹是视觉属性，不改变坐标数值 */
  axisLength: number;
}

export interface CoordinateScale {
  /** 每格代表的物理长度，始终是【世界单位：米】 */
  tickInterval: number;
  /** 只影响刻度标签的文字，不参与任何物理计算 */
  unit: LengthUnit;
}

export interface CoordinateSystem {
  id: string;
  name: string;
  type: CoordinateSystemType;
  /** 原点，世界坐标（米） */
  origin: Vec2Model;
  /** X 轴方向，弧度 */
  rotation: number;
  display: CoordinateDisplay;
  scale: CoordinateScale;
  /** type === 'attached' 时跟随的物体 id（第二阶段） */
  attachedBodyId?: string;
}

export const DEFAULT_DISPLAY: CoordinateDisplay = {
  visible: true,
  showLabels: true,
  showTicks: true,
  showValues: true,
  showGrid: false,
  showOrigin: true,
  xColor: '#2F6FD0',
  yColor: '#1D9E75',
  axisLength: 3,
};

export const DEFAULT_SCALE: CoordinateScale = { tickInterval: 1, unit: 'm' };

/** 单位换算：物理世界内部只用米 */
export const UNIT_METERS: Record<LengthUnit, number> = { m: 1, cm: 0.01, mm: 0.001 };

export const toMeters = (value: number, unit: LengthUnit): number => value * UNIT_METERS[unit];
export const fromMeters = (meters: number, unit: LengthUnit): number => meters / UNIT_METERS[unit];

/** 刻度标签：把世界单位的刻度值换算成面板所选单位 */
export function formatTick(meters: number, unit: LengthUnit): string {
  const v = fromMeters(meters, unit);
  return `${Number(v.toFixed(3))}`;
}

export const radians = (deg: number): number => (deg * Math.PI) / 180;
export const degrees = (rad: number): number => (rad * 180) / Math.PI;

/** 归一化到 (-π, π]，避免面板上出现 370° 这类数值 */
export function normalizeRotation(rad: number): number {
  let a = rad % (2 * Math.PI);
  if (a > Math.PI) a -= 2 * Math.PI;
  if (a <= -Math.PI) a += 2 * Math.PI;
  return a;
}

/** Shift + 拖动的角度吸附 */
export function snapAngle(rad: number, stepDeg = 15): number {
  const step = radians(stepDeg);
  return Math.round(rad / step) * step;
}

export function createCoordinateSystem(
  id: string,
  origin: Vec2Model,
  rotation = 0,
  overrides: Partial<Pick<CoordinateSystem, 'name' | 'type' | 'attachedBodyId' | 'display' | 'scale'>> = {}
): CoordinateSystem {
  return {
    id,
    name: overrides.name ?? '坐标系',
    type: overrides.type ?? (Math.abs(normalizeRotation(rotation)) < 1e-9 ? 'global' : 'rotated'),
    origin: { x: origin.x, y: origin.y },
    rotation: normalizeRotation(rotation),
    display: { ...DEFAULT_DISPLAY, ...(overrides.display ?? {}) },
    scale: { ...DEFAULT_SCALE, ...(overrides.scale ?? {}) },
    attachedBodyId: overrides.attachedBodyId,
  };
}

/* ---------------- 坐标转换服务 ---------------- */

/** X / Y 轴的单位向量（世界坐标） */
export function basis(cs: CoordinateSystem): { ex: Vec2Model; ey: Vec2Model } {
  const c = Math.cos(cs.rotation);
  const s = Math.sin(cs.rotation);
  return { ex: { x: c, y: s }, ey: { x: -s, y: c } };
}

/** 世界点 → 局部点（减原点） */
export function worldToLocal(point: Vec2Model, cs: CoordinateSystem): Vec2Model {
  const dx = point.x - cs.origin.x;
  const dy = point.y - cs.origin.y;
  const c = Math.cos(cs.rotation);
  const s = Math.sin(cs.rotation);
  return { x: dx * c + dy * s, y: -dx * s + dy * c };
}

/** 局部点 → 世界点 */
export function localToWorld(point: Vec2Model, cs: CoordinateSystem): Vec2Model {
  const c = Math.cos(cs.rotation);
  const s = Math.sin(cs.rotation);
  return {
    x: cs.origin.x + point.x * c - point.y * s,
    y: cs.origin.y + point.x * s + point.y * c,
  };
}

/** 世界矢量 → 局部矢量（不减原点！力、速度、加速度都用这个） */
export function worldVectorToLocal(vector: Vec2Model, cs: CoordinateSystem): Vec2Model {
  const c = Math.cos(cs.rotation);
  const s = Math.sin(cs.rotation);
  return { x: vector.x * c + vector.y * s, y: -vector.x * s + vector.y * c };
}

/** 局部矢量 → 世界矢量 */
export function localVectorToWorld(vector: Vec2Model, cs: CoordinateSystem): Vec2Model {
  const c = Math.cos(cs.rotation);
  const s = Math.sin(cs.rotation);
  return { x: vector.x * c - vector.y * s, y: vector.x * s + vector.y * c };
}

/* ---------------- 受力 / 运动学分析辅助 ---------------- */

/**
 * 重力加速度在局部坐标系的分量。
 *
 * 斜面向右下倾角 α，把 X 轴取为「沿斜面向下」时 rotation = -α，于是
 *   gx =  g·sinα      （沿斜面向下，正是课本的 mg·sinθ）
 *   gy = -g·cosα      （垂直斜面向里，对应 -mg·cosθ）
 * 与课本公式一致，可直接给受力分析面板用。
 */
export function gravityComponents(cs: CoordinateSystem, g = 9.8): Vec2Model {
  return worldVectorToLocal({ x: 0, y: -g }, cs);
}

/** 把任意世界矢量（力/速度/加速度）分解到局部坐标轴 */
export function decomposeVector(
  vector: Vec2Model,
  cs: CoordinateSystem
): { x: number; y: number; magnitude: number; angle: number } {
  const local = worldVectorToLocal(vector, cs);
  return {
    x: local.x,
    y: local.y,
    magnitude: Math.hypot(local.x, local.y),
    angle: Math.atan2(local.y, local.x),
  };
}

/* ---------------- 随物体运动的局部坐标系（预留） ---------------- */

/**
 * 解析原点：attached 类型且给了物体位置时跟随物体，否则用保存的世界原点。
 * 第二阶段接入，本模块不主动读引擎状态，保持零耦合。
 */
export function resolveOrigin(cs: CoordinateSystem, bodyPosition?: Vec2Model): Vec2Model {
  if (cs.type === 'attached' && bodyPosition) return { x: bodyPosition.x, y: bodyPosition.y };
  return { x: cs.origin.x, y: cs.origin.y };
}

/**
 * 解析方向：圆周运动若给出径向，X 轴沿径向、Y 轴自动沿切向（逆时针 90°）；
 * 否则用保存的 rotation。P3 阶段接入。
 */
export function resolveRotation(cs: CoordinateSystem, radial?: Vec2Model): number {
  if (cs.type === 'attached' && radial) return normalizeRotation(Math.atan2(radial.y, radial.x));
  return cs.rotation;
}

/* ---------------- 渲染 / 交互辅助（纯数据，供 CoordinateLayer 复用） ---------------- */

/** 命中判定的屏幕半径（像素），渲染层可按相机 scale 调整 */
export const HANDLE_HIT_PX = 9;

/**
 * 各手柄的【世界坐标】。画布层换算成像素后做命中检测，
 * 这里不出现任何屏幕坐标，缩放平移后不会错位。
 */
export function handles(cs: CoordinateSystem): {
  origin: Vec2Model;
  xEnd: Vec2Model;
  yEnd: Vec2Model;
  rotate: Vec2Model;
} {
  const { ex, ey } = basis(cs);
  const L = Math.max(0.2, cs.display.axisLength);
  const O = cs.origin;
  return {
    origin: { x: O.x, y: O.y },
    xEnd: { x: O.x + ex.x * L, y: O.y + ex.y * L },
    yEnd: { x: O.x + ey.x * L, y: O.y + ey.y * L },
    // 旋转手柄放在 X 轴中段、沿 +Y 侧偏一点，避免和轴端手柄重叠
    rotate: {
      x: O.x + ex.x * L * 0.62 + ey.x * 0.38,
      y: O.y + ex.y * L * 0.62 + ey.y * 0.38,
    },
  };
}

/** 沿两条轴生成刻度点（局部坐标），渲染层再转世界坐标 */
export function tickMarks(cs: CoordinateSystem): { axis: 'x' | 'y'; value: number; at: Vec2Model }[] {
  const L = Math.max(0.2, cs.display.axisLength);
  const step = Math.max(1e-6, cs.scale.tickInterval);
  const out: { axis: 'x' | 'y'; value: number; at: Vec2Model }[] = [];
  for (let v = step; v <= L + 1e-9; v += step) {
    out.push({ axis: 'x', value: v, at: { x: v, y: 0 } });
    out.push({ axis: 'y', value: v, at: { x: 0, y: v } });
    out.push({ axis: 'x', value: -v, at: { x: -v, y: 0 } });
    out.push({ axis: 'y', value: -v, at: { x: 0, y: -v } });
  }
  return out;
}
