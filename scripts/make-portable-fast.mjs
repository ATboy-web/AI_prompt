/**
 * 生成"快速启动"免安装单文件版：用系统缓存的 NSIS 编译器把 release/win-unpacked 打包成
 * 缓存式启动器 PromptCraft-Portable-<version>.exe（首次解压到 %LOCALAPPDATA%\PromptCraft-Portable-Cache，
 * 之后直接启动缓存，不再重复解压；数据仍保存在 exe 所在目录）。
 *
 * 用法：node scripts/make-portable-fast.mjs [win-unpacked 目录] [输出 exe 路径]
 * 环境变量：NSIS_DIR 指定 NSIS 目录（缺省自动在 electron-builder 缓存中查找）
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const version = pkg.version;
const srcDir = path.resolve(root, process.argv[2] || path.join("release", "win-unpacked"));
const outFile = path.resolve(root, process.argv[3] || path.join("release", `PromptCraft-Portable-${version}.exe`));

function findNsisDir() {
  if (process.env.NSIS_DIR && fs.existsSync(path.join(process.env.NSIS_DIR, "makensis.exe"))) return process.env.NSIS_DIR;
  const cacheRoot = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "electron-builder", "Cache");
  if (!fs.existsSync(cacheRoot)) return null;
  const candidates = [];
  const probe = (dir, depth) => {
    if (candidates.length || depth > 2) return;
    if (fs.existsSync(path.join(dir, "makensis.exe"))) {
      candidates.push(dir);
      return;
    }
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      probe(path.join(dir, e.name), depth + 1);
    }
  };
  for (const d of fs.readdirSync(cacheRoot, { withFileTypes: true })) {
    if (d.isDirectory() && d.name.toLowerCase().startsWith("nsis")) probe(path.join(cacheRoot, d.name), 0);
  }
  // 多个版本时优先最新的 nsis 目录
  candidates.sort();
  return candidates.at(-1) || null;
}

function hashPayload(dir) {
  const h = crypto.createHash("sha256");
  const walk = (d, rel = "") => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(d, e.name);
      const r = rel ? path.join(rel, e.name) : e.name;
      if (e.isDirectory()) walk(full, r);
      else {
        const st = fs.statSync(full);
        h.update(`${r}|${st.size}\n`);
      }
    }
  };
  walk(dir);
  return h.digest("hex").slice(0, 12);
}

async function main() {
  if (!fs.existsSync(path.join(srcDir, "PromptCraft.exe"))) {
    throw new Error(`未找到 win-unpacked：${srcDir}（先运行 npm run build 并用 electron-builder --win --dir --x64 生成）`);
  }
  const nsisDir = findNsisDir();
  if (!nsisDir) throw new Error("未找到 NSIS 编译器（makensis.exe），请设置 NSIS_DIR 或先运行一次 electron-builder");
  const hash = hashPayload(srcDir);
  // NSIS 的 File /r 需要相对 makensis 工作目录或绝对路径：使用绝对路径并写在临时脚本里
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pc-portable-fast-"));
  const nsi = path.join(tmpDir, "portable-fast.nsi");
  const script = fs
    .readFileSync(path.join(root, "scripts", "portable-fast.nsi"), "utf8")
    .replace('!define PAYLOAD_DIR "payload"', `!define PAYLOAD_DIR "${srcDir.replace(/\\/g, "\\\\")}"`)
    .replace('!define OUT_FILE "PromptCraft-Portable-Fast.exe"', `!define OUT_FILE "${outFile.replace(/\\/g, "\\\\")}"`);
  // NSIS 3 需要 BOM 才能识别 UTF-8 中文字符串
  fs.writeFileSync(nsi, "﻿" + script, "utf8");
  const args = [`/V4`, `/DAPP_VERSION=${version}`, `/DPAYLOAD_HASH=${hash}`, nsi];
  const r = spawnSync(path.join(nsisDir, "makensis.exe"), args, { stdio: "pipe", windowsHide: true });
  const out = `${r.stdout?.toString?.("utf8") ?? ""}\n${r.stderr?.toString?.("utf8") ?? ""}`;
  fs.rmSync(tmpDir, { recursive: true, force: true });
  if (r.status !== 0) {
    throw new Error(`makensis 失败（exit ${r.status}）：\n${out.slice(-2000)}`);
  }
  const st = fs.statSync(outFile);
  console.log(`免安装快速启动版已生成：${outFile}（${(st.size / 1024 / 1024).toFixed(1)} MB，payloadHash=${hash}）`);
}

main().catch((e) => {
  console.error("生成免安装快速启动版失败：", e.message || e);
  process.exit(1);
});
