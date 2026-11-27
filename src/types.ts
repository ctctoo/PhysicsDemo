import type { CoordinateSystem } from './coordinates';

export interface Vec2Model {
  x: number;
  y: number;
}

export type EntityType =
  | 'track'
  | 'ring'
  | 'arc'
  | 'valley'
  | 'rough'
  | 'parabola'
  | 'stairs'
  | 'block'
  | 'ball'
  | 'wall'
  | 'ground'
  | 'incline'
  | 'spring'
  | 'rope'
  | 'belt'
  | 'bumper'
  | 'pendulum'
  | 'efield'
  | 'wedge'
  | 'pulley';

export interface Entity {
  id: string;
  type: EntityType;
  name: string;
  x: number;
  y: number;
  rotation: number;
  points?: Vec2Model[];
  params: Record<string, number | string | boolean>;
  style: { fill: string; stroke: string };
  /** 锁定后不可拖动/删除/改参数，但仍参与物理与受力分析 */
  locked?: boolean;
  /** 隐藏只影响渲染与命中，仍参与物理（面板会注明） */
  hidden?: boolean;
}

export interface SceneWorld {
  gravity: number;
  fixedStep: number;
}

export interface Scene {
  schemaVersion: string;
  meta: { name: string };
  world: SceneWorld;
  entities: Entity[];
  /**
   * 坐标系是标注实体（AnnotationEntity），不参与物理与碰撞。
   * 可选字段：旧场景文件没有它时按「无坐标系」处理，无需迁移。
   */
  coordinateSystems?: CoordinateSystem[];
}

export interface BodyState {
  x: number;
  y: number;
  angle: number;
  vx: number;
  vy: number;
}

export type SceneMode = 'junior' | 'senior';
