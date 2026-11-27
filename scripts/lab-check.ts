/**
 * 数据表 / 曲线拟合 / 参数对照 / schema v3 的纯函数自检。
 * 不依赖浏览器，和 physics-check 一样直接跑在 Node 上。
 */
import { linearFit } from '../src/chart-fit';
import { applyPatch, runScene } from '../src/compare';
import { createBlankDocument, duplicateDocument } from '../src/document/DocumentFactory';
import { parseDocument, serializeDocument } from '../src/document/DocumentSerializer';
import { migrateDocument } from '../src/document/DocumentMigration';
import { TEMPLATE_BY_ID } from '../src/templates';

let pass = 0;
let fail = 0;

function ok(cond: boolean, msg: string): void {
  if (cond) {
    pass += 1;
    console.log(`OK    ${msg}`);
  } else {
    fail += 1;
    console.error(`FAIL  ${msg}`);
  }
}

function near(a: number, b: number, eps = 1e-6): boolean {
  return Math.abs(a - b) <= eps;
}

/* ---------------- 线性拟合 ---------------- */
{
  const ts = [0, 1, 2, 3, 4];
  const vs = ts.map((t) => 2 * t + 3);
  const fit = linearFit(ts, vs);
  ok(near(fit.k, 2, 1e-9), '拟合斜率 k=2');
  ok(near(fit.b, 3, 1e-9), '拟合截距 b=3');
  ok(near(fit.r2, 1, 1e-9), '完全线性 R²=1');
  const noisy = linearFit([0, 1, 2], [0, 1, 0]);
  ok(noisy.r2 >= 0 && noisy.r2 <= 1, 'R² 在 [0,1]');
  ok(linearFit([1], [1]).n === 1, '单点样本 n=1');
}

/* ---------------- A/B 对照：自由落体 ---------------- */
{
  const tpl = TEMPLATE_BY_ID['free-fall'];
  ok(!!tpl, '模板存在');
  if (tpl) {
    const scene = tpl.build();
    const body = scene.entities.find((e) => e.type === 'block' || e.type === 'ball');
    ok(!!body, '场景有可测物体');
    if (body) {
      const a = runScene(applyPatch(scene, { [body.id]: { mass: 1 } }), 1, body.id, 'A');
      const b = runScene(applyPatch(scene, { [body.id]: { mass: 4 } }), 1, body.id, 'B');
      ok(!!a && !!b, 'A/B 都能跑出结果');
      if (a && b) {
        ok(near(a.v, b.v, 1e-3), '自由落体末速度与质量无关');
        ok(a.y < scene.entities.find((e) => e.id === body.id)!.y, '物体向下运动');
        ok(Number.isFinite(a.e) && Number.isFinite(a.netF), '末态能量/合力为有限数');
      }
      const patched = applyPatch(scene, { [body.id]: { mass: 7 } });
      ok(patched.entities.find((e) => e.id === body.id)?.params.mass === 7, '参数补丁写入场景副本');
      ok(scene.entities.find((e) => e.id === body.id)?.params.mass !== 7, '原场景未被修改');
    }
  }
}

/* ---------------- schema v3 往返 ---------------- */
{
  const doc = createBlankDocument('v3 往返');
  doc.lab = {
    activeGroup: '第 1 组',
    rows: [
      { id: 'lab-1', group: '第 1 组', t: 0.5, bodyId: 'b1', bodyName: '滑块', v: 1, a: 2, x: 3, y: 4, e: 5, px: 6, py: 7, netF: 8, note: '测试' },
    ],
  };
  doc.annotations = [{ id: 'step-1', t: 1.2, title: '看这里', text: '支持力消失', pause: true }];
  const back = parseDocument(serializeDocument(doc));
  ok(back.schemaVersion === 3, 'schemaVersion=3');
  ok(back.lab?.rows.length === 1 && back.lab.rows[0].note === '测试', '数据表往返保留');
  ok(back.annotations?.length === 1 && back.annotations[0].title === '看这里', '讲解节点往返保留');

  const copy = duplicateDocument(doc, '副本');
  ok(copy.lab?.rows[0].id !== 'lab-1', '复制时数据行 id 重生成');
  ok(copy.annotations?.[0].id !== 'step-1', '复制时讲解点 id 重生成');

  const legacy = migrateDocument({
    schemaVersion: 2,
    id: 'doc-v2',
    title: '旧文件',
    scene: { schemaVersion: '1.0', meta: { name: '旧文件' }, world: { gravity: 9.8, fixedStep: 1 / 240 }, entities: [], coordinateSystems: [] },
  });
  ok(legacy.lab?.rows.length === 0, 'v2 旧文件补空数据表');
  ok(legacy.annotations?.length === 0, 'v2 旧文件补空讲解节点');
  ok(legacy.compare === null, 'v2 旧文件 compare=null');
}

console.log(`\n数据/对照自检：${pass + fail} 项，通过 ${pass}，失败 ${fail}`);
if (fail > 0) process.exit(1);
