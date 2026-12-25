/** 参考资源导航静态清单（F14，V1.1；来源 §17.2，核对日期 2026-12-24；仅外链，不抓取不代理） */
export interface ReferenceLink {
  id: string;
  name: string;
  url: string;
  category: "cn_prompt" | "community" | "generator" | "marketplace" | "image_prompt" | "guide" | "platform";
  purpose: string;
  source: string;
  verifiedAt: string;
}

export const REFERENCE_CATEGORIES: Array<{ id: ReferenceLink["category"]; label: string }> = [
  { id: "guide", label: "提示工程指南" },
  { id: "cn_prompt", label: "中文提示词" },
  { id: "community", label: "提示词社区" },
  { id: "generator", label: "生成与优化器" },
  { id: "marketplace", label: "提示词市场" },
  { id: "image_prompt", label: "AI 绘画提示词（外部入口）" },
  { id: "platform", label: "整合平台" },
];

export const REFERENCE_LINKS: ReferenceLink[] = [
  {
    id: "best-chinese-prompt",
    name: "最棒的中文提示词大全",
    url: "https://github.com/K-Render/best-chinese-prompt",
    category: "cn_prompt",
    purpose: "开源中文提示词合集，可作中文表达与结构参考",
    source: "github.com/outlookcat/prompt#1",
    verifiedAt: "2026-12-24",
  },
  {
    id: "aishort",
    name: "ChatGPT 提示词社区（AIShort）",
    url: "https://www.aishort.top/",
    category: "community",
    purpose: "社区分享的提示词与使用技巧",
    source: "github.com/outlookcat/prompt#2",
    verifiedAt: "2026-12-24",
  },
  {
    id: "promptperfect",
    name: "PromptPerfect",
    url: "https://promptperfect.jina.ai/zh-CN/",
    category: "generator",
    purpose: "在线提示词生成与优化工具（第三方服务）",
    source: "github.com/outlookcat/prompt#3",
    verifiedAt: "2026-12-24",
  },
  {
    id: "promptbase",
    name: "PromptBase",
    url: "https://promptbase.com/",
    category: "marketplace",
    purpose: "提示词交易市场，了解商业化形态",
    source: "github.com/outlookcat/prompt#4",
    verifiedAt: "2026-12-24",
  },
  {
    id: "prompthunt",
    name: "Prompt Hunt",
    url: "https://www.prompthunt.com/",
    category: "marketplace",
    purpose: "图像生成提示词探索与分享社区",
    source: "github.com/outlookcat/prompt#4",
    verifiedAt: "2026-12-24",
  },
  {
    id: "snackprompt",
    name: "Snack Prompt",
    url: "https://snackprompt.com/",
    category: "marketplace",
    purpose: "社区驱动的提示词分享平台",
    source: "github.com/outlookcat/prompt#4",
    verifiedAt: "2026-12-24",
  },
  {
    id: "mj-helper",
    name: "Midjourney Prompt Helper",
    url: "https://promptfolder.com/midjourney-prompt-helper/",
    category: "image_prompt",
    purpose: "Midjourney 提示词辅助工具（外部链接）",
    source: "github.com/outlookcat/prompt#5",
    verifiedAt: "2026-12-24",
  },
  {
    id: "krwoo",
    name: "免费 AI 绘画提示词生成器",
    url: "https://prompt.krwoo.com/",
    category: "image_prompt",
    purpose: "面向绘画模型的提示词生成入口（外部链接）",
    source: "github.com/outlookcat/prompt#5",
    verifiedAt: "2026-12-24",
  },
  {
    id: "baihezi",
    name: "Stable Diffusion 提示词生成器",
    url: "https://www.baihezi.com/prompt-generator",
    category: "image_prompt",
    purpose: "Stable Diffusion 提示词生成工具（外部链接）",
    source: "github.com/outlookcat/prompt#5",
    verifiedAt: "2026-12-24",
  },
  {
    id: "promptingguide",
    name: "提示工程指南（Prompt Engineering Guide）",
    url: "https://www.promptingguide.ai/zh",
    category: "guide",
    purpose: "提示工程方法与技巧的系统性参考资料",
    source: "github.com/outlookcat/prompt#6",
    verifiedAt: "2026-12-24",
  },
  {
    id: "google-guide",
    name: "Google Cloud 提示工程指南",
    url: "https://cloud.google.com/ai/generative-ai/docs/prompt-engineering-guide?hl=zh-cn",
    category: "guide",
    purpose: "官方提示设计指南，覆盖格式、约束与安全",
    source: "github.com/outlookcat/prompt#6",
    verifiedAt: "2026-12-24",
  },
  {
    id: "flowgpt",
    name: "FlowGPT",
    url: "https://flowgpt.com/",
    category: "platform",
    purpose: "整合式提示词与角色平台（外部链接）",
    source: "github.com/outlookcat/prompt#7",
    verifiedAt: "2026-12-24",
  },
  {
    id: "krea",
    name: "KREA",
    url: "https://www.krea.ai/home",
    category: "platform",
    purpose: "生成式视觉工具平台（外部链接）",
    source: "github.com/outlookcat/prompt#7",
    verifiedAt: "2026-12-24",
  },
  {
    id: "openart",
    name: "OpenArt",
    url: "https://openart.ai/",
    category: "platform",
    purpose: "AI 图像生成与编辑平台（外部链接）",
    source: "github.com/outlookcat/prompt#7",
    verifiedAt: "2026-12-24",
  },
];
