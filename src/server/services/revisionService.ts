/** RevisionService：快捷操作与自然语言指令修改（revise.v1 → 校验 → mergeModules → 新版本）（§4.6、§6.3.5、§9.3.5） */
import { AppError } from "../../shared/errors";
import { LIMITS, CHANGE_TYPE_LABELS, QUICK_ACTIONS } from "../../shared/constants";
import { MODULE_KEYS, mergeModules, parsePrompt, type ModuleKey, type Scope } from "../../shared/structure";
import type { PromptVersion, SearchRun, WarningItem } from "../../shared/types";
import type { AppContext } from "../context";
import { nowIso, parseJson, uuid } from "../storage/db";
import { buildExternalContext, buildStructureSpec, briefForPrompt, validateCitations } from "../llm/promptAssembler";
import { resolveModelConfig, isConfigUsable, persistableModelConfigId } from "./settingsService";
import { getBrief, getSessionRow, getSession, transition, writeMessage } from "./sessionService";
import { createVersion, getVersion, scopeLabel } from "./versionService";
import { logApiCall, getPricing, estimateCost, normalizeUsage } from "../usage/usage";
import { searchForSession, rowToSearchRun } from "../search/searchService";
import { LlmError, extractJson } from "../llm/types";
import { precheck } from "../rules/engine";

export interface ReviseInput {
  baseVersionId: string;
  type: "quick_action" | "instruction";
  action?: string;
  scope?: Scope;
  targetLang?: string | null;
  instruction?: string | null;
  /** 连续澄清计数（1 或 2，由前端在失败后累加；服务端同时用 instruction 前缀计数兜底） */
  clarifyAttempt?: number;
  /** 本次不联网（临时开关或指令包含"不要联网/不要用搜索结果"） */
  noSearch?: boolean;
  /** 重新搜索（忽略已有 search_run） */
  searchRetry?: boolean;
  /** 复用指定 search run（来自来源面板"用这次资料重新生成"） */
  reuseSearchRunId?: string | null;
  /** 对外 API 等内部调用：不要求 reviewing 状态时的特殊处理 */
  emitter?: unknown;
}

export interface ReviseResult {
  decision: "applied" | "clarify";
  version?: PromptVersion;
  session: any;
  clarify?: { question: string; attempt: number };
  searchRun?: SearchRun | null;
  warnings?: WarningItem[];
}

const QUICK_ACTION_SET = new Set(["enrich", "strengthen", "simplify", "rephrase", "proofread", "translate", "complete"]);

const NO_SEARCH_INSTRUCTION_RE = /(不要联网|不联网|不要搜索|不要用搜索结果|别搜索|不用外部资料|不要引用外部来源|禁用搜索)/;

