/**
 * 交付物冒烟检查：启动一个已打包的 PromptCraft 可执行文件（安装版 / 免安装版），轮询本地健康接口并校验版本号，
 * 可选检查内置词库自动装载与静态页面可达，随后结束进程。
 *
 * 用法：node scripts/smoke-exe.mjs <exe 路径> [--expect-version 1.4.1] [--port 3999] [--wait 60000] [--check-seed 600]
 * 环境变量：SMOKE_EXE / SMOKE_VERSION / SMOKE_PORT / SMOKE_WAIT_MS / SMOKE_SEED_MIN
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const args = process.argv.slice(2);
const exeArg = args.find((a) => !a.startsWith("--"));
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const exe = path.resolve(exeArg || process.env.SMOKE_EXE || "");
if (!exe || !fs.existsSync(exe)) {
  console.error("用法：node scripts/smoke-exe.mjs <exe 路径> [--expect-version x.y.z] [--port 3999] [--wait 60000]");
  process.exit(2);
}
const expectVersion = flag("expect-version", process.env.SMOKE_VERSION || "").replace(/^v/i, "");
const port = Number(flag("port", process.env.SMOKE_PORT || "3999"));
const waitMs = Number(flag("wait", process.env.SMOKE_WAIT_MS || "60000"));
const seedMin = Number(flag("check-seed", process.env.SMOKE_SEED_MIN || "0"));
// 用独立的数据目录，避免影响本机用户数据（便携版数据本就跟随 exe 所在目录，安装版用 DATA_DIR 隔离）
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "pc-smoke-data-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
let child = null;
let failed = false;
const record = (name, ok, detail) => {
  if (!ok) failed = true;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};

async function probe(urlPath, timeoutMs = 2500) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(`http://127.0.0.1:${port}${urlPath}`, { signal: ctrl.signal });
    return r;
  } finally {
    clearTimeout(t);
  }
}

async function main() {
  child = spawn(exe, [], {
    cwd: path.dirname(exe),
    env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, PC_DISABLE_UPDATER: "1", LOG_LEVEL: "error" },
    stdio: "ignore",
    windowsHide: true,
  });
  let health = null;
  while (Date.now() - t0 < waitMs) {
    await sleep(400);
    try {
      const r = await probe("/api/health");
      if (r.ok) {
        const j = await r.json();
        health = j?.data ?? j;
        break;
      }
    } catch {
      /* still booting */
    }
  }
  record("启动并可访问 /api/health", !!health, health ? `${((Date.now() - t0) / 1000).toFixed(1)}s` : "超时");
  if (!health) return;
  if (expectVersion) record(`版本为 v${expectVersion}`, health.version === expectVersion, `实际 v${health.version}`);
  record("健康接口返回 dataDir", typeof health.dataDir === "string" && health.dataDir.length > 0, health.dataDir);

  try {
    const index = await probe("/");
    const html = await index.text();
    record(
      "首页 HTML 可达",
      index.status === 200 && /<!doctype html|<div id="root"/i.test(html),
      `status=${index.status} len=${html.length}`,
    );
  } catch (e) {
    record("首页 HTML 可达", false, String(e));
  }

  if (seedMin > 0) {
    let total = 0;
    const seedStart = Date.now();
    while (Date.now() - seedStart < 20000) {
      try {
        const r = await probe("/api/library?limit=1");
        if (r.ok) {
          const j = await r.json();
          total = Number(j?.data?.stats?.total ?? 0);
          if (total >= seedMin) break;
        }
      } catch {
        /* retry */
      }
      await sleep(500);
    }
    record(`内置词库自动装载 ≥${seedMin} 条`, total >= seedMin, `total=${total}`);
  }
  record("启动过程中进程存活", child.exitCode === null, child.exitCode === null ? "" : `exit=${child.exitCode}`);
}

main()
  .catch((e) => {
    failed = true;
    console.error("smoke 失败：", e);
  })
  .finally(async () => {
    try {
      if (child && child.pid) {
        // 结束整个进程树（Electron 有子进程）
        if (process.platform === "win32")
          spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
        else child.kill("SIGTERM");
      }
    } catch {
      /* ignore */
    }
    await sleep(800);
    try {
      fs.rmSync(dataDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    console.log(`SMOKE_RESULT ${failed ? "HAS_FAILURE" : "ALL_PASS"} exe=${path.basename(exe)}`);
    process.exit(failed ? 1 : 0);
  });
