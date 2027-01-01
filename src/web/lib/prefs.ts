/** 主题偏好（localStorage 持久化；深色模式通过 html.dark 类 + dark.css 覆盖浅色工具类）。界面语言状态统一由 i18n.ts 的 useLang 管理，此处仅做启动初始化。 */
import { create } from "zustand";
import { lsGet, lsSet } from "./storage";
import { initLanguage } from "./i18n";

export type ThemeMode = "light" | "dark" | "system";
export type { UiLang } from "./i18n";

interface PrefState {
  theme: ThemeMode;
  setTheme: (t: ThemeMode) => void;
  resolvedTheme: () => "light" | "dark";
}

function detectSystemDark(): boolean {
  try {
    return typeof window !== "undefined" && window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  } catch {
    return false;
  }
}

function applyTheme(t: ThemeMode): void {
  try {
    const dark = t === "dark" || (t === "system" && detectSystemDark());
    document.documentElement.classList.toggle("dark", dark);
    document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
    document.documentElement.style.colorScheme = dark ? "dark" : "light";
  } catch {
    /* ignore */
  }
}

const initialTheme: ThemeMode = (() => {
  const v = lsGet<ThemeMode>("pc.theme", "system");
  return v === "light" || v === "dark" || v === "system" ? v : "system";
})();

export const usePrefs = create<PrefState>((set, get) => ({
  theme: initialTheme,
  setTheme(t) {
    lsSet("pc.theme", t);
    applyTheme(t);
    set({ theme: t });
  },
  resolvedTheme() {
    const t = get().theme;
    return t === "dark" || (t === "system" && detectSystemDark()) ? "dark" : "light";
  },
}));

/** 启动时应用一次（由 main.tsx 调用） */
export function initTheme(): void {
  applyTheme(usePrefs.getState().theme);
  // 恢复上次选择的界面语言（English 时对已渲染页面做一次 DOM 翻译）
  try {
    initLanguage();
  } catch {
    /* ignore */
  }
  try {
    window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener?.("change", () => {
      if (usePrefs.getState().theme === "system") applyTheme("system");
    });
  } catch {
    /* ignore */
  }
}

/** 切换主题按钮用：light → dark → system 循环 */
export function nextTheme(t: ThemeMode): ThemeMode {
  return t === "light" ? "dark" : t === "dark" ? "system" : "light";
}
