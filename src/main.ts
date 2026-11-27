import { createApp } from 'vue';
import App from './App.vue';
import './style.css';
import { embeddedPlayer, isPlayerMode } from './player';
import { parseDocument } from './document/DocumentSerializer';
import { documentToRuntime } from './simulation/SimulationSnapshot';
import { restoreRuntime } from './store';

async function bootstrap(): Promise<void> {
  if (isPlayerMode && embeddedPlayer) {
    try {
      const doc = parseDocument(JSON.stringify(embeddedPlayer));
      await restoreRuntime(documentToRuntime(doc));
    } catch (err) {
      console.error('[PhysicsDemo] 播放器场景装载失败：', err);
    }
  }
  createApp(App).mount('#app');
}

void bootstrap();

// 只在生产构建注册离线壳：dev 下 SW 会缓存 Vite 模块，热更新会拿到旧代码
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js').catch(() => {
      /* 离线能力不可用不影响在线使用 */
    });
  });
}
