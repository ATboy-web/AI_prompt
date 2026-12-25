/**
 * PromptCraft 桌面壳（Electron 主进程）
 * - 启动内嵌 Fastify 本地服务（127.0.0.1，默认端口 3001，被占用时自动顺延）
 * - 浏览器窗口加载本地 Web 应用
 * - 托盘/菜单/单实例保护/优雅退出
 */
import { app, BrowserWindow, dialog, Menu, nativeImage, shell, Tray, ipcMain } from "electron";
import { initUpdater } from "./updater";
import { preparePortablePaths } from "./portable";
import path from "node:path";
import fs from "node:fs";
import net from "node:net";
import { startServer, type RunningServer } from "../src/server/index";

const isDev = !app.isPackaged && process.env.PC_DEV === "1";
// 免安装版检测需在单实例锁与 whenReady 之前完成（决定 userData 位置与数据目录）
const portableInfo = preparePortablePaths();

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let server: RunningServer | null = null;
let serverUrl = "";
let quitting = false;

/** 找一个可用的本地端口（默认 3001，被占用则顺延） */
async function findPort(preferred: number): Promise<number> {
  const tryPort = (p: number) =>
    new Promise<number | null>((resolve) => {
      const srv = net.createServer();
      srv.once("error", () => resolve(null));
      srv.once("listening", () => srv.close(() => resolve(p)));
      srv.listen(p, "127.0.0.1");
    });
  for (let p = preferred; p < preferred + 30; p++) {
    const ok = await tryPort(p);
    if (ok) return ok;
  }
  return 0; // 由操作系统分配
}

function resolveDataDir(): string {
  if (process.env.DATA_DIR) return process.env.DATA_DIR;
  if (portableInfo.dataDir) return portableInfo.dataDir;
  return path.join(app.getPath("userData"), "data");
}

function resolveResourceRoot(): string {
  // 打包后：resources/app.asar/dist 或 resources/app/dist
  return path.join(app.getAppPath(), "dist");
}

