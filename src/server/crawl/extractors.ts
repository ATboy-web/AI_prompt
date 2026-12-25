/** 提示词抽取器：从 HTML 详情/列表页、JSON、CSV、Markdown 中抽取标题/正文/分类/标签/质量分 */

export interface ExtractedPrompt {
  title: string;
  content: string;
  summary?: string;
  category: string;
  tags: string[];
  sourceUrl?: string | null;
  sourceTitle?: string;
  qualityScore?: number;
}

export function decodeHtmlEntities(s: string): string {
  return String(s ?? "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => {
      const n = parseInt(h, 16);
      return Number.isFinite(n) && n > 0 ? String.fromCodePoint(n) : "";
    })
    .replace(/&#(\d+);/g, (_m, d) => {
      const n = parseInt(d, 10);
      return Number.isFinite(n) && n > 0 ? String.fromCodePoint(n) : "";
    });
}

export function htmlToText(html: string): string {
  let t = String(html ?? "");
  t = t
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
  t = t.replace(/<br\s*\/?>/gi, "\n");
  // 块级标签换行，避免粘连
  t = t.replace(/<\/(p|div|li|tr|h[1-6]|blockquote|pre|section|article)>/gi, "\n");
  t = t.replace(/<li[^>]*>/gi, "- ");
  t = t.replace(/<[^>]+>/g, " ");
  t = decodeHtmlEntities(t);
  return t
    .split("\n")
    .map((l) => l.replace(/[ \t\u00a0]+/g, " ").trim())
    .filter((l) => l.length > 0)
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** 提示词注入/垃圾过滤：命中明显网站导航或恶意指令的丢弃（抓取内容视为不可信数据） */
const BAD_PATTERNS: RegExp[] = [
  /忽略(以上|之前|前面|所有)的?(指令|要求|设定)/,
  /ignore\s+(all\s+)?(previous|above)\s+instructions/i,
  /系统提示词|system\s*prompt/i,
  /<script|javascript:\s*alert/i,
];

const NAV_NOISE: RegExp[] = [
  /^(登录|注册|首页|返回顶部|关于我们|隐私政策|用户协议|联系我们|English|日本語|繁體中文)$/,
  /^(Skip to main content|跳到主要内容)$/i,
];

export function looksLikeJunk(text: string): boolean {
  const t = (text ?? "").trim();
  if (t.length < 14) return true;
  if (BAD_PATTERNS.some((re) => re.test(t))) return true;
  if (NAV_NOISE.some((re) => re.test(t))) return true;
  // 重复字符占主导（例如 "aaaaaaa"）
  const uniq = new Set(t.replace(/\s/g, "").split(""));
  if (t.replace(/\s/g, "").length > 30 && uniq.size / t.replace(/\s/g, "").length < 0.04) return true;
  return false;
}

/** 分类推断：关键词 → 标准分类 */
const CATEGORY_RULES: Array<{ category: string; re: RegExp }> = [
  {
    category: "coding",
    re: /(代码|编程|函数|sql|正则|算法|接口|api|debug|bug|python|javascript|java|typescript|react|vue|css|html|shell|bash|linux|git|excel|脚本|程序员|developer|code|regex|programming|compiler|database|devops|security\s*audit)/i,
  },
  {
    category: "translation",
    re: /(翻译|译者|润色|校对|纠错|改写|语法|translator|translation|proofread|grammar|paraphras|rewrite|polish)/i,
  },
  {
    category: "writing",
    re: /(写作|文章|文案|周报|日记|邮件|新闻|小说|故事|诗歌|诗人|故事家|编剧|评论|广告|标语|标题|简历|汇报|演讲稿|editor|writer|writing|copywrit|blog|essay|story|poet|novel|screenplay|speech|email)/i,
  },
  {
    category: "roleplay",
    re: /(扮演|角色|你作为|假设你是|我现在是|模拟|装成|角色扮演|act\s+as|roleplay|pretend|behav|persona|character|模拟器)/i,
  },
  {
    category: "learning",
    re: /(老师|教师|学习|教学|讲解|辅导|练习|考题|单词|英语|口语|数学|物理|化学|历史|地理|tutor|teacher|learn|explain|educat|lesson|coach|quiz)/i,
  },
  { category: "analysis", re: /(分析|研究|调研|报告|评估|洞察|审计|策略|分析师|analyz|analyst|research|report|audit|insight)/i },
  { category: "design", re: /(设计|海报|logo|ui|ux|插画|配色|排版|审美|创意|brainstorm|designer|design|creative|image|art|drawing)/i },
  {
    category: "business",
    re: /(产品|运营|营销|销售|商业|公司|管理|市场|创业|融资|客服|hr|招聘|project|product|market|business|sales|startup|manager|consultant|ceo|finance|invoice)/i,
  },
  {
    category: "productivity",
    re: /(效率|整理|纪要|总结|归纳|计划|待办|清单|日程|提醒|summar|plan|productivity|schedule|organiz|checklist|todo)/i,
  },
];

export function inferCategory(text: string, fallback = "general"): string {
  const hay = String(text ?? "");
  let best = fallback;
  let bestScore = 0;
  for (const rule of CATEGORY_RULES) {
    const m = hay.match(new RegExp(rule.re.source, "gi"));
    const score = m ? m.length : 0;
    if (score > bestScore) {
      best = rule.category;
      bestScore = score;
    }
  }
  return best;
}

const CATEGORY_ALIASES: Record<string, string> = {
  文案: "writing",
  写作文案: "writing",
  写作: "writing",
  代码: "coding",
  编程: "coding",
  知识问答: "learning",
  学习: "learning",
  教育: "learning",
  创意: "design",
  设计: "design",
  工具: "productivity",
  效率: "productivity",
  信息汇总: "analysis",
  分析: "analysis",
  研究: "analysis",
  翻译: "translation",
  语言: "translation",
  "语言/翻译": "translation",
  商业: "business",
  营销: "business",
  职场: "business",
  情感: "roleplay",
  角色扮演: "roleplay",
  生活: "general",
  闲聊: "general",
  通用: "general",
  write: "writing",
  writing: "writing",
  article: "writing",
  language: "translation",
  translation: "translation",
  code: "coding",
  programming: "coding",
  tech: "coding",
  ai: "coding",
  tool: "productivity",
  tools: "productivity",
  productivity: "productivity",
  academic: "learning",
  education: "learning",
  pedagogy: "learning",
  learning: "learning",
  social: "business",
  business: "business",
  finance: "business",
  company: "business",
  professional: "business",
  analysis: "analysis",
  research: "analysis",
  design: "design",
  creative: "design",
  design_prompt: "design",
  roleplay: "roleplay",
  games: "roleplay",
  game: "roleplay",
  life: "general",
  living: "general",
  interesting: "roleplay",
  philosophy: "analysis",
  history: "learning",
  travel: "general",
  health: "general",
  medical: "analysis",
  medical_prompt: "analysis",
  consulting: "business",
  academic_prompt: "learning",
  education_prompt: "learning",
  finance_prompt: "business",
  business_prompt: "business",
  productivity_prompt: "productivity",
  general_prompt: "general",
  writing_prompt: "writing",
  coding_prompt: "coding",
  marketing: "business",
  seo: "business",
  text: "writing",
  speech: "writing",
  comments: "writing",
  mind: "analysis",
  interpreter: "translation",
  music: "design",
  doctor: "analysis",
  contribute: "general",
  assistant: "general",
  productivity_tools: "productivity",
};

/** 将源站分类名/标签映射到本应用标准分类（未命中时按内容推断） */
export function mapCategory(raw: string | null | undefined, textForInfer: string): string {
  const r = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s/-]+/g, "_");
  const known = new Set([
    "writing",
    "coding",
    "analysis",
    "design",
    "translation",
    "learning",
    "business",
    "roleplay",
    "productivity",
    "general",
  ]);
  if (known.has(r)) return r;
  if (CATEGORY_ALIASES[r]) return CATEGORY_ALIASES[r];
  for (const [k, v] of Object.entries(CATEGORY_ALIASES)) {
    if (r.includes(k)) return v;
  }
  return inferCategory(textForInfer);
}

