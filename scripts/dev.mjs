/**
 * 开发模式：同时启动 Vite（5173）与本地服务（3001，PC_DEV=1），
 * 再用 Electron 打开前端开发地址（支持热更新）。
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import waitOn from "wait-on";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

function run(cmd, args, env = {}) {
  return spawn(cmd, args, {
    cwd: root,
    stdio: "inherit",
    shell: process.platform === "win32",
    env: { ...process.env, ...env },
  });
}

async function main() {
  const vite = run("npx", ["vite"], {});
  const server = run("node", ["--import", "tsx", "src/server/dev.ts"], {});
  const { build } = await import("esbuild");
  // 开发时也把主进程编译到 dist/electron，以 PC_DEV=1 启动
  await build({
    entryPoints: [path.join(root, "electron/main.ts")],
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    outfile: path.join(root, "dist/electron/main.cjs"),
    external: ["electron", "node:sqlite", "node:*"],
    logLevel: "warning",
  });
  const fs = await import("node:fs");
  fs.mkdirSync(path.join(root, "dist/electron"), { recursive: true });
  fs.copyFileSync(path.join(root, "electron/preload.cjs"), path.join(root, "dist/electron/preload.cjs"));
  fs.mkdirSync(path.join(root, "dist/web"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "dist/web/index.html"),
    '<!doctype html><meta charset="utf-8"><script>location.replace("http://127.0.0.1:5173")</script>',
    "utf8",
  );
  await waitOn({ resources: ["http-get://127.0.0.1:5173", "http-get://127.0.0.1:3001/api/health"], timeout: 60000 });
  const electron = run("npx", ["electron", "."], { PC_DEV: "1" });
  electron.on("exit", () => {
    try {
      vite.kill();
    } catch {}
    try {
      server.kill();
    } catch {}
    process.exit(0);
  });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
