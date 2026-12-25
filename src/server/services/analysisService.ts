/** AnalysisService：规则预检 → 模型分析（或缓存/降级）→ 评分决策 → 问题裁剪 → 答案合并 Brief（§4.2/4.3、§7、§9.3.2/9.3.3） */
import crypto from "node:crypto";
import { AppError } from "../../shared/errors";
import { LIMITS, SLOT_CATALOG, SLOT_KEYS, SLOT_LABELS, type SlotKey } from "../../shared/constants";
import { FALLBACK_QUESTIONS, buildFallbackQuestion, ACTION_CONFIRM_QUESTION } from "../../shared/fallbackQuestions";
import type { Analysis, Brief, Question, Session, WarningItem } from "../../shared/types";
import type { AppContext } from "../context";
import { nowIso, parseJson, uuid } from "../storage/db";
import {
  applyActionConfirmFirst,
  buildKnownSummary,
  computeScore,
  decide,
  detectLang,
  inferTask,
  mergeBrief,
  normalizeSlots,
  precheck,
  questionPolicy,
  shouldAskSecondRound,
  type AnalyzeModelOutput,
  type AnswerInput,
  type AnswersWave,
  type SlotState,
} from "../rules/engine";
import { resolveModelConfig, isConfigUsable } from "./settingsService";
import { LlmError, type LlmConfigInternal } from "../llm/types";
import { logApiCall, getPricing, estimateCost, normalizeUsage } from "../usage/usage";
import { getBrief, getLatestAnalysisRow, getSessionRow, saveBrief, transition, writeMessage } from "./sessionService";
import { sessionRowToPublic } from "./versionService";

const SLOT_CATALOG_TEXT = SLOT_CATALOG.map(
  (s) => `${s.key}（${s.name}，权重 ${s.weight}${s.critical === "yes" ? "，关键槽位" : ""}）：${s.desc}`,
).join("\n");

export interface AnalyzeOptions {
  rawInput?: string;
  restart?: boolean;
  signal?: AbortSignal;
  /** 内部使用：指定轮次（answers 第二轮调用） */
  round?: number;
  priorAnswers?: AnswersWave[];
  seedSlots?: Record<string, SlotState>;
  analysisRoundLabel?: number;
}

export interface AnalyzeResult {
  analysis: Analysis;
  session: any;
  brief?: Brief;
}

function analysisRowToPublic(row: any): Analysis {
  const factors = parseJson<Record<string, any>>(row.factors_json, {});
  return {
    id: row.id,
    round: row.round,
    engine: row.engine,
    score: Number(row.score),
    decision: row.decision,
    forced: !!(factors.forced ?? row.decision === "generate_for_force"),
    knownSummary: String(factors.knownSummary ?? ""),
    ambiguities: parseJson<any[]>(row.ambiguities_json, []),
    questions: parseJson<Question[]>(row.questions_json, []),
    factors,
    searchSuggestion: factors.searchSuggestion ?? null,
    createdAt: row.created_at,
  };
}

function ruleFallbackOutput(
  rawInput: string,
  _round: number,
): { output: AnalyzeModelOutput; slots: Record<string, SlotState>; hints: string[]; actionKnown: boolean } {
  const pre = precheck(rawInput);
  const text = rawInput.trim();
  const slots: Record<string, SlotState> = {};
  for (const key of SLOT_KEYS) slots[key] = { key, status: "missing", value: "", source: "none", note: "" };
  const task = inferTask(text);
  const hasDomainKeyword = pre.hints.some((h) => h.startsWith("kw:"));
  if (text.length >= LIMITS.shortInputLength) {
    slots.goal = {
      key: "goal",
      status: hasDomainKeyword ? "partial" : "missing",
      value: hasDomainKeyword ? text.slice(0, 60) : "",
      source: hasDomainKeyword ? "user" : "none",
      note: "需求较简略，需确认具体目标",
    };
  }
  if (/(给|面向|读者|领导|同事|客户|用户)/.test(text) && text.length > 8) {
    slots.audience = { key: "audience", status: "partial", value: text.slice(0, 30), source: "user", note: "未明确具体读者" };
  }
  if (text.length > 12)
    slots.background = { key: "background", status: "partial", value: text.slice(0, 80), source: "user", note: "信息有限" };
  const output: AnalyzeModelOutput = {
    task: { domain: task.domain, action: task.action, subject: text.slice(0, 16), language: detectLang(text) },
    slots: Object.values(slots).map((s) => ({
      key: s.key,
      status: s.status,
      value: s.value,
      source: s.source === "none" ? "none" : s.source,
      note: s.note ?? "",
    })),
    ambiguities: [],
    decision: "ask",
    questions: [],
    brief_draft: {
      goal: slots.goal.status !== "missing" ? { value: slots.goal.value, source: "user", confidence: 50 } : undefined,
      background: slots.background.status !== "missing" ? { value: slots.background.value, source: "user", confidence: 60 } : undefined,
      constraints: [{ value: "不编造未提供的数据与事实", source: "inferred", hard: true, confidence: 60 }],
      assumptions: [],
      openQuestions: [],
    },
  };
  return { output, slots, hints: pre.hints, actionKnown: !!(pre.rules.includes("R4") && hasDomainKeyword) };
}