export async function reviseSession(ctx: AppContext, sessionId: string, input: ReviseInput): Promise<ReviseResult> {
  const sessionRow = getSessionRow(ctx, sessionId);
  if (sessionRow.status !== "reviewing") throw new AppError("SESSION_STATE_CONFLICT", "页面状态已变化，请刷新后重试");
  if (!input.baseVersionId || input.baseVersionId !== sessionRow.current_version_id) {
    throw new AppError("VERSION_CONFLICT", "内容已在别处更新，请载入最新版本", { currentVersionId: sessionRow.current_version_id });
  }
  const base = getVersion(ctx, sessionId, sessionRow.current_version_id);
  const brief = getBrief(ctx, sessionId);
  const modelCfg = resolveModelConfig(ctx, sessionRow.model_config_id);
  if (!modelCfg || !isConfigUsable(ctx, modelCfg)) {
    throw new AppError("LLM_NOT_CONFIGURED");
  }

  // 参数校验
  const type = input.type;
  let action: string | null = null;
  let instruction: string | null = null;
  let targetLang: string | null = null;
  let scope: Scope = input.scope?.mode === "module" ? { mode: "module", keys: input.scope.keys } : { mode: "all" };

  if (type === "quick_action") {
    action = String(input.action ?? "");
    if (!QUICK_ACTION_SET.has(action)) throw new AppError("VALIDATION_FAILED", "不支持的修改操作");
    if (action === "translate") {
      if (input.targetLang !== "en" && input.targetLang !== "zh-CN") throw new AppError("VALIDATION_FAILED", "请选择翻译目标语言");
      if (input.targetLang === base.lang) throw new AppError("VALIDATION_FAILED", "目标语言与当前提示词语言相同");
      targetLang = input.targetLang;
      scope = { mode: "all" };
    }
    if (action === "complete") {
      const needs = base.incomplete || /（待补充/.test(base.contentMd);
      if (!needs) throw new AppError("VALIDATION_FAILED", "当前版本完整，无需补全");
      scope = { mode: "all" };
    }
    if (scope.mode === "module") {
      const keys = [...new Set(scope.keys.filter((k): k is ModuleKey => MODULE_KEYS.includes(k as ModuleKey)))];
      if (keys.length === 0) throw new AppError("VALIDATION_FAILED", "请选择至少一个有效模块");
      scope = { mode: "module", keys };
    }
  } else if (type === "instruction") {
    instruction = String(input.instruction ?? "").trim();
    if (instruction.length < 1 || instruction.length > LIMITS.instructionMax)
      throw new AppError("VALIDATION_FAILED", `修改指令需为 1–${LIMITS.instructionMax} 字`);
    if (scope.mode === "module") {
      const keys = [...new Set(scope.keys.filter((k): k is ModuleKey => MODULE_KEYS.includes(k as ModuleKey)))];
      if (keys.length === 0) throw new AppError("VALIDATION_FAILED", "请选择至少一个有效模块");
      scope = { mode: "module", keys };
      action = "instruction";
    } else {
      scope = { mode: "all" };
      action = "instruction";
    }
  } else {
    throw new AppError("VALIDATION_FAILED", "不支持的修改类型");
  }

  // 迁移到 revising
  transition(ctx, sessionId, ["reviewing"], "revising");
  let searchRun: SearchRun | null = null;
  const searchWarnings: WarningItem[] = [];
  try {
    const pre = precheck(sessionRow.raw_input);
    const noSearchByInstruction = type === "instruction" && instruction ? NO_SEARCH_INSTRUCTION_RE.test(instruction) : false;
    const noSearch = !!input.noSearch || noSearchByInstruction || pre.noSearchRequested;
    const searchWanted = !!sessionRow.search_enabled && !noSearch;
    let externalContext = "";
    let searchSummary: SearchRun | null = null;

    if (!searchWanted && searchByInstruction(instruction, sessionRow.search_enabled)) {
      searchWarnings.push({ code: "SEARCH_SKIPPED_BY_USER", message: "本次修改未使用联网搜索" });
    }

    if (searchWanted) {
      let reused: SearchRun | null = null;
      if (!input.searchRetry) {
        const reuseId = input.reuseSearchRunId || base.searchRunId;
        if (reuseId) {
          const row = ctx.db.get<any>("SELECT * FROM search_runs WHERE id = ? AND session_id = ?", reuseId, sessionId);
          if (row && row.status === "done") reused = rowToSearchRun(row);
        }
      }
      if (reused && reused.sources.length > 0) {
        searchSummary = reused;
      } else {
        const sr = await searchForSession(ctx, {
          sessionId,
          stage: "revise",
          rawInput: sessionRow.raw_input,
          brief,
          currentPrompt: base.contentMd,
          lang: base.lang,
        });
        for (const w of sr.warnings) searchWarnings.push(w);
        if (sr.status === "done" && sr.sources.length > 0) {
          const row = ctx.db.get<any>("SELECT * FROM search_runs WHERE id = ?", sr.runId);
          if (row) searchSummary = rowToSearchRun(row);
        }
      }
      if (searchSummary && searchSummary.sources.length > 0) {
        const ec = buildExternalContext({ sources: searchSummary.sources });
        externalContext = ec.text;
        if (ec.truncated) searchWarnings.push({ code: "SEARCH_CONTEXT_TRUNCATED", message: "外部资料超过长度限制，已按顺序截断" });
        searchRun = searchSummary;
      }
    }

    // 组装 revise.v1
    const scopeStr = scope.mode === "all" ? "all" : `module:${scope.keys.join(",")}`;
    const lastVersion = ctx.db.get<any>(
      "SELECT content_md FROM prompt_versions WHERE session_id = ? AND version_no = ?",
      sessionId,
      base.versionNo - 1,
    );
    const filled = ctx.templates.fill("revise.v1", {
      raw_input: sessionRow.raw_input,
      brief_json: brief ? briefForPrompt(brief) : "{}",
      current_prompt: base.contentMd,
      operation: action ?? "instruction",
      scope: scopeStr,
      target_lang: targetLang ?? "",
      instruction: instruction ?? "",
      changed_hint: lastVersion?.content_md ?? "",
      structure_spec: buildStructureSpec(base.lang),
      external_context: externalContext,
    });

    // 调用模型（失败重试 1 次；输出不合法重试 1 次）
    let parsedOut: any = null;
    let lastErr: unknown = null;
    let attemptUsage: { p: number | null; c: number | null } = { p: null, c: null };
    let llmLatency = 0;
    for (let attempt = 0; attempt < 2; attempt++) {
      const t0 = Date.now();
      try {
        const res = await ctx.llm.complete(
          modelCfg,
          {
            messages: [
              { role: "system", content: filled.system },
              { role: "user", content: filled.user },
            ],
            temperature: action === "translate" ? 0.2 : 0.5,
            maxTokens: Math.min(4096, modelCfg.maxTokens || 4096),
            json: true,
            timeoutMs: ctx.config.reviseTimeoutMs,
          },
          "revise",
        );
        llmLatency += Date.now() - t0;
        attemptUsage = { p: res.promptTokens, c: res.completionTokens };
        const json = extractJson(res.text);
        if (!json || typeof json !== "object" || !Array.isArray(json.changes)) throw new LlmError("LLM_BAD_OUTPUT", "missing changes");
        parsedOut = json;
        lastErr = null;
        break;
      } catch (e) {
        llmLatency += Date.now() - t0;
        lastErr = e;
        if (
          e instanceof LlmError &&
          [
            "LLM_AUTH_FAILED",
            "LLM_FORBIDDEN",
            "LLM_MODEL_NOT_FOUND",
            "LLM_RATE_LIMITED",
            "LLM_TIMEOUT",
            "LLM_UPSTREAM_ERROR",
            "LLM_NETWORK_ERROR",
            "CONTENT_BLOCKED",
            "ABORTED",
          ].includes(e.code)
        )
          break;
      }
    }

    const pricing = getPricing(ctx.db, modelCfg.id);
    const usage = normalizeUsage(attemptUsage.p, attemptUsage.c, filled.system + filled.user, parsedOut ? JSON.stringify(parsedOut) : "");
    const cost = estimateCost(usage, pricing, usage.usageEstimated);

    if (!parsedOut) {
      const code = lastErr instanceof LlmError ? lastErr.code : "LLM_BAD_OUTPUT";
      logApiCall(ctx.db, {
        purpose: "revise",
        configId: modelCfg.id,
        provider: modelCfg.providerType,
        model: modelCfg.model,
        sessionId,
        latencyMs: llmLatency,
        status: "error",
        errorCode: code,
        costEstimate: cost,
        currency: pricing?.currency ?? null,
      });
      return failBack(ctx, sessionId, code);
    }

    const summaryRaw = String(parsedOut.summary ?? "").trim();
    const summary = (summaryRaw || "已完成修改").slice(0, 80);
    const needClarify = parsedOut.need_clarify === true;
    if (needClarify && type === "instruction") {
      logApiCall(ctx.db, {
        purpose: "revise",
        configId: modelCfg.id,
        provider: modelCfg.providerType,
        model: modelCfg.model,
        sessionId,
        latencyMs: llmLatency,
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
        costEstimate: cost,
        currency: pricing?.currency ?? null,
        status: "ok",
      });
      // 连续澄清计数：同一句指令连续无法执行时最多澄清 2 次；换说法后重新计数（F09-06 / §9.3.5）
      const last = lastClarify(ctx, sessionId);
      const prev = last && last.instruction === instruction ? last.attempt : 0;
      const attempt = prev + 1;
      if (attempt > LIMITS.maxClarifyRounds) {
        return failBack(ctx, sessionId, "LLM_BAD_OUTPUT", "还是没太理解这条修改要求，可以换个说法，或直接手动编辑", {
          suggestManualEdit: true,
        });
      }
      const question = String(parsedOut.clarify_question ?? "").slice(0, 80) || "能再具体描述一下你想怎么改吗？";
      // 澄清不产生版本：把会话状态从 revising 还原为 reviewing（版本指针不变）
      ctx.db.run(
        "UPDATE sessions SET status = 'reviewing', prev_stable_status = NULL, error_code = NULL, updated_at = ? WHERE id = ?",
        nowIso(),
        sessionId,
      );
      writeMessage(ctx, sessionId, "assistant", "revision_clarify", { question, attempt, instruction });
      return { decision: "clarify", clarify: { question, attempt }, session: getSession(ctx, sessionId) };
    }

    // mergeModules（§6.3.5 / F08-02/03/04）
    let lang: "zh-CN" | "en" = base.lang;
    if (action === "translate" && targetLang) lang = targetLang as "zh-CN" | "en";
    const changes = (parsedOut.changes ?? []).map((c: any) => ({
      key: String(c?.key ?? ""),
      title: String(c?.title ?? ""),
      body: String(c?.body ?? ""),
    }));
    // 全量操作（非 translate）若未返回全部模块也允许：未返回的沿用 base（F08-02/03 兼容）
    const mergeLang = lang;
    const merged = mergeModules(base.contentMd, changes, scope, { lang: mergeLang });
    const allWarnings: WarningItem[] = [...searchWarnings, ...merged.warnings.map((w) => ({ code: w.code, message: w.message }))];

    // 翻译：若 8 模块标题为标准英文标题（任何方式），最终使用标准标题
    let changedModules = merged.changedModules;
    if (action === "translate") {
      const parsedNew = parsePrompt(merged.contentMd);
      const present = new Set(parsedNew.modules.map((m) => m.key));
      changedModules = MODULE_KEYS.filter((k) => present.has(k));
      if (changedModules.length === 0) changedModules = [...MODULE_KEYS];
    }
    // 8 模块缺失检查（仅校验齐全与非空）
    const finalParsed = parsePrompt(merged.contentMd);
    const missing = MODULE_KEYS.filter((k) => !finalParsed.modules.some((m) => m.key === k));
    if (missing.length > 0) {
      logApiCall(ctx.db, {
        purpose: "revise",
        configId: modelCfg.id,
        provider: modelCfg.providerType,
        model: modelCfg.model,
        sessionId,
        latencyMs: llmLatency,
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
        costEstimate: cost,
        currency: pricing?.currency ?? null,
        status: "error",
        errorCode: "LLM_BAD_OUTPUT",
      });
      return failBack(ctx, sessionId, "LLM_BAD_OUTPUT", "AI 返回的结果缺少模块，未产生新版本，请重试");
    }

    // 引用校验（若使用外部资料）
    const finalContent = merged.contentMd;
    if (searchRun && searchRun.sources.length > 0) {
      const cv = validateCitations(finalContent, searchRun.sources);
      for (const w of cv.warnings) if (!allWarnings.some((x) => x.code === w.code && x.message === w.message)) allWarnings.push(w);
    }

    // 无实质修改
    let summaryFinal = summary;
    if (changedModules.length === 0) {
      summaryFinal = summaryRaw ? `${summary}（本次未产生内容变化）` : "本次未产生内容变化";
    }
    const note = type === "quick_action" ? `${quickActionLabel(action!)}：${scopeLabel(scope, base.lang)}` : summaryFinal.slice(0, 120);

    logApiCall(ctx.db, {
      purpose: "revise",
      configId: modelCfg.id,
      provider: modelCfg.providerType,
      model: modelCfg.model,
      sessionId,
      latencyMs: llmLatency,
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      usageEstimated: usage.usageEstimated,
      costEstimate: cost,
      currency: pricing?.currency ?? null,
      status: "ok",
    });

    const version = createVersion(ctx, {
      sessionId,
      parentVersionId: base.id,
      baseVersionId: base.id,
      source: type === "quick_action" ? "quick_action" : "instruction",
      changeType: (type === "quick_action" ? action : "instruction") as any,
      action,
      instruction: type === "instruction" ? instruction : null,
      targetLang,
      scope,
      contentMd: finalContent,
      changedModules,
      summary: summaryFinal,
      note,
      warnings: allWarnings,
      incomplete: false,
      isPartial: false,
      searchRunId: searchRun?.id ?? base.searchRunId ?? null,
      briefId: brief?.id ?? null,
      templateVersion: `revise.${filled.meta.version}`,
      modelConfigId: persistableModelConfigId(modelCfg),
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      latencyMs: llmLatency,
      lang,
    });
    // 清除本轮的澄清计数
    ctx.db.run("DELETE FROM messages WHERE session_id = ? AND type = 'revision_clarify'", sessionId);
    writeMessage(ctx, sessionId, "assistant", "revision", {
      versionId: version.id,
      versionNo: version.versionNo,
      type,
      action,
      changedModules,
      summary: summaryFinal,
    });
    if (searchRun) writeMessage(ctx, sessionId, "system", "search", { runId: searchRun.id, status: "done", versionId: version.id });

    // 记录采纳统计（异步语义，失败忽略）
    try {
      ctx.db.run(
        "INSERT INTO qa_stats (id, session_id, action_type, base_version_id, accepted, created_at) VALUES (?,?,?,?,?,?)",
        uuid(),
        sessionId,
        action ?? "instruction",
        base.id,
        0,
        nowIso(),
      );
    } catch {
      /* ignore */
    }

    return { decision: "applied", version, session: getSession(ctx, sessionId), searchRun, warnings: allWarnings };
  } catch (e) {
    if (e instanceof AppError && e.code === "LLM_BAD_OUTPUT") throw e;
    return failBack(
      ctx,
      sessionId,
      e instanceof LlmError ? e.code : e instanceof AppError ? e.code : "LLM_UPSTREAM_ERROR",
      e instanceof Error ? e.message : undefined,
    );
  }
}

function searchByInstruction(instruction: string | null, enabled: boolean): boolean {
  return enabled && !!instruction && NO_SEARCH_INSTRUCTION_RE.test(instruction);
}

function quickActionLabel(action: string): string {
  return QUICK_ACTIONS.find((q) => q.action === action)?.label ?? CHANGE_TYPE_LABELS[action] ?? action;
}

function lastClarify(ctx: AppContext, sessionId: string): { attempt: number; instruction: string } | null {
  const row = ctx.db.get<any>(
    "SELECT content_json FROM messages WHERE session_id = ? AND type = 'revision_clarify' ORDER BY created_at DESC, rowid DESC LIMIT 1",
    sessionId,
  );
  if (!row) return null;
  const c = parseJson<any>(row.content_json, {});
  return { attempt: Number(c.attempt ?? 0), instruction: String(c.instruction ?? "") };
}

function failBack(ctx: AppContext, sessionId: string, code: string, message?: string, details?: Record<string, unknown>): never {
  ctx.db.run(
    "UPDATE sessions SET status = 'reviewing', prev_stable_status = NULL, error_code = ?, updated_at = ? WHERE id = ?",
    code,
    nowIso(),
    sessionId,
  );
  throw new AppError(code, message, details);
}
