import { PhysicsEngine } from '../src/physics';
import { createDefaultScene } from '../src/scene';
const e = new PhysicsEngine();
const sc = createDefaultScene();
// 预热
for (let i = 0; i < 10; i += 1) e.build(sc, true);
const t0 = performance.now();
const N = 100;
for (let i = 0; i < N; i += 1) e.build(sc, true);
const dt = (performance.now() - t0) / N;
console.log(`重建一次场景耗时 ${dt.toFixed(2)} ms → 拖动滑杆 60fps 时每秒重建 ${(dt * 60 / 1000).toFixed(1)}% CPU`);
