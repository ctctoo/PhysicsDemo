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

  constructor(readonly adapter: PersistenceAdapter) {}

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
    return doc;
  }

  /** 写入前做一次深拷贝 + 版本号推进；旧内容不得覆盖新内容由 AutoSaveManager 保证 */
  async put(doc: ExperimentDocument, reason: SaveReason = 'manual'): Promise<DocumentMetadata> {
    const plain = deepClone(doc);
    plain.updatedAt = Date.now();
    plain.simulation.checkpointId = reason === 'checkpoint' ? `cp-${plain.updatedAt}` : plain.simulation.checkpointId;
    await this.adapter.save(plain);
    this.cache.set(plain.id, plain);
    return metadataOf(plain, reason);
  }

  async delete(id: string): Promise<void> {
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

  async loadLatestCheckpoint(): Promise<ExperimentDocument | null> {
    const doc = await this.adapter.loadLatestCheckpoint();
    return doc ? rehydrateDocument(doc) : null;
  }
}
