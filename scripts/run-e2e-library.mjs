/** 运行提示词库与 Skill 工坊端到端 UI 检查（含真实站点抓取校验） */
import { build } from "esbuild";
import { spawn } from "node:child_process";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const electronBin = path.join(root, "node_modules", "electron", "dist", process.platform === "win32" ? "electron.exe" : "electron");
if (!fs.existsSync(electronBin)) throw new Error("未找到 Electron 运行时，请先 npm install");

async function run(entries) {
  let code = 0;
  for (const [entry, out] of entries) {
    const outfile = path.join(root, "dist", out);
    await build({
      entryPoints: [path.join(root, entry)],
      bundle: true,
      platform: "node",
      format: "cjs",
      target: "node22",
      outfile,
      external: ["electron", "node:sqlite", "node:*"],
      logLevel: "warning",
    });
    const rc = await new Promise((resolve) => {
      const child = spawn(electronBin, [outfile], { cwd: root, stdio: "inherit" });
      child.on("exit", (c) => resolve(c ?? 1));
    });
    if (rc !== 0) code = rc;
  }
  process.exit(code);
}

run([
  ["scripts/e2e-library.ts", "e2e-library.cjs"],
  ["scripts/e2e-live-crawl.ts", "e2e-live-crawl.cjs"],
]);
