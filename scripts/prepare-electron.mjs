#!/usr/bin/env node
/**
 * 为 electron-builder 准备本地 Electron 运行时目录（.electron-dist）。
 *
 * electron-builder.yml 里配了 electronDist: .electron-dist，好处是打包不必每次
 * 联网下载并解压 150MB 运行时。但该目录不入库，所以打包前先确认它存在：
 *   - 已有解压结果 → 直接通过；
 *   - 本机有 electron 下载缓存 → 解压复用；
 *   - 都没有 → 不阻塞，让 electron-builder 自己下载（需联网）。
 */
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const distDir = path.join(root, '.electron-dist');
const marker = path.join(distDir, 'electron.exe');

if (existsSync(marker)) {
  console.log('[prepare-electron] 本地运行时已就绪，跳过。');
  process.exit(0);
}

const require = createRequire(import.meta.url);
const version = require('electron/package.json').version;
const zipName = `electron-v${version}-win32-x64.zip`;

function findCachedZip() {
  const bases = [
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'electron', 'Cache'),
    process.env.ELECTRON_CACHE,
  ].filter(Boolean);
  const found = [];
  for (const base of bases) {
    if (!existsSync(base)) continue;
    const queue = [base];
    while (queue.length > 0) {
      const dir = queue.shift();
      let entries = [];
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) queue.push(full);
        else if (entry.name === zipName) found.push(full);
      }
    }
  }
  return found[0] ?? null;
}

const zip = findCachedZip();
if (!zip) {
  console.warn(
    `[prepare-electron] 未找到 ${zipName} 缓存，交给 electron-builder 自行下载；` +
      '若网络受限可先设置 ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/',
  );
  process.exit(0);
}

console.log(`[prepare-electron] 从缓存解压运行时：${zip}`);
mkdirSync(distDir, { recursive: true });
execFileSync(
  'powershell',
  ['-NoProfile', '-NonInteractive', '-Command', `Expand-Archive -LiteralPath '${zip}' -DestinationPath '${distDir}' -Force`],
  { stdio: 'inherit' },
);
console.log('[prepare-electron] 完成。');
