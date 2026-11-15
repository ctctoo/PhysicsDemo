/**
 * 文档仓储：在工作区与底层适配器之间加一层缓存与统一入口。
 * 删除保护也放在这里（由 WorkspaceManager 传入引用计数判断），
 * 避免「删掉一个实验文件，误删其它标签引用的实验」。
 */
import { metadataOf, type DocumentMetadata, type ExperimentDocument, type SaveReason } from '../document/ExperimentDocument';
import { documentToBlob, rehydrateDocument } from '../document/DocumentSerializer';
import { deepClone } from '../document/DocumentFactory';
import type { ImportSource, PersistenceAdapter } from './PersistenceAdapter';

export class DocumentRepository {
  private cache = new Map<string, ExperimentDocument>();
  /** 缓存上限：一份文档包含撤销栈（60 条场景 JSON）与轨迹，关掉的标签必须能真正释放 */
  private static readonly MAX_CACHE = 12;

  constructor(readonly adapter: PersistenceAdapter) {}

  /** 关闭标签后调用：释放该文档在内存里的全部副本 */
  evict(id: string): void {
    this.cache.delete(id);
  }

  private trim(): void {
    while (this.cache.size > DocumentRepository.MAX_CACHE) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }

  peek(id: string): ExperimentDocument | undefined {
    return this.cache.get(id);
  }

  has(id: string): boolean {
    return this.cache.has(id);
  }

  cached(): ExperimentDocument[] {
    return [...this.cache.values()];
  }

  async load(id: string): Promise<ExperimentDocument | null> {
    const hit = this.cache.get(id);
    if (hit) return hit;
    const raw = await this.adapter.load(id);
    if (!raw) return null;
    const doc = rehydrateDocument(raw);
    this.cache.set(doc.id, doc);
    this.trim();
    return doc;
  }

  /**
   * 写入前推进版本号；旧内容不得覆盖新内容由 AutoSaveManager 保证。
   * owned=true 表示调用方已经把文档快照的所有权交出来（自动保存队列中的
   * PendingItem），可以原地写入 updatedAt，省掉一次整场景深拷贝。
   */
  async put(
    doc: ExperimentDocument,
    reason: SaveReason = 'manual',
    opts: { owned?: boolean } = {}
  ): Promise<DocumentMetadata> {
    const plain = opts.owned ? doc : deepClone(doc);
    plain.updatedAt = Date.now();
    plain.simulation.checkpointId = reason === 'checkpoint' ? `cp-${plain.updatedAt}` : plain.simulation.checkpointId;
    await this.adapter.save(plain);
    this.cache.set(plain.id, plain);
    this.trim();
    return metadataOf(plain, reason);
  }

  async delete(id: string): Promise<void> {
    // 先删检查点：主文档删掉后，残留检查点会在崩溃恢复时把该实验「复活」
    await this.adapter.deleteCheckpoint(id);
    await this.adapter.delete(id);
    this.cache.delete(id);
  }

  async list(): Promise<DocumentMetadata[]> {
    return this.adapter.list();
  }

  async export(id: string): Promise<Blob> {
    const doc = this.cache.get(id);
    if (doc) {
      // 导出当前工作副本（含最新编辑），而不是磁盘上的旧版本
      return documentToBlob(deepClone(doc));
    }
    return this.adapter.export(id);
  }

  async import(file: ImportSource): Promise<ExperimentDocument> {
    const doc = await this.adapter.import(file);
    this.cache.set(doc.id, doc);
    return doc;
  }

  async saveCheckpoint(doc: ExperimentDocument): Promise<void> {
    await this.adapter.saveCheckpoint(deepClone(doc));
  }

  async loadLatestCheckpoint(allowedIds?: readonly string[]): Promise<ExperimentDocument | null> {
    const doc = await this.adapter.loadLatestCheckpoint(allowedIds);
    return doc ? rehydrateDocument(doc) : null;
  }
}
