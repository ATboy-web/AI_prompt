/** 内部 API 路由：/api/*（§9.2 清单 1–47） */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import crypto from "node:crypto";
import { AppError, isAppError } from "../shared/errors";
import { APP_VERSION, LIMITS } from "../shared/constants";
import type { AppContext } from "./context";
import { parseJson, nowIso } from "./storage/db";
import {
  createSession,
  deleteSession,
  getSessionDetail,
  getSessionRow,
  listSessions,
  renameSession,
  setSessionSearchEnabled,
  getBrief,
} from "./services/sessionService";
import { analyzeSession, submitAnswers, autoSkipAnswers } from "./services/analysisService";
import { beginGenerate, runGenerate } from "./services/generationService";
import { reviseSession } from "./services/revisionService";
import { getVersion, listVersions, compareVersions, restoreVersion, saveManualEdit, buildExport } from "./services/versionService";
import {
  listLlmConfigs,
  createLlmConfig,
  updateLlmConfig,
  deleteLlmConfig,
  setDefaultLlmConfig,
  updateCapabilities,
  getLlmConfigInternal,
  listSearchConfigs,
  createSearchConfig,
  updateSearchConfig,
  deleteSearchConfig,
  activateSearchConfig,
  getActiveSearchConfig,
} from "./services/settingsService";
import { testSearchConnection, searchForSession, rowToSearchRun } from "./search/searchService";
import { validateRun, executeRun, getRun, updateRun, deleteRun, listRunsForVersion, listRunsForSession } from "./services/testRunService";
import { getUsageSummary, listApiCalls, clearApiCalls, savePricing } from "./usage/usage";
import {
  getExternalApiSettings,
  setExternalApiEnabled,
  createApiKey,
  revokeApiKey,
  authenticateApiKey,
  checkRateLimit,
  logExternalCall,
  isExternalApiEnabled,
  checkKeyScope,
  isKeyExpired,
  buildOpenApi,
  externalGenerate,
  externalRevise,
  externalRun,
} from "./services/externalApiService";
import { PROVIDER_PRESETS } from "./config/presets";
import { startSse } from "./sse";
import { getLatestAnalysisRow } from "./services/sessionService";
import { validateRegression, runRegression } from "./services/regressionService";

function ok(reply: FastifyReply, data: unknown, status = 200) {
  return reply.code(status).send({ data });
}

function baseUrl(request: FastifyRequest, ctx: AppContext): string {
  const host = request.headers.host || `127.0.0.1:${ctx.config.port}`;
  return `http://${host}`;
}

/** 幂等中间件（仅用于非 SSE 写请求；SSE 由业务自身幂等/状态机保证） */
function withIdempotency(
  request: FastifyRequest,
  ctx: AppContext,
  endpoint: string,
  fn: () => Promise<{ status: number; body: unknown }>,
): Promise<{ replayed: boolean; status: number; body: unknown }> {
  const key = request.headers["idempotency-key"];
  const idemKey = typeof key === "string" && key.trim().length >= 8 && key.length <= 128 ? key.trim() : null;
  if (idemKey) {
    const existing = ctx.db.get<any>("SELECT * FROM idempotency_keys WHERE key = ?", idemKey);
    if (existing) {
      if (existing.endpoint !== endpoint) {
        // 同 key 不同端点：忽略缓存
      } else {
        return Promise.resolve({ replayed: true, status: 200, body: parseJson<any>(existing.response_json, {}) });
      }
    }
  }
  return fn().then((res) => {
    if (idemKey && res.status >= 200 && res.status < 300) {
      try {
        ctx.db.run(
          "INSERT INTO idempotency_keys (key, session_id, endpoint, response_json, created_at) VALUES (?,?,?,?,?) ON CONFLICT(key) DO NOTHING",
          idemKey,
          null,
          endpoint,
          JSON.stringify(res.body),
          nowIso(),
        );
      } catch {
        /* ignore */
      }
    }
    return { replayed: false, status: res.status, body: res.body };
  });
}

