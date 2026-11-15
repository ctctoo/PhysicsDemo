import type { EntityType, SceneMode } from './types';
import { BLUEPRINT_BY_TYPE } from './extra-components';

export interface ParamField {
  key: string;
  label: string;
  unit?: string;
  kind: 'number' | 'select' | 'boolean';
  min?: number;
  max?: number;
  step?: number;
  options?: { label: string; value: string }[];
  hint?: string;
  mode: SceneMode;
}

const BOTH: SceneMode = 'junior';
const SENIOR: SceneMode = 'senior';

/**
 * 手动施加的恒力。接通 physics-state 里早就预留、但一直没有来源的 external 力类型：
 * 力由引擎每步施加并登记进统一受力管线，受力图 / 合力 / 实验报告都会显示它。
 */
const EXTERNAL_FIELDS: ParamField[] = [
  {
    key: 'fx',
    label: '外力 Fx',
    unit: 'N',
    kind: 'number',
    min: -100,
    max: 100,
    step: 0.5,
    hint: '沿 +x 方向的恒力（负值为向左）；与重力、场力一样每步施加，受力图中显示为「外力」',
    mode: SENIOR,
  },
  {
    key: 'fy',
    label: '外力 Fy',
    unit: 'N',
    kind: 'number',
    min: -100,
    max: 100,
    step: 0.5,
    hint: '沿 +y 方向的恒力（负值为向下）；可用于演示拉力、推力与 F=ma',
    mode: SENIOR,
  },
];

