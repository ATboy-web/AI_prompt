/** 搜索适配器：Tavily / Brave / SerpAPI / SearXNG / 自定义 JSON 代理 / Mock（§5.7、§9.3.20） */
import { DEFAULT_SEARCH_BASE_URLS } from "../config/presets";
import { isValidHttpUrl, sanitizeSearchResults, type RawHit } from "./sanitize";
export type { RawHit } from "./sanitize";

export interface SearchAdapterContext {
  apiKey?: string | null;
  baseUrl?: string | null;
}

export interface SearchAdapterInput {
  query: string;
  maxResults: number;
  recency?: "any" | "latest";
  depth?: "basic" | "advanced";
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface SearchHitRaw extends RawHit {
  domain?: string;
}

export class SearchError extends Error {
  code: string;
  httpStatus?: number;
  retryable: boolean;
  constructor(code: string, message?: string, opts: { httpStatus?: number } = {}) {
    super(message || code);
    this.name = "SearchError";
    this.code = code;
    this.httpStatus = opts.httpStatus;
    this.retryable = ["SEARCH_RATE_LIMITED", "SEARCH_TIMEOUT", "SEARCH_UPSTREAM_ERROR"].includes(code);
  }
}

export interface SearchAdapter {
  readonly provider: string;
  search(input: SearchAdapterInput, ctx: SearchAdapterContext): Promise<SearchHitRaw[]>;
}

function mapSearchHttp(status: number, _body: string): string {
  if (status === 401 || status === 403) return "SEARCH_AUTH_FAILED";
  if (status === 429) return "SEARCH_RATE_LIMITED";
  if (status === 408 || status === 504) return "SEARCH_TIMEOUT";
  if (status >= 500) return "SEARCH_UPSTREAM_ERROR";
  return "SEARCH_BAD_REQUEST";
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number, outerSignal?: AbortSignal): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  if (outerSignal) {
    if (outerSignal.aborted) controller.abort();
    else outerSignal.addEventListener("abort", onAbort, { once: true });
  }
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (e: any) {
    if (outerSignal?.aborted) throw new SearchError("ABORTED", "aborted");
    if (controller.signal.aborted) throw new SearchError("SEARCH_TIMEOUT");
    throw new SearchError("SEARCH_UPSTREAM_ERROR", e?.message || "network error");
  } finally {
    clearTimeout(timer);
    outerSignal?.removeEventListener("abort", onAbort);
  }
}

async function parseJsonSafe(res: Response): Promise<any> {
  try {
    return await res.json();
  } catch {
    throw new SearchError("SEARCH_BAD_RESPONSE");
  }
}

function baseOf(provider: string, ctx: SearchAdapterContext): string {
  return (ctx.baseUrl || DEFAULT_SEARCH_BASE_URLS[provider] || "").replace(/\/+$/, "");
}

export const tavilyAdapter: SearchAdapter = {
  provider: "tavily",
  async search(input, ctx) {
    const base = baseOf("tavily", ctx);
    const body: Record<string, unknown> = {
      query: input.query,
      max_results: input.maxResults,
      search_depth: input.depth === "advanced" ? "advanced" : "basic",
      include_answer: false,
      include_raw_content: false,
    };
    if (input.recency === "latest") body.topic = "general";
    const res = await fetchWithTimeout(
      `${base}/search`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          ...(ctx.apiKey ? { Authorization: `Bearer ${ctx.apiKey}` } : {}),
        },
        body: JSON.stringify(body),
      },
      input.timeoutMs,
      input.signal,
    );
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new SearchError(mapSearchHttp(res.status, text), `Tavily HTTP ${res.status}`, { httpStatus: res.status });
    }
    const json = await parseJsonSafe(res);
    if (!json || !Array.isArray(json.results)) throw new SearchError("SEARCH_BAD_RESPONSE");
    return json.results.map((r: any) => ({
      title: String(r.title ?? ""),
      url: String(r.url ?? ""),
      snippet: String(r.content ?? r.snippet ?? ""),
      publishedAt: r.published_date ?? null,
      score: typeof r.score === "number" ? r.score : null,
    }));
  },
};

