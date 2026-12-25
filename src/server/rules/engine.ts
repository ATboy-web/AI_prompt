/**
 * 规则引擎：预检 R1–R7、充分度评分、决策、追问裁剪、Brief 合并（§7.1–§7.6）
 */
import { ACTION_CONFIRM_QUESTION, FALLBACK_QUESTIONS, buildFallbackQuestion } from "../../shared/fallbackQuestions";
import {
  ACTION_TYPE_MAP,
  LIMITS,
  SLOT_CATALOG,
  SLOT_KEYS,
  SLOT_LABELS,
  SLOT_PRIORITY,
  TASK_ACTIONS,
  TASK_DOMAINS,
  type SlotKey,
} from "../../shared/constants";
import type { Ambiguity, Brief, BriefConstraint, Question, SlotValue } from "../../shared/types";

export type SlotStatus = "confirmed" | "partial" | "missing";

export interface SlotState {
  key: string;
  status: SlotStatus;
  value: string;
  source: "user" | "answer" | "none";
  note?: string;
}

export interface AnalyzeModelOutput {
  task: { domain: string; action: string; subject?: string; language?: string };
  slots: Array<{ key: string; status?: string; value?: string; source?: string; note?: string }>;
  ambiguities?: Array<{ description?: string; options?: string[] }>;
  decision?: string;
  questions?: ModelQuestion[];
  brief_draft?: BriefDraft;
}

export interface ModelQuestion {
  slot?: string;
  label?: string;
  question?: string;
  type?: string;
  options?: Array<{ value?: string; recommended?: boolean }>;
  default?: string;
  required?: boolean;
  reason?: string;
  placeholder?: string;
}

export interface BriefDraft {
  goal?: { value?: string; source?: string; confidence?: number };
  audience?: { value?: string; source?: string; confidence?: number };
  background?: { value?: string; source?: string; confidence?: number };
  constraints?: Array<{ value?: string; source?: string; hard?: boolean; confidence?: number }>;
  outputFormat?: { value?: string; source?: string; confidence?: number };
  toneStyle?: { value?: string; source?: string; confidence?: number };
  length?: { value?: string; source?: string; confidence?: number };
  assumptions?: string[];
  openQuestions?: string[];
}

export interface PrecheckResult {
  rules: string[];
  hints: string[];
  looksLikePrompt: boolean;
  forceNoClarify: boolean;
  multiTask: boolean;
  timeSensitive: boolean;
  timeKeywords: string[];
  noSearchRequested: boolean;
  shortInput: boolean;
  genericOnly: boolean;
  trimmedLen: number;
}

const R1_RE =
  /^(请|帮我|帮忙|麻烦)?\s*(写|改|弄|搞|优化|总结|翻译|生成|做)\s*(一下|一个|个|份)?\s*(东西|内容|文案|文章|提示词|任务)?[。.!！?？~～]*$/;
const R2_RE =
  /^(请|帮我|帮忙|麻烦)?\s*(好一点|好点|专业一点|专业点|高级一点|高级点|优化一下|改好点|改好一点|写好点|写好一点|再好点)[。.!！?？~～]*$/;

const R4_KEYWORDS = [
  "周报",
  "总结",
  "文案",
  "脚本",
  "代码",
  "函数",
  "SQL",
  "正则",
  "邮件",
  "简历",
  "计划",
  "大纲",
  "作文",
  "论文",
  "翻译",
  "润色",
  "评论",
  "口播",
  "标题",
  "取名",
  "提示词",
  "PRD",
  "需求文档",
  "测试用例",
  "竞品",
  "复盘",
  "方案",
  "采访",
  "播客",
  "小红书",
  "抖音",
  "公众号",
];

const R6_RE = /(不要追问|别追问|不用问|不用问了|不要问|请勿追问|直接生成|直接写|直接给我|立刻给我|马上给我|别问了|不用提问|不要提问)/;

const R7_KEYWORDS = [
  "最新",
  "目前",
  "当前",
  "现在",
  "今年",
  "去年",
  "2024",
  "2025",
  "2026",
  "2027",
  "最近",
  "近期",
  "今日",
  "今天",
  "实时",
  "价格",
  "报价",
  "发布",
  "上线",
  "政策",
  "法规",
  "官网",
  "版本",
  "更新",
  "竞品",
  "新闻",
  "天气",
  "股价",
  "汇率",
  "赛事",
  "排名",
  "榜单",
  "发布会",
];

const NEG_NO_SEARCH_RE = /(不要搜索|不要联网|不用搜索|不用查资料|不需要联网|不联网|禁止搜索|别搜索|勿联网)/;

const MULTI_TASK_VERB_RE =
  /(写|做|改|润色|优化|总结|翻译|整理|分析|生成|列|制定|设计|检查)[^。；;\n]{0,24}(并|和|然后|再|顺便)[^。；;\n]{0,16}(写|做|改|润色|优化|总结|翻译|整理|分析|生成|列|制定|设计|检查)/;

