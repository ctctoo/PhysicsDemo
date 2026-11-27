/**
 * Electron 桌面壳。
 *
 * 不用 file:// 直接加载 dist：自定义标准协议给页面一个稳定的安全来源，
 * IndexedDB / localStorage 才能像在浏览器里一样持久化，也不会被 file:// 的
 * 跨源限制影响。渲染进程保持 nodeIntegration=false + sandbox=true。
 */
const { app, BrowserWindow, Menu, dialog, protocol, session, shell, ipcMain } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const DIST = path.join(__dirname, '..', 'dist');
const ORIGIN = 'app://bundle';
const APP_ID = 'com.physicsdemo.desktop';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  },
]);

let mainWindow = null;
const smokeOut = (() => {
  const arg = process.argv.find((item) => item.startsWith('--smoke-test'));
  if (!arg) return null;
  const at = arg.indexOf('=');
  return at >= 0 ? arg.slice(at + 1) : path.join(process.cwd(), 'electron-smoke.json');
})();

function registerProtocol() {
  protocol.handle('app', async (request) => {
    let pathname = '/index.html';
    try {
      const url = new URL(request.url);
      pathname = decodeURIComponent(url.pathname) || '/index.html';
      if (pathname === '/') pathname = '/index.html';
      const filePath = path.normalize(path.join(DIST, pathname));
      const relative = path.relative(DIST, filePath);
      if (relative.startsWith('..') || path.isAbsolute(relative)) {
        return new Response('Forbidden', { status: 403 });
      }
      const data = await fs.promises.readFile(filePath);
      return new Response(data, {
        headers: {
          'content-type': MIME[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream',
          // Vite 产物带内容哈希，可以长期缓存；入口 HTML 必须每次校验
          'cache-control': pathname.startsWith('/assets/')
            ? 'public, max-age=31536000, immutable'
            : 'no-cache',
        },
      });
    } catch (err) {
      const missing = err && (err.code === 'ENOENT' || err.code === 'EISDIR');
      console.error('[desktop] 读取资源失败：', pathname, err);
      return new Response(missing ? 'Not Found' : 'Internal Error', { status: missing ? 404 : 500 });
    }
  });
}

function hardenWebContents(contents) {
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, url) => {
    if (!url.startsWith(`${ORIGIN}/`)) event.preventDefault();
  });
}

/**
 * 页面在 `beforeunload` 里保护未保存的实验（见 src/App.vue）。
 * 浏览器会因此弹出「离开此页面？」，桌面端没有任何默认 UI —— 不接管的话，
 * 用户点关闭按钮只会「纹丝不动」，看起来就是关不掉。
 *
 * 这里不调用 event.preventDefault()：preventDefault 的语义是「无视页面的阻止、
 * 强行卸载」，会让窗口立刻关掉。保持默认才代表「本次关闭被取消」，从而留出
 * 空间弹原生对话框，把选择权交回用户。
 */
const FLUSH_HOOK = '__physicsdemoFlush';
let closePromptOpen = false;

async function flushRenderer(win) {
  try {
    await Promise.race([
      win.webContents.executeJavaScript(
        `window.${FLUSH_HOOK} ? window.${FLUSH_HOOK}() : Promise.resolve()`,
        true,
      ),
      new Promise((resolve) => setTimeout(resolve, 2000)),
    ]);
  } catch (err) {
    // 保存失败也要让用户能退出，不能把窗口当人质
    console.error('[desktop] 关闭前保存失败：', err);
  }
}

async function confirmClose(win) {
  if (closePromptOpen || win.isDestroyed()) return;
  closePromptOpen = true;
  try {
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      buttons: ['保存并退出', '直接退出', '取消'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
      title: '还有未保存的修改',
      message: '当前实验有未保存的修改。',
      detail: '「保存并退出」会先把改动写入本地存储再关闭；「直接退出」会丢弃这些改动。',
    });
    if (win.isDestroyed() || response === 2) return;
    if (response === 0) await flushRenderer(win);
    // destroy 绕过 beforeunload，否则会再次被拦下、陷入循环
    if (!win.isDestroyed()) win.destroy();
  } catch (err) {
    // 对话框本身出错时也不能把窗口当人质
    console.error('[desktop] 关闭确认失败，直接关闭窗口：', err);
    if (!win.isDestroyed()) win.destroy();
  } finally {
    closePromptOpen = false;
  }
}

