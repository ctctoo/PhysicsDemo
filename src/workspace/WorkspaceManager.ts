/**
 * WorkspaceManager —— 多标签实验工作台的核心编排层。
 *
 * 职责：标签的创建 / 切换 / 关闭 / 重命名 / 排序、文档工作副本、
 * 自动保存触发、会话恢复、导入导出、删除引用保护。
 *
 * 隔离保证：任何时刻只有 activeId 对应的文档装在物理引擎里。
 * 切换流程 = 保存当前完整运行状态 → 自动暂停 → 装载目标状态 → 恢复画布/面板，
 * 目标标签默认暂停，用户主动点播放才会继续。
 */
import { renameScene, setWorkspaceHooks, state } from '../store';
import { deepClone, newDocumentId } from '../document/DocumentFactory';
import { documentToBlob, safeFileName } from '../document/DocumentSerializer';
import type {
  DocumentMetadata,
  ExperimentDocument,
  SaveReason,
} from '../document/ExperimentDocument';
import { AutoSaveManager, type SaveStatusInfo } from '../persistence/AutoSaveManager';
import { createPersistenceAdapter } from '../persistence/IndexedDbAdapter';
import { DocumentRepository } from '../persistence/DocumentRepository';
import type { ImportSource, PersistenceAdapter } from '../persistence/PersistenceAdapter';
import { RecoveryManager } from '../persistence/RecoveryManager';
import { SimulationRuntimeManager } from '../simulation/SimulationRuntimeManager';
import { isImmediateReason } from '../simulation/SimulationSnapshot';
import { DocumentManager } from './DocumentManager';
import {
  activeTab,
  addTab,
  createWorkspaceView,
  removeTab,
  reorderTabs,
  sessionOf,
  tabOf,
  type TabView,
  type WorkspaceView,
} from './TabManager';
import { loadSession, saveSession } from './WorkspaceSession';

