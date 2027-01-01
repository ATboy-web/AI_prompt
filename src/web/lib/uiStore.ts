/** 全局 UI 状态（Toast / 设置抽屉 / 错误弹窗） */
import { create } from "zustand";

export interface ToastItem {
  id: string;
  type: "success" | "error" | "info" | "warning";
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  actionLabel2?: string;
  onAction2?: () => void;
  duration?: number;
}

interface UiState {
  toasts: ToastItem[];
  settingsOpen: boolean;
  settingsTab: string;
  /** 使用帮助中心弹窗 */
  helpOpen: boolean;
  /** 新手引导（重新查看时由帮助按钮触发） */
  tourOpen: boolean;
  /** 首页因"未配置模型"打开设置时置位；模型保存后关闭设置并自动继续提交 */
  autoContinueHome: boolean;
  setAutoContinueHome: (v: boolean) => void;
  pushToast: (t: Omit<ToastItem, "id">) => string;
  dismissToast: (id: string) => void;
  openSettings: (tab?: string) => void;
  closeSettings: () => void;
  openHelp: () => void;
  closeHelp: () => void;
  openTour: () => void;
  closeTour: () => void;
}

export const useUiStore = create<UiState>((set, get) => ({
  toasts: [],
  settingsOpen: false,
  settingsTab: "models",
  helpOpen: false,
  tourOpen: false,
  autoContinueHome: false,
  setAutoContinueHome(v) {
    set({ autoContinueHome: v });
  },
  pushToast(t) {
    const id = `t_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
    const item: ToastItem = { ...t, id };
    set((s) => {
      const next = [...s.toasts, item];
      // 最多 3 条
      while (next.length > 3) next.shift();
      return { toasts: next };
    });
    const dur = t.duration ?? (t.actionLabel ? 5000 : 2600);
    if (dur > 0) {
      setTimeout(() => {
        get().dismissToast(id);
      }, dur);
    }
    return id;
  },
  dismissToast(id) {
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
  },
  openSettings(tab) {
    set({ settingsOpen: true, ...(tab ? { settingsTab: tab } : {}) });
  },
  closeSettings() {
    set({ settingsOpen: false });
  },
  openHelp() {
    set({ helpOpen: true });
  },
  closeHelp() {
    set({ helpOpen: false });
  },
  openTour() {
    set({ tourOpen: true, helpOpen: false });
  },
  closeTour() {
    set({ tourOpen: false });
  },
}));

export const toast = {
  success: (message: string, extra: Partial<ToastItem> = {}) => useUiStore.getState().pushToast({ type: "success", message, ...extra }),
  error: (message: string, extra: Partial<ToastItem> = {}) => useUiStore.getState().pushToast({ type: "error", message, ...extra }),
  info: (message: string, extra: Partial<ToastItem> = {}) => useUiStore.getState().pushToast({ type: "info", message, ...extra }),
  warning: (message: string, extra: Partial<ToastItem> = {}) => useUiStore.getState().pushToast({ type: "warning", message, ...extra }),
};