export const PARAM_SCHEMA: Record<EntityType, ParamField[]> = {
  arc: BLUEPRINT_BY_TYPE.arc.fields,
  valley: BLUEPRINT_BY_TYPE.valley.fields,
  rough: BLUEPRINT_BY_TYPE.rough.fields,
  parabola: BLUEPRINT_BY_TYPE.parabola.fields,
  stairs: BLUEPRINT_BY_TYPE.stairs.fields,
  bumper: BLUEPRINT_BY_TYPE.bumper.fields,
  pendulum: BLUEPRINT_BY_TYPE.pendulum.fields,
  efield: BLUEPRINT_BY_TYPE.efield.fields,
  wedge: BLUEPRINT_BY_TYPE.wedge.fields,
  pulley: BLUEPRINT_BY_TYPE.pulley.fields,
  track: [
    {
      key: 'friction',
      label: '表面摩擦',
      unit: 'μ',
      kind: 'number',
      min: 0,
      max: 1,
      step: 0.01,
      hint: '这个面的粗糙度：物块在它上面滑动时生效的摩擦因数',
      mode: BOTH,
    },
  ],
  ring: [
    { key: 'radius', label: '半径', unit: 'm', kind: 'number', min: 0.3, max: 4, step: 0.05, mode: BOTH },
    {
      key: 'wall',
      label: '壁面模型',
      kind: 'select',
      options: [
        { label: '内壁（绳模型）', value: 'inner' },
        { label: '外壁（拱桥/杆模型）', value: 'outer' },
      ],
      hint: '内壁只提供指向圆心的支持力，速度不足时物体会脱离',
      mode: BOTH,
    },
  ],
  block: [
    { key: 'mass', label: '质量', unit: 'kg', kind: 'number', min: 0.1, max: 20, step: 0.1, mode: BOTH },
    { key: 'v0', label: '初速度', unit: 'm/s', kind: 'number', min: 0, max: 30, step: 0.1, mode: BOTH },
    { key: 'direction', label: '初速度方向', unit: '°', kind: 'number', min: 0, max: 360, step: 5, mode: BOTH },
    {
      key: 'spin',
      label: '允许转动',
      kind: 'boolean',
      hint: '关闭＝质点模型（默认）：贴轨躺平、不翻滚，接缝与圆角按光滑轨道处理，机械能守恒；打开＝真实刚体：会翻滚、会翻面，过弯有真实碰撞损失',
      mode: SENIOR,
    },
    {
      key: 'width',
      label: '长度',
      unit: 'm',
      kind: 'number',
      min: 0.1,
      max: 3,
      step: 0.05,
      hint: '碰撞体是与画面一致的「长度 × 高度」矩形',
      mode: SENIOR,
    },
    { key: 'height', label: '高度', unit: 'm', kind: 'number', min: 0.1, max: 3, step: 0.05, mode: SENIOR },
    {
      key: 'friction',
      label: '与其他物体摩擦',
      unit: 'μ',
      kind: 'number',
      min: 0,
      max: 1,
      step: 0.01,
      hint: '只在物体与物体接触时生效（如滑块叠在木板上）；两边设成相同值即等于课本的 μ',
      mode: BOTH,
    },
    {
      key: 'restitution',
      label: '弹性系数',
      unit: 'e',
      kind: 'number',
      min: 0,
      max: 1,
      step: 0.01,
      mode: SENIOR,
      hint: '0＝不反弹，1＝完全弹性；反弹高度 h′＝e²h。撞固定面用这个值，两物相撞取较大者',
    },
    {
      key: 'charge',
      label: '电荷量',
      unit: 'C',
      kind: 'number',
      min: -1,
      max: 1,
      step: 0.01,
      hint: '只有电磁场区域内的带电体才受场力：F = qE（正电荷沿电场方向受力），磁场中做圆周运动',
      mode: SENIOR,
    },
    ...EXTERNAL_FIELDS,
  ],
  ball: [
    { key: 'mass', label: '质量', unit: 'kg', kind: 'number', min: 0.05, max: 20, step: 0.05, mode: BOTH },
    { key: 'v0', label: '初速度', unit: 'm/s', kind: 'number', min: 0, max: 30, step: 0.1, mode: BOTH },
    { key: 'direction', label: '初速度方向', unit: '°', kind: 'number', min: 0, max: 360, step: 5, mode: BOTH },
    {
      key: 'spin',
      label: '允许转动',
      kind: 'boolean',
      hint: '关闭＝质点模型（默认），按 a=g(sinθ−μcosθ) 滑动；打开＝真实滚动，a=2/3·g·sinθ（二维圆盘）',
      mode: SENIOR,
    },
    { key: 'radius', label: '半径', unit: 'm', kind: 'number', min: 0.05, max: 0.6, step: 0.01, mode: SENIOR },
    {
      key: 'friction',
      label: '与其他物体摩擦',
      unit: 'μ',
      kind: 'number',
      min: 0,
      max: 1,
      step: 0.01,
      hint: '只在物体与物体接触时生效；两边设成相同值即等于课本的 μ',
      mode: BOTH,
    },
    {
      key: 'restitution',
      label: '弹性系数',
      unit: 'e',
      kind: 'number',
      min: 0,
      max: 1,
      step: 0.01,
      mode: SENIOR,
      hint: '0＝不反弹，1＝完全弹性；反弹高度 h′＝e²h。撞固定面用这个值，两物相撞取较大者',
    },
    {
      key: 'charge',
      label: '电荷量',
      unit: 'C',
      kind: 'number',
      min: -1,
      max: 1,
      step: 0.01,
      hint: '只有电磁场区域内的带电体才受场力：F = qE（正电荷沿电场方向受力），磁场中做圆周运动',
      mode: SENIOR,
    },
    ...EXTERNAL_FIELDS,
  ],
  wall: [
    { key: 'thickness', label: '厚度', unit: 'm', kind: 'number', min: 0.1, max: 2, step: 0.05, mode: BOTH },
    { key: 'height', label: '高度', unit: 'm', kind: 'number', min: 0.2, max: 8, step: 0.1, mode: BOTH },
    {
      key: 'friction',
      label: '表面摩擦',
      unit: 'μ',
      kind: 'number',
      min: 0,
      max: 1,
      step: 0.01,
      hint: '这个面的粗糙度：物块撞上它时生效的摩擦因数',
      mode: BOTH,
    },
  ],
  ground: [
    { key: 'width', label: '宽度', unit: 'm', kind: 'number', min: 2, max: 40, step: 0.5, mode: BOTH },
    { key: 'friction', label: '表面摩擦', unit: 'μ', kind: 'number', min: 0, max: 1, step: 0.01, mode: BOTH },
  ],
  incline: [
    {
      key: 'dir',
      label: '朝向',
      kind: 'select',
      options: [
        { label: '坡向右下 ↘', value: '1' },
        { label: '坡向左下 ↙', value: '-1' },
      ],
      hint: '斜面往哪边下坡；也可以直接拖动画布上的下端点',
      mode: BOTH,
    },
    {
      key: 'angle',
      label: '倾角',
      unit: '°',
      kind: 'number',
      min: 0,
      max: 85,
      step: 1,
      hint: '与水平面的夹角。也可以直接拖动画布上斜面的下端点来改角度',
      mode: BOTH,
    },
    { key: 'length', label: '斜面长', unit: 'm', kind: 'number', min: 0.5, max: 14, step: 0.1, mode: BOTH },
    { key: 'friction', label: '表面摩擦', unit: 'μ', kind: 'number', min: 0, max: 1, step: 0.01, mode: BOTH },
  ],
  spring: [
    { key: 'length', label: '长度', unit: 'm', kind: 'number', min: 0.2, max: 10, step: 0.1, mode: BOTH },
    { key: 'angle', label: '方向', unit: '°', kind: 'number', min: 0, max: 360, step: 5, mode: BOTH },
    {
      key: 'k',
      label: '劲度系数',
      unit: 'N/m',
      kind: 'number',
      min: 1,
      max: 300,
      step: 1,
      hint: '两端可在下方「两端连接」里分别设为固定或跟随某个物体，也可以直接在画布上拖动端点；T = 2π√(m/k)',
      mode: BOTH,
    },
    { key: 'damping', label: '阻尼比', kind: 'number', min: 0, max: 1, step: 0.02, mode: SENIOR },
  ],
  belt: [
    { key: 'length', label: '皮带长', unit: 'm', kind: 'number', min: 1, max: 14, step: 0.1, mode: BOTH },
    { key: 'speed', label: '带速', unit: 'm/s', kind: 'number', min: -10, max: 10, step: 0.1, hint: '正值向右、负值向左；物体与带同速后一起匀速', mode: BOTH },
    { key: 'friction', label: '表面摩擦', unit: 'μ', kind: 'number', min: 0, max: 1, step: 0.01, hint: '带面的粗糙度：滑动时 a=μg 直到与带共速', mode: BOTH },
  ],
  rope: [
    { key: 'length', label: '绳长', unit: 'm', kind: 'number', min: 0.2, max: 12, step: 0.1, mode: BOTH },
    { key: 'angle', label: '方向', unit: '°', kind: 'number', min: 0, max: 360, step: 5, mode: BOTH },
    {
      key: 'rigid',
      label: '刚化为轻杆',
      kind: 'boolean',
      hint: '关闭＝绳（只能拉，可松弛）；打开＝轻杆（可拉可压）',
      mode: SENIOR,
    },
  ],
};

