const { contextBridge, ipcRenderer } = require("electron");

try {
  contextBridge.exposeInMainWorld("promptcraft", {
    desktop: true,
    platform: process.platform,
    openExternal: (url) => {
      if (typeof url === "string" && (url.startsWith("http://") || url.startsWith("https://"))) {
        window.open(url, "_blank", "noopener,noreferrer");
      }
    },
    appInfo: () =>
      ipcRenderer.invoke("promptcraft:app-info").catch(() => ({ version: "", packaged: false, platform: process.platform, dataDir: "" })),
    updateStatus: () => ipcRenderer.invoke("promptcraft:update-status").catch(() => ({ state: "idle", currentVersion: "" })),
    updateCheck: () =>
      ipcRenderer.invoke("promptcraft:update-check").catch(() => ({ state: "error", currentVersion: "", message: "桌面主进程未就绪" })),
    updateInstall: () => ipcRenderer.invoke("promptcraft:update-install").catch(() => ({ ok: false, message: "桌面主进程未就绪" })),
    onUpdateStatus: (cb) => {
      if (typeof cb !== "function") return () => {};
      const listener = (_e, payload) => cb(payload);
      ipcRenderer.on("promptcraft:update-status", listener);
      return () => ipcRenderer.removeListener("promptcraft:update-status", listener);
    },
  });
} catch {
  /* ignore */
}
