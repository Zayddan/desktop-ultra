import { defineConfig } from "vite";
import solid from "@solidjs/vite-plugin";

// `npm run dev` serves the UI with hot reload and proxies the API to a
// daemon started with: go run ./cmd/desktop-ultra -dev
const backend = process.env.DU_BACKEND ?? "https://127.0.0.1:8443";

export default defineConfig({
  plugins: [solid()],
  server: {
    proxy: {
      "/api": { target: backend, secure: false, ws: true, changeOrigin: false },
      "/code": { target: backend, secure: false, ws: true, changeOrigin: false },
      "/a/": { target: backend, secure: false, changeOrigin: false },
    },
  },
  build: { target: "es2022", chunkSizeWarningLimit: 1000 },
});
