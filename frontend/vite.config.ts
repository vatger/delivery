import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': path.resolve(__dirname, './src') } },
  server: {
    port: 5173,
    // The backend serves the live flight list on /ui (WebSocket). BACKEND=ws://localhost:8090 for a second instance.
    proxy: { '/ui': { target: process.env.BACKEND ?? 'ws://localhost:8080', ws: true } },
  },
});
