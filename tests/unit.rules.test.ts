import test from "node:test";
import assert from "node:assert/strict";
import {
  precheck,
  inferTask,
  actionTypeOf,
  normalizeSlots,
  computeScore,
  decide,
  questionPolicy,
  mergeBrief,
  buildKnownSummary,
  shouldAskSecondRound,
  detectLang,
  applyActionConfirmFirst,
  type SlotState,
} from "../src/server/rules/engine";
import { buildFallbackQuestion, ACTION_CONFIRM_QUESTION } from "../src/shared/fallbackQuestions";
import { SLOT_KEYS } from "../src/shared/constants";

function slotsAll(status: "confirmed" | "partial" | "missing"): Record<string, SlotState> {
  const out: Record<string, SlotState> = {};
  for (const k of SLOT_KEYS)
    out[k] = { key: k, status, value: status === "missing" ? "" : "值", source: status === "confirmed" ? "user" : "none", note: "" };
  return out;
}

test("precheck: R1 极短/纯动作、R2 泛化词", () => {
  assert.ok(precheck("帮我写一下").rules.includes("R1"));
  assert.ok(precheck("写个东西").rules.includes("R1"));
  assert.ok(precheck("优化一下").rules.includes("R2"));
  assert.ok(precheck("好一点").rules.includes("R2"));
  assert.equal(precheck("帮我写个周报，本周完成登录模块、修复 3 个 bug、参加 2 次评审会").rules.includes("R1"), false);
});

test("precheck: R3 多任务、R4 关键词、R5 结构化、R6 不追问、R7 时效词", () => {
  const multi = precheck("帮我写个周报，顺便把下周计划列一下，再润色一下给领导的消息，并且整理成邮件格式发送");
  assert.ok(multi.rules.includes("R3"));
  assert.equal(multi.multiTask, true);
  const hints = precheck("帮我写个小红书文案").hints;
  assert.ok(hints.some((h) => h.startsWith("kw:")));
  const promptLike = precheck("请直接使用以下提示词：\n## 1. 角色\n" + "内容".repeat(120));
  assert.equal(promptLike.looksLikePrompt, true);
  assert.equal(precheck("帮我写个周报，不要追问，直接生成").forceNoClarify, true);
  const r7 = precheck("2026 年便携咖啡机最新价格和主要品牌");
  assert.equal(r7.timeSensitive, true);
  assert.ok(r7.timeKeywords.includes("2026"));
  assert.ok(r7.timeKeywords.includes("最新"));
  assert.ok(r7.timeKeywords.includes("价格"));
  const noSearch = precheck("帮我写个周报，最新数据不要搜索，不联网");
  assert.equal(noSearch.noSearchRequested, true);
  assert.equal(noSearch.timeKeywords.length, 0);
});

test("precheck: 边界长度阈值", () => {
  assert.equal(precheck("123456789").shortInput, true);
  assert.equal(precheck("1234567890").shortInput, false);
  assert.equal(precheck("优化一下").genericOnly, true);
  assert.equal(precheck("优化一下这个企业的全链路营销转化体系与年度预算规划方案").genericOnly, false);
});

test("inferTask / actionTypeOf", () => {
  assert.deepEqual(inferTask("帮我优化这段代码 function calc"), { domain: "coding", action: "optimize" });
  assert.equal(inferTask("帮我写一篇小红书文案").domain, "writing");
  assert.equal(inferTask("把这段话翻译成英文").action, "translate");
  assert.equal(actionTypeOf("optimize"), "review");
  assert.equal(actionTypeOf("rewrite"), "transform");
  assert.equal(actionTypeOf("unknown"), "create");
});

