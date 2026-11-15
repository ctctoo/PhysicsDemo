/**
 * 自动保存管理器。
 *
 * 策略（对应需求）：
 * - 普通编辑：500ms 防抖；同一文档的多次修改只保留最后一次捕获（合并）。
 * - 连续拖动物体：beginEdit() 挂起、endEdit() 恢复后才写，不会每帧写磁盘。
 * - 仿真运行中：每 1.5s 写一次检查点。
 * - 暂停 / 切换标签 / 关闭窗口：立即 flush。
 * - 保存期间继续修改：全局串行写入队列 + 文档 revision，
 *   旧版本直接跳过，杜绝「旧内容覆盖新内容」。
 * - 失败：状态显式变成 error 并显示原因，绝不把「点了保存」当成「已保存」。
 */
import { deepClone } from '../document/DocumentFactory';
import type { ExperimentDocument, SaveReason } from '../document/ExperimentDocument';
import type { DocumentRepository } from './DocumentRepository';

export type SaveState = 'idle' | 'dirty' | 'saving' | 'saving-all' | 'saved' | 'error';

export interface SaveStatusInfo {
  status: SaveState;
  lastSavedAt: number;
  lastError: string;
  docId: string | null;
  pendingIds: string[];
  writes: number;
  skippedStale: number;
}

export interface AutoSaveOptions {
  debounceMs?: number;
  checkpointMs?: number;
  onStatus?: (info: SaveStatusInfo) => void;
  onSaved?: (doc: ExperimentDocument, reason: SaveReason) => void;
}

interface PendingItem {
  doc: ExperimentDocument;
  reason: SaveReason;
}

export class AutoSaveManager {
  private pending = new Map<string, PendingItem>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private revisions = new Map<string, number>();
  private writtenRevision = new Map<string, number>();
  private suspended = new Set<string>();
  private dirtyWhileSuspended = new Set<string>();
  /** 按文档记录失败原因：一份文档失败不能把另一份的保存结果判成失败 */
  private errors = new Map<string, string>();
  /** 正在写的文档：检查点跳过它，避免同一个文档在队列里越堆越多 */
  private inFlight = new Set<string>();
  private chain: Promise<void> = Promise.resolve();
  private checkpointTimer: ReturnType<typeof setInterval> | null = null;
  private debounceMs: number;
  private checkpointMs: number;
  private onStatus?: (info: SaveStatusInfo) => void;
  private onSaved?: (doc: ExperimentDocument, reason: SaveReason) => void;

  private status: SaveState = 'idle';
  private lastSavedAt = 0;
  private lastError = '';
  private activeDocId: string | null = null;
  writes = 0;
  skippedStale = 0;

  constructor(private repository: DocumentRepository, options: AutoSaveOptions = {}) {
    this.debounceMs = options.debounceMs ?? 500;
    this.checkpointMs = options.checkpointMs ?? 1500;
    this.onStatus = options.onStatus;
    this.onSaved = options.onSaved;
  }

  getStatus(): SaveStatusInfo {
    return {
      status: this.status,
      lastSavedAt: this.lastSavedAt,
      lastError: this.lastError,
      docId: this.activeDocId,
      pendingIds: [...this.pending.keys()],
      writes: this.writes,
      skippedStale: this.skippedStale,
    };
  }

  private emit(): void {
    this.onStatus?.(this.getStatus());
  }

  private setState(next: SaveState, docId?: string | null): void {
    this.status = next;
    if (docId !== undefined) this.activeDocId = docId;
    this.emit();
  }

  /** 每次捕获都生成独立快照并推进版本号，写入队列靠它识别新旧 */
  private capture(doc: ExperimentDocument, reason: SaveReason): PendingItem {
    const plain = deepClone(doc);
    const prev = Math.max(this.revisions.get(plain.id) ?? 0, plain.revision ?? 0);
    plain.revision = prev + 1;
    this.revisions.set(plain.id, plain.revision);
    return { doc: plain, reason };
  }

