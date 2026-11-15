/**
 * 仿真运行时管理器（单活动物理引擎模式）。
 *
 * 整个应用只有一个 PhysicsEngine / SnapshotTimeline 实例（在 store.ts 中），
 * 由本管理器负责「卸载当前文档 → 装载目标文档」：
 * - 切换前：snapshot() 把当前场景、历史与显示配置合并进文档；
 * - 切换后：load() 用目标文档的设计场景从 t=0 重建，打开即编辑态并暂停；
 * - 渲染系统始终只读当前活动文档对应的 state.frame。
 *
 * 不重放保存时的末帧：运行时刻不是可恢复状态，避免打开后停在跑完的静止画面。
 * 未来要支持「后台继续运行」时，改为每个文档各持有一个 engine 实例即可，
 * 上层 WorkspaceManager 的接口不用改。
 */
import { captureRuntime, restoreRuntime, state } from '../store';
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

  /**
   * 切换后：装载目标文档，从 t=0 重建并保持暂停。
   * 返回是否成功——失败时调用方必须先回滚活动标签，再提示用户。
   */
  async load(doc: ExperimentDocument): Promise<boolean> {
    const safe: ExperimentDocument = {
      ...doc,
      simulation: {
        ...doc.simulation,
        currentTime: 0,
        status: 'stopped' as const,
        bodyStates: {},
      },
    };
    try {
      if (state.running) state.running = false;
      await restoreRuntime(documentToRuntime(safe));
      this.activeDocumentId = safe.id;
      return true;
    } catch (err) {
      console.error('[PhysicsDemo] 装载实验失败：', err);
      this.activeDocumentId = null;
      return false;
    }
  }

  /** 应用恢复 / 新建空白文档时用，不需要卸载旧文档 */
  async resetTo(doc: ExperimentDocument): Promise<boolean> {
    return this.load(doc);
  }

  isRunning(): boolean {
    return state.running;
  }
}
