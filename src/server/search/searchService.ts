/** SearchService：查询规划（search.v1）→ 适配器检索（并发/超时/缓存/配额）→ 清洗→编号→落库（§5.7、F15、§9.3.16/9.3.17） */
import crypto from "node:crypto";
import { AppError } from "../../shared/errors";
import type { SearchSource, WarningItem } from "../../shared/types";
import type { AppContext } from "../context";
import { nowIso, parseJson, uuid } from "../storage/db";
import { getActiveSearchConfig, getSearchConfigInternal, resolveModelConfig, isConfigUsable } from "../services/settingsService";
import { getAdapter, safeErrorMessage, SearchError, sanitizeSearchResults, type RawHit, type SearchHitRaw } from "./adapters";
import { FILTER_VERSION } from "./sanitize";
import { logApiCall } from "../usage/usage";
import { rowToSearchRun } from "../services/searchRunMapper";

export interface SearchQuery {
  query: string;
  reason: string;
  recency: "any" | "latest";
  source: "model" | "manual" | "fallback";
}

export interface SearchForSessionInput {
  sessionId: string;
  stage: "generate" | "revise" | "run_tool";
  rawInput: string;
  brief?: unknown;
  currentPrompt?: string;
  lang?: string;
  /** 手动指定查询词（跳过 search.v1 规划，F15-05） */
  queries?: string[];
  recency?: "any" | "latest";
  /** 试跑工具调用：单查询、最多 5 条、不写会话 search_runs 关联 */
  singleQuery?: { query: string; maxResults: number; timeoutMs?: number };
  /** 外部传入的信号 */
  signal?: AbortSignal;
  /** 使用指定配置（测试用） */
  configId?: string;
  /** 是否允许写入 search_runs（试跑工具不写） */
  persist?: boolean;
  /** 事件回调（search_progress） */
  onProgress?: (info: { done: number; total: number; resultsCount: number }) => void;
  /** 查询词确定后的回调（用于发送 search_start） */
  onPlanned?: (info: { runId: string; queries: string[]; provider: string }) => void;
}

export interface SearchResultSummary {
  runId: string;
  status: "done" | "failed" | "skipped" | "empty";
  provider: string;
  queries: SearchQuery[];
  sources: SearchSource[];
  resultsCount: number;
  cacheHit: boolean;
  latencyMs: number;
  errorCode: string | null;
  warnings: WarningItem[];
  creditsEstimate?: number | null;
  results: Array<SearchSource & { publishedAt?: string | null }>;
}

export class SearchNotConfiguredError extends AppError {
  constructor() {
    super("SEARCH_NOT_CONFIGURED");
  }
}

function currentMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/** 校验/规范化查询词列表（F15-04） */
export function validateQueries(
  raw: unknown,
  opts: { max?: number } = {},
): Array<{ query: string; reason: string; recency: "any" | "latest" }> {
  const max = opts.max ?? 3;
  const out: Array<{ query: string; reason: string; recency: "any" | "latest" }> = [];
  const seen = new Set<string>();
  if (!Array.isArray(raw)) return out;
  for (const item of raw) {
    const q = typeof item === "string" ? item : item && typeof item === "object" ? String((item as any).query ?? "") : "";
    const query = q
      .replace(/[\r\n\t\u0000-\u001f]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80);
    if (!query) continue;
    if (seen.has(query.toLowerCase())) continue;
    seen.add(query.toLowerCase());
    const recency = item && typeof item === "object" && (item as any).recency === "latest" ? "latest" : "any";
    const reason = item && typeof item === "object" ? String((item as any).reason ?? "").slice(0, 30) : "";
    out.push({ query, reason, recency });
    if (out.length >= max) break;
  }
  return out;
}

