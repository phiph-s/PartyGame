import { defineConfig } from 'vite';

// PARTY_SERVER_PORT / PARTY_CLIENT_PORT allow a second stack next to the normal dev setup.
const serverPort = Number(process.env.PARTY_SERVER_PORT) || 3001;

export default defineConfig({
  server: {
    port: Number(process.env.PARTY_CLIENT_PORT) || 5173,
    proxy: {
      '/ws': { target: `ws://localhost:${serverPort}`, ws: true },
      '/api': { target: `http://localhost:${serverPort}` },
    },
  },
  build: { target: 'es2023', chunkSizeWarningLimit: 4096 },
});
