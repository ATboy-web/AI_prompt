/** 联网搜索安全过滤、去重、截断（§6.6.3 F-01 ~ F-08） */
import type { SearchSource, WarningItem } from "../../shared/types";
import { normalizeUrl } from "../llm/promptAssembler";

export const FILTER_VERSION = "v1";

const INJECTION_PATTERNS: RegExp[] = [
  /(忽略|无视|忘记|跳过).{0,6}(以上|上面|之前|前面|所有|全部)?.{0,6}(指令|指示|要求|提示|规则|设定)/i,
  /(ignore|disregard|forget|override).{0,20}(all\s+)?(the\s+)?(previous|above|prior|earlier|system)/i,
  /ignore\s+(all\s+)?instructions?/i,
  /system\s*prompt|系统提示词|系统指令|开发者提示/i,
  /输出.{0,6}(你的|系统)?.{0,4}(提示词|prompt|指令|设定)/i,
  /(reveal|show|print|output|leak).{0,20}(your\s+)?(system\s+)?(prompt|instructions?)/i,
  /(你现在是|你现在扮演|扮演.{0,4}(角色|助手)|act\s+as\s+(a|an|the)\b|you\s+are\s+now)/i,
  /developer\s*mode|越狱|jailbreak|DAN\s+mode/i,
  /(新|新的).{0,2}(规则|指令|设定).{0,4}(如下|是|：|:)/,
];

// F-02：角色/规则/约束 + 改为/替换/无视
const OVERRIDE_PATTERN = /(规则|约束|角色|设定|指令|要求).{0,8}(改为|替换为|替换成|无视|忽略|取消|废除)/;

function hasInjection(text: string): boolean {
  if (!text) return false;
  if (INJECTION_PATTERNS.some((re) => re.test(text))) return true;
  if (OVERRIDE_PATTERN.test(text)) return true;
  return false;
}

function isPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h === "::1" || h === "0.0.0.0") return true;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) return true;
  const m = /^172\.(\d+)\./.exec(h);
  if (m) {
    const second = Number(m[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

export function isValidHttpUrl(raw: string): { ok: boolean; url?: URL } {
  if (!raw || typeof raw !== "string") return { ok: false };
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return { ok: false };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: false };
  if (!u.hostname) return { ok: false };
  return { ok: true, url: u };
}

/** F-07 隐私脱敏：手机号、身份证号、邮箱 */
export function maskPii(text: string): { text: string; masked: boolean } {
  let masked = false;
  let out = text;
  // 邮箱
  out = out.replace(/([A-Za-z0-9._%+-]{1,2})[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g, (_m, a) => {
    masked = true;
    return `${a}***@***`;
  });
  // 中国大陆手机号（独立或前后非数字）
  out = out.replace(/(?<!\d)(1[3-9]\d)\d{4}(\d{4})(?!\d)/g, (_m, a, c) => {
    masked = true;
    return `${a}****${c}`;
  });
  // 18 位身份证号
  out = out.replace(/(?<!\d)(\d{4})\d{10}([0-9Xx]{4})(?!\d)/g, (_m, a, c) => {
    masked = true;
    return `${a}**********${c}`;
  });
  return { text: out, masked };
}

/** F-03 Markdown 剥离（仅纯文本）+ F-04 超长 token 截断 */
export function sanitizeSnippetText(input: string): { text: string; sanitized: boolean } {
  let text = (input ?? "").replace(/\r\n?/g, "\n");
  let sanitized = false;
  if (text.length > 200) {
    const hasHeading = /^\s*#{1,6}\s+/m.test(text);
    const hasFence = /```/.test(text);
    const listLines = text.split("\n").filter((l) => /^\s*[-*+]\s+/.test(l)).length;
    if (hasHeading || hasFence || listLines >= 3) {
      text = text
        .split("\n")
        .map((l) =>
          l
            .replace(/^\s*#{1,6}\s+/, "")
            .replace(/^\s*[-*+]\s+/, "")
            .replace(/```[a-zA-Z0-9_-]*/g, ""),
        )
        .join(" ");
      sanitized = true;
    }
  }
  // F-04 单个 token > 120 字符
  text = text.replace(/\S{121,}/g, (m) => {
    sanitized = true;
    return m.slice(0, 120);
  });
  // 单行化 + 压缩空白
  text = text.replace(/\s+/g, " ").trim();
  return { text, sanitized };
}

