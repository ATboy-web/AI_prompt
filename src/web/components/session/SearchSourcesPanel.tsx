/** 来源面板（F15）：按编号展示 sources、域名、抓取时间、检索查询词，支持"修改查询词重搜"与"用这次资料重新生成" */
import { useState } from "react";
import type { SearchRun, SearchSource, WarningItem } from "../../../shared/types";
import { LIMITS } from "../../../shared/constants";
import { Banner, Button, Collapsible, inputCls } from "../common";
import { IconExternal, IconGlobe, IconSearch } from "../Icons";
import { absoluteTime, fmtDuration } from "../../lib/utils";

const STAGE_LABEL: Record<string, string> = { generate: "生成", revise: "修改", run_tool: "试跑工具" };

export function SearchSourcesPanel({
  activeRun,
  allRuns,
  busy,
  onResearch,
  onRegenerateWithRun,
  onOpenSearchSettings,
}: {
  activeRun: SearchRun | null;
  allRuns: SearchRun[];
  busy: boolean;
  onResearch: (queries: string[]) => Promise<void>;
  onRegenerateWithRun: (runId: string) => void;
  onOpenSearchSettings: () => void;
}) {
  const [queryEdit, setQueryEdit] = useState<string | null>(null);
  const [editValues, setEditValues] = useState<string[]>([]);
  const run = activeRun;
  const sources = run?.sources ?? [];
  const warnings: WarningItem[] = run?.warnings ?? [];

  const startEdit = () => {
    const cur = run?.queries.map((q) => q.query) ?? [];
    setEditValues(cur.length > 0 ? cur : [""]);
    setQueryEdit(run?.id ?? "manual");
  };

  const addRow = () => {
    if (editValues.length >= LIMITS.searchQueriesMax) return;
    setEditValues([...editValues, ""]);
  };

  const submitResearch = async () => {
    const qs = editValues.map((s) => s.trim()).filter(Boolean);
    if (qs.length === 0) return;
    await onResearch(qs);
    setQueryEdit(null);
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-white">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-3 py-2">
        <div className="flex items-center gap-1.5 text-sm font-semibold text-slate-800">
          <IconGlobe size={15} />
          来源
          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-normal text-slate-500">{`${sources.length} 条`}</span>
          {run && (
            <span className="text-[11px] font-normal text-slate-400">
              · {run.provider} · {fmtDuration(run.latencyMs)}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {queryEdit === null && (
            <Button size="sm" variant="ghost" icon={<IconSearch size={13} />} onClick={startEdit} disabled={busy}>
              修改查询词重搜
            </Button>
          )}
        </div>
      </div>

      <div className="space-y-2.5 p-3">
        {run ? (
          <>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-500">
              <span>检索阶段：{STAGE_LABEL[run.stage] ?? run.stage}</span>
              <span>
                · 状态：
                {run.status === "done" ? "成功" : run.status === "skipped" ? "已跳过" : run.status === "running" ? "进行中" : "失败"}
              </span>
              {run.cacheHit && <span className="rounded bg-slate-100 px-1.5 py-0.5">缓存命中</span>}
              <span>· {absoluteTime(run.createdAt)}</span>
              {typeof run.creditsEstimate === "number" && run.creditsEstimate > 0 && <span>· credits ≈ {run.creditsEstimate}</span>}
            </div>

            <div className="flex flex-wrap gap-1.5">
              {run.queries.map((q, i) => (
                <span
                  key={i}
                  className="max-w-full truncate rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600"
                  title={`${q.query}${q.reason ? `（${q.reason}）` : ""}`}
                >
                  <span className="mr-1 text-slate-400">{q.source === "manual" ? "手动" : q.source === "fallback" ? "兜底" : "模型"}</span>
                  {q.query}
                </span>
              ))}
            </div>

            {warnings.length > 0 && (
              <div className="space-y-1.5">
                {warnings.map((w, i) => (
                  <Banner
                    key={i}
                    tone="warning"
                    action={
                      w.code === "SEARCH_NOT_CONFIGURED" || w.code === "SEARCH_AUTH_FAILED" || w.code === "SEARCH_BAD_REQUEST" ? (
                        <Button size="sm" onClick={onOpenSearchSettings}>
                          去配置搜索
                        </Button>
                      ) : undefined
                    }
                  >
                    <span className="font-mono text-[11px]">{w.code}</span> · {w.message}
                  </Banner>
                ))}
              </div>
            )}

            {sources.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-200 px-3 py-5 text-center text-xs text-slate-400">
                此次未获取到可用资料{run.errorCode ? `（${run.errorCode}）` : ""}
                。生成与修改仍正常完成；可在联网搜索设置检查配置后重试，或点击下方“修改查询词重搜”。
              </div>
            ) : (
              <ol className="space-y-2">
                {sources.map((s) => (
                  <SourceItem key={s.index} source={s} />
                ))}
              </ol>
            )}

            {run.status === "done" && sources.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2">
                <span className="text-xs text-slate-500">想用这次检索的资料重新生成一个版本？</span>
                <Button
                  size="sm"
                  variant="primary"
                  icon={<IconSearch size={13} />}
                  onClick={() => onRegenerateWithRun(run.id)}
                  disabled={busy}
                >
                  用这次资料重新生成
                </Button>
              </div>
            )}
          </>
        ) : (
          <div className="rounded-lg border border-dashed border-slate-200 px-3 py-5 text-center text-xs text-slate-400">
            当前版本未使用联网搜索来源。开启会话级“联网搜索”后生成/修改，或在下方修改查询词手动检索。
          </div>
        )}

        {queryEdit !== null ? (
          <div className="rounded-lg border border-brand-200 bg-brand-50/30 p-2.5">
            <div className="mb-1.5 text-xs font-medium text-slate-700">
              输入查询词（最多 {LIMITS.searchQueriesMax} 条，每条 ≤ {LIMITS.searchQueryMax} 字；手动查询词将跳过模型规划直接检索）
            </div>
            <div className="space-y-1.5">
              {editValues.map((v, i) => (
                <div key={i} className="flex items-center gap-1.5">
                  <input
                    className={`${inputCls} !py-1.5 text-sm`}
                    value={v}
                    maxLength={LIMITS.searchQueryMax}
                    onChange={(e) => setEditValues(editValues.map((x, j) => (j === i ? e.target.value : x)))}
                    placeholder={i === 0 ? "例如：2026 便携咖啡机 市场规模" : "补充查询词"}
                  />
                  {editValues.length > 1 && (
                    <button
                      type="button"
                      className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-red-600"
                      onClick={() => setEditValues(editValues.filter((_, j) => j !== i))}
                      aria-label="删除查询词"
                    >
                      ×
                    </button>
                  )}
                </div>
              ))}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {editValues.length < LIMITS.searchQueriesMax && (
                <Button size="sm" onClick={addRow}>
                  + 添加查询词
                </Button>
              )}
              <div className="ml-auto flex gap-1.5">
                <Button size="sm" variant="ghost" onClick={() => setQueryEdit(null)}>
                  取消
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  loading={busy}
                  onClick={() => void submitResearch()}
                  disabled={editValues.every((x) => !x.trim())}
                >
                  开始检索
                </Button>
              </div>
            </div>
          </div>
        ) : (
          !run && (
            <button type="button" className="text-xs text-brand-700 underline underline-offset-2 hover:text-brand-800" onClick={startEdit}>
              手动输入查询词检索
            </button>
          )
        )}

        {allRuns.length > 1 && (
          <Collapsible title={`历史检索记录（${allRuns.length}）`}>
            <ul className="space-y-1.5">
              {allRuns.slice(0, 10).map((r) => (
                <li
                  key={r.id}
                  className="flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-md border border-slate-100 px-2 py-1.5 text-[11px] text-slate-500"
                >
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${r.status === "done" ? "bg-emerald-50 text-emerald-700" : r.status === "skipped" ? "bg-slate-100 text-slate-500" : "bg-amber-50 text-amber-700"}`}
                  >
                    {STAGE_LABEL[r.stage] ?? r.stage}·{r.status}
                  </span>
                  <span className="min-w-0 flex-1 truncate" title={r.queries.map((q) => q.query).join(" / ")}>
                    {r.queries.map((q) => q.query).join(" / ") || "（无查询词）"}
                  </span>
                  <span>{`${r.sources.length} 条`}</span>
                  <span>{r.provider}</span>
                  <span>{absoluteTime(r.createdAt)}</span>
                </li>
              ))}
            </ul>
          </Collapsible>
        )}
      </div>
    </div>
  );
}

function SourceItem({ source: s }: { source: SearchSource }) {
  const href = /^https?:\/\//i.test(s.url) ? s.url : "#";
  return (
    <li className="flex gap-2 rounded-lg border border-slate-100 bg-slate-50/40 px-2.5 py-2">
      <span className="mt-0.5 flex h-5 w-6 shrink-0 items-center justify-center rounded bg-brand-100 text-[11px] font-semibold text-brand-700">
        [{s.index}]
      </span>
      <div className="min-w-0 flex-1">
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex max-w-full items-start gap-1 text-sm font-medium text-slate-800 hover:text-brand-700 hover:underline"
          title={s.title}
        >
          <span className="break-words">{s.title || "（无标题）"}</span>
          <IconExternal size={12} className="mt-1 shrink-0" />
        </a>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-400">
          <span className="truncate max-w-[220px]" title={s.url}>
            {s.domain || "未知域名"}
          </span>
          <span>抓取：{absoluteTime(s.fetchedAt)}</span>
          {s.publishedAt && <span>发布：{String(s.publishedAt).slice(0, 10)}</span>}
        </div>
        {s.snippet && <p className="mt-1 line-clamp-3 break-words text-xs leading-relaxed text-slate-600">{s.snippet}</p>}
      </div>
    </li>
  );
}