function createWindow(url: string) {
  const iconPath = path.join(resolveResourceRoot(), "assets", "icon.png");
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    title: "提示词工坊 PromptCraft",
    icon: fs.existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : undefined,
    backgroundColor: "#f8fafc",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  mainWindow.once("ready-to-show", () => mainWindow?.show());

  // 外部链接一律交给系统浏览器，不在应用内打开
  mainWindow.webContents.setWindowOpenHandler(({ url: target }) => {
    if (target.startsWith("http://") || target.startsWith("https://") || target.startsWith("mailto:")) {
      void shell.openExternal(target);
    }
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, target) => {
    if (!target.startsWith(serverUrl) && !target.startsWith("http://127.0.0.1") && !target.startsWith("http://localhost")) {
      event.preventDefault();
      void shell.openExternal(target);
    }
  });

  // 禁止应用内新开窗口
  mainWindow.webContents.on("did-create-window", (win) => win.close());

  mainWindow.on("close", (event) => {
    if (!quitting && tray) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  void mainWindow.loadURL(url);
}

function createMenu() {
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: "文件",
      submenu: [
        {
          label: "在默认浏览器中打开",
          accelerator: "CmdOrCtrl+Shift+O",
          click: () => {
            if (serverUrl) void shell.openExternal(serverUrl);
          },
        },
        {
          label: "打开数据目录",
          click: () => {
            const dir = resolveDataDir();
            fs.mkdirSync(dir, { recursive: true });
            void shell.openPath(dir);
          },
        },
        { type: "separator" },
        { label: "退出", role: "quit" },
      ],
    },
    {
      label: "编辑",
      submenu: [
        { label: "撤销", role: "undo" },
        { label: "重做", role: "redo" },
        { type: "separator" },
        { label: "剪切", role: "cut" },
        { label: "复制", role: "copy" },
        { label: "粘贴", role: "paste" },
        { label: "全选", role: "selectAll" },
      ],
    },
    {
      label: "视图",
      submenu: [
        { label: "重新加载", role: "reload" },
        { label: "开发者工具", role: "toggleDevTools" },
        { type: "separator" },
        { label: "实际大小", role: "resetZoom" },
        { label: "放大", role: "zoomIn" },
        { label: "缩小", role: "zoomOut" },
        { type: "separator" },
        { label: "全屏", role: "togglefullscreen" },
      ],
    },
    {
      label: "帮助",
      submenu: [
        {
          label: "检查更新…",
          click: async () => {
            try {
              const { checkForUpdatesInteractive } = await import("./updater");
              await checkForUpdatesInteractive();
            } catch {
              /* ignore */
            }
          },
        },
        { type: "separator" },
        {
          label: "关于提示词工坊",
          click: () => {
            void dialog.showMessageBox({
              type: "info",
              title: "关于提示词工坊",
              message: "提示词工坊 PromptCraft v" + app.getVersion() + (portableInfo.portable ? "（免安装版）" : ""),
              detail:
                "本地优先的 AI 提示词工作台。\n\n" +
                `服务地址：${serverUrl}\n` +
                `数据目录：${resolveDataDir()}${portableInfo.portable && portableInfo.fallback ? "（程序目录不可写，已回退到用户目录）" : ""}\n\n` +
                (portableInfo.portable
                  ? "当前以免安装（便携）方式运行：数据保存在程序所在目录，复制整个文件夹即可带走；免安装版不支持自动更新，请手动下载新版本。\n\n"
                  : "") +
                "所有会话、版本与密钥仅保存在本机；调用模型/搜索时只向你在设置中配置的服务发送必要内容。",
              buttons: ["确定"],
            });
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createTray() {
  const iconPath = path.join(resolveResourceRoot(), "assets", "icon.png");
  if (!fs.existsSync(iconPath)) return;
  try {
    const img = nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 });
    tray = new Tray(img);
    tray.setToolTip("提示词工坊 PromptCraft");
    tray.setContextMenu(
      Menu.buildFromTemplate([
        {
          label: "显示主窗口",
          click: () => {
            mainWindow?.show();
            mainWindow?.focus();
          },
        },
        {
          label: "在浏览器中打开",
          click: () => {
            if (serverUrl) void shell.openExternal(serverUrl);
          },
        },
        { type: "separator" },
        {
          label: "退出",
          click: () => {
            quitting = true;
            app.quit();
          },
        },
      ]),
    );
    tray.on("double-click", () => {
      mainWindow?.show();
      mainWindow?.focus();
    });
  } catch {
    tray = null;
  }
}

async function bootstrap() {
  const preferred = Number(process.env.PORT || 3001) || 3001;
  const port = await findPort(preferred);
  const host = process.env.HOST || "127.0.0.1";
  const dataDir = resolveDataDir();
  const publicDir = path.join(resolveResourceRoot(), "web");
  const templatesDir = path.join(resolveResourceRoot(), "templates");

  server = await startServer({
    host,
    port,
    dataDir,
    publicDir,
    templatesDir,
    logLevel: process.env.LOG_LEVEL || "info",
    autoSeedLibrary: true,
  });
  serverUrl = server.url;

  createMenu();
  createWindow(serverUrl);
  createTray();
  initUpdater();
  // 渲染进程可通过 IPC 查询版本/更新状态（preload 暴露为 window.promptcraft.desktop.update*）
  ipcMain.handle("promptcraft:app-info", () => ({
    version: app.getVersion(),
    packaged: app.isPackaged,
    platform: process.platform,
    dataDir: resolveDataDir(),
    portable: portableInfo.portable,
    portableDir: portableInfo.dir,
    portableFallback: portableInfo.fallback,
  }));

  if (isDev) {
    mainWindow?.webContents.openDevTools({ mode: "detach" });
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  quitting = true;
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app
    .whenReady()
    .then(async () => {
      try {
        await bootstrap();
      } catch (err) {
        const msg = err instanceof Error ? err.stack || err.message : String(err);
        try {
          fs.writeFileSync(path.join(app.getPath("userData"), "startup-error.log"), msg, "utf8");
        } catch {
          /* ignore */
        }
        dialog.showErrorBox("提示词工坊启动失败", `本地服务启动失败：\n${msg}`);
        app.exit(1);
      }
    })
    .catch((err) => {
      dialog.showErrorBox("提示词工坊启动失败", String(err));
      app.exit(1);
    });

  app.on("activate", () => {
    if (mainWindow) {
      mainWindow.show();
    } else if (serverUrl) {
      createWindow(serverUrl);
    }
  });

  app.on("before-quit", () => {
    quitting = true;
  });

  app.on("window-all-closed", () => {
    if (!tray) app.quit();
  });

  app.on("will-quit", () => {
    try {
      server?.close();
    } catch {
      /* ignore */
    }
  });
}
