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
import { watch } from 'vue';
import { abortPendingEdit, isRestoring, renameScene, setWorkspaceHooks, state } from '../store';
import { deepClone, newDocumentId } from '../document/DocumentFactory';
import { documentToBlob, safeFileName, serializeDocument } from '../document/DocumentSerializer';
import type {
  DocumentMetadata,
  ExperimentDocument,
  SaveReason,
} from '../document/ExperimentDocument';
import { AutoSaveManager, type SaveStatusInfo } from '../persistence/AutoSaveManager';
import { createPersistenceAdapter, onStorageDegraded } from '../persistence/IndexedDbAdapter';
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
import { loadAutoSave, loadSession, persistAutoSave, saveSession } from './WorkspaceSession';
import { TEMPLATE_BY_ID } from '../templates';
import { fileMtime, pickOpenFile, revealFile, saveFileAs, saveFileTo, type OpenedFile } from '../platform/desktop';

const FILE_LINK_KEY = 'physicsdemo-file-links';

function readFileLinks(): Record<string, string> {
  try {
    const raw = localStorage.getItem(FILE_LINK_KEY);
    const value = raw ? (JSON.parse(raw) as unknown) : null;
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function writeFileLinks(links: Record<string, string>): void {
  try {
    localStorage.setItem(FILE_LINK_KEY, JSON.stringify(links));
  } catch {
    /* 本地存储不可用时只是丢「文件绑定」，不影响实验本身 */
  }
}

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
  /** 切换标签的单飞令牌：只有最后一次点击有权改动活动文档 */
  private activationToken = 0;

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
    try {
      await this.initWorkspace();
    } catch (err) {
      /**
       * 过去只要有一个文档读失败，init 就整体 reject，view.ready 永远 false：
       * 界面停在白屏上，用户既看不到错误也拿不到任何恢复入口。
       */
      console.error('[PhysicsDemo] 工作区初始化失败：', err);
      this.view.notice = `工作区初始化失败：${err instanceof Error ? err.message : String(err)}`;
    } finally {
      this.view.ready = true;
      this.persistSession();
    }
  }

  private async initWorkspace(): Promise<void> {
    const crashed = this.recovery.startSession();
    // 自动保存开关是用户偏好：刷新后不能悄悄恢复成「开启」
    this.view.autoSaveEnabled = loadAutoSave();
    onStorageDegraded((reason) => {
      this.view.saveState = 'error';
      this.view.saveError = reason;
      this.view.notice = `浏览器存储不可用（${reason}），本次修改只保存在内存中，关闭页面会丢失`;
    });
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
    /**
     * 标签上的运行状态点曾经永远停在「已暂停」：全库只有 makeTab 与 activate 写过它。
     * 让它跟着真实播放状态走，切标签后自动就是暂停态。
     */
    watch(
      () => state.running,
      (running) => {
        const tab = activeTab(this.view);
        if (!tab) return;
        tab.status = running ? 'running' : state.time > 1e-9 ? 'paused' : 'stopped';
      },
      { flush: 'sync' }
    );
    await this.refreshRecent();

    const session = loadSession();
    if (session) {
      const broken: string[] = [];
      for (const id of session.tabOrder) {
        const doc = await this.loadDocumentSafe(id);
        if (!doc) {
          broken.push(id);
          continue;
        }
        addTab(this.view, this.makeTab(doc));
      }
      const preferredId =
        session.activeDocumentId && tabOf(this.view, session.activeDocumentId)
          ? session.activeDocumentId
          : this.view.tabs[0]?.id ?? null;
      const candidates = preferredId
        ? [preferredId, ...this.view.tabs.map((t) => t.id).filter((id) => id !== preferredId)]
        : [];
      for (const id of candidates) {
        const doc = await this.loadDocumentSafe(id);
        if (!doc) {
          removeTab(this.view, id);
          this.documents.remove(id);
          broken.push(id);
          continue;
        }
        this.view.activeId = id;
        // 装载失败（场景被引擎拒绝）时不能把标签留给一个不存在的引擎状态：
        // 摘掉该标签换下一个，全部失败再走下面的空白实验兜底。
        if (await this.runtime.load(doc)) break;
        this.view.activeId = null;
        removeTab(this.view, id);
        this.documents.remove(id);
        broken.push(id);
      }
      if (broken.length) {
        this.view.notice = `有 ${broken.length} 个实验文件已损坏或丢失，已跳过；其余标签正常打开`;
      }
    }

    if (!this.view.tabs.length) {
      const doc = this.documents.createBlank(this.nextTitle());
      await this.documents.persist(doc, 'manual');
      addTab(this.view, this.makeTab(doc));
      this.view.activeId = doc.id;
      await this.runtime.resetTo(doc);
      await this.refreshRecent();
    }

    if (crashed) {
      const openIds = this.view.tabs.map((t) => t.documentId);
      const offer = await this.recovery.offer(openIds);
      if (offer) {
        this.recoveryDoc = offer.doc;
        this.view.recoveryTitle = offer.doc.title;
        this.view.recoveryAt = offer.at;
      }
    }
    this.view.saveState = 'saved';
  }

  /** 单份文档的读取失败不能拖垮整个工作区：记录原因并跳过 */
  private async loadDocumentSafe(id: string): Promise<ExperimentDocument | null> {
    try {
      return await this.documents.load(id);
    } catch (err) {
      console.warn(`[PhysicsDemo] 实验 ${id} 读取失败，已跳过：`, err);
      return null;
    }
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
    /**
     * 正在装载另一份文档时绝不能捕获：
     * state.scene 已经换成了目标文档，而 state.frame / state.time 还停在旧文档的最后一帧，
     * 这一笔合并会把旧文档的受力状态写进新文档。
     */
    if (isRestoring()) return null;
    const doc = this.documents.get(id);
    if (!doc) return null;
    const next = this.runtime.snapshot(doc);
    this.documents.set(next);
    return next;
  }

  /* ---------------- 标签操作 ---------------- */

  /**
   * 切换标签。
   *
   * 单飞 + 令牌：连续快速点两个标签时，两次调用会各自 await 保存与装载，
   * 后完成的那次可能把先完成的结果覆盖掉，甚至把 A 文档的状态写进 B。
   * 这里用自增令牌保证「最后一次点击生效」，中途发现被超越就直接退出。
   * 任何一步失败都不改 activeId，并尝试把引擎重新装回原文档。
   */
  async activate(id: string): Promise<void> {
    if (id === this.view.activeId || !tabOf(this.view, id)) return;
    const token = ++this.activationToken;
    const previousId = this.view.activeId;

    // 0) 结算未提交的拖动：否则 suspend 会留在旧文档上，旧文档从此不再自动保存
    abortPendingEdit();

    // 1) 切换前确保当前数据已经持久化
    const current = this.captureActive();
    if (current) await this.autosave.saveNow(current, 'switch');
    if (token !== this.activationToken) return;

    // 2) 目标文档装载进唯一的活动引擎（内部自动暂停）
    const doc = await this.loadDocumentSafe(id);
    if (token !== this.activationToken) return;
    if (!doc) {
      this.view.notice = '该实验已不在库中，已保留当前标签';
      await this.restoreActive(previousId, token);
      return;
    }

    const ok = await this.runtime.load(doc);
    if (token !== this.activationToken) return;
    if (!ok) {
      this.view.notice = `无法恢复「${doc.title}」，已停留在原标签`;
      await this.restoreActive(previousId, token);
      return;
    }

    this.view.activeId = id;
    const tab = tabOf(this.view, id);
    if (tab) tab.status = 'paused';
    this.view.contextMenu = null;
    this.persistSession();
  }

  /** 装载失败后的回退：把引擎装回原来的文档，保证「界面上的标签」与「引擎里的文档」一致 */
  private async restoreActive(previousId: string | null, token: number): Promise<void> {
    if (!previousId || token !== this.activationToken) return;
    const prev = await this.loadDocumentSafe(previousId);
    if (!prev || token !== this.activationToken) return;
    await this.runtime.load(prev);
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

  async createFromTemplate(id: string): Promise<void> {
    const tpl = TEMPLATE_BY_ID[id];
    if (!tpl) return;
    const doc = this.documents.createFromTemplate(tpl);
    await this.documents.persist(doc, 'manual');
    addTab(this.view, this.makeTab(doc));
    await this.activate(doc.id);
    this.view.newMenuOpen = false;
    this.view.notice = `已打开模板「${tpl.name}」· ${tpl.expect}`;
  }

  async rename(id: string, title: string): Promise<void> {
    const doc = await this.loadDocumentSafe(id);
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
    let saved = true;
    if (id === this.view.activeId) {
      abortPendingEdit();
      const doc = this.captureActive();
      if (doc) saved = await this.autosave.saveNow(doc, 'close');
    } else {
      /**
       * 非活动标签过去不落盘就直接删掉工作副本，
       * 而它挂起的防抖写入还会在之后把旧快照写回去：宁可先保存，也不要有孤儿写入。
       */
      const pending = this.documents.get(id);
      if (pending && tabOf(this.view, id)?.dirty) saved = await this.autosave.saveNow(pending, 'close');
    }
    /**
     * 保存失败时绝不能继续关标签：removeTab 会删掉工作副本，forget 又会清掉待写任务
     * 与重试状态，用户刚做的修改就再也找不回来了。保留标签，让用户重试或导出。
     */
    if (!saved) {
      this.view.notice = '保存失败，标签未关闭；请检查存储状态后重试，或先导出备份';
      return;
    }
    removeTab(this.view, id);
    this.documents.remove(id);
    // 这个文档已经不在工作区：清掉它的待写任务与缓存（含撤销栈、轨迹、整帧状态）
    this.autosave.forget(id);
    this.repository.evict(id);
    this.view.contextMenu = null;
    let loaded = true;
    if (this.view.activeId === id) {
      const next = this.view.tabs[Math.min(index, this.view.tabs.length - 1)] ?? null;
      this.view.activeId = next?.id ?? null;
      if (next) {
        const doc = await this.loadDocumentSafe(next.documentId);
        // 装载失败必须说出来：否则「标签写着 A、引擎里是别的东西」，后面所有编辑都写错文档
        loaded = doc ? await this.runtime.load(doc) : false;
      } else {
        // 永远保留至少一个标签，避免画布没有活动文档
        const blank = this.documents.createBlank(this.nextTitle());
        await this.documents.persist(blank, 'manual');
        addTab(this.view, this.makeTab(blank));
        this.view.activeId = blank.id;
        loaded = await this.runtime.resetTo(blank);
      }
    }
    this.persistSession();
    this.view.notice = loaded
      ? '标签已关闭；磁盘上的实验文件仍然保留'
      : '标签已关闭，但相邻实验装载失败：请重新点击该标签重试';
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
  /* ---------------- 真实文件 ---------------- */

  filePathOf(docId: string | null | undefined): string {
    if (!docId) return '';
    return readFileLinks()[docId] ?? '';
  }

  private bindFile(docId: string, path: string): void {
    if (!path) return;
    const links = readFileLinks();
    links[docId] = path;
    writeFileLinks(links);
  }

  private unbindFile(docId: string): void {
    const links = readFileLinks();
    if (!(docId in links)) return;
    delete links[docId];
    writeFileLinks(links);
  }

  /** 从磁盘文本打开：作为新标签；同一路径已打开时直接切过去 */
  async openFromText(text: string, path = ''): Promise<void> {
    try {
      if (path) {
        const existing = this.view.tabs.find((t) => this.filePathOf(t.documentId) === path);
        if (existing) {
          await this.activate(existing.documentId);
          this.view.notice = `已切换到「${existing.title}」`;
          return;
        }
      }
      const doc = await this.repository.import({ name: path.split(/[\\/]/).pop() || '导入的实验', text: async () => text });
      this.documents.set(doc);
      await this.documents.persist(doc, 'manual');
      addTab(this.view, this.makeTab(doc));
      this.bindFile(doc.id, path);
      await this.activate(doc.id);
      this.view.notice = path ? `已打开 ${path}` : `已在新标签中打开「${doc.title}」`;
    } catch (err) {
      this.view.notice = `打开失败：${err instanceof Error ? err.message : String(err)}`;
    }
  }

  /** 打开文件对话框并进入工作区 */
  async openFileDialog(): Promise<void> {
    this.view.fileMenuOpen = false;
    const file: OpenedFile | null = await pickOpenFile();
    if (!file) return;
    await this.openFromText(file.text, file.path);
  }

  /** 保存到磁盘：有绑定路径直接写回，否则弹另存为 */
  async saveToFile(): Promise<void> {
    const doc = this.captureActive();
    if (!doc) return;
    const path = this.filePathOf(doc.id);
    if (!path) {
      await this.saveAsFile();
      return;
    }
    // 外部修改检测：文件被别的程序改过时先提示，不静默覆盖
    const mtime = await fileMtime(path);
    if (mtime && doc.updatedAt && mtime > doc.updatedAt + 2000) {
      const overwrite = window.confirm('磁盘上的文件比当前编辑更新（可能被其他程序修改）。仍要覆盖吗？');
      if (!overwrite) return;
    }
    const saved = await saveFileTo(path, serializeDocument(doc));
    if (!saved) return;
    this.view.notice = `已保存到 ${path}`;
  }

  /** 另存为：写一个新文件并把它绑定为当前实验的文件 */
  async saveAsFile(): Promise<void> {
    const doc = this.captureActive();
    if (!doc) return;
    const saved = await saveFileAs(serializeDocument(doc), safeFileName(doc.title));
    if (!saved) return;
    if (saved.path) this.bindFile(doc.id, saved.path);
    this.view.notice = saved.path ? `已另存为 ${saved.path}` : '已导出到下载目录';
  }

  /** Ctrl+S：先落工作区，再（若有绑定文件）写回磁盘 */
  async saveEverywhere(): Promise<void> {
    await this.saveCurrent();
    const doc = this.captureActive();
    if (!doc) return;
    if (!this.filePathOf(doc.id)) return;
    await this.saveToFile();
  }

  /** 在文件管理器中定位；没有绑定文件时给出可执行的下一步 */
  locateActiveFile(): void {
    const doc = this.captureActive();
    const path = this.filePathOf(doc?.id);
    if (!doc || !path) {
      this.view.notice = '当前实验保存在本地工作区，尚未绑定磁盘文件；可用「另存为文件」导出后再定位。';
      return;
    }
    void revealFile(path).then((ok) => {
      if (!ok) this.view.notice = `无法定位文件：${path}`;
    });
  }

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
    const doc = await this.loadDocumentSafe(id);
    if (!doc) {
      this.view.notice = '未找到该实验文件（可能已损坏或被删除）';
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
    try {
      await this.repository.delete(id);
    } catch (err) {
      this.view.notice = `删除失败：${err instanceof Error ? err.message : String(err)}`;
      return false;
    }
    await this.refreshRecent();
    this.unbindFile(id);
    this.view.notice = '已从工作区删除实验（已另存到磁盘的文件不受影响）';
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
    persistAutoSave(enabled);
    this.view.notice = enabled ? '自动保存已开启' : '自动保存已暂停';
  }

  /**
   * 是否存在尚未落盘的修改（关闭窗口提示 / 异常退出标记共用）。
   * 蓝点只代表「改动过」，排队中的写入也算未落盘。
   */
  hasUnsaved(): boolean {
    if (this.view.tabs.some((t) => t.dirty || t.saveState === 'error')) return true;
    return this.autosave.getStatus().pendingIds.length > 0;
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