export function registerApi(app: FastifyInstance, ctx: AppContext) {
  // ---------- 健康检查 ----------
  app.get("/api/health", async () => {
    return {
      data: {
        ok: true,
        name: "PromptCraft",
        version: APP_VERSION,
        time: nowIso(),
        mockLlm: ctx.config.mockLlm,
        mockSearch: ctx.config.mockSearch,
        portable: process.env.PC_PORTABLE === "1",
        portableDir: process.env.PC_PORTABLE_DIR || null,
        dataDir: ctx.config.dataDir,
      },
    };
  });

  // ---------- 会话 ----------
  app.get("/api/sessions", async (request) => {
    const q = request.query as any;
    const res = listSessions(ctx, {
      cursor: q.cursor || undefined,
      limit: q.limit ? Number(q.limit) : undefined,
      q: q.q || undefined,
      includeApi: q.includeApi === "1" || q.includeApi === "true",
    });
    return { data: res };
  });

  app.post("/api/sessions", async (request, reply) => {
    const body = (request.body ?? {}) as any;
    const res = await withIdempotency(request, ctx, "POST /api/sessions", async () => {
      const session = createSession(ctx, { rawInput: body.rawInput, searchEnabled: body.searchEnabled });
      return { status: 201, body: { data: { session } } };
    });
    if (res.replayed) reply.header("Idempotency-Replayed", "true");
    return reply.code(res.status).send(res.body);
  });

  app.get("/api/sessions/:id", async (request) => {
    const { id } = request.params as any;
    return { data: getSessionDetail(ctx, id) };
  });

  app.patch("/api/sessions/:id", async (request) => {
    const { id } = request.params as any;
    const body = (request.body ?? {}) as any;
    const session = renameSession(ctx, id, body.title);
    return { data: { session } };
  });

  app.delete("/api/sessions/:id", async (request, reply) => {
    const { id } = request.params as any;
    // 处理中会话：中断活跃流
    for (const ac of ctx.activeAborts) {
      try {
        ac.abort();
      } catch {
        /* ignore */
      }
    }
    deleteSession(ctx, id);
    return reply.code(204).send();
  });

  // 分析（可能较慢：模型 60s 超时）
  app.post("/api/sessions/:id/analyze", async (request, reply) => {
    const { id } = request.params as any;
    const body = (request.body ?? {}) as any;
    const res = await withIdempotency(request, ctx, `POST /api/sessions/${id}/analyze`, async () => {
      const ac = new AbortController();
      reply.raw.on("close", () => {
        if (!reply.raw.writableFinished) ac.abort();
      });
      const r = await analyzeSession(ctx, id, { rawInput: body.rawInput, restart: !!body.restart, signal: ac.signal });
      return { status: 200, body: { data: { analysis: r.analysis, session: r.session, brief: r.brief } } };
    });
    if (res.replayed) reply.header("Idempotency-Replayed", "true");
    return reply.code(res.status).send(res.body);
  });

  app.post("/api/sessions/:id/answers", async (request, reply) => {
    const { id } = request.params as any;
    const body = (request.body ?? {}) as any;
    const res = await withIdempotency(request, ctx, `POST /api/sessions/${id}/answers`, async () => {
      const latest = getLatestAnalysisRow(ctx, id);
      const round = body.round !== undefined ? Number(body.round) : getSessionRow(ctx, id).clarify_round;
      const answers = body.answers ?? (latest ? autoSkipAnswers(parseJson<any[]>(latest.questions_json, [])) : []);
      const r = await submitAnswers(ctx, id, { round, answers, extraNote: body.extraNote });
      return {
        status: 200,
        body: { data: { decision: r.decision, round: r.round, analysis: r.analysis, brief: r.brief, session: r.session } },
      };
    });
    if (res.replayed) reply.header("Idempotency-Replayed", "true");
    return reply.code(res.status).send(res.body);
  });

  // 生成（SSE）
  app.post("/api/sessions/:id/generate", async (request, reply) => {
    const { id } = request.params as any;
    const body = (request.body ?? {}) as any;
    const mode: "initial" | "regenerate" = body.mode === "regenerate" ? "regenerate" : "initial";
    // 先做前置校验（此时尚未进入 SSE）
    beginGenerate(ctx, id, mode);
    const emitter = startSse(request, reply);
    try {
      await runGenerate(ctx, {
        sessionId: id,
        mode,
        briefId: body.briefId,
        searchRetry: !!body.searchRetry,
        reuseSearchRunId: body.reuseSearchRunId || body.searchRunId,
        noSearch: !!body.noSearch,
        emitter,
      });
    } catch (e) {
      const err = isAppError(e) ? e : new AppError("INTERNAL", e instanceof Error ? e.message : String(e));
      if (!emitter.closed()) {
        emitter.send("error", { error: { code: err.code, message: err.message, retryable: err.retryable, details: err.details } });
      }
      ctx.log("error", `generate failed: ${err.code} ${err.message}`);
    } finally {
      emitter.close();
    }
  });

  // 修改（快捷操作 + 指令）
  app.post("/api/sessions/:id/revise", async (request, reply) => {
    const { id } = request.params as any;
    const body = (request.body ?? {}) as any;
    const res = await withIdempotency(request, ctx, `POST /api/sessions/${id}/revise`, async () => {
      const r = await reviseSession(ctx, id, {
        baseVersionId: body.baseVersionId,
        type: body.type === "instruction" ? "instruction" : "quick_action",
        action: body.action,
        scope: body.scope,
        targetLang: body.targetLang,
        instruction: body.instruction,
        clarifyAttempt: body.clarifyAttempt,
        noSearch: !!body.noSearch,
        searchRetry: !!body.searchRetry,
        reuseSearchRunId: body.reuseSearchRunId,
      });
      return {
        status: 200,
        body: {
          data: {
            decision: r.decision,
            version: r.version,
            session: r.session,
            clarify: r.clarify,
            searchRun: r.searchRun ?? null,
            warnings: r.warnings ?? [],
          },
        },
      };
    });
    if (res.replayed) reply.header("Idempotency-Replayed", "true");
    return reply.code(res.status).send(res.body);
  });

  // 手动编辑保存
  app.post("/api/sessions/:id/versions", async (request, reply) => {
    const { id } = request.params as any;
    const body = (request.body ?? {}) as any;
    const res = await withIdempotency(request, ctx, `POST /api/sessions/${id}/versions`, async () => {
      const r = saveManualEdit(ctx, id, {
        baseVersionId: body.baseVersionId,
        mode: body.mode === "module" ? "module" : "whole",
        contentMd: body.contentMd,
        moduleKey: body.moduleKey,
        body: body.body,
      });
      return { status: 201, body: { data: { version: r.version, session: r.session } } };
    });
    if (res.replayed) reply.header("Idempotency-Replayed", "true");
    return reply.code(res.status).send(res.body);
  });

  // 版本列表
  app.get("/api/sessions/:id/versions", async (request) => {
    const { id } = request.params as any;
    const q = request.query as any;
    const res = listVersions(ctx, id, { limit: q.limit ? Number(q.limit) : undefined, before: q.before ? Number(q.before) : undefined });
    return { data: res };
  });

  // 版本对比（必须在 /:versionId 之前注册）
  app.get("/api/sessions/:id/versions/compare", async (request) => {
    const { id } = request.params as any;
    const q = request.query as any;
    if (!q.baseVersionId || !q.targetVersionId) throw new AppError("VALIDATION_FAILED", "缺少 baseVersionId 或 targetVersionId");
    const res = compareVersions(ctx, id, String(q.baseVersionId), String(q.targetVersionId));
    return { data: res };
  });

  app.get("/api/sessions/:id/versions/:versionId", async (request) => {
    const { id, versionId } = request.params as any;
    const version = getVersion(ctx, id, versionId);
    return { data: { version } };
  });

  app.post("/api/sessions/:id/versions/:versionId/restore", async (request, reply) => {
    const { id, versionId } = request.params as any;
    const body = (request.body ?? {}) as any;
    const res = await withIdempotency(request, ctx, `POST /api/sessions/${id}/versions/${versionId}/restore`, async () => {
      const r = restoreVersion(ctx, id, versionId, body.baseVersionId);
      return { status: 201, body: { data: { version: r.version, session: r.session } } };
    });
    if (res.replayed) reply.header("Idempotency-Replayed", "true");
    return reply.code(res.status).send(res.body);
  });

  app.get("/api/sessions/:id/brief", async (request) => {
    const { id } = request.params as any;
    getSessionRow(ctx, id);
    const brief = getBrief(ctx, id);
    if (!brief) throw new AppError("NOT_FOUND", "尚无需求简报");
    return { data: { brief } };
  });

  app.get("/api/sessions/:id/export", async (request, reply) => {
    const { id } = request.params as any;
    const q = request.query as any;
    const ex = buildExport(ctx, id, q.versionId || undefined);
    const encoded = encodeURIComponent(ex.filename);
    reply.header("Content-Type", "text/markdown; charset=utf-8");
    reply.header("Content-Disposition", `attachment; filename="prompt.md"; filename*=UTF-8''${encoded}`);
    return reply.send(ex.content);
  });

  // 会话级联网搜索开关
  app.put("/api/sessions/:id/search", async (request) => {
    const { id } = request.params as any;
    const body = (request.body ?? {}) as any;
    if (typeof body.enabled !== "boolean") throw new AppError("VALIDATION_FAILED", "enabled 必须为布尔值");
    const r = setSessionSearchEnabled(ctx, id, body.enabled);
    return { data: { session: r.session, warning: r.warning ?? null } };
  });

  // 会话内手动检索 / 修改查询词重搜（F15-05）
  app.post("/api/sessions/:id/search", async (request) => {
    const { id } = request.params as any;
    const body = (request.body ?? {}) as any;
    const row = getSessionRow(ctx, id);
    const queries = Array.isArray(body.queries) ? body.queries.map((x: any) => String(x ?? "").trim()).filter(Boolean) : [];
    if (queries.length < 1 || queries.length > LIMITS.searchQueriesMax)
      throw new AppError("VALIDATION_FAILED", `查询词需为 1–${LIMITS.searchQueriesMax} 条`);
    for (const q of queries)
      if (q.length > LIMITS.searchQueryMax) throw new AppError("VALIDATION_FAILED", `每条查询词不超过 ${LIMITS.searchQueryMax} 字`);
    const cfg = getActiveSearchConfig(ctx);
    if (!cfg) throw new AppError("SEARCH_NOT_CONFIGURED");
    const brief = getBrief(ctx, id);
    const res = await searchForSession(ctx, {
      sessionId: id,
      stage: body.stage === "revise" ? "revise" : "generate",
      rawInput: row.raw_input,
      brief,
      queries,
      recency: body.recency === "any" ? "any" : "latest",
    });
    if (res.errorCode && res.errorCode !== "SEARCH_QUOTA_EXCEEDED" && res.status === "failed") {
      throw new AppError(res.errorCode, undefined, { searchRunId: res.runId, warnings: res.warnings });
    }
    if (res.errorCode === "SEARCH_QUOTA_EXCEEDED") throw new AppError("SEARCH_QUOTA_EXCEEDED", undefined, { limit: cfg.monthlyLimit });
    const runRow = ctx.db.get<any>("SELECT * FROM search_runs WHERE id = ?", res.runId);
    const searchRun = rowRowToPublic(runRow);
    return { data: { searchRun } };
  });

  app.get("/api/search/runs/:runId", async (request) => {
    const { runId } = request.params as any;
    const row = ctx.db.get<any>("SELECT * FROM search_runs WHERE id = ?", runId);
    if (!row) throw new AppError("NOT_FOUND", "搜索记录不存在");
    return { data: { searchRun: rowToSearchRun(row) } };
  });

  app.get("/api/sessions/:id/search-runs", async (request) => {
    const { id } = request.params as any;
    const q = request.query as any;
    getSessionRow(ctx, id);
    const limit = Math.min(50, Math.max(1, Number(q.limit) || 20));
    const rows = ctx.db.all<any>("SELECT * FROM search_runs WHERE session_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?", id, limit);
    return { data: { items: rows.map(rowRowToPublic) } };
  });

  // 试跑 SSE
  app.post("/api/sessions/:id/versions/:versionId/run", async (request, reply) => {
    const { id, versionId } = request.params as any;
    const body = (request.body ?? {}) as any;
    const input = {
      sessionId: id,
      versionId,
      modelConfigId: body.modelConfigId ?? null,
      placeholders: body.placeholders ?? {},
      extraMessage: body.extraMessage ?? "",
      tools: { webSearch: !!(body.tools?.webSearch ?? body.tools?.web_search ?? false) },
      temperature: body.temperature,
      emitter: null as any,
    };
    // 前置校验（流开始前以普通 JSON 返回错误）
    validateRun(ctx, input);
    const emitter = startSse(request, reply);
    input.emitter = emitter;
    try {
      await executeRun(ctx, input);
    } catch (e) {
      const err = isAppError(e) ? e : new AppError("INTERNAL", e instanceof Error ? e.message : String(e));
      if (!emitter.closed()) emitter.send("error", { error: { code: err.code, message: err.message, retryable: err.retryable } });
    } finally {
      emitter.close();
    }
  });

  app.get("/api/sessions/:id/versions/:versionId/runs", async (request) => {
    const { id, versionId } = request.params as any;
    const items = listRunsForVersion(ctx, id, versionId);
    return { data: { items } };
  });

  // 批量回归：同一版本多模型并排试跑（同步返回；也可由前端分步并行调用 /run）
  app.post("/api/sessions/:id/versions/:versionId/regression", async (request) => {
    const { id, versionId } = request.params as any;
    const body = (request.body ?? {}) as any;
    const input = {
      sessionId: id,
      versionId,
      modelConfigIds: Array.isArray(body.modelConfigIds) ? body.modelConfigIds.map(String) : undefined,
      placeholders: body.placeholders ?? {},
      extraMessage: body.extraMessage ?? "",
      tools: { webSearch: !!(body.tools?.webSearch ?? body.tools?.web_search ?? false) },
      temperature: body.temperature,
      repeats: body.repeats,
    };
    validateRegression(ctx, input);
    const result = await runRegression(ctx, input);
    return { data: result };
  });

  app.get("/api/sessions/:id/runs", async (request) => {
    const { id } = request.params as any;
    getSessionRow(ctx, id);
    return { data: { items: listRunsForSession(ctx, id) } };
  });

  app.get("/api/runs/:runId", async (request) => {
    const { runId } = request.params as any;
    return { data: { run: getRun(ctx, runId) } };
  });

  app.patch("/api/runs/:runId", async (request) => {
    const { runId } = request.params as any;
    const body = (request.body ?? {}) as any;
    const run = updateRun(ctx, runId, { rating: body.rating, note: body.note, isGolden: body.isGolden });
    return { data: { run } };
  });

  app.delete("/api/runs/:runId", async (request, reply) => {
    const { runId } = request.params as any;
    deleteRun(ctx, runId);
    return reply.code(204).send();
  });

  // ---------- 设置：模型配置 ----------
  app.get("/api/settings", async () => {
    const r = listLlmConfigs(ctx);
    return { data: { configs: r.configs, maxConfigs: r.maxConfigs, presets: PROVIDER_PRESETS } };
  });

  app.get("/api/settings/rules", async () => {
    return {
      data: {
        rulesVersion: ctx.config.rulesVersion,
        maxRequestsPerRound: LIMITS.maxRequestsPerRound,
        maxRequestsSecondRound: LIMITS.maxRequestsSecondRound,
        maxClarifyRounds: LIMITS.maxClarifyRounds,
        scoreGenerateThreshold: LIMITS.scoreGenerateThreshold,
        scoreCriticalConfidence: LIMITS.scoreCriticalConfidence,
        scoreVeryLowThreshold: LIMITS.scoreVeryLowThreshold,
        shortInputLength: LIMITS.shortInputLength,
        evalMinInputLength: LIMITS.evalMinInputLength,
        generalInputLength: LIMITS.generalInputLength,
        multiTaskMinLength: LIMITS.multiTaskMinLength,
        limits: LIMITS,
      },
    };
  });

  // 测试连接（临时参数，支持未保存配置；id 可为 "new"）
  app.post("/api/settings/test", async (request) => {
    const body = (request.body ?? {}) as any;
    const merged = buildTestConfig(ctx, body);
    const client = ctx.llm;
    const result = await client.testConnection(merged);
    return { data: result };
  });

  app.post("/api/settings", async (request, reply) => {
    const body = (request.body ?? {}) as any;
    const config = createLlmConfig(ctx, body);
    return ok(reply, { config }, 201);
  });

  app.put("/api/settings/:id", async (request) => {
    const { id } = request.params as any;
    const body = (request.body ?? {}) as any;
    const config = updateLlmConfig(ctx, id, body);
    return { data: { config } };
  });

  app.delete("/api/settings/:id", async (request, reply) => {
    const { id } = request.params as any;
    deleteLlmConfig(ctx, id);
    return reply.code(204).send();
  });

  app.post("/api/settings/:id/default", async (request) => {
    const { id } = request.params as any;
    const config = setDefaultLlmConfig(ctx, id);
    return { data: { config } };
  });

  app.post("/api/settings/:id/test", async (request) => {
    const { id } = request.params as any;
    const body = (request.body ?? {}) as any;
    const merged = buildTestConfig(ctx, { ...body, id });
    const result = await ctx.llm.testConnection(merged);
    return { data: result };
  });

  // 拉取模型列表（F16-07；失败 200 + error.code=MODELS_UNSUPPORTED）
  app.post("/api/settings/:id/models", async (request) => {
    const { id } = request.params as any;
    const cfg = getLlmConfigInternal(ctx, id);
    if (!cfg) throw new AppError("NOT_FOUND", "模型配置不存在");
    try {
      const r = await ctx.llm.listModels(cfg, 10000);
      const models = [...new Set(r.models)].slice(0, LIMITS.modelListMax);
      updateCapabilities(ctx, id, { modelsFetchedAt: nowIso(), streamSupported: cfg.capabilities.streamSupported ?? null });
      return { data: { models, fetchedAt: nowIso(), latencyMs: r.latencyMs, cached: false } };
    } catch (e: any) {
      const code = e?.code === "MODELS_UNSUPPORTED" ? "MODELS_UNSUPPORTED" : (e?.code ?? "LLM_NETWORK_ERROR");
      return {
        data: {
          models: [],
          error: {
            code,
            message:
              code === "MODELS_UNSUPPORTED" ? "该供应商不支持自动拉取，请手动输入模型名称" : `拉取失败：${e?.message ?? "请检查配置"}`,
          },
        },
      };
    }
  });

  app.put("/api/settings/:id/pricing", async (request) => {
    const { id } = request.params as any;
    const body = (request.body ?? {}) as any;
    const cfg = getLlmConfigInternal(ctx, id);
    if (!cfg) throw new AppError("NOT_FOUND", "模型配置不存在");
    let pricing = null;
    if (body && body.inputPerMillion !== null && body.inputPerMillion !== undefined) {
      const inP = Number(body.inputPerMillion);
      const outP = Number(body.outputPerMillion);
      if (!Number.isFinite(inP) || inP < 0 || !Number.isFinite(outP) || outP < 0)
        throw new AppError("VALIDATION_FAILED", "单价需为非负数字");
      pricing = { inputPerMillion: inP, outputPerMillion: outP, currency: body.currency === "USD" ? "USD" : "CNY" } as any;
    }
    const saved = savePricing(ctx.db, id, pricing);
    return { data: { pricing: saved } };
  });

  // ---------- 搜索配置 ----------
  app.get("/api/search/settings", async () => {
    return { data: listSearchConfigs(ctx) };
  });

  app.post("/api/search/settings", async (request, reply) => {
    const body = (request.body ?? {}) as any;
    const config = createSearchConfig(ctx, body);
    return ok(reply, { config }, 201);
  });

  app.put("/api/search/settings/:id", async (request) => {
    const { id } = request.params as any;
    const config = updateSearchConfig(ctx, id, (request.body ?? {}) as any);
    return { data: { config } };
  });

  app.delete("/api/search/settings/:id", async (request, reply) => {
    const { id } = request.params as any;
    deleteSearchConfig(ctx, id);
    return reply.code(204).send();
  });

  app.post("/api/search/settings/:id/activate", async (request) => {
    const { id } = request.params as any;
    const config = activateSearchConfig(ctx, id);
    return { data: { config } };
  });

  app.post("/api/search/test", async (request) => {
    const body = (request.body ?? {}) as any;
    // 更新场景：前端传 id + 只有修改过的字段；apiKey 留空表示沿用已保存 Key
    const result = await testSearchConnection(ctx, {
      id: body.id,
      provider: body.provider,
      baseUrl: body.baseUrl,
      apiKey: body.apiKey,
      maxResults: body.maxResults,
    });
    return { data: result };
  });

  // ---------- 用量 ----------
  app.get("/api/usage/summary", async (request) => {
    const q = request.query as any;
    const range = ["today", "7d", "30d", "all"].includes(q.range) ? q.range : "today";
    return { data: getUsageSummary(ctx.db, range) };
  });

  app.get("/api/usage/calls", async (request) => {
    const q = request.query as any;
    return {
      data: listApiCalls(ctx.db, { limit: q.limit ? Number(q.limit) : 50, before: q.before || undefined, purpose: q.purpose || undefined }),
    };
  });

  app.post("/api/usage/calls/clear", async () => {
    const deleted = clearApiCalls(ctx.db);
    return { data: { deleted } };
  });

  // ---------- 对外 API 管理 ----------
  app.get("/api/external-api/settings", async (request) => {
    return { data: getExternalApiSettings(ctx, baseUrl(request, ctx)) };
  });

  app.put("/api/external-api/settings", async (request) => {
    const body = (request.body ?? {}) as any;
    if (typeof body.enabled !== "boolean") throw new AppError("VALIDATION_FAILED", "enabled 必须为布尔值");
    setExternalApiEnabled(ctx, body.enabled);
    return { data: { enabled: isExternalApiEnabled(ctx) } };
  });

  app.post("/api/external-api/keys", async (request, reply) => {
    const body = (request.body ?? {}) as any;
    const r = createApiKey(ctx, {
      name: body.name,
      ratePerMin: body.ratePerMin,
      dailyLimit: body.dailyLimit,
      expiresInDays: body.expiresInDays,
      scopes: body.scopes,
    });
    return ok(reply, { key: r.key, meta: r.meta }, 201);
  });

  app.post("/api/external-api/keys/:keyId/rotate", async (request, reply) => {
    const { keyId } = request.params as any;
    const row = ctx.db.get<any>("SELECT * FROM api_keys WHERE id = ?", keyId);
    if (!row) throw new AppError("NOT_FOUND", "API Key 不存在");
    const r = createApiKey(ctx, {
      name: row.name,
      ratePerMin: row.rate_per_min,
      dailyLimit: row.daily_limit,
      scopes: parseJson(row.scopes_json, undefined),
      expiresInDays: row.expires_at ? Math.max(1, Math.ceil((Date.parse(row.expires_at) - Date.now()) / 86400000)) : undefined,
    });
    revokeApiKey(ctx, keyId);
    return ok(reply, { key: r.key, meta: r.meta, revokedKeyId: keyId }, 201);
  });

  app.delete("/api/external-api/keys/:keyId", async (request, reply) => {
    const { keyId } = request.params as any;
    revokeApiKey(ctx, keyId);
    return reply.code(204).send();
  });

  // 提示词库 / 抓取 / Skill / 备份与诊断路由在 routes.library.ts 中注册（registerLibraryApi / registerBackupApi）
}

