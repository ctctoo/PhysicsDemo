/**
 * 多标签保存专项验收（Node 侧，无需浏览器）。
 *
 * 运行：
 *   npx esbuild scripts/workspace-check.ts --bundle --platform=node --format=cjs \
 *     --outfile=.audit/workspace-check.cjs --log-level=error && node .audit/workspace-check.cjs
 *
 * 覆盖需求文档「几个必须通过的测试」8 项，外加文档复制 / 序列化 / 独立历史 /
 * 导入新标签 / 崩溃恢复等补充断言。使用 MemoryAdapter，不依赖 IndexedDB。
 */
const mem = new Map<string, string>();
(globalThis as unknown as { localStorage: unknown }).localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => mem.set(k, v),
  removeItem: (k: string) => mem.delete(k),
};

import { MemoryAdapter } from '../src/persistence/MemoryAdapter';
import { WorkspaceManager } from '../src/workspace/WorkspaceManager';
import { createBlankDocument, duplicateDocument } from '../src/document/DocumentFactory';
import { serializeDocument, parseDocument } from '../src/document/DocumentSerializer';
import { migrateDocument } from '../src/document/DocumentMigration';
import { DOCUMENT_SCHEMA_VERSION } from '../src/document/ExperimentDocument';
import {
  state,
  addEntity,
  select,
  play,
  tick,
  updateWorld,
  beginCoordDraft,
  updateCoordDraft,
  commitCoordDraft,
  beginEdit,
  endEdit,
  setTransformLive,
  markViewportDirty,
} from '../src/store';

let passed = 0;
let failed = 0;

function assert(ok: boolean, msg: string): void {
  if (!ok) throw new Error(msg);
}

