/** 用量与价格：token 估算、费用估算、调用日志、汇总查询（§5.8、§9.3.21） */
import { estimateTokens } from "../../shared/tokens";
import type { ApiCallLog, Pricing, UsageSummary } from "../../shared/types";
import { Db, nowIso, parseJson, uuid } from "../storage/db";

export function estimateCost(
  usage: { promptTokens?: number | null; completionTokens?: number | null },
  price: Pricing | null | undefined,
  usageEstimated = false,
): number | null {
  if (!price) return null;
  const pt = usage.promptTokens ?? 0;
  const ct = usage.completionTokens ?? 0;
  const cost = (pt / 1e6) * (price.inputPerMillion ?? 0) + (ct / 1e6) * (price.outputPerMillion ?? 0);
  if (pt === 0 && ct === 0 && !usageEstimated) return 0;
  return Math.round(cost * 1e6) / 1e6;
}

export interface ApiCallInput {
  purpose: string;
  configId?: string | null;
  provider: string;
  model?: string | null;
  sessionId?: string | null;
  runId?: string | null;
  searchRunId?: string | null;
  latencyMs?: number | null;
  firstTokenMs?: number | null;
  promptTokens?: number | null;
  completionTokens?: number | null;
  usageEstimated?: boolean;
  costEstimate?: number | null;
  currency?: string | null;
  status: "ok" | "error" | "aborted" | "intercepted";
  errorCode?: string | null;
  httpStatus?: number | null;
}

