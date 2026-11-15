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

interface StoredRecord {
  id: string;
  payload: string;
  updatedAt: number;
  /** 写入时的文档版本：在同一个事务里比较，避免旧内容覆盖新内容（旧记录没有该字段） */
  revision?: number;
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
  /** 因为版本更新而跳过写入的次数（诊断用） */
  skippedStale = 0;

  private open(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    const attempt = new Promise<IDBDatabase>((resolve, reject) => {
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
      request.onsuccess = () => {
        const db = request.result;
        // 其它标签页要升级数据库时主动关闭连接，否则对方会一直卡在 blocked
        db.onversionchange = () => {
          db.close();
          this.dbPromise = null;
        };
        resolve(db);
      };
      request.onblocked = () => {
        console.warn('[PhysicsDemo] 实验数据库升级被其它标签页阻塞，请关闭旧标签页');
      };
      request.onerror = () => reject(request.error ?? new Error('无法打开实验数据库'));
    });
    // 失败的 Promise 不能缓存：否则本次会话再怎么重试都打不开数据库
    this.dbPromise = attempt.catch((err: unknown) => {
      this.dbPromise = null;
      throw err;
    });
    return this.dbPromise;
  }

  private async get(storeName: string, id: string): Promise<ExperimentDocument | null> {
    const db = await this.open();
    const tx = db.transaction(storeName, 'readonly');
    const record = await req(tx.objectStore(storeName).get(id) as IDBRequest<StoredRecord | undefined>);
    await done(tx);
    return record?.payload ? parseDocument(record.payload) : null;
  }

  /**
   * 在**同一个事务**里先读已有版本再决定是否覆盖。
   * 内存里的 writtenRevision 只在当前页面有效：多标签页同时编辑、
   * 或刷新后重试写入时，都只有磁盘上的 revision 能阻止旧内容覆盖新内容。
   */
  /**
   * 在同一事务里先读已有版本，再决定是否覆盖。
   * 内存里的 writtenRevision 只在当前页面有效：多标签页同时编辑、
   * 或刷新后重试写入时，都只有磁盘上的 revision 能阻止旧内容覆盖新内容。
   */
  private async putIfNewer(storeName: string, record: StoredRecord): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const existing = await req(store.get(record.id) as IDBRequest<StoredRecord | undefined>);
    if (
      existing &&
      typeof existing.revision === 'number' &&
      typeof record.revision === 'number' &&
      existing.revision >= record.revision
    ) {
      this.skippedStale += 1;
      await done(tx);
      return;
    }
    store.put(record);
    await done(tx);
  }

  async save(document: ExperimentDocument): Promise<void> {
    await this.putIfNewer(STORE_DOCUMENTS, {
      id: document.id,
      // 调用方（DocumentRepository / AutoSaveManager）已传入脱离响应式的快照；
      // 这里不再多做一次 JSON 往返，只序列化成紧凑字符串。
      payload: serializeDocument(document, false),
      updatedAt: document.updatedAt,
      revision: document.revision,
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

  /**
   * 检查点按文档各存一份。
   * 原来只有一个 'latest' 槽位：两个标签都跑过之后，后保存的会把前一个的检查点覆盖掉，
   * 崩溃恢复时可能给出别的实验、或一份过期内容。
   */
  async saveCheckpoint(document: ExperimentDocument): Promise<void> {
    // 与主保存同一套「旧版本不覆盖新版本」规则，多标签并行时不会互相踩
    await this.putIfNewer(STORE_CHECKPOINTS, {
      id: document.id,
      payload: serializeDocument(document, false),
      updatedAt: Date.now(),
      revision: document.revision,
    });
  }

  async loadLatestCheckpoint(allowedIds?: readonly string[]): Promise<ExperimentDocument | null> {
    const db = await this.open();
    const tx = db.transaction(STORE_CHECKPOINTS, 'readonly');
    const records = await req(tx.objectStore(STORE_CHECKPOINTS).getAll() as IDBRequest<StoredRecord[]>);
    await done(tx);
    const allowed = allowedIds ? new Set(allowedIds) : null;
    let best: StoredRecord | null = null;
    for (const record of records) {
      if (allowed && !allowed.has(record.id)) continue;
      if (!best || record.updatedAt > best.updatedAt) best = record;
    }
    if (!best) return null;
    try {
      return parseDocument(best.payload);
    } catch (err) {
      console.warn('[PhysicsDemo] 检查点损坏，已忽略：', err);
      return null;
    }
  }

  async deleteCheckpoint(id: string): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(STORE_CHECKPOINTS, 'readwrite');
    tx.objectStore(STORE_CHECKPOINTS).delete(id);
    await done(tx);
  }
}

/**
 * 存储降级回调。
 * 降级本身必须让用户看见：降级后 list() 只能返回内存里的内容，
 * 用户会以为「最近打开的实验全没了」，却完全不知道发生了什么。
 */
let degradedHandler: ((reason: string) => void) | null = null;

export function onStorageDegraded(handler: (reason: string) => void): void {
  degradedHandler = handler;
}

/**
 * 浏览器里 IndexedDB 仍可能失败（隐私模式、配额、被策略禁用）。
 * 首次失败后降级为内存存储，保证工作区不会白屏；同时给出明确告警。
 */
export class FallbackPersistenceAdapter implements PersistenceAdapter {
  private primary = new IndexedDbAdapter();
  private fallback = new MemoryAdapter();
  private degraded = false;

  isDegraded(): boolean {
    return this.degraded;
  }

  private async call<T>(fn: (adapter: PersistenceAdapter) => Promise<T>): Promise<T> {
    if (this.degraded) return fn(this.fallback);
    try {
      return await fn(this.primary);
    } catch (err) {
      this.degraded = true;
      const message = err instanceof Error ? err.message : String(err);
      console.warn('[PhysicsDemo] IndexedDB 不可用，工作区已降级为内存存储：', err);
      degradedHandler?.(message);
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
  loadLatestCheckpoint(allowedIds?: readonly string[]): Promise<ExperimentDocument | null> {
    return this.call((a) => a.loadLatestCheckpoint(allowedIds));
  }
  deleteCheckpoint(id: string): Promise<void> {
    return this.call((a) => a.deleteCheckpoint(id));
  }
}

/** 自动选择适配器：浏览器用 IndexedDB（带降级），其它环境（Node 自检）直接用内存 */
export function createPersistenceAdapter(): PersistenceAdapter {
  if (typeof indexedDB !== 'undefined') return new FallbackPersistenceAdapter();
  return new MemoryAdapter();
}