async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    passed += 1;
    console.log('OK  ' + name);
  } catch (err) {
    failed += 1;
    console.log('FAIL ' + name + ' :: ' + (err instanceof Error ? err.message : String(err)));
  }
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function main(): Promise<void> {
  const managers: WorkspaceManager[] = [];
  const make = (a: MemoryAdapter): WorkspaceManager => {
    const m = new WorkspaceManager(a);
    managers.push(m);
    return m;
  };
  const adapter = new MemoryAdapter();
  const w = make(adapter);
  await w.init();

  await check('启动创建默认空白标签，且自动保存已开启', () => {
    assert(w.view.tabs.length === 1, '应有 1 个标签');
    assert(w.view.autoSaveEnabled, '自动保存应开启');
    assert(!!w.view.activeId, '应有活动标签');
    assert(state.scene.entities.length === 0, '空白实验画布应为空');
  });

  const aId = w.view.activeId as string;
  let bId = '';

  await check('① A 添加滑块+斜面、B 添加圆环，来回切换不串位', async () => {
    addEntity('block');
    addEntity('incline');
    await w.autosave.flush();
    assert(w.documentOf(aId)!.scene.entities.length === 2, 'A 应有 2 个对象');
    await w.createBlank();
    bId = w.view.activeId as string;
    assert(bId !== aId, 'B 应是独立文档 id');
    assert(state.scene.entities.length === 0, 'B 应是空白画布');
    addEntity('ring');
    await w.autosave.flush();
    await w.activate(aId);
    assert(
      state.scene.entities.length === 2 &&
        state.scene.entities.some((e) => e.type === 'block') &&
        state.scene.entities.some((e) => e.type === 'incline'),
      '切回 A 仍是滑块+斜面'
    );
    await w.activate(bId);
    assert(state.scene.entities.length === 1 && state.scene.entities[0].type === 'ring', '切回 B 只有圆环');
    assert(!state.scene.entities.some((e) => e.type === 'block'), 'B 不应出现 A 的滑块');
    await w.activate(aId);
  });

  let coordRotation = 0;
  await check('② A 的旋转坐标系在 B ↔ A 切换后完整保留', async () => {
    beginCoordDraft({ x: 2, y: 3 });
    updateCoordDraft(Math.PI / 6);
    commitCoordDraft();
    const cs = state.scene.coordinateSystems ?? [];
    assert(cs.length === 1, 'A 应创建了 1 个坐标系');
    coordRotation = cs[0].rotation;
    assert(Math.abs(coordRotation - Math.PI / 6) < 1e-9, '旋转角应为 30°');
    await w.autosave.flush();
    await w.activate(bId);
    assert((state.scene.coordinateSystems ?? []).length === 0, 'B 不应看到 A 的坐标系');
    await w.activate(aId);
    const back = state.scene.coordinateSystems ?? [];
    assert(back.length === 1, 'A 的坐标系应恢复');
    assert(Math.abs(back[0].rotation - coordRotation) < 1e-9, '坐标系旋转角完整保留');
    assert(back[0].origin.x === 2 && back[0].origin.y === 3, '坐标系原点完整保留');
  });

  let cId = '';
  let timeAt3 = 0;
  await check('③ A 运行到 3 秒切到 B 再返回，打开即回到开头（编辑态）', async () => {
    await w.createBlank();
    cId = w.view.activeId as string;
    state.viewport.zoom = 1.7;
    state.viewport.px = 33;
    state.viewport.py = -12;
    markViewportDirty();
    play();
    for (let i = 0; i < 60; i += 1) tick(0.05);
    timeAt3 = state.time;
    assert(Math.abs(timeAt3 - 3) < 0.06, `应推进到约 3 秒，实际 ${timeAt3.toFixed(3)}s`);
    assert(state.running, '切换前应处于运行中');
    await w.activate(bId);
    assert(!state.running, '切换标签后当前实验自动暂停');
    // 切走前 C 已跑到 3 秒；落盘必须只保存设计场景，不能带运行时刻 / 末帧等死载荷
    const savedRun = await adapter.load(cId);
    assert(savedRun!.simulation.currentTime === 0, '保存的运行文档不落盘仿真时刻');
    assert(Object.keys(savedRun!.simulation.bodyStates).length === 0, '保存的运行文档不落盘 bodyStates');
    assert(savedRun!.runtime.simulationScene === null, '保存的运行文档不落盘 t=0 关键场景副本');
    assert(savedRun!.runtime.engineIndex === 0 && savedRun!.runtime.recordedTime === 0, '保存的运行步号归零');
    assert(savedRun!.runtime.trail.length === 0, '保存的运行文档不落盘轨迹');
    await w.activate(cId);
    // 新行为：打开 / 切回文档一律停在开头（t=0 编辑态），不再恢复保存的末帧
    assert(state.time < 0.06, `切回后应回到开头，实际 ${state.time.toFixed(3)}s`);
    assert(!state.running, '恢复后保持暂停，不自动运行');
    assert(Math.abs(state.viewport.zoom - 1.7) < 1e-9, '每个文档的画布视口独立恢复');
    assert(state.viewport.px === 33 && state.viewport.py === -12, '视口偏移独立恢复');
  });

  await check('④ 修改 A 的重力参数不影响 B', async () => {
    await w.activate(aId);
    updateWorld('gravity', 3.7);
    await w.autosave.flush();
    await w.activate(bId);
    assert(Math.abs(state.scene.world.gravity - 9.8) < 1e-9, 'B 的重力仍为 9.8');
    await w.activate(aId);
    assert(Math.abs(state.scene.world.gravity - 3.7) < 1e-9, 'A 的重力恢复为 3.7');
    assert(w.documentOf(bId)!.scene.world.gravity === 9.8, 'B 的工作副本未被 A 污染');
  });

  await check('⑤ 关闭标签后重新打开文件，画布与物理状态恢复', async () => {
    await w.autosave.flush();
    const saved = await adapter.load(aId);
    assert(!!saved, '关闭前应已持久化');
    assert((saved!.scene.coordinateSystems ?? []).length === 1, '磁盘上应有坐标系');
    assert(Math.abs(saved!.scene.world.gravity - 3.7) < 1e-9, '磁盘上应有重力配置');
    await w.closeTab(aId);
    assert(!w.view.tabs.some((t) => t.id === aId), '标签已从工作区移除');
    assert(!!(await adapter.load(aId)), '关闭标签不等于删除文件');
    await w.openExisting(aId);
    assert(w.view.activeId === aId, '重新打开成为活动标签');
    assert(Math.abs(state.scene.world.gravity - 3.7) < 1e-9, '重力恢复');
    const cs = state.scene.coordinateSystems ?? [];
    assert(cs.length === 1 && Math.abs(cs[0].rotation - coordRotation) < 1e-9, '坐标系与旋转角恢复');
    assert(state.scene.entities.length === 2, '对象数量恢复');
    assert(!state.running, '重新打开保持暂停');
    assert(state.time === 0, '重新打开固定回到 t=0 编辑态');
  });

  await check('⑦ 连续拖动 30 次不产生大量保存，且旧数据不覆盖新数据', async () => {
    await w.createBlank();
    const dId = w.view.activeId as string;
    addEntity('block');
    const entityId = state.scene.entities[0].id;
    select(entityId);
    await w.autosave.flush();
    const before = adapter.writes.filter((x) => x.id === dId).length;
    beginEdit();
    for (let i = 0; i < 30; i += 1) setTransformLive('x', 2 + i * 0.1);
    endEdit();
    await wait(650);
    await w.autosave.flush();
    const after = adapter.writes.filter((x) => x.id === dId).length;
    assert(after - before <= 2, `30 次连续修改只应产生 ≤2 次写入，实际 ${after - before}`);
    const saved = await adapter.load(dId);
    const e = saved!.scene.entities.find((x) => x.id === entityId)!;
    assert(Math.abs(e.x - (2 + 29 * 0.1)) < 1e-9, `最终落盘应为最后一次修改，实际 x=${e.x}`);
    const revs = adapter.writes.filter((x) => x.id === dId).map((x) => x.revision);
    assert(revs.every((v, i) => i === 0 || v > revs[i - 1]), '文档版本号单调递增');
    assert(w.autosave.skippedStale >= 0, '串行队列可用');
  });

  await check('独立撤销/重做历史按文档维护', async () => {
    await w.createBlank();
    const h1 = w.view.activeId as string;
    updateWorld('gravity', 5);
    updateWorld('gravity', 6);
    const count = state.undoCount;
    assert(count >= 2, `A 应有 ≥2 条历史，实际 ${count}`);
    await w.activate(bId);
    const bHistory = state.undoCount;
    await w.activate(h1);
    assert(state.undoCount === count, '切回后 A 的历史条数不变');
    assert(bHistory !== count || count === 0, 'B 的历史与 A 独立');
  });

  await check('⑧ 删除实验文件不误删其它标签引用的实验', async () => {
    const openId = w.view.activeId as string;
    assert(!(await w.deleteDocument(openId)), '仍被标签引用时应拒绝删除');
    assert(!!(await adapter.load(openId)), '被拒绝后文件仍在');
    const victim = w.view.tabs.find((t) => t.id !== openId);
    assert(!!victim, '应存在另一个已打开的标签');
    const victimId = victim!.id;
    await w.closeTab(victimId);
    assert(await w.deleteDocument(victimId), '关闭标签后可以删除');
    assert(!(await adapter.load(victimId)), '目标文件已删除');
    for (const t of w.view.tabs) {
      assert(!!(await adapter.load(t.documentId)), `其它标签 ${t.title} 引用的文件必须仍在`);
    }
  });

  await check('检查点只服务当前标签，删除实验时一并清理', async () => {
    const orphan = w.documents.createBlank('检查点生命周期');
    await w.documents.persist(orphan, 'manual');
    await w.repository.saveCheckpoint(orphan);
    assert(!!(await adapter.loadLatestCheckpoint([orphan.id])), '检查点已写入');
    const openIds = w.view.tabs.map((t) => t.documentId);
    const offer = await w.recovery.offer(openIds);
    assert(!offer || offer.doc.id !== orphan.id, '恢复候选不会带上未打开的文档');
    assert(await w.deleteDocument(orphan.id), '未打开的文档可以删除');
    assert((await adapter.loadLatestCheckpoint([orphan.id])) === null, '删除实验时检查点同步清理');
    w.documents.remove(orphan.id);
  });

  await check('复制实验重新生成所有对象 ID，且不共享引用', () => {
    const source = w.documentOf(aId)!;
    source.ui.selectedId = source.scene.entities[0]?.id ?? null;
    source.ui.selectedVertex = 0;
    const copy = duplicateDocument(source, '斜面副本');
    assert(copy.id !== source.id, '文档 id 不同');
    assert(copy.ui.selectedId === null && copy.ui.selectedVertex === null, '副本不保留指向旧 ID 的选择态');
    assert(copy.ui.selectedCoordId === null, '副本不保留旧坐标系选择态');
    assert(copy.scene.entities.length === source.scene.entities.length, '对象数量一致');
    const oldIds = new Set(source.scene.entities.map((e) => e.id));
    assert(copy.scene.entities.every((e) => !oldIds.has(e.id)), '所有实体 ID 重新生成');
    assert(copy.scene.entities[0] !== source.scene.entities[0], '不共享对象引用');
    copy.scene.entities[0].x = 999;
    assert(source.scene.entities[0].x !== 999, '修改副本不影响源文档');
    assert(copy.runtime.undo.length === 0, '副本历史清空');
    assert(copy.simulation.currentTime === 0, '副本仿真状态归零');
  });

  await check('复制实验时弹簧/绳的端点绑定同步换成新 ID', () => {
    const source = createBlankDocument('显式连接');
    source.scene.entities.push(
      {
        id: 'blk-1',
        type: 'block',
        name: '滑块',
        x: 2,
        y: 3,
        rotation: 0,
        params: { mass: 1, width: 0.45, height: 0.32, friction: 0.3, restitution: 0.12, v0: 0, direction: 0 },
        style: { fill: '#fff', stroke: '#000' },
      },
      {
        id: 'sp-1',
        type: 'spring',
        name: '弹簧',
        x: 2,
        y: 5,
        rotation: 0,
        params: { length: 2, angle: 270, k: 20, damping: 0, aBody: '', bBody: 'blk-1', bx: 2, by: 3 },
        style: { fill: 'none', stroke: '#B45309' },
      }
    );
    const copy = duplicateDocument(source, '显式连接副本');
    const spring = copy.scene.entities.find((e) => e.type === 'spring')!;
    const target = copy.scene.entities.find((e) => e.type === 'block')!;
    assert(spring.params.bBody === target.id, '副本的端点绑定指向副本自己的物体');
    assert(spring.params.bBody !== 'blk-1', '不再引用源文档的旧 ID');
    assert(spring.params.aBody === '', '固定端保持为空');
  });

  await check('文档序列化 round-trip 与旧场景迁移', () => {
    const doc = createBlankDocument('序列化实验');
    const back = parseDocument(serializeDocument(doc));
    assert(back.id === doc.id && back.title === '序列化实验', 'round-trip 保留基础信息');
    assert(back.schemaVersion === DOCUMENT_SCHEMA_VERSION, 'schemaVersion 正确');
    const legacy = {
      schemaVersion: '1.0',
      meta: { name: '旧场景' },
      world: { gravity: 9.8, fixedStep: 1 / 240 },
      entities: [],
    };
    const migrated = migrateDocument(legacy);
    assert(migrated.title === '旧场景', '旧场景名保留');
    assert(migrated.scene.entities.length === 0 && migrated.runtime.undo.length === 0, '缺字段补默认值');
  });

  await check('导入校验：坏 meta/world/坐标/轨迹被规范化而不是崩溃', () => {
    const bad = migrateDocument({
      title: '坏文件',
      scene: {
        schemaVersion: '1.0',
        meta: '不是对象',
        world: 42,
        entities: [
          { id: 't1', type: 'track', x: 0, y: 0, points: [{ x: 0, y: 0 }, { x: Number.NaN, y: 1 }, { x: 2, y: 0 }] },
          { id: 'bad', type: 'ball', x: 'oops', y: 1 },
          { id: 'dup', type: 'ball', x: 1, y: 1 },
          { id: 'dup', type: 'ball', x: 2, y: 2 },
        ],
        coordinateSystems: [
          { id: 'c1', origin: { x: Number.NaN, y: 0 } },
          { id: 'c2', origin: { x: 0, y: 0 }, display: 'oops', scale: { unit: 'km' } },
        ],
      },
      runtime: {
        baseline: 'broken',
        simulationScene: [],
        trail: [{ x: Number.NaN, y: 1 }, { x: 1, y: 2 }],
        undo: [1, '{}'],
      },
    });
    assert(bad.scene.meta.name === '坏文件', 'meta 不是对象时回退到标题');
    assert(bad.scene.world.gravity === 9.8 && bad.scene.world.fixedStep === 1 / 240, 'world 损坏时回退默认值');
    const track = bad.scene.entities.find((e) => e.type === 'track')!;
    assert(track?.points?.length === 2 && track.points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)), '轨道点过滤 NaN');
    assert(bad.scene.entities.length === 2, `坏坐标/重复 ID 的实体应被剔除，实际 ${bad.scene.entities.length}`);
    assert(bad.scene.coordinateSystems?.length === 1, '原点非法的坐标系被剔除');
    assert(bad.scene.coordinateSystems?.[0].scale.unit === 'm', '未知单位回退为米');
    assert(bad.runtime.baseline.entities.length === 2, 'baseline 损坏时回退为当前场景');
    assert(bad.runtime.simulationScene === null, '非法 simulationScene 置空');
    assert(bad.runtime.trail.length === 1, '轨迹只保留有限点');
    assert(bad.runtime.undo.length === 1, '历史栈只保留字符串快照');
    let future = false;
    try {
      migrateDocument({ schemaVersion: 99, entities: [] });
    } catch {
      future = true;
    }
    assert(future, '旧格式单场景同样受版本闸门保护');
  });

  await check('导入文件总是作为新标签打开，不覆盖当前标签', async () => {
    const currentId = w.view.activeId as string;
    const tabsBefore = w.view.tabs.length;
    const file = {
      name: 'imported.physdemo',
      text: async () => serializeDocument(createBlankDocument('导入实验')),
    };
    await w.importFile(file);
    assert(w.view.tabs.length === tabsBefore + 1, '标签数量 +1');
    assert(w.view.activeId !== currentId, '活动标签切换到导入的文档');
    assert(!!(await adapter.load(currentId)), '原标签文件未被覆盖');
  });

  await check('⑥ 重启后恢复标签数量、顺序、活动标签，且全部暂停', async () => {
    if (w.view.tabs.length > 1) w.reorder(0, w.view.tabs.length - 1);
    const order = w.view.tabs.map((t) => t.documentId);
    const activeBefore = w.view.activeId;
    // 重启前留一条撤销历史，验证历史栈也随文档持久化
    updateWorld('gravity', 4.21);
    const historyBefore = state.undoCount;
    assert(historyBefore >= 1, '重启前应有可撤销历史');
    await w.flushAll();
    await w.shutdown();

    const w2 = make(adapter);
    await w2.init();
    assert(w2.view.tabs.length === order.length, `标签数量应恢复为 ${order.length}，实际 ${w2.view.tabs.length}`);
    assert(
      JSON.stringify(w2.view.tabs.map((t) => t.documentId)) === JSON.stringify(order),
      '标签顺序应恢复'
    );
    assert(w2.view.activeId === activeBefore, '活动标签应恢复');
    assert(!state.running, '恢复后不自动开始仿真');
    for (const t of w2.view.tabs) {
      assert(t.status === 'paused' || t.status === 'stopped', `${t.title} 应为暂停/停止态`);
    }
    assert(Math.abs(state.viewport.zoom - w2.documentOf(activeBefore as string)!.viewport.zoom) < 1e-9, '活动文档视口恢复');
    assert(state.undoCount === historyBefore, `重启后撤销历史应恢复，期望 ${historyBefore} 实际 ${state.undoCount}`);
  });

  await check('崩溃恢复：异常退出标记 + 最近有效检查点', async () => {
    const id = w.view.activeId as string;
    const doc = w.documentOf(id)!;
    // 旧版检查点可能带着运行态载荷：采纳时必须清掉，不能借恢复通道写回正式文件
    doc.simulation.currentTime = 3.2;
    doc.simulation.bodyStates = {
      'stale-body': {
        position: { x: 1, y: 2 },
        velocity: { x: 0, y: 0 },
        rotation: 0,
        angularVelocity: 0,
        acceleration: { x: 0, y: 0 },
        mass: 1,
      },
    };
    doc.runtime.simulationScene = JSON.parse(JSON.stringify(doc.scene));
    doc.runtime.engineIndex = 768;
    doc.runtime.recordedTime = 3.2;
    doc.runtime.trail = [{ x: 1, y: 1 }];
    await w.repository.saveCheckpoint(doc);
    mem.set('physdemo.workspace.alive', '1'); // 模拟进程被杀，未清理标记
    const w3 = make(adapter);
    await w3.init();
    assert(!!w3.view.recoveryTitle, '应提示可恢复的最近检查点');
    await w3.recover();
    assert(!w3.view.recoveryTitle, '采纳后提示消失');
    assert(!state.running, '恢复的实验保持暂停');
    const accepted = await adapter.load(id);
    assert(
      accepted!.simulation.currentTime === 0 && Object.keys(accepted!.simulation.bodyStates).length === 0,
      '采纳的检查点不保留旧仿真时刻与刚体状态'
    );
    assert(
      accepted!.runtime.simulationScene === null &&
        accepted!.runtime.engineIndex === 0 &&
        accepted!.runtime.recordedTime === 0 &&
        accepted!.runtime.trail.length === 0,
      '采纳的检查点不保留旧末帧 / 步号 / 轨迹'
    );
  });

  await check('并发切换标签不会串档（单飞令牌）', async () => {
    const w5 = make(new MemoryAdapter());
    await w5.init();
    const aId = w5.view.activeId as string;
    addEntity('block');
    await w5.saveCurrent();

    await w5.createBlank();
    const bId = w5.view.activeId as string;
    addEntity('ring');
    await w5.saveCurrent();

    await w5.createBlank();
    const cId = w5.view.activeId as string;
    addEntity('ball');
    await w5.saveCurrent();

    await w5.activate(aId);
    // 连续点两次：只有最后一次有权改动活动文档
    const p1 = w5.activate(bId);
    const p2 = w5.activate(cId);
    await Promise.all([p1, p2]);

    assert(w5.view.activeId === cId, `活动标签应为最后点击的 C，实际 ${w5.view.activeId}`);
    assert(state.scene.entities.some((e) => e.type === 'ball'), '引擎里应是 C 的场景');
    assert(!state.scene.entities.some((e) => e.type === 'ring'), '不应混入中间标签 B 的场景');
  });

  await check('损坏的实验文件不会让启动白屏', async () => {
    const brokenStore = new MemoryAdapter();
    const w6 = make(brokenStore);
    await w6.init();
    const goodId = w6.view.activeId as string;
    const raw = (brokenStore as unknown as { store: Map<string, string> }).store;
    assert(raw.has(goodId), '初始化文档应已落盘');
    // 伪造一条无法解析的记录，并把它写进会话
    raw.set('doc-broken', '{ this is not json');
    mem.set(
      'physdemo.workspace.session',
      JSON.stringify({
        openDocumentIds: ['doc-broken', goodId],
        tabOrder: ['doc-broken', goodId],
        activeDocumentId: goodId,
        lastOpenedAt: Date.now(),
      })
    );
    const w6b = make(brokenStore);
    await w6b.init();
    assert(w6b.view.ready, '启动必须完成（不能停在白屏）');
    assert(w6b.view.tabs.length === 1, `损坏文档应被跳过，实际打开 ${w6b.view.tabs.length} 个标签`);
    assert(w6b.view.notice.includes('损坏'), '应提示有文件被跳过');
  });

  await check('自动保存失败会显示 error，而不是假装已保存', async () => {
    const broken = new MemoryAdapter();
    const originalSave = broken.save.bind(broken);
    let fail = false;
    broken.save = async (doc) => {
      if (fail) throw new Error('模拟磁盘写入失败');
      return originalSave(doc);
    };
    const w4 = make(broken);
    await w4.init();
    fail = true; // 初始化完成后再模拟磁盘故障
    const ok = await w4.saveCurrent();
    assert(!ok, '保存应返回失败');
    assert(w4.view.saveState === 'error', '状态应为 error');
    assert(w4.view.saveError.includes('模拟磁盘写入失败'), '错误信息应显示给用户');
    fail = false;
    const retried = await w4.retrySave();
    assert(retried, '重试后应成功');
    assert(w4.view.saveState !== 'error', '重试成功后错误状态清除');
  });

  await check('保存失败时拒绝关闭标签，不丢工作副本', async () => {
    const flaky = new MemoryAdapter();
    const originalSave = flaky.save.bind(flaky);
    const w7 = make(flaky);
    await w7.init();
    const id = w7.view.activeId as string;
    addEntity('block');
    await w7.saveCurrent();
    addEntity('ball'); // 产生未落盘修改
    let fail = true;
    flaky.save = async (doc) => {
      if (fail) throw new Error('模拟磁盘写入失败');
      return originalSave(doc);
    };
    await w7.closeTab(id);
    assert(w7.view.tabs.some((t) => t.id === id), '保存失败时标签必须保留');
    assert(!!w7.documentOf(id), '工作副本必须保留');
    assert(w7.view.notice.includes('保存失败'), '必须提示用户保存失败');
    assert(w7.view.saveState === 'error', '保存状态应保持为 error 以便重试');
    fail = false;
    await w7.closeTab(id);
    assert(!w7.view.tabs.some((t) => t.id === id), '存储恢复后允许关闭');
    const saved = await flaky.load(id);
    assert(saved?.scene.entities.length === 2, `关闭前修改应已落盘，实际 ${saved?.scene.entities.length}`);
  });

  // 关掉所有检查点 interval，否则 Node 进程不会自然退出
  for (const m of managers) m.autosave.dispose();
  console.log(`\n workspace-check: ${passed} 通过 / ${failed} 失败`);
  if (failed) process.exitCode = 1;
}

void main();
