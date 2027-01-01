/**
 * 自动更新（electron-updater，仅打包后的安装版启用；generic 更新源在 package.json build.publish 配置）。
 * - 启动后延迟检查一次；用户也可在「设置 → 资源与关于」手动检查
 * - 下载完成后提示重启安装；失败不打扰用户（仅记录日志 + 通过 IPC 告知界面）
 */
import { app, BrowserWindow, dialog, ipcMain } from "electron";
import { autoUpdater } from "electron-updater";
import fs from "node:fs";
import path from "node:path";

export type UpdateStatus =
  | { state: "disabled"; reason: string }
  | { state: "idle"; currentVersion: string }
  | { state: "checking"; currentVersion: string }
  | { state: "available"; currentVersion: string; version: string }
  | { state: "not-available"; currentVersion: string }
  | { state: "downloading"; currentVersion: string; version: string; percent: number }
  | { state: "downloaded"; currentVersion: string; version: string }
  | { state: "error"; currentVersion: string; message: string };

let status: UpdateStatus = { state: "idle", currentVersion: "" };
let initialized = false;
let checking = false;

function broadcast() {
  for (const win of BrowserWindow.getAllWindows()) {
    try {
      win.webContents.send("promptcraft:update-status", status);
    } catch {
      /* ignore */
    }
  }
}

function setStatus(s: UpdateStatus) {
  status = s;
  broadcast();
}

export function isUpdaterSupported(): boolean {
  // 仅打包后的 Windows NSIS 安装版支持自动更新（--dir 便携模式、免安装版与开发模式不启用）
  if (!app.isPackaged) return false;
  if (process.platform !== "win32") return false;
  if (process.env.PC_DISABLE_UPDATER === "1") return false;
  // 免安装（便携）版：单文件 portable 或 ZIP 绿色包，均不启用自动更新
  if (process.env.PORTABLE_EXECUTABLE_DIR || process.env.PC_PORTABLE_FAST === "1") return false;
  try {
    const exeDir = path.dirname(app.getPath("exe"));
    if (fs.existsSync(path.join(exeDir, "portable.mode"))) return false;
  } catch {
    /* ignore */
  }
  // 仅在安装包里带有有效 app-update.yml（由打包流程依 build.publish 生成）时启用；
  // 占位更新源在打包时不会写入该文件，因此旧构建/未配置更新源时不会发起任何网络请求。
  try {
    const resDir = process.resourcesPath;
    const yml = path.join(resDir, "app-update.yml");
    if (!fs.existsSync(yml)) return false;
    const text = fs.readFileSync(yml, "utf8");
    if (/promptcraft\.local|example\.com/i.test(text)) return false;
    if (!/\bprovider:\s*(github|generic)\b/i.test(text)) return false;
  } catch {
    return false;
  }
  return true;
}

export function getUpdateStatus(): UpdateStatus {
  return status;
}

/** 菜单「检查更新…」使用：无论是否支持都给出提示 */
export async function checkForUpdatesInteractive(): Promise<void> {
  if (!isUpdaterSupported()) {
    await dialog.showMessageBox({
      type: "info",
      title: "检查更新",
      message: `当前版本 v${app.getVersion()}`,
      detail: "仅打包后的 Windows 安装版在配置了更新源后支持自动更新；开发模式或未配置更新源时请手动下载新版本安装包。",
      buttons: ["确定"],
    });
    return;
  }
  await checkNow(true);
}