function runSmokeTest(win) {
  win.webContents.once('did-finish-load', async () => {
    try {
      await new Promise((resolve) => setTimeout(resolve, 800));
      const result = await win.webContents.executeJavaScript(`(async () => {
        const mounted = !!document.querySelector('#app') && document.querySelector('#app').children.length > 0;
        const storage = await new Promise((resolve) => {
          const req = indexedDB.open('physicsdemo-smoke', 1);
          req.onsuccess = () => { req.result.close(); indexedDB.deleteDatabase('physicsdemo-smoke'); resolve(true); };
          req.onerror = () => resolve(false);
          req.onblocked = () => resolve(false);
        });
        return { title: document.title, protocol: location.protocol, mounted, storage };
      })()`);
      const ok = result.mounted && result.protocol === 'app:' && result.storage;
      fs.writeFileSync(smokeOut, JSON.stringify({ ok, ...result }, null, 2));
      app.exit(ok ? 0 : 1);
    } catch (err) {
      fs.writeFileSync(smokeOut, JSON.stringify({ ok: false, error: String(err) }, null, 2));
      app.exit(1);
    }
  });
}

/* ---------------- 文件与最近列表 ---------------- */

const FILE_FILTERS = [
  { name: 'PhysicsDemo 实验', extensions: ['physdemo'] },
  { name: 'JSON', extensions: ['json'] },
  { name: '所有文件', extensions: ['*'] },
];

/** 本会话打开/保存过的文件才允许写回，避免渲染进程任意路径写文件 */
const knownFiles = new Set();

function recentStorePath() {
  return path.join(app.getPath('userData'), 'recent-files.json');
}

function readRecent() {
  try {
    const raw = fs.readFileSync(recentStorePath(), 'utf8');
    const list = JSON.parse(raw);
    if (!Array.isArray(list)) return [];
    return list.filter((item) => item && typeof item.path === 'string').slice(0, 12);
  } catch {
    return [];
  }
}

function writeRecent(list) {
  const target = recentStorePath();
  const tmp = `${target}.tmp`;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(list.slice(0, 12), null, 2), 'utf8');
  fs.renameSync(tmp, target);
}

function touchRecent(filePath) {
  const list = readRecent().filter((item) => item.path !== filePath);
  list.unshift({ path: filePath, name: path.basename(filePath), at: Date.now() });
  writeRecent(list);
  try {
    app.addRecentDocument(filePath);
  } catch {
    /* 部分平台不支持，忽略 */
  }
}

async function writeFileAtomic(filePath, text) {
  const tmp = `${filePath}.tmp`;
  await fs.promises.writeFile(tmp, text, 'utf8');
  // 同目录 rename 是原子的：写到一半断电不会留下半个文件
  await fs.promises.rename(tmp, filePath);
  // 上一次保存留一份 .bak，给误覆盖留后路
  try {
    await fs.promises.copyFile(filePath, `${filePath}.bak`);
  } catch {
    /* 首次保存没有可备份内容 */
  }
  touchRecent(filePath);
}

