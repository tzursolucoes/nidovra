import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [vue()],
  worker: { format: 'es' },
  appType: 'spa',
  server: { proxy: { '/api': 'http://127.0.0.1:3001' } },
});
