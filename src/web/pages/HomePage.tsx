/** 首页：原始需求输入（F01）、联网搜索开关（F15）、示例、历史会话（F11）、参考资源导航（F14） */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { LlmConfig, SessionSummary, SearchConfig } from "../../shared/types";
import { EXAMPLE_REQUESTS, isMeaningfulText, LIMITS } from "../../shared/constants";
import { api, describeError } from "../lib/api";
import { DraftKeys, lsGet, lsRemove, lsSet } from "../lib/storage";
import { toast, useUiStore } from "../lib/uiStore";
import { Button, Banner, ConfirmDialog, inputCls, Spinner } from "../components/common";
import { AppLogo, HeaderPrefs } from "../App";
import { HelpButton } from "../components/help/HelpCenter";
import { useI18n } from "../lib/i18n";
import {
  IconSettings,
  IconSparkle,
  IconGlobe,
  IconTrash,
  IconSearch,
  IconEdit,
  IconChevronRight,
  IconBook,
  IconWand,
} from "../components/Icons";
import { ReferenceLinksPanel } from "../components/ReferenceLinks";
import { relativeTime, absoluteTime, trimPreview } from "../lib/utils";

export function HomePage() {
  const navigate = useNavigate();
  const { t, tr } = useI18n();
  const openSettings = useUiStore((s) => s.openSettings);
  const settingsOpen = useUiStore((s) => s.settingsOpen);
  const autoContinueHome = useUiStore((s) => s.autoContinueHome);
  const setAutoContinueHome = useUiStore((s) => s.setAutoContinueHome);
  const submitRef = useRef<(() => Promise<void>) | null>(null);
  const [rawInput, setRawInput] = useState<string>(() => lsGet<string>(DraftKeys.home, ""));
  const [submitting, setSubmitting] = useState(false);
  const [inputError, setInputError] = useState<string | null>(null);
  const [configs, setConfigs] = useState<LlmConfig[] | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [searchConfigs, setSearchConfigs] = useState<SearchConfig[] | null>(null);
  const [searchEnabled, setSearchEnabled] = useState(false);
  const [searchNotice, setSearchNotice] = useState<{ show: boolean; checked: boolean }>({ show: false, checked: false });

  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [listLoadingMore, setListLoadingMore] = useState(false);
  const [searchQ, setSearchQ] = useState("");
  const [includeApi, setIncludeApi] = useState(false);
  const [deletingTarget, setDeletingTarget] = useState<SessionSummary | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [deleteBusy, setDeleteBusy] = useState(false);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);

  const textMax = LIMITS.rawInputMax;

  // 草稿保存（F01-05）
  useEffect(() => {
    const t = setTimeout(() => {
      if (rawInput.trim()) lsSet(DraftKeys.home, rawInput);
      else lsRemove(DraftKeys.home);
    }, 200);
    return () => clearTimeout(t);
  }, [rawInput]);

  // 自动增高 3–10 行
  const autoGrow = useCallback(() => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    const line = 24;
    const min = line * 3 + 20;
    const max = line * 10 + 20;
    ta.style.height = `${Math.min(max, Math.max(min, ta.scrollHeight))}px`;
  }, []);
  useEffect(() => {
    autoGrow();
  }, [rawInput, autoGrow]);

  const loadConfigs = useCallback(async () => {
    setConfigError(null);
    try {
      const r = await api.getSettings();
      setConfigs(r.configs);
    } catch (e) {
      setConfigError(describeError(e).message);
      setConfigs([]);
    }
    try {
      const s = await api.getSearchSettings();
      setSearchConfigs(s.configs);
    } catch {
      setSearchConfigs([]);
    }
  }, []);
  useEffect(() => {
    void loadConfigs();
    const onFocus = () => void loadConfigs();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [loadConfigs]);

  const loadSessions = useCallback(
    async (opts: { q?: string; append?: boolean; cursor?: string | null; api?: boolean } = {}) => {
      const q = opts.q ?? searchQ;
      const useApi = opts.api ?? includeApi;
      if (opts.append) setListLoadingMore(true);
      else {
        setListLoading(true);
        setListError(null);
      }
      try {
        const r = await api.listSessions({
          q: q.trim() || undefined,
          cursor: opts.append ? (opts.cursor ?? undefined) : undefined,
          limit: 20,
          includeApi: useApi,
        });
        setSessions((prev) => (opts.append ? [...prev, ...r.items] : r.items));
        setCursor(r.nextCursor);
        setHasMore(r.hasMore);
      } catch (e) {
        if (opts.append) toast.error(describeError(e).message);
        else setListError(describeError(e).message);
      } finally {
        setListLoading(false);
        setListLoadingMore(false);
      }
    },
    [searchQ, includeApi],
  );

  // 搜索防抖 300ms + 筛选变化时重新加载
  useEffect(() => {
    const t = setTimeout(() => {
      void loadSessions();
    }, 300);
    return () => clearTimeout(t);
  }, [searchQ, includeApi, loadSessions]);

  // 滚动到底加载更多
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !hasMore) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && !listLoading && !listLoadingMore && cursor) {
          void loadSessions({ append: true, cursor });
        }
      },
      { rootMargin: "120px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, cursor, listLoading, listLoadingMore, loadSessions]);

  const activeSearch = useMemo(() => (searchConfigs ?? []).find((c) => c.isActive) ?? null, [searchConfigs]);
  const hasModel = !!configs && configs.length > 0;

  const submit = async () => {
    if (submitting) return;
    const text = rawInput.trim();
    if (!isMeaningfulText(text)) {
      setInputError("请先描述你的需求");
      taRef.current?.focus();
      return;
    }
    if (text.length > textMax) {
      setInputError(`原始需求最多 ${textMax} 字，更长的材料可放在追问的补充说明中`);
      return;
    }
    setInputError(null);
    // 默认内置离线引擎即可生成/修改/试跑；未配置 API 不再阻断（配置模型后可获得更高质量，按需前往设置）
    // 开启联网搜索但无搜索配置 → 引导（E13 不阻断）
    let doSearch = searchEnabled;
    if (doSearch && !activeSearch) {
      toast.warning("尚未配置搜索服务，已自动关闭本次联网搜索并继续");
      doSearch = false;
      setSearchEnabled(false);
    }
    if (doSearch && !lsGet(DraftKeys.searchNoticeSeen, false)) {
      setSearchNotice({ show: true, checked: false });
      return;
    }
    await doCreate(doSearch);
  };

  submitRef.current = submit;

  // 设置抽屉关闭后刷新模型/搜索配置（配置可能在设置中被修改）
  const prevSettingsOpenRef = useRef(settingsOpen);
  useEffect(() => {
    if (prevSettingsOpenRef.current && !settingsOpen) void loadConfigs();
    prevSettingsOpenRef.current = settingsOpen;
  }, [settingsOpen, loadConfigs]);

  // F01-03：未配置模型时弹出设置；保存模型后（设置抽屉自动关闭）刷新配置并自动继续提交
  const autoContinueInFlight = useRef(false);
  useEffect(() => {
    if (!autoContinueHome || settingsOpen || autoContinueInFlight.current) return;
    autoContinueInFlight.current = true;
    void (async () => {
      try {
        const r = await api.getSettings().catch(() => null);
        if (r && r.configs.length > 0) {
          setConfigs(r.configs);
          // 等待一帧让 submit 闭包拿到最新的 configs，再自动继续提交
          await new Promise((resolve) => setTimeout(resolve, 150));
          void submitRef.current?.();
        }
      } finally {
        setAutoContinueHome(false);
        autoContinueInFlight.current = false;
      }
    })();
  }, [autoContinueHome, settingsOpen, setAutoContinueHome]);

  const doCreate = async (doSearch: boolean) => {
    setSubmitting(true);
    try {
      const r = await api.createSession(rawInput.trim());
      lsRemove(DraftKeys.home);
      if (doSearch) {
        try {
          await api.setSessionSearch(r.session.id, true);
        } catch {
          /* ignore */
        }
      }
      navigate(`/s/${r.session.id}?autostart=1`);
    } catch (e) {
      const d = describeError(e);
      setInputError(d.message);
      toast.error(d.message);
    } finally {
      setSubmitting(false);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      void submit();
    }
  };

  const startRename = (s: SessionSummary) => {
    setRenamingId(s.id);
    setRenameValue(s.title);
  };
  const commitRename = async (s: SessionSummary) => {
    const title = renameValue.trim();
    setRenamingId(null);
    if (!title || title === s.title) return;
    if (title.length > LIMITS.titleMax) {
      toast.warning(`标题最多 ${LIMITS.titleMax} 个字符`);
      return;
    }
    try {
      await api.renameSession(s.id, title);
      setSessions((prev) => prev.map((x) => (x.id === s.id ? { ...x, title } : x)));
      toast.success("已重命名");
    } catch (e) {
      toast.error(describeError(e).message);
    }
  };
  const confirmDelete = async () => {
    if (!deletingTarget) return;
    setDeleteBusy(true);
    try {
      await api.deleteSession(deletingTarget.id);
      setSessions((prev) => prev.filter((x) => x.id !== deletingTarget.id));
      toast.success("会话已删除");
      setDeletingTarget(null);
    } catch (e) {
      toast.error(describeError(e).message);
    } finally {
      setDeleteBusy(false);
    }
  };

  const count = rawInput.length;
  const over = count > textMax;

  const statusStyle: Record<string, string> = {
    draft: "bg-slate-100 text-slate-600",
    analyzing: "bg-sky-50 text-sky-700",
    clarifying: "bg-amber-50 text-amber-700",
    ready: "bg-sky-50 text-sky-700",
    generating: "bg-sky-50 text-sky-700",
    reviewing: "bg-emerald-50 text-emerald-700",
    revising: "bg-sky-50 text-sky-700",
    error: "bg-red-50 text-red-700",
  };
  const statusLabel = (s: string) =>
    ({
      draft: "草稿",
      analyzing: "分析中",
      clarifying: "待回答",
      ready: "待生成",
      generating: "生成中",
      reviewing: "已完成",
      revising: "修改中",
      error: "异常",
    })[s] ?? s;

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="sticky top-0 z-20 border-b border-slate-200/80 bg-white/85 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-3 px-4">
          <AppLogo />
          <div className="flex items-center gap-1.5">
            <Button variant="ghost" size="sm" icon={<IconBook size={15} />} onClick={() => navigate("/library")}>
              提示词库
            </Button>
            <Button variant="ghost" size="sm" icon={<IconWand size={15} />} onClick={() => navigate("/skills")}>
              Skill 工坊
            </Button>
            <Button variant="ghost" size="sm" icon={<IconSettings size={16} />} onClick={() => openSettings("models")}>
              模型设置
            </Button>
            <HelpButton />
            <HeaderPrefs />
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 pb-16 pt-8 sm:pt-12">
        {configs !== null && !hasModel && !configError && (
          <Banner
            tone="info"
            className="mb-5"
            action={
              <Button size="sm" onClick={() => openSettings("models")}>
                配置模型（可选）
              </Button>
            }
          >
            {tr("当前使用")}
            <strong>{tr("内置离线引擎")}</strong>
            {tr("，不配置任何 API 也可直接生成、修改、试跑与使用提示词库；配置大模型后可获得更优质的生成效果。")}
          </Banner>
        )}
        {configError && (
          <Banner
            tone="error"
            className="mb-5"
            action={
              <Button size="sm" onClick={() => void loadConfigs()}>
                重试
              </Button>
            }
          >
            无法读取本地服务配置：{configError}
          </Banner>
        )}

        <section className="mx-auto max-w-3xl text-center">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 sm:text-[32px]">
            {t("home.heroTitle", "告诉我你想让 AI 做什么")}
          </h1>
          <p className="mx-auto mt-2 max-w-xl text-sm leading-relaxed text-slate-500">
            {t(
              "home.heroSubtitle",
              "用一句话描述任务即可。信息不够时系统会先问几个带选项的小问题，再按固定 8 模块结构生成可直接复制使用的提示词；之后可以继续修改、对比版本、回退和试跑验证。",
            )}
          </p>
        </section>

        <section className="mx-auto mt-7 max-w-3xl rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
          <label htmlFor="raw-input" className="sr-only">
            原始需求
          </label>
          <textarea
            id="raw-input"
            ref={taRef}
            value={rawInput}
            onChange={(e) => {
              const v = e.target.value;
              if (v.length > textMax) {
                setRawInput(v.slice(0, textMax));
                setInputError(`原始需求最多 ${textMax} 字，更长的材料可放在追问的补充说明中`);
              } else {
                setRawInput(v);
                if (inputError) setInputError(null);
              }
            }}
            onKeyDown={onKeyDown}
            rows={3}
            placeholder="例如：帮我写个周报，我这周做了用户登录模块、修了 3 个 bug、开了两次评审会"
            className="min-h-[100px] w-full resize-none rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-3 text-[15px] leading-6 text-slate-900 placeholder:text-slate-400 focus:border-brand-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-brand-500/15"
            style={{ maxHeight: 280 }}
            aria-invalid={!!inputError}
            aria-describedby="raw-input-help"
          />
          <div id="raw-input-help" className="mt-1.5 flex items-center justify-between gap-2 text-xs">
            <span className={over ? "text-red-600" : "text-slate-400"}>
              {inputError ? <span className="text-red-600">{inputError}</span> : "Ctrl / Cmd + Enter 快速提交"}
            </span>
            <span className={over ? "font-medium text-red-600" : "text-slate-400"}>
              {count} / {textMax}
            </span>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <span className="text-xs text-slate-400">示例：</span>
            {EXAMPLE_REQUESTS.map((ex) => (
              <button
                key={ex.label}
                type="button"
                onClick={() => {
                  setRawInput(ex.text);
                  setInputError(null);
                  taRef.current?.focus();
                }}
                className="rounded-full border border-slate-200 bg-white px-3 py-1 text-xs text-slate-600 transition-colors hover:border-brand-300 hover:bg-brand-50 hover:text-brand-700"
                title={ex.text}
              >
                {ex.label}
              </button>
            ))}
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
            <div className="flex flex-wrap items-center gap-2">
              <div
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs ${searchEnabled && activeSearch ? "border-brand-200 bg-brand-50 text-brand-700" : "border-slate-200 bg-white text-slate-600"}`}
              >
                <IconGlobe size={14} />
                <span className="font-medium">联网搜索</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={searchEnabled}
                  aria-label="联网搜索开关"
                  onClick={() => {
                    if (searchEnabled) {
                      setSearchEnabled(false);
                      return;
                    }
                    if (!activeSearch) {
                      toast.warning("尚未配置搜索服务，请先到 设置 → 联网搜索 配置");
                      openSettings("search");
                      return;
                    }
                    setSearchEnabled(true);
                  }}
                  className={`relative inline-flex h-4.5 w-8 items-center rounded-full transition-colors ${searchEnabled ? "bg-brand-600" : "bg-slate-300"}`}
                  style={{ height: 18, width: 32 }}
                >
                  <span
                    className={`inline-block h-3 w-3 transform rounded-full bg-white shadow transition-transform ${searchEnabled ? "translate-x-[15px]" : "translate-x-[3px]"}`}
                  />
                </button>
                <span className={searchEnabled && activeSearch ? "text-brand-600" : "text-slate-400"}>
                  {searchEnabled ? (activeSearch ? activeSearch.name : "未配置") : "关"}
                </span>
                <button
                  type="button"
                  className="ml-0.5 underline decoration-dotted underline-offset-2 hover:text-brand-800"
                  onClick={() => openSettings("search")}
                  title="打开搜索设置"
                >
                  {activeSearch ? "切换/配置" : "去配置搜索"}
                </button>
              </div>
            </div>
            <Button
              variant="primary"
              size="lg"
              loading={submitting}
              icon={<IconSparkle size={16} />}
              onClick={() => void submit()}
              disabled={!rawInput.trim()}
            >
              开始生成提示词
            </Button>
          </div>
        </section>

        {/* 历史会话 */}
        <section className="mx-auto mt-10 max-w-3xl">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-[15px] font-semibold text-slate-900">历史会话</h2>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <IconSearch size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  className={`${inputCls} !h-8 !w-48 !py-1 !pl-8 text-xs`}
                  value={searchQ}
                  onChange={(e) => setSearchQ(e.target.value)}
                  placeholder="按标题/需求搜索"
                  aria-label="搜索历史会话"
                />
              </div>
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-slate-500">
                <input
                  type="checkbox"
                  className="h-3.5 w-3.5 rounded border-slate-300 text-brand-600"
                  checked={includeApi}
                  onChange={(e) => setIncludeApi(e.target.checked)}
                />
                显示 API 会话
              </label>
            </div>
          </div>

          {listError && (
            <Banner
              tone="error"
              className="mb-3"
              action={
                <Button size="sm" onClick={() => void loadSessions()}>
                  重试
                </Button>
              }
            >
              {listError}
            </Banner>
          )}

          {listLoading && sessions.length === 0 ? (
            <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-8 text-sm text-slate-500">
              <Spinner size={16} className="text-brand-600" /> 正在加载会话…
            </div>
          ) : sessions.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white px-4 py-10 text-center">
              <div className="mx-auto mb-2 flex h-10 w-10 items-center justify-center rounded-full bg-slate-100 text-slate-400">
                <IconSparkle size={20} />
              </div>
              <div className="text-sm font-medium text-slate-700">{searchQ.trim() ? "没有匹配的会话" : "还没有历史会话"}</div>
              <div className="mx-auto mt-1 max-w-sm text-xs leading-relaxed text-slate-500">
                {searchQ.trim()
                  ? "换个关键词试试"
                  : '在上面输入一句需求开始：例如"帮我写个周报"，生成结果会保存在本机并支持版本回退与试跑验证。'}
              </div>
            </div>
          ) : (
            <ul className="space-y-2">
              {sessions.map((s) => (
                <li key={s.id} className="group rounded-xl border border-slate-200 bg-white p-3 transition-colors hover:border-brand-200">
                  <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1">
                      {renamingId === s.id ? (
                        <input
                          autoFocus
                          className={`${inputCls} !py-1 text-sm`}
                          value={renameValue}
                          maxLength={LIMITS.titleMax}
                          onChange={(e) => setRenameValue(e.target.value)}
                          onBlur={() => void commitRename(s)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              void commitRename(s);
                            } else if (e.key === "Escape") {
                              setRenamingId(null);
                            }
                          }}
                          aria-label="重命名会话"
                        />
                      ) : (
                        <button
                          type="button"
                          className="block max-w-full truncate text-left text-sm font-medium text-slate-900 hover:text-brand-700"
                          onClick={() => navigate(`/s/${s.id}`)}
                          title={s.title}
                          data-no-i18n
                        >
                          {s.title || "未命名会话"}
                        </button>
                      )}
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${statusStyle[s.status] ?? "bg-slate-100 text-slate-600"}`}
                        >
                          {statusLabel(s.status)}
                        </span>
                        {s.currentVersionNo != null && (
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600">v{s.currentVersionNo}</span>
                        )}
                        {s.searchEnabled && <span className="rounded bg-sky-50 px-1.5 py-0.5 text-[11px] text-sky-700">联网</span>}
                        {s.origin === "api" && <span className="rounded bg-purple-50 px-1.5 py-0.5 text-[11px] text-purple-700">API</span>}
                        <span className="text-slate-400" title={absoluteTime(s.updatedAt)}>
                          {relativeTime(s.updatedAt)}更新
                        </span>
                      </div>
                      <div className="mt-1 truncate text-xs text-slate-500" data-no-i18n>
                        {trimPreview(s.rawInputPreview, 80)}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-0.5 opacity-80 group-hover:opacity-100">
                      <button
                        type="button"
                        className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                        onClick={() => startRename(s)}
                        title="重命名"
                        aria-label={`重命名 ${s.title}`}
                      >
                        <IconEdit size={14} />
                      </button>
                      <button
                        type="button"
                        className="rounded-md p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                        onClick={() => setDeletingTarget(s)}
                        title="删除"
                        aria-label={`删除 ${s.title}`}
                      >
                        <IconTrash size={14} />
                      </button>
                      <button
                        type="button"
                        className="rounded-md p-1.5 text-slate-400 hover:bg-brand-50 hover:text-brand-700"
                        onClick={() => navigate(`/s/${s.id}`)}
                        title="打开"
                        aria-label={`打开 ${s.title}`}
                      >
                        <IconChevronRight size={16} />
                      </button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {hasMore && (
            <div ref={sentinelRef} className="flex justify-center py-3">
              {listLoadingMore ? (
                <span className="inline-flex items-center gap-1.5 text-xs text-slate-400">
                  <Spinner size={13} /> 加载更多…
                </span>
              ) : (
                <button
                  type="button"
                  className="text-xs text-slate-400 underline hover:text-slate-600"
                  onClick={() => void loadSessions({ append: true, cursor })}
                >
                  加载更多
                </button>
              )}
            </div>
          )}
        </section>

        <section className="mx-auto mt-8 max-w-3xl">
          <ReferenceLinksPanel />
        </section>
      </main>

      {searchNotice.show && (
        <ConfirmDialog
          open={searchNotice.show}
          title="开启联网搜索说明"
          message={
            <div className="space-y-2">
              <p>
                开启后，系统会调用模型规划查询词，并把<strong>查询词与必要上下文</strong>发送给你配置的搜索服务（
                {activeSearch?.name ?? "搜索服务"}）。
              </p>
              <p className="text-xs text-slate-500">
                搜索结果只作为"外部资料"参考注入提示词，不会改变固定结构；失败或为空不会阻断生成。费用由你与搜索服务商结算。
              </p>
              <label className="mt-2 flex cursor-pointer items-start gap-2 text-sm text-slate-700">
                <input
                  type="checkbox"
                  className="mt-1 h-4 w-4 rounded border-slate-300 text-brand-600"
                  checked={searchNotice.checked}
                  onChange={(e) => setSearchNotice({ show: true, checked: e.target.checked })}
                />
                <span>知道了，不再提示这个说明</span>
              </label>
            </div>
          }
          confirmText="同意并开始"
          onCancel={() => setSearchNotice({ show: false, checked: false })}
          onConfirm={() => {
            if (searchNotice.checked) lsSet(DraftKeys.searchNoticeSeen, true);
            setSearchNotice({ show: false, checked: false });
            void doCreate(true);
          }}
        />
      )}

      <ConfirmDialog
        open={!!deletingTarget}
        title="删除会话"
        message={
          <div>
            删除后该会话的所有版本、需求简报、搜索记录和试跑历史将<strong className="text-red-600">无法恢复</strong>。
            <div className="mt-2 rounded-lg bg-slate-50 px-2.5 py-2 text-xs text-slate-600">「{deletingTarget?.title}」</div>
          </div>
        }
        confirmText={deleteBusy ? "删除中…" : "确认删除"}
        danger
        onCancel={() => setDeletingTarget(null)}
        onConfirm={() => void confirmDelete()}
      />
    </div>
  );
}