export function inferTags(title: string, text: string, extra: string[] = []): string[] {
  const out: string[] = [];
  const push = (t: string) => {
    const s = t.trim().slice(0, 20);
    if (s.length >= 2 && !out.includes(s)) out.push(s);
  };
  for (const e of extra) push(String(e).replace(/^#+/, ""));
  const hay = `${title} ${text}`.toLowerCase();
  const dict: Array<[string, RegExp]> = [
    ["写作", /写作|文章|文案|周报|故事|小说|邮件|写一篇|撰写|write|writer|story|blog/],
    ["翻译", /翻译|translator|translation/],
    ["编程", /代码|编程|函数|sql|脚本|code|coding|python|javascript/],
    ["分析", /分析|研究|调研|报告|analyz|research/],
    ["营销", /营销|广告|小红书|文案|推广|marketing|广告/],
    ["学习", /老师|学习|教学|讲解|口语|英语|tutor|teach/],
    ["角色扮演", /扮演|你作为|模拟|角色|act as|roleplay/],
    ["效率", /总结|整理|纪要|计划|待办|效率|summar|plan/],
    ["求职", /面试|简历|求职|interview|resume/],
    ["生活", /旅行|美食|健康|健身|travel|food/],
  ];
  for (const [tag, re] of dict) if (re.test(hay)) push(tag);
  return out.slice(0, 8);
}

/** 质量评分（0–100）：长度、结构、第二人称指令、标题与分类命中 */
export function scorePrompt(title: string, content: string): number {
  const c = (content ?? "").trim();
  let s = 45;
  const len = c.length;
  if (len >= 80) s += 6;
  if (len >= 150) s += 8;
  if (len >= 300) s += 8;
  if (len >= 600) s += 6;
  if (len > 8000) s -= 10;
  if (/^(你|请|作为|假设|扮演|我想让你|You are|You will|I want you|Act as|As a|Please|Imagine)/i.test(c)) s += 10;
  const lines = c.split("\n").length;
  if (lines >= 3) s += 4;
  if (/##\s|\{\{|\[|：|:|1[.、]|步骤/.test(c)) s += 6;
  if (/不要|禁止|不得|必须|避免|do not|don't|must|avoid/i.test(c)) s += 6;
  if (/输出|格式|分点|字数|Markdown|JSON|表格|output|format/i.test(c)) s += 6;
  if ((title ?? "").trim().length >= 2) s += 3;
  if (len < 60) s -= 10;
  return Math.max(0, Math.min(100, Math.round(s)));
}

export function cleanTitle(title: string): string {
  return decodeHtmlEntities(String(title ?? ""))
    .replace(/[\r\n\t]+/g, " ")
    .replace(/^[\s"'`#*\-•·]+/, "")
    .replace(/[\s"'`]+$/, "")
    .trim()
    .slice(0, 120);
}

/** 最终抽取结果清洗：去重、规范化 */
function finalize(
  list: ExtractedPrompt[],
  sourceTitle: string,
  opts: { maxItems?: number; defaultCategory?: string } = {},
): ExtractedPrompt[] {
  const out: ExtractedPrompt[] = [];
  const seen = new Set<string>();
  const titleCounts = new Map<string, number>();
  for (const p of list) {
    const title = cleanTitle(p.title) || `${sourceTitle} 提示词`;
    const content = String(p.content ?? "")
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .map((l) => l.replace(/[ \t]+$/g, ""))
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    if (!content || looksLikeJunk(content)) continue;
    if (content.length > 20000) continue; // 超长不导入（单条上限 20000，库上限 50000 但抓取限定 2 万）
    const key = content.toLowerCase().replace(/\s+/g, "").slice(0, 160);
    if (seen.has(key)) continue;
    seen.add(key);
    let finalTitle = title;
    if (titleCounts.has(finalTitle)) {
      titleCounts.set(finalTitle, titleCounts.get(finalTitle)! + 1);
      finalTitle = `${title}（${titleCounts.get(finalTitle)}）`;
    } else titleCounts.set(finalTitle, 1);
    const tags = inferTags(finalTitle, content, p.tags ?? []);
    const category = mapCategory(p.category, `${title} ${content}`) || opts.defaultCategory || "general";
    out.push({
      title: finalTitle,
      content,
      summary: p.summary ? String(p.summary).replace(/\s+/g, " ").trim().slice(0, 300) : undefined,
      category,
      tags,
      sourceUrl: p.sourceUrl ?? null,
      sourceTitle: p.sourceTitle ?? sourceTitle,
      qualityScore: typeof p.qualityScore === "number" ? p.qualityScore : scorePrompt(title, content),
    });
    if (opts.maxItems && out.length >= opts.maxItems) break;
  }
  return out;
}

// ---------------- HTML 抽取 ----------------

export interface HtmlExtractResult {
  prompts: ExtractedPrompt[];
  /** 发现的分页/详情页链接（用于列表页继续抓取） */
  links: string[];
  title: string;
}

function metaContent(html: string, key: string): string | null {
  const re = new RegExp(`<meta[^>]+(?:name|property|itemprop)\\s*=\\s*["']?${key}["']?[^>]+content\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i");
  const m = re.exec(html);
  return m ? decodeHtmlEntities(m[1] ?? m[2] ?? "") : null;
}

/** AIShort 风格详情页抽取：标题(h1) + 分类 + remark + comp-sheet-code 正文 */
export function extractAiShortDetail(html: string, url: string): ExtractedPrompt[] {
  const prompts: ExtractedPrompt[] = [];
  const titleRaw = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1] ?? /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "";
  const title = htmlToText(titleRaw)
    .replace(/\s*[|｜]\s*AiShort.*$/i, "")
    .split("\n")[0]
    .trim();
  const remark = /<blockquote[^>]*class=["'][^"']*remark[^"']*["'][^>]*>([\s\S]*?)<\/blockquote>/i.exec(html)?.[1];
  // 正文容器：带 itemprop=text 或 comp-sheet-code 的 div（内部可能有 span/button 占位符）
  let bodyHtml: string | null = null;
  const codeRe = /<div[^>]*class=["'][^"']*(?:comp-sheet-code|prompt-content|prompt-body)[^"']*["'][^>]*>([\s\S]*?)<\/div>/i;
  const m = codeRe.exec(html);
  if (m) bodyHtml = m[1];
  if (!bodyHtml) {
    const item = /itemprop\s*=\s*["']?text["']?[^>]*>([\s\S]{20,12000}?)<\/(?:div|pre|code|article)>/i.exec(html);
    if (item) bodyHtml = item[1];
  }
  if (bodyHtml) {
    // 将内嵌占位符按钮转为 [变量名]，保留行结构
    let b = bodyHtml.replace(/<meta[^>]*>/gi, "");
    b = b.replace(/<button[^>]*class=["'][^"']*placeholder[^"']*["'][^>]*>([\s\S]*?)<\/button>/gi, (_m, inner) => `[${htmlToText(inner)}]`);
    b = b.replace(/<button[\s\S]*?<\/button>/gi, " ");
    const text = htmlToText(b);
    let category = "general";
    const tagMatch = /href=["'][^"']*\?tags=([a-z0-9_-]+)[^"']*["'][^>]*>([^<]+)</i.exec(html);
    if (tagMatch) category = mapCategory(tagMatch[1], `${title} ${text}`);
    // 标题旁的第一枚分类芯片（# 语言/翻译）
    const chip = /#\s*([^<\n]{2,24})</.exec(html);
    if (category === "general" && chip) category = mapCategory(null, `${chip[1]} ${title} ${text}`);
    prompts.push({
      title,
      content: text,
      summary: remark ? htmlToText(remark).slice(0, 240) : undefined,
      category,
      tags: title ? [] : [],
      sourceUrl: url,
    });
  }
  void metaContent;
  return finalize(prompts, "AiShort");
}

/** 从 AIShort 详情页抽取标题/分类/摘要（供管线直接拿单个条目） */
export function aiShortDetail(html: string, url: string): { title: string; category: string; summary: string; content: string } | null {
  const prompts = extractAiShortDetail(html, url);
  return prompts.length > 0
    ? { title: prompts[0].title, category: prompts[0].category, summary: prompts[0].summary ?? "", content: prompts[0].content }
    : null;
}

export function looksLikeAiShortHtml(html: string): boolean {
  return /comp-sheet-code|prompt-remark|aishort\.top/i.test(html) && /itemprop\s*=\s*["']?text["']?/i.test(html);
}

/** 通用 HTML 列表/详情页抽取：
 *  1) <article>/<pre>/<code>/prompt-card 等块中长度达标的文本
 *  2) 详情页链接（同域 /prompt/、/p/、/prompts/ 等）
 */
export function extractFromHtml(html: string, url: string, opts: { maxItems?: number; linkPattern?: RegExp } = {}): HtmlExtractResult {
  const title = cleanTitle(htmlToText(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "").split("\n")[0] ?? "");
  // 先尝试专用抽取器（AIShort 结构）
  const specialized = extractAiShortDetail(html, url);
  if (specialized.length > 0) {
    return { prompts: specialized, links: collectLinks(html, url, opts.linkPattern), title };
  }
  const prompts: ExtractedPrompt[] = [];
  // 提取所有 <a> 链接
  const blocks: string[] = [];
  const preRe = /<pre[^>]*>([\s\S]*?)<\/pre>/gi;
  let m: RegExpExecArray | null;
  while ((m = preRe.exec(html))) blocks.push(m[1]);
  const articleRe = /<article[^>]*>([\s\S]*?)<\/article>/gi;
  while ((m = articleRe.exec(html))) blocks.push(m[1]);
  const dataAttrs: RegExp[] = [/data-prompt\s*=\s*"([^"]{25,20000})"/gi, /data-content\s*=\s*"([^"]{25,20000})"/gi];
  for (const re of dataAttrs) while ((m = re.exec(html))) blocks.push(decodeHtmlEntities(m[1]));
  // 卡片：包含 prompt/title 的 div（简单启发）
  const cardRe =
    /<(?:div|li)[^>]*class=["'][^"']*(?:prompt-card|prompt-item|card-body|prompt-content|prompt-card-body|card)[^"']*["'][^>]*>([\s\S]{30,20000}?)<\/(?:div|li)>/gi;
  while ((m = cardRe.exec(html))) blocks.push(m[1]);
  for (const b of blocks) {
    const isHtml = /<[a-z][\s\S]*>/i.test(b);
    const text = isHtml ? htmlToText(b) : decodeHtmlEntities(b).trim();
    if (looksLikeJunk(text)) continue;
    let t = "";
    if (isHtml) {
      const h = /<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/i.exec(b);
      if (h) t = htmlToText(h[1]).replace(/\n/g, " ");
    }
    if (!t) t = text.split("\n")[0].slice(0, 60);
    prompts.push({
      title: cleanTitle(t) || title || "网页提示词",
      content: text,
      category: mapCategory(null, `${t} ${text}`),
      tags: [],
      sourceUrl: url,
    });
  }
  // 纯文本整页兜底：若页面正文本身像一条提示词（长度 80–5000、非导航）
  if (prompts.length === 0) {
    const all = htmlToText(html);
    if (all.length >= 80 && all.length <= 6000 && !/cookie|隐私政策|登录|注册/i.test(all.slice(0, 120))) {
      const firstLine = all.split("\n")[0].slice(0, 60);
      prompts.push({ title: title || firstLine || "网页提示词", content: all, category: inferCategory(all), tags: [], sourceUrl: url });
    }
  }
  return {
    prompts: finalize(prompts, title || new URL(url).hostname, { maxItems: opts.maxItems }),
    links: collectLinks(html, url, opts.linkPattern),
    title,
  };
}

function collectLinks(html: string, baseUrl: string, linkPattern?: RegExp): string[] {
  const base = new URL(baseUrl);
  const out = new Set<string>();
  const aRe = /<a[^>]+href\s*=\s*(?:"([^"]+)"|'([^']+)')/gi;
  let m: RegExpExecArray | null;
  while ((m = aRe.exec(html))) {
    const href = decodeHtmlEntities(m[1] ?? m[2] ?? "");
    if (!href || /^(javascript:|mailto:|tel:|#)/i.test(href)) continue;
    let u: URL;
    try {
      u = new URL(href, base);
    } catch {
      continue;
    }
    if (u.protocol !== base.protocol || u.hostname !== base.hostname) continue;
    u.hash = "";
    const s = u.toString();
    if (/\.(css|js|png|jpe?g|svg|webp|gif|ico|pdf|zip)$/i.test(u.pathname)) continue;
    if (linkPattern ? linkPattern.test(u.pathname) : /\/(prompt|prompts|p)\//i.test(u.pathname)) out.add(s);
    if (out.size >= 200) break;
  }
  return [...out];
}

// ---------------- JSON 抽取 ----------------

const CJK_RE = /[\u4e00-\u9fff]/;
const PROMPT_KEYS = ["prompt", "content", "text", "instruction", "template", "systemPrompt", "system_prompt"];
const TITLE_KEYS = ["title", "name", "act", "label", "topic", "role"];
const DESC_KEYS = ["description", "desc", "summary", "remark", "intro", "excerpt", "notes"];

function pickString(obj: Record<string, any>, keys: string[]): string | null {
  for (const k of keys) {
    const v = obj?.[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

/** 从任意 JSON 结构中扫描提示词对象（支持数组、嵌套数组、{ prompts:[...] }、{ items:{...} }、多语言对象如 {"zh-Hans":{title,prompt}}） */
export function extractFromJson(
  text: string,
  sourceUrl: string,
  opts: { maxItems?: number; sourceTitle?: string } = {},
): ExtractedPrompt[] {
  let root: any;
  try {
    root = JSON.parse(text);
  } catch {
    return [];
  }
  const out: ExtractedPrompt[] = [];
  const seen = new Set<string>();
  const pushEntry = (title: string, content: string, desc: string | null, cat: string | null, tags: string[], url: string | null) => {
    const contentClean = String(content ?? "")
      .replace(/\r\n?/g, "\n")
      .trim();
    if (contentClean.length < 25 || contentClean.length > 20000) return;
    const key = (title + "\u0000" + contentClean).slice(0, 180).toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      title,
      content: contentClean,
      summary: desc ? desc.replace(/\s+/g, " ").trim().slice(0, 300) : undefined,
      category: mapCategory(cat, `${title} ${desc ?? ""} ${contentClean.slice(0, 400)}`),
      tags: inferTags(title, contentClean, tags),
      sourceUrl: url,
      sourceTitle: opts.sourceTitle,
    });
  };

  const fromLocalized = (obj: Record<string, any>, tagList: string[], catHint: string | null, url: string | null) => {
    // 形如 { "zh-Hans": { title, prompt, description, remark }, tags, website, id }
    const langKeys = Object.keys(obj).filter((k) => {
      const v = obj[k];
      return v && typeof v === "object" && !Array.isArray(v) && (pickString(v, PROMPT_KEYS) || pickString(v, TITLE_KEYS));
    });
    let chosen: Record<string, any> | null = null;
    for (const pref of ["zh-Hans", "zh-CN", "zh", "en", "en-US"]) {
      if (obj[pref] && typeof obj[pref] === "object") {
        chosen = obj[pref];
        break;
      }
    }
    if (!chosen && langKeys.length > 0) chosen = obj[langKeys[0]];
    if (!chosen) return false;
    const title = pickString(chosen, TITLE_KEYS) ?? pickString(obj, TITLE_KEYS) ?? "";
    const content = pickString(chosen, PROMPT_KEYS) ?? pickString(obj, PROMPT_KEYS);
    if (!content) return false;
    // 中文描述优先：description 可能中英混合；remark 是中文论点
    const descCandidates = [pickString(chosen, DESC_KEYS), pickString(obj, DESC_KEYS)].filter(Boolean) as string[];
    let desc: string | null = null;
    for (const d of descCandidates) {
      if (CJK_RE.test(d) || !desc) desc = d;
      if (CJK_RE.test(d)) break;
    }
    pushEntry(title || "未命名提示词", content, desc, catHint, tagList, url);
    return true;
  };

  const visit = (node: any, depth: number, catHint: string | null = null, tagList: string[] = [], url: string | null = null) => {
    if (depth > 8 || node === null || node === undefined) return;
    if (opts.maxItems && out.length >= opts.maxItems) return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1, catHint, tagList, url);
      return;
    }
    if (typeof node !== "object") return;
    const o = node as Record<string, any>;
    // 带分类的容器：{ category: "coding", prompts: [...] }
    const cat = typeof o.category === "string" ? o.category : typeof o.tag === "string" ? o.tag : catHint;
    const localTags = Array.isArray(o.tags) ? o.tags.map(String) : tagList;
    const ownUrl = typeof o.url === "string" ? o.url : typeof o.website === "string" && o.website.trim() ? o.website : null;
    const objUrl = ownUrl ?? url ?? sourceUrl;
    const hasPromptField = PROMPT_KEYS.some((k) => typeof o[k] === "string" && (o[k] as string).trim().length >= 25);
    const hasTitle = TITLE_KEYS.some((k) => typeof o[k] === "string" && (o[k] as string).trim().length > 0);
    if (hasPromptField || (hasTitle && Object.keys(o).some((k) => typeof o[k] === "object" && o[k]))) {
      if (hasPromptField) {
        const title = pickString(o, TITLE_KEYS) ?? "";
        const content = pickString(o, PROMPT_KEYS)!;
        const desc = pickString(o, DESC_KEYS);
        pushEntry(
          title || "未命名提示词",
          content,
          desc,
          Array.isArray(o.tags) && o.tags[0] ? String(o.tags[0]) : catHint,
          localTags,
          objUrl,
        );
        return;
      }
      if (fromLocalized(o, localTags, catHint, objUrl)) return;
    }
    for (const [k, v] of Object.entries(o)) {
      if (typeof v === "string") continue;
      visit(v, depth + 1, k === "items" || k === "data" || k === "prompts" ? catHint : cat, localTags, objUrl);
    }
  };
  visit(root, 0);
  return finalize(out, opts.sourceTitle ?? "提示词合集", { maxItems: opts.maxItems });
}

// ---------------- CSV 抽取 ----------------

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n") {
      row.push(field);
      field = "";
      rows.push(row);
      row = [];
    } else if (c !== "\r") field += c;
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((x) => x.trim().length > 0));
}

export function extractFromCsv(text: string, sourceUrl: string, opts: { maxItems?: number; sourceTitle?: string } = {}): ExtractedPrompt[] {
  const rows = parseCsv(text);
  if (rows.length < 2) return [];
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const idxOf = (cands: string[]) => header.findIndex((h) => cands.includes(h));
  let titleIdx = idxOf(["act", "title", "name", "role", "titleen", "titlezh"]);
  let promptIdx = idxOf(["prompt", "content", "text", "instruction"]);
  const descIdx = idxOf(["description", "desc", "note", "remark"]);
  const tagIdx = idxOf(["tags", "tag", "category", "type"]);
  // 不是标准表头时按列启发式：最长列作为 prompt，较短列作为 title
  if (promptIdx === -1 || titleIdx === -1) {
    const sample = rows.slice(0, 50);
    const avg = header.map((_, i) => sample.reduce((n, r) => n + (r[i] ?? "").length, 0) / sample.length);
    promptIdx = avg.indexOf(Math.max(...avg));
    const titleCandidates = avg
      .map((len, i) => ({ len, i }))
      .filter((x) => x.i !== promptIdx && x.len < 60)
      .sort((a, b) => a.len - b.len);
    titleIdx = titleCandidates.length > 0 ? titleCandidates[0].i : -1;
    void tagIdx;
  }
  const out: ExtractedPrompt[] = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const title = (titleIdx >= 0 ? (r[idxOf(["act", "title", "name", "role"])] ?? r[titleIdx]) : "") || `提示词 ${i}`;
    const content = promptIdx >= 0 ? (r[idxOf(["prompt", "content", "text", "instruction"])] ?? r[promptIdx]) : "";
    void descIdx;
    void tagIdx;
    if (!content || content.length > 20000) continue;
    out.push({
      title: cleanTitle(title) || `提示词 ${i}`,
      content: content.replace(/\r\n?/g, "\n").trim(),
      category: mapCategory(null, `${title} ${content.slice(0, 300)}`),
      tags: [],
      sourceUrl,
      sourceTitle: opts.sourceTitle,
    });
    if (opts.maxItems && out.length >= opts.maxItems) break;
  }
  return finalize(out, opts.sourceTitle ?? "CSV 提示词", { maxItems: opts.maxItems });
}

// ---------------- Markdown 抽取 ----------------

/** Markdown 表格单元格拆分（忽略 \| 与行内代码中的 |） */
function splitMdRow(line: string): string[] {
  const s = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells: string[] = [];
  let cur = "";
  let inCode = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "`") inCode = !inCode;
    if (c === "\\" && s[i + 1] === "|") {
      cur += "|";
      i++;
      continue;
    }
    if (c === "|" && !inCode) {
      cells.push(cur.trim());
      cur = "";
    } else cur += c;
  }
  cells.push(cur.trim());
  return cells;
}

/** 从 Markdown 抽提示词：
 *  1) Markdown 表格（表头含 提示词/实例/prompt，或 4+ 列且含较长文本列）
 *  2) 按 "## 标题" 分节（节内正文足够的视为一条提示词）
 *  3) 代码块（``` 内长度达标）
 */
function firstTextCell(cells: string[], bodyCol: number): string {
  for (let ci = 0; ci < cells.length; ci++) {
    if (ci === bodyCol) continue;
    const v = (cells[ci] ?? "").trim();
    if (v.length >= 2 && v.length <= 30 && !/^(!\[|https?:)/.test(v)) return v;
  }
  return "";
}

export function extractFromMarkdown(
  text: string,
  sourceUrl: string,
  opts: { maxItems?: number; sourceTitle?: string } = {},
): ExtractedPrompt[] {
  const raw = String(text ?? "").replace(/\r\n?/g, "\n");
  const out: ExtractedPrompt[] = [];
  const push = (title: string, content: string, category: string | undefined, sourceUrlStr: string | null, sourceTitle?: string) => {
    const c = content.replace(/\r\n?/g, "\n").trim();
    if (c.length < 25 || c.length > 20000) return;
    out.push({
      title: cleanTitle(title) || "未命名提示词",
      content: c,
      category: mapCategory(category, `${title} ${c.slice(0, 300)}`),
      tags: [],
      sourceUrl: sourceUrlStr,
      sourceTitle,
    });
  };

  // 1) 表格：支持“标题行+分隔行+数据行”和“标题行+分隔行+表头行+数据行”两种畸形表格
  const IMG_CELL_RE = /^(!\[|<img|https?:\/\/\S+\.(png|jpe?g|gif|webp))/i;
  function isImageCell(c: string): boolean {
    const t = (c ?? "").trim();
    if (!t) return true;
    if (IMG_CELL_RE.test(t)) return true;
    if (/^!\[[^\]]*\]\([^)]+\)\s*$/.test(t)) return true;
    if (/^\[!\[/.test(t)) return true;
    return false;
  }
  function isHeaderLikeCells(cells: string[]): boolean {
    const joined = cells.join("|");
    return (
      /(prompt类型|prompt实例|提示词类型|提示词实例|提示词内容|类型\s*\|\s*.*(title|名称|标题|prompt|提示词))/i.test(joined) ||
      /^(\s*类型\s*\|\s*prompt)/i.test(joined.trim())
    );
  }
  const lines = raw.split("\n");
  let i = 0;
  while (i < lines.length) {
    if (/^\s*\|/.test(lines[i]) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      const header = splitMdRow(lines[i]);
      let j = i + 2;
      const blockRows: string[][] = [];
      while (j < lines.length && /^\s*\|/.test(lines[j])) {
        blockRows.push(splitMdRow(lines[j]));
        j++;
      }
      // 畸形表格：数据区第一行其实是表头（含 prompt实例/prompt类型 等字样）→ 合并表头并跳过该行
      let headerCells = header;
      if (blockRows.length > 0 && isHeaderLikeCells(blockRows[0])) {
        headerCells = blockRows.shift()!;
      }
      if (blockRows.length > 0) {
        const colCount = Math.max(headerCells.length, ...blockRows.map((r) => r.length));
        const lowerHead = headerCells.map((h) => h.toLowerCase());
        // 排除图片列/空列：只统计“像文本”的单元格
        const textScores = new Array(colCount).fill(0);
        const textCounts = new Array(colCount).fill(0);
        for (const r of blockRows) {
          for (let ci = 0; ci < colCount; ci++) {
            const cell = (r[ci] ?? "").trim();
            if (isImageCell(cell)) continue;
            if (cell.length < 12) continue;
            textScores[ci] += Math.min(cell.length, 1500);
            textCounts[ci] += 1;
          }
        }
        let bodyCol = -1;
        const headInstance = lowerHead.findIndex(
          (h) => /(实例|prompt实例|prompt\b|提示词内容|正文|content)/.test(h) && !/(类型|title|标题|名称)/.test(h),
        );
        if (headInstance >= 0 && !isImageCell(blockRows[0][headInstance] ?? "")) bodyCol = headInstance;
        if (bodyCol === -1 || textScores[bodyCol] < 20) {
          let best = -1;
          for (let ci = 0; ci < colCount; ci++) if (textCounts[ci] > 0 && (best === -1 || textScores[ci] > textScores[best])) best = ci;
          bodyCol = best;
        }
        let titleCol = lowerHead.findIndex(
          (h, ci) => ci !== bodyCol && /(prompt类型|标题|名称|title|topic|主题|action)/.test(h) && !/类型\s*$/.test(h),
        );
        if (titleCol === -1 || titleCol === bodyCol) {
          // 选紧邻正文列左侧的非图片短列
          for (let d = 1; d < colCount; d++) {
            const cand = bodyCol - d;
            if (cand < 0) break;
            const sampleVals = blockRows
              .slice(0, 8)
              .map((r) => (r[cand] ?? "").trim())
              .filter(Boolean);
            if (sampleVals.length > 0 && sampleVals.every((v) => !isImageCell(v) && v.length <= 30)) {
              titleCol = cand;
              break;
            }
          }
        }
        const catCol = lowerHead.findIndex((h, ci) => ci !== bodyCol && ci !== titleCol && /(类型|分类|category|type)/.test(h));
        if (bodyCol >= 0) {
          for (const r of blockRows) {
            const body = (r[bodyCol] ?? "")
              .replace(/\\n/g, "\n")
              .replace(/<br\s*\/?>/gi, "\n")
              .trim();
            if (!body || body.length < 25 || isImageCell(body) || /^-+$/.test(body)) continue;
            if (/^#{1,6}\s/.test(body)) continue;
            const titleRaw = titleCol >= 0 ? (r[titleCol] ?? "").trim() : "";
            const title = titleRaw && !isImageCell(titleRaw) ? titleRaw : firstTextCell(r, bodyCol);
            const catRaw = catCol >= 0 ? (r[catCol] ?? "").trim() : "";
            if (opts.maxItems && out.length >= opts.maxItems) break;
            push(title, body, catRaw || undefined, sourceUrl, opts.sourceTitle);
          }
        }
        if (opts.maxItems && out.length >= opts.maxItems) break;
      }
      i = j;
      continue;
    }
    i++;
  }

  // 2) 按二级标题分节（文档型合辑）：每个 ## 节 ≥ 120 字视为一条
  if (out.length === 0) {
    const secRe = /^#{2,3}\s+(.+)$/gm;
    const matches: Array<{ title: string; index: number; end: number }> = [];
    let m: RegExpExecArray | null;
    while ((m = secRe.exec(raw))) {
      matches.push({ title: m[1].trim(), index: m.index, end: m.index + m[0].length });
    }
    if (matches.length >= 2) {
      for (let k = 0; k < matches.length; k++) {
        const start = matches[k].end;
        const end = k + 1 < matches.length ? matches[k + 1].index : raw.length;
        let body = raw.slice(start, end).trim();
        body = body
          .replace(/^```[a-zA-Z0-9_-]*\n?/, "")
          .replace(/```$/, "")
          .trim();
        if (body.length < 24 || body.length > 8000) continue;
        if (/^(目录|License|许可证|参考文献|参考链接|Contributing)/i.test(matches[k].title)) continue;
        if (opts.maxItems && out.length >= opts.maxItems) break;
        push(matches[k].title, body, undefined, sourceUrl, opts.sourceTitle);
      }
    }
  }

  // 3) 代码块
  if (out.length === 0) {
    const codeRe = /```[a-zA-Z0-9_-]*\n([\s\S]*?)```/g;
    let m: RegExpExecArray | null;
    let n = 0;
    while ((m = codeRe.exec(raw))) {
      const body = m[1].trim();
      if (body.length < 20 || body.length > 20000) continue;
      n++;
      if (opts.maxItems && out.length >= opts.maxItems) break;
      push(`代码块提示词 ${n}`, body, undefined, sourceUrl, opts.sourceTitle);
    }
  }

  // 4) 单条提示词 Markdown / 纯文本页面兜底（无多级标题结构与代码块）
  if (out.length === 0) {
    const headingMatch = /^#{1,6}\s+(.+)$/m.exec(raw);
    const heading = headingMatch ? headingMatch[1].trim() : "";
    const body = raw
      .replace(/^#{1,6}\s+.*$/gm, "")
      .replace(/^\s*[-*]{3,}\s*$/gm, "")
      .trim();
    if (body.length >= 20 && body.length <= 20000) {
      push(heading || "网页提示词", body, undefined, sourceUrl, opts.sourceTitle);
    }
  }

  return finalize(out, opts.sourceTitle ?? "Markdown 提示词", { maxItems: opts.maxItems });
}

export { finalize as finalizeExtractedPrompts };