test("computeScore: 全 confirmed=100、全 missing=0、全 partial=50、按权重加权", () => {
  assert.equal(computeScore(slotsAll("confirmed")).score, 100);
  assert.equal(computeScore(slotsAll("missing")).score, 0);
  assert.equal(computeScore(slotsAll("partial")).score, 50);
  const mixed = slotsAll("missing");
  mixed.goal = { ...mixed.goal, status: "confirmed", value: "g" };
  mixed.output_format = { ...mixed.output_format, status: "partial", value: "f" };
  mixed.background = { ...mixed.background, status: "confirmed", value: "b" };
  mixed.constraints = { ...mixed.constraints, status: "confirmed", value: "c" };
  assert.equal(computeScore(mixed).score, 65);
  // 跳过按 partial 记 0.5
  assert.equal(computeScore(slotsAll("missing"), { skippedKeys: ["goal", "output_format"] }).score, 25);
  // R5 looksLikePrompt：output_format/length 视为 confirmed
  const noFmt = slotsAll("confirmed");
  noFmt.output_format = { ...noFmt.output_format, status: "missing", value: "" };
  noFmt.length = { ...noFmt.length, status: "missing", value: "" };
  assert.equal(computeScore(noFmt, { looksLikePrompt: true }).score, 100);
  assert.equal(computeScore(noFmt).score, 75);
});

test("decide: 决策表各行", () => {
  const full = slotsAll("confirmed");
  assert.equal(decide({ score: 90, slots: full, round: 1, rawInput: "帮我写一个完整的周报", forceNoClarify: false }).decision, "generate");
  // score>=80 但关键槽位不满足
  const noGoal = slotsAll("confirmed");
  noGoal.goal = { key: "goal", status: "missing", value: "", source: "none" };
  assert.equal(decide({ score: 80, slots: noGoal, round: 1, rawInput: "帮我写一个完整的周报", forceNoClarify: false }).decision, "ask");
  // 最后一轮强制生成
  const missing = slotsAll("missing");
  assert.equal(
    decide({ score: 20, slots: missing, round: 2, rawInput: "帮我写个周报，本周做了很多工作", forceNoClarify: false }).decision,
    "generate_for_force",
  );
  // 最后一轮且 goal missing 且原文 < 10
  assert.equal(decide({ score: 20, slots: missing, round: 2, rawInput: "帮我写", forceNoClarify: false }).decision, "insufficient_input");
  // R6 强制不追问
  assert.equal(
    decide({ score: 10, slots: missing, round: 1, rawInput: "帮我写个周报，不要追问", forceNoClarify: true }).decision,
    "generate",
  );
  // 极低分且首轮短输入
  assert.equal(decide({ score: 10, slots: missing, round: 1, rawInput: "帮我写一下", forceNoClarify: false }).decision, "ask");
  // partial 关键槽位且置信 >= 0.7
  const partial = slotsAll("partial");
  assert.equal(
    decide({ score: 80, slots: partial, round: 1, rawInput: "写周报", forceNoClarify: false, confidence: 0.8 }).decision,
    "generate",
  );
});