function downloadBlob(name: string, blob: Blob): void {
  if (typeof document === 'undefined') return;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export class WorkspaceManager {
  readonly view: WorkspaceView = createWorkspaceView();
  readonly repository: DocumentRepository;
  readonly autosave: AutoSaveManager;
  readonly recovery: RecoveryManager;
  readonly documents: DocumentManager;
  readonly runtime = new SimulationRuntimeManager();

  private recoveryDoc: ExperimentDocument | null = null;
  private recentTimer: ReturnType<typeof setTimeout> | null = null;
  private flushing = false;
  private initialized = false;

  constructor(adapter: PersistenceAdapter = createPersistenceAdapter()) {
    this.repository = new DocumentRepository(adapter);
    this.documents = new DocumentManager(this.repository);
    this.recovery = new RecoveryManager(this.repository);
    this.autosave = new AutoSaveManager(this.repository, {
      onStatus: (info) => this.applySaveStatus(info),
      onSaved: (doc, reason) => {
        void this.recovery.onSaved(doc, reason);
        this.scheduleRecentRefresh();
      },
    });
  }

  /* ---------------- 启动 / 恢复 ---------------- */

  async init(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;

    const crashed = this.recovery.startSession();
    setWorkspaceHooks({
      onDirty: (reason) => this.onDirty(reason),
      onSuspend: () => {
        if (this.view.activeId) this.autosave.suspend(this.view.activeId);
      },
      onResume: () => {
        if (this.view.activeId) this.autosave.resume(this.view.activeId);
      },
    });
    this.autosave.startCheckpointLoop(
      () => this.captureActive(),
      () => state.running
    );
    await this.refreshRecent();

    const session = loadSession();
    if (session) {
      for (const id of session.tabOrder) {
        const doc = await this.documents.load(id);
        if (!doc) continue;
        addTab(this.view, this.makeTab(doc));
      }
      const activeId =
        session.activeDocumentId && tabOf(this.view, session.activeDocumentId)
          ? session.activeDocumentId
          : this.view.tabs[0]?.id ?? null;
      if (activeId) {
        this.view.activeId = activeId;
        const doc = await this.documents.load(activeId);
        if (doc) this.runtime.load(doc);
      }
    }

    if (!this.view.tabs.length) {
      const doc = this.documents.createBlank(this.nextTitle());
      await this.documents.persist(doc, 'manual');
      addTab(this.view, this.makeTab(doc));
      this.view.activeId = doc.id;
      this.runtime.resetTo(doc);
      await this.refreshRecent();
    }

    if (crashed) {
      const offer = await this.recovery.offer();
      if (offer) {
        this.recoveryDoc = offer.doc;
        this.view.recoveryTitle = offer.doc.title;
        this.view.recoveryAt = offer.at;
      }
    }
    this.view.ready = true;
    this.view.saveState = 'saved';
    this.persistSession();
  }

  private makeTab(doc: ExperimentDocument): TabView {
    return {
      id: doc.id,
      documentId: doc.id,
      title: doc.title,
      dirty: false,
      status: doc.simulation.status,
      saveState: 'saved',
      lastSavedAt: doc.updatedAt,
      error: '',
    };
  }

  private nextTitle(): string {
    let n = this.view.tabs.length + 1;
    const used = new Set(this.view.tabs.map((t) => t.title));
    while (used.has(`实验 ${n}`)) n += 1;
    return `实验 ${n}`;
  }

  /* ---------------- 保存状态 ---------------- */

  private applySaveStatus(info: SaveStatusInfo): void {
    this.view.saveState = info.status;
    this.view.lastSavedAt = info.lastSavedAt;
    this.view.saveError = info.lastError;
    const tab = info.docId ? tabOf(this.view, info.docId) : null;
    if (tab) {
      tab.saveState = info.status === 'saving' ? 'saving' : info.status;
      if (info.status === 'saved') {
        tab.dirty = false;
        tab.lastSavedAt = info.lastSavedAt;
        tab.error = '';
      } else if (info.status === 'error') {
        tab.error = info.lastError;
        this.view.notice = `保存失败：${info.lastError}`;
      } else if (info.status === 'dirty') {
        tab.dirty = true;
      }
    }
  }

  private scheduleRecentRefresh(): void {
    if (this.recentTimer !== null) clearTimeout(this.recentTimer);
    this.recentTimer = setTimeout(() => {
      this.recentTimer = null;
      void this.refreshRecent();
    }, 300);
  }

  async refreshRecent(): Promise<void> {
    try {
      this.view.recent = await this.repository.list();
    } catch {
      this.view.recent = [];
    }
  }

  private onDirty(reason: SaveReason): void {
    const doc = this.captureActive();
    if (!doc) return;
    const tab = tabOf(this.view, doc.id);
    if (tab) tab.dirty = true;
    if (isImmediateReason(reason)) {
      void this.autosave.saveNow(doc, reason);
    } else if (this.view.autoSaveEnabled) {
      this.autosave.schedule(doc, reason);
    }
  }

  /** 把当前引擎 / UI / 历史的完整状态合并进活动文档的工作副本 */
  captureActive(): ExperimentDocument | null {
    const id = this.view.activeId;
    if (!id) return null;
    const doc = this.documents.get(id);
    if (!doc) return null;
    const next = this.runtime.snapshot(doc);
    this.documents.set(next);
    return next;
  }

  /* ---------------- 标签操作 ---------------- */

  async activate(id: string): Promise<void> {
    if (id === this.view.activeId || !tabOf(this.view, id)) return;
    // 1) 切换前确保当前数据已经持久化
    const current = this.captureActive();
    if (current) await this.autosave.saveNow(current, 'switch');
    // 2) 目标文档装载进唯一的活动引擎（内部自动暂停）
    const doc = await this.documents.load(id);
    if (!doc) {
      this.view.notice = `实验 ${id} 已不在库中`;
      return;
    }
    this.runtime.load(doc);
    this.view.activeId = id;
    const tab = tabOf(this.view, id);
    if (tab) tab.status = 'paused';
    this.view.contextMenu = null;
    this.persistSession();
  }

  async createBlank(): Promise<void> {
    const doc = this.documents.createBlank(this.nextTitle());
    await this.documents.persist(doc, 'manual');
    addTab(this.view, this.makeTab(doc));
    await this.activate(doc.id);
    this.view.newMenuOpen = false;
    this.view.notice = '已创建空白实验';
  }

  async createCopy(): Promise<void> {
    const current = this.captureActive();
    if (!current) return;
    const copy = this.documents.createCopy(current, `${current.title} 副本`);
    await this.documents.persist(copy, 'manual');
    addTab(this.view, this.makeTab(copy));
    await this.activate(copy.id);
    this.view.newMenuOpen = false;
    this.view.notice = '已从当前实验复制（对象 ID 全部重新生成）';
  }

  async rename(id: string, title: string): Promise<void> {
    const doc = await this.documents.load(id);
    if (!doc) return;
    const clean = title.trim().slice(0, 80) || doc.title;
    doc.title = clean;
    doc.scene.meta.name = clean;
    doc.runtime.baseline.meta.name = clean;
    if (doc.runtime.simulationScene) doc.runtime.simulationScene.meta.name = clean;
    this.documents.set(doc);
    const tab = tabOf(this.view, id);
    if (tab) tab.title = clean;
    this.view.renameId = null;
    if (id === this.view.activeId) renameScene(clean); // 触发脏标记 → 自动保存
    else await this.autosave.saveNow(doc, 'rename');
    this.persistSession();
  }

  reorder(from: number, to: number): void {
    if (reorderTabs(this.view, from, to)) this.persistSession();
  }

  async closeTab(id: string): Promise<void> {
    const index = this.view.tabs.findIndex((t) => t.id === id);
    if (index < 0) return;
    if (id === this.view.activeId) {
      const doc = this.captureActive();
      if (doc) await this.autosave.saveNow(doc, 'close');
    }
    removeTab(this.view, id);
    this.documents.remove(id);
    this.view.contextMenu = null;
    if (this.view.activeId === id) {
      const next = this.view.tabs[Math.min(index, this.view.tabs.length - 1)] ?? null;
      this.view.activeId = next?.id ?? null;
      if (next) {
        const doc = await this.documents.load(next.documentId);
        if (doc) this.runtime.load(doc);
      } else {
        // 永远保留至少一个标签，避免画布没有活动文档
        const blank = this.documents.createBlank(this.nextTitle());
        await this.documents.persist(blank, 'manual');
        addTab(this.view, this.makeTab(blank));
        this.view.activeId = blank.id;
        this.runtime.resetTo(blank);
      }
    }
    this.persistSession();
    this.view.notice = '标签已关闭；磁盘上的实验文件仍然保留';
  }

  async closeOthers(id: string): Promise<void> {
    const others = this.view.tabs.filter((t) => t.id !== id).map((t) => t.id);
    for (const other of others) await this.closeTab(other);
    await this.activate(id);
  }

  /* ---------------- 文件操作 ---------------- */

  async saveCurrent(): Promise<boolean> {
    const doc = this.captureActive();
    if (!doc) return false;
    const ok = await this.autosave.saveNow(doc, 'manual');
    if (ok) {
      this.view.notice = `已保存「${doc.title}」`;
      await this.refreshRecent();
    }
    return ok;
  }

  async saveAll(): Promise<boolean> {
    const active = this.captureActive();
    let ok = true;
    if (active) ok = (await this.autosave.saveNow(active, 'manual')) && ok;
    for (const doc of this.documents.entries()) {
      if (doc.id === this.view.activeId) continue;
      ok = (await this.autosave.saveNow(doc, 'save-all')) && ok;
    }
    await this.refreshRecent();
    this.view.notice = ok ? '已保存全部打开的实验' : '部分实验保存失败，请查看状态';
    this.view.fileMenuOpen = false;
    return ok;
  }

  /** 另存为：保留完整仿真状态与对象 ID，只换文档 id 与标题，并作为新标签打开 */
  async saveAs(title: string): Promise<void> {
    const current = this.captureActive();
    if (!current) return;
    const clean = title.trim().slice(0, 80) || `${current.title} 另存`;
    const copy = deepClone(current);
    copy.id = newDocumentId();
    copy.title = clean;
    copy.createdAt = Date.now();
    copy.updatedAt = copy.createdAt;
    copy.revision = 1;
    copy.scene.meta.name = clean;
    copy.runtime.baseline.meta.name = clean;
    if (copy.runtime.simulationScene) copy.runtime.simulationScene.meta.name = clean;
    this.documents.set(copy);
    await this.documents.persist(copy, 'manual');
    addTab(this.view, this.makeTab(copy));
    await this.activate(copy.id);
    this.view.fileMenuOpen = false;
    this.view.notice = `已另存为「${clean}」`;
  }

  /** 导入 = 一定在新标签打开，绝不覆盖当前标签 */
  async importFile(file: ImportSource): Promise<void> {
    try {
      const doc = await this.repository.import(file);
      this.documents.set(doc);
      await this.documents.persist(doc, 'manual');
      addTab(this.view, this.makeTab(doc));
      await this.activate(doc.id);
      this.view.notice = `已在新标签中打开「${doc.title}」`;
    } catch (err) {
      this.view.notice = `导入失败：${err instanceof Error ? err.message : String(err)}`;
    }
    this.view.fileMenuOpen = false;
  }

  async exportCurrent(): Promise<void> {
    const doc = this.captureActive();
    if (!doc) return;
    const name = safeFileName(doc.title);
    downloadBlob(name, documentToBlob(doc));
    this.view.notice = `已导出 ${name}`;
    this.view.fileMenuOpen = false;
  }

  /** 「最近打开的实验」/ 关闭后重新打开 */
  async openExisting(id: string): Promise<void> {
    if (tabOf(this.view, id)) {
      await this.activate(id);
      return;
    }
    const doc = await this.documents.load(id);
    if (!doc) {
      this.view.notice = '未找到该实验文件';
      return;
    }
    addTab(this.view, this.makeTab(doc));
    await this.activate(id);
    this.view.fileMenuOpen = false;
  }

  /** 删除保护：仍被任何标签引用的实验不允许删除 */
  async deleteDocument(id: string): Promise<boolean> {
    if (this.view.tabs.some((t) => t.documentId === id)) {
      this.view.notice = '该实验仍在标签中打开，请先关闭标签再删除文件';
      return false;
    }
    await this.repository.delete(id);
    await this.refreshRecent();
    this.view.notice = '已删除实验文件（其它标签不受影响）';
    return true;
  }

  /* ---------------- 崩溃恢复 / 会话 ---------------- */

  async recover(): Promise<void> {
    if (!this.recoveryDoc) return;
    const doc = await this.recovery.accept(this.recoveryDoc);
    this.documents.set(doc);
    addTab(this.view, this.makeTab(doc));
    this.dismissRecovery();
    await this.activate(doc.id);
    this.view.notice = '已从最近一次有效检查点恢复';
  }

  dismissRecovery(): void {
    this.recoveryDoc = null;
    this.view.recoveryTitle = null;
    this.view.recoveryAt = 0;
  }

  setAutoSave(enabled: boolean): void {
    this.view.autoSaveEnabled = enabled;
    this.view.notice = enabled ? '自动保存已开启' : '自动保存已暂停';
  }

  activeDocument(): ExperimentDocument | null {
    return this.view.activeId ? this.documents.get(this.view.activeId) ?? null : null;
  }

  activeTab(): TabView | null {
    return activeTab(this.view);
  }

  persistSession(): void {
    saveSession(sessionOf(this.view));
  }

  /** 切后台 / 关闭窗口：立即请求保存，并记下会话 */
  async flushAll(): Promise<void> {
    if (this.flushing) return; // beforeunload 与 pagehide 可能连着触发
    this.flushing = true;
    try {
      const doc = this.captureActive();
      if (doc) await this.autosave.saveNow(doc, 'close');
      await this.autosave.flush();
      this.persistSession();
    } finally {
      this.flushing = false;
    }
  }

  /** 正常卸载：写完检查点后清掉 alive 标记 */
  async shutdown(): Promise<void> {
    await this.flushAll();
    this.autosave.dispose();
    this.recovery.markCleanExit();
  }

  /** 失败后重试 */
  async retrySave(): Promise<boolean> {
    const ok = await this.autosave.retry();
    if (ok) this.view.notice = '保存成功';
    return ok;
  }

  /** 供验收脚本直接注入文档（跳过 UI 流程） */
  injectDocument(doc: ExperimentDocument): void {
    this.documents.set(doc);
    addTab(this.view, this.makeTab(doc));
    this.persistSession();
  }

  /** 供验收脚本获取某标签的工作副本 */
  documentOf(id: string): ExperimentDocument | null {
    return this.documents.get(id) ?? null;
  }

  metadata(): DocumentMetadata[] {
    return this.view.recent;
  }
}

/** 应用级单例；测试可以 new WorkspaceManager(new MemoryAdapter()) */
export const workspace = new WorkspaceManager();
