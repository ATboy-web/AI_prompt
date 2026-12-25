/** SessionService：会话 CRUD、状态机迁移与并发控制、启动恢复提示（§3.2、§8、§9.3） */
import { AppError } from "../../shared/errors";
import { LIMITS, isMeaningfulText, STATUS_LABELS } from "../../shared/constants";
import type { Analysis, Brief, Question, SearchRun, Session, SessionDetail, SessionSummary } from "../../shared/types";
import type { AppContext } from "../context";
import { nowIso, parseJson, uuid } from "../storage/db";
import { detectLang } from "../rules/engine";
import { listVersions, rowToVersion, sessionRowToPublic } from "./versionService";
import type { PromptVersion } from "../../shared/types";
import { rowToSearchRun } from "./searchRunMapper";

export function createSession(
  ctx: AppContext,
  input: { rawInput: string; origin?: "web" | "api"; searchEnabled?: boolean; title?: string },
): Session {
  const raw = String(input.rawInput ?? "").trim();
  if (!isMeaningfulText(raw)) throw new AppError("VALIDATION_FAILED", "请先描述你的需求");
  if (raw.length > LIMITS.rawInputMax)
    throw new AppError("VALIDATION_FAILED", `原始需求最多 ${LIMITS.rawInputMax} 字，更长的材料可放在追问的补充说明中`);
  const id = uuid();
  const now = nowIso();
  const title = (input.title || raw.replace(/\s+/g, " ").slice(0, 20)).trim().slice(0, LIMITS.titleMax) || "新会话";
  const lang = detectLang(raw);
  const searchEnabled = input.searchEnabled ?? ctx.config.searchEnabledByDefault;
  ctx.db.transaction(() => {
    ctx.db.run(
      `INSERT INTO sessions (id, title, status, prev_stable_status, raw_input, input_len, search_enabled, origin, current_version_id, analysis_round, clarify_round, lang, error_code, model_config_id, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id,
      title,
      "draft",
      null,
      raw,
      raw.length,
      searchEnabled ? 1 : 0,
      input.origin === "api" ? "api" : "web",
      null,
      0,
      1,
      lang,
      null,
      null,
      now,
      now,
    );
    writeMessage(ctx, id, "user", "raw_input", { text: raw });
  });
  return getSession(ctx, id);
}

export function getSessionRow(ctx: AppContext, id: string): any {
  const row = ctx.db.get<any>("SELECT * FROM sessions WHERE id = ?", id);
  if (!row) throw new AppError("NOT_FOUND", "会话不存在或已被删除");
  return row;
}

export function getSession(ctx: AppContext, id: string): Session {
  return sessionRowToPublic(getSessionRow(ctx, id), ctx) as Session;
}

export function writeMessage(
  ctx: AppContext,
  sessionId: string,
  role: "user" | "assistant" | "system",
  type: string,
  content: Record<string, unknown>,
): void {
  ctx.db.run(
    "INSERT INTO messages (id, session_id, role, type, content_json, created_at) VALUES (?,?,?,?,?,?)",
    uuid(),
    sessionId,
    role,
    type,
    JSON.stringify(content),
    nowIso(),
  );
}

/** 条件更新状态迁移：UPDATE ... WHERE id=? AND status IN (...)；0 行 → SESSION_STATE_CONFLICT（§3.2/5.4） */
export function transition(
  ctx: AppContext,
  sessionId: string,
  from: string[],
  to: string,
  opts: { recordPrevStable?: boolean; errorCode?: string | null } = {},
): void {
  const now = nowIso();
  const placeholders = from.map(() => "?").join(",");
  const isProcessingTo = ["analyzing", "generating", "revising"].includes(to);
  const prevStable = isProcessingTo ? (from.find((s) => !["analyzing", "generating", "revising"].includes(s)) ?? null) : null;
  const res = isProcessingTo
    ? ctx.db.run(
        `UPDATE sessions SET status = ?, prev_stable_status = COALESCE(prev_stable_status, ?), error_code = NULL, updated_at = ? WHERE id = ? AND status IN (${placeholders})`,
        to,
        prevStable,
        now,
        sessionId,
        ...from,
      )
    : ctx.db.run(
        `UPDATE sessions SET status = ?, prev_stable_status = NULL, error_code = ?, updated_at = ? WHERE id = ? AND status IN (${placeholders})`,
        to,
        opts.errorCode ?? null,
        now,
        sessionId,
        ...from,
      );
  if (res.changes === 0) throw new AppError("SESSION_STATE_CONFLICT", "页面状态已变化，请刷新后重试");
}

export function setSessionStable(ctx: AppContext, sessionId: string, status: string, opts: { errorCode?: string | null } = {}): void {
  ctx.db.run(
    "UPDATE sessions SET status = ?, prev_stable_status = NULL, error_code = ?, updated_at = ? WHERE id = ?",
    status,
    opts.errorCode ?? null,
    nowIso(),
    sessionId,
  );
}

export function touchSession(ctx: AppContext, sessionId: string, patch: Record<string, unknown> = {}): void {
  const keys = Object.keys(patch);
  const sets = ["updated_at = ?", ...keys.map((k) => `${k} = ?`)];
  ctx.db.run(`UPDATE sessions SET ${sets.join(", ")} WHERE id = ?`, nowIso(), ...keys.map((k) => patch[k]), sessionId);
}

export function renameSession(ctx: AppContext, id: string, titleRaw: string): Session {
  getSessionRow(ctx, id);
  const title = String(titleRaw ?? "").trim();
  if (title.length < 1 || title.length > LIMITS.titleMax) throw new AppError("VALIDATION_FAILED", `标题需为 1–${LIMITS.titleMax} 个字符`);
  touchSession(ctx, id, { title });
  return getSession(ctx, id);
}

export function setSessionSearchEnabled(
  ctx: AppContext,
  id: string,
  enabled: boolean,
): { session: Session; warning?: { code: string; message: string } } {
  getSessionRow(ctx, id);
  touchSession(ctx, id, { search_enabled: enabled ? 1 : 0 });
  const out: { session: Session; warning?: { code: string; message: string } } = { session: getSession(ctx, id) };
  if (enabled) {
    const cfg = ctx.db.get<any>("SELECT id FROM search_configs WHERE is_active = 1 LIMIT 1");
    if (!cfg) {
      out.warning = { code: "SEARCH_NOT_CONFIGURED", message: "尚未配置搜索服务，开启后暂时不会联网" };
    }
  }
  return out;
}

export function deleteSession(ctx: AppContext, id: string): void {
  getSessionRow(ctx, id);
  // 触发器中 prompt_versions 禁止 DELETE：会话级联删除需先临时删除触发器再重建
  ctx.db.transaction(() => {
    ctx.db.exec("DROP TRIGGER IF EXISTS trg_versions_no_delete;");
    try {
      ctx.db.run("DELETE FROM sessions WHERE id = ?", id);
    } finally {
      ctx.db.exec(`CREATE TRIGGER IF NOT EXISTS trg_versions_no_delete BEFORE DELETE ON prompt_versions
BEGIN SELECT RAISE(ABORT, 'prompt_versions is append-only (session cascade delete handled by application)'); END;`);
    }
  });
}

function getVersionById(ctx: AppContext, versionId: string): PromptVersion | null {
  const row = ctx.db.get<any>("SELECT * FROM prompt_versions WHERE id = ?", versionId);
  return row ? rowToVersion(row) : null;
}

function encodeCursor(updatedAt: string, id: string): string {
  return Buffer.from(JSON.stringify({ u: updatedAt, i: id }), "utf8").toString("base64url");
}
function decodeCursor(cursor: string): { u: string; i: string } | null {
  try {
    const j = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (typeof j?.u === "string" && typeof j?.i === "string") return j;
  } catch {
    /* ignore */
  }
  return null;
}

export function listSessions(
  ctx: AppContext,
  opts: { cursor?: string; limit?: number; q?: string; includeApi?: boolean } = {},
): { items: SessionSummary[]; nextCursor: string | null; hasMore: boolean } {
  const limit = Math.min(LIMITS.sessionListLimitMax, Math.max(1, opts.limit ?? LIMITS.sessionListLimit));
  const conds: string[] = [];
  const params: any[] = [];
  if (!opts.includeApi) {
    conds.push("origin = 'web'");
  }
  const q = (opts.q ?? "").trim().slice(0, 50);
  if (q) {
    conds.push("(title LIKE ? ESCAPE '\\' OR raw_input LIKE ? ESCAPE '\\')");
    const pat = `%${q.replace(/[%_\\]/g, (m) => "\\" + m)}%`;
    params.push(pat, pat);
  }
  if (opts.cursor) {
    const c = decodeCursor(opts.cursor);
    if (c) {
      conds.push("(updated_at < ? OR (updated_at = ? AND id < ?))");
      params.push(c.u, c.u, c.i);
    }
  }
  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  const rows = ctx.db.all<any>(
    `SELECT s.*, (SELECT v.version_no FROM prompt_versions v WHERE v.id = s.current_version_id) AS version_no
     FROM sessions s ${where} ORDER BY s.updated_at DESC, s.id DESC LIMIT ?`,
    ...params,
    limit + 1,
  );
  const hasMore = rows.length > limit;
  const list = rows.slice(0, limit);
  const items: SessionSummary[] = list.map((r) => ({
    id: r.id,
    title: r.title,
    status: r.status,
    rawInputPreview: String(r.raw_input ?? "")
      .replace(/\s+/g, " ")
      .slice(0, 80),
    currentVersionNo: r.version_no ?? null,
    origin: r.origin,
    searchEnabled: !!r.search_enabled,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
  const last = list[list.length - 1];
  return { items, nextCursor: hasMore && last ? encodeCursor(last.updated_at, last.id) : null, hasMore };
}

function rowToAnalysis(row: any): Analysis {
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

export function rowToBrief(row: any): Brief {
  const task = parseJson<any>(row.task_json, {});
  const f = parseJson<any>(row.fields_json, {});
  return {
    id: row.id,
    version: row.version,
    rawInput: row.raw_input,
    lang: row.lang === "en" ? "en" : "zh-CN",
    task,
    goal: f.goal ?? { value: "", source: "default" },
    audience: f.audience ?? { value: "", source: "default" },
    background: f.background ?? { value: "", source: "default" },
    constraints: f.constraints ?? [],
    outputFormat: f.outputFormat ?? { value: "", source: "default" },
    toneStyle: f.toneStyle ?? { value: "", source: "default" },
    length: f.length ?? { value: "", source: "default" },
    assumptions: parseJson<string[]>(row.assumptions_json, []),
    openQuestions: parseJson<string[]>(row.open_questions_json, []),
    updatedAt: row.updated_at,
  };
}

export function getBrief(ctx: AppContext, sessionId: string): Brief | null {
  const row = ctx.db.get<any>("SELECT * FROM briefs WHERE session_id = ?", sessionId);
  return row ? rowToBrief(row) : null;
}

export function saveBrief(ctx: AppContext, sessionId: string, brief: Brief): Brief {
  const existing = ctx.db.get<any>("SELECT * FROM briefs WHERE session_id = ?", sessionId);
  const now = nowIso();
  const id = existing?.id ?? uuid();
  const fields = {
    goal: brief.goal,
    audience: brief.audience,
    background: brief.background,
    constraints: brief.constraints,
    outputFormat: brief.outputFormat,
    toneStyle: brief.toneStyle,
    length: brief.length,
  };
  if (existing) {
    ctx.db.run(
      `UPDATE briefs SET version = ?, raw_input = ?, task_json = ?, fields_json = ?, assumptions_json = ?, open_questions_json = ?, lang = ?, updated_at = ? WHERE session_id = ?`,
      brief.version,
      brief.rawInput,
      JSON.stringify(brief.task),
      JSON.stringify(fields),
      JSON.stringify(brief.assumptions),
      JSON.stringify(brief.openQuestions),
      brief.lang,
      now,
      sessionId,
    );
  } else {
    ctx.db.run(
      `INSERT INTO briefs (id, session_id, version, raw_input, task_json, fields_json, assumptions_json, open_questions_json, lang, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      id,
      sessionId,
      brief.version,
      brief.rawInput,
      JSON.stringify(brief.task),
      JSON.stringify(fields),
      JSON.stringify(brief.assumptions),
      JSON.stringify(brief.openQuestions),
      brief.lang,
      now,
      now,
    );
  }
  return { ...brief, id, updatedAt: now };
}

export function getSessionDetail(ctx: AppContext, sessionId: string): SessionDetail {
  const row = getSessionRow(ctx, sessionId);
  const session = sessionRowToPublic(row, ctx) as Session;
  const latestAnalysisRow = ctx.db.get<any>(
    "SELECT * FROM analyses WHERE session_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
    sessionId,
  );
  const brief = getBrief(ctx, sessionId);
  const versions = listVersions(ctx, sessionId, { limit: 50 });
  const backedUp = row.current_version_id ? getVersionById(ctx, row.current_version_id) : null;
  const version = backedUp;
  const events = ctx.db
    .all<any>("SELECT * FROM messages WHERE session_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 20", sessionId)
    .map((m) => {
      const c = parseJson<any>(m.content_json, {});
      return { id: m.id, type: m.type, role: m.role, text: String(c.text ?? c.summary ?? ""), createdAt: m.created_at };
    });
  const searchRunRows = ctx.db.all<any>(
    "SELECT * FROM search_runs WHERE session_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 20",
    sessionId,
  );
  const searchRuns: SearchRun[] = searchRunRows.map(rowToSearchRun);
  return {
    session,
    currentAnalysis: latestAnalysisRow ? rowToAnalysis(latestAnalysisRow) : null,
    brief,
    version,
    versions: versions.items,
    events,
    latestSearchRun: searchRuns[0] ?? null,
    searchRuns,
  };
}

export function getLatestAnalysisRow(ctx: AppContext, sessionId: string): any | null {
  return ctx.db.get<any>("SELECT * FROM analyses WHERE session_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1", sessionId) ?? null;
}

export { rowToAnalysis, rowToVersion };
export const SESSION_STATUS_LABELS = STATUS_LABELS;