export const braveAdapter: SearchAdapter = {
  provider: "brave",
  async search(input, ctx) {
    const base = baseOf("brave", ctx);
    const params = new URLSearchParams({ q: input.query, count: String(input.maxResults) });
    if (input.recency === "latest") params.set("freshness", "pw");
    const res = await fetchWithTimeout(
      `${base}/res/v1/web/search?${params.toString()}`,
      {
        method: "GET",
        headers: { Accept: "application/json", "X-Subscription-Token": ctx.apiKey ?? "" },
      },
      input.timeoutMs,
      input.signal,
    );
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new SearchError(mapSearchHttp(res.status, text), `Brave HTTP ${res.status}`, { httpStatus: res.status });
    }
    const json = await parseJsonSafe(res);
    const results = json?.web?.results;
    if (!Array.isArray(results)) throw new SearchError("SEARCH_BAD_RESPONSE");
    return results.map((r: any) => ({
      title: String(r.title ?? ""),
      url: String(r.url ?? ""),
      snippet: String(r.description ?? r.snippet ?? ""),
      publishedAt: r.page_age ?? r.age ?? null,
    }));
  },
};

export const serpapiAdapter: SearchAdapter = {
  provider: "serpapi",
  async search(input, ctx) {
    const base = baseOf("serpapi", ctx);
    const params = new URLSearchParams({
      engine: "google",
      q: input.query,
      num: String(input.maxResults),
      api_key: ctx.apiKey ?? "",
    });
    if (input.recency === "latest") params.set("tbs", "qdr:w");
    const res = await fetchWithTimeout(
      `${base}/search.json?${params.toString()}`,
      { method: "GET", headers: { Accept: "application/json" } },
      input.timeoutMs,
      input.signal,
    );
    if (!res.ok) {
      // 不把含 api_key 的 URL 写进错误消息
      throw new SearchError(mapSearchHttp(res.status, ""), `SerpAPI HTTP ${res.status}`, { httpStatus: res.status });
    }
    const json = await parseJsonSafe(res);
    if (json?.error) throw new SearchError("SEARCH_BAD_REQUEST", String(json.error).slice(0, 200));
    const results = json?.organic_results;
    if (!Array.isArray(results)) throw new SearchError("SEARCH_BAD_RESPONSE");
    return results.map((r: any) => ({
      title: String(r.title ?? ""),
      url: String(r.link ?? r.url ?? ""),
      snippet: String(r.snippet ?? ""),
      publishedAt: r.date ?? null,
    }));
  },
};

export const searxngAdapter: SearchAdapter = {
  provider: "searxng",
  async search(input, ctx) {
    const base = (ctx.baseUrl || "").replace(/\/+$/, "");
    if (!base) throw new SearchError("SEARCH_BAD_REQUEST", "SearXNG 需要填写 Base URL");
    const params = new URLSearchParams({ q: input.query, format: "json", language: "zh-CN" });
    if (input.recency === "latest") params.set("time_range", "week");
    const headers: Record<string, string> = { Accept: "application/json" };
    if (ctx.apiKey) headers.Authorization = `Bearer ${ctx.apiKey}`;
    const res = await fetchWithTimeout(`${base}/search?${params.toString()}`, { method: "GET", headers }, input.timeoutMs, input.signal);
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      if (res.status === 403) {
        throw new SearchError("SEARCH_BAD_REQUEST", "SearXNG 返回 403：请检查实例是否在 settings.yml 的 search.formats 中启用了 json", {
          httpStatus: 403,
        });
      }
      throw new SearchError(mapSearchHttp(res.status, text), `SearXNG HTTP ${res.status}`, { httpStatus: res.status });
    }
    const json = await parseJsonSafe(res);
    if (!json || !Array.isArray(json.results)) throw new SearchError("SEARCH_BAD_RESPONSE");
    return json.results.map((r: any) => ({
      title: String(r.title ?? ""),
      url: String(r.url ?? ""),
      snippet: String(r.content ?? r.snippet ?? ""),
      publishedAt: r.publishedDate ?? null,
    }));
  },
};

