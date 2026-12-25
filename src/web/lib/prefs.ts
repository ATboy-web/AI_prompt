/** 主题与语言偏好（localStorage 持久化；深色模式通过 html.dark 类 + dark.css 覆盖浅色工具类） */
import { create } from "zustand";
import { lsGet, lsSet } from "./storage";
import { useLang, initLanguage } from "./i18n";
import { applyUiLanguage } from "./domTranslate";

export type ThemeMode = "light" | "dark" | "system";
export type UiLang = "zh-CN" | "en";

interface PrefState {
  theme: ThemeMode;
  lang: UiLang;
  setTheme: (t: ThemeMode) => void;
  setLang: (l: UiLang) => void;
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
const initialLang: UiLang = (() => {
  const v = lsGet<UiLang>("pc.lang", "zh-CN");
  return v === "en" ? "en" : "zh-CN";
})();

export const usePrefs = create<PrefState>((set, get) => ({
  theme: initialTheme,
  lang: initialLang,
  setTheme(t) {
    lsSet("pc.theme", t);
    applyTheme(t);
    set({ theme: t });
  },
  setLang(l) {
    lsSet("pc.lang", l);
    try {
      document.documentElement.setAttribute("lang", l);
    } catch {
      /* ignore */
    }
    try {
      useLang.setState({ lang: l });
      applyUiLanguage(l);
    } catch {
      /* ignore */
    }
    set({ lang: l });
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
    document.documentElement.setAttribute("lang", usePrefs.getState().lang);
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
