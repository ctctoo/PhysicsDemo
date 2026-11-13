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
  private lastCheckpointAt = 0;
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
    if (now - this.lastCheckpointAt < this.minIntervalMs) return;
    this.lastCheckpointAt = now;
    try {
      await this.repository.saveCheckpoint(doc);
    } catch {
      /* 检查点失败不阻塞主保存流程 */
    }
  }

  async offer(): Promise<RecoveryOffer | null> {
    const doc = await this.repository.loadLatestCheckpoint();
    if (!doc) return null;
    return { doc, at: doc.updatedAt };
  }

  /** 采纳恢复：把检查点重新落盘为正式文档 */
  async accept(doc: ExperimentDocument): Promise<ExperimentDocument> {
    await this.repository.put(doc, 'recovery');
    return doc;
  }
}
