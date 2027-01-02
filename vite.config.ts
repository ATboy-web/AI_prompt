import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

const rootDir = import.meta.dirname;

export default defineConfig({
  root: path.resolve(rootDir, "src/web"),
  base: "./",
  plugins: [react()],
  resolve: {
    alias: {
      "@shared": path.resolve(rootDir, "src/shared"),
      "@web": path.resolve(rootDir, "src/web"),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:3001",
        changeOrigin: true,
      },
      "/v1": {
        target: "http://127.0.0.1:3001",
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: path.resolve(rootDir, "dist/web"),
    emptyOutDir: true,
    target: "chrome120",
    sourcemap: false,
    rollupOptions: {
      output: {
        // 把体积较大的第三方库拆分为独立 chunk，减小首屏主包并利用长期缓存
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (
            id.includes("react-markdown") ||
            id.includes("remark-") ||
            id.includes("micromark") ||
            id.includes("mdast-") ||
            id.includes("hast-") ||
            id.includes("unified") ||
            id.includes("vfile")
          ) {
            return "markdown";
          }
          if (id.includes("react-router")) return "router";
          if (id.includes("/react/") || id.includes("/react-dom/") || id.includes("scheduler")) return "react";
          return "vendor";
        },
      },
    },
  },
});
