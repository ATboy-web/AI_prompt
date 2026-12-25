/** 模型配置（F12 / F16-A）与搜索配置（F15 搜索设置）的 CRUD 与加密存储 */
import { AppError } from "../../shared/errors";
import { LIMITS } from "../../shared/constants";
import type { LlmConfig, ProviderPreset, SearchConfig, SearchPreset } from "../../shared/types";
import type { AppContext } from "../context";
import { PROVIDER_PRESETS, SEARCH_PRESETS, DEFAULT_SEARCH_BASE_URLS } from "../config/presets";
import { nowIso, parseJson, uuid } from "../storage/db";
import { maskKey } from "../storage/secretStore";
import type { LlmConfigInternal } from "../llm/types";
import { getPricing } from "../usage/usage";

// ---------------- 校验辅助 ----------------

export function validateBaseUrl(raw: string, opts: { allowLocalHttp?: boolean } = {}): { ok: boolean; message?: string } {
  const v = (raw ?? "").trim();
  if (!v) return { ok: false, message: "Base URL 不能为空" };
  if (v.length > 300) return { ok: false, message: "Base URL 过长" };
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return { ok: false, message: "Base URL 格式不正确，需以 http:// 或 https:// 开头" };
  }
  if (u.username || u.password) return { ok: false, message: "Base URL 中不允许包含用户名或密码" };
  if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: false, message: "Base URL 必须以 http:// 或 https:// 开头" };
  const host = u.hostname.toLowerCase();
  const local = host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  if (u.protocol === "http:" && !local && !opts.allowLocalHttp) {
    return { ok: false, message: "仅允许 https:// 地址，或本机 http://localhost / http://127.0.0.1" };
  }
  if (host === "169.254.169.254") return { ok: false, message: "不允许访问云元数据地址" };
  return { ok: true };
}

// ---------------- 模型配置 ----------------

function sanitizeExtraHeaders(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== "object") return out;
  const blocked = new Set(["cookie", "host", "content-length", "connection", "transfer-encoding"]);
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = String(k).trim();
    if (!key || blocked.has(key.toLowerCase())) continue;
    if (key.length > 80) continue;
    out[key] = String(v ?? "").slice(0, 500);
  }
  return out;
}

export function listLlmConfigs(ctx: AppContext): { configs: LlmConfig[]; maxConfigs: number; presets: ProviderPreset[] } {
  const rows = ctx.db.all<any>("SELECT * FROM llm_configs ORDER BY created_at ASC");
  const configs: LlmConfig[] = rows.map(
    (row) =>
      ({
        id: row.id,
        name: row.name,
        providerType: row.provider_type === "anthropic" ? "anthropic" : "openai_compat",
        baseUrl: row.base_url,
        model: row.model,
        hasKey: !!row.api_key_enc,
        apiKeyMasked: row.api_key_enc ? maskKey(ctx.secrets.decrypt(row.api_key_enc)) : "",
        temperature: row.temperature,
        maxTokens: row.max_tokens,
        disableThinking: !!row.disable_thinking,
        extraHeaders: parseJson(row.extra_headers_json, {}),
        capabilities: parseJson(row.capabilities_json, {}),
        isDefault: !!row.is_default,
        pricing: getPricing(ctx.db, row.id),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }) as LlmConfig,
  );
  return { configs, maxConfigs: LIMITS.maxLlmConfigs, presets: PROVIDER_PRESETS };
}

export function getLlmConfigInternal(ctx: AppContext, id: string): LlmConfigInternal | null {
  const row = ctx.db.get<any>("SELECT * FROM llm_configs WHERE id = ?", id);
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    providerType: row.provider_type === "anthropic" ? "anthropic" : "openai_compat",
    baseUrl: row.base_url,
    model: row.model,
    apiKey: ctx.secrets.decrypt(row.api_key_enc),
    temperature: row.temperature,
    maxTokens: row.max_tokens,
    disableThinking: !!row.disable_thinking,
    extraHeaders: parseJson(row.extra_headers_json, {}),
    capabilities: parseJson(row.capabilities_json, {}),
    isDefault: !!row.is_default,
  };
}

