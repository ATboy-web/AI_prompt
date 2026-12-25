/** 常量与槽位目录（§7.1、§7.2、§7.3） */
import type { ModuleKey } from "./structure";

export const APP_VERSION = "1.3.0";
export const APP_NAME = "提示词工坊 PromptCraft";

export const LIMITS = {
  rawInputMax: 4000,
  titleMax: 30,
  instructionMax: 200,
  answerTextMax: 300,
  editorMax: 20000,
  editorMin: 1,
  searchQueryMax: 80,
  searchQueriesMax: 3,
  placeholderValueMax: 500,
  extraMessageMax: 500,
  noteMax: 100,
  configNameMax: 30,
  modelListMax: 200,
  maxLlmConfigs: 5,
  maxSearchConfigs: 3,
  maxVersionsPerSession: 200,
  versionContentMaxBytes: 64 * 1024,
  answerMaxBytes: 64 * 1024,
  sessionListLimit: 20,
  sessionListLimitMax: 50,
  maxRequestsPerRound: 4,
  runMaxPlaceholders: 5,
  maxRequestsSecondRound: 2,
  maxClarifyRounds: 2,
  scoreGenerateThreshold: 80,
  scoreCriticalConfidence: 0.7,
  scoreVeryLowThreshold: 25,
  shortInputLength: 10,
  evalMinInputLength: 15,
  generalInputLength: 20,
  multiTaskMinLength: 40,
  apiCallsKeepMax: 5000,
  externalApiBodyMaxBytes: 256 * 1024,
  maxExternalApiKeys: 5,
} as const;

export const SLOT_KEYS = ["goal", "audience", "background", "constraints", "output_format", "length", "tone_style"] as const;
export type SlotKey = (typeof SLOT_KEYS)[number];

export const SLOT_CATALOG: Array<{
  key: string;
  name: string;
  weight: number;
  critical: "yes" | "no" | "task";
  priority: number | null;
  desc: string;
}> = [
  { key: "goal", name: "任务目标", weight: 30, critical: "yes", priority: 1, desc: "要完成什么、达成什么结果" },
  { key: "output_format", name: "输出格式", weight: 20, critical: "yes", priority: 5, desc: "交付物形式：文档/表格/列表/JSON/字数结构" },
  { key: "audience", name: "目标读者/使用者", weight: 15, critical: "task", priority: 2, desc: "内容给谁看，决定语气与详略" },
  { key: "constraints", name: "约束与边界", weight: 15, critical: "yes", priority: 4, desc: "必须/禁止/限制/保留信息" },
  { key: "background", name: "背景与素材", weight: 10, critical: "no", priority: 3, desc: "已有信息、上下文、可用材料" },
  { key: "tone_style", name: "语气风格", weight: 5, critical: "no", priority: 7, desc: "正式/口语、专业/亲切等" },
  { key: "length", name: "篇幅", weight: 5, critical: "no", priority: 6, desc: "长度或信息密度" },
];

export const SLOT_PRIORITY: Record<string, number> = {
  goal: 1,
  audience: 2,
  background: 3,
  constraints: 4,
  output_format: 5,
  length: 6,
  tone_style: 7,
};

export const SLOT_LABELS: Record<string, string> = {
  goal: "任务目标",
  audience: "目标读者",
  background: "背景信息",
  constraints: "约束要求",
  output_format: "输出格式",
  length: "篇幅",
  tone_style: "语气风格",
};

export const TASK_DOMAINS = ["writing", "coding", "analysis", "design", "translation", "learning", "business", "daily", "other"] as const;
export const TASK_ACTIONS = [
  "create",
  "rewrite",
  "summarize",
  "translate",
  "optimize",
  "analyze",
  "brainstorm",
  "plan",
  "explain",
  "other",
] as const;

export const ACTION_TYPE_MAP: Record<string, "create" | "transform" | "review"> = {
  create: "create",
  rewrite: "transform",
  summarize: "transform",
  translate: "transform",
  optimize: "review",
  analyze: "review",
  brainstorm: "create",
  plan: "create",
  explain: "review",
  other: "create",
};

export const QUICK_ACTIONS: Array<{
  action: "enrich" | "strengthen" | "simplify" | "rephrase" | "proofread" | "translate";
  label: string;
  hint: string;
}> = [
  { action: "enrich", label: "补充", hint: "补上漏掉的关键信息" },
  { action: "strengthen", label: "加强", hint: "让要求更具体、更严格" },
  { action: "simplify", label: "精简", hint: "去掉冗余，保留关键要求" },
  { action: "rephrase", label: "改写", hint: "换个更清晰专业的表达" },
  { action: "proofread", label: "纠错", hint: "修正错别字、语病和逻辑矛盾" },
  { action: "translate", label: "翻译", hint: "输出为另一种语言的提示词" },
];

export const VERSION_SOURCE_LABELS: Record<string, string> = {
  initial: "首次生成",
  initial_partial: "首次生成（中断）",
  regenerate: "重新生成",
  manual: "手动编辑",
  quick_action: "AI 修改",
  instruction: "AI·指令",
  restore: "恢复",
};

export const CHANGE_TYPE_LABELS: Record<string, string> = {
  initial: "首次生成",
  regenerate: "重新生成",
  manual_edit: "手动编辑",
  enrich: "AI·补充",
  strengthen: "AI·加强",
  simplify: "AI·精简",
  rephrase: "AI·改写",
  proofread: "AI·纠错",
  translate: "AI·翻译",
  instruction: "AI·指令",
  restore: "恢复",
  complete: "AI·补充补全",
};

export const STATUS_LABELS: Record<string, string> = {
  draft: "草稿",
  analyzing: "分析中",
  clarifying: "待回答",
  ready: "待生成",
  generating: "生成中",
  reviewing: "已完成",
  revising: "修改中",
  error: "异常",
};

export const PURPOSE_LABELS: Record<string, string> = {
  analyze: "需求分析",
  generate: "生成提示词",
  revise: "修改提示词",
  repair: "结构修复",
  search_plan: "搜索规划",
  run: "提示词试跑",
  run_tool: "试跑·工具调用",
  search: "联网搜索",
  search_test: "测试搜索",
  test_connection: "测试连接",
  models_list: "拉取模型列表",
  external_api: "对外 API",
};

export const EXAMPLE_REQUESTS: Array<{ label: string; text: string }> = [
  {
    label: "写周报",
    text: "帮我写个周报，我这周做了用户登录模块、修了 3 个 bug、开了两次评审会",
  },
  {
    label: "优化代码",
    text: "帮我优化这段代码：`function calc(list){ let s=0; for(let i=0;i<list.length;i++){ s+=list[i].price*list[i].num } return s }`",
  },
  {
    label: "小红书文案",
    text: "写一篇小红书文案，介绍我们新出的便携咖啡机，主打一键萃取、体积小、适合办公室",
  },
];

export const DEFAULT_PLACEHOLDER_MSG = "请按照以上要求，完成这项任务。";

/** 是否纯空白/纯标点（F01-01） */
export function isMeaningfulText(text: string): boolean {
  const t = (text ?? "").trim();
  if (!t) return false;
  return /[\p{L}\p{N}]/u.test(t);
}

export const MODULE_LIST: Array<{ key: ModuleKey; index: number }> = [
  { key: "role", index: 1 },
  { key: "task", index: 2 },
  { key: "context", index: 3 },
  { key: "constraints", index: 4 },
  { key: "format", index: 5 },
  { key: "tone", index: 6 },
  { key: "examples", index: 7 },
  { key: "steps", index: 8 },
];
