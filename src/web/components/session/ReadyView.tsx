/** 待生成视图（status=ready）：展示已确认信息摘要，可开始生成 / 返回修改 / 联网搜索开关 */
import type { Brief, Session } from "../../../shared/types";
import { Banner, Button } from "../common";
import { IconSparkle, IconGlobe, IconEdit } from "../Icons";

export function ReadyView({
  session,
  brief,
  searchWarning,
  onGenerate,
  onModifyRaw,
  onToggleSearch,
  onOpenSearchSettings,
}: {
  session: Session;
  brief: Brief | null;
  searchWarning?: string | null;
  onGenerate: () => void;
  onModifyRaw: () => void;
  onToggleSearch: (enabled: boolean) => void;
  onOpenSearchSettings: () => void;
}) {
  return (
    <div className="mx-auto w-full max-w-2xl space-y-4">
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold text-slate-900">信息已确认，点击开始生成</h1>
            <p className="mt-0.5 text-sm text-slate-500">系统会按固定 8 模块结构生成提示词；生成中可随时停止并保存已生成部分。</p>
          </div>
          <span className="shrink-0 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700">
            信息充分度 {brief ? "已就绪" : "已确认"}
          </span>
        </div>

        <div className="mt-4 rounded-xl bg-slate-50 p-3.5">
          <div className="mb-1 text-xs font-medium text-slate-500">你的原始需求</div>
          <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-800" data-no-i18n>
            {session.rawInput}
          </p>
        </div>

        {brief && brief.assumptions.length > 0 && (
          <div className="mt-3 rounded-xl border border-amber-100 bg-amber-50/60 p-3">
            <div className="mb-1 text-xs font-semibold text-amber-800">以下内容将按默认/假设处理（可在之后的手动编辑或指令修改中调整）</div>
            <ul className="list-disc space-y-0.5 pl-4 text-xs leading-relaxed text-amber-900">
              {brief.assumptions.map((a, i) => (
                <li key={i}>{a}</li>
              ))}
            </ul>
          </div>
        )}

        {searchWarning && (
          <div className="mt-3">
            <Banner
              tone="warning"
              action={
                <Button size="sm" onClick={onOpenSearchSettings}>
                  去配置搜索
                </Button>
              }
            >
              {searchWarning}
            </Banner>
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2">
          <div className="flex items-center gap-2 text-sm text-slate-700">
            <IconGlobe size={16} className="text-slate-400" />
            <span>联网搜索</span>
            <button
              type="button"
              role="switch"
              aria-checked={session.searchEnabled}
              aria-label="联网搜索开关"
              onClick={() => onToggleSearch(!session.searchEnabled)}
              className={`relative inline-flex h-[18px] w-8 items-center rounded-full transition-colors ${session.searchEnabled ? "bg-brand-600" : "bg-slate-300"}`}
            >
              <span
                className={`inline-block h-3 w-3 transform rounded-full bg-white shadow transition-transform ${session.searchEnabled ? "translate-x-[15px]" : "translate-x-[3px]"}`}
              />
            </button>
            <span className="text-xs text-slate-400">{session.searchEnabled ? "生成时会检索资料并作为外部资料注入" : "关"}</span>
          </div>
          <button
            type="button"
            className="text-xs text-brand-700 underline underline-offset-2 hover:text-brand-800"
            onClick={onOpenSearchSettings}
          >
            搜索设置
          </button>
        </div>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
          <Button variant="ghost" icon={<IconEdit size={14} />} onClick={onModifyRaw}>
            修改原始需求
          </Button>
          <Button variant="primary" size="lg" icon={<IconSparkle size={16} />} onClick={onGenerate}>
            开始生成
          </Button>
        </div>
      </div>
    </div>
  );
}