async function checkNow(manual: boolean): Promise<UpdateStatus> {
  if (!initialized) return status;
  if (checking) return status;
  checking = true;
  try {
    setStatus({ state: "checking", currentVersion: app.getVersion() });
    const result = await autoUpdater.checkForUpdates();
    const latest = result?.updateInfo?.version;
    if (latest && latest !== app.getVersion()) {
      setStatus({ state: "available", currentVersion: app.getVersion(), version: latest });
    } else {
      setStatus({ state: "not-available", currentVersion: app.getVersion() });
      if (manual) {
        void dialog.showMessageBox({
          type: "info",
          title: "检查更新",
          message: `当前已是最新版本（v${app.getVersion()}）`,
          buttons: ["确定"],
        });
      }
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    setStatus({ state: "error", currentVersion: app.getVersion(), message });
    if (manual) {
      void dialog.showMessageBox({
        type: "warning",
        title: "检查更新失败",
        message: `无法连接更新服务：\n${message}\n\n可稍后重试，或到发布页面手动下载新版本安装包。`,
        buttons: ["确定"],
      });
    }
  } finally {
    checking = false;
  }
  return status;
}

export function initUpdater(opts: { onLog?: (level: "info" | "warn" | "error", msg: string) => void } = {}): void {
  if (initialized) return;
  ipcMain.handle("promptcraft:update-status", () => getUpdateStatus());
  ipcMain.handle("promptcraft:update-check", async () => checkNow(true));
  ipcMain.handle("promptcraft:update-install", async () => {
    if (status.state !== "downloaded") return { ok: false, message: "尚未下载更新" };
    setImmediate(() => autoUpdater.quitAndInstall(false, true));
    return { ok: true };
  });

  if (!isUpdaterSupported()) {
    const portable =
      !!process.env.PORTABLE_EXECUTABLE_DIR ||
      process.env.PC_PORTABLE_FAST === "1" ||
      (() => {
        try {
          return fs.existsSync(path.join(path.dirname(app.getPath("exe")), "portable.mode"));
        } catch {
          return false;
        }
      })();
    status = {
      state: "disabled",
      reason: portable
        ? "免安装（便携）版不支持自动更新，请手动下载新版本替换"
        : app.isPackaged
          ? "当前安装方式或更新源未配置，请手动下载新版本安装包"
          : "开发模式不检查更新",
    } as UpdateStatus;
    initialized = true;
    return;
  }

  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.logger = {
    info: (m: unknown) => opts.onLog?.("info", `[updater] ${String(m)}`),
    warn: (m: unknown) => opts.onLog?.("warn", `[updater] ${String(m)}`),
    error: (m: unknown) => opts.onLog?.("error", `[updater] ${String(m)}`),
    debug: () => {},
  } as any;

  autoUpdater.on("update-available", (info) => {
    setStatus({ state: "available", currentVersion: app.getVersion(), version: info.version });
    void dialog
      .showMessageBox({
        type: "info",
        title: "发现新版本",
        message: `发现新版本 v${info.version}（当前 v${app.getVersion()}）`,
        detail: "是否现在下载并在下载完成后重启安装？更新过程中不会删除你的数据。",
        buttons: ["下载并安装", "稍后提醒"],
        defaultId: 0,
        cancelId: 1,
      })
      .then((r) => {
        if (r.response === 0) {
          setStatus({ state: "downloading", currentVersion: app.getVersion(), version: info.version, percent: 0 });
          void autoUpdater
            .downloadUpdate()
            .catch((e) =>
              setStatus({ state: "error", currentVersion: app.getVersion(), message: e instanceof Error ? e.message : String(e) }),
            );
        }
      });
  });
  autoUpdater.on("download-progress", (p) => {
    if (status.state === "downloading") setStatus({ ...status, percent: Math.round(p.percent) });
  });
  autoUpdater.on("update-downloaded", (info) => {
    setStatus({ state: "downloaded", currentVersion: app.getVersion(), version: info.version });
    void dialog
      .showMessageBox({
        type: "info",
        title: "更新已下载",
        message: `新版本 v${info.version} 已下载完成，重启后生效。`,
        buttons: ["立即重启安装", "退出时安装"],
        defaultId: 0,
        cancelId: 1,
      })
      .then((r) => {
        if (r.response === 0) autoUpdater.quitAndInstall(false, true);
      });
  });
  autoUpdater.on("error", (e) => {
    opts.onLog?.("warn", `[updater] ${e instanceof Error ? e.message : String(e)}`);
  });
  initialized = true;
  // 启动 8 秒后静默检查一次
  setTimeout(() => void checkNow(false), 8000);
}
