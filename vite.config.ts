import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  // 桌面端通过 app:// 自定义协议加载 dist：相对路径才能正确解析资源
  base: './',
  plugins: [vue()],
  server: {
    port: 5173,
    strictPort: false,
  },
});
