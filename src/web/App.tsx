/** 根组件：路由、ErrorBoundary、全局 Toast 与设置抽屉 */
import React, { Component, Suspense, lazy, useEffect, useState } from "react";
import { Routes, Route, Navigate, useNavigate } from "react-router-dom";
import { Toaster, Button, Spinner } from "./components/common";
import { SettingsDrawer } from "./components/settings/SettingsDrawer";
import { HelpCenter } from "./components/help/HelpCenter";
import { AutoTourOnce, GuidedTour } from "./components/help/GuidedTour";
import { HomePage } from "./pages/HomePage";
import { IconAlert, IconSparkle, IconGlobe } from "./components/Icons";
import { usePrefs, nextTheme } from "./lib/prefs";
import { useI18n, useLang } from "./lib/i18n";
import { useUiStore } from "./lib/uiStore";

// 非首页路由按需加载，减小首屏主包体积（首页保持同步加载）
const SessionPage = lazy(() => import("./pages/SessionPage").then((m) => ({ default: m.SessionPage })));
const LibraryPage = lazy(() => import("./pages/LibraryPage").then((m) => ({ default: m.LibraryPage })));
const SkillWorkshopPage = lazy(() => import("./pages/SkillWorkshopPage").then((m) => ({ default: m.SkillWorkshopPage })));

function RouteFallback() {
  return (
    <div
      className="flex min-h-screen items-center justify-center gap-2 bg-slate-50 text-sm text-slate-500"
      role="status"
      aria-live="polite"
    >
      <Spinner size={18} className="text-brand-600" /> 加载中…
    </div>
  );
}

class ErrorBoundary extends Component<{ children: React.ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (this.state.error) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm">
            <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-red-50 text-red-600">
              <IconAlert size={22} />
            </div>
            <h1 className="text-lg font-semibold text-slate-900">页面出错，刷新重试</h1>
            <p className="mt-2 break-words text-sm text-slate-500">{this.state.error.message}</p>
            <div className="mt-5 flex justify-center gap-2">
              <Button variant="primary" onClick={() => window.location.reload()}>
                刷新页面
              </Button>
              <Button
                onClick={() => {
                  window.location.hash = "#/";
                  window.location.reload();
                }}
              >
                回到首页
              </Button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function AppShell() {
  const settingsOpen = useUiStore((s) => s.settingsOpen);
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900" data-ui-lang={useLang((s) => s.lang)}>
      <Suspense fallback={<RouteFallback />}>
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/s/:sessionId" element={<SessionPage />} />
          <Route path="/s/:sessionId/compare" element={<SessionPage forceCompare />} />
          <Route path="/s/:sessionId/runs" element={<SessionPage forceRunPanel />} />
          <Route path="/library" element={<LibraryPage />} />
          <Route path="/skills" element={<SkillWorkshopPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
      {settingsOpen && <SettingsDrawer />}
      <HelpCenter />
      <GuidedTour />
      <AutoTourOnce />
      <Toaster />
    </div>
  );
}

export default function App() {
  const [booted, setBooted] = useState(false);
  useEffect(() => {
    // 请求一次健康检查，失败不阻塞（离线/服务刚启动）
    setBooted(true);
  }, []);
  if (!booted) return null;
  return (
    <ErrorBoundary>
      <AppShell />
    </ErrorBoundary>
  );
}

export function AppLogo({ compact = false }: { compact?: boolean }) {
  const nav = useNavigate();
  return (
    <button
      type="button"
      onClick={() => nav("/")}
      className="flex items-center gap-2 rounded-lg px-1 py-1 text-left hover:opacity-85"
      aria-label="回到首页"
    >
      <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-600 text-white shadow-sm">
        <IconSparkle size={18} />
      </span>
      {!compact && (
        <span className="leading-tight">
          <span className="block text-[15px] font-semibold text-slate-900">提示词工坊</span>
          <span className="block text-[10px] font-medium tracking-wide text-slate-400">PROMPTCRAFT</span>
        </span>
      )}
    </button>
  );
}

/** 顶部栏用：主题切换 + 语言切换（两个小图标按钮） */
export function HeaderPrefs() {
  const theme = usePrefs((s) => s.theme);
  const setTheme = usePrefs((s) => s.setTheme);
  const { lang, setLang, t, tr } = useI18n();
  const resolved = usePrefs((s) => s.resolvedTheme)();
  const themeLabel = theme === "light" ? "浅色" : theme === "dark" ? "深色" : "跟随系统";
  return (
    <span className="inline-flex items-center gap-1">
      <button
        type="button"
        onClick={() => setTheme(nextTheme(theme))}
        className="rounded-lg px-2 py-1 text-xs text-slate-500 hover:bg-slate-100 hover:text-slate-800"
        title={tr(`${t("theme.toggle")}（${themeLabel} → 点击切换）`)}
        aria-label={t("theme.toggle")}
      >
        {tr(resolved === "dark" ? "深色" : "浅色")}
        {theme === "system" ? tr(" · 自动") : ""}
      </button>
      <button
        type="button"
        data-no-i18n
        onClick={() => setLang(lang === "en" ? "zh-CN" : "en")}
        className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-slate-500 hover:bg-slate-100 hover:text-slate-800"
        title={tr(lang === "en" ? "切换到中文界面" : "Switch to English UI")}
        aria-label={t("appearance.lang")}
      >
        <IconGlobe size={12} /> {lang === "en" ? "EN" : "中文"}
      </button>
    </span>
  );
}
