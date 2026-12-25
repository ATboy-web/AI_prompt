/** 对外 API 服务（F17，V1.1）：Key 管理、开关、限流、审计、同步生成/修改/试跑、OpenAPI 3.1 */
import crypto from "node:crypto";
import { AppError } from "../../shared/errors";
import { LIMITS } from "../../shared/constants";
import type { ExternalApiKey, ExternalApiScope, ExternalApiSettings } from "../../shared/types";
import type { AppContext } from "../context";
import { nowIso, uuid } from "../storage/db";
import { createSession, getSession, getSessionRow, writeMessage, setSessionSearchEnabled, touchSession } from "./sessionService";
import { analyzeSession, submitAnswers, autoSkipAnswers } from "./analysisService";
import { getLatestAnalysisRow } from "./sessionService";
import { beginGenerate, runGenerate, createCollectEmitter } from "./generationService";
import { reviseSession } from "./revisionService";
import { executeRun } from "./testRunService";
import { getBrief } from "./sessionService";
import { getLatestVersion, getVersion } from "./versionService";
import { logApiCall } from "../usage/usage";
import { parseJson } from "../storage/db";
import { getActiveSearchConfig } from "./settingsService";

const SETTING_KEY_ENABLED = "external_api_enabled";

export function isExternalApiEnabled(ctx: AppContext): boolean {
  const row = ctx.db.get<any>("SELECT value_json FROM app_settings WHERE key = ?", SETTING_KEY_ENABLED);
  if (row) return parseJson<any>(row.value_json, false) === true;
  return ctx.config.externalApiDefaultEnabled;
}

