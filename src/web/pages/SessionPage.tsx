/** 会话页容器：按 session.status 分发视图；负责加载现场、分析、提交回答、SSE 生成、刷新/轮询、草稿恢复 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import type { Analysis, SessionDetail } from "../../shared/types";
import { isMeaningfulText, LIMITS } from "../../shared/constants";
import { api, describeError, openSse } from "../lib/api";
import { toast, useUiStore } from "../lib/uiStore";
import { Banner, Button, Spinner, inputCls } from "../components/common";
import { AppLogo } from "../App";
import { HelpButton } from "../components/help/HelpCenter";
import { IconSettings, IconAlert, IconGlobe } from "../components/Icons";
import { AnalyzingView } from "../components/session/AnalyzingView";
import { ClarifyView } from "../components/session/ClarifyView";
import { ReadyView } from "../components/session/ReadyView";
import { GeneratingView, type SearchStep } from "../components/session/GeneratingView";
import { ReviewView } from "../components/session/ReviewView";
import { clearClarifyDraft } from "../lib/storage";

type Phase = "loading" | "error" | "ready";

export function SessionPage({ forceCompare, forceRunPanel }: { forceCompare?: boolean; forceRunPanel?: boolean } = {}) {
  const { sessionId = "" } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const openSettings = useUiStore((s) => s.openSettings);

  const [phase, setPhase] = useState<Phase>("loading");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [detail, setDetail] = useState<SessionDetail | null>(null);

  // 原始需求编辑（修改原始需求 / 分析中返回）
  const [editingRaw, setEditingRaw] = useState<string | null>(null);
  const [rawError, setRawError] = useState<string | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);
  const analyzeAbortRef = useRef<{ abort: () => void } | null>(null);

  // 回答提交
  const [answersBusy, setAnswersBusy] = useState(false);
  const [answersError, setAnswersError] = useState<string | null>(null);

  // 生成流
  const [generating, setGenerating] = useState(false);
  const [streamText, setStreamText] = useState("");
  const [streamStatus, setStreamStatus] = useState<"connecting" | "streaming" | "stopping" | "error">("connecting");
  const [streamSearch, setStreamSearch] = useState<SearchStep | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  const genAbortRef = useRef<{ abort: () => void } | null>(null);
  const genPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const streamTextRef = useRef("");
  const flushScheduled = useRef(false);
  const pendingText = useRef("");
  const streamStartRef = useRef<number | null>(null);
  const startedAutoRef = useRef(false);

  // 强制对比/试跑/版本列表视图参数
  const [focusRun, setFocusRun] = useState<{ versionId: string; nonce: number } | null>(null);

  const stopPolling = () => {
    if (genPollRef.current) {
      clearInterval(genPollRef.current);
      genPollRef.current = null;
    }
  };

  const reload = useCallback(
    async (silent = false) => {
      if (!sessionId) return;
      if (!silent) {
        // 静默刷新不重置 phase
      }
      try {
        const d = await api.getSession(sessionId);
        setDetail(d);
        setPhase("ready");
        setLoadError(null);
        return d;
      } catch (e) {
        const d = describeError(e);
        if (!silent) {
          setLoadError(d.message);
          setPhase("error");
        } else {
          toast.error(d.message);
        }
        return null;
      }
    },
    [sessionId],
  );

  // 首次加载 + sessionId 变化重置
  useEffect(() => {
    setPhase("loading");
    setDetail(null);
    setEditingRaw(null);
    setAnalyzeError(null);
    setGenerating(false);
    setStreamText("");
    setStreamSearch(null);
    startedAutoRef.current = false;
    void reload().then((d) => {
      if (!d) return;
      // 处理路由查询参数：版本列表/对比/试跑
      const view = searchParams.get("view");
      if (view) {
        if (view === "runs" && d.version) setFocusRun({ versionId: searchParams.get("versionId") || d.version.id, nonce: Date.now() });
        searchParams.delete("view");
        searchParams.delete("versionId");
        setSearchParams(searchParams, { replace: true });
      }
      // 自动分析（从首页带 autostart=1，且会话为 draft）
      if (searchParams.get("autostart") === "1" && d.session.status === "draft" && !startedAutoRef.current) {
        startedAutoRef.current = true;
        const sp = new URLSearchParams(searchParams);
        sp.delete("autostart");
        setSearchParams(sp, { replace: true });
        void doAnalyze(undefined, d.session.rawInput);
      }
    });
    return () => {
      stopPolling();
      try {
        analyzeAbortRef.current?.abort();
      } catch {}
      try {
        genAbortRef.current?.abort();
      } catch {}
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  // 若进入会话时服务端已是处理态（另一标签页操作中），轮询恢复（E12 / §9.3.11）：最多 20 次 × 1.5s
  useEffect(() => {
    if (!detail) return;
    const st = detail.session.status;
    if (["analyzing", "generating", "revising"].includes(st) && !generating && !analyzing) {
      // 不是本页发起的流：短暂轮询等状态稳定；若一直卡住，给用户提供"强制刷新"
      let n = 0;
      const t = setInterval(async () => {
        n++;
        const d = await reload(true);
        if (n >= 15 || !d || !["analyzing", "generating", "revising"].includes(d.session.status)) clearInterval(t);
      }, 1500);
      return () => clearInterval(t);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail?.session.status]);

  // ---------- 分析 ----------
  async function doAnalyze(rawInputArg?: string, currentRaw?: string) {
    const raw = (rawInputArg ?? currentRaw ?? detail?.session.rawInput ?? "").trim();
    if (!isMeaningfulText(raw)) {
      setRawError("请先描述你的需求");
      return;
    }
    if (raw.length > LIMITS.rawInputMax) {
      setRawError(`原始需求最多 ${LIMITS.rawInputMax} 字`);
      return;
    }
    setRawError(null);
    setAnalyzeError(null);
    setAnalyzing(true);
    // 乐观显示 AnalyzingView
    setDetail((prev) =>
      prev
        ? {
            ...prev,
            session: {
              ...prev.session,
              status: "analyzing",
              rawInput: raw,
            },
          }
        : prev,
    );
    let aborted = false;
    const ac = new AbortController();
    analyzeAbortRef.current = {
      abort: () => {
        aborted = true;
        ac.abort();
      },
    };
    try {
      const changed = raw !== detail?.session.rawInput;
      const r = await api.analyze(sessionId, { rawInput: raw, restart: changed }, undefined, ac.signal);
      setEditingRaw(null);
      const d = await reload(true);
      if (d) {
        // 分析完成：decision=generate 时自动生成（F02 / A-02）
        if (r.analysis.decision !== "ask" && r.session.status === "ready") {
          toast.info("信息已足够，直接开始生成（未追问）");
          startGenerate("initial");
        }
      } else {
        // 兜底
        setAnalyzeError("分析完成但刷新会话失败，请重试");
      }
    } catch (e) {
      if (aborted || (e instanceof DOMException && e.name === "AbortError")) {
        // 用户取消：回滚本地状态并刷新
        await reload(true);
        toast.info("已取消本次分析");
        return;
      }
      const d = describeError(e);
      if (d.action === "settings") {
        setAnalyzeError(null);
        await reload(true);
        toast.error(d.message, { actionLabel: "去设置", onAction: () => openSettings("models") });
      } else {
        setAnalyzeError(d.message);
        await reload(true);
      }
    } finally {
      setAnalyzing(false);
      analyzeAbortRef.current = null;
    }
  }

  // ---------- 提交回答 ----------
  const submitAnswers = async (payload: { round: number; answers: any[]; extraNote: string }) => {
    setAnswersError(null);
    setAnswersBusy(true);
    try {
      const r = await api.submitAnswers(sessionId, payload);
      if (r.decision === "ready" || r.session.status === "ready") {
        clearClarifyDraft(sessionId);
        await reload(true);
        // 自动生成（F03 流程 6）
        startGenerate("initial");
      } else if (r.decision === "ask") {
        clearClarifyDraft(sessionId);
        await reload(true);
        toast.info(`进入第 ${r.round} 轮追问（最多 ${LIMITS.maxClarifyRounds} 轮）`);
      } else {
        await reload(true);
      }
    } catch (e) {
      const d = describeError(e);
      if (d.code === "SESSION_STATE_CONFLICT" || d.code === "VERSION_CONFLICT") {
        setAnswersError("页面状态已变化（可能在其他标签页已提交），已为你刷新");
        await reload(true);
      } else {
        setAnswersError(d.message);
      }
    } finally {
      setAnswersBusy(false);
    }
  };

  // ---------- 生成（SSE） ----------
  const scheduleFlush = () => {
    if (flushScheduled.current) return;
    flushScheduled.current = true;
    requestAnimationFrame(() => {
      flushScheduled.current = false;
      const add = pendingText.current;
      pendingText.current = "";
      if (!add) return;
      streamTextRef.current += add;
      setStreamText(streamTextRef.current);
    });
  };

  const startGenerate = (
    mode: "initial" | "regenerate" = "initial",
    extra: { searchRetry?: boolean; reuseSearchRunId?: string; noSearch?: boolean } = {},
  ) => {
    if (generating) return;
    // 立即进入 generating 视觉态（提交即反馈）
    setGenerating(true);
    setStreamStatus("connecting");
    setStreamText("");
    streamTextRef.current = "";
    pendingText.current = "";
    setStreamSearch(null);
    setElapsedMs(0);
    streamStartRef.current = Date.now();
    setDetail((prev) => (prev ? { ...prev, session: { ...prev.session, status: "generating" } } : prev));

    let gotDone = false;
    let gotError: { code: string; message: string } | null = null;

    const conn = openSse(`/api/sessions/${sessionId}/generate`, { mode, ...extra }, (event, data) => {
      if (event === "meta") {
        setStreamStatus("streaming");
      } else if (event === "delta") {
        pendingText.current += String(data?.text ?? "");
        scheduleFlush();
        if (streamStatus === "connecting") setStreamStatus("streaming");
      } else if (event === "search_start") {
        const qs: string[] = Array.isArray(data?.queries) ? data.queries.map(String) : [];
        setStreamSearch({ queries: qs, provider: String(data?.provider ?? ""), done: 0, total: Math.max(1, qs.length), resultsCount: 0 });
      } else if (event === "search_progress") {
        setStreamSearch((cur) => ({
          queries: cur?.queries ?? [],
          provider: cur?.provider ?? "",
          done: Number(data?.done ?? 0),
          total: Number(data?.total ?? 1),
          resultsCount: Number(data?.resultsCount ?? 0),
        }));
      } else if (event === "search_done") {
        setStreamSearch((cur) => ({
          queries: Array.isArray(data?.queries) ? data.queries.map((q: any) => q.query ?? String(q)) : (cur?.queries ?? []),
          provider: cur?.provider ?? "",
          done: 1,
          total: 1,
          resultsCount: Number(data?.resultsCount ?? 0),
          status: String(data?.status ?? "done"),
          sourcesCount: Array.isArray(data?.sources) ? data.sources.length : 0,
        }));
      } else if (event === "warning") {
        /* 结构修复/剥离警告在 done.version.warnings 中体现 */
      } else if (event === "done") {
        gotDone = true;
        pendingText.current = "";
        void (async () => {
          await reload(true);
          setGenerating(false);
          setStreamText("");
          setStreamStatus("connecting");
          setStreamSearch(null);
          const v = data?.version;
          if (v) {
            const warnCount = Array.isArray(v.warnings) ? v.warnings.length : 0;
            if (mode === "regenerate") toast.success(`已重新生成 v${v.versionNo}${v.incomplete ? "（不完整）" : ""}`);
            else toast.success(`已生成提示词 v${v.versionNo}${warnCount > 0 ? `（有 ${warnCount} 条提示）` : ""}`);
          }
        })();
      } else if (event === "error") {
        const err = data?.error ?? {};
        gotError = { code: String(err.code ?? "INTERNAL"), message: String(err.message ?? "生成失败") };
        void (async () => {
          await reload(true);
          setGenerating(false);
          setStreamText("");
          setStreamSearch(null);
          handleGenError(gotError!, () => startGenerate(mode, extra));
        })();
      } else if (event === "aborted") {
        // 本地 abort（停止）
      }
    });
    genAbortRef.current = conn;
    void conn.done.then(() => {
      if (gotDone || gotError) return;
      // 连接关闭但未收到 done/error：主动拉取状态，可能后端已保存不完整版本（E5）
      void (async () => {
        await new Promise((r) => setTimeout(r, 350));
        const d = await reload(true);
        setGenerating(false);
        setStreamText("");
        setStreamSearch(null);
        if (d && d.session.status === "reviewing" && d.version) {
          toast.info("生成已停止，已保存已接收内容为不完整版本（可点击“补充”补全）");
        } else if (d && d.session.status === "ready") {
          toast.info("生成未开始即已停止，可重新点击开始生成");
        }
      })();
    });
    void extra;
  };

  const stopGenerate = () => {
    setStreamStatus("stopping");
    try {
      genAbortRef.current?.abort();
    } catch {
      /* ignore */
    }
  };

  const handleGenError = (err: { code: string; message: string }, retry: () => void) => {
    if (
      err.code === "LLM_NOT_CONFIGURED" ||
      err.code === "LLM_AUTH_FAILED" ||
      err.code === "LLM_FORBIDDEN" ||
      err.code === "LLM_MODEL_NOT_FOUND"
    ) {
      toast.error(err.message, { actionLabel: "去设置", onAction: () => openSettings("models") });
    } else if (err.code === "SESSION_STATE_CONFLICT") {
      toast.error("会话状态已变化，请刷新后重试", { actionLabel: "刷新", onAction: () => void reload(true) });
    } else if (err.code === "CONTENT_BLOCKED") {
      toast.error(err.message);
    } else {
      toast.error(err.message, { actionLabel: "重试", onAction: retry });
    }
  };

  // 生成计时
  useEffect(() => {
    if (!generating) return;
    const t = setInterval(() => {
      if (streamStartRef.current) setElapsedMs(Date.now() - streamStartRef.current);
    }, 200);
    return () => clearInterval(t);
  }, [generating]);

  // ---------- 页面渲染 ----------
  const loadHeader = (
    <header className="sticky top-0 z-20 border-b border-slate-200/80 bg-white/90 backdrop-blur">
      <div className="mx-auto flex h-14 max-w-[1400px] items-center justify-between gap-3 px-4">
        <div className="flex min-w-0 items-center gap-2">
          <AppLogo compact />
          <span className="truncate text-sm font-medium text-slate-600">{detail?.session.title ?? "会话"}</span>
        </div>
        <div className="flex items-center gap-1.5">
          <Button variant="ghost" size="sm" icon={<IconSettings size={16} />} onClick={() => openSettings("models")}>
            模型设置
          </Button>
          <HelpButton />
        </div>
      </div>
    </header>
  );

  if (phase === "loading") {
    return (
      <div className="min-h-screen bg-slate-50">
        {loadHeader}
        <div className="flex items-center justify-center gap-2 py-24 text-sm text-slate-500">
          <Spinner size={18} className="text-brand-600" /> 正在加载会话…
        </div>
      </div>
    );
  }

  if (phase === "error" || !detail) {
    return (
      <div className="min-h-screen bg-slate-50">
        {loadHeader}
        <div className="mx-auto max-w-md px-4 py-20">
          <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm">
            <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-red-50 text-red-600">
              <IconAlert size={22} />
            </div>
            <h1 className="text-lg font-semibold text-slate-900">无法加载会话</h1>
            <p className="mt-2 text-sm text-slate-500">{loadError ?? "内容不存在或已被删除"}</p>
            <div className="mt-5 flex justify-center gap-2">
              <Button
                variant="primary"
                onClick={() => {
                  setPhase("loading");
                  void reload();
                }}
              >
                重试
              </Button>
              <Button onClick={() => navigate("/")}>返回首页</Button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const session = detail.session;
  const status = session.status;

  // 原始需求编辑态（修改原始需求 / 分析中返回）
  const rawEditor = (
    <div className="mx-auto w-full max-w-2xl space-y-3">
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h1 className="text-base font-semibold text-slate-900">修改原始需求</h1>
        <p className="mt-0.5 text-xs leading-relaxed text-slate-500">
          重新提交后会重新分析并重置追问轮次；已有历史版本与记录会保留，不会删除。
          {detail.versions.length > 0 ? "（重新生成后才会产生新版本）" : ""}
        </p>
        <textarea
          className={`${inputCls} mt-3 min-h-[140px] resize-y text-sm leading-relaxed`}
          value={editingRaw ?? ""}
          maxLength={LIMITS.rawInputMax}
          onChange={(e) => {
            setEditingRaw(e.target.value.slice(0, LIMITS.rawInputMax));
            setRawError(null);
          }}
          placeholder="描述你想让 AI 做什么…"
          aria-label="原始需求"
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
              e.preventDefault();
              void doAnalyze(editingRaw ?? "");
            }
          }}
        />
        <div className="mt-1 flex items-center justify-between text-xs">
          <span className="text-red-600">{rawError}</span>
          <span className="text-slate-400">
            {(editingRaw ?? "").length} / {LIMITS.rawInputMax}
          </span>
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <Button
            variant="ghost"
            onClick={() => {
              setEditingRaw(null);
              setRawError(null);
            }}
          >
            取消
          </Button>
          <Button variant="primary" onClick={() => void doAnalyze(editingRaw ?? "")} disabled={analyzing || !(editingRaw ?? "").trim()}>
            重新分析
          </Button>
        </div>
      </div>
    </div>
  );

  const inner = (() => {
    // 原始需求编辑中（仅非处理态允许）
    if (editingRaw !== null && status !== "generating" && !generating) {
      return rawEditor;
    }

    // 正在分析 或 本地分析中
    if (status === "analyzing" || analyzing) {
      return (
        <AnalyzingView
          session={session}
          onCancel={() => {
            try {
              analyzeAbortRef.current?.abort();
            } catch {}
            setAnalyzing(false);
            setEditingRaw(session.rawInput);
            void reload(true);
          }}
        />
      );
    }

    // 生成中（服务端或本地流）
    if (status === "generating" || generating) {
      return (
        <GeneratingView
          streamText={streamText}
          streamStatus={streamStatus}
          search={streamSearch}
          elapsedMs={elapsedMs}
          onStop={stopGenerate}
          title={session.title}
        />
      );
    }

    // 待回答（追问）
    if (status === "clarifying") {
      const analysis: Analysis | null = detail.currentAnalysis;
      if (analysis && analysis.decision === "ask" && analysis.questions.length > 0) {
        return (
          <div className="space-y-3">
            {session.clarifyRound >= LIMITS.maxClarifyRounds && (
              <div className="mx-auto w-full max-w-3xl">
                <Banner tone="info">这是最后一轮确认：提交或全部跳过后将直接合成为需求简报并开始生成，不再追问。</Banner>
              </div>
            )}
            <ClarifyView
              session={session}
              analysis={analysis}
              submitting={answersBusy}
              error={answersError}
              onModifyRaw={() => {
                if (!answersBusy) setEditingRaw(session.rawInput);
              }}
              onOpenSearchSettings={() => openSettings("search")}
              onSubmit={(payload) => void submitAnswers(payload)}
            />
          </div>
        );
      }
      // 极端兜底：clarifying 但没有问题 → 尝试按当前状态处理
      return (
        <div className="mx-auto w-full max-w-xl rounded-2xl border border-slate-200 bg-white p-6 text-center">
          <div className="text-sm text-slate-600">当前没有待回答的问题。</div>
          <div className="mt-4 flex justify-center gap-2">
            <Button variant="primary" onClick={() => void reload()}>
              刷新状态
            </Button>
            <Button onClick={() => setEditingRaw(session.rawInput)}>修改原始需求</Button>
          </div>
        </div>
      );
    }

    // 待生成
    if (status === "ready") {
      return (
        <>
          <ReadyView
            session={session}
            brief={detail.brief}
            onGenerate={() => startGenerate("initial")}
            onModifyRaw={() => setEditingRaw(session.rawInput)}
            onToggleSearch={(enabled) => void toggleSearch(enabled)}
            onOpenSearchSettings={() => openSettings("search")}
          />
          {session.analysisRound === 0 &&
            detail.brief &&
            detail.brief.assumptions.length === 0 &&
            detail.versions.length === 0 &&
            detail.currentAnalysis?.engine === "llm" &&
            detail.currentAnalysis?.decision === "generate" && (
              <p className="mt-3 text-center text-xs text-slate-400">信息已足够，直接生成（未追问）</p>
            )}
        </>
      );
    }

    // 出错态（error）
    if (status === "error") {
      return (
        <div className="mx-auto w-full max-w-xl rounded-2xl border border-red-200 bg-white p-6 text-center">
          <div className="mx-auto mb-2 flex h-10 w-10 items-center justify-center rounded-full bg-red-50 text-red-600">
            <IconAlert size={20} />
          </div>
          <div className="text-base font-semibold text-slate-900">会话出现异常</div>
          <div className="mt-1 text-sm text-slate-500">错误码：{session.errorCode || "未知"}。已保留历史数据，可刷新重试。</div>
          <div className="mt-4 flex justify-center gap-2">
            <Button variant="primary" onClick={() => void reload()}>
              刷新恢复
            </Button>
            <Button onClick={() => void doAnalyze(session.rawInput)}>重新分析</Button>
            <Button onClick={() => navigate("/")}>返回首页</Button>
          </div>
        </div>
      );
    }

    // 初次草稿（draft）：直接显示编辑框（用户从历史点开未开始的草稿）
    if (status === "draft") {
      return (
        <div className="mx-auto w-full max-w-2xl space-y-3">
          {analyzeError && <Banner tone="error">{analyzeError}</Banner>}
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <h1 className="text-base font-semibold text-slate-900">开始分析你的需求</h1>
            <p className="mt-0.5 text-xs text-slate-500">这个会话还没有开始分析。确认原始需求后点击“开始分析”。</p>
            <textarea
              className={`${inputCls} mt-3 min-h-[140px] resize-y text-sm leading-relaxed`}
              value={editingRaw ?? session.rawInput}
              maxLength={LIMITS.rawInputMax}
              onChange={(e) => {
                setEditingRaw(e.target.value.slice(0, LIMITS.rawInputMax));
                setRawError(null);
              }}
              placeholder="描述你想让 AI 做什么…"
              aria-label="原始需求"
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                  e.preventDefault();
                  void doAnalyze((editingRaw ?? session.rawInput) || "");
                }
              }}
            />
            <div className="mt-1 flex items-center justify-between text-xs">
              <span className="text-red-600">{rawError}</span>
              <span className="text-slate-400">
                {(editingRaw ?? session.rawInput).length} / {LIMITS.rawInputMax}
              </span>
            </div>
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
              <Button variant="ghost" onClick={() => navigate("/")}>
                返回首页
              </Button>
              <div className="flex items-center gap-2">
                <Button
                  onClick={() => void toggleSearch(!session.searchEnabled)}
                  icon={<IconGlobe size={14} />}
                  variant={session.searchEnabled ? "primary" : "secondary"}
                >
                  联网搜索：{session.searchEnabled ? "开" : "关"}
                </Button>
                <Button
                  variant="primary"
                  loading={analyzing}
                  onClick={() => void doAnalyze(((editingRaw ?? session.rawInput) || "").trim())}
                >
                  开始分析
                </Button>
              </div>
            </div>
          </div>
        </div>
      );
    }

    // reviewing / revising（前端发起修改时状态仍为 reviewing；若处于服务端 revising 则显示轮询处理中）
    if (status === "reviewing" || status === "revising") {
      if (status === "revising" && !generating) {
        return (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 py-20 text-sm text-slate-500">
            <Spinner size={20} className="text-brand-600" />
            <div>正在按你的要求修改…（如在其他页面发起，将自动刷新）</div>
            <Button size="sm" onClick={() => void reload()}>
              立即刷新
            </Button>
          </div>
        );
      }
      return (
        <ReviewView
          detail={detail}
          onReload={async (silent) => {
            await reload(silent);
          }}
          onStartGenerate={(opts) => startGenerate("regenerate", opts)}
          generating={generating}
          streamText={streamText}
          streamSearch={streamSearch}
          onStopGenerate={stopGenerate}
          onBackHome={() => navigate("/")}
          focusRun={focusRun}
          forceOpenRunPanel={forceRunPanel || forceCompare}
        />
      );
    }

    return null;
  })();

  async function toggleSearch(enabled: boolean) {
    try {
      const r = await api.setSessionSearch(sessionId, enabled);
      if (enabled && r.warning) {
        toast.warning(r.warning.message, { actionLabel: "去配置搜索", onAction: () => openSettings("search") });
      } else {
        toast.success(enabled ? "已开启联网搜索" : "已关闭联网搜索");
      }
      await reload(true);
    } catch (e) {
      toast.error(describeError(e).message);
    }
  }

  const isReviewLike = status === "reviewing" || status === "revising";
  return (
    <div className={`flex min-h-screen flex-col bg-slate-50 ${isReviewLike ? "" : "pb-10"}`}>
      {!isReviewLike && loadHeader}
      <div className={`flex min-h-0 flex-1 flex-col ${isReviewLike ? "pt-0" : "pt-6 sm:pt-10"}`}>
        <div className={`mx-auto w-full px-4 ${isReviewLike ? "" : "max-w-[1400px]"} flex min-h-0 flex-1 flex-col`}>{inner}</div>
      </div>
    </div>
  );
}