export { registerLibraryApi, registerBackupApi } from "./routes.library";

function rowRowToPublic(row: any) {
  return rowToSearchRun(row);
}

/** 构造测试连接用的配置（支持未保存的表单参数） */
function buildTestConfig(ctx: AppContext, body: any) {
  const id = body.id && body.id !== "new" ? body.id : null;
  const saved = id ? getLlmConfigInternal(ctx, id) : null;
  const providerType =
    body.providerType === "anthropic" ? "anthropic" : body.providerType === "mock" ? "mock" : (saved?.providerType ?? "openai_compat");
  const baseUrl = String(body.baseUrl ?? saved?.baseUrl ?? "").trim();
  const model = String(body.model ?? saved?.model ?? "").trim();
  const apiKey = typeof body.apiKey === "string" && body.apiKey.trim() !== "" ? body.apiKey.trim() : (saved?.apiKey ?? null);
  if (!baseUrl || !model) throw new AppError("VALIDATION_FAILED", "请先填写 Base URL 与模型名称");
  if (ctx.config.mockLlm) {
    return {
      id: id ?? "test",
      name: "test",
      providerType: "mock" as const,
      baseUrl,
      model,
      apiKey,
      temperature: 0.7,
      maxTokens: 4096,
      disableThinking: true,
      extraHeaders: {},
      capabilities: {},
      isDefault: false,
    };
  }
  return {
    id: id ?? "test",
    name: saved?.name ?? "test",
    providerType: providerType as any,
    baseUrl,
    model,
    apiKey,
    temperature: saved?.temperature ?? 0.7,
    maxTokens: saved?.maxTokens ?? 4096,
    disableThinking: saved?.disableThinking ?? true,
    extraHeaders: saved?.extraHeaders ?? {},
    capabilities: saved?.capabilities ?? {},
    isDefault: false,
  };
}

