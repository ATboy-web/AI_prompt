/** 流式生成视图（status=generating）：步骤条、骨架屏、流式文本按模块增量渲染、停止生成、搜索步骤提示 */
import { useEffect, useMemo, useRef, useState } from "react";
import { MODULE_KEYS, standardTitle, type ModuleKey } from "../../../shared/structure";
import { Banner, Button } from "../common";
import { IconStop, IconGlobe } from "../Icons";

export interface SearchStep {
  queries: string[];
  provider: string;
  done: number;
  total: number;
  resultsCount: number;
  status?: string | null;
  sourcesCount?: number;
}

export function GeneratingView({
  streamText,
  streamStatus,
  search,
  elapsedMs,
  onStop,
  onCancelReady,
  title,
}: {
  streamText: string;
  streamStatus: "connecting" | "streaming" | "stopping" | "error";
  search: SearchStep | null;
  elapsedMs: number;
  onStop: () => void;
  onCancelReady?: () => void;
  title?: string;
}) {
  const [follow, setFollow] = useState(true);
  const scrollRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  // 从 streamText 增量解析已出现的模块标题
  const modules = useMemo(() => {
    const text = streamText ?? "";
    const lines = text.split("\n");
    const sections: Array<{ key: ModuleKey | null; title: string; body: string; index: number }> = [];
    let cur: { key: ModuleKey | null; title: string; body: string; index: number; raw: ModuleKey | null } | null = null;
    const re = /^##\s*(\d+)\s*[.、．]\s*(.+?)\s*$/;
    for (const line of lines) {
      const m = re.exec(line);
      if (m) {
        if (cur) sections.push(cur);
        const no = Number(m[1]);
        const key = no >= 1 && no <= 8 ? MODULE_KEYS[no - 1] : null;
        cur = { key, title: line.replace(/^##\s*/, ""), body: "", index: no, raw: key };
      } else if (cur) {
        cur.body += line + "\n";
      }
    }
    if (cur) sections.push(cur);
    return sections.map((s) => ({ ...s, body: s.body.trim() }));
  }, [streamText]);

  const currentIndex = modules.length > 0 ? modules[modules.length - 1].index : 0;
  const totalStarted = modules.length;

  // 自动跟随滚动（用户上滚超过 80px 停止跟随）
  useEffect(() => {
    if (!follow) return;
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [streamText, follow]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    setFollow(dist < 80);
  };

  const step = streamStatus === "streaming" ? 2 : 1;

  return (
    <div className="mx-auto flex h-full w-full max-w-4xl flex-col">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="truncate text-base font-semibold text-slate-900">{title || "正在生成提示词"}</h1>
            <span className="shrink-0 rounded-full bg-brand-50 px-2 py-0.5 text-xs font-medium text-brand-700">
              {streamStatus === "stopping"
                ? "正在保存已生成内容…"
                : streamStatus === "connecting"
                  ? "正在构思提示词结构…"
                  : `正在生成：第 ${Math.max(1, Math.min(8, currentIndex || 1))}/8 个模块`}
            </span>
          </div>
          <div className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-400">
            <span className={step >= 1 ? "text-brand-700 font-medium" : ""}>① 需求已确认</span>
            <span>→</span>
            <span className={step >= 2 ? "text-brand-700 font-medium" : ""}>② 生成提示词</span>
            <span>→</span>
            <span>③ 完成</span>
            <span className="ml-2">已用时 {(elapsedMs / 1000).toFixed(1)}s</span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {onCancelReady && streamStatus !== "streaming" && (
            <Button variant="ghost" size="sm" onClick={onCancelReady}>
              重新考虑一下
            </Button>
          )}
          <Button
            variant="danger"
            size="sm"
            icon={<IconStop size={13} />}
            onClick={onStop}
            disabled={streamStatus === "stopping"}
            loading={streamStatus === "stopping"}
          >
            停止生成
          </Button>
        </div>
      </div>

      {search && (search.status !== "done" || search.sourcesCount === undefined || search.queries.length > 0) && (
        <div className="mb-3">
          <Banner tone={search.status === "failed" ? "warning" : "info"}>
            <span className="inline-flex flex-wrap items-center gap-1.5">
              <IconGlobe size={14} />
              {search.status === "failed" ? (
                <span>联网搜索失败，已跳过外部资料继续生成</span>
              ) : search.status === "done" ? (
                <span>
                  {`联网搜索完成：参考 ${search.sourcesCount ?? search.resultsCount} 条外部资料（${search.queries.slice(0, 2).join("、")}…）`}
                </span>
              ) : (
                <span>
                  正在搜索：{search.queries.length > 0 ? search.queries.slice(0, 2).join("、") : "规划查询词…"}
                  {search.total > 1
                    ? `（${search.done}/${search.total}，已命中 ${search.resultsCount} 条）`
                    : search.resultsCount > 0
                      ? `（已命中 ${search.resultsCount} 条）`
                      : ""}
                </span>
              )}
            </span>
          </Banner>
        </div>
      )}

      <div
        ref={scrollRef}
        onScroll={onScroll}
        className="min-h-0 flex-1 overflow-y-auto rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5"
      >
        {streamStatus === "connecting" && streamText.length === 0 ? (
          <div className="space-y-3">
            <div className="text-sm text-slate-500">正在构思提示词结构，马上就好…</div>
            {MODULE_KEYS.map((k, i) => (
              <div key={k} className="animate-pulse rounded-xl border border-slate-100 bg-slate-50/70 p-3">
                <div className="flex items-center justify-between">
                  <div className="h-4 w-40 rounded bg-slate-200" />
                  <div className="h-3 w-10 rounded bg-slate-200" />
                </div>
                <div className="mt-2.5 space-y-1.5">
                  <div className="h-3 w-11/12 rounded bg-slate-200/80" />
                  <div className="h-3 w-3/4 rounded bg-slate-200/80" />
                </div>
                <span className="sr-only">{`模块 ${i + 1} 占位`}</span>
              </div>
            ))}
            {elapsedMs > 15000 && <div className="text-xs text-amber-600">首次生成较慢，若超过 15 秒首字超时会自动重试一次…</div>}
          </div>
        ) : (
          <div className="space-y-3">
            {modules.length === 0 && streamText.length > 0 && (
              <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-slate-700">{streamText}</pre>
            )}
            {modules.map((m, idx) => {
              const isLast = idx === modules.length - 1 && streamStatus === "streaming";
              const titleText = m.key
                ? standardTitle(m.key, /[\u4e00-\u9fff]/.test(m.title) ? "zh-CN" : "en").replace(/^\d+\.\s*/, `${m.index}. `)
                : m.title;
              void titleText;
              return (
                <div key={idx} className="rounded-xl border border-slate-200 bg-white p-3.5 animate-fade-in">
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-slate-900">{m.title}</span>
                    <span className="shrink-0 text-[11px] text-slate-400">{`${m.body.replace(/\s/g, "").length} 字`}</span>
                  </div>
                  <pre
                    className={`whitespace-pre-wrap break-words font-sans text-sm leading-relaxed text-slate-700 ${isLast ? "stream-cursor" : ""}`}
                  >
                    {m.body || (isLast ? "" : "…")}
                  </pre>
                </div>
              );
            })}
            {/* 未开始的模块骨架 */}
            {modules.length > 0 && modules.length < 8 && streamStatus === "streaming" && (
              <div className="space-y-2">
                {MODULE_KEYS.slice(Math.min(8, totalStarted)).map((k) => (
                  <div key={k} className="rounded-xl border border-dashed border-slate-200 bg-slate-50/50 p-3">
                    <div className="flex items-center justify-between text-xs text-slate-400">
                      <span>待生成模块</span>
                      <span className="h-3 w-10 animate-pulse rounded bg-slate-200" />
                    </div>
                  </div>
                ))}
              </div>
            )}
            <div ref={bottomRef} className="h-1" />
          </div>
        )}
      </div>
      {!follow && (
        <div className="relative">
          <button
            type="button"
            className="absolute -top-10 right-4 rounded-full border border-slate-200 bg-white px-3 py-1 text-xs text-slate-600 shadow-sm hover:bg-slate-50"
            onClick={() => {
              setFollow(true);
              bottomRef.current?.scrollIntoView({ block: "end" });
            }}
          >
            回到底部
          </button>
        </div>
      )}
    </div>
  );
}
