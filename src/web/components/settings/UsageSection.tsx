/** 用量视图（F16-B）：汇总卡、按用途/模型分组、调用日志表、清除统计 */
import { useEffect, useState } from "react";
import type { ApiCallLog, UsageSummary } from "../../../shared/types";
import { api, describeError } from "../../lib/api";
import { toast } from "../../lib/uiStore";
import { Banner, Button, Spinner, inputCls } from "../common";
import { absoluteTime, formatCost, formatMs, formatNumber } from "../../lib/utils";

const RANGES: Array<{ id: "today" | "7d" | "30d" | "all"; label: string }> = [
  { id: "today", label: "今日" },
  { id: "7d", label: "近 7 天" },
  { id: "30d", label: "近 30 天" },
  { id: "all", label: "全部" },
];

const PURPOSE_LABELS: Record<string, string> = {
  analyze: "需求分析",
  generate: "生成提示词",
  revise: "修改提示词",
  repair: "结构修复",
  search_plan: "搜索规划",
  run: "提示词试跑",
  run_tool: "试跑·工具调用",
  search: "联网搜索",
  search_test: "测试搜索",
  test_connection: "测试连接",
  models_list: "拉取模型列表",
  external_api: "对外 API",
};

export function UsageSection() {
  const [range, setRange] = useState<"today" | "7d" | "30d" | "all">("today");
  const [summary, setSummary] = useState<UsageSummary | null>(null);
  const [logs, setLogs] = useState<ApiCallLog[]>([]);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [purpose, setPurpose] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);

  const load = async (r = range, p = purpose) => {
    setLoading(true);
    setError(null);
    try {
      const [s, c] = await Promise.all([api.usageSummary(r), api.usageCalls({ limit: 50, purpose: p || undefined })]);
      setSummary(s);
      setLogs(c.items);
      setNextBefore(c.nextBefore);
    } catch (e) {
      setError(describeError(e).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load(range, purpose);
    // load 只依赖 range/purpose（默认参数读取当前值），此处故意不列入依赖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range, purpose]);

  const loadMore = async () => {
    if (!nextBefore) return;
    setLoadingMore(true);
    try {
      const c = await api.usageCalls({ limit: 50, before: nextBefore, purpose: purpose || undefined });
      setLogs((prev) => [...prev, ...c.items]);
      setNextBefore(c.nextBefore);
    } catch (e) {
      toast.error(describeError(e).message);
    } finally {
      setLoadingMore(false);
    }
  };

  const clear = async () => {
    setClearing(true);
    try {
      const r = await api.clearUsage();
      toast.success(`已清除 ${r.deleted} 条调用统计（不影响会话、版本与试跑记录）`);
      setConfirmClear(false);
      await load();
    } catch (e) {
      toast.error(describeError(e).message);
    } finally {
      setClearing(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-[15px] font-semibold text-slate-900">用量统计</h3>
          <p className="mt-0.5 text-xs text-slate-500">
            所有外部调用（分析/生成/修改/试跑/工具/搜索）都记录在本机，仅保留最近 5,000 条；不记录 API Key 与正文。
          </p>
        </div>
        <div className="flex rounded-lg border border-slate-200 bg-white p-0.5">
          {RANGES.map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => setRange(r.id)}
              className={`rounded-md px-2.5 py-1 text-xs font-medium ${range === r.id ? "bg-brand-600 text-white" : "text-slate-600 hover:bg-slate-100"}`}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      {error && <Banner tone="error">{error}</Banner>}

      {loading && !summary ? (
        <div className="flex items-center gap-2 py-8 text-sm text-slate-500">
          <Spinner size={16} className="text-brand-600" /> 正在汇总用量…
        </div>
      ) : summary ? (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Stat label="调用次数" value={formatNumber(summary.calls)} sub={`失败 ${summary.failed} · 中止 ${summary.aborted}`} />
            <Stat label="输入 Tokens" value={formatNumber(summary.promptTokens)} sub={`其中 ${summary.usageEstimatedCalls} 次为估算`} />
            <Stat label="输出 Tokens" value={formatNumber(summary.completionTokens)} sub="上游未返回 usage 时按字符估算" />
            <Stat
              label="估算费用"
              value={summary.estimatedCost !== null ? formatCost(summary.estimatedCost, summary.currency) : "—"}
              sub={summary.costPartial ? "部分调用未配置单价" : "按已填单价估算，仅供参考"}
            />
          </div>

          {summary.calls === 0 && (
            <Banner tone="info">该时间范围内还没有调用记录。配置模型并生成提示词后，这里会显示每次调用的耗时、token 与估算费用。</Banner>
          )}

          {summary.byPurpose.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-white">
              <div className="border-b border-slate-100 px-3 py-2 text-sm font-medium text-slate-700">按用途分组</div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[520px] text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500">
                    <tr>
                      <th className="px-3 py-2 font-medium">用途</th>
                      <th className="px-3 py-2 text-right font-medium">调用</th>
                      <th className="px-3 py-2 text-right font-medium">输入 tokens</th>
                      <th className="px-3 py-2 text-right font-medium">输出 tokens</th>
                      <th className="px-3 py-2 text-right font-medium">估算费用</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.byPurpose.map((p) => (
                      <tr key={p.purpose} className="border-t border-slate-100">
                        <td className="px-3 py-1.5 text-slate-700">{PURPOSE_LABELS[p.purpose] ?? p.purpose}</td>
                        <td className="px-3 py-1.5 text-right text-slate-700">{p.calls}</td>
                        <td className="px-3 py-1.5 text-right text-slate-600">{formatNumber(p.promptTokens)}</td>
                        <td className="px-3 py-1.5 text-right text-slate-600">{formatNumber(p.completionTokens)}</td>
                        <td className="px-3 py-1.5 text-right text-slate-600">
                          {p.estimatedCost !== null ? formatCost(p.estimatedCost, summary.currency) : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {summary.byModel.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-white">
              <div className="border-b border-slate-100 px-3 py-2 text-sm font-medium text-slate-700">按模型/供应商分组</div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[560px] text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500">
                    <tr>
                      <th className="px-3 py-2 font-medium">供应商</th>
                      <th className="px-3 py-2 font-medium">模型</th>
                      <th className="px-3 py-2 text-right font-medium">调用</th>
                      <th className="px-3 py-2 text-right font-medium">输入 tokens</th>
                      <th className="px-3 py-2 text-right font-medium">输出 tokens</th>
                      <th className="px-3 py-2 text-right font-medium">估算费用</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.byModel.map((m, i) => (
                      <tr key={i} className="border-t border-slate-100">
                        <td className="px-3 py-1.5 text-slate-600">{m.provider}</td>
                        <td className="px-3 py-1.5 font-mono text-slate-700">{m.model ?? "—"}</td>
                        <td className="px-3 py-1.5 text-right text-slate-700">{m.calls}</td>
                        <td className="px-3 py-1.5 text-right text-slate-600">{formatNumber(m.promptTokens)}</td>
                        <td className="px-3 py-1.5 text-right text-slate-600">{formatNumber(m.completionTokens)}</td>
                        <td className="px-3 py-1.5 text-right text-slate-600">
                          {m.estimatedCost !== null ? formatCost(m.estimatedCost, summary.currency) : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      ) : null}

      {/* 调用日志 */}
      <div className="rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-3 py-2">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium text-slate-700">最近调用日志</span>
            <select
              className={`${inputCls} !w-auto !py-1 text-xs`}
              value={purpose}
              onChange={(e) => setPurpose(e.target.value)}
              aria-label="按用途筛选"
            >
              <option value="">全部用途</option>
              {Object.entries(PURPOSE_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
          {!confirmClear ? (
            <Button size="sm" variant="ghost" onClick={() => setConfirmClear(true)} disabled={logs.length === 0}>
              清除统计
            </Button>
          ) : (
            <div className="flex items-center gap-1.5">
              <span className="text-xs text-red-600">仅清除调用日志，不影响会话/版本/试跑</span>
              <Button size="sm" onClick={() => setConfirmClear(false)}>
                取消
              </Button>
              <Button size="sm" variant="danger" loading={clearing} onClick={() => void clear()}>
                确认清除
              </Button>
            </div>
          )}
        </div>
        {loading ? (
          <div className="flex items-center gap-2 px-3 py-6 text-sm text-slate-500">
            <Spinner size={15} className="text-brand-600" /> 加载日志…
          </div>
        ) : logs.length === 0 ? (
          <div className="px-3 py-6 text-center text-sm text-slate-400">暂无调用日志</div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[820px] text-left text-xs">
                <thead className="bg-slate-50 text-slate-500">
                  <tr>
                    <th className="px-3 py-2 font-medium">时间</th>
                    <th className="px-3 py-2 font-medium">用途</th>
                    <th className="px-3 py-2 font-medium">供应商 / 模型</th>
                    <th className="px-3 py-2 text-right font-medium">耗时</th>
                    <th className="px-3 py-2 font-medium">状态</th>
                    <th className="px-3 py-2 text-right font-medium">tokens（入/出）</th>
                    <th className="px-3 py-2 text-right font-medium">估算费用</th>
                  </tr>
                </thead>
                <tbody>
                  {logs.map((l) => (
                    <tr key={l.id} className="border-t border-slate-100">
                      <td className="whitespace-nowrap px-3 py-1.5 text-slate-600" title={l.createdAt}>
                        {absoluteTime(l.createdAt)}
                      </td>
                      <td className="px-3 py-1.5 text-slate-700">{PURPOSE_LABELS[l.purpose] ?? l.purpose}</td>
                      <td className="px-3 py-1.5">
                        <div className="font-mono text-slate-700">{l.model ?? "—"}</div>
                        <div className="text-[10px] text-slate-400">{l.provider}</div>
                      </td>
                      <td className="whitespace-nowrap px-3 py-1.5 text-right text-slate-600">{formatMs(l.latencyMs ?? undefined)}</td>
                      <td className="px-3 py-1.5">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${l.status === "ok" ? "bg-emerald-50 text-emerald-700" : l.status === "aborted" ? "bg-slate-100 text-slate-500" : "bg-red-50 text-red-700"}`}
                        >
                          {l.status === "ok" ? "成功" : l.status === "aborted" ? "已中止" : l.status === "intercepted" ? "被拦截" : "失败"}
                        </span>
                        {l.errorCode && <div className="mt-0.5 text-[10px] text-red-500">{l.errorCode}</div>}
                      </td>
                      <td className="whitespace-nowrap px-3 py-1.5 text-right text-slate-600">
                        {l.promptTokens ?? "—"} / {l.completionTokens ?? "—"}
                        {l.usageEstimated && <span className="ml-1 text-[10px] text-amber-600">估算</span>}
                      </td>
                      <td className="whitespace-nowrap px-3 py-1.5 text-right text-slate-600">
                        {l.costEstimate !== null && l.costEstimate !== undefined ? formatCost(l.costEstimate, l.currency) : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {nextBefore && (
              <div className="flex justify-center border-t border-slate-100 py-2">
                <Button size="sm" loading={loadingMore} onClick={() => void loadMore()}>
                  加载更多
                </Button>
              </div>
            )}
          </>
        )}
      </div>

      <p className="text-[11px] leading-relaxed text-slate-400">
        费用按你在"模型"设置中填写的单价估算，仅供参考，不构成扣费；未填写单价的调用只统计 token。实际费用以各供应商账单为准。
      </p>
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3">
      <div className="text-xs text-slate-500">{label}</div>
      <div className="mt-1 text-xl font-semibold text-slate-900">{value}</div>
      {sub && <div className="mt-1 text-[11px] leading-snug text-slate-400">{sub}</div>}
    </div>
  );
}
