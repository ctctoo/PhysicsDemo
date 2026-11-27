/**
 * A/B 参数对照：同一设计场景，顺序运行两组参数，返回可比较的末态指标。
 *
 * 不引入第二个活动引擎，也不污染当前文档：用临时 PhysicsEngine 跑完即销毁。
 * 这样控制变量法可以一键出结果，而工作区仍然保持「单活动引擎」的隔离模型。
 */
import { PhysicsEngine } from './physics';
import type { Scene } from './types';

export interface CompareMetrics {
  label: string;
  v: number;
  x: number;
  y: number;
  e: number;
  netF: number;
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

/** 把参数补丁写进场景副本；实体不存在时忽略 */
export function applyPatch(scene: Scene, patch: Record<string, Record<string, number | string | boolean>>): Scene {
  const next = clone(scene);
  for (const entity of next.entities) {
    const p = patch[entity.id];
    if (p) entity.params = { ...entity.params, ...p };
  }
  return next;
}

/** 从 t=0 跑固定时长，取指定物体的末态 */
export function runScene(scene: Scene, seconds: number, bodyId: string, label: string, smooth = true): CompareMetrics | null {
  const engine = new PhysicsEngine();
  try {
    engine.build(clone(scene), smooth);
    engine.primeInitialForces();
    const dt = scene.world.fixedStep || 1 / 240;
    const steps = Math.max(1, Math.round(seconds / dt));
    for (let i = 0; i < steps; i += 1) engine.step(dt);
    const snap = engine.snapshot(steps, steps * dt);
    const b = snap.bodies[bodyId];
    if (!b) return null;
    const v = Math.hypot(b.velocity.x, b.velocity.y);
    return {
      label,
      v,
      x: b.position.x,
      y: b.position.y,
      e: 0.5 * b.mass * v * v + b.mass * snap.gravity * b.position.y,
      netF: b.netMagnitude,
    };
  } catch {
    return null;
  } finally {
    engine.destroy();
  }
}