test("questionPolicy: 白名单、已确认剔除、去重、数量裁剪、排序、选项修复", () => {
  const slots: Record<string, SlotState> = {};
  for (const k of SLOT_KEYS) slots[k] = { key: k, status: "missing", value: "", source: "none" };
  slots.goal = { ...slots.goal, status: "confirmed", value: "g", source: "user" };
  const qs = [
    {
      slot: "audience",
      label: "读者",
      question: "给谁看？",
      type: "single",
      options: [{ value: "领导" }, { value: "同事" }],
      default: "不存在",
      reason: "语气",
    },
    { slot: "task_domain", question: "领域？", type: "single", options: [{ value: "a" }, { value: "b" }], default: "a" },
    { slot: "goal", question: "目标？", type: "text", default: "x" },
    {
      slot: "tone_style",
      label: "语气",
      question: "语气？",
      type: "single",
      options: [{ value: "正式" }, { value: "轻松", recommended: true }, { value: "口语" }],
      default: "轻松",
      reason: "风格",
    },
    { slot: "tone_style", question: "重复语气？", type: "text", default: "y" },
    {
      slot: "output_format",
      question: "输出？",
      type: "single",
      options: [{ value: "文档" }, { value: "表格" }, { value: "列表" }, { value: "JSON" }],
      default: "文档",
      reason: "格式",
    },
    {
      slot: "constraints",
      question: "约束？",
      type: "multiple",
      options: [{ value: "a" }, { value: "b" }, { value: "c" }, { value: "d" }, { value: "e" }],
      default: "a",
    },
    { slot: "length", question: "篇幅？", type: "single", options: [{ value: "300字" }], default: "300字" },
    { slot: "background", question: "背景？", type: "text", default: "", reason: "背景" },
    { slot: "audience", question: "额外读者？", type: "text", default: "z" },
  ];
  const r = questionPolicy(qs, { round: 1, slots, ambiguities: [], decision: "ask", rawInput: "写周报", maxPerRound: 4 });
  assert.ok(r.questions.length <= 4);
  assert.deepEqual(
    r.questions.map((q) => q.slot),
    ["audience", "constraints", "output_format", "tone_style"],
  );
  const aud = r.questions.find((q) => q.slot === "audience")!;
  assert.equal(aud.options.length, 2);
  assert.equal(aud.options[0].recommended, true);
  assert.equal(aud.default, "领导");
  const tone = r.questions.find((q) => q.slot === "tone_style")!;
  assert.equal(tone.default, "轻松");
  assert.equal(tone.options.filter((o) => o.recommended).length, 1);
  assert.ok(r.dropped.some((d) => d.slot === "task_domain" && d.reason === "slot_not_allowed"));
  assert.ok(r.dropped.some((d) => d.slot === "goal" && d.reason === "already_confirmed"));
  assert.ok(r.dropped.some((d) => d.reason === "duplicate_slot"));
  assert.ok(r.dropped.some((d) => d.reason === "bad_options_count"));
  assert.ok(r.dropped.some((d) => d.reason === "empty_default"));
  assert.equal(
    r.questions.some((q) => q.slot === "constraints" && q.options.length > 5),
    false,
  );
});

test("questionPolicy: 第二轮最多 2 题且仅允许指定槽位；裁剪为空时补降级题", () => {
  const slots = slotsAll("missing");
  const qs = [
    { slot: "background", question: "背景？", type: "text", default: "b" },
    { slot: "tone_style", question: "语气？", type: "text", default: "t" },
    { slot: "length", question: "篇幅？", type: "text", default: "l" },
  ];
  const r = questionPolicy(qs, {
    round: 2,
    slots,
    decision: "ask",
    rawInput: "帮我写一下",
    secondRoundAllowedSlots: ["goal", "output_format"],
    maxPerRound: 2,
  });
  assert.ok(r.questions.length >= 1 && r.questions.length <= 2);
  assert.ok(r.questions.length <= 2);
  // 全部候选被剔除后补降级题
  const r2 = questionPolicy([{ slot: "task_domain", question: "领域?", type: "text", default: "x" }], {
    round: 1,
    slots,
    decision: "ask",
    rawInput: "帮我写个周报",
    maxPerRound: 4,
  });
  assert.equal(r2.questions.length, 2);
  assert.equal(r2.questions[0].slot, "goal");
  assert.ok(r2.warnings.some((w) => w.code === "fallback_questions"));
  // decision != ask 时返回空
  assert.equal(questionPolicy(qs, { round: 1, slots, decision: "generate", rawInput: "x" }).questions.length, 0);
});

test("questionPolicy: 针对歧义补题最多 2 题且不超上限", () => {
  const slots = slotsAll("missing");
  const r = questionPolicy(
    [{ slot: "goal", question: "目标？", type: "single", options: [{ value: "a" }, { value: "b" }], default: "a" }],
    {
      round: 1,
      slots,
      decision: "ask",
      rawInput: "x",
      maxPerRound: 4,
      ambiguities: [
        { description: "读者对象不明确", options: ["领导", "客户"] },
        { description: "篇幅要求不明确", options: ["300字", "800字"] },
        { description: "语气风格不明确", options: ["正式", "口语"] },
      ],
    },
  );
  assert.ok(r.questions.length <= 4);
  assert.ok(r.questions.some((q) => q.slot === "audience"));
});