export const customJsonAdapter: SearchAdapter = {
  provider: "custom",
  async search(input, ctx) {
    const base = (ctx.baseUrl || "").replace(/\/+$/, "");
    const u = isValidHttpUrl(base);
    if (!base || !u.ok) throw new SearchError("SEARCH_BAD_REQUEST", "自定义搜索代理需要合法的 Base URL");
    const headers: Record<string, string> = { "Content-Type": "application/json", Accept: "application/json" };
    if (ctx.apiKey) headers.Authorization = `Bearer ${ctx.apiKey}`;
    const res = await fetchWithTimeout(
      `${base}/search`,
      { method: "POST", headers, body: JSON.stringify({ query: input.query, maxResults: input.maxResults }) },
      input.timeoutMs,
      input.signal,
    );
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new SearchError(mapSearchHttp(res.status, text), `自定义搜索代理 HTTP ${res.status}`, { httpStatus: res.status });
    }
    const json = await parseJsonSafe(res);
    const results = json?.results;
    if (!Array.isArray(results)) throw new SearchError("SEARCH_BAD_RESPONSE");
    return results.slice(0, input.maxResults).map((r: any) => ({
      title: String(r.title ?? ""),
      url: String(r.url ?? ""),
      snippet: String(r.snippet ?? ""),
      publishedAt: r.publishedAt ?? null,
    }));
  },
};

/** Mock 搜索适配器（MOCK_SEARCH=1，测试/离线 E2E 用） */
let mockSearchHandler: ((input: SearchAdapterInput, ctx: SearchAdapterContext) => Promise<SearchHitRaw[]>) | null = null;
export function setMockSearchHandler(fn: ((input: SearchAdapterInput, ctx: SearchAdapterContext) => Promise<SearchHitRaw[]>) | null) {
  mockSearchHandler = fn;
}

export const mockSearchAdapter: SearchAdapter = {
  provider: "mock",
  async search(input, ctx) {
    if (input.query.toLowerCase().includes("error-auth")) throw new SearchError("SEARCH_AUTH_FAILED", "mock 401", { httpStatus: 401 });
    if (input.query.toLowerCase().includes("error-429")) throw new SearchError("SEARCH_RATE_LIMITED", "mock 429", { httpStatus: 429 });
    if (input.query.toLowerCase().includes("error-500")) throw new SearchError("SEARCH_UPSTREAM_ERROR", "mock 500", { httpStatus: 500 });
    if (input.query.toLowerCase().includes("error-empty")) return [];
    if (mockSearchHandler) return mockSearchHandler(input, ctx);
    const q = input.query;
    const hits: SearchHitRaw[] = [
      {
        title: `2026 年 ${q} 行业概览与趋势报告`,
        url: `https://example.com/report/${encodeURIComponent(q.slice(0, 12))}`,
        snippet: `（示例来源）关于「${q}」的市场规模、主要品牌与增长趋势的公开资料摘要。2026 年该品类保持增长，办公与差旅场景需求明显。`,
        publishedAt: "2026-11-20",
      },
      {
        title: `${q} 主流品牌与价格对比`,
        url: "https://news.example.org/articles/brands-compare",
        snippet: `（示例来源）梳理了「${q}」主流品牌的核心参数、价格区间与用户口碑，适合用于竞品对比与选购建议。`,
        publishedAt: "2026-12-01",
      },
    ];
    return hits.slice(0, input.maxResults);
  },
};

export function getAdapter(provider: string, mock: boolean): SearchAdapter | null {
  if (mock) return mockSearchAdapter;
  switch (provider) {
    case "tavily":
      return tavilyAdapter;
    case "brave":
      return braveAdapter;
    case "serpapi":
      return serpapiAdapter;
    case "searxng":
      return searxngAdapter;
    case "custom":
      return customJsonAdapter;
    default:
      return null;
  }
}

export { sanitizeSearchResults };
export function safeErrorMessage(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  // 去掉可能含 api_key/token 的查询参数
  return msg.replace(/([?&](?:api_key|key|token|apikey)=)[^&\s]+/gi, "$1***").slice(0, 200);
}
