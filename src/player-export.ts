/**
 * 只读播放器导出。
 *
 * 复用当前生产构建的 JS/CSS（Vite 产物是单文件 ESM），把场景 JSON 一起内联成
 * 一个可双击打开的 HTML。学生/同事不需要安装 PhysicsDemo，也不能编辑。
 *
 * 仅在生产构建可用：dev 下模块是几十个 Vite 请求，内联没有意义。
 */
import type { ExperimentDocument } from './document/ExperimentDocument';
import { serializeDocument, safeFileName } from './document/DocumentSerializer';
import { state } from './store';

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`读取 ${url} 失败（${res.status}）`);
  return res.text();
}

function download(html: string, filename: string): void {
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function exportPlayerHtml(doc: ExperimentDocument | null): Promise<void> {
  if (!doc) return;
  if (!import.meta.env.PROD) {
    state.status = '只读播放器需要生产构建：先 npm run build，再用 npm run preview 打开后导出';
    return;
  }
  try {
    const scripts = [...document.querySelectorAll<HTMLScriptElement>('script[type="module"][src]')].map((s) => s.src);
    const styles = [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].map((l) => l.href);
    if (!scripts.length) throw new Error('找不到应用脚本');
    const [js, css] = await Promise.all([
      Promise.all(scripts.map(fetchText)),
      Promise.all(styles.map(fetchText)),
    ]);
    const bundle = js.join('\n').replace(/<\/script/gi, '<\\/script');
    const payload = serializeDocument(doc).replace(/<\//g, '<\\/');
    const title = `${doc.title} · PhysicsDemo 演示`;
    const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1.0"/>
<title>${title.replace(/[<>&]/g, '')}</title>
<style>${css.join('\n')}</style>
<style>html,body,#app{height:100%;margin:0}body{overflow:hidden}</style>
</head><body>
<div id="app"></div>
<script>window.__PHYSICSDEMO_PLAYER__=${payload};</script>
<script type="module">${bundle}</script>
</body></html>`;
    download(html, `${safeFileName(doc.title)}-播放器.html`);
    state.status = '已导出只读播放器（可离线双击打开）';
  } catch (err) {
    state.status = `播放器导出失败：${err instanceof Error ? err.message : String(err)}`;
  }
}
