/** 使用帮助中心：分节导航 + 搜索 + 新手引导入口（中英双语，内容来自 helpContent.ts） */
import { useEffect, useMemo, useState } from "react";
import { Button, Modal, inputCls } from "../common";
import { IconSparkle, IconBook, IconWand, IconSettings, IconShield, IconInfo, IconList, IconSearch, IconPlay } from "../Icons";
import { HELP_SECTIONS, pickL, type HelpSection } from "../../lib/helpContent";
import { useI18n } from "../../lib/i18n";
import { useUiStore } from "../../lib/uiStore";

const ICONS = {
  sparkle: IconSparkle,
  book: IconBook,
  wand: IconWand,
  settings: IconSettings,
  shield: IconShield,
  info: IconInfo,
  list: IconList,
  search: IconSearch,
} as const;

function matches(section: HelpSection, query: string, lang: "zh-CN" | "en"): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const parts: string[] = [pickL(section.title, lang), section.intro ? pickL(section.intro, lang) : ""];
  for (const g of section.groups ?? []) {
    if (g.heading) parts.push(pickL(g.heading, lang));
    for (const it of g.items) parts.push(pickL(it, lang));
  }
  return parts.join(" ").toLowerCase().includes(q);
}

export function HelpCenter() {
  const open = useUiStore((s) => s.helpOpen);
  const closeHelp = useUiStore((s) => s.closeHelp);
  const openTour = useUiStore((s) => s.openTour);
  const { lang } = useI18n();
  const [query, setQuery] = useState("");
  const [activeId, setActiveId] = useState(HELP_SECTIONS[0]?.id ?? "start");

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveId(HELP_SECTIONS[0]?.id ?? "start");
    }
  }, [open]);

  const filtered = useMemo(() => HELP_SECTIONS.filter((s) => matches(s, query, lang)), [query, lang]);
  const active = filtered.find((s) => s.id === activeId) ?? filtered[0] ?? null;

  const text = {
    title: lang === "en" ? "Help Center" : "帮助中心",
    search: lang === "en" ? "Search help" : "搜索帮助",
    replay: lang === "en" ? "Replay quick tour" : "重新查看引导",
    close: lang === "en" ? "Close" : "关闭",
    empty: lang === "en" ? "No matching help topics. Try another keyword." : "没有匹配的帮助内容，换个关键词试试。",
  };
  const pickLabel = (zh: string, en: string) => (lang === "en" ? en : zh);

  return (
    <Modal
      open={open}
      onClose={closeHelp}
      title={
        <span className="inline-flex items-center gap-2">
          <IconBook size={17} /> {text.title}
        </span>
      }
      size="lg"
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <Button size="sm" onClick={openTour} icon={<IconPlay size={13} />}>
            {text.replay}
          </Button>
          <Button variant="primary" size="sm" onClick={closeHelp}>
            {text.close}
          </Button>
        </div>
      }
    >
      <div className="grid gap-3 sm:grid-cols-[190px_1fr]">
        <div>
          <div className="relative">
            <IconSearch size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              className={`${inputCls} !pl-8 text-xs`}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={text.search}
              aria-label={text.search}
            />
          </div>
          <nav className="mt-2 space-y-1" aria-label={text.title}>
            {filtered.map((s) => {
              const Icon = ICONS[s.icon];
              const isActive = active?.id === s.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setActiveId(s.id)}
                  aria-current={isActive ? "page" : undefined}
                  className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors ${
                    isActive ? "bg-brand-50 font-medium text-brand-700" : "text-slate-600 hover:bg-slate-100"
                  }`}
                >
                  <Icon size={14} />
                  <span className="min-w-0 flex-1 truncate">{pickL(s.title, lang)}</span>
                </button>
              );
            })}
          </nav>
        </div>
        <div className="min-h-[280px] rounded-xl border border-slate-200 bg-slate-50/60 p-3 sm:p-4" data-no-i18n>
          {!active ? (
            <p className="py-12 text-center text-sm text-slate-500">{text.empty}</p>
          ) : (
            <article>
              <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                {(() => {
                  const Icon = ICONS[active.icon];
                  return <Icon size={16} />;
                })()}
                {pickL(active.title, lang)}
              </h3>
              {active.intro && <p className="mt-2 text-[13px] leading-relaxed text-slate-600">{pickL(active.intro, lang)}</p>}
              <div className="mt-3 space-y-3">
                {(active.groups ?? []).map((g, gi) => (
                  <div key={gi}>
                    {g.heading && <div className="mb-1 text-xs font-medium text-slate-700">{pickL(g.heading, lang)}</div>}
                    <ul className="space-y-1.5">
                      {g.items.map((it, ii) => (
                        <li key={ii} className="flex gap-1.5 text-[13px] leading-relaxed text-slate-600">
                          <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-brand-500" aria-hidden="true" />
                          <span>{pickL(it, lang)}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
              {active.id === "start" && (
                <div className="mt-4">
                  <Button size="sm" variant="primary" onClick={openTour} icon={<IconSparkle size={13} />}>
                    {pickLabel("查看新手引导", "Start quick tour")}
                  </Button>
                </div>
              )}
            </article>
          )}
        </div>
      </div>
    </Modal>
  );
}

/** 顶部栏的「使用帮助」按钮 */
export function HelpButton({ compact = false }: { compact?: boolean }) {
  const openHelp = useUiStore((s) => s.openHelp);
  const { lang } = useI18n();
  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={openHelp}
      icon={<IconBook size={15} />}
      aria-label={lang === "en" ? "Open Help" : "打开帮助"}
      title={lang === "en" ? "Open Help" : "使用帮助"}
    >
      {compact ? "" : lang === "en" ? "Help" : "使用帮助"}
    </Button>
  );
}
