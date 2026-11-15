import type { EntityType } from './types';

/**
 * 组件库的唯一清单：类别、文案、图标都在这里，Palette 只负责渲染。
 * 图标是 30×30 viewBox 的内联 SVG 片段（静态常量，不含用户输入）。
 */
export type ComponentCategory = 'surface' | 'body' | 'link' | 'obstacle' | 'field';

export interface CatalogCategory {
  key: ComponentCategory;
  label: string;
  desc: string;
}

export interface CatalogItem {
  type: EntityType;
  label: string;
  desc: string;
  category: ComponentCategory;
  /** 30×30 viewBox 的内联 SVG */
  icon: string;
  /** 本次新增的组件，界面上打「新」标 */
  isNew?: boolean;
}

const stroke = (d: string, color = '#5F5E5A', width = 2) =>
  `<path d="${d}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;

export const CATEGORIES: CatalogCategory[] = [
  { key: 'surface', label: '面与轨道', desc: '物体在上面运动、发生碰撞的表面' },
  { key: 'body', label: '物体', desc: '可运动的刚体' },
  { key: 'link', label: '连接件', desc: '绳、弹簧与摆' },
  { key: 'obstacle', label: '障碍与缓冲', desc: '挡住或弹回物体' },
  { key: 'field', label: '场', desc: '不接触也能施力的区域' },
];

export const CATALOG: CatalogItem[] = [
  // ---------------- 面与轨道 ----------------
  { type: 'track', label: '轨道', desc: '折线/斜面导轨', category: 'surface', icon: stroke('M4 22 L14 12 L26 12') },
  {
    type: 'incline',
    label: '斜面',
    desc: '可调倾角',
    category: 'surface',
    icon: '<path d="M4 8 L22 22 L4 22 Z" fill="#F5F3EC" stroke="#5F5E5A" stroke-width="1.6" stroke-linejoin="round"/>',
  },
  {
    type: 'ground',
    label: '地面',
    desc: '水平支撑面',
    category: 'surface',
    icon:
      '<path d="M3 20 H27" stroke="#5F5E5A" stroke-width="2" stroke-linecap="round"/>' +
      '<path d="M7 20 l-4 6 M13 20 l-4 6 M19 20 l-4 6 M25 20 l-4 6" stroke="#C9C6BC" stroke-width="1"/>',
  },
  {
    type: 'belt',
    label: '传送带',
    desc: '可设带速',
    category: 'surface',
    icon:
      '<path d="M3 13 H27" stroke="#5F5E5A" stroke-width="2"/>' +
      '<circle cx="6" cy="20" r="3.2" fill="none" stroke="#5F5E5A" stroke-width="1.6"/>' +
      '<circle cx="24" cy="20" r="3.2" fill="none" stroke="#5F5E5A" stroke-width="1.6"/>',
  },
  { type: 'ring', label: '圆环', desc: '竖直圆轨道', category: 'surface', icon: '<circle cx="15" cy="15" r="9" fill="none" stroke="#5F5E5A" stroke-width="2"/>' },
  { type: 'arc', label: '半圆环', desc: '碗形谷/拱桥', category: 'surface', icon: stroke('M4 9 A11 11 0 0 0 26 9') },
  { type: 'parabola', label: '抛物线', desc: '弯曲轨道', category: 'surface', icon: stroke('M3 8 Q15 30 27 8'), isNew: true },
  { type: 'stairs', label: '台阶', desc: '多级碰撞', category: 'surface', icon: stroke('M3 22 H10 V16 H17 V10 H27'), isNew: true },
  { type: 'valley', label: 'V形谷', desc: '双斜面往返', category: 'surface', icon: stroke('M3 7 L15 24 L27 7') },
  {
    type: 'rough',
    label: '粗糙段',
    desc: '局部摩擦做功',
    category: 'surface',
    icon:
      '<path d="M3 18 H27" stroke="#8A877E" stroke-width="2"/>' +
      '<path d="M6 14 l3 4 M12 14 l3 4 M18 14 l3 4" stroke="#8A877E" stroke-width="1.4"/>',
  },

  // ---------------- 物体 ----------------
  {
    type: 'block',
    label: '滑块',
    desc: '可碰撞刚体',
    category: 'body',
    icon: '<rect x="7" y="11" width="16" height="10" rx="1" fill="#E6F1FB" stroke="#378ADD" stroke-width="1.6"/>',
  },
  {
    type: 'ball',
    label: '小球',
    desc: '圆形刚体',
    category: 'body',
    icon: '<circle cx="15" cy="15" r="7" fill="#E1F5EE" stroke="#1D9E75" stroke-width="1.6"/>',
  },

  // ---------------- 连接件 ----------------
  {
    type: 'spring',
    label: '弹簧',
    desc: '两端可拖拽连接',
    category: 'link',
    icon: stroke('M3 15 L7 15 L9 9 L13 21 L17 9 L21 21 L23 15 L27 15', '#B45309', 1.8),
  },
  {
    type: 'rope',
    label: '绳',
    desc: '只能拉不可伸',
    category: 'link',
    icon: '<path d="M3 10 Q15 20 27 10" fill="none" stroke="#8A877E" stroke-width="1.8" stroke-dasharray="4 3"/>',
  },
  { type: 'pendulum', label: '单摆', desc: '摆长/周期/张力', category: 'link', icon: stroke('M15 4 V18 M15 18 a4 4 0 1 0 0.01 0', '#8A877E', 1.8), isNew: true },

  // ---------------- 障碍与缓冲 ----------------
  {
    type: 'wall',
    label: '挡板',
    desc: '实心障碍物',
    category: 'obstacle',
    icon: '<rect x="12" y="6" width="6" height="18" rx="1" fill="#EDEAE1" stroke="#8A877E" stroke-width="1.6"/>',
  },
  { type: 'bumper', label: '缓冲垫', desc: '弹性回复，可设 e', category: 'obstacle', icon: stroke('M6 6 V24 M10 8 q6 7 0 14 M16 8 q6 7 0 14', '#1D9E75', 1.8), isNew: true },

  // ---------------- 场 ----------------
  {
    type: 'efield',
    label: '电磁场',
    desc: '匀强电场/磁场',
    category: 'field',
    icon:
      '<rect x="4" y="6" width="22" height="18" rx="1" fill="rgba(8,145,178,0.08)" stroke="#0891B2" stroke-width="1.2" stroke-dasharray="3 2"/>' +
      '<path d="M9 21 V11 M9 11 l-2 3 M9 11 l2 3 M15 21 V11 M15 11 l-2 3 M15 11 l2 3 M21 21 V11 M21 11 l-2 3 M21 11 l2 3" fill="none" stroke="#0891B2" stroke-width="1.3" stroke-linecap="round"/>',
    isNew: true,
  },

  // ---------------- 阶段 2 新增：动态斜劈 / 定滑轮 ----------------
  {
    type: 'wedge',
    label: '可动斜劈',
    desc: '动量守恒与相对运动',
    category: 'body',
    icon: '<path d="M4 22 L24 22 L24 8 Z" fill="#F1EFE8" stroke="#8A877E" stroke-width="1.6" stroke-linejoin="round"/>',
    isNew: true,
  },
  {
    type: 'pulley',
    label: '定滑轮',
    desc: '绳约束 / 阿特伍德机',
    category: 'link',
    icon: stroke('M15 10 a5 5 0 1 0 0.01 0 M15 5 V2 M9 10 V24 M21 10 V24'),
    isNew: true,
  },
];

export const CATALOG_BY_TYPE: Record<string, CatalogItem> = Object.fromEntries(
  CATALOG.map((c) => [c.type, c])
);

export function itemsOf(category: ComponentCategory): CatalogItem[] {
  return CATALOG.filter((c) => c.category === category);
}
