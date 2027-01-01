/** 前端 API 客户端：统一错误解析、SSE（fetch + ReadableStream）、幂等键 */
import type {
  Analysis,
  ApiErrorBody,
  Brief,
  CompareResponse,
  ExternalApiSettings,
  LlmConfig,
  PromptRun,
  PromptVersion,
  ProviderPreset,
  SearchConfig,
  SearchPreset,
  SearchRun,
  Session,
  SessionDetail,
  SessionSummary,
  UsageSummary,
  ApiCallLog,
  VersionSummary,
} from "../../shared/types";
import type { Scope } from "../../shared/structure";
import type { SkillPackage } from "../../shared/library";

export class ApiError extends Error {
  code: string;
  status: number;
  details?: Record<string, unknown>;
  retryable: boolean;
  requestId?: string;
  constructor(
    body: { code: string; message: string; details?: Record<string, unknown>; retryable?: boolean; requestId?: string },
    status: number,
  ) {
    super(body.message || body.code);
    this.name = "ApiError";
    this.code = body.code;
    this.status = status;
    this.details = body.details;
    this.retryable = !!body.retryable;
    this.requestId = body.requestId;
  }
}

/** 将任意错误转换为用户可读文案（§9.4） */
export function describeError(e: unknown): {
  code: string;
  message: string;
  retryable: boolean;
  action?: "settings" | "search-settings" | "reload" | "manual-edit";
} {
  if (e instanceof ApiError) {
    let action: "settings" | "search-settings" | "reload" | "manual-edit" | undefined;
    if (["LLM_NOT_CONFIGURED", "LLM_AUTH_FAILED", "LLM_FORBIDDEN", "LLM_MODEL_NOT_FOUND", "NOT_CONFIGURED"].includes(e.code))
      action = "settings";
    else if (
      e.code.startsWith("SEARCH_") &&
      ["SEARCH_NOT_CONFIGURED", "SEARCH_AUTH_FAILED", "SEARCH_BAD_REQUEST", "SEARCH_QUOTA_EXCEEDED"].includes(e.code)
    )
      action = "search-settings";
    else if (["SESSION_STATE_CONFLICT", "VERSION_CONFLICT"].includes(e.code)) action = "reload";
    else if (e.code === "LLM_BAD_OUTPUT" && e.details?.suggestManualEdit) action = "manual-edit";
    return { code: e.code, message: e.message, retryable: e.retryable, action };
  }
  if (e instanceof DOMException && e.name === "AbortError") return { code: "ABORTED", message: "已取消", retryable: false };
  return { code: "NETWORK_ERROR", message: e instanceof Error ? e.message || "网络异常，请重试" : "网络异常，请重试", retryable: true };
}

async function parseError(res: Response): Promise<ApiError> {
  let body: any = null;
  try {
    body = await res.json();
  } catch {
    /* ignore */
  }
  const err = body?.error as ApiErrorBody["error"] | undefined;
  if (err && typeof err.code === "string") return new ApiError(err, res.status);
  if (res.status === 403) return new ApiError({ code: "FORBIDDEN", message: "请求被拒绝，请刷新页面重试" }, res.status);
  return new ApiError(
    {
      code: res.status === 404 ? "NOT_FOUND" : "INTERNAL",
      message: res.status === 404 ? "内容不存在或已被删除" : `请求失败（${res.status}）`,
    },
    res.status,
  );
}

function newIdemKey(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return "idem_" + Math.random().toString(36).slice(2) + Date.now().toString(36);
  }
}

interface RequestOptions {
  method?: string;
  body?: unknown;
  idempotencyKey?: string;
  signal?: AbortSignal;
}

