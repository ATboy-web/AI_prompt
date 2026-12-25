/**
 * 一键构建脚本：
 * 1) 构建前端（Vite → dist/web）
 * 2) 打包后端与共享模块（esbuild → dist/server/server.cjs）
 * 3) 打包 Electron 主进程与 preload（→ dist/electron/main.cjs, preload.cjs）
 * 4) 复制 Meta-Prompt 模板与静态资源（→ dist/templates, dist/web, dist/assets）
 */
import { build as esbuild } from "esbuild";
import { build as viteBuild } from "vite";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const dist = path.join(root, "dist");

function copyDir(src, dest) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

async function main() {
  const t0 = Date.now();
  fs.rmSync(dist, { recursive: true, force: true });
  fs.mkdirSync(dist, { recursive: true });

  console.log("[1/4] 构建前端 (Vite) …");
  await viteBuild({ configFile: path.join(root, "vite.config.ts"), logLevel: "warn" });

  console.log("[2/4] 打包后端服务 (esbuild) …");
  await esbuild({
    entryPoints: [path.join(root, "src/server/index.ts")],
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    outfile: path.join(dist, "server/server.cjs"),
    external: ["node:sqlite", "electron", "node:*"],
    sourcemap: false,
    logLevel: "warning",
  });

  console.log("[3/4] 打包 Electron 主进程 (esbuild) …");
  await esbuild({
    entryPoints: [path.join(root, "electron/main.ts")],
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    outfile: path.join(dist, "electron/main.cjs"),
    external: ["electron", "node:sqlite", "node:*"],
    sourcemap: false,
    logLevel: "warning",
  });
  fs.copyFileSync(path.join(root, "electron/preload.cjs"), path.join(dist, "electron/preload.cjs"));

  console.log("[4/4] 复制模板与资源 …");
  copyDir(path.join(root, "src/server/templates"), path.join(dist, "templates"));
  copyDir(path.join(root, "src/web/assets"), path.join(dist, "assets"));

  console.log(`构建完成，用时 ${((Date.now() - t0) / 1000).toFixed(1)}s → ${dist}`);
}

main().catch((err) => {
  console.error("构建失败：", err);
  process.exit(1);
});
