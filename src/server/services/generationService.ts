/** GenerationService：generate.v1 → 流式生成 → 结构校验/修复 → 创建版本 → reviewing（§4.4、§9.3.4、§9.3.18） */
import { AppError } from "../../shared/errors";
import { LIMITS } from "../../shared/constants";
import {
  MODULE_KEYS,
  MODULE_TITLES_ZH,
  MODULE_TITLES_EN,
  parsePrompt,
  serializePrompt,
  standardTitle,
  validateStructure,
  type ModuleKey,
  type ParsedPrompt,
} from "../../shared/structure";
import type { Brief, PromptVersion, SearchRun, WarningItem } from "../../shared/types";
import type { AppContext } from "../context";
import { nowIso, parseJson, uuid } from "../storage/db";
import {
  buildExternalContext,
  buildStructureSpec,
  buildTaskGuidance,
  buildTitleMap,
  briefForPrompt,
  validateCitations,
} from "../llm/promptAssembler";
import { resolveModelConfig, isConfigUsable, persistableModelConfigId } from "./settingsService";
import { getBrief, getSessionRow, transition, writeMessage } from "./sessionService";
import { createVersion, getLatestVersion } from "./versionService";
import { logApiCall, getPricing, estimateCost, normalizeUsage } from "../usage/usage";
import { searchForSession, rowToSearchRun } from "../search/searchService";
import { LlmError, type LlmConfigInternal } from "../llm/types";
import { precheck } from "../rules/engine";

export interface SseEmitter {
  send(event: string, data: unknown): void;
  closed(): boolean;
  onClose(cb: () => void): void;
}

export interface GenerateInput {
  sessionId: string;
  mode: "initial" | "regenerate";
  briefId?: string;
  /** 重新生成时强制重新检索（F15-11） */
  searchRetry?: boolean;
  /** 复用已有 search_run（如手动检索后的"用这次资料重新生成"） */
  reuseSearchRunId?: string;
  /** 跳过联网搜索（本次） */
  noSearch?: boolean;
  /** 内部：对外 API 非流式与已有搜索来源直接注入 */
  presetSearchRunId?: string;
  emitter: SseEmitter;
}

export interface GenerateResult {
  version: PromptVersion;
  session: any;
  searchRun: SearchRun | null;
  finishReason: string;
  usage: { promptTokens: number; completionTokens: number; latencyMs: number };
}

/** 从答案 waves 生成 answers_json（generate 变量） */
function buildAnswersJson(ctx: AppContext, sessionId: string): string {
  const msgs = ctx.db.all<any>(
    "SELECT type, content_json FROM messages WHERE session_id = ? AND type IN ('questions','answers','system_note') ORDER BY created_at ASC, rowid ASC",
    sessionId,
  );
  let lastRestart = -1;
  msgs.forEach((m, i) => {
    if (m.type === "system_note" && parseJson<any>(m.content_json, {}).restart) lastRestart = i;
  });
  const cycles = msgs.slice(lastRestart + 1);
  const qMap = new Map<string, any[]>();
  for (const m of cycles) {
    if (m.type === "questions") {
      const c = parseJson<any>(m.content_json, {});
      if (c.analysisId) qMap.set(c.analysisId, c.questions ?? []);
    }
  }
  const out: any[] = [];
  for (const m of cycles) {
    if (m.type !== "answers") continue;
    const c = parseJson<any>(m.content_json, {});
    for (const a of c.answers ?? []) {
      const q = (qMap.get(c.analysisId) ?? []).find((x: any) => x.id === a.questionId);
      if (!q) continue;
      let answer = "";
      if (a.kind === "skip") answer = `（跳过，采用默认：${q.default}）`;
      else if (a.kind === "multiple") answer = (a.values ?? []).join("；");
      else if (a.kind === "other") answer = a.otherText ?? "";
      else answer = String(Array.isArray(a.value) ? a.value.join("；") : (a.value ?? ""));
      out.push({ round: c.round, question: q.question, slot: q.slot, answer, skipped: a.kind === "skip" });
    }
  }
  return JSON.stringify(out);
}

function effectiveBriefLang(ctx: AppContext, sessionId: string, brief: Brief): "zh-CN" | "en" {
  const row = getSessionRow(ctx, sessionId);
  if (row.lang === "en") return "en";
  if (brief.lang === "en") return "en";
  return "zh-CN";
}

function errorFromLlm(e: unknown): AppError {
  if (e instanceof AppError) return e;
  if (e instanceof LlmError) {
    return new AppError(e.code === "LLM_MODEL_NOT_FOUND" ? "LLM_MODEL_NOT_FOUND" : e.code, undefined, { retryable: e.retryable });
  }
  return new AppError("LLM_UPSTREAM_ERROR", e instanceof Error ? e.message : String(e));
}

