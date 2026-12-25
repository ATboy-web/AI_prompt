/** 追问卡片视图（F03）：QuestionCard（single / multiple / text）、跳过、撤销、全部跳过、补充说明、草稿保存 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { Analysis, Question, Session } from "../../../shared/types";
import { LIMITS } from "../../../shared/constants";
import { Banner, Button, inputCls } from "../common";
import { IconInfo, IconChevronDown, IconAlert, IconGlobe } from "../Icons";
import { ClarifyDraft, clearClarifyDraft, loadClarifyDraft, saveClarifyDraft } from "../../lib/storage";

type Answer = { kind: "option" | "multiple" | "text" | "other" | "skip"; value?: string; values?: string[]; otherText?: string };

interface Props {
  session: Session;
  analysis: Analysis;
  submitting: boolean;
  error?: string | null;
  searchWarning?: string | null;
  onSearchSuggestionClick?: () => void;
  onSubmit: (payload: {
    round: number;
    answers: Array<{ questionId: string; kind: Answer["kind"]; value?: string | string[]; values?: string[]; otherText?: string }>;
    extraNote: string;
  }) => void;
  onModifyRaw: () => void;
  onOpenSearchSettings?: () => void;
}

export function ClarifyView({
  session,
  analysis,
  submitting,
  error,
  searchWarning,
  onSearchSuggestionClick,
  onSubmit,
  onModifyRaw,
  onOpenSearchSettings,
}: Props) {
  const round = session.clarifyRound || analysis.round || 1;
  const questions = analysis.questions;
  // answers: per question -> { selectedValue(s) / text / skip / otherText }
  const [values, setValues] = useState<Record<string, string>>({});
  const [multi, setMulti] = useState<Record<string, string[]>>({});
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [otherTexts, setOtherTexts] = useState<Record<string, string>>({});
  const [skipped, setSkipped] = useState<Record<string, boolean>>({});
  const [skippedDefaults, setSkippedDefaults] = useState<Record<string, string>>({});
  const [touched, setTouched] = useState<Set<string>>(new Set());
  const [extraNote, setExtraNote] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [showRestore, setShowRestore] = useState(false);
  const draftRef = useRef<ClarifyDraft | null>(null);
  const restoredRef = useRef(false);

  // 初始化默认值 & 恢复草稿（F11-06）
  useEffect(() => {
    const d = loadClarifyDraft(session.id);
    if (d && d.analysisId === analysis.id && d.round === round && !restoredRef.current) {
      draftRef.current = d;
      setShowRestore(true);
    }
    restoredRef.current = true;
  }, [session.id, analysis.id, round]);

  // 自动保存草稿（24h）；没有任何输入时不写入，避免误提示恢复草稿
  useEffect(() => {
    const answers = buildDraftAnswers();
    if (Object.keys(answers).length === 0 && !extraNote.trim()) return;
    const d: ClarifyDraft = { round, analysisId: analysis.id, answers, extraNote, savedAt: Date.now() };
    const t = setTimeout(() => saveClarifyDraft(session.id, d), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [values, multi, texts, otherTexts, skipped, extraNote, round, analysis.id, session.id]);

  const applyDraft = (d: ClarifyDraft) => {
    const v: Record<string, string> = {};
    const m: Record<string, string[]> = {};
    const t: Record<string, string> = {};
    const o: Record<string, string> = {};
    const s: Record<string, boolean> = {};
    for (const q of questions) {
      const a = d.answers[q.id];
      if (!a) continue;
      if (a.kind === "skip") s[q.id] = true;
      else if (a.kind === "option" && a.value) v[q.id] = a.value;
      else if (a.kind === "multiple") m[q.id] = a.values ?? [];
      else if (a.kind === "text" && a.value) t[q.id] = String(a.value);
      else if (a.kind === "other") o[q.id] = a.otherText ?? "";
      if (a.kind === "option" && a.value && /^其他/.test(a.value) && a.otherText) o[q.id] = a.otherText;
    }
    setValues(v);
    setMulti(m);
    setTexts(t);
    setOtherTexts(o);
    setSkipped(s);
    setSkippedDefaults(Object.fromEntries(Object.keys(s).map((k) => [k, questions.find((q) => q.id === k)?.default ?? ""])));
    setExtraNote(d.extraNote ?? "");
    setTouched(new Set([...Object.keys(v), ...Object.keys(m), ...Object.keys(t), ...Object.keys(s)]));
  };

  const buildDraftAnswers = () => {
    const out: ClarifyDraft["answers"] = {};
    for (const q of questions) {
      if (skipped[q.id]) out[q.id] = { kind: "skip" };
      else if (q.type === "multiple" && (multi[q.id]?.length ?? 0) > 0) out[q.id] = { kind: "multiple", values: multi[q.id] };
      else if (q.type === "text" && (texts[q.id] ?? "").trim()) out[q.id] = { kind: "text", value: texts[q.id] };
      else if (values[q.id]) {
        const val = values[q.id];
        if (/^其他/.test(val)) out[q.id] = { kind: "option", value: val, otherText: otherTexts[q.id] ?? "" };
        else out[q.id] = { kind: "option", value: val };
      }
    }
    return out;
  };

  const isOtherValue = (q: Question, v: string) => q.type !== "text" && /^其他/.test(v);
  const noOtherOptions = (q: Question) => q.options.filter((o) => !/^其他/.test(o.value));

  const selectOption = (q: Question, value: string) => {
    setFormError(null);
    setSkipped((s) => ({ ...s, [q.id]: false }));
    setTouched((t) => new Set(t).add(q.id));
    if (q.type === "multiple") {
      setMulti((m) => {
        const cur = m[q.id] ?? [];
        return { ...m, [q.id]: cur.includes(value) ? cur.filter((x) => x !== value) : [...cur, value] };
      });
      return;
    }
    setValues((v) => ({ ...v, [q.id]: value }));
    if (!isOtherValue(q, value)) setOtherTexts((o) => ({ ...o, [q.id]: "" }));
  };

  const setText = (q: Question, value: string) => {
    setFormError(null);
    setSkipped((s) => ({ ...s, [q.id]: false }));
    setTouched((t) => new Set(t).add(q.id));
    setTexts((tx) => ({ ...tx, [q.id]: value }));
  };

  const toggleSkip = (q: Question) => {
    setFormError(null);
    if (skipped[q.id]) {
      // 撤销跳过
      setSkipped((s) => ({ ...s, [q.id]: false }));
      setSkippedDefaults((d) => {
        const n = { ...d };
        delete n[q.id];
        return n;
      });
      return;
    }
    const def = q.default || noOtherOptions(q)[0]?.value || "";
    setSkipped((s) => ({ ...s, [q.id]: true }));
    setSkippedDefaults((d) => ({ ...d, [q.id]: def }));
    if (q.type !== "multiple")
      setValues((v) => {
        const n = { ...v };
        delete n[q.id];
        return n;
      });
    setMulti((m) => {
      const n = { ...m };
      delete n[q.id];
      return n;
    });
    setTexts((tx) => {
      const n = { ...tx };
      delete n[q.id];
      return n;
    });
    setOtherTexts((o) => {
      const n = { ...o };
      delete n[q.id];
      return n;
    });
    setTouched((t) => new Set(t).add(q.id));
  };

  const skipAll = () => {
    setFormError(null);
    const s: Record<string, boolean> = {};
    const d: Record<string, string> = {};
    for (const q of questions) {
      s[q.id] = true;
      d[q.id] = q.default || noOtherOptions(q)[0]?.value || "";
    }
    setSkipped(s);
    setSkippedDefaults(d);
    setValues({});
    setMulti({});
    setTexts({});
    setOtherTexts({});
    setTouched(new Set(questions.map((q) => q.id)));
  };

  const answeredCount = useMemo(() => {
    let n = 0;
    for (const q of questions) {
      if (skipped[q.id]) continue;
      if (q.type === "multiple") {
        if ((multi[q.id]?.length ?? 0) > 0) n++;
      } else if (q.type === "text") {
        if ((texts[q.id] ?? "").trim()) n++;
      } else if (values[q.id] && !(isOtherValue(q, values[q.id]) && !(otherTexts[q.id] ?? "").trim())) {
        n++;
      }
    }
    return n;
  }, [questions, skipped, multi, texts, values, otherTexts]);

  const allTouched = questions.every((q) => touched.has(q.id));

  const handleSubmit = () => {
    setFormError(null);
    if (answeredCount === 0 && !Object.values(skipped).some(Boolean)) {
      setFormError("请至少回答 1 题，或点击“全部跳过”采用默认值");
      return;
    }
    const answers: Array<{ questionId: string; kind: Answer["kind"]; value?: string | string[]; values?: string[]; otherText?: string }> =
      [];
    for (const q of questions) {
      if (skipped[q.id]) {
        answers.push({ questionId: q.id, kind: "skip", value: "" });
        continue;
      }
      if (q.type === "multiple") {
        const vals = (multi[q.id] ?? []).filter((v) => !isOtherValue(q, v));
        const other = isOtherValue(q, "其他"); // 多项题不自动带“其他”
        void other;
        if (vals.length === 0) {
          // 未操作且未跳过：采用默认值并记为跳过
          answers.push({ questionId: q.id, kind: "skip", value: "" });
          continue;
        }
        answers.push({ questionId: q.id, kind: "multiple", values: vals, otherText: (otherTexts[q.id] ?? "").trim() || undefined });
        continue;
      }
      if (q.type === "text") {
        const t = (texts[q.id] ?? "").trim();
        if (!t) {
          answers.push({ questionId: q.id, kind: "skip", value: "" });
        } else if (t === q.default) {
          // 用户直接采用默认文本：仍按 text 提交（等于默认值）
          answers.push({ questionId: q.id, kind: "text", value: t });
        } else {
          answers.push({ questionId: q.id, kind: "text", value: t });
        }
        continue;
      }
      // single
      const v = values[q.id];
      if (!v) {
        answers.push({ questionId: q.id, kind: "skip", value: "" });
        continue;
      }
      if (isOtherValue(q, v)) {
        const ot = (otherTexts[q.id] ?? "").trim();
        if (!ot) {
          setFormError(`请填写第 ${questions.indexOf(q) + 1} 题“其他”的具体内容，或选择“跳过此题”`);
          return;
        }
        if (ot.length > 200) {
          setFormError(`第 ${questions.indexOf(q) + 1} 题“其他”内容最多 200 字`);
          return;
        }
        answers.push({ questionId: q.id, kind: "other", value: "", otherText: ot });
      } else {
        answers.push({ questionId: q.id, kind: "option", value: v });
      }
    }
    if (extraNote.length > 300) {
      setFormError("补充说明最多 300 字");
      return;
    }
    clearClarifyDraft(session.id);
    onSubmit({ round, answers, extraNote: extraNote.trim() });
  };

  const suggestion = analysis.searchSuggestion;
  const isSecondRound = round >= 2;

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      {showRestore && draftRef.current && (
        <Banner
          tone="info"
          action={
            <>
              <Button
                size="sm"
                variant="primary"
                onClick={() => {
                  applyDraft(draftRef.current!);
                  setShowRestore(false);
                }}
              >
                恢复上次输入
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  clearClarifyDraft(session.id);
                  setShowRestore(false);
                }}
              >
                忽略
              </Button>
            </>
          }
        >
          检测到你在 24 小时内未提交的回答草稿，是否恢复？
        </Banner>
      )}

      <div className="rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-100 px-4 py-4 sm:px-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <h1 className="text-[17px] font-semibold text-slate-900">
                {isSecondRound ? "再确认最后几个问题" : "为了把提示词写得更贴合你的需要，我想先确认几件事"}
              </h1>
              {isSecondRound && round >= LIMITS.maxClarifyRounds && (
                <div className="mt-1 text-xs text-slate-500">
                  这是最后一轮确认（最多 {LIMITS.maxClarifyRounds} 轮）；跳过或提交后都会直接开始生成。
                </div>
              )}
            </div>
            <span className="shrink-0 rounded-full bg-brand-50 px-2.5 py-1 text-xs font-medium text-brand-700">
              第 {round}/{LIMITS.maxClarifyRounds} 轮
            </span>
          </div>
          <div className="mt-2 flex flex-wrap items-start gap-1.5 rounded-lg bg-slate-50 px-3 py-2 text-xs leading-relaxed text-slate-600">
            <span className="shrink-0 font-medium text-slate-500">已了解：</span>
            <span className="min-w-0 flex-1 break-words" data-no-i18n>
              {analysis.knownSummary || session.rawInput.slice(0, 60)}
            </span>
          </div>
          {round === 1 && (
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400">
              <span>
                信息充分度 {analysis.score}% · 需要确认 {questions.length} 件事
              </span>
              {analysis.ambiguities?.length > 0 && <span>· 发现 {analysis.ambiguities.length} 处可能的不同理解</span>}
            </div>
          )}
        </div>

        {suggestion?.suggest && onSearchSuggestionClick && (
          <div className="mx-4 mt-3 sm:mx-5">
            <Banner
              tone="info"
              action={
                <Button size="sm" onClick={onSearchSuggestionClick} icon={<IconGlobe size={13} />}>
                  开启联网搜索
                </Button>
              }
            >
              这条需求涉及最新/时效信息
              {Array.isArray(suggestion.keywords) && suggestion.keywords.length > 0
                ? `（${suggestion.keywords.slice(0, 3).join("、")}）`
                : ""}
              ，可开启联网搜索在生成时补全资料。
            </Banner>
          </div>
        )}
        {searchWarning && (
          <div className="mx-4 mt-3 sm:mx-5">
            <Banner
              tone="warning"
              action={
                onOpenSearchSettings ? (
                  <Button size="sm" onClick={onOpenSearchSettings}>
                    去配置搜索
                  </Button>
                ) : undefined
              }
            >
              {searchWarning}
            </Banner>
          </div>
        )}

        <div className="space-y-3 px-4 py-4 sm:px-5">
          {questions.map((q, idx) => (
            <QuestionCard
              key={q.id}
              index={idx + 1}
              question={q}
              selected={values[q.id]}
              multiSelected={multi[q.id] ?? []}
              textValue={texts[q.id] ?? ""}
              otherText={otherTexts[q.id] ?? ""}
              skipped={!!skipped[q.id]}
              skippedDefault={skippedDefaults[q.id]}
              disabled={submitting}
              onSelect={(v) => selectOption(q, v)}
              onText={(v) => setText(q, v)}
              onOtherText={(v) => {
                setFormError(null);
                setOtherTexts((o) => ({ ...o, [q.id]: v.slice(0, 200) }));
                if (!touched.has(q.id)) setTouched((t) => new Set(t).add(q.id));
              }}
              onToggleSkip={() => toggleSkip(q)}
              onClearSkip={() => toggleSkip(q)}
            />
          ))}

          <div>
            <label htmlFor="extra-note" className="mb-1 block text-sm font-medium text-slate-700">
              补充说明 <span className="font-normal text-slate-400">（选填，可粘贴更多背景）</span>
            </label>
            <textarea
              id="extra-note"
              className={`${inputCls} resize-y`}
              rows={2}
              maxLength={300}
              value={extraNote}
              onChange={(e) => setExtraNote(e.target.value)}
              placeholder="例如：下周有 2 个需求要排期；或者任何你希望 AI 额外知道的信息（最多 300 字）"
              disabled={submitting}
            />
            <div className="mt-0.5 text-right text-[11px] text-slate-400">{extraNote.length} / 300</div>
          </div>

          {(formError || error) && (
            <Banner
              tone="error"
              action={
                error ? (
                  <Button size="sm" onClick={handleSubmit}>
                    重试
                  </Button>
                ) : undefined
              }
            >
              {formError || error}
            </Banner>
          )}
          {!allTouched && !formError && (
            <p className="text-xs text-slate-400">
              未作答的题目提交时不会阻止你：请先作答，或对不想回答的题点击“跳过此题”/“全部跳过”（将按默认值处理并记入假设）。
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-4 py-3 sm:px-5">
          <Button variant="ghost" size="sm" onClick={onModifyRaw} disabled={submitting}>
            修改原始需求
          </Button>
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={skipAll} disabled={submitting}>
              全部跳过
            </Button>
            <Button variant="primary" loading={submitting} onClick={handleSubmit} disabled={submitting}>
              提交回答
            </Button>
          </div>
        </div>
      </div>
      <p className="text-center text-xs text-slate-400">
        必答题表示"不选将按默认项采用"：你可以选择任意选项、填写自定义内容，或直接跳过让系统按默认处理并记录假设。
      </p>
    </div>
  );
}

function QuestionCard({
  index,
  question: q,
  selected,
  multiSelected,
  textValue,
  otherText,
  skipped,
  skippedDefault,
  disabled,
  onSelect,
  onText,
  onOtherText,
  onToggleSkip,
  onClearSkip,
}: {
  index: number;
  question: Question;
  selected?: string;
  multiSelected: string[];
  textValue: string;
  otherText: string;
  skipped: boolean;
  skippedDefault?: string;
  disabled: boolean;
  onSelect: (value: string) => void;
  onText: (value: string) => void;
  onOtherText: (value: string) => void;
  onToggleSkip: () => void;
  onClearSkip: () => void;
}) {
  const [showReason, setShowReason] = useState(false);
  const otherSelected = !!selected && q.type !== "text" && /^其他/.test(selected);
  const noneOptions = q.options.filter((o) => !/^其他/.test(o.value));
  const defaultOption = noneOptions.find((o) => o.recommended) ?? noneOptions[0];

  return (
    <div
      className={`rounded-xl border p-3.5 transition-colors ${skipped ? "border-slate-200 bg-slate-50/70" : "border-slate-200 bg-white"}`}
      role="group"
      aria-label={`第 ${index} 题：${q.label}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-sm font-semibold text-slate-900">
              {index}. {q.question}
            </span>
            {q.required ? (
              <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">必答</span>
            ) : (
              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">选填</span>
            )}
            {q.type === "multiple" && <span className="text-[10px] text-slate-400">可多选</span>}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-400">
            {q.label}
            {q.placeholder ? ` · ${q.placeholder}` : ""}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            className="rounded-md px-1.5 py-0.5 text-xs text-slate-500 hover:bg-slate-100 hover:text-slate-800 disabled:opacity-50"
            onClick={onToggleSkip}
            disabled={disabled}
            aria-pressed={skipped}
          >
            {skipped ? "撤销跳过" : "跳过此题"}
          </button>
          <button
            type="button"
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            onClick={() => setShowReason((v) => !v)}
            aria-expanded={showReason}
            title="为什么要问"
          >
            <IconInfo size={13} />
            <span className="hidden sm:inline">为什么要问</span>
            <IconChevronDown size={12} className={showReason ? "rotate-180 transition-transform" : "transition-transform"} />
          </button>
        </div>
      </div>

      {showReason && (
        <div className="mt-2 rounded-lg bg-sky-50 px-2.5 py-1.5 text-xs text-sky-800">
          {q.reason || "这项信息会影响提示词对应模块的写法"}
          {q.default && <span className="ml-1 text-sky-700/80">（默认：{q.default}）</span>}
        </div>
      )}

      {skipped ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-500">
          <span>已跳过，将采用默认：</span>
          <span className="font-medium text-slate-700">{skippedDefault || q.default || defaultOption?.value || "（按默认处理）"}</span>
          <button
            type="button"
            className="ml-auto underline hover:text-slate-800 disabled:opacity-50"
            onClick={onClearSkip}
            disabled={disabled}
          >
            撤销
          </button>
        </div>
      ) : q.type === "text" ? (
        <div className="mt-2.5">
          <textarea
            className={`${inputCls} resize-y`}
            rows={q.slot === "background" ? 2 : 1}
            maxLength={LIMITS.answerTextMax}
            value={textValue}
            onChange={(e) => onText(e.target.value)}
            placeholder={q.placeholder || q.default || "请输入…"}
            disabled={disabled}
            aria-label={`${q.question} 的回答`}
          />
          <div className="mt-0.5 flex items-center justify-between text-[11px] text-slate-400">
            <span>留空或跳过时按默认处理：{q.default}</span>
            <span>
              {textValue.length} / {LIMITS.answerTextMax}
            </span>
          </div>
        </div>
      ) : q.type === "multiple" ? (
        <div className="mt-2.5 space-y-1.5" role="group">
          {noneOptions.map((o) => {
            const checked = multiSelected.includes(o.value);
            return (
              <label
                key={o.value}
                className={`flex cursor-pointer items-start gap-2 rounded-lg border px-2.5 py-1.5 text-sm transition-colors ${checked ? "border-brand-300 bg-brand-50/60 text-slate-900" : "border-slate-200 text-slate-700 hover:border-slate-300"}`}
              >
                <input
                  type="checkbox"
                  className="mt-1 h-4 w-4 rounded border-slate-300 text-brand-600"
                  checked={checked}
                  onChange={() => onSelect(o.value)}
                  disabled={disabled}
                />
                <span className="min-w-0 flex-1 break-words">
                  {o.value}
                  {o.recommended && (
                    <span className="ml-1.5 rounded bg-brand-100 px-1 py-0.5 text-[10px] font-medium text-brand-700">推荐</span>
                  )}
                </span>
              </label>
            );
          })}
        </div>
      ) : (
        <div className="mt-2.5 space-y-1.5" role="radiogroup" aria-label={q.question}>
          {noneOptions.map((o) => {
            const checked = selected === o.value;
            return (
              <label
                key={o.value}
                className={`flex cursor-pointer items-start gap-2 rounded-lg border px-2.5 py-1.5 text-sm transition-colors ${checked ? "border-brand-300 bg-brand-50/60 text-slate-900" : "border-slate-200 text-slate-700 hover:border-slate-300"}`}
              >
                <input
                  type="radio"
                  name={`q_${q.id}`}
                  className="mt-1 h-4 w-4 border-slate-300 text-brand-600"
                  checked={checked}
                  onChange={() => onSelect(o.value)}
                  disabled={disabled}
                />
                <span className="min-w-0 flex-1 break-words">
                  {o.value}
                  {o.recommended && (
                    <span className="ml-1.5 rounded bg-brand-100 px-1 py-0.5 text-[10px] font-medium text-brand-700">推荐/默认</span>
                  )}
                </span>
              </label>
            );
          })}
          {/* "其他：___" 行 */}
          {(() => {
            const hasOtherOption = q.options.some((o) => /^其他/.test(o.value));
            if (!hasOtherOption) return null;
            const otherVal = q.options.find((o) => /^其他/.test(o.value))!.value;
            const checked = selected === otherVal;
            return (
              <div
                className={`rounded-lg border px-2.5 py-1.5 ${checked || otherSelected ? "border-brand-300 bg-brand-50/60" : "border-slate-200"}`}
              >
                <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-700">
                  <input
                    type="radio"
                    name={`q_${q.id}`}
                    className="h-4 w-4 border-slate-300 text-brand-600"
                    checked={checked || otherSelected}
                    onChange={() => onSelect(otherVal)}
                    disabled={disabled}
                  />
                  <span>其他：</span>
                </label>
                {(checked || otherSelected) && (
                  <input
                    className={`${inputCls} mt-1.5 text-sm`}
                    value={otherText}
                    maxLength={200}
                    onChange={(e) => {
                      onSelect(otherVal);
                      onOtherText(e.target.value);
                    }}
                    placeholder="请填写你的具体情况（最多 200 字）"
                    disabled={disabled}
                    autoFocus
                  />
                )}
              </div>
            );
          })()}
        </div>
      )}
    </div>
  );
}

export { IconAlert };