/** 写一条 analyses 记录 */
function insertAnalysis(
  ctx: AppContext,
  args: {
    sessionId: string;
    round: number;
    stage: string;
    engine: string;
    score: number;
    decision: string;
    slots: Record<string, SlotState>;
    ambiguities: any[];
    questions: Question[];
    briefDraft: unknown;
    factors: Record<string, unknown>;
    forcedNoClarify?: boolean;
    templateVersion?: string | null;
    modelConfigId?: string | null;
    promptTokens?: number | null;
    completionTokens?: number | null;
    latencyMs?: number | null;
  },
): string {
  const id = uuid();
  ctx.db.run(
    `INSERT INTO analyses (id, session_id, round, stage, engine, score, decision, slots_json, ambiguities_json, questions_json, brief_draft_json, factors_json, forced_no_clarify, template_version, model_config_id, prompt_tokens, completion_tokens, latency_ms, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id,
    args.sessionId,
    args.round,
    args.stage,
    args.engine,
    args.score,
    args.decision,
    JSON.stringify(Object.values(args.slots)),
    JSON.stringify(args.ambiguities ?? []),
    JSON.stringify(args.questions ?? []),
    JSON.stringify(args.briefDraft ?? {}),
    JSON.stringify(args.factors ?? {}),
    args.forcedNoClarify ? 1 : 0,
    args.templateVersion ?? null,
    args.modelConfigId ?? null,
    args.promptTokens ?? null,
    args.completionTokens ?? null,
    args.latencyMs ?? null,
    nowIso(),
  );
  return id;
}

/** 主分析流程：POST /api/sessions/:id/analyze */
export async function analyzeSession(ctx: AppContext, sessionId: string, opts: AnalyzeOptions = {}): Promise<AnalyzeResult> {
  const sessionRow = getSessionRow(ctx, sessionId);
  const current = sessionRow.status as string;
  const allowedFrom = ["draft", "clarifying", "ready", "reviewing", "error", "analyzing"];
  if (!allowedFrom.includes(current)) {
    // analyzing 时若为并发调用，transition 会失败返回 409；这里先让 transition 处理
  }
  // 重新分析：rawInput 覆盖
  let restart = !!opts.restart;
  const rawInput = String(opts.rawInput ?? sessionRow.raw_input ?? "").trim();
  if (opts.rawInput !== undefined) {
    if (!rawInput || !/[\p{L}\p{N}]/u.test(rawInput)) throw new AppError("VALIDATION_FAILED", "请先描述你的需求");
    if (rawInput.length > LIMITS.rawInputMax)
      throw new AppError("VALIDATION_FAILED", `原始需求最多 ${LIMITS.rawInputMax} 字，更长的材料可放在追问的补充说明中`);
    if (rawInput !== sessionRow.raw_input) restart = true;
  }
  const useInternalRound = opts.round !== undefined;
  if (!useInternalRound) {
    // 外部调用：从稳定态迁移到 analyzing
    if (
      current === "draft" ||
      (restart && ["clarifying", "ready", "reviewing", "error"].includes(current)) ||
      (current === "reviewing" && opts.rawInput !== undefined)
    ) {
      transition(ctx, sessionId, ["draft", "clarifying", "ready", "reviewing", "error"], "analyzing");
    } else if (current === "clarifying" && opts.rawInput === undefined) {
      // 直接对 clarifying 会话再次 analyze：允许（等价重新分析当前原文）
      transition(ctx, sessionId, ["clarifying"], "analyzing");
    } else if (current === "ready" || current === "reviewing") {
      throw new AppError("SESSION_STATE_CONFLICT", "会话已分析完成，如需重新分析请修改原始需求");
    } else if (current === "analyzing" || current === "generating" || current === "revising") {
      throw new AppError("SESSION_STATE_CONFLICT", "页面状态已变化，请刷新后重试");
    } else {
      transition(ctx, sessionId, ["draft", "clarifying", "ready", "reviewing", "error"], "analyzing");
    }
  }

  try {
    const round = opts.round ?? 1;
    // 重新开始：重置轮次与 Brief（旧 analyses/messages/versions 保留）
    if (restart) {
      ctx.db.run("DELETE FROM briefs WHERE session_id = ?", sessionId);
      ctx.db.run(
        "UPDATE sessions SET raw_input = ?, input_len = ?, analysis_round = 0, clarify_round = 1, lang = ?, title = CASE WHEN title = '' THEN ? ELSE title END WHERE id = ?",
        rawInput,
        rawInput.length,
        detectLang(rawInput),
        rawInput.slice(0, 20),
        sessionId,
      );
      if (!useInternalRound) writeMessage(ctx, sessionId, "system", "system_note", { text: "已修改原始需求并重新开始分析", restart: true });
    }
    const pre = precheck(rawInput);
    const modelCfg = resolveModelConfig(ctx, sessionRow.model_config_id);
    const mockLlm = ctx.config.mockLlm;
    const modelReady = isConfigUsable(ctx, modelCfg);

    let engine: "llm" | "rule_fallback" | "cache" | "partial_rule" = "rule_fallback";
    let modelOutput: AnalyzeModelOutput | null = null;
    let slots: Record<string, SlotState> = {};
    let ambiguities: any[] = [];
    let modelQuestions: any[] = [];
    let templateVersion: string | null = null;
    let promptTokens: number | null = null;
    let completionTokens: number | null = null;
    let latencyMs: number | null = null;
    const forcedNoClarify = pre.forceNoClarify;

    const skipModel = pre.rules.includes("R1");
    const cacheKey = crypto.createHash("sha256").update(`${rawInput}|${ctx.config.rulesVersion}`).digest("hex");

    if (round === 1 && !skipModel && modelReady && modelCfg) {
      // 缓存命中（仅首轮、无 prior answers）
      const cached = ctx.db.get<any>("SELECT * FROM analysis_cache WHERE cache_key = ? AND expires_at > ?", cacheKey, nowIso());
      if (cached && !mockLlm) {
        modelOutput = parseJson<AnalyzeModelOutput | null>(cached.analysis_json, null);
        if (modelOutput) {
          engine = "cache";
          templateVersion = cached.template_version;
        }
      }
      if (!modelOutput) {
        const filled = ctx.templates.fill("analyze.v1", {
          raw_input: rawInput,
          round: String(round),
          max_rounds: String(LIMITS.maxClarifyRounds),
          prior_answers_json: JSON.stringify(opts.priorAnswers ?? []),
          precheck_json: JSON.stringify({ rules: pre.rules, hints: pre.hints, timeKeywords: pre.timeKeywords }),
          slot_catalog: SLOT_CATALOG_TEXT,
        });
        templateVersion = `analyze.${filled.meta.version}`;
        const started = Date.now();
        try {
          const res = await ctx.llm.complete(
            modelCfg,
            {
              messages: [
                { role: "system", content: filled.system },
                { role: "user", content: filled.user },
              ],
              temperature: filled.meta.temperature,
              maxTokens: Math.min(filled.meta.max_output_tokens, 4096),
              json: true,
              timeoutMs: ctx.config.analyzeTimeoutMs,
              signal: opts.signal,
            },
            "analyze",
          );
          latencyMs = Date.now() - started;
          promptTokens = res.promptTokens;
          completionTokens = res.completionTokens;
          const json = extractJsonFromText(res.text) as AnalyzeModelOutput;
          if (!json || typeof json !== "object" || !Array.isArray(json.slots)) throw new Error("BAD_SCHEMA");
          modelOutput = json;
          engine = "llm";
          // 记录调用
          const usage = normalizeUsage(res.promptTokens, res.completionTokens, filled.system + filled.user, res.text);
          const pricing = getPricing(ctx.db, modelCfg.id);
          logApiCall(ctx.db, {
            purpose: "analyze",
            configId: modelCfg.id,
            provider: modelCfg.providerType,
            model: modelCfg.model,
            sessionId,
            latencyMs,
            promptTokens: usage.promptTokens,
            completionTokens: usage.completionTokens,
            usageEstimated: usage.usageEstimated,
            costEstimate: estimateCost(usage, pricing, usage.usageEstimated),
            currency: pricing?.currency ?? null,
            status: "ok",
          });
          if (!mockLlm) {
            // 写入分析缓存（7 天）
            const exp = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
            ctx.db.run(
              `INSERT INTO analysis_cache (cache_key, analysis_json, template_version, created_at, expires_at) VALUES (?,?,?,?,?)
               ON CONFLICT(cache_key) DO UPDATE SET analysis_json = excluded.analysis_json, template_version = excluded.template_version, created_at = excluded.created_at, expires_at = excluded.expires_at`,
              cacheKey,
              JSON.stringify(modelOutput),
              templateVersion,
              nowIso(),
              exp,
            );
          }
        } catch (e: any) {
          latencyMs = Date.now() - started;
          logApiCall(ctx.db, {
            purpose: "analyze",
            configId: modelCfg.id,
            provider: modelCfg.providerType,
            model: modelCfg.model,
            sessionId,
            latencyMs,
            status: e?.code === "ABORTED" ? "aborted" : "error",
            errorCode: e?.code ?? "LLM_BAD_OUTPUT",
            httpStatus: e?.httpStatus ?? null,
          });
          modelOutput = null;
          engine = "rule_fallback";
        }
      }
    }

    if (modelOutput) {
      slots = normalizeSlots(modelOutput.slots);
      ambiguities = Array.isArray(modelOutput.ambiguities)
        ? modelOutput.ambiguities
            .filter((a: any) => a && a.description)
            .slice(0, 3)
            .map((a: any) => ({
              description: String(a.description),
              options: Array.isArray(a.options) ? a.options.map(String).slice(0, 5) : [],
            }))
        : [];
      modelQuestions = Array.isArray(modelOutput.questions) ? modelOutput.questions : [];
    } else {
      const fb = ruleFallbackOutput(rawInput, round);
      modelOutput = fb.output;
      slots = fb.slots;
      ambiguities = [];
      modelQuestions = [];
      engine = "rule_fallback";
    }

    // 合并已有槽位（answers 第二轮时，保留首轮已确认信息）
    if (opts.seedSlots) {
      for (const key of SLOT_KEYS) {
        const seed = opts.seedSlots[key];
        if (seed && seed.status !== "missing" && (slots[key]?.status === "missing" || !slots[key]?.value)) {
          slots[key] = { ...seed };
        }
      }
    }

    // R5：原文已是结构化提示词 → output_format / length 视为 confirmed（source=default 写入 assumptions）
    if (pre.looksLikePrompt) {
      for (const key of ["output_format", "length"] as SlotKey[]) {
        if (slots[key].status !== "confirmed") {
          slots[key] = {
            key,
            status: "confirmed",
            value: slots[key].value || (key === "output_format" ? "保持原文结构输出" : "按原文篇幅要求"),
            source: "none",
            note: "",
          };
        }
      }
    }

    // R6：强制不追问
    if (forcedNoClarify) {
      for (const key of SLOT_KEYS) {
        if (slots[key].status !== "confirmed") {
          slots[key] = {
            key,
            status: "confirmed",
            value: slots[key].value || (key === "goal" ? "按原始需求直接完成" : slots[key].value),
            source: "none",
            note: "R6 强制不追问",
          };
        }
      }
    }

    const scoreRes = computeScore(slots, { looksLikePrompt: pre.looksLikePrompt });
    const score = scoreRes.score;
    const draftConf = modelOutput.brief_draft?.goal?.confidence;
    const confidence = typeof draftConf === "number" ? (draftConf > 1 ? draftConf / 100 : draftConf) : 1;
    const dec = decide({
      score,
      slots,
      round,
      rawInput,
      forceNoClarify: forcedNoClarify,
      looksLikePrompt: pre.looksLikePrompt,
      maxRounds: LIMITS.maxClarifyRounds,
      confidence,
    });

    // 决策为 insufficient_input：回到稳定态并返回 409
    if (dec.decision === "insufficient_input") {
      ctx.db.run(
        "UPDATE sessions SET status = ?, prev_stable_status = NULL, error_code = 'INSUFFICIENT_INPUT', updated_at = ? WHERE id = ?",
        "draft",
        nowIso(),
        sessionId,
      );
      throw new AppError("INSUFFICIENT_INPUT", "需求太简略，请再补充一句你想让 AI 做什么", { retryable: false });
    }

    const knownSummary = buildKnownSummary(rawInput, opts.priorAnswers);
    const factors: Record<string, unknown> = {
      ruleHits: pre.rules,
      hints: pre.hints,
      forcedNoClarify,
      forced: dec.forced,
      decisionReason: dec.reason,
      knownSummary,
      scoreItems: scoreRes.items,
      looksLikePrompt: pre.looksLikePrompt,
      droppedQuestions: [],
    };

    const searchSuggestion =
      pre.timeSensitive && !pre.noSearchRequested && !sessionRow.search_enabled
        ? { suggest: true, reason: "需求涉及最新信息，可开启联网搜索补全", keywords: pre.timeKeywords }
        : null;
    if (searchSuggestion) factors.searchSuggestion = searchSuggestion;

    let questions: Question[] = [];
    if (dec.decision === "ask") {
      const useRuleTemplates = engine === "rule_fallback" || pre.rules.includes("R1");
      if (useRuleTemplates) {
        // 规则降级 / 极短 / 泛化：使用降级模板（§7.4.2）
        const missingSlots = SLOT_KEYS.filter(
          (k) => slots[k].status !== "confirmed" && !(pre.looksLikePrompt && (k === "output_format" || k === "length")),
        );
        // 优先完全缺失（missing）的槽位，其次才是已有线索的 partial；再按优先级排序
        missingSlots.sort((a, b) => {
          const sa = slots[a].status === "missing" ? 0 : 1;
          const sb = slots[b].status === "missing" ? 0 : 1;
          return sa - sb || priorityOf(a) - priorityOf(b);
        });
        const picked: SlotKey[] = [];
        if (pre.rules.includes("R1") || pre.rules.includes("R2")) {
          picked.push("goal");
          if (missingSlots.includes("output_format")) picked.push("output_format");
          if (missingSlots.length > 2 && !pre.shortInput) picked.push(missingSlots.find((k) => !picked.includes(k))!);
        } else {
          for (const k of missingSlots.slice(0, 3)) picked.push(k);
          if (!picked.includes("goal") && slots.goal.status !== "confirmed") picked.unshift("goal");
          if (!picked.includes("output_format") && slots.output_format.status !== "confirmed" && picked.length >= 3)
            picked[2] = "output_format";
        }
        questions = [...new Set(picked)].slice(0, 3).map((k, i) => buildFallbackQuestion(k, String(i + 1)));
        questions.sort((a, b) => priorityOf(a.slot) - priorityOf(b.slot));
        factors.engineFallback = true;
      } else {
        // 对模型候选题应用裁剪管线（§7.4.1）；模型未出题时管线会按缺失槽位补降级题
        const policy = questionPolicy(modelQuestions, {
          round,
          maxPerRound: LIMITS.maxRequestsPerRound,
          slots,
          ambiguities,
          decision: "ask",
          rawInput,
          looksLikePrompt: pre.looksLikePrompt,
          forceNoClarify: forcedNoClarify,
          shortInput: pre.shortInput,
        });
        questions = policy.questions;
        factors.droppedQuestions = policy.dropped;
      }
      if (pre.rules.includes("R1") || pre.rules.includes("R2")) {
        questions = applyActionConfirmFirst(questions, rawInput, round);
      }
      if (questions.length === 0) (factors as any).convertedFromAsk = true;
    }

    const decisionFinal: "ask" | "generate" | "generate_for_force" =
      questions.length > 0 ? "ask" : dec.decision === "ask" ? "generate" : dec.decision;
    if (decisionFinal !== "ask") questions = [];

    // 保存 analyses
    const existingCycle = opts.round ? undefined : undefined;
    const cycleId = (opts as any).cycleId ?? existingCycle ?? (restart || round === 1 ? uuid() : undefined);
    void cycleId;
    const analysisId = insertAnalysis(ctx, {
      sessionId,
      round,
      stage: opts.analysisRoundLabel !== undefined ? "answers_followup" : "analyze",
      engine,
      score,
      decision: decisionFinal,
      slots,
      ambiguities,
      questions,
      briefDraft: modelOutput.brief_draft ?? {},
      factors,
      forcedNoClarify,
      templateVersion,
      modelConfigId: modelCfg?.id ?? null,
      promptTokens,
      completionTokens,
      latencyMs,
    });

    const now = nowIso();
    if (decisionFinal === "ask") {
      ctx.db.run(
        "UPDATE sessions SET status = ?, prev_stable_status = NULL, error_code = NULL, clarify_round = ?, updated_at = ? WHERE id = ?",
        "clarifying",
        round,
        now,
        sessionId,
      );
      writeMessage(ctx, sessionId, "assistant", "analysis", { analysisId, round, score, engine, decision: "ask", knownSummary });
      writeMessage(ctx, sessionId, "assistant", "questions", { analysisId, questions });
      const row = getSessionRow(ctx, sessionId);
      const analysis = analysisRowToPublic(ctx.db.get<any>("SELECT * FROM analyses WHERE id = ?", analysisId));
      return { analysis, session: sessionRowToPublic(row, ctx) };
    }

    // decision = generate / generate_for_force → 合成 Brief
    const brief = mergeBrief({
      rawInput,
      analysis: { brief_draft: modelOutput.brief_draft, task: modelOutput.task, slots: Object.values(slots) },
      previousBrief: null,
      waves: opts.priorAnswers ?? [],
      lang: detectLang(rawInput),
    });
    // 语言：若模型给出 language 且明确 en
    const mlang = modelOutput.task?.language;
    if (mlang === "en") brief.lang = "en";
    const savedBrief = saveBrief(ctx, sessionId, brief);
    ctx.db.run(
      "UPDATE sessions SET status = ?, prev_stable_status = NULL, error_code = NULL, clarify_round = ?, analysis_round = ?, lang = ?, updated_at = ? WHERE id = ?",
      "ready",
      round,
      opts.round ? Math.max(sessionRow.analysis_round, 1) : 0,
      savedBrief.lang,
      now,
      sessionId,
    );
    writeMessage(ctx, sessionId, "assistant", "analysis", { analysisId, round, score, engine, decision: decisionFinal, knownSummary });
    writeMessage(ctx, sessionId, "assistant", "brief", { briefId: savedBrief.id, assumptions: savedBrief.assumptions });
    const row = getSessionRow(ctx, sessionId);
    const analysis = analysisRowToPublic(ctx.db.get<any>("SELECT * FROM analyses WHERE id = ?", analysisId));
    return { analysis, session: sessionRowToPublic(row, ctx), brief: savedBrief };
  } catch (e) {
    // 未预期的失败或用户取消：回到上一稳定态（draft），避免卡在处理态（E12）
    const row = ctx.db.get<any>("SELECT status, prev_stable_status, raw_input FROM sessions WHERE id = ?", sessionId);
    if (row && row.status === "analyzing") {
      const aborted = opts.signal?.aborted || (e instanceof LlmError && e.abortedByUser);
      const back = aborted ? "draft" : row.prev_stable_status || "draft";
      ctx.db.run(
        "UPDATE sessions SET status = ?, prev_stable_status = NULL, error_code = ?, updated_at = ? WHERE id = ?",
        back,
        aborted ? null : e instanceof AppError ? e.code : "INTERNAL",
        nowIso(),
        sessionId,
      );
    }
    throw e;
  }
}

function priorityOf(slot: string): number {
  return SLOT_CATALOG.find((s) => s.key === slot)?.priority ?? 99;
}

function isLocalBaseUrl(baseUrl: string): boolean {
  try {
    const h = new URL(baseUrl).hostname.toLowerCase();
    return h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]";
  } catch {
    return false;
  }
}

export function extractJsonFromText(text: string): any {
  let t = (text ?? "").trim();
  const m = /^```(?:json|JSON)?\s*\n([\s\S]*?)\n```\s*$/.exec(t);
  if (m) t = m[1].trim();
  try {
    return JSON.parse(t);
  } catch {
    const first = t.indexOf("{");
    const last = t.lastIndexOf("}");
    if (first >= 0 && last > first) return JSON.parse(t.slice(first, last + 1));
    throw new Error("JSON_PARSE_FAILED");
  }
}

// ---------------- 提交追问回答 ----------------

export interface SubmitAnswersInput {
  round: number;
  answers: AnswerInput[];
  extraNote?: string;
  /** 内部使用：来自对外 API（自动采用默认值） */
  autoSkipAll?: boolean;
}

export interface SubmitAnswersResult {
  decision: "ask" | "ready";
  round: number;
  analysis: Analysis;
  brief?: Brief;
  session: any;
}

export async function submitAnswers(ctx: AppContext, sessionId: string, input: SubmitAnswersInput): Promise<SubmitAnswersResult> {
  const sessionRow = getSessionRow(ctx, sessionId);
  const latestAnalysisRow = getLatestAnalysisRow(ctx, sessionId);
  if (!latestAnalysisRow) throw new AppError("SESSION_STATE_CONFLICT", "会话尚未分析");

  // 幂等：已处理过同一轮（或已完成）→ 返回当前稳定状态（F03-10）
  if (sessionRow.status !== "clarifying") {
    if (["ready", "reviewing", "generating", "revising"].includes(sessionRow.status)) {
      const brief = getBrief(ctx, sessionId) ?? undefined;
      const analysis = analysisRowToPublic(latestAnalysisRow);
      return { decision: "ready", round: input.round, analysis, brief, session: sessionRowToPublic(sessionRow, ctx) };
    }
    throw new AppError("SESSION_STATE_CONFLICT", "页面状态已变化，请刷新后重试");
  }
  if (Number(input.round) < Number(sessionRow.clarify_round)) {
    // F03-10 幂等：同一轮次已被处理（前端超时重试）→ 直接返回当前会话状态，不重复合并答案
    const analysis = analysisRowToPublic(latestAnalysisRow);
    const questionsNow = parseJson<Question[]>(latestAnalysisRow.questions_json, []);
    return {
      decision: "ask",
      round: Number(sessionRow.clarify_round),
      analysis: { ...analysis, questions: questionsNow },
      session: sessionRowToPublic(sessionRow, ctx),
    };
  }
  if (Number(input.round) !== Number(sessionRow.clarify_round)) {
    throw new AppError("VALIDATION_FAILED", "提交的轮次与当前追问轮次不一致");
  }
  const questions: Question[] = parseJson<Question[]>(latestAnalysisRow.questions_json, []);
  if (questions.length === 0) throw new AppError("SESSION_STATE_CONFLICT", "当前没有待回答的问题");

  const extraNote = String(input.extraNote ?? "").trim();
  if (extraNote.length > 300) throw new AppError("VALIDATION_FAILED", "补充说明最多 300 字");
  const rawAnswers: AnswerInput[] = Array.isArray(input.answers) ? input.answers : [];
  const answerMap = new Map<string, AnswerInput>();
  for (const a of rawAnswers) {
    if (!a || typeof a.questionId !== "string") throw new AppError("VALIDATION_FAILED", "回答格式不正确");
    if (!questions.some((q) => q.id === a.questionId)) throw new AppError("VALIDATION_FAILED", `问题 ${a.questionId} 不属于当前轮次`);
    answerMap.set(a.questionId, a);
  }
  const normalizedAnswers: AnswerInput[] = [];
  let anySkipped = false;
  let anyAnswered = false;
  for (const q of questions) {
    const a = answerMap.get(q.id) ?? (input.autoSkipAll ? { questionId: q.id, kind: "skip" as const } : undefined);
    if (!a) throw new AppError("VALIDATION_FAILED", "请回答或跳过所有问题");
    const kind = a.kind;
    if (!["option", "multiple", "text", "other", "skip"].includes(kind)) throw new AppError("VALIDATION_FAILED", "回答类型不正确");
    if (kind === "skip") {
      anySkipped = true;
      normalizedAnswers.push({ questionId: q.id, kind: "skip", value: "", otherText: "" });
      continue;
    }
    if (kind === "option") {
      const val = String(Array.isArray(a.value) ? (a.value[0] ?? "") : (a.value ?? "")).trim();
      const opt = q.options.find((o) => o.value === val);
      if (!opt) throw new AppError("VALIDATION_FAILED", `第 ${questions.indexOf(q) + 1} 题的选项不在可选范围内`);
      if (/^其他/.test(val)) {
        const otherText = String(a.otherText ?? "").trim();
        if (!otherText) throw new AppError("VALIDATION_FAILED", '选择了"其他"时请填写具体内容');
        if (otherText.length > 200) throw new AppError("VALIDATION_FAILED", '"其他"内容最多 200 字');
        normalizedAnswers.push({ questionId: q.id, kind: "other", value: "", otherText });
      } else {
        if (q.type === "multiple") {
          const values = String(a.value ?? "")
            .split(/[；;]/)
            .map((s) => s.trim())
            .filter(Boolean);
          normalizedAnswers.push({ questionId: q.id, kind: "multiple", values: values.length ? values : [val] });
        } else {
          normalizedAnswers.push({ questionId: q.id, kind: "option", value: val });
        }
        anyAnswered = true;
      }
      continue;
    }
    if (kind === "other") {
      const otherText = String(a.otherText ?? "").trim();
      if (!otherText) throw new AppError("VALIDATION_FAILED", '选择"其他"时请填写具体内容');
      if (otherText.length > 200) throw new AppError("VALIDATION_FAILED", '"其他"内容最多 200 字');
      normalizedAnswers.push({ questionId: q.id, kind: "other", value: "", otherText });
      anyAnswered = true;
      continue;
    }
    if (kind === "multiple") {
      const values = (Array.isArray(a.values) ? a.values : Array.isArray(a.value) ? (a.value as string[]) : [])
        .map((v) => String(v).trim())
        .filter(Boolean);
      if (values.length === 0) throw new AppError("VALIDATION_FAILED", "多选题至少选择一项或点击跳过");
      const allowed = new Set(q.options.map((o) => o.value));
      for (const v of values) if (!allowed.has(v)) throw new AppError("VALIDATION_FAILED", "多选项不在可选范围内");
      normalizedAnswers.push({ questionId: q.id, kind: "multiple", values });
      const otherText = String(a.otherText ?? "").trim();
      if (otherText) {
        if (otherText.length > 200) throw new AppError("VALIDATION_FAILED", "“其他”内容最多 200 字");
        normalizedAnswers.push({ questionId: q.id, kind: "other", value: "", otherText });
      }
      anyAnswered = true;
      continue;
    }
    // text
    const val = String(Array.isArray(a.value) ? a.value.join("\n") : (a.value ?? "")).trim();
    if (val.length > LIMITS.answerTextMax) throw new AppError("VALIDATION_FAILED", `文本回答最多 ${LIMITS.answerTextMax} 字`);
    if (!val) {
      anySkipped = true;
      normalizedAnswers.push({ questionId: q.id, kind: "skip", value: "" });
    } else {
      normalizedAnswers.push({ questionId: q.id, kind: "text", value: val });
      anyAnswered = true;
    }
  }
  if (!anyAnswered && !anySkipped) throw new AppError("VALIDATION_FAILED", "请至少回答一题或跳过");
  if (!anyAnswered && !anySkipped) throw new AppError("VALIDATION_FAILED", "至少回答 1 题，或点击全部跳过");

  // 迁移到 analyzing
  transition(ctx, sessionId, ["clarifying"], "analyzing");

  try {
    const round = Number(sessionRow.clarify_round);
    // 历史轮次答案（同一会话全部保留的 answers，按轮次升序）
    const priorWaves = loadAnswerWaves(ctx, sessionId);
    const currentWave: AnswersWave = { round, questions, answers: normalizedAnswers, extraNote };
    const allWaves = [...priorWaves, currentWave];

    // 基础 slots（来自 latestAnalysisRow.slots_json）
    const baseSlotsRaw: SlotState[] = parseJson<SlotState[]>(latestAnalysisRow.slots_json, []);
    const baseSlots: Record<string, SlotState> = {};
    for (const key of SLOT_KEYS) {
      const found = baseSlotsRaw.find((s) => s.key === key);
      baseSlots[key] = found ? { ...found } : { key, status: "missing", value: "", source: "none", note: "" };
    }
    const skippedKeys: string[] = [];
    for (const a of normalizedAnswers) {
      const q = questions.find((x) => x.id === a.questionId);
      if (!q) continue;
      if (a.kind === "skip") {
        skippedKeys.push(q.slot);
        if (baseSlots[q.slot].status === "missing")
          baseSlots[q.slot] = { ...baseSlots[q.slot], status: "partial", note: "用户跳过，采用默认值" };
        continue;
      }
      let val = "";
      if (a.kind === "multiple") val = (a.values ?? []).join("；");
      else if (a.kind === "other") val = String(a.otherText ?? "").trim();
      else if (a.kind === "text") val = String(Array.isArray(a.value) ? a.value.join("\n") : (a.value ?? "")).trim();
      else val = String(Array.isArray(a.value) ? a.value.join("；") : (a.value ?? "")).trim();
      if (val) {
        if (q.slot === "constraints" && baseSlots[q.slot].status === "confirmed" && baseSlots[q.slot].value) {
          baseSlots[q.slot] = { ...baseSlots[q.slot], value: `${baseSlots[q.slot].value}；${val}` };
        } else {
          baseSlots[q.slot] = { key: q.slot, status: "confirmed", value: val, source: "answer", note: "" };
        }
      }
    }
    const scoreRes = computeScore(baseSlots, { skippedKeys });
    const score = scoreRes.score;

    // 模型草稿（首轮）+ 参与的 brief
    const firstDraft = parseJson<AnalyzeModelOutput>(latestAnalysisRow.brief_draft_json, {
      task: { domain: "other", action: "create" },
      slots: [],
    } as any);
    const analysisTask = parseJson<any>(latestAnalysisRow.factors_json, {}).task ?? firstDraft.task;
    void analysisTask;
    const prevBrief = getBrief(ctx, sessionId);
    const mergedBrief = mergeBrief({
      rawInput: sessionRow.raw_input,
      analysis: { brief_draft: firstDraft.brief_draft, task: firstDraft.task },
      previousBrief: prevBrief,
      waves: allWaves,
      lang: detectLang(sessionRow.raw_input),
    });

    // 是否需要第二轮（§7.5 末尾）：首轮存在被跳过的关键槽位（goal / output_format）且合并后分数仍不足
    const skippedKeyQuestions = normalizedAnswers.filter((a) => {
      if (a.kind !== "skip") return false;
      const q = questions.find((x) => x.id === a.questionId);
      return !!q && (q.slot === "goal" || q.slot === "output_format");
    });
    const skippedCritical = skippedKeyQuestions.length > 0 && score < LIMITS.scoreGenerateThreshold;
    const hadHighAmbiguity =
      parseJson<Array<{ description?: string; options?: string[] }>>(latestAnalysisRow.ambiguities_json, [])
        .map((a) => ({ description: String(a.description ?? ""), options: (a.options ?? []).map(String) }))
        .filter((a) => a.description).length > 0;
    let needRound2 =
      round < LIMITS.maxClarifyRounds &&
      score < LIMITS.scoreGenerateThreshold &&
      (skippedCritical || (hadHighAmbiguity && extraNote.length < 8)) &&
      shouldAskSecondRound({
        round,
        questions,
        answers: normalizedAnswers,
        extraNote,
        brief: mergedBrief,
        slots: baseSlots,
        score,
        hadHighAmbiguity,
      });
    // 若没有任何被跳过的关键槽位且模型无歧义，则直接 ready（快速路径）
    if (needRound2) {
      const skippedSlots = new Set<string>();
      for (const a of normalizedAnswers) {
        if (a.kind === "skip") {
          const q = questions.find((x) => x.id === a.questionId);
          if (q) skippedSlots.add(q.slot);
        }
      }
      const secondRoundSlots = [...skippedSlots].filter((s) => s === "goal" || s === "output_format");
      // 尝试调用模型生成第二轮问题
      const modelCfg = resolveModelConfig(ctx, sessionRow.model_config_id);
      let secondQuestions: Question[] = [];
      let secondAnalysisId: string | null = null;
      let secondEngine: "llm" | "rule_fallback" = "rule_fallback";
      let secondTemplate: string | null = null;
      let secondTokens: { p: number | null; c: number | null } = { p: null, c: null };
      if (modelCfg && isModelUsable(modelCfg)) {
        const filled = ctx.templates.fill("analyze.v1", {
          raw_input: sessionRow.raw_input,
          round: "2",
          max_rounds: String(LIMITS.maxClarifyRounds),
          prior_answers_json: JSON.stringify(
            allWaves.map((w) => ({
              round: w.round,
              answers: w.answers.map((a) => ({
                question: w.questions.find((q) => q.id === a.questionId)?.question,
                answer: summarizeAnswer(a),
              })),
            })),
          ),
          precheck_json: JSON.stringify({ rules: precheck(sessionRow.raw_input).rules }),
          slot_catalog: SLOT_CATALOG_TEXT,
        });
        secondTemplate = `analyze.${filled.meta.version}`;
        try {
          const res = await ctx.llm.complete(
            modelCfg,
            {
              messages: [
                { role: "system", content: filled.system },
                { role: "user", content: filled.user },
              ],
              temperature: filled.meta.temperature,
              maxTokens: Math.min(filled.meta.max_output_tokens, 4096),
              json: true,
              timeoutMs: ctx.config.analyzeTimeoutMs,
            },
            "analyze",
          );
          secondTokens = { p: res.promptTokens, c: res.completionTokens };
          const output = extractJsonFromText(res.text) as AnalyzeModelOutput;
          secondEngine = "llm";
          // 更新模型草稿（第二轮 brief_draft 为底，保留首轮 assumptions）
          const policy = questionPolicy(output.questions ?? [], {
            round: 2,
            maxPerRound: LIMITS.maxRequestsSecondRound,
            slots: baseSlots,
            ambiguities: (output.ambiguities ?? [])
              .filter((a: any) => a && a.description)
              .map((a: any) => ({ description: String(a.description), options: Array.isArray(a.options) ? a.options.map(String) : [] })),
            decision: "ask",
            rawInput: sessionRow.raw_input,
            secondRoundAllowedSlots: secondRoundSlots,
          });
          secondQuestions = policy.questions;
          const usage = normalizeUsage(res.promptTokens, res.completionTokens, filled.system + filled.user, res.text);
          const pricing = getPricing(ctx.db, modelCfg.id);
          logApiCall(ctx.db, {
            purpose: "analyze",
            configId: modelCfg.id,
            provider: modelCfg.providerType,
            model: modelCfg.model,
            sessionId,
            latencyMs: res.latencyMs,
            promptTokens: usage.promptTokens,
            completionTokens: usage.completionTokens,
            usageEstimated: usage.usageEstimated,
            costEstimate: estimateCost(usage, pricing, usage.usageEstimated),
            currency: pricing?.currency ?? null,
            status: "ok",
          });
        } catch (e: any) {
          logApiCall(ctx.db, {
            purpose: "analyze",
            configId: modelCfg.id,
            provider: modelCfg.providerType,
            model: modelCfg.model,
            sessionId,
            latencyMs: 0,
            status: e?.code === "ABORTED" ? "aborted" : "error",
            errorCode: e?.code ?? "LLM_BAD_OUTPUT",
          });
          secondQuestions = [];
        }
      }
      if (secondQuestions.length === 0) {
        // 降级：只针对被跳过的关键槽位出 1–2 题，不重复原题
        for (const slot of secondRoundSlots.slice(0, LIMITS.maxRequestsSecondRound)) {
          const fb = FALLBACK_QUESTIONS[slot as SlotKey];
          if (!fb) continue;
          const orig = questions.find((q) => q.slot === slot);
          let questionText = fb.question;
          let def = fb.default;
          let options = fb.options.map((o) => ({ ...o }));
          if (slot === "goal") {
            questionText = "换个更具体的方式确认：这份内容最希望优先达到哪一个结果？";
            options = [
              { value: "把关键信息讲清楚，让人一看就懂（默认）", recommended: true },
              { value: "推动对方做出决定或给予支持", recommended: false },
              { value: "体现专业度与可信度", recommended: false },
              { value: "其他", recommended: false },
            ];
            def = options[0].value;
          } else if (slot === "output_format") {
            questionText = "内容最终会以什么形式交付或发布？";
            options = [
              { value: "Markdown 文档，便于复制使用（默认）", recommended: true },
              { value: "短列表或要点清单", recommended: false },
              { value: "表格", recommended: false },
              { value: "其他", recommended: false },
            ];
            def = options[0].value;
          }
          void orig;
          secondQuestions.push({
            id: `q_${slot}_r2_${secondQuestions.length + 1}`,
            slot,
            label: fb.label,
            question: questionText,
            type: fb.type,
            options,
            default: def,
            required: slot === "goal" || slot === "output_format",
            reason: fb.reason,
            placeholder: fb.placeholder,
          });
        }
      }
      secondQuestions.sort((a, b) => priorityOf(a.slot) - priorityOf(b.slot));
      secondQuestions = secondQuestions.slice(0, LIMITS.maxRequestsSecondRound);
      if (secondQuestions.length > 0) {
        const factors: Record<string, unknown> = {
          ruleHits: precheck(sessionRow.raw_input).rules,
          knownSummary: buildKnownSummary(sessionRow.raw_input, allWaves),
          scoreItems: scoreRes.items,
          afterRound: round,
        };
        secondAnalysisId = insertAnalysis(ctx, {
          sessionId,
          round: 2,
          stage: "answers_followup",
          engine: secondEngine,
          score,
          decision: "ask",
          slots: baseSlots,
          ambiguities: [],
          questions: secondQuestions,
          briefDraft: firstDraft.brief_draft ?? {},
          factors,
          templateVersion: secondTemplate,
          modelConfigId: modelCfg?.id ?? null,
          promptTokens: secondTokens.p,
          completionTokens: secondTokens.c,
        });
        writeMessage(ctx, sessionId, "user", "answers", {
          round,
          cycleId: latestAnalysisRow.stage,
          analysisId: latestAnalysisRow.id,
          answers: normalizedAnswers,
          extraNote,
        });
        writeMessage(ctx, sessionId, "assistant", "questions", { analysisId: secondAnalysisId, round: 2, questions: secondQuestions });
        // 注意：第二轮 ask 不再返回 validating，而是 clarifying（两轮上限）
        ctx.db.run(
          "UPDATE sessions SET status = 'clarifying', prev_stable_status = NULL, error_code = NULL, clarify_round = 2, analysis_round = 1, updated_at = ? WHERE id = ?",
          nowIso(),
          sessionId,
        );
        const row = getSessionRow(ctx, sessionId);
        const analysis = analysisRowToPublic(ctx.db.get<any>("SELECT * FROM analyses WHERE id = ?", secondAnalysisId));
        return { decision: "ask", round: 2, analysis, session: sessionRowToPublic(row, ctx) };
      }
      needRound2 = false;
    }

    // Ready：合并最终 Brief
    const finalBrief = mergeBrief({
      rawInput: sessionRow.raw_input,
      analysis: { brief_draft: firstDraft.brief_draft, task: firstDraft.task },
      previousBrief: prevBrief,
      waves: allWaves,
      lang: detectLang(sessionRow.raw_input),
    });
    finalBrief.version = (prevBrief?.version ?? 0) + 1;
    const savedBrief = saveBrief(ctx, sessionId, finalBrief);
    const factors: Record<string, unknown> = {
      ruleHits: precheck(sessionRow.raw_input).rules,
      knownSummary: buildKnownSummary(sessionRow.raw_input, allWaves),
      scoreItems: scoreRes.items,
      afterRound: round,
      merged: true,
    };
    const analysisId = insertAnalysis(ctx, {
      sessionId,
      round,
      stage: "answers_final",
      engine: "partial_rule",
      score,
      decision: "generate",
      slots: baseSlots,
      ambiguities: [],
      questions: [],
      briefDraft: firstDraft.brief_draft ?? {},
      factors,
    });
    writeMessage(ctx, sessionId, "user", "answers", { round, analysisId: latestAnalysisRow.id, answers: normalizedAnswers, extraNote });
    writeMessage(ctx, sessionId, "assistant", "brief", { briefId: savedBrief.id, assumptions: savedBrief.assumptions });
    ctx.db.run(
      "UPDATE sessions SET status = 'ready', prev_stable_status = NULL, error_code = NULL, analysis_round = ?, lang = ?, updated_at = ? WHERE id = ?",
      round,
      savedBrief.lang,
      nowIso(),
      sessionId,
    );
    const row = getSessionRow(ctx, sessionId);
    const analysis = analysisRowToPublic(ctx.db.get<any>("SELECT * FROM analyses WHERE id = ?", analysisId));
    return { decision: "ready", round, analysis, brief: savedBrief, session: sessionRowToPublic(row, ctx) };
  } catch (e) {
    const row = ctx.db.get<any>("SELECT status FROM sessions WHERE id = ?", sessionId);
    if (row && row.status === "analyzing") {
      // 降级为直接合并并 ready（E2/F03-11）：由上面的逻辑处理失败已尽量覆盖，这里兜底回到 clarifying
      ctx.db.run(
        "UPDATE sessions SET status = 'clarifying', prev_stable_status = NULL, error_code = ?, updated_at = ? WHERE id = ?",
        e instanceof AppError ? e.code : "INTERNAL",
        nowIso(),
        sessionId,
      );
    }
    throw e;
  }
}

function isModelUsable(cfg: LlmConfigInternal): boolean {
  if (cfg.providerType === "mock") return true;
  if (cfg.providerType === "openai_compat" && !cfg.apiKey && !isLocalBaseUrl(cfg.baseUrl)) return false;
  return true;
}

function summarizeAnswer(a: AnswerInput): string {
  if (a.kind === "skip") return "（跳过）";
  if (a.kind === "multiple") return (a.values ?? []).join("、");
  if (a.kind === "other") return String(a.otherText ?? "");
  return String(Array.isArray(a.value) ? a.value.join("、") : (a.value ?? ""));
}

/** 读取本会话当前的答案 wave（同一轮次重启后仅保留最新周期：按最新分析记录的 created_at 之后过滤 + 排除已被 restart 的消息） */
export function loadAnswerWaves(ctx: AppContext, sessionId: string): AnswersWave[] {
  const msgs = ctx.db.all<any>(
    "SELECT * FROM messages WHERE session_id = ? AND type IN ('answers','questions','analysis','system_note') ORDER BY created_at ASC, rowid ASC",
    sessionId,
  );
  // 找到最后一次 restart 的索引
  let lastRestart = -1;
  msgs.forEach((m, i) => {
    if (m.type === "system_note") {
      const c = parseJson<any>(m.content_json, {});
      if (c.restart) lastRestart = i;
    }
  });
  const cycles = msgs.slice(lastRestart + 1);
  const questionsByAnalysis = new Map<string, Question[]>();
  for (const m of cycles) {
    if (m.type === "questions") {
      const c = parseJson<any>(m.content_json, {});
      if (c.analysisId) questionsByAnalysis.set(c.analysisId, c.questions ?? []);
    }
  }
  const waves: AnswersWave[] = [];
  for (const m of cycles) {
    if (m.type !== "answers") continue;
    const c = parseJson<any>(m.content_json, {});
    const qs = questionsByAnalysis.get(c.analysisId) ?? [];
    waves.push({ round: Number(c.round ?? 1), questions: qs, answers: c.answers ?? [], extraNote: c.extraNote ?? "" });
  }
  return waves;
}

/** 对外 API / 自动跳过：对当前问题全部采用默认值 */
export function autoSkipAnswers(questions: Question[]): AnswerInput[] {
  return questions.map((q) => ({ questionId: q.id, kind: "skip" as const, value: "", otherText: "" }));
}

export { SLOT_LABELS, ACTION_CONFIRM_QUESTION, analysisRowToPublic, getLatestAnalysisRow };
export type { WarningItem, Session, Brief };