export function getDefaultLlmConfigInternal(ctx: AppContext): LlmConfigInternal | null {
  const row =
    ctx.db.get<any>("SELECT * FROM llm_configs WHERE is_default = 1 LIMIT 1") ??
    ctx.db.get<any>("SELECT * FROM llm_configs ORDER BY created_at ASC LIMIT 1");
  if (!row) return null;
  return getLlmConfigInternal(ctx, row.id);
}

export const MOCK_MODEL_CONFIG: LlmConfigInternal = {
  id: "mock",
  name: "Mock（离线演示）",
  providerType: "mock",
  baseUrl: "mock://local",
  model: "mock-8module",
  apiKey: null,
  temperature: 0.7,
  maxTokens: 4096,
  disableThinking: true,
  extraHeaders: {},
  capabilities: {},
  isDefault: true,
};

/** 内置离线引擎（无需任何 API Key）：始终可用、不发起网络请求，生成 8 模块固定结构提示词 */
export const BUILTIN_OFFLINE_MODEL: LlmConfigInternal = {
  id: "builtin-offline",
  name: "内置离线引擎（无需配置，可直接使用）",
  providerType: "mock",
  baseUrl: "builtin://offline",
  model: "builtin-8module",
  apiKey: null,
  temperature: 0.7,
  maxTokens: 4096,
  disableThinking: true,
  extraHeaders: {},
  capabilities: {},
  isDefault: false,
};

export function isBuiltinOfflineId(id: string | null | undefined): boolean {
  return id === BUILTIN_OFFLINE_MODEL.id;
}

/**
 * 解析可用的模型配置（核心：离线优先）：
 * - 显式指定内置离线引擎 → 返回内置离线引擎
 * - 会话/默认配置了模型 → 使用它（MOCK_LLM=1 时走模拟）
 * - 未配置任何模型 → 返回内置离线引擎，保证离线用户无 API Key 也能完成全流程
 */
export function resolveModelConfig(ctx: AppContext, modelConfigId: string | null | undefined): LlmConfigInternal | null {
  if (modelConfigId === BUILTIN_OFFLINE_MODEL.id) {
    return ctx.config.mockLlm ? MOCK_MODEL_CONFIG : { ...BUILTIN_OFFLINE_MODEL };
  }
  const cfg = getConfigForSession(ctx, modelConfigId);
  if (cfg) return ctx.config.mockLlm ? { ...cfg, providerType: "mock" } : cfg;
  // 未配置任何模型 → 内置离线引擎（无需 API Key）
  if (ctx.config.mockLlm) return MOCK_MODEL_CONFIG;
  return { ...BUILTIN_OFFLINE_MODEL };
}

/** 判断配置是否使用内置离线引擎（联网/调用统计里需要知道不是真实供应商） */
export function isBuiltinOfflineConfig(cfg: LlmConfigInternal | null | undefined): boolean {
  return !!cfg && (cfg.id === BUILTIN_OFFLINE_MODEL.id || cfg.model === BUILTIN_OFFLINE_MODEL.model);
}

/** 可安全写入外键列（prompt_versions / prompt_runs.model_config_id）的配置 id；内置引擎与 mock 写 null */
export function persistableModelConfigId(cfg: LlmConfigInternal | null | undefined): string | null {
  if (!cfg) return null;
  if (cfg.id === "mock" || cfg.id === BUILTIN_OFFLINE_MODEL.id) return null;
  return cfg.id;
}

