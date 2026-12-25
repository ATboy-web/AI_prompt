/**
 * 免安装（便携）版运行时检测与数据目录准备：
 * - 单文件免安装版（electron-builder portable）：运行器会注入 PORTABLE_EXECUTABLE_DIR / PORTABLE_EXECUTABLE_FILE
 * - 解压即用的 ZIP 绿色包：程序目录存在 portable.mode 标记文件
 * - 数据默认保存在程序目录的 PromptCraft-Data，用户数据（Chromium 缓存等）保存在 PromptCraft-UserData；
 *   若程序目录不可写（如只读介质 / 受保护目录），自动回退到 %APPDATA%\PromptCraft-Portable。
 */
import { app } from "electron";
import fs from "node:fs";
import path from "node:path";

export interface PortableInfo {
  /** 是否以免安装（便携）方式运行 */
  portable: boolean;
  /** 用户启动的免安装程序所在目录（单文件版为 exe 所在目录；ZIP 绿色包为其解压目录） */
  dir: string | null;
  /** 实际使用的数据目录 */
  dataDir: string | null;
  /** 程序目录不可写而回退到 %APPDATA%\PromptCraft-Portable */
  fallback: boolean;
}

function hasZipMarker(): boolean {
  try {
    const exeDir = path.dirname(app.getPath("exe"));
    return fs.existsSync(path.join(exeDir, "portable.mode"));
  } catch {
    return false;
  }
}

/** 检测当前是否免安装版及程序目录 */
export function detectPortable(): { portable: boolean; dir: string | null } {
  const envDir = process.env.PORTABLE_EXECUTABLE_DIR;
  if (envDir && envDir.trim()) return { portable: true, dir: envDir.trim() };
  // 快速启动版（缓存式启动器）会注入 PORTABLE_DATA_DIR 并设置该标记；数据仍放在 exe 同目录
  if (process.env.PC_PORTABLE_FAST === "1") {
    const dataDir = process.env.PORTABLE_DATA_DIR;
    const exeDir = dataDir && dataDir.trim() ? dataDir.trim() : path.dirname(app.getPath("exe"));
    return { portable: true, dir: exeDir };
  }
  if (hasZipMarker()) return { portable: true, dir: path.dirname(app.getPath("exe")) };
  return { portable: false, dir: null };
}

export function isPortableRuntime(): boolean {
  return detectPortable().portable;
}

function isWritableDir(dir: string): boolean {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.write-test-${process.pid}-${Date.now()}`);
    fs.writeFileSync(probe, "ok");
    fs.rmSync(probe, { force: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * 在应用启动早期调用：准备免安装版的数据目录与 userData 路径。
 * 必须在 requestSingleInstanceLock 与 whenReady 之前调用，确保单实例锁与数据都位于便携目录（或回退目录）。
 */
export function preparePortablePaths(): PortableInfo {
  const { portable, dir } = detectPortable();
  if (!portable || !dir) return { portable: false, dir: null, dataDir: null, fallback: false };
  // 向内嵌服务与诊断输出暴露便携状态（health 接口 / 诊断 JSON / 关于页）
  process.env.PC_PORTABLE = "1";
  process.env.PC_PORTABLE_DIR = dir;
  const userDataCandidate = path.join(dir, "PromptCraft-UserData");
  const dataCandidate = path.join(dir, "PromptCraft-Data");
  if (isWritableDir(userDataCandidate) && isWritableDir(dataCandidate)) {
    try {
      app.setPath("userData", userDataCandidate);
    } catch {
      /* 路径设置失败时继续使用默认 userData，但数据目录仍留在程序目录 */
    }
    return { portable: true, dir, dataDir: dataCandidate, fallback: false };
  }
  // 程序目录不可写：回退到 %APPDATA%\PromptCraft-Portable（与安装版 %APPDATA%\PromptCraft 相互独立）
  let fallbackRoot = path.join(app.getPath("appData"), "PromptCraft-Portable");
  try {
    fs.mkdirSync(fallbackRoot, { recursive: true });
    app.setPath("userData", fallbackRoot);
  } catch {
    fallbackRoot = app.getPath("userData");
  }
  return { portable: true, dir, dataDir: path.join(fallbackRoot, "data"), fallback: true };
}
