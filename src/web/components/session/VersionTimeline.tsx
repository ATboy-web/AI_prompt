/** 版本时间线（F10）：倒序列表、来源标签、查看（只读）、对比、恢复确认、搜索标记 */
import { useState } from "react";
import type { PromptVersion, VersionSummary } from "../../../shared/types";
import { CHANGE_TYPE_LABELS, LIMITS } from "../../../shared/constants";
import { Button, ConfirmDialog, Banner } from "../common";
import { IconHistory, IconCompare, IconRotateCcw, IconSearch, IconEye } from "../Icons";
import { clockTime, relativeTime, absoluteTime } from "../../lib/utils";

const SOURCE_LABEL: Record<string, string> = {
  initial: "首次生成",
  initial_partial: "首次生成·中断",
  regenerate: "重新生成",
  manual: "手动编辑",
  quick_action: "AI·快捷",
  instruction: "AI·指令",
  restore: "恢复",
};

const SOURCE_COLOR: Record<string, string> = {
  initial: "bg-emerald-50 text-emerald-700",
  initial_partial: "bg-amber-50 text-amber-700",
  regenerate: "bg-sky-50 text-sky-700",
  manual: "bg-slate-100 text-slate-700",
  quick_action: "bg-violet-50 text-violet-700",
  instruction: "bg-violet-50 text-violet-700",
  restore: "bg-indigo-50 text-indigo-700",
};

export function versionSourceLabel(v: VersionSummary): string {
  if (v.source === "quick_action" && v.action) return `AI·${CHANGE_TYPE_LABELS[v.action] ?? v.action}`;
  return SOURCE_LABEL[v.source] ?? v.source;
}

