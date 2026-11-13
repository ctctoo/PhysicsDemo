/** 标签视图状态与纯操作（不碰物理引擎、不碰持久化） */
import { reactive } from 'vue';
import type { DocumentMetadata, SimulationStatus } from '../document/ExperimentDocument';
import type { SaveState } from '../persistence/AutoSaveManager';

export interface TabView {
  id: string;
  documentId: string;
  title: string;
  /** 蓝点：存在未保存修改 */
  dirty: boolean;
  status: SimulationStatus;
  saveState: SaveState;
  lastSavedAt: number;
  error: string;
}

export interface WorkspaceContextMenu {
  tabId: string;
  x: number;
  y: number;
}

export interface WorkspaceView {
  ready: boolean;
  tabs: TabView[];
  activeId: string | null;
  autoSaveEnabled: boolean;
  saveState: SaveState;
  lastSavedAt: number;
  saveError: string;
  recoveryTitle: string | null;
  recoveryAt: number;
  recent: DocumentMetadata[];
  notice: string;
  newMenuOpen: boolean;
  fileMenuOpen: boolean;
  contextMenu: WorkspaceContextMenu | null;
  renameId: string | null;
}

export function createWorkspaceView(): WorkspaceView {
  return reactive({
    ready: false,
    tabs: [],
    activeId: null,
    autoSaveEnabled: true,
    saveState: 'idle',
    lastSavedAt: 0,
    saveError: '',
    recoveryTitle: null,
    recoveryAt: 0,
    recent: [],
    notice: '',
    newMenuOpen: false,
    fileMenuOpen: false,
    contextMenu: null,
    renameId: null,
  }) as WorkspaceView;
}

export function tabOf(view: WorkspaceView, id: string): TabView | null {
  return view.tabs.find((t) => t.id === id) ?? null;
}

export function activeTab(view: WorkspaceView): TabView | null {
  return view.activeId ? tabOf(view, view.activeId) : null;
}

/** 同一实验只允许一个标签；重复打开时直接激活已有标签 */
export function addTab(view: WorkspaceView, tab: TabView): TabView {
  const existing = tabOf(view, tab.id);
  if (existing) return existing;
  view.tabs.push(tab);
  return view.tabs[view.tabs.length - 1];
}

export function removeTab(view: WorkspaceView, id: string): number {
  const index = view.tabs.findIndex((t) => t.id === id);
  if (index >= 0) view.tabs.splice(index, 1);
  return index;
}

/** 拖动排序；返回是否真的换了位置 */
export function reorderTabs(view: WorkspaceView, from: number, to: number): boolean {
  if (from < 0 || from >= view.tabs.length || to < 0 || to >= view.tabs.length || from === to) return false;
  const [tab] = view.tabs.splice(from, 1);
  view.tabs.splice(to, 0, tab);
  return true;
}

export function sessionOf(view: WorkspaceView) {
  return {
    openDocumentIds: view.tabs.map((t) => t.documentId),
    activeDocumentId: view.activeId,
    tabOrder: view.tabs.map((t) => t.documentId),
    lastOpenedAt: Date.now(),
  };
}
