/** 批量回归：对同一版本用多个模型并行试跑（同一组占位符/附加消息/温度），收集回答与评分，便于同题并排对比 */
import { AppError } from "../../shared/errors";
import type { AppContext } from "../context";
import { uuid } from "../storage/db";
import { executeRun, validateRun, restoreActiveRunIndex, type RunValidation } from "./testRunService";
import { createCollectEmitter } from "./generationService";
import { getLlmConfigInternal, resolveModelConfig, isConfigUsable } from "./settingsService";
import { getVersion } from "./versionService";
import { getSessionRow } from "./sessionService";
import type { PromptRun } from "../../shared/types";

export interface RegressionInput {
  sessionId: string;
  versionId: string;
  /** 模型配置 id 列表（不超过 5 个；空表示用会话默认模型） */
  modelConfigIds?: string[];
  placeholders?: Record<string, string>;
  extraMessage?: string;
  temperature?: number;
  tools?: { webSearch?: boolean };
  /** 每个模型重复次数（1–3，默认 1） */
  repeats?: number;
}

export interface RegressionItem {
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
}

export interface RegressionResult {
  id: string;
  sessionId: string;
  versionId: string;
  versionNo: number;
  startedAt: string;
  finishedAt: string;
  items: RegressionItem[];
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
}

/** 校验批量回归输入（不产生副作用） */
export function validateRegression(
  ctx: AppContext,
  input: RegressionInput,
): {
  version: ReturnType<typeof getVersion>;
  modelIds: Array<string | null>;
  names: Map<string, { name: string; model: string }>;
  repeats: number;
} {
  const sessionRow = getSessionRow(ctx, input.sessionId);
  if (["analyzing", "generating", "revising"].includes(sessionRow.status))
    throw new AppError("SESSION_STATE_CONFLICT", "会话正在处理中，请稍后再试跑");
  const version = getVersion(ctx, input.sessionId, input.versionId);
  const repeats = Math.min(3, Math.max(1, Math.round(Number(input.repeats) || 1)));
  const rawIds = Array.isArray(input.modelConfigIds) ? input.modelConfigIds.map(String).filter(Boolean) : [];
  const ids: Array<string | null> = [];
  for (const id of rawIds) {
    if (ids.includes(id)) continue;
    ids.push(id);
    if (ids.length >= 5) break;
  }
  if (ids.length === 0) ids.push(null); // 使用会话默认模型
  const names = new Map<string, { name: string; model: string }>();
  for (const id of ids) {
    if (id === null || id === "mock") {
      const cfg = resolveModelConfig(ctx, sessionRow.model_config_id);
      names.set(id ?? "", { name: cfg?.name ?? "默认模型", model: cfg?.model ?? "mock" });
    } else if (id === "builtin-offline") {
      const cfg = resolveModelConfig(ctx, "builtin-offline");
      names.set(id, { name: cfg?.name ?? "内置离线引擎", model: cfg?.model ?? "builtin-8module" });
    } else {
      const cfg = getLlmConfigInternal(ctx, id);
      if (!cfg) throw new AppError("NOT_FOUND", `模型配置不存在：${id}`);
      // Mock 模式下所有已保存配置都走模拟适配器，但保留各自名字/模型标签用于并排对比
      names.set(id, { name: cfg.name, model: ctx.config.mockLlm ? `${cfg.model}（Mock）` : cfg.model });
    }
  }
  // 至少一个可用模型
  let anyUsable = false;
  for (const id of ids) {
    const cfg =
      id === null || id === "mock" || id === "builtin-offline"
        ? resolveModelConfig(ctx, id === "builtin-offline" ? "builtin-offline" : sessionRow.model_config_id)
        : getLlmConfigInternal(ctx, id);
    if (cfg && isConfigUsable(ctx, cfg)) {
      anyUsable = true;
      break;
    }
  }
  if (!anyUsable) throw new AppError("LLM_NOT_CONFIGURED");
  return { version, modelIds: ids, names, repeats };
}

/**
 * 执行批量回归：各模型并行（最多 3 个同时），每个模型单独产生 prompt_runs 记录（独立 runId、可评分）。
 * 若某模型失败不影响其它模型；单个模型校验不通过（如缺 Key）记为 invalid 项。
 */
