/** 试跑面板（F16-C/D/E/F）：模型选择、占位符、附加消息、工具开关、流式回答、停止、历史、并排对比、评分与备注 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { LlmConfig, PromptRun, SearchConfig, ToolTraceItem } from "../../../shared/types";
import { DEFAULT_PLACEHOLDER_MSG, LIMITS } from "../../../shared/constants";
import { extractPlaceholders } from "../../../shared/structure";
import { api, describeError, openSse } from "../../lib/api";
import { toast } from "../../lib/uiStore";
import { useI18n } from "../../lib/i18n";
import { Banner, Button, Modal, Spinner, inputCls } from "../common";
import { MarkdownView } from "../MarkdownView";
import { IconPlay, IconStop, IconStar, IconSearch, IconInfo, IconCompare } from "../Icons";
import { DraftKeys, lsGet, lsSet } from "../../lib/storage";
import { absoluteTime, fmtDuration, formatCost } from "../../lib/utils";

interface RunConfigMemory {
  modelConfigId?: string | null;
  allowWebSearch?: boolean;
  multiModels?: string[];
  repeats?: number;
}

type RegressionItem = {
  modelConfigId: string | null;
  modelName: string;
  model: string;
  provider: string;
  runId: string | null;
  status: "done" | "failed" | "stopped" | "invalid";
  answerMd: string;
  errorCode: string | null;
  errorMessage: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  latencyMs: number | null;
  firstTokenMs: number | null;
  costEstimate: number | null;
  currency: string | null;
  rating: number | null;
  repeat: number;
  warnings: Array<{ code: string; message: string }>;
};

type RegressionResult = {
  id: string;
  versionId: string;
  versionNo: number;
  startedAt: string;
  finishedAt: string;
  items: RegressionItem[];
  summary: {
    total: number;
    ok: number;
    failed: number;
    totalTokens: number;
    totalLatencyMs: number;
    avgLatencyMs: number;
    totalCost: number;
    currency: string | null;
  };
};

export function RunPanel({
  open,
  sessionId,
  versionId,
  versionNo,
  versionContentMd,
  versionIncomplete,
  onClose,
}: {
  open: boolean;
  sessionId: string;
  versionId: string;
  versionNo: number;
  versionContentMd: string;
  versionIncomplete: boolean;
  onClose: () => void;
}) {
  const { tr } = useI18n();
  const [configs, setConfigs] = useState<LlmConfig[]>([]);
  const [searchConfigActive, setSearchConfigActive] = useState<SearchConfig | null>(null);
  const [loadingMeta, setLoadingMeta] = useState(true);
  const placeholders = useMemo(() => extractPlaceholders(versionContentMd), [versionContentMd]);
  const shownPlaceholders = placeholders.slice(0, LIMITS.runMaxPlaceholders);

  const [modelConfigId, setModelConfigId] = useState<string>("");
  const [allowWebSearch, setAllowWebSearch] = useState(false);
  const [placeholderValues, setPlaceholderValues] = useState<Record<string, string>>({});
  const [extraMessage, setExtraMessage] = useState("");
  const [temperature, setTemperature] = useState<string>("");
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [running, setRunning] = useState(false);
  const [, setRunTick] = useState(0);
  const [streamText, setStreamText] = useState("");
  const [streamError, setStreamError] = useState<{ code: string; message: string } | null>(null);
  const [toolTrace, setToolTrace] = useState<ToolTraceItem[]>([]);
  const [activeTool, setActiveTool] = useState<{
    round: number;
    query: string;
    done: boolean;
    resultsCount?: number;
    latencyMs?: number;
    error?: string | null;
  } | null>(null);
  const [currentRunResult, setCurrentRunResult] = useState<PromptRun | null>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);

  const [history, setHistory] = useState<PromptRun[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [compareMode, setCompareMode] = useState(false);
  const [compareSelected, setCompareSelected] = useState<string[]>([]);
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);
  const [ratingBusy, setRatingBusy] = useState<string | null>(null);
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});

  // 多模型并排试跑 / 批量回归
  const [multiMode, setMultiMode] = useState(false);
  const [multiModels, setMultiModels] = useState<string[]>([]);
  const [repeats, setRepeats] = useState(1);
  const [regBusy, setRegBusy] = useState(false);
  const [regResult, setRegResult] = useState<RegressionResult | null>(null);
  const [regError, setRegError] = useState<{ code: string; message: string } | null>(null);
  const [regExpanded, setRegExpanded] = useState<number | null>(null);

  const abortRef = useRef<{ abort: () => void } | null>(null);
  const answerRef = useRef<HTMLDivElement>(null);

  // 元数据 + 恢复上次配置记忆
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoadingMeta(true);
    setStreamError(null);
    Promise.all([api.getSettings(), api.getSearchSettings().catch(() => null)])
      .then(([s, ss]) => {
        if (cancelled) return;
        setConfigs(s.configs);
        const active = ss?.configs.find((c) => c.isActive) ?? null;
        setSearchConfigActive(active);
        const mem = lsGet<RunConfigMemory>(DraftKeys.runConfig(sessionId), {});
        const def = s.configs.find((c) => c.id === mem.modelConfigId) ?? s.configs.find((c) => c.isDefault) ?? s.configs[0];
        setModelConfigId(def?.id ?? "");
        setAllowWebSearch(!!mem.allowWebSearch && !!active);
        const savedMulti = Array.isArray(mem.multiModels) ? mem.multiModels.filter((id) => s.configs.some((c) => c.id === id)) : [];
        setMultiModels(savedMulti.length > 0 ? savedMulti : def ? [def.id] : []);
        setRepeats(Math.min(3, Math.max(1, Number(mem.repeats) || 1)));
        setMultiMode(Array.isArray(mem.multiModels) && mem.multiModels.length > 1);
      })
      .catch((e) => {
        if (!cancelled) setStreamError({ code: "LOAD_FAILED", message: describeError(e).message });
      })
      .finally(() => {
        if (!cancelled) setLoadingMeta(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, sessionId]);

  // 加载试跑历史
  const loadHistory = async () => {
    setHistoryLoading(true);
    try {
      const r = await api.getRunsForVersion(sessionId, versionId);
      setHistory(r.items);
    } catch (e) {
      toast.error(describeError(e).message);
    } finally {
      setHistoryLoading(false);
    }
  };
  useEffect(() => {
    if (open) void loadHistory();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, sessionId, versionId]);

  // 计时
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setRunTick((x) => x + 1), 250);
    return () => clearInterval(t);
  }, [running]);

  // 流式回答时自动滚到底
  useEffect(() => {
    if (running && answerRef.current) {
      answerRef.current.scrollTop = answerRef.current.scrollHeight;
    }
  }, [streamText, running]);

  const saveMemory = (cfgId: string, webSearch: boolean, multi?: { ids: string[]; repeats: number }) => {
    lsSet(DraftKeys.runConfig(sessionId), {
      modelConfigId: cfgId,
      allowWebSearch: webSearch,
      ...(multi ? { multiModels: multi.ids, repeats: multi.repeats } : {}),
    } satisfies RunConfigMemory);
  };

  /** 收集并校验占位符/附加消息/温度：单模型与批量回归共用 */
  const collectCommonInput = (): { ph: Record<string, string>; temp: number | undefined } | null => {
    const ph: Record<string, string> = {};
    for (const [k, v] of Object.entries(placeholderValues)) {
      if (v === "") continue;
      if (v.length > LIMITS.placeholderValueMax) {
        toast.error(`占位符 ${k} 的内容最多 ${LIMITS.placeholderValueMax} 字符`);
        return null;
      }
      if (v.includes("{{")) {
        toast.error("占位符内容不能包含 {{");
        return null;
      }
      ph[k] = v;
    }
    if (extraMessage.length > LIMITS.extraMessageMax) {
      toast.error(`附加消息最多 ${LIMITS.extraMessageMax} 字`);
      return null;
    }
    let temp: number | undefined;
    if (temperature.trim() !== "") {
      const n = Number(temperature);
      if (!Number.isFinite(n) || n < 0 || n > 1.5) {
        toast.error("temperature 需在 0–1.5 之间");
        return null;
      }
      temp = n;
    }
    return { ph, temp };
  };

  const startRun = () => {
    if (running) return;
    if (multiMode) {
      void startRegression();
      return;
    }
    // 未配置任何模型时使用内置离线引擎（modelConfigId 置空由服务端回退 builtin-offline）
    if (!modelConfigId && configs.length > 0) {
      toast.error("请先选择一个模型");
      return;
    }
    if (allowWebSearch && !searchConfigActive) {
      toast.error("启用“允许联网搜索”需要先在 设置 → 联网搜索 配置并启用搜索服务");
      return;
    }
    const common = collectCommonInput();
    if (!common) return;
    const { ph, temp } = common;
    saveMemory(modelConfigId, allowWebSearch);

    setRunning(true);
    setStreamText("");
    setStreamError(null);
    setToolTrace([]);
    setActiveTool(null);
    setCurrentRunResult(null);
    setStartedAt(Date.now());
    setRunTick(0);

    const body: Record<string, unknown> = {
      modelConfigId: modelConfigId || "builtin-offline",
      placeholders: ph,
      extraMessage,
      tools: { webSearch: allowWebSearch },
    };
    if (temp !== undefined) body.temperature = temp;

    let gotDone = false;
    const conn = openSse(`/api/sessions/${sessionId}/versions/${versionId}/run`, body, (event, data) => {
      if (event === "meta") {
        // meta 已通过其他路径处理
      } else if (event === "delta") {
        setStreamText((prev) => prev + String(data?.text ?? ""));
      } else if (event === "tool_start") {
        setActiveTool({ round: Number(data?.round ?? 0), query: String(data?.query ?? ""), done: false });
      } else if (event === "tool_end") {
        const tr: ToolTraceItem = {
          round: Number(data?.round ?? 0),
          tool: String(data?.tool ?? "web_search"),
          query: String(data?.query ?? ""),
          resultsCount: Number(data?.resultsCount ?? 0),
          latencyMs: Number(data?.latencyMs ?? 0),
          error: data?.error ?? null,
        };
        setToolTrace((prev) => [...prev, tr]);
        setActiveTool((cur) =>
          cur ? { ...cur, done: true, resultsCount: tr.resultsCount, latencyMs: tr.latencyMs, error: tr.error } : cur,
        );
      } else if (event === "done") {
        gotDone = true;
        const run = data?.run as PromptRun | undefined;
        if (run) setCurrentRunResult(run);
        setRunning(false);
        void loadHistory();
        toast.success("试跑完成，已保存到试跑历史（不影响提示词版本）");
      } else if (event === "error") {
        const err = data?.error ?? {};
        setStreamError({ code: String(err.code ?? "LLM_UPSTREAM_ERROR"), message: String(err.message ?? "试跑失败") });
        setRunning(false);
        void loadHistory();
      } else if (event === "aborted") {
        setRunning(false);
        // 停止后服务端需要一小段时间把已接收内容写入 prompt_runs，稍后再刷新历史
        window.setTimeout(() => {
          void loadHistory();
        }, 700);
      }
    });
    abortRef.current = conn;
    void conn.done.then(() => {
      setRunning((wasRunning) => {
        if (wasRunning && !gotDone) {
          // 连接关闭但未收到 done（停止/断开）：留出后端落库时间再刷新
          window.setTimeout(() => {
            void loadHistory();
          }, 600);
        }
        return false;
      });
    });
  };

  const stopRun = () => {
    try {
      abortRef.current?.abort();
    } catch {
      /* ignore */
    }
    toast.info("已停止试跑，将保存已接收内容");
  };

  /** 批量回归：同一版本、多个模型并行试跑，返回并排对比结果（不修改版本；每条记录独立保存到历史） */
  const startRegression = async () => {
    if (regBusy) return;
    if (!multiModels || multiModels.length < 2) {
      toast.warning("多模型对比至少选择 2 个模型");
      return;
    }
    if (allowWebSearch && !searchConfigActive) {
      toast.error("启用“允许联网搜索”需要先在 设置 → 联网搜索 配置并启用搜索服务");
      return;
    }
    const common = collectCommonInput();
    if (!common) return;
    const { ph, temp } = common;
    saveMemory(modelConfigId, allowWebSearch, { ids: multiModels, repeats });
    setRegBusy(true);
    setRegError(null);
    setRegResult(null);
    try {
      const body: Record<string, unknown> = {
        modelConfigIds: multiModels,
        placeholders: ph,
        extraMessage,
        tools: { webSearch: allowWebSearch },
        repeats,
      };
      if (temp !== undefined) body.temperature = temp;
      const r = await api.runRegression(sessionId, versionId, body);
      setRegResult(r);
      void loadHistory();
      if (r.summary.ok > 0) toast.success(`多模型对比完成：${r.summary.ok}/${r.summary.total} 个成功，已保存到试跑历史`);
      else toast.warning("多模型对比完成，但全部失败；请查看各模型的错误信息");
    } catch (e) {
      const d = describeError(e);
      setRegError({ code: d.code, message: d.message });
    } finally {
      setRegBusy(false);
    }
  };

  const toggleMultiModel = (id: string) => {
    setMultiModels((prev) => {
      if (prev.includes(id)) {
        if (prev.length <= 1) return prev;
        return prev.filter((x) => x !== id);
      }
      if (prev.length >= 5) return prev;
      return [...prev, id];
    });
  };

  // 关闭弹窗：若正在运行先停止
  const handleClose = () => {
    if (running) {
      try {
        abortRef.current?.abort();
      } catch {
        /* ignore */
      }
    }
    onClose();
  };

  // 打开历史条目查看全文
  const toggleExpand = async (run: PromptRun) => {
    if (expandedRunId === run.id) {
      setExpandedRunId(null);
      return;
    }
    setExpandedRunId(run.id);
  };

  const rateRun = async (run: PromptRun, rating: number | null) => {
    setRatingBusy(run.id);
    try {
      const note = noteDrafts[run.id] ?? run.note ?? "";
      const r = await api.patchRun(run.id, { rating, note: note.slice(0, LIMITS.noteMax) });
      setHistory((prev) => prev.map((x) => (x.id === run.id ? r.run : x)));
      if (currentRunResult?.id === run.id) setCurrentRunResult(r.run);
    } catch (e) {
      toast.error(describeError(e).message);
    } finally {
      setRatingBusy(null);
    }
  };

  const markGolden = async (run: PromptRun, golden: boolean) => {
    try {
      const r = await api.patchRun(run.id, { isGolden: golden });
      setHistory((prev) => prev.map((x) => (x.id === run.id ? r.run : x)));
      if (currentRunResult?.id === run.id) setCurrentRunResult(r.run);
      toast.success(golden ? "已记录为参考（不会改写提示词）" : "已取消参考标记");
    } catch (e) {
      toast.error(describeError(e).message);
    }
  };

  const deleteHistoryRun = async (run: PromptRun) => {
    try {
      await api.deleteRun(run.id);
      setHistory((prev) => prev.filter((x) => x.id !== run.id));
      setCompareSelected((prev) => prev.filter((id) => id !== run.id));
      if (expandedRunId === run.id) setExpandedRunId(null);
      if (currentRunResult?.id === run.id) setCurrentRunResult(null);
      toast.success("已删除该条试跑记录");
    } catch (e) {
      toast.error(describeError(e).message);
    }
  };

  const toggleCompareSelect = (runId: string) => {
    setCompareSelected((prev) => {
      if (prev.includes(runId)) return prev.filter((x) => x !== runId);
      if (prev.length >= 2) return [prev[1], runId];
      return [...prev, runId];
    });
  };

  const compareRuns =
    compareMode && compareSelected.length === 2
      ? (compareSelected.map((id) => history.find((r) => r.id === id)).filter(Boolean) as PromptRun[])
      : null;

  const elapsed = startedAt && running ? ((Date.now() - startedAt) / 1000).toFixed(1) : null;
  const selectedModel = configs.find((c) => c.id === modelConfigId);

  return (
    <Modal
      open={open}
      onClose={handleClose}
      size="xl"
      title={
        <span className="flex items-center gap-2">
          <IconPlay size={15} /> 试跑提示词 · v{versionNo}
          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-normal text-slate-500">只读验证，不修改版本</span>
        </span>
      }
      footer={
        <>
          {regBusy ? (
            <Button variant="danger" icon={<IconStop size={13} />} disabled>
              正在对比…
            </Button>
          ) : running ? (
            <Button variant="danger" icon={<IconStop size={13} />} onClick={stopRun}>
              停止试跑
            </Button>
          ) : (
            <Button
              variant="primary"
              icon={<IconPlay size={13} />}
              onClick={startRun}
              disabled={loadingMeta || (multiMode && multiModels.length < 2)}
            >
              {multiMode
                ? `开始多模型对比（${multiModels.length} 个模型${repeats > 1 ? ` × ${repeats}` : ""}）`
                : configs.length === 0
                  ? "用内置离线引擎试跑"
                  : "开始试跑"}
            </Button>
          )}
          <Button onClick={handleClose}>关闭</Button>
        </>
      }
    >
      <div className="space-y-4">
        {versionIncomplete && <Banner tone="warning">该版本生成不完整（已中断），试跑结果可能只覆盖部分模块。</Banner>}
        {loadingMeta ? (
          <div className="flex items-center gap-2 py-6 text-sm text-slate-500">
            <Spinner size={16} className="text-brand-600" /> 加载模型配置…
          </div>
        ) : (
          <>
            {configs.length === 0 && (
              <Banner tone="info">
                {tr("尚未配置 API 模型：将使用")}
                <strong>{tr("内置离线引擎")}</strong>
                {tr("试跑（不联网、不产生费用）。配置模型后可获得更高质量的真实试跑效果。")}
              </Banner>
            )}
            {/* 配置区 */}
            <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-3">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setMultiMode(false)}
                    className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${!multiMode ? "bg-brand-600 text-white" : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50"}`}
                    aria-pressed={!multiMode}
                  >
                    单模型试跑
                  </button>
                  <button
                    type="button"
                    onClick={() => setMultiMode(true)}
                    className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-medium transition-colors ${multiMode ? "bg-brand-600 text-white" : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50"}`}
                    aria-pressed={multiMode}
                    disabled={configs.length < 2}
                    title={configs.length < 2 ? "需要至少 2 个模型配置" : "同一组占位符下并行试跑多个模型并排比较"}
                  >
                    <IconCompare size={12} /> 多模型对比
                  </button>
                </div>
                {multiMode && (
                  <span className="text-[11px] text-slate-400">
                    对同一版本、同一组输入并行试跑所选模型，结果并排对比；每个模型单独保存为试跑记录
                  </span>
                )}
              </div>
              {!multiMode ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="run-model" className="mb-1 block text-xs font-medium text-slate-600">
                      试跑模型
                    </label>
                    <select
                      id="run-model"
                      className={inputCls}
                      value={modelConfigId || (configs.length === 0 ? "builtin-offline" : "")}
                      onChange={(e) => setModelConfigId(e.target.value)}
                      disabled={running}
                    >
                      {configs.length === 0 && <option value="builtin-offline">内置离线引擎 · builtin-8module（无需配置）</option>}
                      {configs.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} · {c.model}
                          {c.isDefault ? "（默认）" : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="flex flex-col justify-end">
                    <label
                      className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-sm ${allowWebSearch && searchConfigActive ? "border-brand-200 bg-brand-50/60 text-slate-800" : "border-slate-200 bg-white text-slate-600"}`}
                    >
                      <input
                        type="checkbox"
                        className="h-4 w-4 rounded border-slate-300 text-brand-600"
                        checked={allowWebSearch && !!searchConfigActive}
                        onChange={(e) => {
                          if (!searchConfigActive) {
                            toast.warning("尚未配置并启用搜索服务，请到 设置 → 联网搜索 配置");
                            return;
                          }
                          setAllowWebSearch(e.target.checked);
                        }}
                        disabled={running || !searchConfigActive}
                      />
                      <span className="inline-flex items-center gap-1">
                        <IconSearch size={14} /> 允许联网搜索（工具调用，最多 3 轮）
                      </span>
                    </label>
                    {!searchConfigActive && (
                      <div className="mt-1 text-[11px] text-slate-400">无可用搜索配置时不可开启；搜索工具失败会自动降级为直接作答。</div>
                    )}
                  </div>
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="text-xs font-medium text-slate-600">选择要对比的模型（2–5 个）</div>
                  <div className="grid gap-1.5 sm:grid-cols-2">
                    {configs.map((c) => (
                      <label
                        key={c.id}
                        className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm ${multiModels.includes(c.id) ? "border-brand-200 bg-brand-50/60 text-slate-800" : "border-slate-200 bg-white text-slate-600"}`}
                      >
                        <input
                          type="checkbox"
                          className="h-4 w-4 rounded border-slate-300 text-brand-600"
                          checked={multiModels.includes(c.id)}
                          onChange={() => toggleMultiModel(c.id)}
                          disabled={regBusy || running}
                          aria-label={`选择模型 ${c.name}`}
                        />
                        <span className="min-w-0 flex-1 truncate">
                          {c.name} · {c.model}
                          {c.isDefault ? "（默认）" : ""}
                        </span>
                      </label>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="flex items-center gap-1.5 text-xs text-slate-600">
                      每个模型重复次数
                      <select
                        className={`${inputCls} !w-16 !py-1 text-xs`}
                        value={repeats}
                        onChange={(e) => setRepeats(Number(e.target.value))}
                        disabled={regBusy || running}
                        aria-label="重复次数"
                      >
                        {[1, 2, 3].map((n) => (
                          <option key={n} value={n}>
                            {`${n} 次`}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label
                      className={`flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs ${allowWebSearch && searchConfigActive ? "border-brand-200 bg-brand-50/60 text-slate-800" : "border-slate-200 bg-white text-slate-600"}`}
                    >
                      <input
                        type="checkbox"
                        className="h-4 w-4 rounded border-slate-300 text-brand-600"
                        checked={allowWebSearch && !!searchConfigActive}
                        onChange={(e) => {
                          if (!searchConfigActive) {
                            toast.warning("尚未配置并启用搜索服务，请到 设置 → 联网搜索 配置");
                            return;
                          }
                          setAllowWebSearch(e.target.checked);
                        }}
                        disabled={regBusy || running || !searchConfigActive}
                      />
                      <span className="inline-flex items-center gap-1">
                        <IconSearch size={13} /> 允许联网搜索
                      </span>
                    </label>
                    <span className="text-[11px] text-slate-400">并发上限 3 个模型；重复次数用于观察同题稳定性</span>
                  </div>
                </div>
              )}

              {shownPlaceholders.length > 0 && (
                <div className="mt-3">
                  <div className="mb-1 text-xs font-medium text-slate-600">
                    提示词占位符（{shownPlaceholders.length} 个，可留空保留原样）
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {shownPlaceholders.map((name) => (
                      <label key={name} className="block text-xs">
                        <span className="mb-0.5 block font-mono text-[11px] text-slate-500">{`{{${name}}}`}</span>
                        <input
                          className={`${inputCls} !py-1.5 text-sm`}
                          value={placeholderValues[name] ?? ""}
                          maxLength={LIMITS.placeholderValueMax}
                          onChange={(e) => setPlaceholderValues((p) => ({ ...p, [name]: e.target.value }))}
                          placeholder="替换为你的实际内容（≤500 字符）"
                          disabled={running}
                        />
                      </label>
                    ))}
                  </div>
                  {placeholders.length > LIMITS.runMaxPlaceholders && (
                    <div className="mt-1 text-[11px] text-amber-600">
                      占位符过多（{placeholders.length} 个），建议先手动精简；仅展示前 {LIMITS.runMaxPlaceholders} 个。
                    </div>
                  )}
                </div>
              )}

              <div className="mt-3">
                <label htmlFor="run-extra" className="mb-1 block text-xs font-medium text-slate-600">
                  附加用户消息（可选，≤{LIMITS.extraMessageMax} 字）
                </label>
                <textarea
                  id="run-extra"
                  className={`${inputCls} resize-y text-sm`}
                  rows={2}
                  maxLength={LIMITS.extraMessageMax}
                  value={extraMessage}
                  onChange={(e) => setExtraMessage(e.target.value)}
                  placeholder={`留空将使用默认消息：${DEFAULT_PLACEHOLDER_MSG}`}
                  disabled={running}
                />
                <div className="mt-0.5 flex items-center justify-between text-[11px] text-slate-400">
                  <span>提示词正文作为 system 消息，附加消息作为 user 消息</span>
                  <span>
                    {extraMessage.length} / {LIMITS.extraMessageMax}
                  </span>
                </div>
              </div>

              <div className="mt-2">
                <button
                  type="button"
                  className="text-xs text-slate-500 underline-offset-2 hover:text-slate-800 hover:underline"
                  onClick={() => setShowAdvanced((v) => !v)}
                >
                  {showAdvanced ? "收起高级设置" : "高级设置（temperature）"}
                </button>
                {showAdvanced && (
                  <div className="mt-2 max-w-xs">
                    <label className="block text-xs text-slate-600">
                      temperature（0–1.5，留空跟随模型配置{selectedModel ? `：${selectedModel.temperature}` : ""}）
                      <input
                        className={`${inputCls} mt-1 !py-1.5 text-sm`}
                        type="number"
                        step="0.1"
                        min={0}
                        max={1.5}
                        value={temperature}
                        onChange={(e) => setTemperature(e.target.value)}
                        placeholder="跟随配置"
                        disabled={running}
                      />
                    </label>
                  </div>
                )}
              </div>
            </div>

            {/* 工具轨迹 */}
            {(activeTool || toolTrace.length > 0) && (
              <div className="rounded-xl border border-slate-200 bg-white p-3">
                <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-slate-600">
                  <IconSearch size={13} /> 工具调用轨迹（最多 3 轮）
                </div>
                <ul className="space-y-1 text-xs">
                  {toolTrace.map((t, i) => (
                    <li key={i} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-slate-600">
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px]">{`第 ${t.round} 轮`}</span>
                      <span className="font-mono text-[11px] text-slate-500">web_search("{t.query}")</span>
                      <span>
                        {t.error ? (
                          <span className="text-amber-700">失败：{t.error}</span>
                        ) : (
                          `命中 ${t.resultsCount} 条 · ${fmtDuration(t.latencyMs)}`
                        )}
                      </span>
                    </li>
                  ))}
                  {activeTool && !activeTool.done && (
                    <li className="flex items-center gap-1.5 text-slate-500">
                      <Spinner size={11} className="text-brand-600" />
                      {`第 ${activeTool.round} 轮：正在搜索「${activeTool.query}」…`}
                    </li>
                  )}
                </ul>
              </div>
            )}

            {/* 回答区 */}
            {(streamText || running || streamError || currentRunResult) && (
              <div className="rounded-xl border border-slate-200 bg-white">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-3 py-2">
                  <span className="text-sm font-medium text-slate-800">
                    {running ? (
                      <span className="inline-flex items-center gap-1.5">
                        <Spinner size={13} className="text-brand-600" /> 正在试跑…{elapsed ? `（${elapsed}s）` : ""}
                      </span>
                    ) : streamError ? (
                      "试跑失败"
                    ) : (
                      "试跑回答"
                    )}
                  </span>
                  {!running && currentRunResult && (
                    <span className="text-[11px] text-slate-500">
                      耗时 {fmtDuration(currentRunResult.latencyMs)}
                      {currentRunResult.firstTokenMs !== null ? ` · 首字 ${fmtDuration(currentRunResult.firstTokenMs)}` : ""} · 输入{" "}
                      {currentRunResult.promptTokens ?? "—"} · 输出 {currentRunResult.completionTokens ?? "—"}
                      {currentRunResult.usageEstimated ? "（估算）" : ""}
                      {currentRunResult.costEstimate !== null
                        ? ` · ≈${formatCost(currentRunResult.costEstimate, currentRunResult.currency)}`
                        : ""}
                    </span>
                  )}
                </div>
                <div ref={answerRef} className="max-h-[340px] min-h-[80px] overflow-y-auto p-3" aria-live="polite">
                  {streamError ? (
                    <Banner tone="error">
                      {streamError.message}
                      {streamError.code ? `（${streamError.code}）` : ""}
                    </Banner>
                  ) : streamText ? (
                    <MarkdownView content={streamText} className="text-[13px]" />
                  ) : running ? (
                    <div className="text-sm text-slate-400">等待模型返回内容…</div>
                  ) : (
                    <div className="text-sm text-slate-400">（无回答内容）</div>
                  )}
                </div>
                {!running && currentRunResult && (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-3 py-2">
                    <RunRating
                      run={currentRunResult}
                      busy={ratingBusy === currentRunResult.id}
                      note={noteDrafts[currentRunResult.id] ?? currentRunResult.note ?? ""}
                      onNoteChange={(v) => setNoteDrafts((d) => ({ ...d, [currentRunResult.id]: v }))}
                      onRate={(r) => void rateRun(currentRunResult, r)}
                    />
                    <Button
                      size="sm"
                      variant={currentRunResult.isGolden ? "warning" : "secondary"}
                      onClick={() => void markGolden(currentRunResult, !currentRunResult.isGolden)}
                    >
                      {currentRunResult.isGolden ? "已记录为参考" : "这次回答不错，记录为参考"}
                    </Button>
                  </div>
                )}
              </div>
            )}

            {/* 多模型对比结果 */}
            {(regBusy || regError || regResult) && (
              <div className="rounded-xl border border-brand-200 bg-white" aria-label="多模型对比结果">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-3 py-2">
                  <span className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-800">
                    <IconCompare size={14} /> 多模型对比结果
                  </span>
                  {regBusy ? (
                    <span className="inline-flex items-center gap-1.5 text-xs text-slate-500">
                      <Spinner size={12} className="text-brand-600" />
                      {` 正在并行试跑 ${multiModels.length} 个模型${repeats > 1 ? ` × ${repeats} 次` : ""}…`}
                    </span>
                  ) : regResult ? (
                    <span className="text-[11px] text-slate-500">
                      成功 {regResult.summary.ok}/{regResult.summary.total} · 总 token {regResult.summary.totalTokens} · 平均耗时{" "}
                      {fmtDuration(regResult.summary.avgLatencyMs)} · 总费用 ≈
                      {formatCost(regResult.summary.totalCost, regResult.summary.currency)}
                    </span>
                  ) : null}
                </div>
                {regError && (
                  <div className="p-3">
                    <Banner tone="error">
                      {regError.message}
                      {regError.code ? `（${regError.code}）` : ""}
                    </Banner>
                  </div>
                )}
                {regBusy && !regResult && (
                  <div className="p-4 text-sm text-slate-500">
                    正在等待各模型返回…（每个模型的回答会单独保存到下方历史试跑，可逐条评分）
                  </div>
                )}
                {regResult && regResult.items.length > 0 && (
                  <div className="p-3">
                    <div
                      className={`grid gap-3 ${regResult.items.length <= 2 ? "md:grid-cols-2" : regResult.items.length <= 3 ? "md:grid-cols-3" : "md:grid-cols-2 lg:grid-cols-3"}`}
                    >
                      {regResult.items.map((it, idx) => (
                        <div
                          key={idx}
                          className={`flex flex-col rounded-lg border ${it.status === "done" ? "border-slate-200" : "border-red-200"} bg-white`}
                        >
                          <div
                            className={`border-b border-slate-100 px-2.5 py-1.5 text-xs ${it.status === "done" ? "bg-slate-50" : "bg-red-50/60"}`}
                          >
                            <div className="flex items-center justify-between gap-1">
                              <span className="truncate font-medium text-slate-700">
                                {it.modelName} · {it.model}
                                {it.repeat > 1 ? `（第 ${it.repeat} 次）` : ""}
                              </span>
                              <span
                                className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${it.status === "done" ? "bg-emerald-50 text-emerald-700" : it.status === "stopped" ? "bg-slate-100 text-slate-600" : "bg-red-50 text-red-700"}`}
                              >
                                {({ done: "成功", failed: "失败", stopped: "已停止", invalid: "不可用" } as Record<string, string>)[
                                  it.status
                                ] ?? it.status}
                              </span>
                            </div>
                            <div className="mt-0.5 text-[11px] text-slate-500">
                              {it.status === "done"
                                ? `耗时 ${fmtDuration(it.latencyMs)} · 入 ${it.promptTokens ?? "—"} / 出 ${it.completionTokens ?? "—"} tokens${it.costEstimate !== null ? ` · ≈${formatCost(it.costEstimate, it.currency)}` : ""}`
                                : `原因：${it.errorMessage ?? it.errorCode ?? "未知"}`}
                            </div>
                          </div>
                          <div className="max-h-[220px] flex-1 overflow-y-auto p-2.5">
                            {it.status === "done" ? (
                              regExpanded === idx || it.answerMd.length <= 600 ? (
                                <MarkdownView content={it.answerMd || "（无回答）"} className="text-[12.5px]" />
                              ) : (
                                <div className="text-[12.5px] text-slate-600">
                                  <div className="line-clamp-6 whitespace-pre-wrap break-words">{it.answerMd.slice(0, 600)}…</div>
                                  <button
                                    type="button"
                                    className="mt-1 text-[11px] text-brand-700 hover:underline"
                                    onClick={() => setRegExpanded(idx)}
                                  >
                                    展开完整回答
                                  </button>
                                </div>
                              )
                            ) : (
                              <div className="text-xs text-slate-500">{it.errorCode ? `错误码：${it.errorCode}` : "未执行"}</div>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                      <span>并排对比展示同一版本在同一组输入下各模型的回答、耗时与 token；不修改任何版本。</span>
                      {regResult.items.some((i) => i.runId) && (
                        <button
                          type="button"
                          className="text-[11px] text-brand-700 hover:underline"
                          onClick={() => {
                            void loadHistory();
                          }}
                        >
                          刷新历史试跑（已自动保存各模型记录）
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* 历史 */}
            <div className="rounded-xl border border-slate-200 bg-white">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-3 py-2">
                <span className="text-sm font-medium text-slate-800">历史试跑（{history.length}）</span>
                <div className="flex items-center gap-2">
                  {compareSelected.length > 0 && (
                    <span className="text-[11px] text-slate-500">已选 {compareSelected.length}/2 条用于并排对比</span>
                  )}
                  <Button
                    size="sm"
                    variant={compareMode ? "primary" : "ghost"}
                    onClick={() => {
                      setCompareMode((v) => !v);
                      if (compareMode) setCompareSelected([]);
                    }}
                    disabled={history.length < 2}
                  >
                    {compareMode ? "退出对比" : "并排对比"}
                  </Button>
                </div>
              </div>
              {historyLoading && history.length === 0 ? (
                <div className="flex items-center gap-2 px-3 py-5 text-sm text-slate-500">
                  <Spinner size={14} className="text-brand-600" /> 加载试跑历史…
                </div>
              ) : history.length === 0 ? (
                <div className="px-3 py-5 text-center text-xs text-slate-400">
                  这个版本还没有试跑记录。点击“开始试跑”，把提示词发给模型看看真实效果。
                </div>
              ) : compareRuns ? (
                <div className="p-3">
                  <div className="grid gap-3 md:grid-cols-2">
                    {compareRuns.map((r) => (
                      <div key={r.id} className="rounded-lg border border-slate-200">
                        <div className="border-b border-slate-100 bg-slate-50 px-2.5 py-1.5 text-xs">
                          <div className="font-medium text-slate-700">
                            {r.model} <span className="font-normal text-slate-400">· {absoluteTime(r.createdAt)}</span>
                          </div>
                          <div className="mt-0.5 text-[11px] text-slate-500">
                            耗时 {fmtDuration(r.latencyMs)} · 首字 {fmtDuration(r.firstTokenMs)} · 入 {r.promptTokens ?? "—"} / 出{" "}
                            {r.completionTokens ?? "—"} tokens
                            {r.costEstimate !== null ? ` · ≈${formatCost(r.costEstimate, r.currency)}` : ""} · {statusLabel(r.status)} ·{" "}
                            {r.rating ? `${r.rating} 星` : "未评分"}
                          </div>
                        </div>
                        <div className="max-h-[260px] overflow-y-auto p-2.5">
                          {r.status === "failed" ? (
                            <Banner tone="error">试跑失败：{r.errorCode}</Banner>
                          ) : (
                            <MarkdownView content={r.answerMd || "（无回答）"} className="text-[12.5px]" />
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="mt-2 text-right text-[11px] text-slate-400">
                    并排对比展示回答全文、耗时、token 与评分，不修改任何版本。
                  </div>
                </div>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {history.slice(0, 20).map((r) => (
                    <li key={r.id} className="px-3 py-2">
                      <div className="flex flex-wrap items-center gap-2">
                        {compareMode && (
                          <input
                            type="checkbox"
                            className="h-4 w-4 rounded border-slate-300 text-brand-600"
                            checked={compareSelected.includes(r.id)}
                            onChange={() => toggleCompareSelect(r.id)}
                            aria-label="选择用于对比"
                          />
                        )}
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${r.status === "done" ? "bg-emerald-50 text-emerald-700" : r.status === "stopped" ? "bg-slate-100 text-slate-600" : "bg-red-50 text-red-700"}`}
                        >
                          {statusLabel(r.status)}
                        </span>
                        <span className="text-xs font-medium text-slate-700">{r.model}</span>
                        <span className="text-[11px] text-slate-400">{absoluteTime(r.createdAt)}</span>
                        <span className="text-[11px] text-slate-500">
                          {fmtDuration(r.latencyMs)} · {r.promptTokens ?? "—"}/{r.completionTokens ?? "—"} tokens
                        </span>
                        {r.costEstimate !== null && (
                          <span className="text-[11px] text-slate-500">≈{formatCost(r.costEstimate, r.currency)}</span>
                        )}
                        {r.toolsEnabled && (
                          <span className="rounded bg-sky-50 px-1 py-0.5 text-[10px] text-sky-700">
                            工具{r.toolRounds > 0 ? `×${r.toolRounds}` : ""}
                          </span>
                        )}
                        {r.isGolden && <span className="rounded bg-amber-50 px-1 py-0.5 text-[10px] text-amber-700">参考</span>}
                        {r.incomplete && <span className="rounded bg-amber-50 px-1 py-0.5 text-[10px] text-amber-700">不完整</span>}
                        <div className="ml-auto flex items-center gap-1">
                          <RunStars
                            value={r.rating}
                            onRate={(v) => void rateRun(r, v)}
                            disabled={ratingBusy === r.id || r.status === "queued" || r.status === "running"}
                          />
                          <button
                            type="button"
                            className="rounded-md px-2 py-0.5 text-[11px] text-slate-600 hover:bg-slate-100"
                            onClick={() => void toggleExpand(r)}
                          >
                            {expandedRunId === r.id ? "收起" : "查看"}
                          </button>
                          <button
                            type="button"
                            className="rounded-md px-2 py-0.5 text-[11px] text-slate-400 hover:bg-red-50 hover:text-red-600"
                            onClick={() => void deleteHistoryRun(r)}
                          >
                            删除
                          </button>
                        </div>
                      </div>
                      {expandedRunId === r.id && (
                        <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50/50 p-2.5">
                          {r.status === "failed" && (
                            <Banner tone="error" className="mb-2">
                              失败原因：{r.errorCode}
                            </Banner>
                          )}
                          {r.toolTrace.length > 0 && (
                            <div className="mb-2 text-[11px] text-slate-500">
                              {r.toolTrace.map((t, i) => (
                                <div key={i}>
                                  {`工具第 ${t.round} 轮：web_search("${t.query}") → `}
                                  {t.error ? `失败 ${t.error}` : `${t.resultsCount} 条 / ${fmtDuration(t.latencyMs)}`}
                                </div>
                              ))}
                            </div>
                          )}
                          <MarkdownView content={r.answerMd || "（无回答内容）"} className="text-[12.5px]" />
                          <div className="mt-2 flex flex-wrap items-center gap-2">
                            <input
                              className={`${inputCls} !py-1 text-xs`}
                              maxLength={LIMITS.noteMax}
                              placeholder="写一句备注（≤100 字）"
                              value={noteDrafts[r.id] ?? r.note ?? ""}
                              onChange={(e) => setNoteDrafts((d) => ({ ...d, [r.id]: e.target.value }))}
                            />
                            <Button size="sm" onClick={() => void rateRun(r, r.rating)} loading={ratingBusy === r.id}>
                              保存备注
                            </Button>
                            <Button
                              size="sm"
                              variant={r.isGolden ? "warning" : "secondary"}
                              onClick={() => void markGolden(r, !r.isGolden)}
                            >
                              {r.isGolden ? "取消参考" : "记录为参考"}
                            </Button>
                          </div>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

function statusLabel(s: string): string {
  return { queued: "排队中", running: "运行中", done: "成功", failed: "失败", stopped: "已停止" }[s] ?? s;
}

function RunStars({ value, onRate, disabled }: { value: number | null; onRate: (v: number | null) => void; disabled?: boolean }) {
  return (
    <span className="inline-flex items-center" role="group" aria-label="评分">
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          type="button"
          className={`rounded p-0.5 ${n <= (value ?? 0) ? "text-amber-500" : "text-slate-300 hover:text-amber-400"} disabled:opacity-50`}
          onClick={() => onRate(value === n ? null : n)}
          disabled={disabled}
          aria-label={`${n} 星`}
          title={value === n ? "再次点击取消评分" : `${n} 星`}
        >
          <IconStar size={13} filled={n <= (value ?? 0)} />
        </button>
      ))}
    </span>
  );
}

function RunRating({
  run,
  busy,
  note,
  onNoteChange,
  onRate,
}: {
  run: PromptRun;
  busy: boolean;
  note: string;
  onNoteChange: (v: string) => void;
  onRate: (v: number | null) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <RunStars value={run.rating} onRate={onRate} disabled={busy} />
      <input
        className={`${inputCls} !w-44 !py-1 text-xs`}
        maxLength={LIMITS.noteMax}
        placeholder="备注（≤100 字）"
        value={note}
        onChange={(e) => onNoteChange(e.target.value)}
      />
      <Button size="sm" onClick={() => void onRate(run.rating)} loading={busy}>
        保存评价
      </Button>
      <IconInfo size={13} className="hidden text-slate-300 sm:block" />
    </div>
  );
}
