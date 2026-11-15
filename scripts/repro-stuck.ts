/** 复现「传送带·共速」卡死：逐步推进并监测单步耗时与非有限值。 */
import { readFileSync } from 'node:fs';
import { PhysicsEngine } from '../src/physics';
import type { Scene } from '../src/types';

const file = process.argv[2] ?? 'D:\\Chan\\下载\\传送带·共速.physdemo';
const raw = JSON.parse(readFileSync(file, 'utf8'));
const doc = raw.document ?? raw;
const DT = doc.scene.world.fixedStep as number;

function run(label: string, scene: Scene, steps: number) {
  console.log(`\n=== ${label} (${scene.entities.length} entities: ${scene.entities.map((e) => e.type).join(',')}) ===`);
  const e = new PhysicsEngine();
  const t0 = Date.now();
  e.build(scene, true);
  e.primeInitialForces();
  console.log(`build+prime: ${Date.now() - t0}ms, active=${e.active}`);
  const ballId = scene.entities.find((x) => x.type === 'ball')?.id;
  let maxStep = 0;
  let hung = false;
  let nonFinite = 0;
  for (let i = 1; i <= steps; i++) {
    const s = Date.now();
    try {
      e.step(DT);
    } catch (err) {
      console.log(`THROW at step ${i}: ${(err as Error)?.message}\n${(err as Error)?.stack}`);
      hung = true;
      break;
    }
    const ms = Date.now() - s;
    if (ms > maxStep) maxStep = ms;
    if (ms > 500) { console.log(`HANG at step ${i}: ${ms}ms`); hung = true; break; }
    const snap = e.snapshot(i, i * DT);
    for (const b of Object.values(snap.bodies)) {
      if (!Number.isFinite(b.position.x) || !Number.isFinite(b.position.y) || !Number.isFinite(b.rotation) || !Number.isFinite(b.velocity.x)) nonFinite++;
    }
    if (i % 240 === 0) {
      const b = ballId ? snap.bodies[ballId] : undefined;
      console.log(`t=${(i * DT).toFixed(1)}s ball=(${b?.position.x.toFixed(2)},${b?.position.y.toFixed(2)}) v=(${b?.velocity.x.toFixed(2)},${b?.velocity.y.toFixed(2)}) links=${Object.keys(snap.links).length} maxStep=${maxStep}ms`);
    }
  }
  console.log(`RESULT ${label}: hung=${hung} nonFinite=${nonFinite} maxStep=${maxStep}ms total=${Date.now() - t0}ms`);
}

run('design-scene', doc.scene as Scene, 7200);
run('simulationScene', doc.runtime.simulationScene as Scene, 7200);