// ---------------- 对外 API（/v1/*） ----------------

export function registerExternalApi(app: FastifyInstance, ctx: AppContext) {
  const handle = async (
    request: FastifyRequest,
    reply: FastifyReply,
    endpoint: string,
    fn: (keyRow: any, body: any, params: any) => Promise<any>,
  ) => {
    const started = Date.now();
    const method = request.method;
    const path = (request.url || "").split("?")[0];
    const hash = crypto
      .createHash("sha256")
      .update(JSON.stringify(request.body ?? {}))
      .digest("hex")
      .slice(0, 16);
    let keyRow: any = null;
    let status = 200;
    let errorCode: string | null = null;
    let sessionId: string | null = null;
    try {
      if (endpoint !== "openapi") {
        // Host 校验（防 DNS rebinding，F17-08）
        const host = String(request.headers.host ?? "").toLowerCase();
        if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host))
          throw new AppError("EXTERNAL_API_DISABLED", "仅允许本机回环地址访问对外 API");
        // Origin 校验：拒绝非本机 Origin 的浏览器请求
        const origin = request.headers.origin;
        if (origin && !/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(String(origin))) {
          throw new AppError("EXTERNAL_API_DISABLED", "不允许跨站调用本机对外 API");
        }
        if (!isExternalApiEnabled(ctx)) throw new AppError("EXTERNAL_API_DISABLED", "对外 API 未启用，请在设置中开启");
        // 鉴权
        const auth = String(request.headers.authorization ?? "");
        const bearer = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : null;
        const headerKey = request.headers["x-api-key"] ? String(request.headers["x-api-key"]) : null;
        keyRow = authenticateApiKey(ctx, bearer || headerKey || null);
        if (!keyRow) throw new AppError("API_KEY_INVALID", "API Key 无效或已吊销");
        if (isKeyExpired(keyRow))
          throw new AppError("API_KEY_EXPIRED", "API Key 已过期，请在设置-对外 API 中重新创建", { expiredAt: keyRow.expires_at });
        const scope = endpoint === "generate" || endpoint === "revise" || endpoint === "run" ? endpoint : null;
        if (scope) {
          const sc = checkKeyScope(keyRow, scope);
          if (sc)
            throw new AppError("API_KEY_SCOPE_FORBIDDEN", sc.message, {
              requiredScope: scope,
              allowedScopes: parseJson(keyRow.scopes_json, []),
            });
        }
        // 限流
        const limit = checkRateLimit(ctx, keyRow);
        if (!limit.ok) {
          reply.header("Retry-After", String(limit.retryAfter));
          throw new AppError("RATE_LIMITED", "请求过于频繁，请稍后再试", { retryAfter: limit.retryAfter });
        }
      }
      const data = await fn(keyRow, request.body ?? {}, request.params ?? {});
      if (data && typeof data === "object" && "__sessionId" in data) {
        sessionId = (data as any).__sessionId;
        delete (data as any).__sessionId;
      }
      status = 200;
      return reply.code(200).send({ data });
    } catch (e) {
      const err = isAppError(e) ? e : new AppError("INTERNAL", "服务内部错误");
      status = err.status;
      errorCode = err.code;
      if (err.code === "RATE_LIMITED" && err.details?.retryAfter) reply.header("Retry-After", String(err.details.retryAfter));
      return reply.code(err.status).send({
        error: { code: err.code, message: err.message, retryable: err.retryable, ...(err.details ? { details: err.details } : {}) },
      });
    } finally {
      // 只记录路径（不含查询串与 Key）
      const p = path.replace(/\?.*$/, "");
      logExternalCall(ctx, {
        keyId: keyRow?.id ?? null,
        method,
        path: p,
        status,
        errorCode,
        latencyMs: Date.now() - started,
        sessionId,
        requestHash: endpoint === "openapi" ? null : hash,
      });
    }
  };

  app.get("/v1/openapi.json", async (request, reply) => {
    const host = String(request.headers.host ?? `127.0.0.1:${ctx.config.port}`);
    return reply.code(200).send(buildOpenApi(`http://${host}`));
  });

  app.post("/v1/prompts", async (request, reply) => {
    return handle(request, reply, "generate", async (_keyRow, body) => {
      const r = await externalGenerate(ctx, {
        input: body.input,
        search: !!body.search,
        lang: body.lang === "en" ? "en" : body.lang === "zh-CN" ? "zh-CN" : undefined,
      });
      return { ...r, __sessionId: r.sessionId };
    });
  });

  app.post("/v1/prompts/:id/revise", async (request, reply) => {
    const params = request.params as any;
    return handle(request, reply, "revise", async (_keyRow, body) => {
      const r = await externalRevise(ctx, params.id, {
        action: body.action,
        instruction: body.instruction,
        scope: body.scope,
        targetLang: body.targetLang,
      });
      return { ...r, __sessionId: params.id };
    });
  });

  app.post("/v1/prompts/:id/run", async (request, reply) => {
    const params = request.params as any;
    return handle(request, reply, "run", async (_keyRow, body) => {
      const r = await externalRun(ctx, params.id, {
        modelConfigId: body.modelConfigId,
        extraMessage: body.extraMessage,
        allowWebSearch: !!body.allowWebSearch,
      });
      return { ...r, __sessionId: params.id };
    });
  });
}
