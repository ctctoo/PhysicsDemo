/**
 * 工作区会话：只保存标签顺序 / 活动标签 / 打开列表（轻量，放 localStorage）。
 * 完整文档一律交给 IndexedDB，绝不塞进 localStorage。
 */
import type { WorkspaceSession as Session } from '../document/ExperimentDocument';
import {
  AUTOSAVE_KEY,
  readLocal,
  removeLocal,
  SESSION_KEY,
  writeLocal,
} from '../persistence/PersistenceAdapter';

export function loadSession(): Session | null {
  const raw = readLocal(SESSION_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<Session>;
    if (!Array.isArray(parsed.openDocumentIds) || !Array.isArray(parsed.tabOrder)) return null;
    const order = parsed.tabOrder.filter((id): id is string => typeof id === 'string');
    const open = parsed.openDocumentIds.filter((id): id is string => typeof id === 'string');
    if (!order.length && !open.length) return null;
    return {
      openDocumentIds: open,
      tabOrder: order.length ? order : open,
      activeDocumentId:
        typeof parsed.activeDocumentId === 'string' ? parsed.activeDocumentId : null,
      lastOpenedAt: Number.isFinite(parsed.lastOpenedAt) ? (parsed.lastOpenedAt as number) : Date.now(),
    };
  } catch {
    return null;
  }
}

export function saveSession(session: Session): void {
  writeLocal(SESSION_KEY, JSON.stringify(session));
}

export function clearSession(): void {
  removeLocal(SESSION_KEY);
}

/** 自动保存偏好（默认开启；只有显式关过才持久化为 false） */
export function loadAutoSave(): boolean {
  return readLocal(AUTOSAVE_KEY) !== 'off';
}

export function persistAutoSave(enabled: boolean): void {
  writeLocal(AUTOSAVE_KEY, enabled ? 'on' : 'off');
}
