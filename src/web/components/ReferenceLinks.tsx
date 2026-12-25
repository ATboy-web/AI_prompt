/** 参考资源导航折叠区（F14）与图像提示词入口说明 */
import { useState } from "react";
import { REFERENCE_CATEGORIES, REFERENCE_LINKS, type ReferenceLink } from "../data/reference-links";
import { DraftKeys, lsGet, lsSet } from "../lib/storage";
import { Collapsible } from "./common";
import { IconExternal, IconBook } from "./Icons";

function openExternal(url: string, isImage = false) {
  if (isImage && !window.confirm("将跳转至第三方站点（非本产品能力）。是否继续？")) return;
  const target = /^https:\/\//.test(url) ? url : "#";
  if (target === "#") return;
  const w = window.open(target, "_blank", "noopener,noreferrer");
  if (w) {
    try {
      w.opener = null;
    } catch {
      /* ignore */
    }
  }
}

export function ReferenceLinksPanel() {
  const [hidden, setHidden] = useState<boolean>(() => lsGet(DraftKeys.referenceHidden, false));
  const [filter, setFilter] = useState<string>("all");

  if (hidden) {
    return (
      <div className="text-center text-xs text-slate-400">
        已隐藏参考资源导航 ·{" "}
        <button
          type="button"
          className="underline hover:text-slate-600"
          onClick={() => {
            lsSet(DraftKeys.referenceHidden, false);
            setHidden(false);
          }}
        >
          重新显示
        </button>
      </div>
    );
  }

  const list = filter === "all" ? REFERENCE_LINKS : REFERENCE_LINKS.filter((l) => l.category === filter);

  return (
    <Collapsible
      title={
        <span className="inline-flex items-center gap-1.5">
          <IconBook size={15} />
          更多提示词资源（第三方外链导航）
        </span>
      }
      right={
        <button
          type="button"
          className="text-xs text-slate-400 hover:text-slate-600"
          onClick={(e) => {
            e.stopPropagation();
            lsSet(DraftKeys.referenceHidden, true);
            setHidden(true);
          }}
        >
          隐藏
        </button>
      }
    >
      <div className="space-y-3">
        <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs leading-relaxed text-slate-500">
          以上为第三方站点，与本产品无隶属关系；内容与可用性由站点自行维护。本清单仅做分类外链导航（不抓取、不缓存、不代理任何第三方内容），核对日期
          2026-12-24。
        </p>
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => setFilter("all")}
            className={`rounded-full px-2.5 py-1 text-xs ${filter === "all" ? "bg-brand-600 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"}`}
          >
            全部（{REFERENCE_LINKS.length}）
          </button>
          {REFERENCE_CATEGORIES.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => setFilter(c.id)}
              className={`rounded-full px-2.5 py-1 text-xs ${filter === c.id ? "bg-brand-600 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"}`}
            >
              {c.label}
            </button>
          ))}
        </div>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {list.map((l) => (
            <ReferenceCard key={l.id} link={l} />
          ))}
        </div>
      </div>
    </Collapsible>
  );
}

function ReferenceCard({ link }: { link: ReferenceLink }) {
  const cat = REFERENCE_CATEGORIES.find((c) => c.id === link.category)?.label ?? "";
  const isImage = link.category === "image_prompt";
  return (
    <div className="flex flex-col justify-between gap-2 rounded-lg border border-slate-200 bg-white p-2.5">
      <div>
        <div className="flex items-start justify-between gap-2">
          <span className="text-sm font-medium text-slate-800">{link.name}</span>
          <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">{cat}</span>
        </div>
        <p className="mt-1 text-xs leading-relaxed text-slate-500">{link.purpose}</p>
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-[10px] text-slate-400" title={link.url}>
          {new URL(link.url).hostname}
        </span>
        <button
          type="button"
          onClick={() => openExternal(link.url, isImage)}
          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-200 px-2 py-0.5 text-xs text-slate-600 hover:border-brand-300 hover:text-brand-700"
          rel="noopener noreferrer"
        >
          访问
          <IconExternal size={11} />
        </button>
      </div>
    </div>
  );
}