/**
 * 生成提示词主流程（SSE）。
 * 注意：调用前已完成状态校验/迁移的方式有两种：
 *  - HTTP 路由先校验并调用 beginGenerate() 迁移状态，再调用 runGenerate()
 *  - 或直接调用 generatePrompt()（内部完成迁移）
 */
export function beginGenerate(ctx: AppContext, sessionId: string, mode: "initial" | "regenerate"): any {
  const row = getSessionRow(ctx, sessionId);
  const from = mode === "initial" ? ["ready"] : ["reviewing"];
  if (!from.includes(row.status)) throw new AppError("SESSION_STATE_CONFLICT", "页面状态已变化，请刷新后重试");
  const brief = getBrief(ctx, sessionId);
  if (!brief) throw new AppError("SESSION_STATE_CONFLICT", "需求简报不存在，请重新分析");
  transition(ctx, sessionId, from, "generating");
  return { sessionRow: row, brief };
}

export async function runGenerate(ctx: AppContext, input: GenerateInput): Promise<GenerateResult> {
  const { sessionId, mode, emitter } = input;
  const sessionRow = ctx.db.get<any>("SELECT * FROM sessions WHERE id = ?", sessionId);
  if (!sessionRow) throw new AppError("NOT_FOUND", "会话不存在");
  const brief = getBrief(ctx, sessionId);
  if (!brief) throw new AppError("SESSION_STATE_CONFLICT", "需求简报不存在，请重新分析");

  const modelCfg = resolveModelConfig(ctx, sessionRow.model_config_id);
  if (!modelCfg || !isConfigUsable(ctx, modelCfg)) {
    // 回到原状态
    ctx.db.run(
      "UPDATE sessions SET status = ?, prev_stable_status = NULL, error_code = ?, updated_at = ? WHERE id = ?",
      mode === "initial" ? "ready" : "reviewing",
      "LLM_NOT_CONFIGURED",
      nowIso(),
      sessionId,
    );
    throw new AppError("LLM_NOT_CONFIGURED");
  }
  const baseLang = effectiveBriefLang(ctx, sessionId, brief);
  const baseVersion = mode === "regenerate" ? getLatestVersion(ctx, sessionId) : null;
  const startedAll = Date.now();

  const abortAc = new AbortController();
  ctx.activeAborts.add(abortAc);
  let clientClosed = false;
  let savedPartial = false;
  let finalVersion: PromptVersion | null = null;
  let finalSearchRun: SearchRun | null = null;
  let sentDone = false;
  emitter.onClose(() => {
    clientClosed = true;
    abortAc.abort();
  });

  const warnings: WarningItem[] = [];
  try {
    const nextNo =
      Number(ctx.db.get<{ m: number | null }>("SELECT MAX(version_no) AS m FROM prompt_versions WHERE session_id = ?", sessionId)?.m ?? 0) +
      1;

    // 1. 联网搜索（路径 A；用户拒绝联网时跳过，§6.6.4 / §7.8）
    const pre = precheck(sessionRow.raw_input);
    const searchWanted = !!sessionRow.search_enabled && !input.noSearch && !pre.noSearchRequested;
    let externalContext = "";
    let externalTruncated = false;

    // 复用已有 search run（手动检索后的"用这次资料重新生成"）
    let reusedSearchRunId: string | null = null;
    if (searchWanted && !input.searchRetry) {
      if (input.reuseSearchRunId || input.presetSearchRunId) {
        reusedSearchRunId = (input.reuseSearchRunId || input.presetSearchRunId) as string;
      } else if (mode === "regenerate" && baseVersion?.searchRunId) {
        reusedSearchRunId = baseVersion.searchRunId;
      }
      if (reusedSearchRunId) {
        const row = ctx.db.get<any>("SELECT * FROM search_runs WHERE id = ? AND session_id = ?", reusedSearchRunId, sessionId);
        if (row && row.status === "done") {
          const run = rowToSearchRun(row);
          if (run.sources.length > 0) {
            const ec = buildExternalContext({ sources: run.sources });
            externalContext = ec.text;
            externalTruncated = ec.truncated;
            finalSearchRun = run;
          }
        } else {
          reusedSearchRunId = null;
        }
      }
    }

    emitter.send("meta", {
      streamId: uuid(),
      versionNo: nextNo,
      model: modelCfg.model,
      provider: modelCfg.providerType,
      searchEnabled: searchWanted,
      searchPlanned: searchWanted && !reusedSearchRunId,
      queries: reusedSearchRunId && finalSearchRun ? finalSearchRun.queries.map((q) => q.query) : undefined,
    });

    if (searchWanted && !reusedSearchRunId) {
      // 配额/无配置/失败不阻断（E13–E16）
      const plannedHint = pre.timeKeywords.slice(0, 3);
      let sr: Awaited<ReturnType<typeof searchForSession>> | null = null;
      try {
        sr = await searchForSession(ctx, {
          sessionId,
          stage: "generate",
          rawInput: sessionRow.raw_input,
          brief,
          lang: baseLang,
          signal: abortAc.signal,
          onPlanned: (p) => emitter.send("search_start", p),
          onProgress: (p) => emitter.send("search_progress", { runId: sr?.runId ?? "", ...p }),
        });
      } catch {
        sr = null;
      }
      if (sr) {
        emitter.send("search_done", {
          runId: sr.runId,
          status: sr.status,
          sources: sr.sources,
          queries: sr.queries,
          warnings: sr.warnings,
          resultsCount: sr.resultsCount,
          cacheHit: sr.cacheHit,
          latencyMs: sr.latencyMs,
          errorCode: sr.errorCode,
        });
        for (const w of sr.warnings) {
          if (!warnings.some((x) => x.code === w.code)) warnings.push(w);
        }
        if (sr.status === "done" && sr.sources.length > 0) {
          const ec = buildExternalContext({ sources: sr.sources });
          externalContext = ec.text;
          externalTruncated = ec.truncated;
          if (ec.truncated) warnings.push({ code: "SEARCH_CONTEXT_TRUNCATED", message: "外部资料超过长度限制，已按顺序截断" });
          // 回填本次生成关联的 search_run（用于版本 searchRunId、来源面板与引用校验）
          const srRow = ctx.db.get<any>("SELECT * FROM search_runs WHERE id = ?", sr.runId);
          if (srRow) finalSearchRun = rowToSearchRun(srRow);
          else
            finalSearchRun = {
              id: sr.runId,
              sessionId,
              stage: "generate",
              versionId: null,
              provider: sr.provider,
              status: "done",
              queries: sr.queries,
              sources: sr.sources,
              resultsCount: sr.resultsCount,
              cacheHit: sr.cacheHit,
              latencyMs: sr.latencyMs,
              errorCode: null,
              warnings: sr.warnings,
              createdAt: nowIso(),
            };
        } else if (sr.status === "failed" || sr.errorCode) {
          // 失败：search_run_id 记录本次失败的检索（来源面板显示“此次未获取到资料”）
          const srRow = ctx.db.get<any>("SELECT * FROM search_runs WHERE id = ?", sr.runId);
          if (srRow) finalSearchRun = rowToSearchRun(srRow);
        }
        void plannedHint;
      } else {
        emitter.send("search_done", {
          runId: "",
          status: "failed",
          sources: [],
          warnings: [{ code: "SEARCH_FAILED", message: "联网搜索失败，已跳过外部资料" }],
        });
        warnings.push({ code: "SEARCH_FAILED", message: "联网搜索失败，已跳过外部资料" });
      }
    } else if (reusedSearchRunId && finalSearchRun) {
      emitter.send("search_done", {
        runId: finalSearchRun.id,
        status: "done",
        sources: finalSearchRun.sources,
        warnings: [],
        reused: true,
      });
      if (externalTruncated) warnings.push({ code: "SEARCH_CONTEXT_TRUNCATED", message: "外部资料超过长度限制，已按顺序截断" });
    } else if (!!sessionRow.search_enabled && !input.noSearch && pre.noSearchRequested) {
      warnings.push({ code: "SEARCH_SKIPPED_BY_USER", message: "用户要求不联网，本次未使用外部资料" });
    }

    // 2. 组装 generate.v1
    const filled = ctx.templates.fill("generate.v1", {
      raw_input: sessionRow.raw_input,
      answers_json: buildAnswersJson(ctx, sessionId),
      brief_json: briefForPrompt(brief),
      structure_spec: buildStructureSpec(baseLang),
      task_guidance: buildTaskGuidance(brief.task.domain, brief.task.action, baseLang),
      lang: baseLang,
      title_map_json: buildTitleMap(baseLang),
      external_context: externalContext,
    });
    const sysMsg = filled.system;
    const userMsg = filled.user;
    const tplVersion = `generate.${filled.meta.version}`;
    const temperature = 0.7;
    const maxTokens = Math.max(3000, Math.min(4096, modelCfg.maxTokens || 4096));

    // 3. 流式调用（首字超时重试 1 次；总超时 180s）
    let fullText = "";
    let promptTokens: number | null = null;
    let completionTokens: number | null = null;
    let finishReason = "stop";
    let firstTokenMs: number | null = null;
    let llmError: unknown = null;
    const firstTokenTimeout = ctx.config.generateFirstTokenTimeoutMs;
    const totalTimeout = ctx.config.generateTotalTimeoutMs;

    const attemptStream = async (): Promise<{ ok: boolean; error?: unknown }> => {
      let gotAny = false;
      let gotFirst = false;
      const attemptAc = new AbortController();
      const onOuterAbort = () => attemptAc.abort();
      abortAc.signal.addEventListener("abort", onOuterAbort);
      let firstTimer: ReturnType<typeof setTimeout> | null = null;
      let totalTimer: ReturnType<typeof setTimeout> | null = null;
      let timedOut: "first" | "total" | null = null;
      if (firstTokenTimeout > 0) {
        firstTimer = setTimeout(() => {
          if (!gotFirst) {
            timedOut = "first";
            attemptAc.abort();
          }
        }, firstTokenTimeout);
      }
      if (totalTimeout > 0) {
        totalTimer = setTimeout(() => {
          timedOut = "total";
          attemptAc.abort();
        }, totalTimeout);
      }
      const attemptStart = Date.now();
      try {
        for await (const ch of ctx.llm.stream(modelCfg, {
          messages: [
            { role: "system", content: sysMsg },
            { role: "user", content: userMsg },
          ],
          temperature,
          maxTokens,
          signal: attemptAc.signal,
        })) {
          if (ch.type === "text") {
            if (!gotFirst) {
              gotFirst = true;
              firstTokenMs = Date.now() - attemptStart;
              if (firstTimer) clearTimeout(firstTimer);
            }
            gotAny = true;
            fullText += ch.text;
            emitter.send("delta", { text: ch.text });
          } else if (ch.type === "usage") {
            promptTokens = ch.promptTokens ?? promptTokens;
            completionTokens = ch.completionTokens ?? completionTokens;
          } else if (ch.type === "done") {
            finishReason = ch.finishReason;
          }
        }
        return { ok: true };
      } catch (e) {
        if (clientClosed || abortAc.signal.aborted)
          return { ok: false, error: new LlmError("ABORTED", "aborted", { abortedByUser: true }) };
        if (timedOut) return { ok: false, error: new LlmError("LLM_TIMEOUT") };
        void gotAny;
        return { ok: false, error: e };
      } finally {
        if (firstTimer) clearTimeout(firstTimer);
        if (totalTimer) clearTimeout(totalTimer);
        abortAc.signal.removeEventListener("abort", onOuterAbort);
      }
    };

    let attempts = 0;
    while (attempts < 2) {
      attempts++;
      const r = await attemptStream();
      if (r.ok) {
        llmError = null;
        break;
      }
      llmError = r.error;
      // 仅当尚未收到任何内容时重试一次（连接失败/5xx/首字超时）；429 不重试
      const code = r.error instanceof LlmError ? r.error.code : "LLM_UPSTREAM_ERROR";
      if (
        fullText.length > 0 ||
        code === "LLM_RATE_LIMITED" ||
        code === "LLM_AUTH_FAILED" ||
        code === "LLM_FORBIDDEN" ||
        code === "LLM_MODEL_NOT_FOUND" ||
        code === "CONTENT_BLOCKED" ||
        code === "ABORTED"
      )
        break;
      if (attempts >= 2) break;
      emitter.send("meta", {
        streamId: uuid(),
        versionNo: nextNo,
        model: modelCfg.model,
        provider: modelCfg.providerType,
        searchEnabled: searchWanted,
        searchPlanned: false,
        retrying: true,
      });
    }

    const usage = normalizeUsage(promptTokens, completionTokens, sysMsg + userMsg, fullText);
    const pricing = getPricing(ctx.db, modelCfg.id);
    const cost = estimateCost(usage, pricing, usage.usageEstimated);
    const latencyMs = Date.now() - startedAll;

    // 4. 用户停止 / 连接断开 → 保存不完整版本（E5）
    if (clientClosed || abortAc.signal.aborted) {
      logApiCall(ctx.db, {
        purpose: "generate",
        configId: modelCfg.id,
        provider: modelCfg.providerType,
        model: modelCfg.model,
        sessionId,
        latencyMs,
        firstTokenMs,
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
        usageEstimated: usage.usageEstimated,
        costEstimate: cost,
        currency: pricing?.currency ?? null,
        status: "aborted",
        errorCode: "ABORTED",
      });
      finalVersion = await savePartial(ctx, {
        sessionId,
        mode,
        fullText,
        baseVersion,
        brief,
        modelCfg,
        lang: baseLang,
        warnings,
        templateVersion: tplVersion,
        usage,
        latencyMs,
        firstTokenMs,
        searchRunId: finalSearchRun?.id ?? null,
        reason: "generation_interrupted",
      });
      savedPartial = true;
      return {
        version: finalVersion as PromptVersion,
        session: getSessionRowPublic(ctx, sessionId),
        searchRun: finalSearchRun,
        finishReason: "interrupted",
        usage: { ...usage, latencyMs },
      };
    }

    if (llmError) {
      const code = llmError instanceof LlmError ? llmError.code : "LLM_UPSTREAM_ERROR";
      logApiCall(ctx.db, {
        purpose: "generate",
        configId: modelCfg.id,
        provider: modelCfg.providerType,
        model: modelCfg.model,
        sessionId,
        latencyMs,
        firstTokenMs,
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
        usageEstimated: usage.usageEstimated,
        costEstimate: cost,
        currency: pricing?.currency ?? null,
        status: "error",
        errorCode: code,
      });
      if (fullText.trim().length > 0) {
        // 已有部分内容：按 E5 保存不完整版本
        finalVersion = await savePartial(ctx, {
          sessionId,
          mode,
          fullText,
          baseVersion,
          brief,
          modelCfg,
          lang: baseLang,
          warnings,
          templateVersion: tplVersion,
          usage,
          latencyMs,
          firstTokenMs,
          searchRunId: finalSearchRun?.id ?? null,
          reason: "generation_interrupted",
        });
        savedPartial = true;
        return {
          version: finalVersion as PromptVersion,
          session: getSessionRowPublic(ctx, sessionId),
          searchRun: finalSearchRun,
          finishReason: "interrupted",
          usage: { ...usage, latencyMs },
        };
      }
      ctx.db.run(
        "UPDATE sessions SET status = ?, prev_stable_status = NULL, error_code = ?, updated_at = ? WHERE id = ?",
        mode === "initial" ? "ready" : "reviewing",
        code,
        nowIso(),
        sessionId,
      );
      throw errorFromLlm(llmError);
    }

    logApiCall(ctx.db, {
      purpose: "generate",
      configId: modelCfg.id,
      provider: modelCfg.providerType,
      model: modelCfg.model,
      sessionId,
      latencyMs,
      firstTokenMs,
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      usageEstimated: usage.usageEstimated,
      costEstimate: cost,
      currency: pricing?.currency ?? null,
      status: "ok",
    });

    // 5. 解析校验 + 剥离开场白 + 结构修复（最多 1 次）
    const text = fullText;
    let parsed = parsePrompt(text);
    const preWarnings: WarningItem[] = [];
    if (parsed.strippedPrefix) {
      preWarnings.push({ code: "preamble_stripped", message: "已移除模型在开头附加的说明文字" });
      emitter.send("warning", preWarnings[preWarnings.length - 1]);
    }
    for (const w of mergeWarnings(warnings, preWarnings)) warnings.push(w);
    let validation = validateStructure(parsed);
    let isPartial = false;

    if (!validation.ok) {
      const missing = [...new Set([...validation.missingKeys, ...validation.emptyKeys])];
      emitter.send("warning", { code: "repairing", message: `正在补齐缺失模块：${missing.join("、")}` });
      try {
        const repaired = await repairStructure(ctx, {
          modelCfg,
          sessionId,
          missing,
          currentText: text,
          brief,
          lang: baseLang,
          searchRunId: finalSearchRun?.id ?? null,
        });
        if (repaired) {
          const rp = parsePrompt(repaired);
          const p: ParsedPrompt = {
            ...parsed,
            modules: [...parsed.modules],
          };
          for (const key of MODULE_KEYS) {
            const has = p.modules.some((m) => m.key === key && m.body.trim() !== "");
            if (!has) {
              const got = rp.modules.find((m) => m.key === key);
              const existing = p.modules.find((m) => m.key === key);
              if (existing) existing.body = got?.body?.trim() || existing.body;
              else
                p.modules.push({
                  index: MODULE_KEYS.indexOf(key) + 1,
                  key,
                  rawTitle: standardTitle(key, baseLang),
                  title: standardTitle(key, baseLang),
                  body: got?.body?.trim() || "",
                  startLine: 0,
                  endLine: 0,
                });
            }
          }
          p.modules.sort((a, b) => a.index - b.index);
          parsed = p;
          validation = validateStructure(parsed);
        }
      } catch {
        // 修复失败：继续走占位填充
      }
      if (!validation.ok) {
        const stillMissing = [...new Set([...validation.missingKeys, ...validation.emptyKeys])];
        isPartial = true;
        for (const key of stillMissing) {
          let m = parsed.modules.find((x) => x.key === key);
          if (!m) {
            m = {
              index: MODULE_KEYS.indexOf(key) + 1,
              key,
              rawTitle: standardTitle(key, baseLang),
              title: standardTitle(key, baseLang),
              body: "",
              startLine: 0,
              endLine: 0,
            };
            parsed.modules.push(m);
          }
          m.body = '（待补充：本模块生成未完成，请点击"补充"由 AI 补全或手动编辑）';
        }
        parsed.modules.sort((a, b) => a.index - b.index);
        warnings.push({
          code: "missing_module",
          message: `以下模块生成失败，已填占位内容：${stillMissing.map((k) => standardTitle(k, baseLang)).join("、")}`,
        });
      }
    }
    if (validation.wrongOrder) warnings.push({ code: "wrong_order", message: "模块顺序已按标准编号重排" });
    if (validation.duplicateKeys.length > 0) warnings.push({ code: "duplicate_module", message: "检测到重复模块标题，已合并" });
    if (validation.unknownSections.length > 0)
      warnings.push({ code: "unknown_sections", message: "存在未识别的二级标题段落，已保留在末尾" });
    if (validation.tooLong) warnings.push({ code: "too_long", message: "提示词内容超过 6000 字，建议精简" });

    // R6 强制不追问时，补充默认信息提示（如 brief 含 assumptions）
    if (brief.assumptions.length > 0 && !pre.forceNoClarify) {
      // 无需额外 warning；结果页展示 brief 假设
    }

    const finalText = serializePrompt(parsed, { lang: baseLang });
    // 引用校验（若有搜索来源）
    if (finalSearchRun && finalSearchRun.sources.length > 0) {
      const cv = validateCitations(finalText, finalSearchRun.sources);
      for (const w of cv.warnings) if (!warnings.some((x) => x.code === w.code && x.message === w.message)) warnings.push(w);
    }

    // 6. 创建版本
    const changed = baseVersion ? computeChanged(baseVersion.contentMd, finalText) : [];
    finalVersion = createVersion(ctx, {
      sessionId,
      parentVersionId: baseVersion?.id ?? null,
      baseVersionId: baseVersion?.id ?? null,
      source: mode === "initial" ? "initial" : "regenerate",
      changeType: mode === "initial" ? "initial" : "regenerate",
      scope: { mode: "all" },
      contentMd: finalText,
      changedModules: changed,
      summary: mode === "initial" ? "首次生成" : "重新生成",
      note: mode === "initial" ? "首次生成" : "重新生成",
      warnings: mergeWarnings(warnings, []),
      incomplete: false,
      isPartial,
      searchRunId: finalSearchRun?.id ?? null,
      briefId: brief.id ?? null,
      templateVersion: tplVersion,
      modelConfigId: persistableModelConfigId(modelCfg),
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      latencyMs,
      lang: baseLang,
    });
    writeMessage(ctx, sessionId, "assistant", "generation", {
      versionId: finalVersion.id,
      versionNo: finalVersion.versionNo,
      mode,
      warnings: finalVersion.warnings.length,
    });
    if (finalSearchRun)
      writeMessage(ctx, sessionId, "system", "search", { runId: finalSearchRun.id, status: "done", versionId: finalVersion.id });

    // 首次生成后更新会话标题为更具体的任务主题（若仍为默认截断且 Brief 有 subject）
    const topic = brief.task?.subject?.trim();
    if (mode === "initial" && topic && topic.length >= 2 && topic.length <= 30) {
      const row = ctx.db.get<any>("SELECT title, raw_input FROM sessions WHERE id = ?", sessionId);
      const defaultTitle = String(row.raw_input).replace(/\s+/g, " ").slice(0, 20);
      if (row.title === defaultTitle) {
        ctx.db.run("UPDATE sessions SET title = ? WHERE id = ?", topic.slice(0, LIMITS.titleMax), sessionId);
      }
    }

    const result: GenerateResult = {
      version: finalVersion,
      session: getSessionRowPublic(ctx, sessionId),
      searchRun: finalSearchRun,
      finishReason,
      usage: { ...usage, latencyMs },
    };
    if (!emitter.closed()) {
      emitter.send("done", {
        version: finalVersion,
        session: result.session,
        finishReason,
        searchRunId: finalSearchRun?.id ?? null,
        searchRun: finalSearchRun,
      });
      sentDone = true;
    }
    return result;
  } catch (e) {
    // 未预期异常：回到稳定态
    if (!savedPartial) {
      const row = ctx.db.get<any>("SELECT status FROM sessions WHERE id = ?", sessionId);
      if (row && row.status === "generating") {
        ctx.db.run(
          "UPDATE sessions SET status = ?, prev_stable_status = NULL, error_code = ?, updated_at = ? WHERE id = ?",
          mode === "initial" ? "ready" : "reviewing",
          e instanceof AppError ? e.code : "INTERNAL",
          nowIso(),
          sessionId,
        );
      }
    }
    throw e;
  } finally {
    ctx.activeAborts.delete(abortAc);
    void sentDone;
  }

  async function savePartial(
    ctxLocal: AppContext,
    p: {
      sessionId: string;
      mode: "initial" | "regenerate";
      fullText: string;
      baseVersion: PromptVersion | null;
      brief: Brief;
      modelCfg: LlmConfigInternal;
      lang: "zh-CN" | "en";
      warnings: WarningItem[];
      templateVersion: string;
      usage: { promptTokens: number; completionTokens: number; usageEstimated: boolean };
      latencyMs: number;
      firstTokenMs: number | null;
      searchRunId: string | null;
      reason: string;
    },
  ): Promise<PromptVersion | null> {
    const parsed = parsePrompt(p.fullText);
    const validation = validateStructure(parsed);
    // 若尚未收到任何有效文本，则不保存（避免垃圾版本）
    if (!p.fullText.trim()) {
      ctxLocal.db.run(
        "UPDATE sessions SET status = ?, prev_stable_status = NULL, error_code = NULL, updated_at = ? WHERE id = ?",
        p.mode === "initial" ? "ready" : "reviewing",
        nowIso(),
        p.sessionId,
      );
      return null;
    }
    const content = parsed.modules.length > 0 ? serializePrompt(parsed, { lang: p.lang }) : p.fullText.trim();
    const w = [...p.warnings, { code: p.reason, message: "生成被中断，已保存已接收内容" }];
    if (!validation.ok) {
      const missing = [...new Set([...validation.missingKeys, ...validation.emptyKeys])].filter(
        (k) => !parsed.modules.some((m) => m.key === k),
      );
      if (missing.length > 0) {
        // 缺失模块不自动补齐（F05 流程 5），仅提示
        w.push({
          code: "incomplete_modules",
          message: `未生成的模块：${missing.map((k) => (p.lang === "en" ? MODULE_TITLES_EN : MODULE_TITLES_ZH)[k]).join("、")}`,
        });
      }
    }
    const changed = p.baseVersion ? computeChanged(p.baseVersion.contentMd, content) : [];
    const version = createVersion(ctxLocal, {
      sessionId: p.sessionId,
      parentVersionId: p.baseVersion?.id ?? null,
      baseVersionId: p.baseVersion?.id ?? null,
      source: p.mode === "initial" ? "initial_partial" : "regenerate",
      changeType: p.mode === "initial" ? "initial" : "regenerate",
      scope: { mode: "all" },
      contentMd: content,
      changedModules: changed,
      summary: "生成被中断，已保存已接收内容",
      note: p.mode === "initial" ? "首次生成（中断）" : "重新生成（中断）",
      warnings: w,
      incomplete: true,
      isPartial: false,
      searchRunId: p.searchRunId,
      briefId: p.brief.id ?? null,
      templateVersion: p.templateVersion,
      modelConfigId: persistableModelConfigId(p.modelCfg),
      promptTokens: p.usage.promptTokens,
      completionTokens: p.usage.completionTokens,
      latencyMs: p.latencyMs,
      lang: p.lang,
    });
    writeMessage(ctxLocal, p.sessionId, "assistant", "generation", {
      versionId: version.id,
      versionNo: version.versionNo,
      mode: p.mode,
      incomplete: true,
    });
    return version;
  }
}

