/** 降级问题模板（§7.4.2、§7.4.3），前后端共用 */
import type { Question } from "./types";
import type { SlotKey } from "./constants";

export interface FallbackQuestionTemplate {
  slot: SlotKey;
  label: string;
  question: string;
  type: "single" | "multiple" | "text";
  options: { value: string; recommended?: boolean }[];
  default: string;
  reason: string;
  placeholder?: string;
}

export const FALLBACK_QUESTIONS: Record<SlotKey, FallbackQuestionTemplate> = {
  goal: {
    slot: "goal",
    label: "目标效果",
    question: "你希望这份内容重点达成什么效果？",
    type: "single",
    options: [
      { value: "清楚传达信息（默认）", recommended: true },
      { value: "说服或争取支持", recommended: false },
      { value: "展示专业能力", recommended: false },
      { value: "其他", recommended: false },
    ],
    default: "清楚传达信息（默认）",
    reason: "决定提示词的核心目标写法",
  },
  output_format: {
    slot: "output_format",
    label: "输出形式",
    question: "你希望输出成什么形式？",
    type: "single",
    options: [
      { value: "结构清晰的 Markdown 文档（默认）", recommended: true },
      { value: "简短列表", recommended: false },
      { value: "表格", recommended: false },
      { value: "其他", recommended: false },
    ],
    default: "结构清晰的 Markdown 文档（默认）",
    reason: "决定输出格式模块",
  },
  audience: {
    slot: "audience",
    label: "目标读者",
    question: "这份内容主要给谁看？",
    type: "single",
    options: [
      { value: "同事或团队内部（默认）", recommended: true },
      { value: "领导或客户", recommended: false },
      { value: "公开发布的读者", recommended: false },
      { value: "其他", recommended: false },
    ],
    default: "同事或团队内部（默认）",
    reason: "决定语气与详略",
  },
  background: {
    slot: "background",
    label: "背景素材",
    question: "有哪些现成的背景或素材需要写进去？",
    type: "text",
    options: [],
    default: "按原始需求中已提供的信息处理",
    reason: "决定背景模块的内容",
    placeholder: "可粘贴已有材料要点，或直接跳过",
  },
  constraints: {
    slot: "constraints",
    label: "约束要求",
    question: "有没有必须遵守的要求或不能出现的内容？",
    type: "multiple",
    options: [
      { value: "不编造未提供的数据与事实", recommended: true },
      { value: "不出现特定词汇（如竞品名）", recommended: false },
      { value: "必须保留已有结构或格式", recommended: false },
      { value: "控制篇幅", recommended: false },
    ],
    default: "不编造未提供的数据与事实",
    reason: "决定约束与规则模块",
  },
  tone_style: {
    slot: "tone_style",
    label: "语气风格",
    question: "希望是什么语气风格？",
    type: "single",
    options: [
      { value: "客观简洁（默认）", recommended: true },
      { value: "正式书面", recommended: false },
      { value: "轻松口语", recommended: false },
      { value: "热情有感染力", recommended: false },
    ],
    default: "客观简洁（默认）",
    reason: "决定语气与风格模块",
  },
  length: {
    slot: "length",
    label: "篇幅长度",
    question: "希望篇幅多长？",
    type: "single",
    options: [
      { value: "300 字以内（默认）", recommended: true },
      { value: "500 字左右", recommended: false },
      { value: "800 字左右", recommended: false },
      { value: "不限，讲清楚即可", recommended: false },
    ],
    default: "300 字以内（默认）",
    reason: "决定篇幅要求",
  },
};

/** §7.4.3 极短输入的"动作确认题"（slot=goal, text/single） */
export const ACTION_CONFIRM_QUESTION: Omit<Question, "id"> = {
  slot: "goal",
  label: "任务",
  question: "你具体希望我帮你做什么？",
  type: "single",
  options: [
    { value: "写一份新内容（文章、文案、邮件、方案等）", recommended: true },
    { value: "修改、润色或精简已有内容", recommended: false },
    { value: "总结、提炼或解释已有内容", recommended: false },
    { value: "其他（请补充说明）", recommended: false },
  ],
  default: "写一份新内容（文章、文案、邮件、方案等）",
  required: true,
  reason: "决定提示词的任务类型和结构侧重",
  placeholder: "",
};

/** 生成带 id 的降级问题 */
export function buildFallbackQuestion(slot: SlotKey, idSuffix = "1"): Question {
  const t = FALLBACK_QUESTIONS[slot];
  return {
    id: `q_${slot}_${idSuffix}`,
    slot: t.slot,
    label: t.label,
    question: t.question,
    type: t.type,
    options: t.options.map((o) => ({ ...o })),
    default: t.default,
    required: slot === "goal" || slot === "output_format",
    reason: t.reason,
    placeholder: t.placeholder,
  };
}
