import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ command }) => ({
  plugins: [react()],
  // Production files are uploaded under public_html/wss_poc/.
  base: command === "build" ? "/wss_poc/" : "/",
  // SQLite's wasm build loads its own .wasm file; pre-bundling would break that.
  optimizeDeps: {
    exclude: ["@sqlite.org/sqlite-wasm"]
  },
  // The local database runs in a module worker (OPFS access handles exist only in workers).
  worker: {
    format: "es"
  },
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:3000",
        changeOrigin: true
      }
    }
  }
}));