function registerFileIpc() {
  ipcMain.handle('file:open', async () => {
    const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
    const options = {
      title: '打开实验',
      filters: FILE_FILTERS,
      properties: ['openFile'],
    };
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    if (result.canceled || !result.filePaths[0]) return null;
    const filePath = result.filePaths[0];
    const text = await fs.promises.readFile(filePath, 'utf8');
    knownFiles.add(filePath);
    touchRecent(filePath);
    return { path: filePath, text };
  });

  ipcMain.handle('file:read', async (_event, filePath) => {
    if (typeof filePath !== 'string' || !filePath) return null;
    const text = await fs.promises.readFile(filePath, 'utf8');
    knownFiles.add(filePath);
    touchRecent(filePath);
    return { path: filePath, text };
  });

  ipcMain.handle('file:save', async (_event, options) => {
    const opts = options || {};
    const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
    const dialogOptions = {
      title: '保存实验',
      defaultPath: typeof opts.defaultPath === 'string' && opts.defaultPath ? opts.defaultPath : '未命名实验.physdemo',
      filters: FILE_FILTERS,
    };
    const result = win ? await dialog.showSaveDialog(win, dialogOptions) : await dialog.showSaveDialog(dialogOptions);
    if (result.canceled || !result.filePath) return null;
    await writeFileAtomic(result.filePath, String(opts.text ?? ''));
    knownFiles.add(result.filePath);
    return { path: result.filePath };
  });

  ipcMain.handle('file:reveal', (_event, filePath) => {
    if (typeof filePath !== 'string' || !filePath) return false;
    shell.showItemInFolder(filePath);
    return true;
  });

  ipcMain.handle('file:mtime', async (_event, filePath) => {
    if (typeof filePath !== 'string' || !filePath) return 0;
    try {
      const stat = await fs.promises.stat(filePath);
      return stat.mtimeMs;
    } catch {
      return 0;
    }
  });

  ipcMain.handle('file:recent', () => readRecent());
  ipcMain.handle('file:clear-recent', () => {
    writeRecent([]);
    try {
      app.clearRecentDocuments();
    } catch {
      /* 忽略平台差异 */
    }
    return true;
  });

  ipcMain.handle('file:save-existing', async (_event, options) => {
    const opts = options || {};
    if (typeof opts.path !== 'string' || !opts.path || !knownFiles.has(opts.path)) return null;
    await writeFileAtomic(opts.path, String(opts.text ?? ''));
    return { path: opts.path };
  });
}

function sendMenu(action) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('menu:action', action);
}

function buildAppMenu() {
  const template = [
    {
      label: '文件',
      submenu: [
        { label: '打开…', accelerator: 'CmdOrCtrl+O', click: () => sendMenu('open') },
        { label: '保存', accelerator: 'CmdOrCtrl+S', click: () => sendMenu('save') },
        { label: '另存为文件…', accelerator: 'CmdOrCtrl+Shift+S', click: () => sendMenu('save-as') },
        { type: 'separator' },
        { label: '导入到新标签…', click: () => sendMenu('import') },
        { label: '导出 .physdemo…', click: () => sendMenu('export') },
        { type: 'separator' },
        { role: 'quit', label: '退出' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '重新加载' },
        { role: 'toggleDevTools', label: '开发者工具' },
        { type: 'separator' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' },
      ],
    },
    {
      label: '帮助',
      submenu: [{ label: '快捷键与上手指南', accelerator: 'F1', click: () => sendMenu('help') }],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function openFileFromArgv(argv) {
  const target = (argv || []).find((arg) => typeof arg === 'string' && /\.(physdemo|json)$/i.test(arg));
  if (!target) return;
  fs.promises
    .readFile(target, 'utf8')
    .then((text) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        knownFiles.add(target);
        mainWindow.webContents.send('file:opened', { path: target, text });
        touchRecent(target);
      }
    })
    .catch((err) => console.error('[desktop] 打开文件失败：', target, err));
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    backgroundColor: '#FCFBF8',
    show: false,
    title: 'PhysicsDemo · 场景模拟',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  });
  mainWindow.setMenuBarVisibility(false);
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.webContents.on('will-prevent-unload', () => {
    void confirmClose(mainWindow);
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
  if (smokeOut) runSmokeTest(mainWindow);
  mainWindow.webContents.once('did-finish-load', () => openFileFromArgv(process.argv.slice(1)));
  void mainWindow.loadURL(`${ORIGIN}/index.html`);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
    openFileFromArgv(argv);
  });

  app.on('open-file', (event, filePath) => {
    event.preventDefault();
    openFileFromArgv([filePath]);
  });

  app.on('web-contents-created', (_event, contents) => hardenWebContents(contents));

  app.whenReady().then(() => {
    app.setAppUserModelId(APP_ID);
    registerProtocol();
    registerFileIpc();
    buildAppMenu();
    // 导出实验走 Chromium 默认下载流程；这里只把保存对话框改成应用语义
    session.defaultSession.on('will-download', (_event, item) => {
      item.setSaveDialogOptions({
        title: '导出实验文件',
        filters: [
          { name: 'PhysicsDemo 实验', extensions: ['physdemo'] },
          { name: 'JSON', extensions: ['json'] },
          { name: '所有文件', extensions: ['*'] },
        ],
      });
    });
    createWindow();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