export function VersionTimeline({
  versions,
  currentVersionId,
  viewingVersionId,
  viewingVersion,
  busy,
  onViewLatest,
  onViewVersion,
  onComparePrev,
  onRestore,
  onRun,
  onOpenList,
}: {
  versions: VersionSummary[];
  currentVersionId: string | null;
  viewingVersionId: string | null;
  viewingVersion: PromptVersion | null;
  busy: boolean;
  onViewLatest: () => void;
  onViewVersion: (id: string) => void;
  onComparePrev: (id: string) => void;
  onRestore: (version: VersionSummary) => void;
  onRun: (versionId: string, versionNo: number) => void;
  onOpenList?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [confirmRestore, setConfirmRestore] = useState<VersionSummary | null>(null);
  const limit = 20;
  const shown = expanded ? versions : versions.slice(0, limit);
  const viewingHistory = !!viewingVersionId && viewingVersionId !== currentVersionId;

  return (
    <div className="rounded-xl border border-slate-200 bg-white">
      <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-3 py-2.5">
        <div className="flex items-center gap-1.5 text-sm font-semibold text-slate-800">
          <IconHistory size={15} />
          版本历史
          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-normal text-slate-500">{versions.length}</span>
        </div>
        {onOpenList && (
          <button
            type="button"
            className="text-xs text-slate-400 underline-offset-2 hover:text-slate-600 hover:underline"
            onClick={onOpenList}
          >
            独立页
          </button>
        )}
      </div>

      {viewingHistory && (
        <div className="border-b border-slate-100 p-2.5">
          <Banner
            tone="info"
            action={
              <Button size="sm" variant="primary" icon={<IconEye size={13} />} onClick={onViewLatest}>
                回到最新
              </Button>
            }
          >
            正在查看历史版本 v{viewingVersion?.versionNo ?? versions.find((v) => v.id === viewingVersionId)?.versionNo}（只读）
          </Banner>
        </div>
      )}

      <div className="max-h-[420px] overflow-y-auto p-2">
        {versions.length === 0 ? (
          <div className="px-2 py-5 text-center text-xs text-slate-400">还没有版本。生成后会在这里形成时间线，每次修改都会新建版本。</div>
        ) : (
          <ul className="space-y-1.5">
            {shown.map((v) => {
              const isCurrent = v.id === currentVersionId;
              const isViewing = v.id === viewingVersionId || (isCurrent && !viewingVersionId);
              const prevExists = versions.some((x) => x.versionNo === v.versionNo - 1);
              const changedLabels = v.changedModules
                .map(
                  (k) =>
                    ({
                      role: "角色",
                      task: "任务",
                      context: "背景",
                      constraints: "约束",
                      format: "格式",
                      tone: "语气",
                      examples: "示例",
                      steps: "步骤",
                    })[k] ?? k,
                )
                .join("、");
              return (
                <li
                  key={v.id}
                  className={`rounded-lg border p-2.5 text-xs transition-colors ${v.id === currentVersionId ? "animate-timeline-in border-brand-200 bg-brand-50/40" : "border-slate-200 bg-white"} ${isViewing ? "ring-1 ring-brand-300" : ""}`}
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-semibold text-slate-900">v{v.versionNo}</span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${SOURCE_COLOR[v.source] ?? "bg-slate-100 text-slate-600"}`}
                    >
                      {versionSourceLabel(v)}
                    </span>
                    {isCurrent && (
                      <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">当前</span>
                    )}
                    {v.incomplete && (
                      <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">不完整</span>
                    )}
                    {v.isPartial && (
                      <span className="rounded bg-orange-100 px-1.5 py-0.5 text-[10px] font-medium text-orange-700">含占位模块</span>
                    )}
                    {v.searchRunId && (
                      <span
                        className="inline-flex items-center gap-0.5 rounded bg-sky-50 px-1.5 py-0.5 text-[10px] font-medium text-sky-700"
                        title="本版本使用了联网搜索来源"
                      >
                        <IconSearch size={10} /> 搜索
                      </span>
                    )}
                    <span className="ml-auto shrink-0 text-[10px] text-slate-400" title={absoluteTime(v.createdAt)}>
                      {clockTime(v.createdAt)} · {relativeTime(v.createdAt)}
                    </span>
                  </div>
                  {v.note && (
                    <div className="mt-1 line-clamp-2 break-words text-[11px] text-slate-600" title={v.note}>
                      {v.note}
                    </div>
                  )}
                  {v.summary && v.summary !== v.note && v.note !== "首次生成" && v.summary !== "首次生成" && (
                    <div className="mt-0.5 break-words text-[11px] text-slate-400" title={v.summary}>
                      {v.summary}
                    </div>
                  )}
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-slate-400">
                    {v.changedModules.length > 0 ? <span>{`改动了：${changedLabels}`}</span> : <span>初始版本</span>}
                    {v.warnings.length > 0 && <span className="text-amber-600">{`提示 ${v.warnings.length} 条`}</span>}
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-1">
                    <button
                      type="button"
                      className="rounded-md border border-slate-200 px-2 py-0.5 text-[11px] text-slate-700 hover:border-brand-300 hover:text-brand-700 disabled:opacity-50"
                      onClick={() => (isCurrent ? onViewLatest() : onViewVersion(v.id))}
                      disabled={busy}
                    >
                      {isViewing ? "查看中" : "查看"}
                    </button>
                    <button
                      type="button"
                      className="inline-flex items-center gap-0.5 rounded-md border border-slate-200 px-2 py-0.5 text-[11px] text-slate-700 hover:border-brand-300 hover:text-brand-700 disabled:opacity-50"
                      onClick={() => onComparePrev(v.id)}
                      disabled={busy || v.source === "initial" || v.source === "initial_partial" || !prevExists}
                      title={
                        !prevExists || v.versionNo === 1 ? "首次生成版本没有上一版本可对比" : `对比 v${v.versionNo - 1} 与 v${v.versionNo}`
                      }
                    >
                      <IconCompare size={11} /> 对比
                    </button>
                    {!isCurrent && (
                      <button
                        type="button"
                        className="inline-flex items-center gap-0.5 rounded-md border border-slate-200 px-2 py-0.5 text-[11px] text-slate-700 hover:border-amber-300 hover:text-amber-700 disabled:opacity-50"
                        onClick={() => setConfirmRestore(v)}
                        disabled={busy}
                      >
                        <IconRotateCcw size={11} /> 恢复
                      </button>
                    )}
                    <button
                      type="button"
                      className="rounded-md border border-slate-200 px-2 py-0.5 text-[11px] text-slate-700 hover:border-brand-300 hover:text-brand-700 disabled:opacity-50"
                      onClick={() => onRun(v.id, v.versionNo)}
                      disabled={busy}
                      title="基于该版本发起试跑"
                    >
                      试跑
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {versions.length > limit && !expanded && (
          <div className="mt-2 text-center">
            <button type="button" className="text-xs text-brand-700 underline hover:text-brand-800" onClick={() => setExpanded(true)}>
              {`展开全部 ${versions.length} 个版本（仅展示最近 ${LIMITS.maxVersionsPerSession} 个）`}
            </button>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={!!confirmRestore}
        title="恢复历史版本"
        message={
          <div>
            <p>
              将把 <strong>v{confirmRestore?.versionNo}</strong> 的内容恢复为当前版本（会创建新版本 v
              {Math.max(0, ...versions.map((x) => x.versionNo)) + 1}，历史版本都会保留）。是否继续？
            </p>
            {confirmRestore?.incomplete && (
              <p className="mt-2 text-amber-700">提示：该版本生成不完整，恢复后仍会保留“不完整”标记，部分模块可能缺失。</p>
            )}
          </div>
        }
        confirmText="确认恢复"
        onCancel={() => setConfirmRestore(null)}
        onConfirm={() => {
          const t = confirmRestore;
          setConfirmRestore(null);
          if (t) onRestore(t);
        }}
      />
    </div>
  );
}