export function isConfigUsable(ctx: AppContext, cfg: LlmConfigInternal | null): boolean {
  if (!cfg) return false;
  if (cfg.providerType === "mock" || ctx.config.mockLlm || isBuiltinOfflineConfig(cfg)) return true;
  if (cfg.apiKey) return true;
  try {
    const host = new URL(cfg.baseUrl).hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

export function getConfigForSession(ctx: AppContext, modelConfigId: string | null | undefined): LlmConfigInternal | null {
  if (modelConfigId) {
    const cfg = getLlmConfigInternal(ctx, modelConfigId);
    if (cfg) return cfg;
  }
  return getDefaultLlmConfigInternal(ctx);
}

export function rowToModelConfigPublic(ctx: AppContext, id: string): LlmConfig | null {
  const list = listLlmConfigs(ctx);
  return list.configs.find((c) => c.id === id) ?? null;
}

export interface LlmConfigInput {
  name?: string;
  providerType?: string;
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  clearApiKey?: boolean;
  temperature?: number;
  maxTokens?: number;
  disableThinking?: boolean;
  extraHeaders?: Record<string, string>;
}

export function createLlmConfig(ctx: AppContext, input: LlmConfigInput): LlmConfig {
  const name = String(input.name ?? "").trim();
  if (name.length < 1 || name.length > LIMITS.configNameMax)
    throw new AppError("VALIDATION_FAILED", `显示名称需为 1–${LIMITS.configNameMax} 个字符`);
  const providerType = input.providerType === "anthropic" ? "anthropic" : "openai_compat";
  const baseUrl = String(input.baseUrl ?? "").trim();
  const urlCheck = validateBaseUrl(baseUrl);
  if (!urlCheck.ok) throw new AppError("VALIDATION_FAILED", urlCheck.message!);
  const model = String(input.model ?? "").trim();
  if (model.length < 1 || model.length > 100) throw new AppError("VALIDATION_FAILED", "模型名称不能为空且不超过 100 字");
  const apiKey = String(input.apiKey ?? "").trim();
  const host = safeHost(baseUrl);
  const isLocal = host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  if (!apiKey && !isLocal) throw new AppError("VALIDATION_FAILED", "请填写 API Key（本机 Ollama 等本地服务可不填）");
  if (apiKey.length > 300) throw new AppError("VALIDATION_FAILED", "API Key 过长");
  const temperature = validateNumberRange(input.temperature, 0, 1.5, 0.7, "temperature 需在 0–1.5 之间");
  const maxTokens = Math.round(validateNumberRange(input.maxTokens, 512, 8192, 4096, "max_tokens 需在 512–8192 之间"));
  const count = Number(ctx.db.get<{ c: number }>("SELECT COUNT(*) AS c FROM llm_configs")?.c ?? 0);
  if (count >= LIMITS.maxLlmConfigs) throw new AppError("LIMIT_REACHED", `最多保存 ${LIMITS.maxLlmConfigs} 套模型配置`);
  const id = `cfg_${uuid().slice(0, 8)}`;
  const now = nowIso();
  const isFirst = count === 0;
  const enc = ctx.secrets.encrypt(apiKey || null);
  ctx.db.transaction(() => {
    ctx.db.run(
      `INSERT INTO llm_configs (id, name, provider_type, base_url, model, api_key_enc, temperature, max_tokens, disable_thinking, extra_headers_json, capabilities_json, is_default, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id,
      name,
      providerType,
      baseUrl,
      model,
      enc,
      temperature,
      maxTokens,
      input.disableThinking === false ? 0 : 1,
      JSON.stringify(sanitizeExtraHeaders(input.extraHeaders)),
      "{}",
      isFirst ? 1 : 0,
      now,
      now,
    );
  });
  return listLlmConfigs(ctx).configs.find((c) => c.id === id)!;
}

export function updateLlmConfig(ctx: AppContext, id: string, input: LlmConfigInput): LlmConfig {
  const row = ctx.db.get<any>("SELECT * FROM llm_configs WHERE id = ?", id);
  if (!row) throw new AppError("NOT_FOUND", "模型配置不存在");
  const name = input.name !== undefined ? String(input.name).trim() : row.name;
  if (name.length < 1 || name.length > LIMITS.configNameMax)
    throw new AppError("VALIDATION_FAILED", `显示名称需为 1–${LIMITS.configNameMax} 个字符`);
  const providerType =
    input.providerType !== undefined ? (input.providerType === "anthropic" ? "anthropic" : "openai_compat") : row.provider_type;
  const baseUrl = input.baseUrl !== undefined ? String(input.baseUrl).trim() : row.base_url;
  const urlCheck = validateBaseUrl(baseUrl);
  if (!urlCheck.ok) throw new AppError("VALIDATION_FAILED", urlCheck.message!);
  const model = input.model !== undefined ? String(input.model).trim() : row.model;
  if (!model || model.length > 100) throw new AppError("VALIDATION_FAILED", "模型名称不能为空且不超过 100 字");
  let enc: Uint8Array | null | undefined = undefined;
  if (input.clearApiKey) {
    enc = null;
  } else if (typeof input.apiKey === "string" && input.apiKey.trim() !== "") {
    if (input.apiKey.length > 300) throw new AppError("VALIDATION_FAILED", "API Key 过长");
    enc = ctx.secrets.encrypt(input.apiKey.trim());
  }
  // 未提供新 Key 且原先无 Key 且非本地：要求必填
  const host = safeHost(baseUrl);
  const isLocal = host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  if ((enc === null || (enc === undefined && !row.api_key_enc)) && !isLocal) {
    throw new AppError("VALIDATION_FAILED", "请填写 API Key（本机 Ollama 等本地服务可不填）");
  }
  const temperature =
    input.temperature !== undefined
      ? validateNumberRange(input.temperature, 0, 1.5, row.temperature, "temperature 需在 0–1.5 之间")
      : row.temperature;
  const maxTokens =
    input.maxTokens !== undefined
      ? Math.round(validateNumberRange(input.maxTokens, 512, 8192, row.max_tokens, "max_tokens 需在 512–8192 之间"))
      : row.max_tokens;
  const disableThinking = input.disableThinking !== undefined ? (input.disableThinking ? 1 : 0) : row.disable_thinking;
  const extraHeaders = input.extraHeaders !== undefined ? JSON.stringify(sanitizeExtraHeaders(input.extraHeaders)) : row.extra_headers_json;
  const now = nowIso();
  if (enc !== undefined) {
    ctx.db.run(
      "UPDATE llm_configs SET name=?, provider_type=?, base_url=?, model=?, api_key_enc=?, temperature=?, max_tokens=?, disable_thinking=?, extra_headers_json=?, updated_at=? WHERE id=?",
      name,
      providerType,
      baseUrl,
      model,
      enc,
      temperature,
      maxTokens,
      disableThinking,
      extraHeaders,
      now,
      id,
    );
  } else {
    ctx.db.run(
      "UPDATE llm_configs SET name=?, provider_type=?, base_url=?, model=?, temperature=?, max_tokens=?, disable_thinking=?, extra_headers_json=?, updated_at=? WHERE id=?",
      name,
      providerType,
      baseUrl,
      model,
      temperature,
      maxTokens,
      disableThinking,
      extraHeaders,
      now,
      id,
    );
  }
  return listLlmConfigs(ctx).configs.find((c) => c.id === id)!;
}

export function deleteLlmConfig(ctx: AppContext, id: string): void {
  const row = ctx.db.get<any>("SELECT * FROM llm_configs WHERE id = ?", id);
  if (!row) throw new AppError("NOT_FOUND", "模型配置不存在");
  const wasDefault = !!row.is_default;
  ctx.db.transaction(() => {
    ctx.db.run("DELETE FROM llm_configs WHERE id = ?", id);
    if (wasDefault) {
      const next = ctx.db.get<any>("SELECT id FROM llm_configs ORDER BY created_at ASC LIMIT 1");
      if (next) ctx.db.run("UPDATE llm_configs SET is_default = 1 WHERE id = ?", next.id);
    }
  });
}

export function setDefaultLlmConfig(ctx: AppContext, id: string): LlmConfig {
  const row = ctx.db.get<any>("SELECT * FROM llm_configs WHERE id = ?", id);
  if (!row) throw new AppError("NOT_FOUND", "模型配置不存在");
  ctx.db.transaction(() => {
    ctx.db.run("UPDATE llm_configs SET is_default = 0 WHERE is_default = 1");
    ctx.db.run("UPDATE llm_configs SET is_default = 1, updated_at = ? WHERE id = ?", nowIso(), id);
  });
  return listLlmConfigs(ctx).configs.find((c) => c.id === id)!;
}

export function updateCapabilities(ctx: AppContext, id: string, patch: Record<string, unknown>): void {
  const row = ctx.db.get<any>("SELECT capabilities_json FROM llm_configs WHERE id = ?", id);
  if (!row) return;
  const current = parseJson<Record<string, unknown>>(row.capabilities_json, {});
  ctx.db.run(
    "UPDATE llm_configs SET capabilities_json = ?, updated_at = ? WHERE id = ?",
    JSON.stringify({ ...current, ...patch }),
    nowIso(),
    id,
  );
}

function safeHost(baseUrl: string): string {
  try {
    return new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function validateNumberRange(v: unknown, min: number, max: number, def: number, message: string): number {
  if (v === undefined || v === null || v === "") return def;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new AppError("VALIDATION_FAILED", message);
  return n;
}

function clampNumber(v: unknown, min: number, max: number, def: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

// ---------------- 搜索配置 ----------------

export function listSearchConfigs(ctx: AppContext): {
  configs: SearchConfig[];
  maxConfigs: number;
  presets: SearchPreset[];
  usageThisMonth: { calls: number; credits: number | null; limit: number };
} {
  const rows = ctx.db.all<any>("SELECT * FROM search_configs ORDER BY created_at ASC");
  const configs: SearchConfig[] = rows.map((row) => ({
    id: row.id,
    name: row.name,
    provider: row.provider,
    baseUrl: row.base_url,
    hasKey: !!row.api_key_enc,
    apiKeyMasked: maskKey(ctx.secrets.decrypt(row.api_key_enc)),
    maxResults: row.max_results,
    maxContextSources: row.max_context_sources,
    depth: row.depth === "advanced" ? "advanced" : "basic",
    timeoutMs: row.timeout_ms,
    monthlyLimit: row.monthly_limit,
    extra: parseJson(row.extra_json, {}),
    isActive: !!row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
  const active = rows.find((r) => r.is_active);
  const month = localMonth();
  let usage = { calls: 0, credits: null as number | null, limit: active?.monthly_limit ?? 300 };
  if (active) {
    const counter = ctx.db.get<any>(
      "SELECT calls, credits_sum FROM search_usage_counter WHERE config_id = ? AND month = ?",
      active.id,
      month,
    );
    usage = { calls: counter?.calls ?? 0, credits: counter?.credits_sum ?? null, limit: active.monthly_limit };
  }
  return { configs, maxConfigs: LIMITS.maxSearchConfigs, presets: SEARCH_PRESETS, usageThisMonth: usage };
}

function localMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export function getSearchConfigInternal(
  ctx: AppContext,
  id: string,
): {
  id: string;
  name: string;
  provider: string;
  baseUrl: string | null;
  apiKey: string | null;
  maxResults: number;
  maxContextSources: number;
  depth: "basic" | "advanced";
  timeoutMs: number;
  monthlyLimit: number;
  extra: Record<string, unknown>;
  isActive: boolean;
} | null {
  const row = ctx.db.get<any>("SELECT * FROM search_configs WHERE id = ?", id);
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    provider: row.provider,
    baseUrl: row.base_url,
    apiKey: ctx.secrets.decrypt(row.api_key_enc),
    maxResults: row.max_results,
    maxContextSources: row.max_context_sources,
    depth: row.depth === "advanced" ? "advanced" : "basic",
    timeoutMs: row.timeout_ms,
    monthlyLimit: row.monthly_limit,
    extra: parseJson(row.extra_json, {}),
    isActive: !!row.is_active,
  };
}

export function getActiveSearchConfig(ctx: AppContext) {
  const row = ctx.db.get<any>("SELECT id FROM search_configs WHERE is_active = 1 LIMIT 1");
  if (!row) return null;
  return getSearchConfigInternal(ctx, row.id);
}

export interface SearchConfigInput {
  name?: string;
  provider?: string;
  baseUrl?: string | null;
  apiKey?: string;
  clearApiKey?: boolean;
  maxResults?: number;
  maxContextSources?: number;
  depth?: string;
  timeoutMs?: number;
  monthlyLimit?: number;
  extra?: Record<string, unknown>;
}

const SEARCH_PROVIDERS = ["tavily", "brave", "serpapi", "searxng", "custom"];

export function createSearchConfig(ctx: AppContext, input: SearchConfigInput): SearchConfig {
  const name = String(input.name ?? "").trim();
  if (name.length < 1 || name.length > LIMITS.configNameMax)
    throw new AppError("VALIDATION_FAILED", `显示名称需为 1–${LIMITS.configNameMax} 个字符`);
  const provider = String(input.provider ?? "");
  if (!SEARCH_PROVIDERS.includes(provider)) throw new AppError("VALIDATION_FAILED", "不支持的搜索供应商");
  const needsBase = provider === "searxng" || provider === "custom";
  const baseUrl = input.baseUrl ? String(input.baseUrl).trim() : null;
  if (needsBase) {
    const check = validateBaseUrl(baseUrl ?? "");
    if (!check.ok) throw new AppError("VALIDATION_FAILED", `Base URL：${check.message}`);
  } else if (baseUrl) {
    const check = validateBaseUrl(baseUrl);
    if (!check.ok) throw new AppError("VALIDATION_FAILED", `Base URL：${check.message}`);
  }
  const apiKey = String(input.apiKey ?? "").trim();
  const needsKey = provider === "tavily" || provider === "brave" || provider === "serpapi";
  if (needsKey && !apiKey) throw new AppError("VALIDATION_FAILED", `${provider} 需要填写 API Key`);
  if (apiKey.length > 300) throw new AppError("VALIDATION_FAILED", "API Key 过长");
  const count = Number(ctx.db.get<{ c: number }>("SELECT COUNT(*) AS c FROM search_configs")?.c ?? 0);
  if (count >= LIMITS.maxSearchConfigs) throw new AppError("LIMIT_REACHED", `最多保存 ${LIMITS.maxSearchConfigs} 套搜索配置`);
  const id = `scfg_${uuid().slice(0, 8)}`;
  const now = nowIso();
  ctx.db.transaction(() => {
    ctx.db.run(
      `INSERT INTO search_configs (id, name, provider, base_url, api_key_enc, max_results, max_context_sources, depth, timeout_ms, monthly_limit, extra_json, is_active, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id,
      name,
      provider,
      baseUrl || null,
      ctx.secrets.encrypt(apiKey || null),
      Math.round(clampNumber(input.maxResults, 1, 8, 5)),
      Math.round(clampNumber(input.maxContextSources, 1, 6, 6)),
      input.depth === "advanced" ? "advanced" : "basic",
      Math.round(clampNumber(input.timeoutMs, 5000, 20000, 8000)),
      Math.round(clampNumber(input.monthlyLimit, 1, 5000, 300)),
      JSON.stringify(input.extra && typeof input.extra === "object" ? input.extra : {}),
      count === 0 ? 1 : 0,
      now,
      now,
    );
  });
  return listSearchConfigs(ctx).configs.find((c) => c.id === id)!;
}

export function updateSearchConfig(ctx: AppContext, id: string, input: SearchConfigInput): SearchConfig {
  const row = ctx.db.get<any>("SELECT * FROM search_configs WHERE id = ?", id);
  if (!row) throw new AppError("NOT_FOUND", "搜索配置不存在");
  const name = input.name !== undefined ? String(input.name).trim() : row.name;
  if (name.length < 1 || name.length > LIMITS.configNameMax)
    throw new AppError("VALIDATION_FAILED", `显示名称需为 1–${LIMITS.configNameMax} 个字符`);
  const provider = input.provider !== undefined ? String(input.provider) : row.provider;
  if (!SEARCH_PROVIDERS.includes(provider)) throw new AppError("VALIDATION_FAILED", "不支持的搜索供应商");
  const needsBase = provider === "searxng" || provider === "custom";
  const baseUrl = input.baseUrl !== undefined ? (input.baseUrl ? String(input.baseUrl).trim() : null) : row.base_url;
  if (needsBase || baseUrl) {
    const check = validateBaseUrl(baseUrl ?? "");
    if (!check.ok) throw new AppError("VALIDATION_FAILED", `Base URL：${check.message}`);
  }
  let enc: Uint8Array | null | undefined = undefined;
  if (input.clearApiKey) enc = null;
  else if (typeof input.apiKey === "string" && input.apiKey.trim() !== "") enc = ctx.secrets.encrypt(input.apiKey.trim());
  const willHaveKey = enc === null ? false : enc !== undefined ? true : !!row.api_key_enc;
  const needsKey = provider === "tavily" || provider === "brave" || provider === "serpapi";
  if (needsKey && !willHaveKey) throw new AppError("VALIDATION_FAILED", `${provider} 需要填写 API Key`);
  const fields = {
    name,
    provider,
    base_url: baseUrl || null,
    max_results: input.maxResults !== undefined ? Math.round(clampNumber(input.maxResults, 1, 8, row.max_results)) : row.max_results,
    max_context_sources:
      input.maxContextSources !== undefined
        ? Math.round(clampNumber(input.maxContextSources, 1, 6, row.max_context_sources))
        : row.max_context_sources,
    depth: input.depth !== undefined ? (input.depth === "advanced" ? "advanced" : "basic") : row.depth,
    timeout_ms: input.timeoutMs !== undefined ? Math.round(clampNumber(input.timeoutMs, 5000, 20000, row.timeout_ms)) : row.timeout_ms,
    monthly_limit:
      input.monthlyLimit !== undefined ? Math.round(clampNumber(input.monthlyLimit, 1, 5000, row.monthly_limit)) : row.monthly_limit,
    extra_json:
      input.extra !== undefined ? JSON.stringify(input.extra && typeof input.extra === "object" ? input.extra : {}) : row.extra_json,
    updated_at: nowIso(),
  };
  if (enc !== undefined) {
    ctx.db.run(
      "UPDATE search_configs SET name=?, provider=?, base_url=?, api_key_enc=?, max_results=?, max_context_sources=?, depth=?, timeout_ms=?, monthly_limit=?, extra_json=?, updated_at=? WHERE id=?",
      fields.name,
      fields.provider,
      fields.base_url,
      enc,
      fields.max_results,
      fields.max_context_sources,
      fields.depth,
      fields.timeout_ms,
      fields.monthly_limit,
      fields.extra_json,
      fields.updated_at,
      id,
    );
  } else {
    ctx.db.run(
      "UPDATE search_configs SET name=?, provider=?, base_url=?, max_results=?, max_context_sources=?, depth=?, timeout_ms=?, monthly_limit=?, extra_json=?, updated_at=? WHERE id=?",
      fields.name,
      fields.provider,
      fields.base_url,
      fields.max_results,
      fields.max_context_sources,
      fields.depth,
      fields.timeout_ms,
      fields.monthly_limit,
      fields.extra_json,
      fields.updated_at,
      id,
    );
  }
  return listSearchConfigs(ctx).configs.find((c) => c.id === id)!;
}

export function deleteSearchConfig(ctx: AppContext, id: string): void {
  const row = ctx.db.get<any>("SELECT * FROM search_configs WHERE id = ?", id);
  if (!row) throw new AppError("NOT_FOUND", "搜索配置不存在");
  ctx.db.run("DELETE FROM search_configs WHERE id = ?", id);
}

export function activateSearchConfig(ctx: AppContext, id: string): SearchConfig {
  const row = ctx.db.get<any>("SELECT * FROM search_configs WHERE id = ?", id);
  if (!row) throw new AppError("NOT_FOUND", "搜索配置不存在");
  ctx.db.transaction(() => {
    ctx.db.run("UPDATE search_configs SET is_active = 0 WHERE is_active = 1");
    ctx.db.run("UPDATE search_configs SET is_active = 1, updated_at = ? WHERE id = ?", nowIso(), id);
  });
  return listSearchConfigs(ctx).configs.find((c) => c.id === id)!;
}

export { PROVIDER_PRESETS, SEARCH_PRESETS, DEFAULT_SEARCH_BASE_URLS };
