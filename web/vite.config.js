import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import tailwind from '@tailwindcss/vite';

const server = process.env.SERVER || 'http://localhost:8080';
export default defineConfig({
  plugins: [vue(), tailwind()],
  // changeOrigin stays false so the server's same-origin check still matches.
  server: { proxy: { '/api': server, '/media': server } },
});