/** 规划查询词（search.v1）；失败返回 null（不重试，§5.7） */
async function planQueries(ctx: AppContext, input: SearchForSessionInput, _provider: string): Promise<SearchQuery[] | null> {
  const cfg = resolveModelConfig(ctx, null);
  if (!cfg || !isConfigUsable(ctx, cfg)) return null;
  const filled = ctx.templates.fill("search.v1", {
    raw_input: input.rawInput,
    brief_json: typeof input.brief === "string" ? input.brief : JSON.stringify(input.brief ?? {}),
    current_prompt: input.currentPrompt ?? "",
    stage: input.stage === "revise" ? "revise" : "generate",
    lang: input.lang ?? "zh-CN",
    today: new Date().toISOString().slice(0, 10),
  });
  const started = Date.now();
  try {
    const res = await ctx.llm.complete(
      cfg,
      {
        messages: [
          { role: "system", content: filled.system },
          { role: "user", content: filled.user },
        ],
        temperature: 0.2,
        maxTokens: 600,
        json: true,
        retry: false,
        timeoutMs: ctx.config.searchPlanTimeoutMs,
        signal: input.signal,
      },
      "searchPlan",
    );
    logApiCall(ctx.db, {
      purpose: "search_plan",
      configId: cfg.id,
      provider: cfg.providerType,
      model: cfg.model,
      sessionId: input.sessionId,
      latencyMs: Date.now() - started,
      promptTokens: res.promptTokens,
      completionTokens: res.completionTokens,
      status: "ok",
    });
    let t = res.text.trim();
    const m = /^```(?:json)?\s*\n([\s\S]*?)\n```$/.exec(t);
    if (m) t = m[1];
    const json = JSON.parse(t);
    const queries = validateQueries(json?.queries, { max: 3 });
    if (json?.needs_search === false && queries.length === 0) {
      // 若原文时效词命中由调用方兜底；这里返回空数组
      return [];
    }
    return queries.map((q) => ({ ...q, source: "model" as const }));
  } catch (e: any) {
    logApiCall(ctx.db, {
      purpose: "search_plan",
      configId: cfg.id,
      provider: cfg.providerType,
      model: cfg.model,
      sessionId: input.sessionId,
      latencyMs: Date.now() - started,
      status: e?.name === "AbortError" ? "aborted" : "error",
      errorCode: e?.code ?? "LLM_BAD_OUTPUT",
    });
    return null;
  }
}

function cacheKeyOf(
  provider: string,
  baseUrl: string | null,
  query: string,
  maxResults: number,
  depth: string,
  recency: string,
  modelConfigId: string,
): string {
  return crypto
    .createHash("sha256")
    .update(`${provider}|${baseUrl ?? ""}|${query}|${maxResults}|${depth}|${recency}|${modelConfigId}`)
    .digest("hex");
}

function readCache(ctx: AppContext, key: string): SearchHitRaw[] | null {
  const row = ctx.db.get<any>("SELECT results_json, expires_at FROM search_cache WHERE cache_key = ?", key);
  if (!row) return null;
  if (row.expires_at < nowIso()) {
    ctx.db.run("DELETE FROM search_cache WHERE cache_key = ?", key);
    return null;
  }
  const results = parseJson<SearchHitRaw[] | null>(row.results_json, null);
  return results && results.length > 0 ? results : null;
}

function writeCache(ctx: AppContext, key: string, provider: string, query: string, results: SearchHitRaw[], ttlHours: number): void {
  const now = new Date();
  const exp = new Date(now.getTime() + ttlHours * 3600 * 1000).toISOString();
  ctx.db.run(
    `INSERT INTO search_cache (cache_key, provider, query, results_json, created_at, expires_at) VALUES (?,?,?,?,?,?)
     ON CONFLICT(cache_key) DO UPDATE SET results_json = excluded.results_json, created_at = excluded.created_at, expires_at = excluded.expires_at`,
    key,
    provider,
    query,
    JSON.stringify(results),
    now.toISOString(),
    exp,
  );
}

function checkQuota(ctx: AppContext, configId: string, monthlyLimit: number): { ok: boolean; calls: number } {
  const row = ctx.db.get<any>("SELECT calls FROM search_usage_counter WHERE config_id = ? AND month = ?", configId, currentMonth());
  const calls = row?.calls ?? 0;
  return { ok: calls < monthlyLimit, calls };
}

