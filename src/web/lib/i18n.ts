/** 轻量界面语言（默认 zh-CN，可切换到 English）：切换时通过运行时 DOM 翻译整页，不触发 React 整树重渲染（避免卡顿） */
import { create } from "zustand";
import { lsGet, lsSet } from "./storage";
import { applyUiLanguage, translateText, trText } from "./domTranslate";

export type UiLang = "zh-CN" | "en";

const DICT: Record<string, { "zh-CN": string; en: string }> = {
  "app.tagline": { "zh-CN": "本地优先的 AI 提示词工作台", en: "Local-first AI prompt workbench" },
  "nav.library": { "zh-CN": "提示词库", en: "Prompt Library" },
  "nav.skills": { "zh-CN": "Skill 工坊", en: "Skill Workshop" },
  "nav.settings": { "zh-CN": "模型设置", en: "Model Settings" },
  "nav.home": { "zh-CN": "首页", en: "Home" },
  "nav.backHome": { "zh-CN": "返回首页", en: "Back to Home" },
  "nav.help": { "zh-CN": "使用帮助", en: "Help" },
  "settings.title": { "zh-CN": "设置", en: "Settings" },
  "settings.close": { "zh-CN": "关闭", en: "Close" },
  "settings.tab.models": { "zh-CN": "模型", en: "Models" },
  "settings.tab.search": { "zh-CN": "联网搜索", en: "Web Search" },
  "settings.tab.usage": { "zh-CN": "用量", en: "Usage" },
  "settings.tab.external": { "zh-CN": "对外 API", en: "External API" },
  "settings.tab.maintenance": { "zh-CN": "数据与维护", en: "Data & Maintenance" },
  "settings.tab.about": { "zh-CN": "资源与关于", en: "About & Resources" },
  "appearance.title": { "zh-CN": "外观与语言", en: "Appearance & Language" },
  "appearance.theme": { "zh-CN": "主题", en: "Theme" },
  "appearance.theme.light": { "zh-CN": "浅色", en: "Light" },
  "appearance.theme.dark": { "zh-CN": "深色", en: "Dark" },
  "appearance.theme.system": { "zh-CN": "跟随系统", en: "System" },
  "appearance.lang": { "zh-CN": "界面语言", en: "Language" },
  "appearance.lang.note": {
    "zh-CN": "切换到 English 时整页即时翻译，无需刷新；用户内容（需求、提示词正文、回答、代码）保持原文。",
    en: "Switching to English translates the whole page instantly without reloading; your own content (requirements, prompt text, answers, code) is kept as-is.",
  },
  "home.heroTitle": { "zh-CN": "告诉我你想让 AI 做什么", en: "Tell me what you want AI to do" },
  "home.heroSubtitle": {
    "zh-CN":
      "用一句话描述任务即可。信息不够时系统会先问几个带选项的小问题，再按固定 8 模块结构生成可直接复制使用的提示词；之后可以继续修改、对比版本、回退和试跑验证。",
    en: "Describe your task in one sentence. When details are missing, the app asks a few quick multiple-choice questions, then generates a copy-ready prompt in a fixed 8-module structure. You can revise, compare versions, restore, and test-run it later.",
  },
  "common.close": { "zh-CN": "关闭", en: "Close" },
  "common.cancel": { "zh-CN": "取消", en: "Cancel" },
  "common.save": { "zh-CN": "保存", en: "Save" },
  "common.delete": { "zh-CN": "删除", en: "Delete" },
  "common.refresh": { "zh-CN": "刷新", en: "Refresh" },
  "common.edit": { "zh-CN": "编辑", en: "Edit" },
  "common.copy": { "zh-CN": "复制", en: "Copy" },
  "library.title": { "zh-CN": "提示词库", en: "Prompt Library" },
  "library.searchPlaceholder": { "zh-CN": "搜索标题、摘要、正文或标签…", en: "Search title, summary, content or tags…" },
  "library.import": { "zh-CN": "导入", en: "Import" },
  "library.export": { "zh-CN": "导出 JSON 备份", en: "Export JSON Backup" },
  "skills.title": { "zh-CN": "Skill 工坊", en: "Skill Workshop" },
  "theme.toggle": { "zh-CN": "切换主题", en: "Toggle theme" },
};

export function translate(lang: UiLang, key: string, fallback?: string): string {
  const e = DICT[key];
  if (!e) {
    if (lang === "en" && fallback) return translateText(fallback);
    return fallback ?? key;
  }
  return lang === "en" ? e.en : e["zh-CN"];
}

interface LangState {
  lang: UiLang;
  setLang: (l: UiLang) => void;
}

const initialLang: UiLang = (() => {
  const v = lsGet<UiLang>("pc.lang", "zh-CN");
  return v === "en" ? "en" : "zh-CN";
})();

/** 唯一语言状态源：localStorage "pc.lang" + DOM 翻译引擎 + html lang 三处同步 */
export const useLang = create<LangState>((set) => ({
  lang: initialLang,
  setLang(l) {
    if (l !== "en" && l !== "zh-CN") l = "zh-CN";
    lsSet("pc.lang", l);
    // 通过运行时 DOM 翻译整页（低开销、无重渲染），而不是让所有组件重新渲染
    applyUiLanguage(l);
    try {
      document.documentElement.setAttribute("lang", l);
    } catch {
      /* ignore */
    }
    set({ lang: l });
  },
}));

export function t(lang: UiLang, key: string, fallback?: string): string {
  return translate(lang, key, fallback);
}

/** 组件内快捷 hook：返回当前语言与 t 函数；toast/动态文案可用 tr() 单独翻译 */
export function useI18n(): {
  lang: UiLang;
  t: (key: string, fallback?: string) => string;
  tr: (text: string) => string;
  setLang: (l: UiLang) => void;
} {
  const lang = useLang((s) => s.lang);
  const setLang = useLang((s) => s.setLang);
  return {
    lang,
    setLang,
    t: (key: string, fallback?: string) => translate(lang, key, fallback),
    tr: (text: string) => trText(text, lang),
  };
}

/** 非组件环境（toast 等）按当前语言翻译动态文本 */
export function currentLang(): UiLang {
  try {
    return useLang.getState().lang;
  } catch {
    return "zh-CN";
  }
}

export function trNow(text: string): string {
  return trText(text, currentLang());
}

/** 启动时应用已保存的语言（由 prefs.ts 的 initTheme 调用） */
export function initLanguage(): void {
  const l = useLang.getState().lang;
  try {
    document.documentElement.setAttribute("lang", l);
  } catch {
    /* ignore */
  }
  if (l === "en") applyUiLanguage("en");
}
