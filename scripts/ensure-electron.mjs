/** 解析 Electron 可执行文件路径；若 node_modules 中尚未下载运行时（如 CI 上新版 npm 默认不跑安装脚本），自动执行 electron/install.js 补齐 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export function resolveElectronBin(root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")) {
  const distDir = path.join(root, "node_modules", "electron", "dist");
  const bin = path.join(distDir, process.platform === "win32" ? "electron.exe" : "electron");
  if (fs.existsSync(bin)) return bin;
  const installScript = path.join(root, "node_modules", "electron", "install.js");
  if (fs.existsSync(installScript)) {
    console.log("未检测到 Electron 运行时，正在执行 electron/install.js 下载…");
    const r = spawnSync(process.execPath, [installScript], { cwd: root, stdio: "inherit" });
    if (r.status !== 0) throw new Error("Electron 运行时下载失败，请检查网络后重试 npm install");
  }
  if (!fs.existsSync(bin)) throw new Error("未找到 Electron 运行时，请先执行 npm install");
  return bin;
}