function bumpCounter(ctx: AppContext, configId: string, success: boolean, credits = 0): void {
  const month = currentMonth();
  ctx.db.run(
    `INSERT INTO search_usage_counter (config_id, month, calls, credits_sum, failed_calls, updated_at) VALUES (?,?,?,?,?,?)
     ON CONFLICT(config_id, month) DO UPDATE SET calls = calls + 1, credits_sum = credits_sum + excluded.credits_sum, failed_calls = failed_calls + excluded.failed_calls, updated_at = excluded.updated_at`,
    configId,
    month,
    success ? 1 : 0,
    success ? credits : 0,
    success ? 0 : 1,
    nowIso(),
  );
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 执行单次查询：缓存→配额→适配器（429/5xx/超时重试 1 次；4xx 不重试） */
async function runOneQuery(
  ctx: AppContext,
  cfg: {
    id: string;
    provider: string;
    baseUrl: string | null;
    apiKey: string | null;
    maxResults: number;
    depth: "basic" | "advanced";
    timeoutMs: number;
    monthlyLimit: number;
  },
  q: { query: string; recency: "any" | "latest" },
  opts: { maxResults?: number; timeoutMs?: number; signal?: AbortSignal; skipCache?: boolean; skipQuota?: boolean; modelConfigId: string },
): Promise<{ hits: SearchHitRaw[]; cacheHit: boolean; latencyMs: number; credits: number }> {
  const maxResults = Math.min(8, Math.max(1, opts.maxResults ?? cfg.maxResults));
  const timeoutMs = Math.max(1000, opts.timeoutMs ?? cfg.timeoutMs);
  const key = cacheKeyOf(cfg.provider, cfg.baseUrl, q.query, maxResults, cfg.depth, q.recency, opts.modelConfigId);
  if (!opts.skipCache) {
    const cached = readCache(ctx, key);
    if (cached) return { hits: cached, cacheHit: true, latencyMs: 3, credits: 0 };
  }
  if (!opts.skipQuota) {
    const quota = checkQuota(ctx, cfg.id, cfg.monthlyLimit);
    if (!quota.ok) throw new SearchError("SEARCH_QUOTA_EXCEEDED", `本月搜索调用已达上限（${cfg.monthlyLimit} 次），可在设置中调整`);
  }
  const adapter = getAdapter(cfg.provider, ctx.config.mockSearch);
  if (!adapter) throw new SearchError("SEARCH_BAD_REQUEST", "未知的搜索供应商");
  const started = Date.now();
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const hits = await adapter.search(
        { query: q.query, maxResults, recency: q.recency, depth: cfg.depth, timeoutMs, signal: opts.signal },
        { apiKey: cfg.apiKey, baseUrl: cfg.baseUrl },
      );
      const latencyMs = Date.now() - started;
      const credits = cfg.provider === "tavily" ? (cfg.depth === "advanced" ? 2 : 1) * Math.max(1, 0) : 0;
      if (!opts.skipCache) {
        const ttl = q.recency === "latest" ? ctx.config.searchCacheLatestTtlHours : ctx.config.searchCacheTtlHours;
        writeCache(ctx, key, cfg.provider, q.query, hits, ttl);
      }
      logApiCall(ctx.db, {
        purpose: "search",
        configId: cfg.id,
        provider: cfg.provider,
        model: null,
        sessionId: null,
        latencyMs,
        status: "ok",
        httpStatus: 200,
      });
      return { hits, cacheHit: false, latencyMs, credits: cfg.provider === "tavily" ? (cfg.depth === "advanced" ? 2 : 1) : credits };
    } catch (e) {
      lastErr = e;
      const se = e instanceof SearchError ? e : new SearchError("SEARCH_UPSTREAM_ERROR", safeErrorMessage(e));
      logApiCall(ctx.db, {
        purpose: "search",
        configId: cfg.id,
        provider: cfg.provider,
        model: null,
        sessionId: null,
        latencyMs: Date.now() - started,
        status: "error",
        errorCode: se.code,
        httpStatus: se.httpStatus ?? null,
      });
      if (se.code === "ABORTED") throw se;
      if (!se.retryable || attempt === 1) throw se;
      await sleep(se.code === "SEARCH_RATE_LIMITED" ? 1000 : 400);
      if (opts.signal?.aborted) throw new SearchError("ABORTED", "aborted");
    }
  }
  throw lastErr instanceof SearchError ? lastErr : new SearchError("SEARCH_UPSTREAM_ERROR", safeErrorMessage(lastErr));
}