  private clearTimer(id: string): void {
    const t = this.timers.get(id);
    if (t !== undefined) {
      clearTimeout(t);
      this.timers.delete(id);
    }
  }

  schedule(doc: ExperimentDocument, reason: SaveReason = 'edit', opts: { immediate?: boolean; debounceMs?: number } = {}): void {
    const id = doc.id;
    this.pending.set(id, this.capture(doc, reason));
    this.setState('dirty', id);
    this.clearTimer(id);
    if (this.suspended.has(id)) {
      this.dirtyWhileSuspended.add(id);
      return;
    }
    if (opts.immediate) {
      void this.enqueueFlush(id);
      return;
    }
    const delay = opts.debounceMs ?? this.debounceMs;
    this.timers.set(
      id,
      setTimeout(() => {
        this.timers.delete(id);
        void this.enqueueFlush(id);
      }, delay)
    );
  }

  /** 拖动开始：暂停该文档的写入，避免每帧产生保存操作 */
  suspend(id: string): void {
    this.suspended.add(id);
    this.clearTimer(id);
  }

  /** 拖动结束：只在真正有改动时补一次保存 */
  resume(id: string, doc?: ExperimentDocument): void {
    if (!this.suspended.has(id)) return;
    this.suspended.delete(id);
    const wasDirty = this.dirtyWhileSuspended.has(id);
    this.dirtyWhileSuspended.delete(id);
    if (wasDirty && doc) {
      this.schedule(doc, 'edit', { debounceMs: Math.min(120, this.debounceMs) });
    } else if (wasDirty && this.pending.has(id)) {
      // 松手后补一次写入；若随后又有 markDirty('edit')，它会清掉这个短定时器并重新防抖
      this.timers.set(
        id,
        setTimeout(() => {
          this.timers.delete(id);
          void this.enqueueFlush(id);
        }, Math.min(120, this.debounceMs))
      );
    }
  }

  /** 串行写入队列：所有 save 都排在同一条 Promise 链上 */
  private enqueueFlush(onlyId?: string): Promise<void> {
    this.chain = this.chain.then(() => this.drain(onlyId)).catch((err: unknown) => {
      this.fail(err, onlyId ?? null);
    });
    return this.chain;
  }

  private async drain(onlyId?: string): Promise<void> {
    let guard = 0;
    while (guard < 64) {
      guard += 1;
      const batch: Array<[string, PendingItem]> = [];
      for (const [id, item] of this.pending) {
        if (!onlyId || id === onlyId) batch.push([id, item]);
      }
      if (!batch.length) break;
      let failed = false;
      for (const [id, item] of batch) {
        this.pending.delete(id);
        const last = this.writtenRevision.get(id) ?? -1;
        if (item.doc.revision <= last) {
          this.skippedStale += 1; // 旧内容不得覆盖新内容
          continue;
        }
        this.setState('saving', id);
        this.inFlight.add(id);
        try {
          // PendingItem 是 capture() 产生的独占快照，Repository 可以直接接管
          await this.repository.put(item.doc, item.reason, { owned: true });
          this.writtenRevision.set(id, item.doc.revision);
          this.writes += 1;
          this.lastSavedAt = Date.now();
          this.errors.delete(id);
          if (!this.errors.size) this.lastError = '';
          this.onSaved?.(item.doc, item.reason);
        } catch (err) {
          if (!this.pending.has(id)) this.pending.set(id, item);
          this.fail(err, id);
          failed = true;
          break;
        } finally {
          this.inFlight.delete(id);
        }
      }
      if (failed) return;
      // 写入期间产生的新修改已合并进 pending，继续下一轮
    }
    /**
     * 收尾状态不能覆盖错误：过去 drain 结束一律写 dirty/saved，
     * 把刚刚 fail() 设置的 error 抹掉，界面于是显示「已保存」而实际没写进去。
     * 报错时必须指向真正失败的那一份文档：activeDocId 是「最后写入成功的文档」，
     * 拿它去报错会把别的标签标成失败。
     */
    if (this.errors.size) {
      const failedId = this.errors.keys().next().value as string | undefined;
      this.setState('error', failedId ?? undefined);
    } else {
      this.setState(this.pending.size ? 'dirty' : 'saved');
    }
  }