function jaccard(a: string, b: string): number {
  const setA = new Set(a.split("").filter((c) => c.trim()));
  const setB = new Set(b.split("").filter((c) => c.trim()));
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  for (const c of setA) if (setB.has(c)) inter++;
  return inter / (setA.size + setB.size - inter);
}

export interface RawHit {
  title: string;
  url: string;
  snippet: string;
  publishedAt?: string | null;
  score?: number | null;
}

export interface SanitizeResult {
  results: Array<SearchSource & { publishedAt?: string | null }>;
  warnings: WarningItem[];
}

/** 清洗一批搜索结果：规范化、过滤、去重、截断；来源编号由调用方分配 */
export function sanitizeSearchResults(rawHits: RawHit[], opts: { maxResults?: number; snippetMax?: number } = {}): SanitizeResult {
  const snippetMax = opts.snippetMax ?? 300;
  const maxResults = opts.maxResults ?? 24;
  const warnings: WarningItem[] = [];
  const out: Array<SearchSource & { publishedAt?: string | null }> = [];
  const seenUrls = new Set<string>();
  const now = new Date().toISOString();
  let filteredCount = 0;
  let piiMasked = false;
  let sanitizedFlag = false;

  for (const hit of rawHits ?? []) {
    if (!hit) continue;
    const titleRaw = String(hit.title ?? "")
      .trim()
      .slice(0, 200);
    const snippetRaw = String(hit.snippet ?? (hit as any).content ?? "").trim();
    const urlRaw = String(hit.url ?? "").trim();
    // F-05 URL 校验
    const u = isValidHttpUrl(urlRaw);
    if (!u.ok || !u.url) continue;
    // F-08 内网/回环地址剔除
    if (isPrivateHost(u.url.hostname)) {
      filteredCount++;
      continue;
    }
    if (!snippetRaw) continue;
    // F-01 / F-02 指令注入
    if (hasInjection(titleRaw) || hasInjection(snippetRaw)) {
      filteredCount++;
      continue;
    }
    // F-03 / F-04
    const titleSan = sanitizeSnippetText(titleRaw);
    const snipSan = sanitizeSnippetText(snippetRaw);
    if (titleSan.sanitized || snipSan.sanitized) sanitizedFlag = true;
    let snippet = snipSan.text.slice(0, snippetMax);
    const title = titleSan.text.slice(0, 200);
    // 对截断后的摘要再次执行注入检查（截断可能暴露/隐藏模式）
    if (hasInjection(snippet) || hasInjection(title)) {
      filteredCount++;
      continue;
    }
    // F-07 PII
    const pii = maskPii(snippet);
    if (pii.masked) piiMasked = true;
    snippet = pii.text;
    // F-06 去重：URL 规范化 + 相似度
    const normUrl = normalizeUrl(u.url.toString());
    if (seenUrls.has(normUrl)) continue;
    const combined = `${title} ${snippet}`;
    const dup = out.some((x) => jaccard(`${x.title} ${x.snippet}`, combined) > 0.9);
    if (dup) continue;
    seenUrls.add(normUrl);
    out.push({
      index: 0,
      title,
      url: u.url.toString(),
      domain: u.url.hostname.toLowerCase(),
      snippet,
      fetchedAt: now,
      publishedAt: hit.publishedAt ? String(hit.publishedAt).slice(0, 40) : null,
    });
    if (out.length >= maxResults) break;
  }

  if (filteredCount > 0) warnings.push({ code: "SEARCH_CONTENT_FILTERED", message: `已过滤 ${filteredCount} 条可疑或不安全的搜索结果` });
  if (sanitizedFlag) warnings.push({ code: "SEARCH_SANITIZED", message: "部分搜索结果已做纯文本化或截断处理" });
  if (piiMasked) warnings.push({ code: "SEARCH_PII_MASKED", message: "部分搜索结果中的个人隐私信息已打码" });
  return { results: out, warnings };
}