export function visibleFields(type: EntityType, mode: SceneMode): ParamField[] {
  return PARAM_SCHEMA[type].filter((f) => mode === 'senior' || f.mode === 'junior');
}

/**
 * 参数取值范围的唯一来源。
 * 输入框与滑杆共用同一份 min/max：写入端（store）裁剪一次，显示端就不会出现
 * 「数字框 999、滑杆停在最大值」这种自相矛盾的状态。
 */
export function clampParam(type: EntityType, key: string, value: number): number {
  if (!Number.isFinite(value)) return value;
  const field = PARAM_SCHEMA[type].find((f) => f.key === key);
  if (!field || field.kind !== 'number') return value;
  const min = typeof field.min === 'number' ? field.min : -Infinity;
  const max = typeof field.max === 'number' ? field.max : Infinity;
  return Math.min(max, Math.max(min, value));
}

export function paramRange(type: EntityType, key: string): { min: number; max: number } | null {
  const field = PARAM_SCHEMA[type].find((f) => f.key === key);
  if (!field || field.kind !== 'number') return null;
  return {
    min: typeof field.min === 'number' ? field.min : -Infinity,
    max: typeof field.max === 'number' ? field.max : Infinity,
  };
}

export const ENTITY_LABEL: Record<EntityType, string> = {
  track: '轨道',
  ring: '圆环',
  arc: '半圆环',
  valley: 'V 形谷',
  rough: '粗糙段',
  parabola: '抛物线轨',
  stairs: '台阶',
  block: '滑块',
  ball: '小球',
  wall: '挡板',
  ground: '地面',
  incline: '斜面',
  spring: '弹簧',
  rope: '绳',
  belt: '传送带',
  bumper: '弹性缓冲垫',
  pendulum: '单摆',
  efield: '电磁场',
  wedge: '可动斜劈',
  pulley: '定滑轮',
};
