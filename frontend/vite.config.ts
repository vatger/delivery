import path from 'node:path';
import mdx from '@mdx-js/rollup';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [{ enforce: 'pre', ...mdx() }, react(), tailwindcss()],
  resolve: { alias: { '@': path.resolve(__dirname, './src') } },
  server: {
    port: 5173,
    // The backend serves the live flight list on /ui (WebSocket). BACKEND=ws://localhost:8090 for a second instance.
    proxy: {
      '/ui': { target: process.env.BACKEND ?? 'ws://localhost:8080', ws: true },
      // the plugin socket too, so the server command the token dialog shows (this page's host) works in development
      '/plugin': { target: process.env.BACKEND ?? 'ws://localhost:8080', ws: true },
      // login, plugin token and admin API over plain HTTP on the same backend
      '/auth': (process.env.BACKEND ?? 'ws://localhost:8080').replace(/^ws/, 'http'),
      '/api': (process.env.BACKEND ?? 'ws://localhost:8080').replace(/^ws/, 'http'),
    },
  },
});