export function logApiCall(db: Db, c: ApiCallInput): void {
  try {
    db.run(
      `INSERT INTO api_calls (id, created_at, purpose, config_id, provider, model, session_id, run_id, search_run_id,
        latency_ms, first_token_ms, prompt_tokens, completion_tokens, usage_estimated, cost_estimate, currency, status, error_code, http_status)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      uuid(),
      nowIso(),
      c.purpose,
      c.configId ?? null,
      c.provider,
      c.model ?? null,
      c.sessionId ?? null,
      c.runId ?? null,
      c.searchRunId ?? null,
      c.latencyMs ?? null,
      c.firstTokenMs ?? null,
      c.promptTokens ?? null,
      c.completionTokens ?? null,
      c.usageEstimated ? 1 : 0,
      c.costEstimate ?? null,
      c.currency ?? null,
      c.status,
      c.errorCode ?? null,
      c.httpStatus ?? null,
    );
    // 保留最近 5000 条
    const count = Number(db.get<{ c: number }>("SELECT COUNT(*) AS c FROM api_calls")?.c ?? 0);
    if (count > 5000) {
      db.run("DELETE FROM api_calls WHERE id NOT IN (SELECT id FROM api_calls ORDER BY created_at DESC, id DESC LIMIT 5000)");
    }
  } catch {
    /* 记账失败不阻断主流程 */
  }
}

export function getPricing(db: Db, modelConfigId: string | null | undefined): Pricing | null {
  if (!modelConfigId) return null;
  const row = db.get<any>(
    "SELECT input_per_million, output_per_million, currency FROM api_tokens WHERE model_config_id = ?",
    modelConfigId,
  );
  if (!row) return null;
  return { inputPerMillion: row.input_per_million, outputPerMillion: row.output_per_million, currency: row.currency };
}

export function savePricing(db: Db, modelConfigId: string, pricing: Pricing | null): Pricing | null {
  if (!pricing) {
    db.run("DELETE FROM api_tokens WHERE model_config_id = ?", modelConfigId);
    return null;
  }
  const id = uuid();
  const now = nowIso();
  db.run(
    `INSERT INTO api_tokens (id, model_config_id, input_per_million, output_per_million, currency, updated_at)
     VALUES (?,?,?,?,?,?)
     ON CONFLICT(model_config_id) DO UPDATE SET input_per_million = excluded.input_per_million, output_per_million = excluded.output_per_million, currency = excluded.currency, updated_at = excluded.updated_at`,
    id,
    modelConfigId,
    pricing.inputPerMillion,
    pricing.outputPerMillion,
    pricing.currency === "USD" ? "USD" : "CNY",
    now,
  );
  return getPricing(db, modelConfigId);
}

export function normalizeUsage(
  promptTokens: number | null | undefined,
  completionTokens: number | null | undefined,
  sentText: string,
  receivedText: string,
): { promptTokens: number; completionTokens: number; usageEstimated: boolean } {
  if (typeof promptTokens === "number" && typeof completionTokens === "number") {
    return { promptTokens, completionTokens, usageEstimated: false };
  }
  return {
    promptTokens: typeof promptTokens === "number" ? promptTokens : estimateTokens(sentText),
    completionTokens: typeof completionTokens === "number" ? completionTokens : estimateTokens(receivedText),
    usageEstimated: true,
  };
}

export function rangeToFrom(range: string): string | null {
  const now = new Date();
  if (range === "today") {
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    return d.toISOString();
  }
  if (range === "7d") return new Date(now.getTime() - 7 * 24 * 3600 * 1000).toISOString();
  if (range === "30d") return new Date(now.getTime() - 30 * 24 * 3600 * 1000).toISOString();
  return null;
}

export function getUsageSummary(db: Db, range: string): UsageSummary {
  const from = rangeToFrom(range);
  const to = nowIso();
  const where = from ? "WHERE created_at >= ?" : "";
  const params = from ? [from] : [];
  const rows = db.all<any>(`SELECT * FROM api_calls ${where}`, ...params);
  const calls = rows.length;
  const failed = rows.filter((r) => r.status === "error" || r.status === "intercepted").length;
  const aborted = rows.filter((r) => r.status === "aborted").length;
  let promptTokens = 0;
  let completionTokens = 0;
  let usageEstimatedCalls = 0;
  let estimatedCost = 0;
  let pricedCount = 0;
  let costPartial = false;
  const byPurposeMap = new Map<
    string,
    { purpose: string; calls: number; promptTokens: number; completionTokens: number; estimatedCost: number | null; priced: number }
  >();
  const byModelMap = new Map<
    string,
    {
      configId: string | null;
      provider: string;
      model: string | null;
      calls: number;
      promptTokens: number;
      completionTokens: number;
      estimatedCost: number | null;
      priced: number;
    }
  >();
  let costCurrency: string | null = null;

  for (const r of rows) {
    const pt = Number(r.prompt_tokens ?? 0);
    const ct = Number(r.completion_tokens ?? 0);
    promptTokens += pt;
    completionTokens += ct;
    if (r.usage_estimated) usageEstimatedCalls++;
    const hasCost = r.cost_estimate !== null && r.cost_estimate !== undefined;
    if (hasCost) {
      pricedCount++;
      estimatedCost += Number(r.cost_estimate);
      costCurrency = costCurrency ?? r.currency ?? "CNY";
    }
    const pKey = r.purpose;
    const p = byPurposeMap.get(pKey) ?? { purpose: pKey, calls: 0, promptTokens: 0, completionTokens: 0, estimatedCost: 0, priced: 0 };
    p.calls++;
    p.promptTokens += pt;
    p.completionTokens += ct;
    if (hasCost) {
      p.estimatedCost = (p.estimatedCost ?? 0) + Number(r.cost_estimate);
      p.priced++;
    }
    byPurposeMap.set(pKey, p);

    const mKey = `${r.config_id ?? ""}|${r.provider}|${r.model ?? ""}`;
    const m = byModelMap.get(mKey) ?? {
      configId: r.config_id ?? null,
      provider: r.provider,
      model: r.model ?? null,
      calls: 0,
      promptTokens: 0,
      completionTokens: 0,
      estimatedCost: 0,
      priced: 0,
    };
    m.calls++;
    m.promptTokens += pt;
    m.completionTokens += ct;
    if (hasCost) {
      m.estimatedCost = (m.estimatedCost ?? 0) + Number(r.cost_estimate);
      m.priced++;
    }
    byModelMap.set(mKey, m);
  }
  if (calls > pricedCount) costPartial = true;
  if (pricedCount === 0) estimatedCost = null as any;

  return {
    range,
    from,
    to,
    calls,
    failed,
    aborted,
    promptTokens,
    completionTokens,
    usageEstimatedCalls,
    estimatedCost: estimatedCost as any,
    costPartial,
    currency: costCurrency ?? "CNY",
    byPurpose: [...byPurposeMap.values()]
      .sort((a, b) => b.calls - a.calls)
      .map((p) => ({
        purpose: p.purpose,
        calls: p.calls,
        promptTokens: p.promptTokens,
        completionTokens: p.completionTokens,
        estimatedCost: p.priced ? p.estimatedCost : null,
      })),
    byModel: [...byModelMap.values()]
      .sort((a, b) => b.calls - a.calls)
      .map((m) => ({
        configId: m.configId,
        provider: m.provider,
        model: m.model,
        calls: m.calls,
        promptTokens: m.promptTokens,
        completionTokens: m.completionTokens,
        estimatedCost: m.priced ? m.estimatedCost : null,
      })),
  };
}

export function listApiCalls(
  db: Db,
  opts: { limit?: number; before?: string; purpose?: string } = {},
): { items: ApiCallLog[]; nextBefore: string | null } {
  const limit = Math.min(200, Math.max(1, opts.limit ?? 50));
  const conds: string[] = [];
  const params: any[] = [];
  if (opts.before) {
    conds.push("created_at < ?");
    params.push(opts.before);
  }
  if (opts.purpose) {
    conds.push("purpose = ?");
    params.push(opts.purpose);
  }
  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  const rows = db.all<any>(`SELECT * FROM api_calls ${where} ORDER BY created_at DESC, id DESC LIMIT ?`, ...params, limit + 1);
  const hasMore = rows.length > limit;
  const items = rows.slice(0, limit).map((r) => ({
    id: r.id,
    createdAt: r.created_at,
    purpose: r.purpose,
    configId: r.config_id,
    provider: r.provider,
    model: r.model,
    sessionId: r.session_id,
    runId: r.run_id,
    searchRunId: r.search_run_id,
    latencyMs: r.latency_ms,
    firstTokenMs: r.first_token_ms,
    promptTokens: r.prompt_tokens,
    completionTokens: r.completion_tokens,
    usageEstimated: !!r.usage_estimated,
    costEstimate: r.cost_estimate,
    currency: r.currency,
    status: r.status,
    errorCode: r.error_code,
    httpStatus: r.http_status ?? null,
  }));
  return { items, nextBefore: hasMore ? items[items.length - 1].createdAt : null };
}

export function clearApiCalls(db: Db): number {
  const before = Number(db.get<{ c: number }>("SELECT COUNT(*) AS c FROM api_calls")?.c ?? 0);
  db.run("DELETE FROM api_calls");
  return before;
}

void parseJson;
