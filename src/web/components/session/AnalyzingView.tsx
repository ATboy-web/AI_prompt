/** 分析中视图：步骤指示器、分阶段提示、取消返回修改 */
import React, { useEffect, useState } from "react";
import type { Session } from "../../../shared/types";
import { Button } from "../common";
import { IconArrowLeft } from "../Icons";
import { Spinner } from "../common";

export function AnalyzingView({ session, onCancel }: { session: Session; onCancel: () => void }) {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const started = Date.now();
    const t = setInterval(() => setElapsed(Date.now() - started), 500);
    return () => clearInterval(t);
  }, []);

  const steps = [
    { label: "理解需求", done: elapsed > 800, active: elapsed <= 800 },
    { label: "评估信息", done: elapsed > 2200, active: elapsed > 800 && elapsed <= 2200 },
    { label: "组织问题", done: false, active: elapsed > 2200 },
  ];
  const seconds = Math.floor(elapsed / 1000);

  return (
    <div className="mx-auto w-full max-w-2xl">
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold text-slate-900">正在评估你的需求</h1>
            <p className="mt-0.5 text-sm text-slate-500">信息充分会直接开始生成；信息不足才会问你几个带选项的小问题。</p>
          </div>
          <Button variant="ghost" size="sm" icon={<IconArrowLeft size={14} />} onClick={onCancel}>
            返回修改
          </Button>
        </div>

        <div className="mt-5 flex items-center gap-2" aria-label="分析进度">
          {steps.map((s, i) => (
            <React.Fragment key={s.label}>
              <div
                className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${s.done ? "bg-emerald-50 text-emerald-700" : s.active ? "bg-brand-50 text-brand-700" : "bg-slate-100 text-slate-400"}`}
              >
                {s.active && <Spinner size={11} />}
                <span>
                  {i + 1}. {s.label}
                </span>
              </div>
              {i < steps.length - 1 && <span className={`h-px flex-1 ${s.done ? "bg-emerald-200" : "bg-slate-200"}`} />}
            </React.Fragment>
          ))}
        </div>

        <div className="mt-5 rounded-xl bg-slate-50 p-3.5">
          <div className="mb-1 text-xs font-medium text-slate-500">你的原始需求</div>
          <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-800" data-no-i18n>
            {session.rawInput}
          </p>
        </div>

        <div className="mt-4 flex items-center gap-2 text-sm text-slate-500" role="status" aria-live="polite">
          <Spinner size={15} className="text-brand-600" />
          <span>
            {elapsed < 3000
              ? "正在评估信息完整度…"
              : seconds >= 15
                ? "首次分析较慢，请稍候（模型思考中）…"
                : `正在评估信息完整度…（已用时 ${seconds}s）`}
          </span>
        </div>
        <p className="mt-2 text-xs text-slate-400">分析阶段允许关闭或刷新页面，下次打开会恢复到对应状态。</p>
      </div>
    </div>
  );
}