export async function apiRequest<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  if (opts.idempotencyKey) headers["Idempotency-Key"] = opts.idempotencyKey;
  let res: Response;
  try {
    res = await fetch(path, {
      method: opts.method ?? (opts.body !== undefined ? "POST" : "GET"),
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: opts.signal,
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    throw new ApiError({ code: "NETWORK_ERROR", message: "无法连接到本地服务，请确认应用正在运行", retryable: true }, 0);
  }
  if (res.status === 204) return undefined as T;
  if (!res.ok) throw await parseError(res);
  const json = (await res.json()) as { data: T };
  return json.data;
}

/** POST 带幂等键（同一次用户操作重试可复用 key） */
export function postWithIdem<T>(path: string, body: unknown, idemKey?: string, signal?: AbortSignal): Promise<T> {
  return apiRequest<T>(path, { method: "POST", body, idempotencyKey: idemKey ?? newIdemKey(), signal });
}

// ---------------- SSE ----------------

export type SseHandler = (event: string, data: any) => void;

export interface SseConnection {
  abort: () => void;
  done: Promise<void>;
}

/**
 * 用 fetch + ReadableStream 解析 POST SSE（§5.3）。
 * 解析帧：按空行分帧，event: / data: 多行合并；未知事件仍回调（调用方忽略）。
 */
export function openSse(
  path: string,
  body: unknown,
  onEvent: SseHandler,
  opts: { signal?: AbortSignal; idempotencyKey?: string } = {},
): SseConnection {
  const ac = new AbortController();
  if (opts.signal) {
    if (opts.signal.aborted) ac.abort();
    else opts.signal.addEventListener("abort", () => ac.abort(), { once: true });
  }
  const done = (async () => {
    let res: Response;
    try {
      res = await fetch(path, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
          ...(opts.idempotencyKey ? { "Idempotency-Key": opts.idempotencyKey } : {}),
        },
        body: JSON.stringify(body ?? {}),
        signal: ac.signal,
      });
    } catch {
      if (ac.signal.aborted) {
        onEvent("aborted", {});
        return;
      }
      onEvent("error", { error: { code: "NETWORK_ERROR", message: "连接本地服务失败，请重试", retryable: true } });
      return;
    }
    if (!res.ok) {
      try {
        const err = await parseError(res);
        onEvent("error", { error: { code: err.code, message: err.message, details: err.details, retryable: err.retryable } });
      } catch {
        onEvent("error", { error: { code: "INTERNAL", message: "请求失败", retryable: true } });
      }
      return;
    }
    if (!res.body) {
      onEvent("error", { error: { code: "INTERNAL", message: "服务未返回数据流", retryable: true } });
      return;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    try {
      while (true) {
        const { done: streamDone, value } = await reader.read();
        if (streamDone) break;
        buffer += decoder.decode(value, { stream: true });
        let sepIdx: number;
        while ((sepIdx = findSep(buffer)) !== -1) {
          const frame = buffer.slice(0, sepIdx);
          buffer = buffer.slice(sepIdx + (buffer.startsWith("\r\n\r\n", sepIdx) ? 4 : 2));
          dispatchFrame(frame, onEvent);
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) dispatchFrame(buffer, onEvent);
      if (ac.signal.aborted) onEvent("aborted", {});
    } catch {
      if (ac.signal.aborted) onEvent("aborted", {});
      else onEvent("error", { error: { code: "NETWORK_ERROR", message: "数据流中断，请重试", retryable: true } });
    }
  })();
  return { abort: () => ac.abort(), done };
}

function findSep(buf: string): number {
  const a = buf.indexOf("\n\n");
  const b = buf.indexOf("\r\n\r\n");
  if (a === -1) return b;
  if (b === -1) return a;
  return Math.min(a, b);
}

function dispatchFrame(frame: string, onEvent: SseHandler) {
  let event = "message";
  const dataLines: string[] = [];
  for (const line of frame.split(/\r?\n/)) {
    if (line.startsWith(":")) continue; // 注释/心跳
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
  }
  if (dataLines.length === 0) return;
  const raw = dataLines.join("\n");
  let data: any = raw;
  try {
    data = JSON.parse(raw);
  } catch {
    /* keep raw string */
  }
  onEvent(event, data);
}

// ---------------- 类型化接口 ----------------

export const api = {
  health: () =>
    apiRequest<{
      ok: boolean;
      version: string;
      name: string;
      mockLlm: boolean;
      mockSearch: boolean;
      portable?: boolean;
      portableDir?: string | null;
      dataDir?: string;
    }>("/api/health"),

  listSessions: (params: { cursor?: string | null; limit?: number; q?: string; includeApi?: boolean } = {}) => {
    const sp = new URLSearchParams();
    if (params.cursor) sp.set("cursor", params.cursor);
    if (params.limit) sp.set("limit", String(params.limit));
    if (params.q) sp.set("q", params.q);
    if (params.includeApi) sp.set("includeApi", "1");
    const qs = sp.toString();
    return apiRequest<{ items: SessionSummary[]; nextCursor: string | null; hasMore: boolean }>(`/api/sessions${qs ? `?${qs}` : ""}`);
  },
  createSession: (rawInput: string, idemKey?: string) => postWithIdem<{ session: Session }>("/api/sessions", { rawInput }, idemKey),
  getSession: (id: string) => apiRequest<SessionDetail>(`/api/sessions/${id}`),
  renameSession: (id: string, title: string) =>
    apiRequest<{ session: Session }>(`/api/sessions/${id}`, { method: "PATCH", body: { title } }),
  deleteSession: (id: string) => apiRequest<void>(`/api/sessions/${id}`, { method: "DELETE" }),

  analyze: (id: string, body: { rawInput?: string; restart?: boolean } = {}, idemKey?: string, signal?: AbortSignal) =>
    postWithIdem<{ analysis: Analysis; session: Session; brief?: Brief }>(`/api/sessions/${id}/analyze`, body, idemKey, signal),

  submitAnswers: (
    id: string,
    body: {
      round: number;
      answers: Array<{
        questionId: string;
        kind: "option" | "multiple" | "text" | "other" | "skip";
        value?: string | string[];
        values?: string[];
        otherText?: string;
      }>;
      extraNote?: string;
    },
    idemKey?: string,
  ) =>
    postWithIdem<{ decision: "ask" | "ready"; round: number; analysis: Analysis; brief?: Brief; session: Session }>(
      `/api/sessions/${id}/answers`,
      body,
      idemKey,
    ),

  revise: (id: string, body: Record<string, unknown>, idemKey?: string, signal?: AbortSignal) =>
    postWithIdem<{
      decision: "applied" | "clarify";
      version?: PromptVersion;
      session: Session;
      clarify?: { question: string; attempt: number };
      searchRun?: SearchRun | null;
      warnings?: any[];
    }>(`/api/sessions/${id}/revise`, body, idemKey, signal),

  saveManualEdit: (
    id: string,
    body:
      | { baseVersionId: string; mode: "whole"; contentMd: string }
      | { baseVersionId: string; mode: "module"; moduleKey: string; body: string },
  ) => postWithIdem<{ version: PromptVersion; session: Session }>(`/api/sessions/${id}/versions`, body),

  getVersions: (id: string, params: { limit?: number; before?: number } = {}) => {
    const sp = new URLSearchParams();
    if (params.limit) sp.set("limit", String(params.limit));
    if (params.before) sp.set("before", String(params.before));
    const qs = sp.toString();
    return apiRequest<{ currentVersionId: string | null; items: VersionSummary[]; total: number }>(
      `/api/sessions/${id}/versions${qs ? `?${qs}` : ""}`,
    );
  },
  getVersion: (id: string, versionId: string) => apiRequest<{ version: PromptVersion }>(`/api/sessions/${id}/versions/${versionId}`),
  restoreVersion: (id: string, versionId: string, baseVersionId: string) =>
    postWithIdem<{ version: PromptVersion; session: Session }>(`/api/sessions/${id}/versions/${versionId}/restore`, { baseVersionId }),
  compareVersions: (id: string, baseVersionId: string, targetVersionId: string) =>
    apiRequest<CompareResponse>(
      `/api/sessions/${id}/versions/compare?baseVersionId=${encodeURIComponent(baseVersionId)}&targetVersionId=${encodeURIComponent(targetVersionId)}`,
    ),

  setSessionSearch: (id: string, enabled: boolean) =>
    apiRequest<{ session: Session; warning: { code: string; message: string } | null }>(`/api/sessions/${id}/search`, {
      method: "PUT",
      body: { enabled },
    }),
  manualSearch: (id: string, body: { queries: string[]; stage?: string; recency?: "any" | "latest" }) =>
    apiRequest<{ searchRun: SearchRun }>(`/api/sessions/${id}/search`, { method: "POST", body }),
  getSearchRuns: (id: string, limit = 20) => apiRequest<{ items: SearchRun[] }>(`/api/sessions/${id}/search-runs?limit=${limit}`),
  getSearchRun: (runId: string) => apiRequest<{ searchRun: SearchRun }>(`/api/search/runs/${runId}`),

  getRunsForVersion: (id: string, versionId: string) =>
    apiRequest<{ items: PromptRun[] }>(`/api/sessions/${id}/versions/${versionId}/runs`),
  getSessionRuns: (id: string) => apiRequest<{ items: PromptRun[] }>(`/api/sessions/${id}/runs`),
  getRun: (runId: string) => apiRequest<{ run: PromptRun }>(`/api/runs/${runId}`),
  patchRun: (runId: string, body: { rating?: number | null; note?: string | null; isGolden?: boolean }) =>
    apiRequest<{ run: PromptRun }>(`/api/runs/${runId}`, { method: "PATCH", body }),
  deleteRun: (runId: string) => apiRequest<void>(`/api/runs/${runId}`, { method: "DELETE" }),
  runRegression: (id: string, versionId: string, body: Record<string, unknown>) =>
    apiRequest<{
      id: string;
      sessionId: string;
      versionId: string;
      versionNo: number;
      startedAt: string;
      finishedAt: string;
      items: Array<{
        modelConfigId: string | null;
        modelName: string;
        model: string;
        provider: string;
        runId: string | null;
        status: "done" | "failed" | "stopped" | "invalid";
        answerMd: string;
        errorCode: string | null;
        errorMessage: string | null;
        promptTokens: number | null;
        completionTokens: number | null;
        latencyMs: number | null;
        firstTokenMs: number | null;
        costEstimate: number | null;
        currency: string | null;
        rating: number | null;
        repeat: number;
        warnings: Array<{ code: string; message: string }>;
      }>;
      summary: {
        total: number;
        ok: number;
        failed: number;
        totalTokens: number;
        totalLatencyMs: number;
        avgLatencyMs: number;
        totalCost: number;
        currency: string | null;
      };
    }>(`/api/sessions/${id}/versions/${versionId}/regression`, { method: "POST", body }),

  // 设置
  getSettings: () => apiRequest<{ configs: LlmConfig[]; maxConfigs: number; presets: ProviderPreset[] }>("/api/settings"),
  createModel: (body: Record<string, unknown>) => apiRequest<{ config: LlmConfig }>("/api/settings", { method: "POST", body }),
  updateModel: (id: string, body: Record<string, unknown>) =>
    apiRequest<{ config: LlmConfig }>(`/api/settings/${id}`, { method: "PUT", body }),
  deleteModel: (id: string) => apiRequest<void>(`/api/settings/${id}`, { method: "DELETE" }),
  setDefaultModel: (id: string) => apiRequest<{ config: LlmConfig }>(`/api/settings/${id}/default`, { method: "POST", body: {} }),
  testModel: (id: string, body: Record<string, unknown> = {}) =>
    apiRequest<{ ok: boolean; latencyMs: number; model: string; message: string; errorCode?: string; streamSupported?: boolean | null }>(
      `/api/settings/${id}/test`,
      { method: "POST", body },
    ),
  fetchModels: (id: string) =>
    apiRequest<{ models: string[]; fetchedAt?: string; latencyMs?: number; cached?: boolean; error?: { code: string; message: string } }>(
      `/api/settings/${id}/models`,
      { method: "POST", body: {} },
    ),
  savePricing: (id: string, pricing: { inputPerMillion: number; outputPerMillion: number; currency: "CNY" | "USD" } | null) =>
    apiRequest<{ pricing: any }>(`/api/settings/${id}/pricing`, { method: "PUT", body: pricing ?? { inputPerMillion: null } }),

  // 搜索设置
  getSearchSettings: () =>
    apiRequest<{
      configs: SearchConfig[];
      maxConfigs: number;
      presets: SearchPreset[];
      usageThisMonth: { calls: number; credits: number | null; limit: number };
    }>("/api/search/settings"),
  createSearchConfig: (body: Record<string, unknown>) =>
    apiRequest<{ config: SearchConfig }>("/api/search/settings", { method: "POST", body }),
  updateSearchConfig: (id: string, body: Record<string, unknown>) =>
    apiRequest<{ config: SearchConfig }>(`/api/search/settings/${id}`, { method: "PUT", body }),
  deleteSearchConfig: (id: string) => apiRequest<void>(`/api/search/settings/${id}`, { method: "DELETE" }),
  activateSearchConfig: (id: string) =>
    apiRequest<{ config: SearchConfig }>(`/api/search/settings/${id}/activate`, { method: "POST", body: {} }),
  testSearch: (body: Record<string, unknown>) =>
    apiRequest<{ ok: boolean; latencyMs: number; resultsCount: number; message: string; errorCode?: string }>("/api/search/test", {
      method: "POST",
      body,
    }),

  // 用量
  usageSummary: (range: "today" | "7d" | "30d" | "all") => apiRequest<UsageSummary>(`/api/usage/summary?range=${range}`),
  usageCalls: (params: { limit?: number; before?: string | null; purpose?: string } = {}) => {
    const sp = new URLSearchParams();
    if (params.limit) sp.set("limit", String(params.limit));
    if (params.before) sp.set("before", params.before);
    if (params.purpose) sp.set("purpose", params.purpose);
    const qs = sp.toString();
    return apiRequest<{ items: ApiCallLog[]; nextBefore: string | null }>(`/api/usage/calls${qs ? `?${qs}` : ""}`);
  },
  clearUsage: () => apiRequest<{ deleted: number }>("/api/usage/calls/clear", { method: "POST", body: {} }),

  // 对外 API
  getExternalApiSettings: () => apiRequest<ExternalApiSettings>("/api/external-api/settings"),
  setExternalApiEnabled: (enabled: boolean) =>
    apiRequest<{ enabled: boolean }>("/api/external-api/settings", { method: "PUT", body: { enabled } }),
  createApiKey: (body: {
    name: string;
    ratePerMin?: number;
    dailyLimit?: number;
    expiresInDays?: number | string | null;
    scopes?: string[];
  }) =>
    apiRequest<{ key: string; meta: { id: string; name: string; keyPrefix: string; ratePerMin: number; dailyLimit: number } }>(
      "/api/external-api/keys",
      { method: "POST", body },
    ),
  revokeApiKey: (id: string) => apiRequest<void>(`/api/external-api/keys/${id}`, { method: "DELETE" }),
  rotateApiKey: (id: string) =>
    apiRequest<{
      key: string;
      meta: {
        id: string;
        name: string;
        keyPrefix: string;
        ratePerMin: number;
        dailyLimit: number;
        expiresAt: string | null;
        scopes: string[];
      };
      revokedKeyId: string;
    }>(`/api/external-api/keys/${id}/rotate`, { method: "POST", body: {} }),

  // 提示词库
  listLibrary: (
    params: {
      q?: string;
      category?: string;
      source?: string;
      tag?: string;
      favorite?: boolean | string;
      sort?: string;
      limit?: number;
      offset?: number;
    } = {},
  ) => {
    const sp = new URLSearchParams();
    if (params.q) sp.set("q", params.q);
    if (params.category && params.category !== "all") sp.set("category", params.category);
    if (params.source && params.source !== "all") sp.set("source", params.source);
    if (params.tag) sp.set("tag", params.tag);
    if (params.favorite !== undefined && params.favorite !== false && params.favorite !== "0")
      sp.set("favorite", String(params.favorite === true ? "1" : params.favorite));
    if (params.sort) sp.set("sort", params.sort);
    if (params.limit) sp.set("limit", String(params.limit));
    if (params.offset) sp.set("offset", String(params.offset));
    const qs = sp.toString();
    return apiRequest<{
      items: Array<{
        id: string;
        title: string;
        summary: string;
        category: string;
        tags: string[];
        lang: string;
        source: string;
        sourceUrl: string | null;
        sourceSite: string | null;
        sourceDomain: string | null;
        sourceTitle: string;
        qualityScore: number;
        isFavorite: boolean;
        usedCount: number;
        charCount: number;
        createdAt: string;
        updatedAt: string;
      }>;
      total: number;
      limit: number;
      offset: number;
      categories: string[];
      stats: { total: number; bySource: Record<string, number>; byCategory: Array<{ category: string; count: number }>; favorites: number };
      searchEngine?: "fts" | "like" | "none";
    }>(`/api/library${qs ? `?${qs}` : ""}`);
  },
  getLibraryMeta: () =>
    apiRequest<{ categories: Array<{ id: string; label: string }>; limits: Record<string, number>; sourceLabels: Record<string, string> }>(
      "/api/library/meta",
    ),
  getLibraryItem: (id: string) => apiRequest<{ item: import("../../shared/library").LibraryItem }>(`/api/library/${id}`),
  createLibraryItem: (body: Record<string, unknown>) =>
    apiRequest<{ item: import("../../shared/library").LibraryItem; created: boolean; duplicate: boolean }>("/api/library", {
      method: "POST",
      body,
    }),
  updateLibraryItem: (id: string, body: Record<string, unknown>) =>
    apiRequest<{ item: import("../../shared/library").LibraryItem }>(`/api/library/${id}`, { method: "PUT", body }),
  deleteLibraryItem: (id: string) => apiRequest<void>(`/api/library/${id}`, { method: "DELETE" }),
  markLibraryUsed: (id: string) => apiRequest<{ ok: boolean }>(`/api/library/${id}/use`, { method: "POST", body: {} }),
  importLibrary: (body: { payload?: unknown; text?: string; format?: "md" | "txt" | "json" }) =>
    apiRequest<{ added: number; duplicates: number; skipped: number; errors: string[] }>("/api/library/import", { method: "POST", body }),
  exportLibrary: (ids?: string[], download = true) => {
    const sp = new URLSearchParams();
    if (ids && ids.length > 0) sp.set("ids", ids.join(","));
    if (download) sp.set("download", "1");
    return apiRequest<{ exportedAt: string; count: number; items: unknown[] }>(`/api/library/export?${sp.toString()}`);
  },
  seedBuiltinLibrary: (includeCorpus = false) =>
    apiRequest<{ added: number; total: number }>("/api/library/seed-builtin", { method: "POST", body: { includeCorpus } }),
  clearCrawledLibrary: () => apiRequest<{ deleted: number }>("/api/library/crawled", { method: "DELETE" }),
  listLibraryTags: (limit = 200) => apiRequest<{ tags: Array<{ tag: string; count: number }> }>(`/api/library/tags?limit=${limit}`),
  renameLibraryTag: (from: string, to: string) =>
    apiRequest<{ affected: number }>("/api/library/tags/rename", { method: "POST", body: { from, to } }),
  batchFavoriteLibrary: (ids: string[], favorite: boolean) =>
    apiRequest<{ count: number }>("/api/library/batch/favorite", { method: "POST", body: { ids, favorite } }),
  batchDeleteLibrary: (ids: string[]) => apiRequest<{ deleted: number }>("/api/library/batch/delete", { method: "POST", body: { ids } }),
  deleteLibraryByFilter: (body: { source?: string; category?: string }) =>
    apiRequest<{ deleted: number }>("/api/library/batch/delete-by-filter", { method: "POST", body }),
  getLibraryDuplicates: () =>
    apiRequest<{
      groups: Array<{
        keptId: string;
        keptTitle: string;
        duplicates: Array<{ id: string; title: string; source: string; createdAt: string }>;
      }>;
      duplicateCount: number;
    }>("/api/library/duplicates"),
  purgeLibraryDuplicates: () => apiRequest<{ deleted: number }>("/api/library/duplicates/purge", { method: "POST", body: {} }),

  // 抓取来源
  listCrawlSources: () => apiRequest<{ sources: import("../../shared/library").CrawlSource[]; maxSources: number }>("/api/crawl/sources"),
  createCrawlSource: (body: Record<string, unknown>) =>
    apiRequest<{ source: import("../../shared/library").CrawlSource }>("/api/crawl/sources", { method: "POST", body }),
  updateCrawlSource: (id: string, body: Record<string, unknown>) =>
    apiRequest<{ source: import("../../shared/library").CrawlSource }>(`/api/crawl/sources/${id}`, { method: "PUT", body }),
  deleteCrawlSource: (id: string) => apiRequest<void>(`/api/crawl/sources/${id}`, { method: "DELETE" }),
  resetCrawlSources: (id?: string) => apiRequest<{ ok: boolean }>("/api/crawl/sources/reset", { method: "POST", body: id ? { id } : {} }),
  listCrawlRuns: (limit = 20) => apiRequest<{ runs: import("../../shared/library").CrawlRun[] }>(`/api/crawl/runs?limit=${limit}`),

  // Skill 制作
  previewSkill: (body: { itemIds?: string[]; filters?: Record<string, unknown> }) =>
    apiRequest<{
      items: Array<{ id: string; title: string; category: string; tags: string[]; summary: string; qualityScore: number; source: string }>;
      total: number;
    }>("/api/skills/preview", { method: "POST", body }),
  listSkills: () => apiRequest<{ skills: Array<SkillPackage & { hasFiles: boolean }> }>("/api/skills"),
  createSkill: (body: Record<string, unknown>) =>
    apiRequest<{ skill: SkillPackage & { files?: Array<{ path: string; size: number }> }; persistedFiles: boolean }>("/api/skills", {
      method: "POST",
      body,
    }),
  getSkill: (id: string) => apiRequest<{ skill: SkillPackage & { files?: Array<{ path: string; size: number }> } }>(`/api/skills/${id}`),
  deleteSkill: (id: string) => apiRequest<void>(`/api/skills/${id}`, { method: "DELETE" }),
  rebuildSkill: (id: string) =>
    apiRequest<{ skill: SkillPackage & { files?: Array<{ path: string; size: number }> } }>(`/api/skills/${id}/rebuild`, {
      method: "POST",
      body: {},
    }),
  getSkillFile: (id: string, filePath: string) =>
    apiRequest<{ path: string; content: string }>(`/api/skills/${id}/file?path=${encodeURIComponent(filePath)}`),
  skillDownloadUrl: (id: string) => `/api/skills/${id}/download`,

  // 备份 / 恢复 / 诊断 / 外观体验
  getDiagnostics: () => apiRequest<Record<string, any>>("/api/diagnostics"),
  getSnapshots: () => apiRequest<{ snapshots: Array<{ file: string; size: number; createdAt: string }> }>("/api/diagnostics/snapshots"),
  createSnapshot: () =>
    apiRequest<{
      snapshot: { file: string; size: number; createdAt: string };
      snapshots: Array<{ file: string; size: number; createdAt: string }>;
    }>("/api/diagnostics/snapshot", { method: "POST", body: {} }),
  getRecentLogs: (lines = 300) =>
    apiRequest<{ lines: string[]; truncated: boolean; files: string[] }>(`/api/diagnostics/logs?lines=${lines}`),
  restoreBackup: (backup: unknown, importSessionsAsLibrary = false) =>
    apiRequest<{
      sessionsImported: number;
      versionsImported: number;
      library: { added: number; duplicates: number; skipped: number; errors: string[] };
      crawlSources: { added: number; skipped: number };
      settings: { llmConfigs: number; searchConfigs: number };
    }>("/api/backup/restore", { method: "POST", body: { backup, importSessionsAsLibrary } }),
  backupExportUrl: () => "/api/backup/export?download=1",
};

export type { Scope };
