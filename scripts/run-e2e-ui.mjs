/**
 * 运行 Electron UI 端到端检查（打包成 CJS 后用 Electron 执行）。
 * 用法：npm run e2e:ui
 */
import { build } from "esbuild";
import { spawn } from "node:child_process";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outfile = path.join(root, "dist", "e2e-ui.cjs");

async function main() {
  await build({
    entryPoints: [path.join(root, "scripts/e2e-ui.ts")],
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    outfile,
    external: ["electron", "node:sqlite", "node:*"],
    logLevel: "warning",
  });
  const electronBin = path.join(root, "node_modules", "electron", "dist", process.platform === "win32" ? "electron.exe" : "electron");
  if (!fs.existsSync(electronBin)) {
    throw new Error("未找到 Electron 运行时，请先执行 npm install");
  }
  const child = spawn(electronBin, [outfile], { cwd: root, stdio: "inherit" });
  child.on("exit", (code) => process.exit(code === 0 ? 0 : 1));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
