/**
 * 崩溃恢复：正常退出会清掉 alive 标记；进程被杀 / 断电时标记残留，
 * 下次启动即可从最近一次成功写入的检查点恢复。
 * 检查点由 AutoSaveManager 的 onSaved 回调驱动（不是「点了保存」就记）。
 */
import type { ExperimentDocument, SaveReason } from '../document/ExperimentDocument';
import type { DocumentRepository } from './DocumentRepository';
import { ALIVE_KEY, readLocal, removeLocal, writeLocal } from './PersistenceAdapter';

export interface RecoveryOffer {
  doc: ExperimentDocument;
  at: number;
}

export class RecoveryManager {
  /** 节流按文档各自计时：多标签同时保存时，不应该只有最后一个能留下检查点 */
  private lastAt = new Map<string, number>();
  private minIntervalMs = 1000;

  constructor(private repository: DocumentRepository) {}

  /** 应用启动时调用：返回是否检测到异常退出，并写入本次 alive 标记 */
  startSession(): boolean {
    const crashed = readLocal(ALIVE_KEY) === '1';
    writeLocal(ALIVE_KEY, '1');
    return crashed;
  }

  /** 正常卸载（beforeunload / pagehide）时调用 */
  markCleanExit(): void {
    removeLocal(ALIVE_KEY);
  }

  /** 每次自动保存成功后调用；节流，避免普通编辑也写一份完整检查点 */
  async onSaved(doc: ExperimentDocument, reason: SaveReason): Promise<void> {
    if (reason === 'recovery') return;
    const now = Date.now();
    const last = this.lastAt.get(doc.id) ?? 0;
    if (now - last < this.minIntervalMs) return;
    this.lastAt.set(doc.id, now);
    try {
      await this.repository.saveCheckpoint(doc);
    } catch (err) {
      // 检查点失败不阻塞主保存流程，但至少要留下可诊断的痕迹
      console.warn('[PhysicsDemo] 检查点写入失败（主保存不受影响）：', err);
    }
  }

  /**
   * allowedIds 由工作区传入当前标签集合：
   * 检查点按文档各存一份，但「全局最新」可能属于本次会话没打开的文档；
   * 不加限制会把已关闭 / 无关的实验当成崩溃恢复候选。
   */
  async offer(allowedIds?: readonly string[]): Promise<RecoveryOffer | null> {
    const doc = await this.repository.loadLatestCheckpoint(allowedIds);
    if (!doc) return null;
    return { doc, at: doc.updatedAt };
  }

  /** 采纳恢复：把检查点重新落盘为正式文档 */
  async accept(doc: ExperimentDocument): Promise<ExperimentDocument> {
    // 检查点可能来自旧版本且带着运行态载荷；重新落盘前统一成「打开即 t=0」，
    // 避免旧时刻 / 旧末帧借恢复通道重新写进正式文件。
    doc.simulation = { ...doc.simulation, currentTime: 0, status: 'stopped', bodyStates: {} };
    doc.runtime = {
      ...doc.runtime,
      simulationScene: null,
      engineIndex: 0,
      frame: null,
      trail: [],
      recordedTime: 0,
      scrubbing: false,
      running: false,
    };
    await this.repository.put(doc, 'recovery');
    return doc;
  }
}