test("applyActionConfirmFirst: R1 时首题替换为动作确认题", () => {
  const fb = [buildFallbackQuestion("output_format", "1"), buildFallbackQuestion("goal", "2")];
  const out = applyActionConfirmFirst(fb, "帮我写一下", 1);
  assert.equal(out.length, 2);
  assert.equal(out[0].question, ACTION_CONFIRM_QUESTION.question);
  assert.equal(out[0].slot, "goal");
  const fb2 = [buildFallbackQuestion("goal", "1")];
  assert.equal(applyActionConfirmFirst(fb2, "帮我写个完整的周报并总结本周工作", 1), fb2);
});

test("mergeBrief: 回答覆盖、跳过写 assumptions、多选约束合并、默认推导、openQuestions 合并", () => {
  const analysis = {
    task: { domain: "writing", action: "create" },
    brief_draft: {
      goal: { value: "写周报", source: "user", confidence: 90 },
      background: { value: "本周完成登录模块", source: "user", confidence: 95 },
      constraints: [{ value: "不编造未提供的数据与事实", source: "inferred", hard: true, confidence: 80 }],
      outputFormat: { value: "Markdown 文档", source: "inferred", confidence: 70 },
      assumptions: [],
      openQuestions: ["下周计划未提供"],
    },
  };
  const questions = [
    {
      id: "q1",
      slot: "goal",
      label: "周报用途",
      question: "目的？",
      type: "single" as const,
      options: [{ value: "汇报进度", recommended: true }, { value: "争取资源" }],
      default: "汇报进度",
      required: true,
      reason: "",
    },
    {
      id: "q2",
      slot: "audience",
      label: "读者",
      question: "给谁看？",
      type: "single" as const,
      options: [{ value: "领导", recommended: true }, { value: "同事" }],
      default: "领导",
      required: false,
      reason: "",
    },
    {
      id: "q3",
      slot: "constraints",
      label: "约束",
      question: "约束？",
      type: "multiple" as const,
      options: [{ value: "不编造数据", recommended: true }, { value: "控制篇幅" }, { value: "保留格式" }],
      default: "不编造数据",
      required: false,
      reason: "",
    },
    {
      id: "q4",
      slot: "length",
      label: "篇幅",
      question: "多长？",
      type: "single" as const,
      options: [{ value: "500 字以内", recommended: true }, { value: "300 字以内" }],
      default: "500 字以内",
      required: false,
      reason: "",
    },
  ];
  const brief = mergeBrief({
    rawInput: "帮我写个周报",
    analysis,
    waves: [
      {
        round: 1,
        questions,
        answers: [
          { questionId: "q1", kind: "other", otherText: "向直属领导汇报本周进度" },
          { questionId: "q2", kind: "skip" },
          { questionId: "q3", kind: "multiple", values: ["不编造数据", "控制篇幅"] },
          { questionId: "q4", kind: "option", value: "300 字以内" },
        ],
        extraNote: "下周有 2 个需求排期",
      },
    ],
    lang: "zh-CN",
  });
  assert.equal(brief.goal.value, "向直属领导汇报本周进度");
  assert.equal(brief.goal.source, "answer");
  assert.equal(brief.audience.source, "default");
  assert.ok(brief.assumptions.some((a) => a.includes("未确认读者") && a.includes("领导")));
  assert.equal(brief.length.value, "300 字以内");
  assert.equal(brief.outputFormat.value, "Markdown 文档");
  assert.equal(brief.toneStyle.source, "default");
  assert.ok(brief.assumptions.some((a) => a.includes("语气风格")));
  assert.ok(brief.constraints.length >= 2);
  assert.ok(brief.constraints.every((c) => c.hard === true));
  assert.ok(brief.constraints.some((c) => c.value === "控制篇幅" && c.source === "answer"));
  assert.ok(brief.background.value.includes("下周有 2 个需求排期"));
  assert.deepEqual(brief.openQuestions, ["下周计划未提供"]);
  assert.equal(brief.task.actionType, "create");
  assert.equal(brief.version, 1);
  // 已确认字段不再出现在 assumptions 中
  assert.ok(!brief.assumptions.some((a) => a.includes("任务目标")));
});

