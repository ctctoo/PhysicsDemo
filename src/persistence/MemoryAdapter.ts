/** 内存适配器：无浏览器环境（Node 验收脚本）或 IndexedDB 不可用时的兜底 */
import { metadataOf, type DocumentMetadata, type ExperimentDocument } from '../document/ExperimentDocument';
import { parseDocument, serializeDocument } from '../document/DocumentSerializer';
import type { ImportSource, PersistenceAdapter } from './PersistenceAdapter';

export class MemoryAdapter implements PersistenceAdapter {
  private store = new Map<string, string>();
  /** 检查点按文档各存一份：原来只有一个槽位，多标签下后写的会盖掉前一个 */
  private checkpoints = new Map<string, { raw: string; at: number }>();
  /** 验收脚本读取：每次 save 记一条，用于断言防抖 / 串行写入 */
  public writes: { id: string; revision: number; at: number }[] = [];

  async save(document: ExperimentDocument): Promise<void> {
    this.store.set(document.id, serializeDocument(document));
    this.writes.push({ id: document.id, revision: document.revision, at: Date.now() });
  }

  async load(id: string): Promise<ExperimentDocument | null> {
    const raw = this.store.get(id);
    return raw ? parseDocument(raw) : null;
  }

  async delete(id: string): Promise<void> {
    this.store.delete(id);
  }

  async list(): Promise<DocumentMetadata[]> {
    const out: DocumentMetadata[] = [];
    for (const raw of this.store.values()) {
      try {
        out.push(metadataOf(parseDocument(raw)));
      } catch {
        /* 跳过损坏记录 */
      }
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async export(id: string): Promise<Blob> {
    const raw = this.store.get(id);
    if (!raw) throw new Error(`实验 ${id} 不存在`);
    return new Blob([raw], { type: 'application/json' });
  }

  async import(file: ImportSource): Promise<ExperimentDocument> {
    const doc = parseDocument(await file.text());
    // 导入必须生成新 id：同一文件导入两次不应互相覆盖
    doc.id = `doc-import-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    return doc;
  }

  async saveCheckpoint(document: ExperimentDocument): Promise<void> {
    this.checkpoints.set(document.id, { raw: serializeDocument(document), at: Date.now() });
  }

  async loadLatestCheckpoint(allowedIds?: readonly string[]): Promise<ExperimentDocument | null> {
    const allowed = allowedIds ? new Set(allowedIds) : null;
    let best: { raw: string; at: number } | null = null;
    for (const [id, item] of this.checkpoints) {
      if (allowed && !allowed.has(id)) continue;
      if (!best || item.at > best.at) best = item;
    }
    return best ? parseDocument(best.raw) : null;
  }

  async deleteCheckpoint(id: string): Promise<void> {
    this.checkpoints.delete(id);
  }
}
