/**
 * 仿真运行时管理器（单活动物理引擎模式）。
 *
 * 整个应用只有一个 PhysicsEngine / SnapshotTimeline 实例（在 store.ts 中），
 * 由本管理器负责「卸载当前文档 → 装载目标文档」：
 * - 切换前：snapshot() 导出完整运行状态交给持久化层；
 * - 切换后：load() 确定性重放到保存时刻，且一律暂停；
 * - 渲染系统始终只读当前活动文档对应的 state.frame。
 *
 * 未来要支持「后台继续运行」时，改为每个文档各持有一个 engine 实例即可，
 * 上层 WorkspaceManager 的接口不用改。
 */
import { captureRuntime, restoreRuntime, state, withSuppressedDirty } from '../store';
import { captureToDocument, documentToRuntime } from './SimulationSnapshot';
import type { ExperimentDocument } from '../document/ExperimentDocument';

export class SimulationRuntimeManager {
  activeDocumentId: string | null = null;

  /** 捕获当前引擎状态并合并进文档（不销毁引擎、不改变标签状态） */
  snapshot(doc: ExperimentDocument): ExperimentDocument {
    return captureToDocument(doc, captureRuntime());
  }

  /** 切换前：导出当前文档的完整状态 */
  unload(doc: ExperimentDocument): ExperimentDocument {
    const next = this.snapshot(doc);
    this.activeDocumentId = null;
    return next;
  }

  /** 切换后：装载目标文档，恢复为暂停 */
  load(doc: ExperimentDocument): void {
    // 目标文档可能在磁盘上被标记为 running（异常退出前）；恢复一律暂停
    const safe = { ...doc, simulation: { ...doc.simulation, status: 'paused' as const } };
    withSuppressedDirty(() => {
      if (state.running) state.running = false;
      restoreRuntime(documentToRuntime(safe));
    });
    this.activeDocumentId = safe.id;
  }

  /** 应用恢复 / 新建空白文档时用，不需要卸载旧文档 */
  resetTo(doc: ExperimentDocument): void {
    this.load(doc);
  }

  isRunning(): boolean {
    return state.running;
  }
}