export async function runRegression(ctx: AppContext, input: RegressionInput): Promise<RegressionResult> {
  const { version, modelIds, names, repeats } = validateRegression(ctx, input);
  const sessionRow = getSessionRow(ctx, input.sessionId);
  const startedAt = new Date().toISOString();
  const tasks: Array<{ modelConfigId: string | null; repeat: number }> = [];
  for (const id of modelIds) for (let r = 0; r < repeats; r++) tasks.push({ modelConfigId: id, repeat: r + 1 });

  // 先对每个模型逐个做前置校验（占位符/工具/温度等通用规则）
  const results: RegressionItem[] = new Array(tasks.length);
  const concurrency = Math.min(3, tasks.length);
  let usedConcurrent = false;

  const runOne = async (index: number): Promise<void> => {
    const t = tasks[index];
    const modelConfigId = t.modelConfigId;
    const info = names.get(modelConfigId ?? "") ?? { name: modelConfigId ?? "默认模型", model: modelConfigId ?? "unknown" };
    const base: RegressionItem = {
      modelConfigId,
      modelName: info.name,
      model: info.model,
      provider: modelConfigId === "mock" ? "mock" : "",
      runId: null,
      status: "invalid",
      answerMd: "",
      errorCode: null,
      errorMessage: null,
      promptTokens: null,
      completionTokens: null,
      latencyMs: null,
      firstTokenMs: null,
      costEstimate: null,
      currency: null,
      rating: null,
      repeat: t.repeat,
      warnings: [],
    };
    try {
      // 单模型前置校验（同普通试跑规则，但允许并发）
      const inputForRun = {
        sessionId: input.sessionId,
        versionId: input.versionId,
        modelConfigId,
        placeholders: input.placeholders,
        extraMessage: input.extraMessage,
        tools: input.tools,
        temperature: input.temperature,
        allowConcurrent: true,
        emitter: createCollectEmitter(),
      };
      const validation = validateRun(ctx, inputForRun);
      base.provider = validation.cfg.providerType;
      base.model = validation.cfg.model;
      base.warnings = validation.warnings;
      const collector = createCollectEmitter();
      const res = await executeRun(ctx, { ...inputForRun, emitter: collector as any });
      const run: PromptRun | null = res.run;
      if (run) {
        base.runId = run.id;
        base.status = run.status === "done" ? "done" : run.status === "stopped" ? "stopped" : "failed";
        base.answerMd = run.answerMd;
        base.errorCode = run.errorCode;
        base.errorMessage = run.errorMessage ?? null;
        base.promptTokens = run.promptTokens;
        base.completionTokens = run.completionTokens;
        base.latencyMs = run.latencyMs;
        base.firstTokenMs = run.firstTokenMs;
        base.costEstimate = run.costEstimate;
        base.currency = run.currency;
        base.rating = run.rating;
      } else if (res.error) {
        base.status = "failed";
        base.errorCode = res.error.code;
        base.errorMessage = res.error.message;
      }
      usedConcurrent = true;
    } catch (e) {
      base.status = "invalid";
      if (e instanceof AppError) {
        base.errorCode = e.code;
        base.errorMessage = e.message;
      } else {
        base.errorCode = "INTERNAL";
        base.errorMessage = e instanceof Error ? e.message : String(e);
      }
    }
    results[index] = base;
  };

  // 执行：不同模型并行（最多 3 个模型同时），同一模型的 repeats 顺序执行（避免同模型并发占用冲突）
  const modelGroups: number[][] = [];
  const groupIndex = new Map<string, number>();
  for (let i = 0; i < tasks.length; i++) {
    const key = tasks[i].modelConfigId ?? "__default__";
    const gi = groupIndex.get(key);
    if (gi === undefined) {
      groupIndex.set(key, modelGroups.length);
      modelGroups.push([i]);
    } else {
      modelGroups[gi].push(i);
    }
  }
  let groupCursor = 0;
  const runGroup = async (idxs: number[]) => {
    for (const i of idxs) await runOne(i);
  };
  const workers = Array.from({ length: Math.min(concurrency, modelGroups.length) }, async () => {
    while (groupCursor < modelGroups.length) {
      const g = modelGroups[groupCursor++];
      await runGroup(g);
    }
  });
  await Promise.all(workers);
  if (usedConcurrent) restoreActiveRunIndex(ctx);

  const items = results.filter(Boolean);
  const ok = items.filter((i) => i.status === "done");
  const failed = items.filter((i) => i.status !== "done");
  const totalTokens = ok.reduce((n, i) => n + (i.promptTokens ?? 0) + (i.completionTokens ?? 0), 0);
  const totalLatencyMs = ok.reduce((n, i) => n + (i.latencyMs ?? 0), 0);
  const totalCost = ok.reduce((n, i) => n + (i.costEstimate ?? 0), 0);
  const currency = ok.find((i) => i.currency)?.currency ?? null;
  const finishedAt = new Date().toISOString();
  void sessionRow;
  return {
    id: `reg_${uuid().slice(0, 10)}`,
    sessionId: input.sessionId,
    versionId: input.versionId,
    versionNo: version.versionNo,
    startedAt,
    finishedAt,
    items,
    summary: {
      total: items.length,
      ok: ok.length,
      failed: failed.length,
      totalTokens,
      totalLatencyMs,
      avgLatencyMs: ok.length > 0 ? Math.round(totalLatencyMs / ok.length) : 0,
      totalCost,
      currency,
    },
  };
}

export type { RunValidation };