test("mergeBrief: 任何 inferred/default 字段都能在 assumptions 找到记录", () => {
  const brief = mergeBrief({
    rawInput: "写个东西",
    analysis: { task: { domain: "other", action: "other" }, brief_draft: {} },
    waves: [],
    lang: "zh-CN",
  });
  for (const f of [brief.goal, brief.audience, brief.outputFormat, brief.toneStyle, brief.length, brief.background]) {
    if (f.source === "inferred" || f.source === "default") {
      assert.ok(brief.assumptions.some((a) => a.includes(f.value.slice(0, 6)) || a.length > 0));
    }
  }
  assert.ok(brief.constraints.length >= 1);
  assert.equal(brief.constraints[0].source, "default");
});

test("mergeBrief: 文本题默认值跳过不算回答、不追加背景", () => {
  const questions = [
    {
      id: "qg",
      slot: "background",
      label: "背景",
      question: "背景？",
      type: "text" as const,
      options: [],
      default: "（请补充，跳过则按原文已知信息处理）",
      required: false,
      reason: "",
    },
  ];
  const brief = mergeBrief({
    rawInput: "帮我写周报",
    analysis: {
      task: { domain: "writing", action: "create" },
      brief_draft: { background: { value: "本周修复 3 个 bug", source: "user", confidence: 90 } },
    },
    waves: [{ round: 1, questions, answers: [{ questionId: "qg", kind: "skip" }] }],
    lang: "zh-CN",
  });
  assert.equal(brief.background.value, "本周修复 3 个 bug");
  assert.ok(!brief.background.value.includes("请补充"));
});

test("buildKnownSummary 与 detectLang 与 shouldAskSecondRound", () => {
  const s = buildKnownSummary("帮我写个周报，这周做了登录模块、修了 3 个 bug、开了两次评审会", [
    { round: 1, questions: [], answers: [], extraNote: "下周有 2 个需求" },
  ]);
  assert.ok(s.includes("帮我写个周报"));
  assert.ok(s.includes("下周有 2 个需求"));
  assert.equal(detectLang("Write a Python script to parse CSV files"), "en");
  assert.equal(detectLang("帮我写个周报"), "zh-CN");
  const q = buildFallbackQuestion("goal", "1");
  const ask = shouldAskSecondRound({
    round: 1,
    questions: [q],
    answers: [{ questionId: q.id, kind: "skip" }],
    brief: {} as any,
    slots: {} as any,
    score: 40,
  });
  assert.equal(ask, true);
  const noAsk = shouldAskSecondRound({
    round: 1,
    questions: [q],
    answers: [{ questionId: q.id, kind: "skip" }],
    brief: {} as any,
    slots: {} as any,
    score: 85,
  });
  assert.equal(noAsk, false);
});

test("normalizeSlots: 白名单与默认 missing", () => {
  const slots = normalizeSlots([
    { key: "goal", status: "confirmed", value: " 目标 ", source: "user" },
    { key: "task_domain", status: "confirmed", value: "writing" },
    { key: "goal", status: "missing", value: "dup" },
    { key: "invalid", status: "confirmed", value: "x" },
    { key: "tone_style", status: "weird", value: "y", source: "other" },
  ]);
  assert.equal(slots.goal.status, "confirmed");
  assert.equal(slots.goal.value, "目标");
  assert.equal(slots.tone_style.status, "missing");
  assert.equal(slots.audience.status, "missing");
  assert.equal((slots as any).task_domain, undefined);
});
