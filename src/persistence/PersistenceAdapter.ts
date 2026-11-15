/**
 * 持久化统一接口。Vue / WorkspaceManager 不需要知道文档存在 IndexedDB
 * 还是 Tauri 文件系统里；测试可以用内存适配器替换。
 */
import type { DocumentMetadata, ExperimentDocument } from '../document/ExperimentDocument';

/** DOM File 与测试桩都满足这个最小契约 */
export interface ImportSource {
  name?: string;
  text(): Promise<string>;
}

export interface PersistenceAdapter {
  save(document: ExperimentDocument): Promise<void>;
  load(id: string): Promise<ExperimentDocument | null>;
  delete(id: string): Promise<void>;
  list(): Promise<DocumentMetadata[]>;
  export(id: string): Promise<Blob>;
  import(file: ImportSource): Promise<ExperimentDocument>;
  /** 崩溃恢复用的最近一份有效检查点 */
  saveCheckpoint(document: ExperimentDocument): Promise<void>;
  /** allowedIds 用于把恢复候选限制在当前工作区，避免「复活」已关闭 / 无关文档 */
  loadLatestCheckpoint(allowedIds?: readonly string[]): Promise<ExperimentDocument | null>;
  deleteCheckpoint(id: string): Promise<void>;
}

/** localStorage 只放轻量会话信息，不放完整文档 */
export const SESSION_KEY = 'physdemo.workspace.session';
export const ALIVE_KEY = 'physdemo.workspace.alive';
/** 自动保存开关也是用户偏好，刷新后不应悄悄变回开启 */
export const AUTOSAVE_KEY = 'physdemo.workspace.autosave';

export function readLocal(key: string): string | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeLocal(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, value);
  } catch {
    /* 隐私模式 / 配额不足：会话恢复降级为「不恢复」，不影响主流程 */
  }
}

export function removeLocal(key: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}