/** 规则预检 R1–R7（不调用模型，<1ms） */
export function precheck(rawInput: string): PrecheckResult {
  const text = (rawInput ?? "").trim();
  const trimmedLen = text.length;
  const rules: string[] = [];
  const hints: string[] = [];

  // R1 极短 / 仅动作
  const shortInput = trimmedLen < LIMITS.shortInputLength || R1_RE.test(text);
  if (shortInput) rules.push("R1");
  // R2 只泛化评价词
  const genericOnly =
    trimmedLen < LIMITS.generalInputLength && (R2_RE.test(text) || /^.{0,10}(好一点|专业一点|高级一点|优化一下|改好点).{0,4}$/.test(text));
  if (genericOnly) rules.push("R2");
  // R3 多任务
  const multiTask = trimmedLen > LIMITS.multiTaskMinLength && MULTI_TASK_VERB_RE.test(text);
  if (multiTask) {
    rules.push("R3");
    hints.push("multi_task");
  }
  // R4 关键词
  const r4Hits = R4_KEYWORDS.filter((k) => text.toLowerCase().includes(k.toLowerCase()));
  if (r4Hits.length > 0) {
    rules.push("R4");
    hints.push(...r4Hits.map((k) => `kw:${k}`));
  }
  // R5 已是 Markdown 结构化文本 / 声明直接使用
  const looksLikePrompt =
    (/^(##\s|\d+[.、]\s)/.test(text) && trimmedLen > 200 && /\n/.test(text)) ||
    /(按下面的要求做|请直接使用以下提示词|以下是(我的|完整的)?提示词)/.test(text);
  if (looksLikePrompt) {
    rules.push("R5");
    hints.push("looks_like_prompt");
  }
  // R6 不要追问
  const forceNoClarify = R6_RE.test(text);
  if (forceNoClarify) rules.push("R6");
  // R7 时效性
  const lower = text.toLowerCase();
  const timeKeywords = R7_KEYWORDS.filter((k) => lower.includes(k.toLowerCase()));
  const timeSensitive = timeKeywords.length > 0;
  if (timeSensitive) {
    rules.push("R7");
    hints.push("time_sensitive");
  }
  const noSearchRequested = NEG_NO_SEARCH_RE.test(text);
  if (noSearchRequested) hints.push("no_search_requested");

  return {
    rules,
    hints,
    looksLikePrompt,
    forceNoClarify,
    multiTask,
    timeSensitive,
    timeKeywords: noSearchRequested ? [] : timeKeywords,
    noSearchRequested,
    shortInput,
    genericOnly,
    trimmedLen,
  };
}

/** 推断任务领域/动作的简单规则（降级与 R4 辅助） */
export function inferTask(rawInput: string): { domain: string; action: string } {
  const t = rawInput.toLowerCase();
  const has = (arr: string[]) => arr.some((k) => t.includes(k));
  let domain = "other";
  if (has(["代码", "函数", "sql", "正则", "bug", "程序", "脚本", "python", "javascript", "react", "接口", "算法", "重构"]))
    domain = "coding";
  else if (has(["周报", "文案", "文章", "邮件", "小红书", "公众号", "口播", "标题", "作文", "论文", "podcast", "播客", "朋友圈", "演讲稿"]))
    domain = "writing";
  else if (has(["分析", "报告", "数据", "竞品", "复盘", "调研", "评估", "解读"])) domain = "analysis";
  else if (has(["设计", "海报", "logo", "ui", "ux", "方案设计", "原型"])) domain = "design";
  else if (has(["翻译", "translate", "英文", "英语", "日文", "日语", "中译英", "英译中"])) domain = "translation";
  else if (has(["学习", "教程", "解释", "讲解", "入门", "课程", "教学", "学会"])) domain = "learning";
  else if (has(["商业", "营销", "销售", "运营", "策略", "商业模式", "融资", "bp"])) domain = "business";
  else if (has(["菜谱", "旅行", "旅游", "健身", "生活", "清单", "待办"])) domain = "daily";

  let action = "create";
  if (has(["翻译", "translate"])) action = "translate";
  else if (has(["总结", "提炼", "摘要", "概括", "纪要"])) action = "summarize";
  else if (has(["优化", "重构", "改进"])) action = "optimize";
  else if (has(["改写", "润色", "改写", "重写", "改一下", "修改"])) action = "rewrite";
  else if (has(["分析", "评估", "解读", "对比"])) action = "analyze";
  else if (has(["头脑风暴", "想几个", "出主意", "起名", "取名", "标题"])) action = "brainstorm";
  else if (has(["计划", "规划", "排期", "安排", "路线"])) action = "plan";
  else if (has(["解释", "讲解", "说明", "什么是"])) action = "explain";
  if (!TASK_ACTIONS.includes(action as any)) action = "other";
  if (!TASK_DOMAINS.includes(domain as any)) domain = "other";
  return { domain, action };
}

export function actionTypeOf(action: string): string {
  return ACTION_TYPE_MAP[action] ?? "create";
}

/** 规范化模型输出的槽位状态 */
export function normalizeSlots(raw: AnalyzeModelOutput["slots"] | undefined): Record<string, SlotState> {
  const out: Record<string, SlotState> = {};
  for (const key of SLOT_KEYS) out[key] = { key, status: "missing", value: "", source: "none", note: "" };
  if (Array.isArray(raw)) {
    for (const s of raw) {
      if (!s || typeof s.key !== "string") continue;
      if (!SLOT_KEYS.includes(s.key as SlotKey)) continue;
      if (out[s.key].status !== "missing") continue; // 重复取第一条
      const status: SlotStatus = s.status === "confirmed" || s.status === "partial" ? s.status : "missing";
      const source: SlotState["source"] = s.source === "user" || s.source === "answer" ? s.source : "none";
      out[s.key] = {
        key: s.key,
        status,
        value: String(s.value ?? "").trim(),
        source,
        note: String(s.note ?? "").trim(),
      };
    }
  }
  return out;
}

export interface ScoreItem {
  key: string;
  weight: number;
  status: SlotStatus;
  factor: number;
  contribution: number;
}

export interface ScoreResult {
  score: number;
  items: ScoreItem[];
  factors: Record<string, unknown>;
}

/** 充分度评分（§7.3）：score = round(100 × Σ w·f(status) / 100) */
export function computeScore(
  slots: Record<string, SlotState>,
  opts: { skippedKeys?: string[]; looksLikePrompt?: boolean } = {},
): ScoreResult {
  const items: ScoreItem[] = [];
  let sum = 0;
  const factors: Record<string, any> = {};
  for (const def of SLOT_CATALOG) {
    const st = slots[def.key]?.status ?? "missing";
    const skipped = opts.skippedKeys?.includes(def.key);
    let factor: number;
    if (opts.looksLikePrompt && (def.key === "output_format" || def.key === "length")) factor = 1;
    else if (st === "confirmed") factor = 1;
    else if (st === "partial") factor = 0.5;
    else if (skipped) factor = 0.5;
    else factor = 0;
    const contribution = def.weight * factor;
    sum += contribution;
    items.push({ key: def.key, weight: def.weight, status: st, factor, contribution });
    if (skipped) (factors.skipped ??= []).push(def.key);
  }
  if (opts.looksLikePrompt) factors.looksLikePrompt = true;
  const score = Math.round((100 * sum) / 100);
  return { score, items, factors };
}

export interface DecideInput {
  score: number;
  slots: Record<string, SlotState>;
  round: number;
  rawInput: string;
  forceNoClarify: boolean;
  looksLikePrompt?: boolean;
  maxRounds?: number;
  confidence?: number;
  constraintsDefault?: boolean;
}

export interface DecideResult {
  decision: "ask" | "generate" | "generate_for_force" | "insufficient_input";
  forced: boolean;
  reason: string;
}

/**
 * 决策表（§7.3，按顺序匹配，命中即停；规则优先于模型自评）
 */
export function decide(input: DecideInput): DecideResult {
  const maxRounds = input.maxRounds ?? LIMITS.maxClarifyRounds;
  const goal = input.slots.goal;
  const fmt = input.slots.output_format;
  const trimmed = (input.rawInput ?? "").trim();

  // R6 强制不追问
  if (input.forceNoClarify) {
    if (!trimmed || trimmed.length < 3) return { decision: "insufficient_input", forced: true, reason: "R6_EMPTY" };
    return { decision: "generate", forced: true, reason: "R6" };
  }
  // 高分且关键槽位满足
  const criticalOk = goal.status === "confirmed" && fmt.status === "confirmed";
  const criticalPartialOk =
    (goal.status === "confirmed" ||
      (goal.status === "partial" && (input.confidence ?? 1) >= LIMITS.scoreCriticalConfidence && !!goal.value)) &&
    (fmt.status === "confirmed" || (fmt.status === "partial" && (input.confidence ?? 1) >= LIMITS.scoreCriticalConfidence && !!fmt.value));
  if (input.score >= LIMITS.scoreGenerateThreshold && (criticalOk || criticalPartialOk)) {
    return { decision: "generate", forced: false, reason: "SCORE_HIGH" };
  }
  // 最后一轮：强制生成；若 goal 仍缺失且原文过短 → 需求不足
  if (input.round >= maxRounds) {
    if (goal.status === "missing" && trimmed.length < LIMITS.shortInputLength) {
      return { decision: "insufficient_input", forced: true, reason: "LAST_ROUND_NO_GOAL" };
    }
    return { decision: "generate_for_force", forced: true, reason: "LAST_ROUND" };
  }
  // 极低分且首轮短输入 → 动作确认题
  if (input.score < LIMITS.scoreVeryLowThreshold && input.round <= 1 && trimmed.length < LIMITS.evalMinInputLength) {
    return { decision: "ask", forced: false, reason: "VERY_LOW_SHORT" };
  }
  return { decision: "ask", forced: false, reason: "NEED_INFO" };
}

export interface PolicyContext {
  round: number;
  maxPerRound?: number;
  slots: Record<string, SlotState>;
  ambiguities?: Ambiguity[];
  decision: "ask" | "generate" | "generate_for_force";
  rawInput: string;
  looksLikePrompt?: boolean;
  forceNoClarify?: boolean;
  shortInput?: boolean;
  /** 第二轮只允许询问的槽位（第一轮跳过或回答引出的新歧义） */
  secondRoundAllowedSlots?: string[];
}

export interface PolicyResult {
  questions: Question[];
  warnings: { code: string; message: string }[];
  dropped: Array<{ slot: string; reason: string }>;
}

function normalizeOptions(opts: unknown): { value: string; recommended?: boolean }[] {
  if (!Array.isArray(opts)) return [];
  const out: { value: string; recommended?: boolean }[] = [];
  for (const o of opts) {
    const v = typeof o === "string" ? o : o && typeof o === "object" ? String((o as any).value ?? "") : "";
    const text = v.trim();
    if (!text) continue;
    if (out.some((x) => x.value === text)) continue;
    out.push({ value: text, recommended: !!(o && typeof o === "object" && (o as any).recommended) });
  }
  return out;
}

/** 校验并修复单个问题；不合法返回 reason */
function repairQuestion(raw: ModelQuestion, idSuffix: string): { q?: Question; reason?: string } {
  const slot = String(raw?.slot ?? "");
  if (!SLOT_KEYS.includes(slot as SlotKey)) return { reason: "slot_not_allowed" };
  const typeRaw = String(raw.type ?? "");
  if (typeRaw !== "single" && typeRaw !== "multiple" && typeRaw !== "text") return { reason: "bad_type" };
  let options = normalizeOptions(raw.options);
  let defaultVal = String(raw.default ?? "").trim();
  let question = String(raw.question ?? "").trim();
  if (!question) return { reason: "empty_question" };
  if (question.length > 80) question = question.slice(0, 80);
  let label = String(raw.label ?? "").trim() || SLOT_LABELS[slot] || slot;
  if (label.length > 10) label = label.slice(0, 10);
  let reason = String(raw.reason ?? "").trim() || "影响提示词对应模块的写法";
  if (reason.length > 30) reason = reason.slice(0, 30);
  const placeholder = String(raw.placeholder ?? "")
    .trim()
    .slice(0, 30);

  if (typeRaw === "text") {
    options = [];
    if (!defaultVal) return { reason: "empty_default" };
    if (defaultVal.length > 80) defaultVal = defaultVal.slice(0, 80);
  } else if (typeRaw === "single") {
    if (options.length < 2 || options.length > 4) return { reason: "bad_options_count" };
    const recIdx = options.findIndex((o) => o.recommended);
    if (recIdx === -1) {
      options = options.map((o, i) => ({ ...o, recommended: i === 0 }));
    } else {
      options = options.map((o, i) => ({ ...o, recommended: i === recIdx }));
    }
    if (!defaultVal || !options.some((o) => o.value === defaultVal)) {
      defaultVal = options.find((o) => o.recommended)!.value;
    }
  } else {
    // multiple: 2–5 options，可 0–2 recommended
    if (options.length < 2 || options.length > 5) return { reason: "bad_options_count" };
    let recCount = 0;
    options = options.map((o) => {
      if (o.recommended) {
        recCount++;
        if (recCount > 2) return { ...o, recommended: false };
      }
      return o;
    });
    if (!defaultVal) defaultVal = (options.find((o) => o.recommended) ?? options[0]).value;
    if (options.length > 0 && !options.some((o) => o.value === defaultVal)) defaultVal = options[0].value;
  }

  return {
    q: {
      id: `q_${slot}_${idSuffix}`,
      slot,
      label,
      question,
      type: typeRaw,
      options,
      default: defaultVal,
      required: !!raw.required,
      reason,
      placeholder,
    },
  };
}

/** 追问裁剪管线（§7.4.1） */
export function questionPolicy(modelQuestions: ModelQuestion[] | undefined, ctx: PolicyContext): PolicyResult {
  const warnings: { code: string; message: string }[] = [];
  const dropped: Array<{ slot: string; reason: string }> = [];
  const maxPerRound = ctx.maxPerRound ?? (ctx.round >= 2 ? LIMITS.maxRequestsSecondRound : LIMITS.maxRequestsPerRound);
  if (ctx.decision !== "ask") return { questions: [], warnings, dropped };

  const whitelist = new Set<string>(SLOT_KEYS as unknown as string[]);
  const candidates: Question[] = [];
  const seenSlots = new Set<string>();

  for (const raw of modelQuestions ?? []) {
    const slot = String(raw?.slot ?? "");
    if (!whitelist.has(slot)) {
      dropped.push({ slot, reason: "slot_not_allowed" });
      continue;
    }
    if (ctx.slots[slot]?.status === "confirmed") {
      dropped.push({ slot, reason: "already_confirmed" });
      continue;
    }
    if (ctx.looksLikePrompt && (slot === "output_format" || slot === "length")) {
      dropped.push({ slot, reason: "looks_like_prompt" });
      continue;
    }
    if (ctx.round >= 2 && ctx.secondRoundAllowedSlots && !ctx.secondRoundAllowedSlots.includes(slot)) {
      dropped.push({ slot, reason: "second_round_scope" });
      continue;
    }
    if (seenSlots.has(slot)) {
      dropped.push({ slot, reason: "duplicate_slot" });
      continue;
    }
    const repaired = repairQuestion(raw, String(candidates.length + 1));
    if (!repaired.q) {
      dropped.push({ slot, reason: repaired.reason ?? "invalid" });
      continue;
    }
    seenSlots.add(slot);
    candidates.push(repaired.q);
  }

  candidates.sort((a, b) => (SLOT_PRIORITY[a.slot] ?? 99) - (SLOT_PRIORITY[b.slot] ?? 99));
  let questions = candidates.slice(0, maxPerRound);

  // 针对高影响歧义补题（最多 2 题，未满时）
  const ambiguities = (ctx.ambiguities ?? []).filter((a) => a && a.description && Array.isArray(a.options) && a.options.length >= 2);
  const secondAllowed = ctx.round >= 2 ? ctx.secondRoundAllowedSlots : undefined;
  let ambAdded = 0;
  for (const amb of ambiguities) {
    if (ambAdded >= 2 || questions.length >= maxPerRound) break;
    const relatedSlot = pickAmbiguitySlot(amb, ctx.slots, seenSlots);
    if (!relatedSlot) continue;
    if (secondAllowed && !secondAllowed.includes(relatedSlot)) continue;
    const existing = questions.some((q) => q.slot === relatedSlot);
    if (existing || seenSlots.has(relatedSlot)) continue;
    const opts = amb.options.slice(0, 4).map((v, i) => ({ value: String(v).slice(0, 80), recommended: i === 0 }));
    const q: Question = {
      id: `q_${relatedSlot}_amb${ambAdded + 1}`,
      slot: relatedSlot,
      label: (SLOT_LABELS[relatedSlot] ?? "补充确认").slice(0, 10),
      question: `关于"${amb.description.slice(0, 30)}"，你更倾向哪种理解？`.slice(0, 80),
      type: "single",
      options: opts,
      default: opts[0].value,
      required: false,
      reason: "消除需求中的歧义",
      placeholder: "",
    };
    questions.push(q);
    seenSlots.add(relatedSlot);
    ambAdded++;
  }

  questions = questions.slice(0, maxPerRound);

  // 保底：裁剪后为空且仍需追问 → 降级模板补题；仍为 0 → 调用方转 generate
  if (questions.length === 0) {
    const allowedFallback = ctx.round >= 2 && ctx.secondRoundAllowedSlots ? new Set(ctx.secondRoundAllowedSlots) : null;
    let missing = SLOT_KEYS.filter(
      (k) => (ctx.slots[k]?.status ?? "missing") !== "confirmed" && !(ctx.looksLikePrompt && (k === "output_format" || k === "length")),
    );
    if (allowedFallback) missing = missing.filter((k) => allowedFallback.has(k));
    if (allowedFallback && missing.length === 0) {
      // 第二轮没有可追问的允许槽位（例如关键题已被全部回答）→ 不再追问，由调用方转为 ready
      return { questions: [], warnings, dropped };
    }
    missing.sort((a, b) => SLOT_PRIORITY[a] - SLOT_PRIORITY[b]);
    if (missing.length === 0) {
      return { questions: [], warnings, dropped };
    }
    const picked: SlotKey[] = [];
    if (ctx.shortInput && ctx.round <= 1) {
      picked.push("goal");
    } else {
      for (const k of missing) {
        if (picked.length >= Math.min(2, maxPerRound)) break;
        picked.push(k);
      }
      if (!picked.includes("goal") && ctx.slots.goal?.status !== "confirmed" && picked.length < maxPerRound) {
        picked.unshift("goal");
      }
    }
    questions = picked.slice(0, maxPerRound).map((k, i) => buildFallbackQuestion(k, String(i + 1)));
    warnings.push({ code: "fallback_questions", message: "已使用默认问题模板补全追问" });
  }

  // 按优先级排序（补题后再次排序）
  questions.sort((a, b) => (SLOT_PRIORITY[a.slot] ?? 99) - (SLOT_PRIORITY[b.slot] ?? 99));
  return { questions: questions.slice(0, maxPerRound), warnings, dropped };
}

function pickAmbiguitySlot(amb: Ambiguity, slots: Record<string, SlotState>, seen: Set<string>): string | null {
  const desc = (amb.description ?? "").toLowerCase();
  const map: Array<[RegExp, string]> = [
    [/(读者|给谁|受众|对象|audience)/, "audience"],
    [/(语气|风格|tone)/, "tone_style"],
    [/(字数|篇幅|长度|多长|length)/, "length"],
    [/(格式|形式|输出|排版|表格|json|format)/, "output_format"],
    [/(约束|禁止|要求|限制|不能)/, "constraints"],
    [/(背景|素材|上下文|已有|资料)/, "background"],
    [/(目标|目的|用途|goal)/, "goal"],
  ];
  for (const [re, key] of map) {
    if (re.test(desc) && slots[key]?.status !== "confirmed" && !seen.has(key)) return key;
  }
  for (const key of ["goal", "audience", "background", "constraints", "output_format", "length", "tone_style"]) {
    if (slots[key]?.status !== "confirmed" && !seen.has(key)) return key;
  }
  return null;
}

/** 极短输入首题替换为动作确认题（§7.4.3） */
export function applyActionConfirmFirst(questions: Question[], rawInput: string, round: number): Question[] {
  const pre = precheck(rawInput);
  if (round <= 1 && (pre.rules.includes("R1") || pre.rules.includes("R2"))) {
    const actionQ: Question = { ...ACTION_CONFIRM_QUESTION, id: `q_goal_confirm_${round}` };
    const rest = questions.filter((q) => q.slot !== "goal");
    return [actionQ, ...rest].slice(0, LIMITS.maxRequestsPerRound);
  }
  return questions;
}

export interface AnswerInput {
  questionId: string;
  kind: "option" | "multiple" | "text" | "other" | "skip";
  value?: string | string[];
  values?: string[];
  otherText?: string;
}

export interface AnswersWave {
  round: number;
  questions: Question[];
  answers: AnswerInput[];
  extraNote?: string;
}

function standardDefaults(): Record<SlotKey, string> {
  return {
    goal: "按原始需求完成一份清晰可用的内容",
    audience: FALLBACK_QUESTIONS.audience.default,
    background: FALLBACK_QUESTIONS.background.default,
    constraints: "不编造未提供的数据与事实",
    output_format: "结构清晰的 Markdown 文档",
    length: "500 字左右",
    tone_style: "客观简洁",
  };
}

/** 简要"已了解"摘要：取原文前 3 个要点 */
export function buildKnownSummary(rawInput: string, answers?: AnswersWave[]): string {
  const text = (rawInput ?? "").replace(/\s+/g, " ").trim();
  let parts = text
    .split(/[，,。；;！!？?\n]/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  // "帮我写个周报" 这类前缀单独保留为任务标题
  if (parts.length > 4) parts = parts.slice(0, 4);
  let summary = parts.join("｜");
  if (summary.length > 80) summary = summary.slice(0, 80) + "…";
  const extra = (answers ?? [])
    .map((w) => (w.extraNote ?? "").trim())
    .filter(Boolean)
    .join("；");
  if (extra) summary += `｜补充：${extra.slice(0, 40)}`;
  return summary;
}

function normalizeSource(s: unknown, fallback: "inferred" | "default" = "inferred"): SlotValue["source"] {
  return s === "user" || s === "answer" || s === "inferred" || s === "default" ? s : fallback;
}

/**
 * 答案合并为 Brief（§7.5 mergeBrief）
 * 优先级：后续轮次明确回答 > 第一轮明确回答 > 原文明确写出 > 推断 > 默认
 */
export function mergeBrief(args: {
  rawInput: string;
  analysis: { brief_draft?: BriefDraft; task?: { domain?: string; action?: string; subject?: string }; slots?: SlotState[] };
  previousBrief?: Brief | null;
  waves: AnswersWave[];
  lang?: "zh-CN" | "en";
}): Brief {
  const draft: BriefDraft = args.analysis.brief_draft ?? {};
  const inferredTask = inferTask(args.rawInput);
  const domainRaw = args.analysis.task?.domain;
  const actionRaw = args.analysis.task?.action;
  const domain = TASK_DOMAINS.includes(domainRaw as any) ? (domainRaw as string) : inferredTask.domain;
  const action = TASK_ACTIONS.includes(actionRaw as any) ? (actionRaw as string) : inferredTask.action;
  const lang = args.lang ?? detectLang(args.rawInput);

  const assumptions: string[] = [];
  const addAssumption = (s: string) => {
    const t = s.trim();
    if (t && !assumptions.includes(t)) assumptions.push(t);
  };

  const defaults = standardDefaults();
  const fields: Record<"goal" | "audience" | "background" | "outputFormat" | "toneStyle" | "length", SlotValue> = {
    goal: { value: "", source: "default" },
    audience: { value: "", source: "default" },
    background: { value: "", source: "default" },
    outputFormat: { value: "", source: "default" },
    toneStyle: { value: "", source: "default" },
    length: { value: "", source: "default" },
  };
  const fieldLabel: Record<string, string> = {
    goal: "任务目标",
    audience: "目标读者",
    background: "背景信息",
    outputFormat: "输出格式",
    toneStyle: "语气风格",
    length: "篇幅",
  };

  // 1. 基础 Brief = 首轮 brief_draft（若已有 previousBrief 则以其为底）
  const draftField = (key: keyof typeof fields, raw: { value?: string; source?: string; confidence?: number } | undefined) => {
    const v = String(raw?.value ?? "").trim();
    if (!v) return;
    fields[key] = { value: v, source: normalizeSource(raw?.source, "inferred"), confidence: raw?.confidence ?? 0 };
  };
  if (args.previousBrief) {
    fields.goal = { ...args.previousBrief.goal };
    fields.audience = { ...args.previousBrief.audience };
    fields.background = { ...args.previousBrief.background };
    fields.outputFormat = { ...args.previousBrief.outputFormat };
    fields.toneStyle = { ...args.previousBrief.toneStyle };
    fields.length = { ...args.previousBrief.length };
    for (const a of args.previousBrief.assumptions ?? []) addAssumption(a);
  } else {
    draftField("goal", draft.goal);
    draftField("audience", draft.audience);
    draftField("background", draft.background);
    draftField("outputFormat", draft.outputFormat);
    draftField("toneStyle", draft.toneStyle);
    draftField("length", draft.length);
  }
  if (!args.previousBrief) for (const a of draft.assumptions ?? []) addAssumption(a);

  // 约束集合
  const constraintsMap = new Map<string, BriefConstraint>();
  const addConstraint = (value: string, source: BriefConstraint["source"], hard: boolean, confidence = 0) => {
    const v = value.trim();
    if (!v) return;
    const existing = constraintsMap.get(v);
    if (existing) {
      if (source === "answer") {
        existing.source = "answer";
        existing.hard = true;
      }
      return;
    }
    constraintsMap.set(v, { value: v, source, hard, confidence });
  };
  const baseConstraints = args.previousBrief?.constraints ?? draft.constraints ?? [];
  for (const c of baseConstraints) {
    const v = String(c?.value ?? "").trim();
    if (v) addConstraint(v, normalizeSource(c?.source, "inferred"), c?.hard !== false, c?.confidence ?? 0);
  }

  const slotToField: Record<string, keyof typeof fields | "constraints"> = {
    goal: "goal",
    audience: "audience",
    background: "background",
    output_format: "outputFormat",
    tone_style: "toneStyle",
    length: "length",
    constraints: "constraints",
  };
  const labelOf = (slot: string) => SLOT_LABELS[slot] ?? slot;

  // 2. 逐轮应用回答
  const skippedKeySlots = new Set<string>();
  const answeredSlots = new Set<string>();
  for (const wave of args.waves ?? []) {
    for (const ans of wave.answers ?? []) {
      const q = wave.questions.find((x) => x.id === ans.questionId);
      if (!q) continue;
      const fieldKey = slotToField[q.slot];
      if (!fieldKey) continue;
      const kind = ans.kind;

      if (kind === "skip") {
        const defaultVal = (q.default || defaults[q.slot as SlotKey] || "").trim();
        if (fieldKey === "constraints") {
          addConstraint(defaultVal, "default", true);
          addAssumption(`未确认${labelOf(q.slot)}，按默认处理：${defaultVal}`);
        } else {
          const f = fields[fieldKey];
          if (f.source !== "user" && f.source !== "answer" && !f.value) {
            fields[fieldKey] = { value: defaultVal, source: "default", confidence: 0 };
          }
          // 已由原文/回答明确的内容不覆盖，但仍记录已跳过
          if (q.slot === "goal" || q.slot === "output_format") skippedKeySlots.add(q.slot);
          addAssumption(`未确认${q.label || labelOf(q.slot)}，按默认处理：${defaultVal}`);
        }
        continue;
      }

      if (kind === "multiple") {
        const values = (Array.isArray(ans.values) ? ans.values : Array.isArray(ans.value) ? (ans.value as string[]) : []) as string[];
        const cleaned = values.map((v) => String(v).trim()).filter((v) => v && !isOtherOption(q, v));
        if (cleaned.length === 0) continue;
        for (const v of cleaned) addConstraint(v, "answer", true, 1);
        answeredSlots.add(q.slot);
        continue;
      }

      if (kind === "text") {
        const val = String(Array.isArray(ans.value) ? ans.value.join(" ") : (ans.value ?? "")).trim();
        if (!val || val === q.default) continue;
        if (fieldKey === "constraints") {
          addConstraint(val, "answer", true, 1);
        } else {
          const prev = fields[fieldKey];
          if (prev.value && (prev.source === "user" || prev.source === "answer") && prev.value !== val) {
            // 原文与回答冲突 → 以回答为准并记录
            fields[fieldKey] = { value: val, source: "answer", confidence: 1 };
            addAssumption(`已按你的回答覆盖原文中的${fieldLabel[fieldKey]}：${val.slice(0, 40)}`);
          } else if (prev.value && prev.source === "answer") {
            fields[fieldKey] = { value: `${prev.value}\n${val}`, source: "answer", confidence: 1 };
          } else if (prev.value && prev.source === "user") {
            fields[fieldKey] = { value: `${prev.value}\n${val}`, source: "answer", confidence: 1 };
          } else {
            fields[fieldKey] = { value: val, source: "answer", confidence: 1 };
          }
        }
        answeredSlots.add(q.slot);
        continue;
      }

      // option / other
      let val = "";
      if (kind === "other") {
        val = String(ans.otherText ?? "").trim();
      } else {
        val = String(Array.isArray(ans.value) ? ans.value.join(" ") : (ans.value ?? "")).trim();
        if (isOtherOption(q, val)) {
          const otherText = String(ans.otherText ?? "").trim();
          val = otherText;
        }
      }
      if (!val) continue;
      if (fieldKey === "constraints") {
        for (const part of val
          .split(/[；;\n]/)
          .map((s) => s.trim())
          .filter(Boolean))
          addConstraint(part, "answer", true, 1);
      } else {
        const prev = fields[fieldKey];
        if (
          q.slot === "goal" &&
          prev.value &&
          prev.source === "user" &&
          !prev.value.includes(val) &&
          wave.round === 1 &&
          prev.source === "user" &&
          prev.value.length > 0 &&
          wave.questions.length > 0 &&
          args.previousBrief
        ) {
          fields[fieldKey] = { value: val, source: "answer", confidence: 1 };
        } else {
          fields[fieldKey] = { value: val, source: "answer", confidence: 1 };
        }
      }
      answeredSlots.add(q.slot);
    }
    const note = (wave.extraNote ?? "").trim();
    if (note) {
      const bg = fields.background;
      fields.background = {
        value: bg.value ? `${bg.value}\n${note}` : note,
        source: "answer",
        confidence: 1,
      };
      if (note.length < 40) answeredSlots.add("background");
    }
  }

  // 3. 推导槽位默认值
  if (!fields.goal.value) {
    fields.goal = { value: defaults.goal, source: "default", confidence: 0 };
    addAssumption(`未确认任务目标，按默认处理：${defaults.goal}`);
  }
  if (!fields.outputFormat.value) {
    fields.outputFormat = { value: defaults.output_format, source: "default", confidence: 0 };
    addAssumption(`未确认输出格式，按默认处理：${defaults.output_format}`);
  }
  if (!fields.audience.value) {
    fields.audience = { value: defaults.audience, source: "default", confidence: 0 };
    addAssumption(`未确认目标读者，按默认处理：${defaults.audience}`);
  }
  if (!fields.background.value) {
    fields.background = { value: args.rawInput.trim(), source: "user", confidence: 1 };
  }
  if (!fields.toneStyle.value) {
    fields.toneStyle = { value: defaults.tone_style, source: "default", confidence: 0 };
    addAssumption(`未确认语气风格，按默认处理：${defaults.tone_style}`);
  }
  if (!fields.length.value) {
    fields.length = { value: defaults.length, source: "default", confidence: 0 };
    addAssumption(`未确认篇幅，按默认处理：${defaults.length}`);
  }

  // 4. 规范化：constraints 恒至少 1 条
  if (constraintsMap.size === 0) {
    constraintsMap.set(defaults.constraints, { value: defaults.constraints, source: "default", hard: true, confidence: 0 });
    addAssumption(`未确认约束要求，按默认处理：${defaults.constraints}`);
  }

  // 5. 所有 inferred/default 都必须能追溯到 assumptions
  for (const key of Object.keys(fields) as Array<keyof typeof fields>) {
    const f = fields[key];
    if (f.source === "inferred" || f.source === "default") {
      const label = fieldLabel[key];
      const hasRecord = assumptions.some((a) => a.includes(label) || a.includes(f.value.slice(0, 8)));
      if (!hasRecord) addAssumption(`未确认${label}，按默认处理：${f.value}`);
    }
  }
  for (const c of constraintsMap.values()) {
    if (c.source === "inferred" || c.source === "default") {
      const hasRecord = assumptions.some((a) => a.includes(c.value.slice(0, 8)) || a.includes("约束"));
      if (!hasRecord) addAssumption(`未确认约束要求，按默认处理：${c.value}`);
    }
  }

  const openQuestions: string[] = [];
  for (const q of [...(args.previousBrief?.openQuestions ?? []), ...(draft.openQuestions ?? [])]) {
    const t = String(q ?? "").trim();
    if (t && !openQuestions.includes(t)) openQuestions.push(t);
  }

  return {
    version: (args.previousBrief?.version ?? 0) + 1,
    rawInput: args.rawInput,
    lang,
    task: { domain, action, actionType: actionTypeOf(action), subject: args.analysis.task?.subject },
    goal: fields.goal,
    audience: fields.audience,
    background: fields.background,
    constraints: [...constraintsMap.values()],
    outputFormat: fields.outputFormat,
    toneStyle: fields.toneStyle,
    length: fields.length,
    assumptions,
    openQuestions,
  };
}

function isOtherOption(q: Question, value: string): boolean {
  if (q.type === "text") return false;
  if (/^其他/.test(value) && q.options.some((o) => /^其他/.test(o.value) && o.value === value)) return true;
  return false;
}

/** 语言判断：中文为主 → zh-CN，英文为主 → en */
export function detectLang(text: string): "zh-CN" | "en" {
  const t = text ?? "";
  const cjk = (t.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const latin = (t.match(/[A-Za-z]/g) ?? []).length;
  if (cjk === 0 && latin > 10) return "en";
  if (cjk > 0 && cjk * 3 >= latin) return "zh-CN";
  if (cjk > 0) return "zh-CN";
  return "en";
}

/**
 * 回答后"是否需要第二轮追问"判定（§7.5 末尾伪代码）
 */
export function shouldAskSecondRound(args: {
  round: number;
  questions: Question[];
  answers: AnswerInput[];
  extraNote?: string;
  brief: Brief;
  slots: Record<string, SlotState>;
  score: number;
  hadHighAmbiguity?: boolean;
}): boolean {
  if (args.round >= LIMITS.maxClarifyRounds) return false;
  if (args.score >= LIMITS.scoreGenerateThreshold) return false;
  let skippedCritical = false;
  let answeredCount = 0;
  for (const ans of args.answers) {
    const q = args.questions.find((x) => x.id === ans.questionId);
    if (!q) continue;
    if (ans.kind === "skip") {
      if (q.slot === "goal" || q.slot === "output_format") skippedCritical = true;
    } else {
      const hasValue =
        ans.kind === "multiple"
          ? (Array.isArray(ans.values) && ans.values.length > 0) || (Array.isArray(ans.value) && ans.value.length > 0)
          : Boolean(
              String(
                ans.kind === "other" ? (ans.otherText ?? "") : Array.isArray(ans.value) ? ans.value.join("") : (ans.value ?? ""),
              ).trim(),
            );
      if (hasValue) answeredCount++;
    }
  }
  const note = (args.extraNote ?? "").trim();
  const shortAnswers = answeredCount === 0 || (note.length > 0 && note.length < 8);
  const conflictFromNote = note.length > 0;
  if (skippedCritical && args.score < LIMITS.scoreGenerateThreshold) return true;
  if (args.hadHighAmbiguity && note.length < 8 && args.score < LIMITS.scoreGenerateThreshold) return true;
  if (conflictFromNote && args.score < LIMITS.scoreGenerateThreshold && skippedCritical) return true;
  return skippedCritical && shortAnswers;
}
