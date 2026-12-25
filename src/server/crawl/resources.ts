/** 外部提示词资源页解析：将导航站/仓库返回内容路由到对应抽取器，并处理 AIShort sitemap 展开 */
import { assertFetchableUrl, fetchPage, type FetchedPage } from "./fetcher";
import {
  aiShortDetail,
  extractFromCsv,
  extractFromHtml,
  extractFromJson,
  extractFromMarkdown,
  looksLikeAiShortHtml,
  looksLikeJunk,
  type ExtractedPrompt,
} from "./extractors";

export interface ParsedPage {
  prompts: ExtractedPrompt[];
  links: string[];
  title: string;
}

function looksLikeJson(text: string, contentType: string): boolean {
  if (/json/.test(contentType)) return true;
  const t = text.trimStart();
  return t.startsWith("{") || t.startsWith("[");
}

function looksLikeCsv(text: string, contentType: string, url: string): boolean {
  if (/csv/.test(contentType) || /\.csv(\?|$)/i.test(url)) return true;
  const head = text.slice(0, 600);
  const firstLine = head.split(/\r?\n/)[0] ?? "";
  return /,/.test(firstLine) && /^"?[a-zA-Z_][a-zA-Z0-9_ ,-]*"/.test(firstLine) && head.includes("\n") && !/<html|<div/i.test(head);
}

export function parseFetchedPage(page: FetchedPage, opts: { linkPattern?: RegExp } = {}): ParsedPage {
  const url = page.finalUrl || page.url;
  const text = page.text;
  const ct = (page.contentType ?? "").toLowerCase();
  // HTML
  if (/html/.test(ct) || /<!doctype html|<html|<body/i.test(text.slice(0, 800))) {
    if (looksLikeAiShortHtml(text)) {
      const d = aiShortDetail(text, url);
      return {
        prompts: d
          ? [{ title: d.title, content: d.content, summary: d.summary || undefined, category: d.category, tags: [], sourceUrl: url }]
          : [],
        links: [],
        title: d?.title ?? "",
      };
    }
    const r = extractFromHtml(text, url, opts);
    return { prompts: r.prompts, links: r.links, title: r.title };
  }
  // JSON
  if (looksLikeJson(text, ct)) {
    const prompts = extractFromJson(text, url);
    if (prompts.length > 0) return { prompts, links: [], title: url.split("/").pop() ?? "" };
  }
  // CSV
  if (looksLikeCsv(text, ct, url)) {
    const prompts = extractFromCsv(text, url);
    if (prompts.length > 0) return { prompts, links: [], title: "CSV 提示词" };
  }
  // Markdown / 纯文本
  const prompts = extractFromMarkdown(text, url);
  return { prompts, links: [], title: "Markdown 提示词" };
}

export interface SitemapEntry {
  loc: string;
  lastmod?: string;
}

/** 解析 sitemap.xml 中的 <loc>（支持 sitemapindex 时返回嵌套 sitemap 链接） */
export function parseSitemap(xml: string): { urls: SitemapEntry[]; sitemaps: string[] } {
  const urls: SitemapEntry[] = [];
  const sitemaps: string[] = [];
  const blockRe = /<url>([\s\S]*?)<\/url>/gi;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(xml))) {
    const loc = /<loc>([\s\S]*?)<\/loc>/i.exec(m[1])?.[1]?.trim();
    const lastmod = /<lastmod>([\s\S]*?)<\/lastmod>/i.exec(m[1])?.[1]?.trim();
    if (loc) urls.push({ loc: decodeXml(loc), lastmod });
  }
  const smRe = /<sitemap>([\s\S]*?)<\/sitemap>/gi;
  while ((m = smRe.exec(xml))) {
    const loc = /<loc>([\s\S]*?)<\/loc>/i.exec(m[1])?.[1]?.trim();
    if (loc) sitemaps.push(decodeXml(loc));
  }
  if (urls.length === 0 && sitemaps.length === 0) {
    const locRe = /<loc>([\s\S]*?)<\/loc>/gi;
    while ((m = locRe.exec(xml))) {
      const loc = m[1].trim();
      if (loc.endsWith(".xml")) sitemaps.push(decodeXml(loc));
      else urls.push({ loc: decodeXml(loc) });
    }
  }
  return { urls, sitemaps };
}

function decodeXml(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

/** 将一条 sitemap URL 按规则筛选为提示词详情页（例如 AiShort 的 /prompt/123） */
export function filterDetailUrls(urls: string[], pattern: RegExp, limit: number): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const u of urls) {
    let p: URL;
    try {
      p = new URL(u);
    } catch {
      continue;
    }
    if (!pattern.test(p.pathname + p.search)) continue;
    const norm = p.toString().replace(/\/+$/, "");
    if (seen.has(norm)) continue;
    seen.add(norm);
    out.push(norm);
    if (out.length >= limit) break;
  }
  return out;
}

export { assertFetchableUrl, fetchPage, looksLikeJunk };
export type { ExtractedPrompt, FetchedPage };