function computeChanged(baseText: string, newText: string): ModuleKey[] {
  const a = parsePrompt(baseText);
  const b = parsePrompt(newText);
  const out: ModuleKey[] = [];
  for (const key of MODULE_KEYS) {
    const x = a.modules.find((m) => m.key === key)?.body ?? "";
    const y = b.modules.find((m) => m.key === key)?.body ?? "";
    if (x.trim() !== y.trim()) out.push(key);
  }
  return out;
}

function mergeWarnings(a: WarningItem[], b: WarningItem[]): WarningItem[] {
  const out = [...a];
  for (const w of b) if (!out.some((x) => x.code === w.code && x.message === w.message)) out.push(w);
  return out;
}

function getSessionRowPublic(ctx: AppContext, sessionId: string): any {
  const row = ctx.db.get<any>("SELECT * FROM sessions WHERE id = ?", sessionId);
  if (!row) return null;
  // 延迟导入避免循环
  const { sessionRowToPublic } = require("./versionService");
  return sessionRowToPublic(row, ctx);
}

/** 调用 repair_structure.v1 补齐缺失模块（最多 1 次） */
export async function repairStructure(
  ctx: AppContext,
  args: {
    modelCfg: LlmConfigInternal;
    sessionId: string;
    missing: ModuleKey[];
    currentText: string;
    brief: Brief;
    lang: "zh-CN" | "en";
    searchRunId?: string | null;
  },
): Promise<string | null> {
  const missingList = args.missing.map((k) => `- ${k}: ## ${standardTitle(k, args.lang)}`).join("\n");
  const filled = ctx.templates.fill("repair_structure.v1", {
    missing_modules: missingList,
    current_prompt: args.currentText,
    brief_json: briefForPrompt(args.brief),
    lang: args.lang,
  });
  const started = Date.now();
  try {
    const res = await ctx.llm.complete(
      args.modelCfg,
      {
        messages: [
          { role: "system", content: filled.system },
          { role: "user", content: filled.user },
        ],
        temperature: 0.4,
        maxTokens: 2048,
        json: true,
        timeoutMs: 60000,
      },
      "generate",
    );
    logApiCall(ctx.db, {
      purpose: "repair",
      configId: args.modelCfg.id,
      provider: args.modelCfg.providerType,
      model: args.modelCfg.model,
      sessionId: args.sessionId,
      latencyMs: Date.now() - started,
      promptTokens: res.promptTokens,
      completionTokens: res.completionTokens,
      status: "ok",
    });
    let t = res.text.trim();
    const m = /^```(?:json)?\s*\n([\s\S]*?)\n```$/.exec(t);
    if (m) t = m[1];
    let json: any;
    try {
      json = JSON.parse(t);
    } catch {
      const first = t.indexOf("{");
      const last = t.lastIndexOf("}");
      json = JSON.parse(t.slice(first, last + 1));
    }
    const mods = Array.isArray(json?.modules) ? json.modules : [];
    const parsed = parsePrompt(args.currentText);
    const parts: string[] = [];
    if (parsed.preamble.trim()) parts.push(parsed.preamble.trim());
    const existing = new Map(parsed.modules.map((m) => [m.key, m]));
    for (const key of MODULE_KEYS) {
      const ex = existing.get(key);
      if (ex && ex.body.trim() !== "") {
        parts.push(`## ${standardTitle(key, args.lang)}\n\n${ex.body.trim()}`);
      } else {
        const got = mods.find((x: any) => x && x.key === key && String(x.body ?? "").trim());
        if (got) {
          const body = String(got.body)
            .replace(/^##\s+[^\n]*\n+/, "")
            .trim();
          parts.push(`## ${standardTitle(key, args.lang)}\n\n${body}`);
        }
      }
    }
    for (const u of parsed.unknownSections) parts.push(`## ${u.title}${u.body.trim() ? `\n\n${u.body.trim()}` : ""}`);
    // 至少补回了一个模块才返回
    const repairedCount = missingList.split("\n").filter((_, i) => {
      const key = args.missing[i];
      const got = mods.find((x: any) => x && x.key === key && String(x.body ?? "").trim());
      return !!got;
    }).length;
    if (repairedCount === 0) return null;
    return parts.join("\n\n").trim() + "\n";
  } catch (e: any) {
    logApiCall(ctx.db, {
      purpose: "repair",
      configId: args.modelCfg.id,
      provider: args.modelCfg.providerType,
      model: args.modelCfg.model,
      sessionId: args.sessionId,
      latencyMs: Date.now() - started,
      status: "error",
      errorCode: e?.code ?? "LLM_BAD_OUTPUT",
    });
    return null;
  }
}

/** 供测试与对外 API 使用：不带 SSE 的非流式生成（collect） */
export interface CollectEmitter extends SseEmitter {
  events: Array<{ event: string; data: any }>;
  close(): void;
}

export function createCollectEmitter(): CollectEmitter {
  const events: Array<{ event: string; data: any }> = [];
  let closedFlag = false;
  return {
    events,
    send(event, data) {
      events.push({ event, data });
    },
    closed: () => closedFlag,
    onClose: () => {},
    close() {
      closedFlag = true;
    },
  };
}
