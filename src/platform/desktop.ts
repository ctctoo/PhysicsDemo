/**
 * 文件能力适配层。
 *
 * - 桌面（Electron preload）：原生打开/另存/定位/最近文件；
 * - 浏览器（Chromium）：File System Access API；
 * - 其它：退化为 input[type=file] + 下载。
 *
 * 所有返回值统一为 { path, text } / { path }，path 在浏览器降级时为空字符串。
 */
export interface OpenedFile {
  path: string;
  text: string;
}

export interface SavedFile {
  path: string;
}

export interface RecentFile {
  path: string;
  name: string;
  at: number;
}

interface DesktopApi {
  isDesktop?: boolean;
  openFile?: () => Promise<OpenedFile | null>;
  readFile?: (path: string) => Promise<OpenedFile | null>;
  saveFile?: (options: { defaultPath?: string; text: string }) => Promise<SavedFile | null>;
  saveExisting?: (options: { path: string; text: string }) => Promise<SavedFile | null>;
  showItemInFolder?: (path: string) => Promise<boolean>;
  fileMtime?: (path: string) => Promise<number>;
  recentFiles?: () => Promise<RecentFile[]>;
  clearRecentFiles?: () => Promise<boolean>;
  onOpenFile?: (cb: (file: OpenedFile) => void) => () => void;
  onMenu?: (cb: (action: string) => void) => () => void;
}

const api = (globalThis as unknown as { physicsdemo?: DesktopApi }).physicsdemo;

export const isDesktop = !!api?.isDesktop;

export function onDesktopOpenFile(cb: (file: OpenedFile) => void): () => void {
  return api?.onOpenFile?.(cb) ?? (() => {});
}

export function onDesktopMenu(cb: (action: string) => void): () => void {
  return api?.onMenu?.(cb) ?? (() => {});
}

export async function recentFiles(): Promise<RecentFile[]> {
  try {
    return (await api?.recentFiles?.()) ?? [];
  } catch {
    return [];
  }
}

export async function clearRecentFiles(): Promise<void> {
  await api?.clearRecentFiles?.();
}

export async function readFilePath(path: string): Promise<OpenedFile | null> {
  return api?.readFile?.(path) ?? null;
}

/** 桌面走原生对话框；浏览器用 File System Access API；最后退化为 input */
export async function pickOpenFile(): Promise<OpenedFile | null> {
  if (api?.openFile) return api.openFile();
  const picker = (window as unknown as {
    showOpenFilePicker?: (opts: unknown) => Promise<Array<{ getFile: () => Promise<File> }>>;
  }).showOpenFilePicker;
  if (picker) {
    try {
      const handles = await picker({
        types: [{ description: 'PhysicsDemo 实验', accept: { 'application/json': ['.physdemo', '.json'] } }],
        multiple: false,
      });
      const file = await handles[0].getFile();
      return { path: '', text: await file.text() };
    } catch {
      return null;
    }
  }
  return pickWithInput();
}

function pickWithInput(): Promise<OpenedFile | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.physdemo,.json,application/json';
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) {
        resolve(null);
        return;
      }
      resolve({ path: '', text: await file.text() });
    };
    input.click();
  });
}

/** 另存为：桌面弹原生对话框；浏览器用 File System Access API；否则下载 */
export async function saveFileAs(text: string, defaultName: string): Promise<SavedFile | null> {
  if (api?.saveFile) return api.saveFile({ defaultPath: defaultName, text });
  const picker = (window as unknown as {
    showSaveFilePicker?: (opts: unknown) => Promise<{
      createWritable: () => Promise<{ write: (data: string) => Promise<void>; close: () => Promise<void> }>;
    }>;
  }).showSaveFilePicker;
  if (picker) {
    try {
      const handle = await picker({
        suggestedName: defaultName,
        types: [{ description: 'PhysicsDemo 实验', accept: { 'application/json': ['.physdemo'] } }],
      });
      const writer = await handle.createWritable();
      await writer.write(text);
      await writer.close();
      return { path: '' };
    } catch {
      return null;
    }
  }
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = defaultName;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return { path: '' };
}

export async function saveFileTo(path: string, text: string): Promise<SavedFile | null> {
  if (api?.saveExisting) return api.saveExisting({ path, text });
  return saveFileAs(text, path.split(/[\\/]/).pop() || '未命名实验.physdemo');
}

export async function revealFile(path: string): Promise<boolean> {
  if (!path) return false;
  return (await api?.showItemInFolder?.(path)) ?? false;
}

export async function fileMtime(path: string): Promise<number> {
  if (!path) return 0;
  return (await api?.fileMtime?.(path)) ?? 0;
}