export function setExternalApiEnabled(ctx: AppContext, enabled: boolean): void {
  ctx.db.run(
    `INSERT INTO app_settings (key, value_json, updated_at) VALUES (?,?,?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    SETTING_KEY_ENABLED,
    JSON.stringify(!!enabled),
    nowIso(),
  );
}

const ALL_SCOPES: ExternalApiScope[] = ["generate", "revise", "run"];

function parseScopes(raw: unknown): ExternalApiScope[] {
  let arr: unknown = raw;
  if (typeof raw === "string") {
    try {
      arr = JSON.parse(raw);
    } catch {
      arr = ALL_SCOPES;
    }
  }
  if (!Array.isArray(arr)) return [...ALL_SCOPES];
  const out = ALL_SCOPES.filter((s) => arr.includes(s));
  return out.length > 0 ? out : [...ALL_SCOPES];
}

function normalizeScopesInput(raw: unknown): ExternalApiScope[] {
  if (raw === undefined || raw === null) return [...ALL_SCOPES];
  const arr = Array.isArray(raw) ? raw.map(String) : typeof raw === "string" ? raw.split(/[,\s]+/).filter(Boolean) : [];
  if (arr.length === 0) throw new AppError("VALIDATION_FAILED", "scopes 至少包含 generate / revise / run 之一");
  const invalid = arr.filter((s) => !ALL_SCOPES.includes(s as ExternalApiScope));
  if (invalid.length > 0) throw new AppError("VALIDATION_FAILED", `不支持的 scope：${invalid.join("、")}`);
  return ALL_SCOPES.filter((s) => arr.includes(s));
}

function normalizeExpiresInDays(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === "" || raw === 0 || raw === "0" || raw === "never") return null;
  const days = Number(raw);
  if (!Number.isFinite(days) || days < 1 || days > 3650)
    throw new AppError("VALIDATION_FAILED", "有效期天数需在 1–3650 之间（0 或留空表示永不过期）");
  return new Date(Date.now() + Math.round(days) * 24 * 3600 * 1000).toISOString();
}

export function getExternalApiSettings(ctx: AppContext, baseUrl: string): ExternalApiSettings {
  const rows = ctx.db.all<any>("SELECT * FROM api_keys ORDER BY created_at DESC");
  const keys: ExternalApiKey[] = rows.map((r) => ({
    id: r.id,
    name: r.name,
    keyPrefix: r.key_prefix,
    ratePerMin: r.rate_per_min,
    dailyLimit: r.daily_limit,
    expiresAt: r.expires_at ?? null,
    scopes: parseScopes(r.scopes_json),
    createdAt: r.created_at,
    lastUsedAt: r.last_used_at,
    revokedAt: r.revoked_at,
  }));
  return {
    enabled: isExternalApiEnabled(ctx),
    openapiUrl: `${baseUrl.replace(/\/+$/, "")}/v1/openapi.json`,
    keys,
    maxKeys: LIMITS.maxExternalApiKeys,
  };
}

/** 创建 Key：明文仅返回一次，只存 sha256(key + salt) 与 key_prefix（F17-02）；支持过期时间与端点 scope */
export function createApiKey(
  ctx: AppContext,
  input: { name?: string; ratePerMin?: number; dailyLimit?: number; expiresInDays?: number | string | null; scopes?: unknown },
): {
  key: string;
  meta: {
    id: string;
    name: string;
    keyPrefix: string;
    ratePerMin: number;
    dailyLimit: number;
    expiresAt: string | null;
    scopes: ExternalApiScope[];
  };
} {
  const name = String(input.name ?? "").trim();
  if (name.length < 1 || name.length > LIMITS.configNameMax)
    throw new AppError("VALIDATION_FAILED", `用途标签需为 1–${LIMITS.configNameMax} 个字符`);
  const active = ctx.db.all<any>("SELECT id FROM api_keys WHERE revoked_at IS NULL");
  if (active.length >= LIMITS.maxExternalApiKeys)
    throw new AppError("LIMIT_REACHED", `最多创建 ${LIMITS.maxExternalApiKeys} 个有效的对外 API Key`);
  const scopes = normalizeScopesInput(input.scopes);
  const expiresAt = normalizeExpiresInDays(input.expiresInDays);
  const ratePerMin = Math.round(clamp(input.ratePerMin, 1, 600, 30));
  const dailyLimit = Math.round(clamp(input.dailyLimit, 1, 100000, 2000));
  const raw = crypto.randomBytes(24).toString("hex").slice(0, 32);
  const key = `pc_live_${raw}`;
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto
    .createHash("sha256")
    .update(key + salt)
    .digest("hex");
  const id = `key_${uuid().slice(0, 8)}`;
  const prefix = key.slice(0, 10);
  ctx.db.run(
    "INSERT INTO api_keys (id, name, key_hash, key_prefix, salt, rate_per_min, daily_limit, expires_at, scopes_json, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
    id,
    name,
    hash,
    prefix,
    salt,
    ratePerMin,
    dailyLimit,
    expiresAt,
    JSON.stringify(scopes),
    nowIso(),
  );
  return { key, meta: { id, name, keyPrefix: prefix, ratePerMin, dailyLimit, expiresAt, scopes } };
}

/** 校验 Key 是否适用于某端点；返回 null 或 {code,message} */
export function checkKeyScope(keyRow: any, scope: ExternalApiScope): { code: string; message: string } | null {
  const scopes = parseScopes(keyRow?.scopes_json);
  if (scopes.includes(scope)) return null;
  return { code: "API_KEY_SCOPE_FORBIDDEN", message: `当前 API Key 未被授予 ${scope} 端点权限（允许：${scopes.join("、")}）` };
}

export function isKeyExpired(keyRow: any, now = Date.now()): boolean {
  if (!keyRow?.expires_at) return false;
  const t = Date.parse(keyRow.expires_at);
  return Number.isFinite(t) && t <= now;
}

/** 吊销 Key（立即生效） */
export function revokeApiKey(ctx: AppContext, keyId: string): void {
  const row = ctx.db.get<any>("SELECT id FROM api_keys WHERE id = ?", keyId);
  if (!row) throw new AppError("NOT_FOUND", "API Key 不存在");
  ctx.db.run("UPDATE api_keys SET revoked_at = ? WHERE id = ?", nowIso(), keyId);
}

/** 删除 Key（物理删除；等同吊销） */
export function deleteApiKey(ctx: AppContext, keyId: string): void {
  const row = ctx.db.get<any>("SELECT id FROM api_keys WHERE id = ?", keyId);
  if (!row) throw new AppError("NOT_FOUND", "API Key 不存在");
  ctx.db.run("DELETE FROM api_keys WHERE id = ?", keyId);
}

/** 校验 Key（常量时间比较）；返回 key 行或 null */
export function authenticateApiKey(ctx: AppContext, key: string | null | undefined): any | null {
  if (!key) return null;
  const rows = ctx.db.all<any>("SELECT * FROM api_keys WHERE revoked_at IS NULL");
  for (const row of rows) {
    const hash = crypto
      .createHash("sha256")
      .update(key + row.salt)
      .digest("hex");
    const a = Buffer.from(hash, "hex");
    const b = Buffer.from(row.key_hash, "hex");
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) return row;
  }
  return null;
}

/** 限流检查：按分钟 与 日（本地时区），返回剩余或 retryAfterSeconds；不满足返回 null */
export function checkRateLimit(ctx: AppContext, keyRow: any): { ok: true } | { ok: false; retryAfter: number } {
  const now = new Date();
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const minute = `${day}T${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const dayTotal = Number(
    ctx.db.get<{ c: number }>("SELECT COALESCE(SUM(cnt), 0) AS c FROM api_rate_limits WHERE key_id = ? AND day = ?", keyRow.id, day)?.c ??
      0,
  );
  if (dayTotal >= keyRow.daily_limit) {
    const endOfDay = new Date(now);
    endOfDay.setHours(24, 0, 0, 0);
    return { ok: false, retryAfter: Math.max(1, Math.ceil((endOfDay.getTime() - now.getTime()) / 1000)) };
  }
  const minuteRow = ctx.db.get<any>("SELECT cnt FROM api_rate_limits WHERE key_id = ? AND day = ? AND minute = ?", keyRow.id, day, minute);
  if ((minuteRow?.cnt ?? 0) >= keyRow.rate_per_min) {
    return { ok: false, retryAfter: 60 - now.getSeconds() };
  }
  ctx.db.run(
    `INSERT INTO api_rate_limits (key_id, day, minute, cnt) VALUES (?,?,?,1)
     ON CONFLICT(key_id, day, minute) DO UPDATE SET cnt = cnt + 1`,
    keyRow.id,
    day,
    minute,
  );
  return { ok: true };
}

export function logExternalCall(
  ctx: AppContext,
  args: {
    keyId: string | null;
    method: string;
    path: string;
    status: number;
    errorCode?: string | null;
    latencyMs: number;
    sessionId?: string | null;
    requestHash?: string | null;
  },
): void {
  try {
    if (args.keyId && ctx.db.get("SELECT id FROM api_keys WHERE id = ?", args.keyId)) {
      ctx.db.run("UPDATE api_keys SET last_used_at = ? WHERE id = ?", nowIso(), args.keyId);
      ctx.db.run(
        "INSERT INTO external_api_calls (id, key_id, method, path, status, error_code, latency_ms, session_id, request_hash, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
        uuid(),
        args.keyId,
        args.method,
        args.path,
        args.status,
        args.errorCode ?? null,
        args.latencyMs,
        args.sessionId ?? null,
        args.requestHash ?? null,
        nowIso(),
      );
    }
    logApiCall(ctx.db, {
      purpose: "external_api",
      configId: null,
      provider: "external_api",
      model: null,
      sessionId: args.sessionId ?? null,
      latencyMs: args.latencyMs,
      status: args.status < 400 ? "ok" : "error",
      errorCode: args.errorCode ?? null,
      httpStatus: args.status,
    });
  } catch {
    /* ignore */
  }
}

// ---------------- 业务端点（同步 JSON） ----------------

export async function externalGenerate(ctx: AppContext, input: { input: string; search?: boolean; lang?: "zh-CN" | "en" }): Promise<any> {
  const raw = String(input.input ?? "").trim();
  if (!raw || !/[\p{L}\p{N}]/u.test(raw)) throw new AppError("VALIDATION_FAILED", "input 不能为空");
  if (raw.length > LIMITS.rawInputMax) throw new AppError("VALIDATION_FAILED", `input 最多 ${LIMITS.rawInputMax} 字`);
  if (input.search && !getActiveSearchConfig(ctx)) throw new AppError("SEARCH_NOT_CONFIGURED");
  const started = Date.now();
  const session = createSession(ctx, { rawInput: raw, origin: "api" });
  if (input.search) {
    ctx.db.run("UPDATE sessions SET search_enabled = 1 WHERE id = ?", session.id);
  }
  try {
    // 分析：信息不足时自动采用默认值（不追问）
    let res = await analyzeSession(ctx, session.id, {});
    let loop = 0;
    while (res.session.status === "clarifying" && loop < LIMITS.maxClarifyRounds) {
      loop++;
      const questions = res.analysis.questions;
      // autoSkip 必须遵守当前轮次
      const latest = getLatestAnalysisRow(ctx, session.id);
      const qs = parseJson<any[]>(latest?.questions_json, questions);
      const ans = await submitAnswers(ctx, session.id, { round: res.session.clarifyRound, answers: autoSkipAnswers(qs) });
      res = { analysis: ans.analysis, session: ans.session, brief: ans.brief };
      if (ans.decision === "ready") break;
    }
    if (!["ready", "reviewing"].includes(res.session.status)) {
      // 最后一轮仍 asking（不应发生）→ 强制合并并进入 ready
    }
    const brief = getBrief(ctx, session.id);
    if (!brief) throw new AppError("INTERNAL", "未能生成需求简报");
    if (input.lang === "en" || input.lang === "zh-CN") {
      ctx.db.run("UPDATE sessions SET lang = ? WHERE id = ?", input.lang, session.id);
    }
    // 生成（收集 SSE 事件）
    beginGenerate(ctx, session.id, "initial");
    const collector = createCollectEmitter();
    const gen = await runGenerate(ctx, { sessionId: session.id, mode: "initial", emitter: collector });
    // 若服务端仍为英文而请求 lang=en 的情况在 runGenerate 内已按 session.lang 处理
    return {
      sessionId: session.id,
      versionId: gen.version.id,
      versionNo: gen.version.versionNo,
      contentMd: gen.version.contentMd,
      assumptions: brief.assumptions,
      warnings: gen.version.warnings,
      search: gen.searchRun
        ? { runId: gen.searchRun.id, status: gen.searchRun.status, sources: gen.searchRun.sources, warnings: gen.searchRun.warnings }
        : input.search
          ? null
          : undefined,
      usage: { promptTokens: gen.usage.promptTokens, completionTokens: gen.usage.completionTokens, latencyMs: Date.now() - started },
    };
  } catch (e) {
    // 失败时不留下半成品会话的 processing 状态
    const row = ctx.db.get<any>("SELECT status FROM sessions WHERE id = ?", session.id);
    if (row && ["analyzing", "generating", "revising"].includes(row.status)) {
      ctx.db.run("UPDATE sessions SET status = 'draft', prev_stable_status = NULL, updated_at = ? WHERE id = ?", nowIso(), session.id);
    }
    throw e;
  }
}

export async function externalRevise(
  ctx: AppContext,
  sessionId: string,
  input: { action: string; instruction?: string | null; scope?: string; targetLang?: string | null },
): Promise<any> {
  const session = getSessionRow(ctx, sessionId);
  if (session.status !== "reviewing") throw new AppError("SESSION_STATE_CONFLICT", "会话当前状态不可修改");
  const action = String(input.action ?? "");
  const validActions = ["enrich", "strengthen", "simplify", "rephrase", "proofread", "translate", "instruction"];
  if (!validActions.includes(action)) throw new AppError("VALIDATION_FAILED", "不支持的 action");
  const version = getLatestVersion(ctx, sessionId);
  if (!version) throw new AppError("SESSION_STATE_CONFLICT", "会话尚无版本");
  const started = Date.now();
  let res;
  if (action === "instruction") {
    const instruction = String(input.instruction ?? "").trim();
    if (instruction.length < 1 || instruction.length > LIMITS.instructionMax)
      throw new AppError("VALIDATION_FAILED", "instruction 需为 1–200 字");
    res = await reviseSession(ctx, sessionId, { baseVersionId: version.id, type: "instruction", instruction, scope: { mode: "all" } });
  } else {
    let targetLang: string | null = null;
    if (action === "translate") {
      const req = input.targetLang === "en" || input.targetLang === "zh-CN" ? input.targetLang : null;
      targetLang = req && req !== version.lang ? req : version.lang === "en" ? "zh-CN" : "en";
    }
    res = await reviseSession(ctx, sessionId, {
      baseVersionId: version.id,
      type: "quick_action",
      action,
      targetLang,
      scope: { mode: "all" },
    });
  }
  if (res.decision === "clarify" || !res.version) {
    // 对外 API 不提供多轮澄清：无法执行时直接返回 422 LLM_BAD_OUTPUT（§9.3.22）
    try {
      ctx.db.run("DELETE FROM messages WHERE session_id = ? AND type = 'revision_clarify'", sessionId);
      ctx.db.run("UPDATE sessions SET status = 'reviewing', prev_stable_status = NULL WHERE id = ?", sessionId);
    } catch {
      /* ignore */
    }
    throw new AppError(
      "LLM_BAD_OUTPUT",
      res.clarify?.question || "无法执行该修改要求，请调整指令或改用手动编辑",
      { manualEditSuggested: true },
      422,
    );
  }
  return {
    versionId: res.version.id,
    versionNo: res.version.versionNo,
    contentMd: res.version.contentMd,
    changedModules: res.version.changedModules,
    summary: res.version.summary,
    usage: {
      promptTokens: res.version.promptTokens ?? 0,
      completionTokens: res.version.completionTokens ?? 0,
      latencyMs: Date.now() - started,
    },
  };
}

export async function externalRun(
  ctx: AppContext,
  sessionId: string,
  input: { modelConfigId?: string | null; extraMessage?: string | null; allowWebSearch?: boolean },
): Promise<any> {
  const version = getLatestVersion(ctx, sessionId);
  if (!version) throw new AppError("SESSION_STATE_CONFLICT", "会话尚无版本");
  const collector = createCollectEmitter();
  const started = Date.now();
  let res;
  try {
    res = await executeRun(ctx, {
      sessionId,
      versionId: version.id,
      modelConfigId: input.modelConfigId ?? null,
      extraMessage: input.extraMessage ?? "",
      tools: { webSearch: !!input.allowWebSearch },
      emitter: collector,
    });
  } catch (e) {
    if (e instanceof AppError) throw e;
    throw new AppError("LLM_UPSTREAM_ERROR", e instanceof Error ? e.message : String(e));
  }
  const run = res.run;
  if (!run || run.status === "failed") {
    const code = run?.errorCode || (res.error instanceof AppError ? res.error.code : "LLM_UPSTREAM_ERROR");
    throw new AppError(code, res.error?.message);
  }
  return {
    runId: run.id,
    status: run.status,
    answerMd: run.answerMd,
    finishReason: run.finishReason,
    usage: {
      promptTokens: run.promptTokens ?? 0,
      completionTokens: run.completionTokens ?? 0,
      latencyMs: run.latencyMs ?? Date.now() - started,
      firstTokenMs: run.firstTokenMs,
      costEstimate: run.costEstimate,
      currency: run.currency,
    },
    toolTrace: run.toolTrace,
  };
}

/** OpenAPI 3.1 文档（/v1/openapi.json） */
export function buildOpenApi(baseUrl: string): Record<string, unknown> {
  return {
    openapi: "3.1.0",
    info: {
      title: "提示词工坊 PromptCraft 对外 API",
      version: "1.2.0",
      description:
        "仅本机调用（127.0.0.1）。需在设置-对外 API 中启用并创建 Key。Key 可设置过期时间与端点范围（generate/revise/run）。生成/修改/试跑均为同步 JSON；不修改任何界面可见状态（试跑不改版本）。",
    },
    servers: [{ url: `${baseUrl.replace(/\/+$/, "")}/v1` }],
    security: [{ bearerAuth: [] }, { apiKeyHeader: [] }],
    components: {
      securitySchemes: {
        bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "pc_live_xxx" },
        apiKeyHeader: { type: "apiKey", in: "header", name: "X-API-Key" },
      },
      schemas: {
        Error: {
          type: "object",
          properties: {
            error: {
              type: "object",
              properties: {
                code: { type: "string" },
                message: { type: "string" },
                details: { type: "object" },
                retryable: { type: "boolean" },
              },
              required: ["code", "message"],
            },
          },
          required: ["error"],
        },
        GenerateRequest: {
          type: "object",
          properties: {
            input: { type: "string", minLength: 1, maxLength: 4000 },
            search: { type: "boolean", default: false },
            lang: { type: "string", enum: ["zh-CN", "en"] },
          },
          required: ["input"],
        },
        ReviseRequest: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["enrich", "strengthen", "simplify", "rephrase", "proofread", "translate", "instruction"] },
            instruction: { type: "string", maxLength: 200 },
            scope: { type: "string", enum: ["all"] },
            targetLang: { type: "string", enum: ["en", "zh-CN"] },
          },
          required: ["action"],
        },
        RunRequest: {
          type: "object",
          properties: {
            modelConfigId: { type: "string" },
            extraMessage: { type: "string", maxLength: 500 },
            allowWebSearch: { type: "boolean", default: false },
          },
        },
      },
    },
    paths: {
      "/prompts": {
        post: {
          operationId: "generatePrompt",
          summary: "根据需求生成提示词（同步，不追问，信息不足按默认值）",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/GenerateRequest" },
                example: { input: "帮我写个 300 字的小红书文案，推广便携咖啡机", search: false, lang: "zh-CN" },
              },
            },
          },
          responses: {
            "200": {
              description: "生成成功",
              content: {
                "application/json": {
                  example: {
                    data: {
                      sessionId: "…",
                      versionId: "…",
                      versionNo: 1,
                      contentMd: "# …",
                      assumptions: ["未确认语气风格，按默认处理：客观简洁"],
                      warnings: [],
                      usage: { promptTokens: 1200, completionTokens: 900, latencyMs: 4200 },
                    },
                  },
                },
              },
            },
            "400": { $ref: "#/responses/Error" },
            "401": { $ref: "#/responses/Error" },
            "403": { $ref: "#/responses/Error" },
            "429": { $ref: "#/responses/Error" },
            "502": { $ref: "#/responses/Error" },
          },
        },
      },
      "/prompts/{id}/revise": {
        post: {
          operationId: "revisePrompt",
          summary: "修改提示词（快捷操作或自然语言指令），返回新版本",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" }, description: "sessionId" }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ReviseRequest" },
                example: { action: "strengthen", instruction: null, scope: "all" },
              },
            },
          },
          responses: {
            "200": {
              description: "修改成功",
              content: {
                "application/json": {
                  example: {
                    data: {
                      versionId: "…",
                      versionNo: 2,
                      contentMd: "# …",
                      changedModules: ["constraints"],
                      summary: "已加强对约束的要求",
                      usage: { promptTokens: 900, completionTokens: 600, latencyMs: 3000 },
                    },
                  },
                },
              },
            },
            "422": { $ref: "#/responses/Error" },
            "429": { $ref: "#/responses/Error" },
          },
        },
      },
      "/prompts/{id}/run": {
        post: {
          operationId: "runPrompt",
          summary: "试跑提示词（同步非流式，不修改版本）",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" }, description: "sessionId" }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/RunRequest" },
                example: { modelConfigId: null, extraMessage: null, allowWebSearch: false },
              },
            },
          },
          responses: {
            "200": {
              description: "试跑完成",
              content: {
                "application/json": {
                  example: {
                    data: {
                      runId: "run_…",
                      status: "done",
                      answerMd: "…",
                      finishReason: "stop",
                      usage: { promptTokens: 300, completionTokens: 200, latencyMs: 2800 },
                    },
                  },
                },
              },
            },
            "429": { $ref: "#/responses/Error" },
          },
        },
      },
    },
    "x-error-codes": [
      "EXTERNAL_API_DISABLED",
      "API_KEY_INVALID",
      "API_KEY_EXPIRED",
      "API_KEY_SCOPE_FORBIDDEN",
      "RATE_LIMITED",
      "VALIDATION_FAILED",
      "LLM_NOT_CONFIGURED",
      "LLM_BAD_OUTPUT",
      "NOT_FOUND",
      "SESSION_STATE_CONFLICT",
      "SEARCH_NOT_CONFIGURED",
      "RUN_IN_PROGRESS",
    ],
  };
}

function clamp(v: unknown, min: number, max: number, def: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

void getSession;
void touchSession;
void writeMessage;
void setSessionSearchEnabled;
void getVersion;