  private fail(err: unknown, docId: string | null, item?: PendingItem): void {
    const message = err instanceof Error ? err.message : String(err);
    this.lastError = message;
    if (docId) this.errors.set(docId, message);
    if (item && docId && !this.pending.has(docId)) this.pending.set(docId, item);
    this.setState('error', docId);
  }

  /**
   * 立即保存一份文档并返回是否成功（手动保存 / 切换标签前的强制落盘）。
   * 成功与否只看这份文档：全局 status 可能因为别的文档失败而停在 error。
   */
  async saveNow(doc: ExperimentDocument, reason: SaveReason = 'manual'): Promise<boolean> {
    this.suspended.delete(doc.id);
    this.dirtyWhileSuspended.delete(doc.id);
    this.errors.delete(doc.id);
    this.schedule(doc, reason, { immediate: true });
    await this.flush(doc.id);
    return !this.errors.has(doc.id);
  }

  /** 等待队列排空；切换标签 / 关闭窗口 / 全部保存都用它 */
  async flush(onlyId?: string): Promise<void> {
    // 清掉尚未到期的防抖定时器，把 pending 立即送入队列
    if (onlyId) this.clearTimer(onlyId);
    else for (const id of [...this.timers.keys()]) this.clearTimer(id);
    await this.enqueueFlush(onlyId);
  }

  /** 运行中周期性检查点 */
  startCheckpointLoop(getDoc: () => ExperimentDocument | null, isRunning: () => boolean): void {
    this.stopCheckpointLoop();
    this.checkpointTimer = setInterval(() => {
      if (!isRunning()) return;
      const doc = getDoc();
      if (!doc) return;
      // 上一份还在写：跳过这一拍，而不是继续往串行队列里追加
      if (this.inFlight.has(doc.id)) return;
      this.schedule(doc, 'checkpoint', { immediate: true });
    }, this.checkpointMs);
  }

  stopCheckpointLoop(): void {
    if (this.checkpointTimer !== null) {
      clearInterval(this.checkpointTimer);
      this.checkpointTimer = null;
    }
  }

  /** 失败后重试：清掉错误标记后重跑队列，只看结果 */
  async retry(): Promise<boolean> {
    if (!this.pending.size) {
      this.errors.clear();
      this.lastError = '';
      this.setState('saved');
      return true;
    }
    this.errors.clear();
    this.lastError = '';
    await this.flush();
    return this.errors.size === 0;
  }

  /**
   * 关闭标签后彻底遗忘一份文档：
   * pending / 定时器 / revision 记录都要清掉，否则已关闭文档的旧快照仍会被写回磁盘。
   */
  forget(id: string): void {
    this.clearTimer(id);
    this.pending.delete(id);
    this.revisions.delete(id);
    this.writtenRevision.delete(id);
    this.suspended.delete(id);
    this.dirtyWhileSuspended.delete(id);
    this.errors.delete(id);
    this.inFlight.delete(id);
    /**
     * 关掉失败的那个标签后，错误状态必须跟着消失，
     * 否则红点与「重试」按钮会一直挂在界面上，指向一份已经关闭的文档。
     */
    if (this.status === 'error' && this.errors.size === 0) {
      this.lastError = '';
      this.setState(this.pending.size ? 'dirty' : 'saved');
    } else {
      this.emit();
    }
  }

  dispose(): void {
    for (const id of [...this.timers.keys()]) this.clearTimer(id);
    this.stopCheckpointLoop();
    this.errors.clear();
  }
}
