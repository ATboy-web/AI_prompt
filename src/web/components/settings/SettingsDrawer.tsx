/** 全局设置抽屉：模型 / 搜索 / 用量 / 对外 API / 资源与关于 */
import React, { useState } from "react";
import { useUiStore } from "../../lib/uiStore";
import { Button } from "../common";
import { IconX, IconModel, IconGlobe, IconList, IconKey, IconBook, IconShield } from "../Icons";
import { ModelSection } from "./ModelSection";
import { SearchSection } from "./SearchSection";
import { UsageSection } from "./UsageSection";
import { ExternalApiSection } from "./ExternalApiSection";
import { AboutSection } from "./AboutSection";
import { MaintenanceSection } from "./MaintenanceSection";
import { usePrefs, type ThemeMode } from "../../lib/prefs";
import { useI18n, type UiLang } from "../../lib/i18n";

const TABS = [
  { id: "models", key: "settings.tab.models", fallback: "模型", icon: <IconModel size={17} /> },
  { id: "search", key: "settings.tab.search", fallback: "联网搜索", icon: <IconGlobe size={17} /> },
  { id: "usage", key: "settings.tab.usage", fallback: "用量", icon: <IconList size={17} /> },
  { id: "external", key: "settings.tab.external", fallback: "对外 API", icon: <IconKey size={17} /> },
  { id: "maintenance", key: "settings.tab.maintenance", fallback: "数据与维护", icon: <IconShield size={17} /> },
  { id: "about", key: "settings.tab.about", fallback: "资源与关于", icon: <IconBook size={17} /> },
];

export function SettingsDrawer() {
  const tab = useUiStore((s) => (s.settingsTab === "maintenance" ? "maintenance" : s.settingsTab));
  const [localTab, setLocalTab] = useState<string>("models");
  const activeTab = TABS.some((t) => t.id === tab) ? tab : localTab;
  const close = useUiStore((s) => s.closeSettings);
  const openSettings = useUiStore((s) => s.openSettings);
  const [narrow] = useState(() => typeof window !== "undefined" && window.innerWidth < 900);
  const theme = usePrefs((st) => st.theme);
  const setTheme = usePrefs((st) => st.setTheme);
  const lang = usePrefs((st) => st.lang);
  const setLang = usePrefs((st) => st.setLang);
  const i18n = useI18n();
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);

  return (
    <div className="fixed inset-0 z-40 flex justify-end" role="dialog" aria-modal="true" aria-label="设置">
      <div className="absolute inset-0 bg-slate-900/40 backdrop-blur-[1px]" onClick={close} aria-hidden="true" />
      <aside className="relative z-10 flex h-full w-full max-w-full flex-col bg-white shadow-2xl sm:w-[900px] sm:max-w-[92vw] animate-slide-up">
        <header className="flex items-center justify-between border-b border-slate-200 px-4 py-3 sm:px-6">
          <h2 className="text-base font-semibold text-slate-900">{i18n.t("settings.title", "设置")}</h2>
          <Button variant="ghost" size="sm" icon={<IconX size={17} />} onClick={close} aria-label="关闭设置">
            {i18n.t("settings.close", "关闭")}
          </Button>
        </header>
        <div className={`flex min-h-0 flex-1 ${narrow ? "flex-col" : "flex-row"}`}>
          <nav
            className={`flex shrink-0 gap-1 border-slate-200 bg-slate-50/70 p-2 ${narrow ? "flex-row overflow-x-auto border-b" : "w-44 flex-col border-r"}`}
            aria-label="设置分区"
          >
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setLocalTab(t.id);
                  openSettings(t.id);
                }}
                className={`flex items-center gap-2 whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium transition-colors ${activeTab === t.id ? "bg-white text-brand-700 shadow-sm ring-1 ring-slate-200" : "text-slate-600 hover:bg-white/70"}`}
                aria-current={activeTab === t.id ? "page" : undefined}
              >
                {t.icon}
                {i18n.t(t.key, t.fallback)}
              </button>
            ))}
          </nav>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6 sm:py-5">
            {/* 外观与语言（全局快捷，不占分区） */}
            <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600">
              <span className="font-medium text-slate-700">{i18n.t("appearance.title")}：</span>
              <span>{i18n.t("appearance.theme")}</span>
              <div
                className="inline-flex overflow-hidden rounded-lg border border-slate-300"
                role="group"
                aria-label={i18n.t("appearance.theme")}
              >
                {(
                  [
                    ["light", i18n.t("appearance.theme.light")],
                    ["dark", i18n.t("appearance.theme.dark")],
                    ["system", i18n.t("appearance.theme.system")],
                  ] as Array<[ThemeMode, string]>
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    data-no-i18n
                    onClick={() => setTheme(id)}
                    className={`px-2.5 py-1 text-[11px] ${theme === id ? "bg-brand-600 text-white" : "bg-white text-slate-600 hover:bg-slate-50"}`}
                    aria-pressed={theme === id}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <span className="ml-1">{i18n.t("appearance.lang")}</span>
              <div
                className="inline-flex overflow-hidden rounded-lg border border-slate-300"
                role="group"
                aria-label={i18n.t("appearance.lang")}
              >
                {(
                  [
                    ["zh-CN", "中文"],
                    ["en", "English"],
                  ] as Array<[UiLang, string]>
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    data-no-i18n
                    onClick={() => setLang(id)}
                    className={`px-2.5 py-1 text-[11px] ${lang === id ? "bg-brand-600 text-white" : "bg-white text-slate-600 hover:bg-slate-50"}`}
                    aria-pressed={lang === id}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <span className="w-full text-[11px] text-slate-400 sm:w-auto">{i18n.t("appearance.lang.note")}</span>
            </div>
            {activeTab === "models" && <ModelSection />}
            {activeTab === "search" && <SearchSection />}
            {activeTab === "usage" && <UsageSection />}
            {activeTab === "external" && <ExternalApiSection />}
            {activeTab === "maintenance" && <MaintenanceSection />}
            {activeTab === "about" && <AboutSection />}
          </div>
        </div>
      </aside>
    </div>
  );
}
