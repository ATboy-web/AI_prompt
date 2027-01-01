/** 首次启动的多步新手引导弹窗（可跳过、可上一步/下一步，关闭后不再自动弹出；可在帮助中心重看） */
import { useEffect, useState } from "react";
import { Modal, Button } from "../common";
import { IconSparkle, IconBook, IconWand, IconSettings, IconShield, IconInfo, IconList, IconSearch } from "../Icons";
import { TOUR_STEPS, pickL } from "../../lib/helpContent";
import { useI18n } from "../../lib/i18n";
import { useUiStore } from "../../lib/uiStore";
import { DraftKeys, lsGet, lsSet } from "../../lib/storage";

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

export function GuidedTour() {
  const open = useUiStore((s) => s.tourOpen);
  const closeTour = useUiStore((s) => s.closeTour);
  const { lang } = useI18n();
  const [step, setStep] = useState(0);

  useEffect(() => {
    if (open) setStep(0);
  }, [open]);

  const finish = () => {
    lsSet(DraftKeys.helpSeen, true);
    closeTour();
  };

  const total = TOUR_STEPS.length;
  const current = TOUR_STEPS[Math.min(step, total - 1)];
  const Icon = ICONS[current.icon];
  const isLast = step >= total - 1;

  return (
    <Modal
      open={open}
      onClose={finish}
      title={
        <span className="inline-flex items-center gap-2">
          <IconSparkle size={17} /> {lang === "en" ? "Quick tour" : "新手引导"}
          <span className="text-xs font-normal text-slate-400">
            {lang === "en" ? `Step ${step + 1} of ${total}` : `第 ${step + 1}/${total} 步`}
          </span>
        </span>
      }
      size="md"
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <Button size="sm" variant="ghost" onClick={finish}>
            {lang === "en" ? "Skip tour" : "跳过引导"}
          </Button>
          <div className="flex items-center gap-2">
            <Button size="sm" disabled={step <= 0} onClick={() => setStep((s) => Math.max(0, s - 1))}>
              {lang === "en" ? "Previous" : "上一步"}
            </Button>
            {isLast ? (
              <Button size="sm" variant="primary" onClick={finish}>
                {lang === "en" ? "Get started" : "开始使用"}
              </Button>
            ) : (
              <Button size="sm" variant="primary" onClick={() => setStep((s) => Math.min(total - 1, s + 1))}>
                {lang === "en" ? "Next" : "下一步"}
              </Button>
            )}
          </div>
        </div>
      }
    >
      <div data-no-i18n>
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
            <Icon size={20} />
          </span>
          <div className="min-w-0">
            <h3 className="text-base font-semibold text-slate-900">{pickL(current.title, lang)}</h3>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-600">{pickL(current.body, lang)}</p>
          </div>
        </div>
        {current.tips && current.tips.length > 0 && (
          <ul className="mt-3 space-y-1.5 rounded-lg bg-slate-50 px-3 py-2.5">
            {current.tips.map((tip, i) => (
              <li key={i} className="flex gap-1.5 text-xs leading-relaxed text-slate-600">
                <span className="mt-[6px] h-1 w-1 shrink-0 rounded-full bg-brand-500" aria-hidden="true" />
                <span>{pickL(tip, lang)}</span>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-4 flex items-center gap-1.5" aria-hidden="true">
          {TOUR_STEPS.map((_, i) => (
            <span key={i} className={`h-1.5 rounded-full transition-all ${i === step ? "w-5 bg-brand-600" : "w-1.5 bg-slate-200"}`} />
          ))}
        </div>
      </div>
    </Modal>
  );
}

/** 启动时自动弹出引导（仅首次；localStorage 标记已看过则不再弹出） */
export function AutoTourOnce() {
  const openTour = useUiStore((s) => s.openTour);
  useEffect(() => {
    let seen = false;
    try {
      seen = lsGet<boolean>(DraftKeys.helpSeen, false) === true;
    } catch {
      seen = true;
    }
    if (!seen) {
      const t = setTimeout(() => openTour(), 350);
      return () => clearTimeout(t);
    }
  }, [openTour]);
  return null;
}
