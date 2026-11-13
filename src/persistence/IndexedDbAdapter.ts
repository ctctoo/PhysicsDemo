/**
 * 浏览器运行时的主存储：IndexedDB。
 * 完整实验文档绝不放 localStorage（配额小、同步写会卡 UI），
 * localStorage 只保存标签顺序 / 活动标签 / 少量会话信息。
 */
import { metadataOf, type DocumentMetadata, type ExperimentDocument } from '../document/ExperimentDocument';
import { parseDocument, serializeDocument } from '../document/DocumentSerializer';
import type { ImportSource, PersistenceAdapter } from './PersistenceAdapter';
import { MemoryAdapter } from './MemoryAdapter';

const DB_NAME = 'physicsdemo-workspace';
const DB_VERSION = 1;
const STORE_DOCUMENTS = 'documents';
const STORE_CHECKPOINTS = 'checkpoints';
const CHECKPOINT_ID = 'latest';

interface StoredRecord {
  id: string;
  payload: string;
  updatedAt: number;
}

function req<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB 请求失败'));
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB 事务失败'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB 事务被中止'));
  });
}

export class IndexedDbAdapter implements PersistenceAdapter {
  private dbPromise: Promise<IDBDatabase> | null = null;

  private open(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('当前环境不支持 IndexedDB'));
        return;
      }
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_DOCUMENTS)) {
          db.createObjectStore(STORE_DOCUMENTS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_CHECKPOINTS)) {
          db.createObjectStore(STORE_CHECKPOINTS, { keyPath: 'id' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('无法打开实验数据库'));
    });
    return this.dbPromise;
  }

  private async put(storeName: string, record: StoredRecord): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(record);
    await done(tx);
  }

  private async get(storeName: string, id: string): Promise<ExperimentDocument | null> {
    const db = await this.open();
    const tx = db.transaction(storeName, 'readonly');
    const record = await req(tx.objectStore(storeName).get(id) as IDBRequest<StoredRecord | undefined>);
    await done(tx);
    return record?.payload ? parseDocument(record.payload) : null;
  }

  async save(document: ExperimentDocument): Promise<void> {
    await this.put(STORE_DOCUMENTS, {
      id: document.id,
      // 显式序列化，避免 Vue reactive proxy 进入结构化克隆
      payload: serializeDocument(JSON.parse(JSON.stringify(document)) as ExperimentDocument),
      updatedAt: document.updatedAt,
    });
  }

  async load(id: string): Promise<ExperimentDocument | null> {
    return this.get(STORE_DOCUMENTS, id);
  }

  async delete(id: string): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(STORE_DOCUMENTS, 'readwrite');
    tx.objectStore(STORE_DOCUMENTS).delete(id);
    await done(tx);
  }

  async list(): Promise<DocumentMetadata[]> {
    const db = await this.open();
    const tx = db.transaction(STORE_DOCUMENTS, 'readonly');
    const records = await req(
      tx.objectStore(STORE_DOCUMENTS).getAll() as IDBRequest<StoredRecord[]>
    );
    await done(tx);
    const out: DocumentMetadata[] = [];
    for (const r of records) {
      try {
        out.push(metadataOf(parseDocument(r.payload)));
      } catch {
        /* 跳过损坏记录，不影响其它实验 */
      }
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async export(id: string): Promise<Blob> {
    const doc = await this.load(id);
    if (!doc) throw new Error(`实验 ${id} 不存在`);
    return new Blob([serializeDocument(doc)], { type: 'application/json' });
  }

  async import(file: ImportSource): Promise<ExperimentDocument> {
    const doc = parseDocument(await file.text());
    // 打开文件时永远作为新标签，不能覆盖同 id 的已有实验
    doc.id = `doc-import-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    return doc;
  }

  async saveCheckpoint(document: ExperimentDocument): Promise<void> {
    await this.put(STORE_CHECKPOINTS, {
      id: CHECKPOINT_ID,
      payload: serializeDocument(JSON.parse(JSON.stringify(document)) as ExperimentDocument),
      updatedAt: Date.now(),
    });
  }

  async loadLatestCheckpoint(): Promise<ExperimentDocument | null> {
    return this.get(STORE_CHECKPOINTS, CHECKPOINT_ID);
  }
}

/**
 * 浏览器里 IndexedDB 仍可能失败（隐私模式、配额、被策略禁用）。
 * 首次失败后永久降级为内存存储，保证工作区不会白屏；同时给出明确告警。
 */
export class FallbackPersistenceAdapter implements PersistenceAdapter {
  private primary = new IndexedDbAdapter();
  private fallback = new MemoryAdapter();
  private degraded = false;

  private async call<T>(fn: (adapter: PersistenceAdapter) => Promise<T>): Promise<T> {
    if (this.degraded) return fn(this.fallback);
    try {
      return await fn(this.primary);
    } catch (err) {
      this.degraded = true;
      console.warn('[PhysicsDemo] IndexedDB 不可用，工作区已降级为内存存储：', err);
      return fn(this.fallback);
    }
  }

  save(doc: ExperimentDocument): Promise<void> {
    return this.call((a) => a.save(doc));
  }
  load(id: string): Promise<ExperimentDocument | null> {
    return this.call((a) => a.load(id));
  }
  delete(id: string): Promise<void> {
    return this.call((a) => a.delete(id));
  }
  list(): Promise<DocumentMetadata[]> {
    return this.call((a) => a.list());
  }
  export(id: string): Promise<Blob> {
    return this.call((a) => a.export(id));
  }
  import(file: ImportSource): Promise<ExperimentDocument> {
    return this.call((a) => a.import(file));
  }
  saveCheckpoint(doc: ExperimentDocument): Promise<void> {
    return this.call((a) => a.saveCheckpoint(doc));
  }
  loadLatestCheckpoint(): Promise<ExperimentDocument | null> {
    return this.call((a) => a.loadLatestCheckpoint());
  }
}

/** 自动选择适配器：浏览器用 IndexedDB（带降级），其它环境（Node 自检）直接用内存 */
export function createPersistenceAdapter(): PersistenceAdapter {
  if (typeof indexedDB !== 'undefined') return new FallbackPersistenceAdapter();
  return new MemoryAdapter();
}