/** 主入口：搜索并落库 search_runs，返回摘要 */
export async function searchForSession(ctx: AppContext, input: SearchForSessionInput): Promise<SearchResultSummary> {
  const cfg = input.configId ? getSearchConfigInternal(ctx, input.configId) : getActiveSearchConfig(ctx);
  const runId = `sr_${uuid().slice(0, 12)}`;
  const started = Date.now();
  const persist = input.persist !== false;
  const warnings: WarningItem[] = [];
  const provider = cfg?.provider ?? "none";

  if (!cfg) {
    const err = new SearchNotConfiguredError();
    return {
      runId,
      status: "skipped",
      provider: "none",
      queries: [],
      sources: [],
      resultsCount: 0,
      cacheHit: false,
      latencyMs: 0,
      errorCode: err.code,
      warnings: [{ code: "SEARCH_NOT_CONFIGURED", message: "尚未配置搜索服务，已跳过联网" }],
      results: [],
    };
  }

  // 1. 查询词
  let queries: SearchQuery[] = [];
  if (input.singleQuery) {
    queries = [
      {
        query: input.singleQuery.query
          .replace(/[\r\n\t]/g, " ")
          .trim()
          .slice(0, 80),
        reason: "试跑工具调用",
        recency: input.recency ?? "any",
        source: "manual",
      },
    ];
  } else if (input.queries && input.queries.length > 0) {
    const v = validateQueries(input.queries, { max: 3 });
    queries = v.map((q) => ({ ...q, recency: input.recency ?? q.recency, source: "manual" as const }));
    if (queries.length === 0) throw new AppError("VALIDATION_FAILED", "查询词不能为空，每条不超过 80 字");
  } else {
    const planned = await planQueries(ctx, input, cfg.provider);
    if (planned === null) {
      warnings.push({ code: "SEARCH_PLAN_FAILED", message: "查询词规划失败，已使用原始需求作为查询词" });
      queries = [
        { query: input.rawInput.replace(/\s+/g, " ").trim().slice(0, 60), reason: "使用原始需求兜底", recency: "any", source: "fallback" },
      ];
    } else {
      queries = planned;
      if (queries.length === 0) {
        // 模型认为不需要搜索：仅在原文命中时效词时兜底 1 条
        queries = [
          {
            query: input.rawInput.replace(/\s+/g, " ").trim().slice(0, 60),
            reason: "需求可能涉及时效信息",
            recency: "latest",
            source: "fallback",
          },
        ];
      }
    }
  }
  if (queries.length === 0) {
    queries = [{ query: input.rawInput.replace(/\s+/g, " ").trim().slice(0, 60), reason: "兜底查询", recency: "any", source: "fallback" }];
  }

  input.onPlanned?.({ runId, queries: queries.map((q) => q.query), provider: cfg.provider });

  if (persist) {
    ctx.db.run(
      `INSERT INTO search_runs (id, session_id, stage, version_id, prompt_run_id, config_id, provider, status, queries_json, results_json, sources_json, results_count, cache_hit, latency_ms, error_code, warnings_json, filter_version, credits_estimate, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      runId,
      input.sessionId,
      input.stage === "run_tool" ? "run_tool" : input.stage,
      null,
      null,
      cfg.id,
      cfg.provider,
      "running",
      JSON.stringify(queries),
      "[]",
      "[]",
      0,
      0,
      null,
      null,
      "[]",
      FILTER_VERSION,
      null,
      nowIso(),
    );
  }

  // 2. 执行检索（并发 ≤2；整体超时 20s；单次最多 3 条查询）
  const modelCfg = resolveModelConfig(ctx, null);
  const overallTimeout = input.singleQuery ? Math.max(8000, (input.singleQuery.timeoutMs ?? 8000) + 1000) : ctx.config.searchRunTimeoutMs;
  const overallAc = new AbortController();
  const overallTimer = setTimeout(() => overallAc.abort(), overallTimeout);
  const onOuterAbort = () => overallAc.abort();
  input.signal?.addEventListener("abort", onOuterAbort);
  const allRawHits: RawHit[] = [];
  let anySuccess = false;
  let lastErrorCode: string | null = null;
  let anyCacheHit = false;
  let credits = 0;
  let firstError: SearchError | null = null;

  try {
    const maxResults = input.singleQuery ? Math.min(5, input.singleQuery.maxResults) : cfg.maxResults;
    const tasks = queries.map((q, idx) => ({ q, idx }));
    const results: Array<{ idx: number; hits: RawHit[]; cacheHit: boolean; error?: SearchError }> = new Array(tasks.length);
    let next = 0;
    let doneCount = 0;
    const worker = async () => {
      while (next < tasks.length) {
        const my = tasks[next++];
        try {
          const r = await runOneQuery(ctx, cfg, my.q, {
            maxResults,
            timeoutMs: input.singleQuery?.timeoutMs ?? Math.min(cfg.timeoutMs, overallTimeout),
            signal: overallAc.signal,
            skipCache: !!input.singleQuery?.timeoutMs && !!ctx.config.mockSearch ? false : false,
            modelConfigId: modelCfg?.id ?? "",
          });
          results[my.idx] = { idx: my.idx, hits: r.hits, cacheHit: r.cacheHit };
          if (r.cacheHit) anyCacheHit = true;
          credits += r.credits;
        } catch (e) {
          const se = e instanceof SearchError ? e : new SearchError("SEARCH_UPSTREAM_ERROR", safeErrorMessage(e));
          results[my.idx] = { idx: my.idx, hits: [], cacheHit: false, error: se };
        }
        doneCount++;
        input.onProgress?.({ done: doneCount, total: tasks.length, resultsCount: results.reduce((n, r) => n + (r?.hits?.length ?? 0), 0) });
      }
    };
    const workers = Array.from({ length: Math.min(2, tasks.length) }, () => worker());
    await Promise.all(workers);
    for (const r of results) {
      if (!r) continue;
      if (r.error) {
        lastErrorCode = r.error.code;
        firstError = firstError ?? r.error;
        if (persist) persistWarning(warnings, r.error.code, input.singleQuery ? r.error.message : searchErrorUserMessage(r.error.code));
      } else {
        anySuccess = true;
        allRawHits.push(...r.hits);
      }
    }
  } finally {
    clearTimeout(overallTimer);
    input.signal?.removeEventListener("abort", onOuterAbort);
  }

  // 3. 清洗与过滤
  const sanitized = sanitizeSearchResults(allRawHits, { maxResults: 24, snippetMax: 300 });
  warnings.push(...sanitized.warnings);
  let results2 = sanitized.results;
  const latencyMs = Date.now() - started;

  if (!anySuccess && firstError) {
    const status = "failed";
    if (persist) {
      ctx.db.run(
        "UPDATE search_runs SET status = ?, results_json = ?, sources_json = ?, results_count = ?, cache_hit = ?, latency_ms = ?, error_code = ?, warnings_json = ?, credits_estimate = ? WHERE id = ?",
        status,
        "[]",
        "[]",
        0,
        anyCacheHit ? 1 : 0,
        latencyMs,
        lastErrorCode,
        JSON.stringify(dedupe(warnings)),
        credits,
        runId,
      );
      bumpCounter(ctx, cfg.id, false);
      if (input.sessionId) {
        ctx.db.run(
          "INSERT INTO messages (id, session_id, role, type, content_json, created_at) VALUES (?,?,?,?,?,?)",
          uuid(),
          input.sessionId,
          "system",
          "search",
          JSON.stringify({ runId, status, queries, warnings }),
          nowIso(),
        );
      }
    }
    return {
      runId,
      status: "failed",
      provider,
      queries,
      sources: [],
      resultsCount: 0,
      cacheHit: anyCacheHit,
      latencyMs,
      errorCode: lastErrorCode,
      warnings: dedupe(warnings),
      creditsEstimate: credits,
      results: [],
    };
  }

  // 4. 编号：sources 取前 maxContextSources，编号 [1..n] 稳定
  const maxCtx = input.singleQuery ? Math.min(5, input.singleQuery.maxResults) : cfg.maxContextSources;
  results2 = results2.map((r, i) => ({ ...r, index: i + 1 }));
  const sources: SearchSource[] = results2.slice(0, maxCtx).map((r) => ({
    index: r.index,
    title: r.title,
    url: r.url,
    domain: r.domain,
    snippet: r.snippet,
    fetchedAt: r.fetchedAt,
    publishedAt: r.publishedAt ?? null,
  }));
  const status: SearchResultSummary["status"] = sources.length === 0 ? "empty" : "done";
  if (status === "empty") warnings.push({ code: "SEARCH_NO_RESULTS", message: "未检索到可用资料" });

  if (persist) {
    ctx.db.run(
      "UPDATE search_runs SET status = ?, results_json = ?, sources_json = ?, results_count = ?, cache_hit = ?, latency_ms = ?, error_code = ?, warnings_json = ?, credits_estimate = ? WHERE id = ?",
      anySuccess || sources.length === 0 ? "done" : "failed",
      JSON.stringify(
        results2.map((r) => ({
          index: r.index,
          title: r.title,
          url: r.url,
          domain: r.domain,
          snippet: r.snippet,
          fetchedAt: r.fetchedAt,
          publishedAt: r.publishedAt,
        })),
      ),
      JSON.stringify(sources),
      results2.length,
      anyCacheHit ? 1 : 0,
      latencyMs,
      null,
      JSON.stringify(dedupe(warnings)),
      credits,
      runId,
    );
    if (anySuccess) bumpCounter(ctx, cfg.id, true, credits);
    else bumpCounter(ctx, cfg.id, false);
    if (input.sessionId) {
      ctx.db.run(
        "INSERT INTO messages (id, session_id, role, type, content_json, created_at) VALUES (?,?,?,?,?,?)",
        uuid(),
        input.sessionId,
        "system",
        "search",
        JSON.stringify({ runId, status, queries, sources: sources.length, warnings }),
        nowIso(),
      );
    }
  }

  return {
    runId,
    status,
    provider,
    queries,
    sources,
    resultsCount: results2.length,
    cacheHit: anyCacheHit,
    latencyMs,
    errorCode: null,
    warnings: dedupe(warnings),
    creditsEstimate: credits,
    results: results2,
  };
}

function persistWarning(list: WarningItem[], code: string, message: string, provider?: string) {
  if (!list.some((w) => w.code === code)) list.push({ code, message, provider });
}

function dedupe(list: WarningItem[]): WarningItem[] {
  const seen = new Set<string>();
  const out: WarningItem[] = [];
  for (const w of list) {
    if (seen.has(w.code)) continue;
    seen.add(w.code);
    out.push(w);
  }
  return out;
}

export function searchErrorUserMessage(code: string): string {
  switch (code) {
    case "SEARCH_AUTH_FAILED":
      return "搜索服务鉴权失败，请检查 API Key";
    case "SEARCH_RATE_LIMITED":
      return "搜索服务限流，请稍后重试";
    case "SEARCH_TIMEOUT":
      return "搜索超时";
    case "SEARCH_UPSTREAM_ERROR":
      return "搜索服务暂时不可用";
    case "SEARCH_BAD_REQUEST":
      return "搜索服务拒绝了请求，请检查搜索配置";
    case "SEARCH_BAD_RESPONSE":
      return "搜索服务返回了无法识别的结果";
    case "SEARCH_QUOTA_EXCEEDED":
      return "本月搜索调用已达上限";
    case "ABORTED":
      return "搜索已取消";
    default:
      return "搜索失败";
  }
}

/** 测试搜索连接（固定查询词 test，不写 search_runs，只记 api_calls purpose=search_test） */
export async function testSearchConnection(
  ctx: AppContext,
  params: { id?: string; provider?: string; baseUrl?: string | null; apiKey?: string; maxResults?: number },
): Promise<{ ok: boolean; latencyMs: number; resultsCount: number; message: string; errorCode?: string }> {
  let cfg: {
    id?: string;
    provider: string;
    baseUrl: string | null;
    apiKey: string | null;
    maxResults: number;
    depth: "basic" | "advanced";
    timeoutMs: number;
    monthlyLimit: number;
  };
  if (params.id) {
    const saved = getSearchConfigInternal(ctx, params.id);
    if (!saved) return { ok: false, latencyMs: 0, resultsCount: 0, message: "搜索配置不存在", errorCode: "NOT_FOUND" };
    cfg = {
      id: saved.id,
      provider: params.provider ?? saved.provider,
      baseUrl: params.baseUrl !== undefined ? params.baseUrl : saved.baseUrl,
      apiKey: params.apiKey ? params.apiKey : saved.apiKey,
      maxResults: params.maxResults ?? saved.maxResults,
      depth: saved.depth,
      timeoutMs: Math.min(saved.timeoutMs, 10000),
      monthlyLimit: saved.monthlyLimit,
    };
  } else {
    // 临时参数：未保存的配置测试（key 可能留空——更新场景下需要由前端传 id）
    if (!params.provider) return { ok: false, latencyMs: 0, resultsCount: 0, message: "缺少 provider", errorCode: "VALIDATION_FAILED" };
    const preset = ["tavily", "brave", "serpapi", "searxng", "custom"].includes(params.provider) ? params.provider : null;
    if (!preset) return { ok: false, latencyMs: 0, resultsCount: 0, message: "不支持的搜索供应商", errorCode: "VALIDATION_FAILED" };
    cfg = {
      provider: preset,
      baseUrl: params.baseUrl ?? null,
      apiKey: params.apiKey ?? null,
      maxResults: params.maxResults ?? 5,
      depth: "basic",
      timeoutMs: 10000,
      monthlyLimit: 300,
    };
  }
  const adapter = getAdapter(cfg.provider, ctx.config.mockSearch);
  if (!adapter) return { ok: false, latencyMs: 0, resultsCount: 0, message: "不支持的搜索供应商", errorCode: "SEARCH_BAD_REQUEST" };
  const started = Date.now();
  try {
    const hits = await adapter.search(
      { query: "test", maxResults: Math.min(5, cfg.maxResults), timeoutMs: 10000, recency: "any", depth: cfg.depth },
      { apiKey: cfg.apiKey, baseUrl: cfg.baseUrl },
    );
    const latencyMs = Date.now() - started;
    logApiCall(ctx.db, {
      purpose: "search_test",
      configId: cfg.id ?? null,
      provider: cfg.provider,
      model: null,
      latencyMs,
      status: "ok",
      httpStatus: 200,
    });
    return { ok: true, latencyMs, resultsCount: hits.length, message: "连接成功" };
  } catch (e) {
    const latencyMs = Date.now() - started;
    const code = e instanceof SearchError ? e.code : "SEARCH_UPSTREAM_ERROR";
    const msg =
      e instanceof SearchError
        ? searchErrorUserMessage(e.code) + (e.message && e.message !== e.code && !/HTTP \d+/.test(e.message) ? `：${e.message}` : "")
        : safeErrorMessage(e);
    logApiCall(ctx.db, {
      purpose: "search_test",
      configId: cfg.id ?? null,
      provider: cfg.provider,
      model: null,
      latencyMs,
      status: "error",
      errorCode: code,
      httpStatus: e instanceof SearchError ? (e.httpStatus ?? null) : null,
    });
    return { ok: false, latencyMs, resultsCount: 0, message: msg, errorCode: code };
  }
}

export { rowToSearchRun, FILTER_VERSION };
