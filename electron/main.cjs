/**
 * Electron 桌面壳。
 *
 * 不用 file:// 直接加载 dist：自定义标准协议给页面一个稳定的安全来源，
 * IndexedDB / localStorage 才能像在浏览器里一样持久化，也不会被 file:// 的
 * 跨源限制影响。渲染进程保持 nodeIntegration=false + sandbox=true。
 */
const { app, BrowserWindow, Menu, dialog, protocol, session, shell } = require('electron');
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
  void mainWindow.loadURL(`${ORIGIN}/index.html`);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.on('web-contents-created', (_event, contents) => hardenWebContents(contents));

  app.whenReady().then(() => {
    app.setAppUserModelId(APP_ID);
    registerProtocol();
    Menu.setApplicationMenu(null);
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
