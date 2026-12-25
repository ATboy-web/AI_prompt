/** 版本对比弹窗：任意两个版本并排 diff、仅显示有差异模块开关、覆盖任意版本选择 */
import { useEffect, useMemo, useState } from "react";
import type { CompareResponse, VersionSummary } from "../../../shared/types";
import { api, describeError } from "../../lib/api";
import { Banner, Button, Modal, Spinner, inputCls } from "../common";
import { IconCompare } from "../Icons";

export function CompareModal({
  open,
  sessionId,
  versions,
  initialBaseId,
  initialTargetId,
  onClose,
}: {
  open: boolean;
  sessionId: string;
  versions: VersionSummary[];
  initialBaseId?: string | null;
  initialTargetId?: string | null;
  onClose: () => void;
}) {
  // 默认：base = 上一版本，target = 当前所选版本
  const defaultTarget = initialTargetId ?? versions[0]?.id ?? null;
  const defaultTargetNo = versions.find((v) => v.id === defaultTarget)?.versionNo ?? versions[0]?.versionNo ?? 1;
  const defaultBase =
    initialBaseId ?? versions.find((v) => v.versionNo === defaultTargetNo - 1)?.id ?? versions[versions.length - 1]?.id ?? null;

  const [baseId, setBaseId] = useState<string | null>(defaultBase);
  const [targetId, setTargetId] = useState<string | null>(defaultTarget);
  const [onlyDiff, setOnlyDiff] = useState(true);
  const [data, setData] = useState<CompareResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setBaseId(defaultBase);
    setTargetId(defaultTarget);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialBaseId, initialTargetId]);

  useEffect(() => {
    if (!open || !baseId || !targetId) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .compareVersions(sessionId, baseId, targetId)
      .then((r) => {
        if (!cancelled) setData(r);
      })
      .catch((e) => {
        if (!cancelled) setError(describeError(e).message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, sessionId, baseId, targetId]);

  const modules = useMemo(() => {
    if (!data) return [];
    return onlyDiff ? data.modules.filter((m) => m.status !== "unchanged") : data.modules;
  }, [data, onlyDiff]);

  const sameVersion = baseId && targetId && baseId === targetId;
  const ok = open;

  return (
    <Modal
      open={ok}
      onClose={onClose}
      title={
        <span className="flex items-center gap-1.5">
          <IconCompare size={17} /> 版本对比
        </span>
      }
      size="xl"
      footer={<Button onClick={onClose}>关闭</Button>}
    >
      <div className="space-y-3">
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="block text-xs">
            <span className="mb-1 block font-medium text-slate-600">旧版本（base）</span>
            <select className={inputCls} value={baseId ?? ""} onChange={(e) => setBaseId(e.target.value)}>
              {versions.map((v) => (
                <option key={v.id} value={v.id}>
                  v{v.versionNo} · {v.note || v.source}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-xs">
            <span className="mb-1 block font-medium text-slate-600">新版本（target）</span>
            <select className={inputCls} value={targetId ?? ""} onChange={(e) => setTargetId(e.target.value)}>
              {versions.map((v) => (
                <option key={v.id} value={v.id}>
                  v{v.versionNo} · {v.note || v.source}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-600">
            <input
              type="checkbox"
              className="h-4 w-4 rounded border-slate-300 text-brand-600"
              checked={onlyDiff}
              onChange={(e) => setOnlyDiff(e.target.checked)}
            />
            仅显示有差异的模块
          </label>
          {data && !loading && (
            <span className="text-xs text-slate-500">
              {data.identical
                ? "内容完全一致"
                : `新增 ${data.summary.added} 行 · 删除 ${data.summary.removed} 行 · 差异模块 ${data.summary.changedModules.length} 个${data.summary.charsBase != null && data.summary.charsTarget != null ? ` · 篇幅 ${data.summary.charsBase} → ${data.summary.charsTarget} 字` : ""}`}
            </span>
          )}
        </div>

        {error && <Banner tone="error">{error}</Banner>}
        {sameVersion && <Banner tone="info">两侧选择了同一版本，内容完全一致。</Banner>}

        {loading ? (
          <div className="flex items-center justify-center gap-2 py-10 text-sm text-slate-500">
            <Spinner size={16} className="text-brand-600" /> 正在计算差异…
          </div>
        ) : data ? (
          <div className="space-y-3">
            {!data.identical && data.summary.details && data.summary.details.length > 0 && (
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3" aria-label="语义化变更摘要">
                <div className="mb-1.5 flex flex-wrap items-center gap-2 text-xs font-medium text-slate-700">
                  <IconCompare size={14} /> 语义化变更摘要（自动推断，供快速理解改了什么）
                  {data.summary.toneShift && (
                    <span className="rounded bg-violet-50 px-1.5 py-0.5 text-[10px] font-normal text-violet-700">
                      语气：{data.summary.toneShift}
                    </span>
                  )}
                </div>
                <ul className="space-y-1 text-xs text-slate-600">
                  {data.summary.details.map((d) => (
                    <li key={d.key} className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="font-medium text-slate-800">{d.title.replace(/^\d+\.\s*/, "")}</span>
                      {d.kinds.map((k) => (
                        <span key={k} className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] text-amber-800">
                          {k}
                        </span>
                      ))}
                      <span className="text-slate-500">{d.brief}</span>
                      {d.placeholdersAdded.length > 0 && (
                        <span className="text-[10px] text-emerald-700">
                          新增占位符：{d.placeholdersAdded.map((p) => `{{${p}}}`).join("、")}
                        </span>
                      )}
                      {d.placeholdersRemoved.length > 0 && (
                        <span className="text-[10px] text-red-600">
                          移除占位符：{d.placeholdersRemoved.map((p) => `{{${p}}}`).join("、")}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {data.identical && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-sm text-emerald-800">
                v{data.base.versionNo} 与 v{data.target.versionNo} 内容完全一致。
              </div>
            )}
            {!data.identical && modules.length === 0 && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-6 text-center text-sm text-slate-500">
                {onlyDiff ? "两个版本只有格式/空行差异，没有模块内容差异；取消“仅显示有差异的模块”可查看全文。" : "无可展示内容"}
              </div>
            )}
            {modules.map((m) => {
              const diffLines = m.lines.filter((l) => l.type !== "equal");
              const added = diffLines.filter((l) => l.type === "insert").length;
              const removed = diffLines.filter((l) => l.type === "delete").length;
              return (
                <div
                  key={m.key}
                  className={`overflow-hidden rounded-xl border ${m.status === "unchanged" ? "border-slate-200" : "border-amber-200"}`}
                >
                  <div
                    className={`flex flex-wrap items-center gap-2 px-3 py-2 text-sm font-medium ${m.status === "unchanged" ? "bg-slate-50 text-slate-600" : "bg-amber-50/70 text-slate-800"}`}
                  >
                    <span>{m.title}</span>
                    {m.status === "unchanged" ? (
                      <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">无变化</span>
                    ) : (
                      <>
                        <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">已修改</span>
                        <span className="text-[11px] font-normal text-emerald-700">+{added} 行</span>
                        <span className="text-[11px] font-normal text-red-600">-{removed} 行</span>
                        {(() => {
                          const det = data.summary?.details?.find((x) => x.key === m.key);
                          if (!det) return null;
                          return (
                            <>
                              <span className="rounded bg-white px-1.5 py-0.5 text-[10px] font-normal text-slate-600">
                                字数 {det.charsBase} → {det.charsTarget}（{det.charDelta >= 0 ? "+" : ""}
                                {det.charDelta}）
                              </span>
                              {det.kinds.map((k) => (
                                <span key={k} className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-normal text-amber-800">
                                  {k}
                                </span>
                              ))}
                            </>
                          );
                        })()}
                      </>
                    )}
                    {m.status === "only_base" && <span className="text-[10px] text-red-600">仅旧版本有</span>}
                    {m.status === "only_target" && <span className="text-[10px] text-emerald-700">仅新版本有</span>}
                  </div>
                  {m.status !== "unchanged" ? (
                    <div className="divide-y divide-slate-100 bg-white font-mono text-[12px] leading-relaxed">
                      {m.lines.map((l, i) => (
                        <div
                          key={i}
                          className={`flex gap-2 px-3 py-0.5 ${l.type === "insert" ? "bg-emerald-50" : l.type === "delete" ? "bg-red-50" : "bg-white"}`}
                        >
                          <span className="w-5 shrink-0 select-none text-right text-slate-400">
                            {l.type === "insert" ? "+" : l.type === "delete" ? "-" : " "}
                          </span>
                          <span className={`w-8 shrink-0 select-none text-right text-[10px] text-slate-400`}>{l.oldLineNo ?? ""}</span>
                          <span className={`w-8 shrink-0 select-none text-right text-[10px] text-slate-400`}>{l.newLineNo ?? ""}</span>
                          <span
                            className={`min-w-0 flex-1 whitespace-pre-wrap break-words ${l.type === "insert" ? "text-emerald-900" : l.type === "delete" ? "text-red-900" : "text-slate-600"}`}
                          >
                            {l.text || " "}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="px-3 py-2 text-xs text-slate-400">内容未改动（已折叠，取消“仅显示有差异的模块”并不可展开）</div>
                  )}
                </div>
              );
            })}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
