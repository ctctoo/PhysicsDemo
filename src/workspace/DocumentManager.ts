/**
 * 文档管理器：持有所有已打开标签的工作副本（每份实验一份，互不共享引用），
 * 负责新建 / 复制 / 载入 / 落盘，不负责标签与仿真生命周期。
 */
import {
  createBlankDocument,
  deepClone,
  documentFromLegacyScene,
  duplicateDocument,
} from '../document/DocumentFactory';
import type { ExperimentDocument, SaveReason } from '../document/ExperimentDocument';
import type { DocumentRepository } from '../persistence/DocumentRepository';
import type { PhysicsTemplate } from '../templates';

export class DocumentManager {
  private docs = new Map<string, ExperimentDocument>();

  constructor(private repository: DocumentRepository) {}

  get(id: string): ExperimentDocument | undefined {
    return this.docs.get(id);
  }

  set(doc: ExperimentDocument): void {
    this.docs.set(doc.id, deepClone(doc));
  }

  has(id: string): boolean {
    return this.docs.has(id);
  }

  remove(id: string): void {
    this.docs.delete(id);
  }

  entries(): ExperimentDocument[] {
    return [...this.docs.values()];
  }

  createBlank(title?: string): ExperimentDocument {
    const doc = createBlankDocument(title);
    this.set(doc);
    return doc;
  }

  createCopy(source: ExperimentDocument, title?: string): ExperimentDocument {
    // 复制品重新生成所有 ID、清空历史与仿真状态，绝不共享对象引用
    const doc = duplicateDocument(deepClone(source), title);
    this.set(doc);
    return doc;
  }

  createFromTemplate(tpl: PhysicsTemplate): ExperimentDocument {
    // 模板每次 build 都重新生成 ID，再走与「导入旧场景」相同的文档化路径
    const doc = documentFromLegacyScene(tpl.build(), tpl.name);
    this.set(doc);
    return doc;
  }

  async load(id: string): Promise<ExperimentDocument | null> {
    const hit = this.docs.get(id);
    if (hit) return hit;
    const doc = await this.repository.load(id);
    if (doc) this.set(doc);
    return doc;
  }

  async persist(doc: ExperimentDocument, reason: SaveReason = 'manual'): Promise<void> {
    await this.repository.put(doc, reason);
  }
}
