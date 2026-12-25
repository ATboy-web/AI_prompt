/** VersionService：版本创建（事务内自增 version_no）、列表、详情、恢复、对比（§4.7、§9.3.6–9.3.10） */
import { AppError } from "../../shared/errors";
import { LIMITS, CHANGE_TYPE_LABELS, MODULE_LIST, SLOT_LABELS } from "../../shared/constants";
import {
  comparePrompts,
  countChars,
  parsePrompt,
  standardTitle,
  validateStructure,
  type ModuleKey,
  type Scope,
} from "../../shared/structure";
import type { Brief, CompareResponse, PromptVersion, VersionSummary, WarningItem } from "../../shared/types";
import type { AppContext } from "../context";
import { nowIso, parseJson, uuid } from "../storage/db";
import { detectLang } from "../rules/engine";

export interface CreateVersionInput {
  sessionId: string;
  parentVersionId?: string | null;
  source: "initial" | "initial_partial" | "regenerate" | "manual" | "quick_action" | "instruction" | "restore";
  changeType:
    | "initial"
    | "regenerate"
    | "manual_edit"
    | "enrich"
    | "strengthen"
    | "simplify"
    | "rephrase"
    | "proofread"
    | "translate"
    | "instruction"
    | "restore"
    | "complete";
  action?: string | null;
  instruction?: string | null;
  targetLang?: string | null;
  scope?: Scope;
  contentMd: string;
  changedModules?: ModuleKey[];
  summary?: string;
  note?: string;
  warnings?: WarningItem[];
  incomplete?: boolean;
  isPartial?: boolean;
  restoredFromVersionId?: string | null;
  baseVersionId?: string | null;
  searchRunId?: string | null;
  briefId?: string | null;
  templateVersion?: string | null;
  modelConfigId?: string | null;
  promptTokens?: number | null;
  completionTokens?: number | null;
  latencyMs?: number | null;
  lang?: "zh-CN" | "en";
  /** 是否更新会话状态与 current_version_id（默认 true） */
  updateSession?: boolean;
  /** 新的会话状态（默认 reviewing） */
  newStatus?: string;
}

function rowToSummary(row: any): VersionSummary {
  return {
    id: row.id,
    versionNo: row.version_no,
    parentVersionId: row.parent_version_id,
    source: row.source,
    changeType: row.change_type,
    action: row.action,
    changedModules: parseJson<ModuleKey[]>(row.changed_modules_json, []),
    note: row.note ?? "",
    summary: row.summary ?? "",
    warnings: parseJson<WarningItem[]>(row.warnings_json, []),
    incomplete: !!row.incomplete,
    isPartial: !!row.is_partial,
    restoredFromVersionId: row.restored_from_version_id,
    searchRunId: row.search_run_id ?? null,
    createdAt: row.created_at,
  };
}

export function rowToVersion(row: any): PromptVersion {
  const contentMd: string = row.content_md ?? "";
  const parsed = parsePrompt(contentMd);
  const lang = parsed.detectedLang ?? "zh-CN";
  return {
    ...rowToSummary(row),
    sessionId: row.session_id,
    scope: parseJson<Scope>(row.scope_json, { mode: "all" }),
    instruction: row.instruction ?? null,
    targetLang: row.target_lang ?? null,
    contentMd,
    modules: parsed.modules.map((m) => ({ key: m.key, index: m.index, title: standardTitle(m.key, lang), body: m.body })),
    unknownSections: parsed.unknownSections,
    preamble: parsed.preamble,
    lang,
    templateVersion: row.template_version ?? null,
    modelConfigId: row.model_config_id ?? null,
    promptTokens: row.prompt_tokens ?? null,
    completionTokens: row.completion_tokens ?? null,
    latencyMs: row.latency_ms ?? null,
    baseVersionId: row.base_version_id ?? null,
  };
}

/** 在事务内创建版本：计算 version_no、插入、更新会话 current_version_id/status/updated_at */
export function createVersion(ctx: AppContext, input: CreateVersionInput): PromptVersion {
  const content = input.contentMd ?? "";
  if (!content.trim()) throw new AppError("VALIDATION_FAILED", "提示词内容不能为空");
  if (Buffer.byteLength(content, "utf8") > LIMITS.versionContentMaxBytes) {
    throw new AppError("VALIDATION_FAILED", `提示词内容超过 ${LIMITS.versionContentMaxBytes / 1024}KB 上限`);
  }
  const now = nowIso();
  const id = uuid();
  const updateSession = input.updateSession !== false;
  ctx.db.transaction(() => {
    const session = ctx.db.get<any>("SELECT * FROM sessions WHERE id = ?", input.sessionId);
    if (!session) throw new AppError("NOT_FOUND", "会话不存在");
    const maxNo = Number(
      ctx.db.get<{ m: number | null }>("SELECT MAX(version_no) AS m FROM prompt_versions WHERE session_id = ?", input.sessionId)?.m ?? 0,
    );
    const versionNo = maxNo + 1;
    ctx.db.run(
      `INSERT INTO prompt_versions (id, session_id, version_no, parent_version_id, source, change_type, action, instruction, target_lang,
        scope_json, content_md, changed_modules_json, summary, note, warnings_json, incomplete, is_partial, restored_from_version_id,
        base_version_id, search_run_id, brief_id, template_version, model_config_id, prompt_tokens, completion_tokens, latency_ms, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id,
      input.sessionId,
      versionNo,
      input.parentVersionId ?? null,
      input.source,
      input.changeType,
      input.action ?? null,
      input.instruction ?? null,
      input.targetLang ?? null,
      JSON.stringify(input.scope ?? { mode: "all" }),
      content,
      JSON.stringify(input.changedModules ?? []),
      (input.summary ?? "").slice(0, 300),
      (input.note ?? "").slice(0, 200),
      JSON.stringify(input.warnings ?? []),
      input.incomplete ? 1 : 0,
      input.isPartial ? 1 : 0,
      input.restoredFromVersionId ?? null,
      input.baseVersionId ?? input.parentVersionId ?? null,
      input.searchRunId ?? null,
      input.briefId ?? null,
      input.templateVersion ?? null,
      input.modelConfigId ?? null,
      input.promptTokens ?? null,
      input.completionTokens ?? null,
      input.latencyMs ?? null,
      now,
    );
    if (updateSession) {
      const lang = input.lang ?? detectLang(content);
      ctx.db.run(
        "UPDATE sessions SET current_version_id = ?, status = ?, lang = ?, error_code = NULL, updated_at = ? WHERE id = ?",
        id,
        input.newStatus ?? "reviewing",
        lang,
        now,
        input.sessionId,
      );
    }
    if (input.searchRunId) {
      ctx.db.run("UPDATE search_runs SET version_id = ? WHERE id = ?", id, input.searchRunId);
    }
    // 版本保留策略：超过上限（默认 200）时淘汰最旧的「安全版本」，防止长会话无限增长（§F10-06 / P-10）
    pruneOldVersions(ctx, input.sessionId);
  });
  const row = ctx.db.get<any>("SELECT * FROM prompt_versions WHERE id = ?", id);
  return rowToVersion(row);
}

/**
 * 版本保留策略：每个会话保留最近 LIMITS.maxVersionsPerSession 个版本。
 * 安全规则：当前版本、被仍存活的版本作为 parent/restoredFrom/base 引用的版本永不淘汰；
 * 试跑记录（prompt_runs）保留（其 version_id 变为历史值，依赖 version_no 显示）；search_runs.version_id 置空避免悬挂。
 */
export function pruneOldVersions(ctx: AppContext, sessionId: string, keep = LIMITS.maxVersionsPerSession): { pruned: number } {
  const session = ctx.db.get<any>("SELECT current_version_id FROM sessions WHERE id = ?", sessionId);
  if (!session) return { pruned: 0 };
  const rows = ctx.db.all<{ id: string; version_no: number }>(
    "SELECT id, version_no FROM prompt_versions WHERE session_id = ? ORDER BY version_no DESC",
    sessionId,
  );
  if (rows.length <= keep) return { pruned: 0 };
  const keepSet = new Set(rows.slice(0, keep).map((r) => r.id));
  if (session.current_version_id) keepSet.add(session.current_version_id);
  // 存活版本引用的版本（parent / restored_from / base）不能被删除：迭代到不动点
  const refRows = ctx.db.all<{
    id: string;
    parent_version_id: string | null;
    restored_from_version_id: string | null;
    base_version_id: string | null;
  }>("SELECT id, parent_version_id, restored_from_version_id, base_version_id FROM prompt_versions WHERE session_id = ?", sessionId);
  let changed = true;
  while (changed) {
    changed = false;
    for (const r of refRows) {
      if (!keepSet.has(r.id)) continue;
      for (const ref of [r.parent_version_id, r.restored_from_version_id, r.base_version_id]) {
        if (ref && !keepSet.has(ref)) {
          keepSet.add(ref);
          changed = true;
        }
      }
    }
  }
  const toDelete = rows.filter((r) => !keepSet.has(r.id)).map((r) => r.id);
  if (toDelete.length === 0) return { pruned: 0 };
  // 触发器禁止 DELETE；临时移除并在 finally 中重建（与 deleteSession 相同的做法）
  ctx.db.exec("DROP TRIGGER IF EXISTS trg_versions_no_delete;");
  try {
    for (const vid of toDelete) {
      // 清理指向被删版本的外键（parent / restored_from / base 均为可空）
      ctx.db.run("UPDATE prompt_versions SET parent_version_id = NULL WHERE parent_version_id = ?", vid);
      ctx.db.run("UPDATE prompt_versions SET restored_from_version_id = NULL WHERE restored_from_version_id = ?", vid);
      ctx.db.run("UPDATE prompt_versions SET base_version_id = NULL WHERE base_version_id = ?", vid);
      ctx.db.run("DELETE FROM prompt_versions WHERE id = ? AND session_id = ?", vid, sessionId);
    }
    // 搜索记录不悬挂到已删除版本
    const ph = toDelete.map(() => "?").join(",");
    ctx.db.run(`UPDATE search_runs SET version_id = NULL WHERE version_id IN (${ph})`, ...toDelete);
    // qa_stats.base_version_id 无外键约束，保留历史即可
  } finally {
    ctx.db.exec(`CREATE TRIGGER IF NOT EXISTS trg_versions_no_delete BEFORE DELETE ON prompt_versions
BEGIN SELECT RAISE(ABORT, 'prompt_versions is append-only (session cascade delete handled by application)'); END;`);
  }
  return { pruned: toDelete.length };
}

export function getVersion(ctx: AppContext, sessionId: string, versionId: string): PromptVersion {
  const row = ctx.db.get<any>("SELECT * FROM prompt_versions WHERE id = ? AND session_id = ?", versionId, sessionId);
  if (!row) throw new AppError("NOT_FOUND", "版本不存在");
  return rowToVersion(row);
}

export function getLatestVersion(ctx: AppContext, sessionId: string): PromptVersion | null {
  const s = ctx.db.get<any>("SELECT current_version_id FROM sessions WHERE id = ?", sessionId);
  if (!s?.current_version_id) return null;
  const row = ctx.db.get<any>("SELECT * FROM prompt_versions WHERE id = ?", s.current_version_id);
  return row ? rowToVersion(row) : null;
}

export function listVersions(
  ctx: AppContext,
  sessionId: string,
  opts: { limit?: number; before?: number } = {},
): { currentVersionId: string | null; items: VersionSummary[]; total: number } {
  const session = ctx.db.get<any>("SELECT current_version_id FROM sessions WHERE id = ?", sessionId);
  if (!session) throw new AppError("NOT_FOUND", "会话不存在");
  const limit = Math.min(LIMITS.maxVersionsPerSession, Math.max(1, opts.limit ?? 50));
  const total = Number(ctx.db.get<{ c: number }>("SELECT COUNT(*) AS c FROM prompt_versions WHERE session_id = ?", sessionId)?.c ?? 0);
  const rows = opts.before
    ? ctx.db.all<any>(
        "SELECT * FROM prompt_versions WHERE session_id = ? AND version_no < ? ORDER BY version_no DESC LIMIT ?",
        sessionId,
        opts.before,
        limit,
      )
    : ctx.db.all<any>("SELECT * FROM prompt_versions WHERE session_id = ? ORDER BY version_no DESC LIMIT ?", sessionId, limit);
  return { currentVersionId: session.current_version_id ?? null, items: rows.map(rowToSummary), total };
}

export function compareVersions(ctx: AppContext, sessionId: string, baseVersionId: string, targetVersionId: string): CompareResponse {
  const base = getVersion(ctx, sessionId, baseVersionId);
  const target = getVersion(ctx, sessionId, targetVersionId);
  const started = Date.now();
  const res = comparePrompts(base.contentMd, target.contentMd, target.lang);
  if (Date.now() - started > 2000) throw new AppError("INTERNAL", "版本对比计算超时");
  return {
    base: { versionId: base.id, versionNo: base.versionNo },
    target: { versionId: target.id, versionNo: target.versionNo },
    identical: res.identical,
    modules: res.modules,
    summary: res.summary,
  };
}
/** 恢复版本：以目标版本完整文本创建新版本（内容逐字节一致，F10-03/F10-04） */
export function restoreVersion(
  ctx: AppContext,
  sessionId: string,
  targetVersionId: string,
  baseVersionId: string,
): { version: PromptVersion; session: any } {
  const session = ctx.db.get<any>("SELECT * FROM sessions WHERE id = ?", sessionId);
  if (!session) throw new AppError("NOT_FOUND", "会话不存在");
  if (session.status !== "reviewing") throw new AppError("SESSION_STATE_CONFLICT");
  if (session.current_version_id !== baseVersionId)
    throw new AppError("VERSION_CONFLICT", "内容已在别处更新，请载入最新版本", { currentVersionId: session.current_version_id });
  const target = getVersion(ctx, sessionId, targetVersionId);
  const current = getVersion(ctx, sessionId, session.current_version_id);
  let note = `恢复自 v${target.versionNo}`;
  const baseParsed = parsePrompt(current.contentMd);
  const targetParsed = parsePrompt(target.contentMd);
  const changed: ModuleKey[] = [];
  for (const key of MODULE_LIST.map((m) => m.key)) {
    const b = baseParsed.modules.find((m) => m.key === key)?.body ?? "";
    const t = targetParsed.modules.find((m) => m.key === key)?.body ?? "";
    if (b.trim() !== t.trim()) changed.push(key);
  }
  if (changed.length === 0) note += "（与当前版本内容一致）";
  const warnings: WarningItem[] = [...target.warnings];
  const incomplete = !!target.incomplete;
  if (incomplete) {
    warnings.push({ code: "restored_incomplete_version", message: "该版本生成不完整，部分模块可能缺失" });
  }
  const version = createVersion(ctx, {
    sessionId,
    parentVersionId: current.id,
    source: "restore",
    changeType: "restore",
    scope: { mode: "all" },
    contentMd: target.contentMd,
    changedModules: changed,
    summary: `恢复到 v${target.versionNo}`,
    note,
    warnings,
    incomplete,
    isPartial: target.isPartial,
    restoredFromVersionId: target.id,
    baseVersionId: current.id,
    lang: target.lang,
  });
  return { version, session: getSessionPublic(ctx, sessionId) };
}

export function getSessionPublic(ctx: AppContext, sessionId: string): any {
  const row = ctx.db.get<any>("SELECT * FROM sessions WHERE id = ?", sessionId);
  if (!row) throw new AppError("NOT_FOUND", "会话不存在");
  return sessionRowToPublic(row, ctx);
}

export function sessionRowToPublic(row: any, ctx?: AppContext): any {
  let versionNo: number | null = null;
  if (row.current_version_id && ctx) {
    const v = ctx.db.get<{ version_no: number }>("SELECT version_no FROM prompt_versions WHERE id = ?", row.current_version_id);
    versionNo = v?.version_no ?? null;
  }
  return {
    id: row.id,
    title: row.title,
    status: row.status,
    rawInput: row.raw_input,
    inputLen: row.input_len,
    searchEnabled: !!row.search_enabled,
    origin: row.origin,
    currentVersionId: row.current_version_id ?? null,
    currentVersionNo: versionNo,
    analysisRound: row.analysis_round,
    clarifyRound: row.clarify_round,
    lang: row.lang,
    errorCode: row.error_code ?? null,
    modelConfigId: row.model_config_id ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function scopeLabel(scope: Scope, lang: "zh-CN" | "en" = "zh-CN"): string {
  if (scope.mode === "all") return "全部模块";
  const names = scope.keys.map((k) => standardTitle(k, lang).replace(/^\d+\.\s*/, ""));
  return `模块：${names.join("、")}`;
}

export function changeLabel(changeType: string): string {
  return CHANGE_TYPE_LABELS[changeType] ?? changeType;
}

export function computeChangedModules(baseText: string, newText: string): ModuleKey[] {
  const a = parsePrompt(baseText);
  const b = parsePrompt(newText);
  const out: ModuleKey[] = [];
  for (const key of MODULE_LIST.map((m) => m.key)) {
    const x = a.modules.find((m) => m.key === key)?.body ?? "";
    const y = b.modules.find((m) => m.key === key)?.body ?? "";
    if (x.trim() !== y.trim()) out.push(key);
  }
  return out;
}

/** 手动编辑保存（§9.3.6、F07） */
export function saveManualEdit(
  ctx: AppContext,
  sessionId: string,
  input: { baseVersionId?: string; mode: "whole" | "module"; contentMd?: string; moduleKey?: string; body?: string },
): { version: PromptVersion; session: any } {
  const session = ctx.db.get<any>("SELECT * FROM sessions WHERE id = ?", sessionId);
  if (!session) throw new AppError("NOT_FOUND", "会话不存在");
  if (session.status !== "reviewing") throw new AppError("SESSION_STATE_CONFLICT");
  if (!input.baseVersionId || input.baseVersionId !== session.current_version_id) {
    throw new AppError("VERSION_CONFLICT", "内容已在别处更新，请载入最新版本", { currentVersionId: session.current_version_id });
  }
  const base = getVersion(ctx, sessionId, session.current_version_id);
  const lang = base.lang;
  let newContent: string;
  let scope: Scope;
  let note: string;
  let changed: ModuleKey[];
  const warnings: WarningItem[] = [];

  if (input.mode === "whole") {
    const contentMd = String(input.contentMd ?? "");
    if (contentMd.trim().length < LIMITS.editorMin) throw new AppError("VALIDATION_FAILED", "内容不能为空");
    if (contentMd.length > LIMITS.editorMax) throw new AppError("VALIDATION_FAILED", `内容最多 ${LIMITS.editorMax} 字`);
    if (contentMd.replace(/\r\n?/g, "\n").trim() === base.contentMd.replace(/\r\n?/g, "\n").trim()) {
      throw new AppError("NO_CHANGES", "内容没有变化");
    }
    newContent = contentMd.replace(/\r\n?/g, "\n");
    scope = { mode: "all" };
    note = "手动编辑：整篇";
    const parsed = parsePrompt(newContent);
    const v = validateStructure(parsed);
    if (!v.ok) {
      const miss = [...v.missingKeys, ...v.emptyKeys].map((k) => standardTitle(k, lang).replace(/^\d+\.\s*/, ""));
      warnings.push({ code: "structure_incomplete", message: `结构不完整：缺少或为空的模块 ${miss.join("、")}` });
    }
    if (parsed.strippedPrefix) warnings.push({ code: "structure_incomplete", message: "正文开头存在不属于 8 模块的内容，已保留原样" });
    changed = computeChangedModules(base.contentMd, newContent);
    if (changed.length === 0) throw new AppError("NO_CHANGES", "内容没有变化");
  } else {
    const key = String(input.moduleKey ?? "") as ModuleKey;
    if (!MODULE_LIST.some((m) => m.key === key)) throw new AppError("VALIDATION_FAILED", "不支持的模块");
    const body = String(input.body ?? "").replace(/\r\n?/g, "\n");
    if (body.length > 8000) throw new AppError("VALIDATION_FAILED", "模块正文最多 8000 字");
    const parsed = parsePrompt(base.contentMd);
    const existing = parsed.modules.find((m) => m.key === key);
    if (existing && existing.body.trim() === body.trim()) throw new AppError("NO_CHANGES", "内容没有变化");
    if (!existing && base.contentMd.includes(body.trim()) && body.trim() !== "") throw new AppError("NO_CHANGES", "内容没有变化");
    const mods = [...parsed.modules];
    const idx = mods.findIndex((m) => m.key === key);
    if (idx >= 0) {
      mods[idx] = { ...mods[idx], body: body.trim(), title: standardTitle(key, lang), rawTitle: standardTitle(key, lang) };
    } else {
      const newIdx = MODULE_LIST.find((m) => m.key === key)!.index;
      mods.push({
        index: newIdx,
        key,
        rawTitle: standardTitle(key, lang),
        title: standardTitle(key, lang),
        body: body.trim(),
        startLine: 0,
        endLine: 0,
      });
    }
    mods.sort((a, b) => a.index - b.index);
    newContent = composeFromModules(parsed.preamble, parsed.unknownSections, mods, lang);
    scope = { mode: "module", keys: [key] };
    note = `手动编辑：${standardTitle(key, lang)}`;
    changed = [key];
  }

  const version = createVersion(ctx, {
    sessionId,
    parentVersionId: base.id,
    baseVersionId: base.id,
    source: "manual",
    changeType: "manual_edit",
    scope,
    contentMd: newContent,
    changedModules: changed,
    summary: "手动编辑",
    note,
    warnings,
    lang,
    templateVersion: null,
    modelConfigId: null,
  });
  return { version, session: getSessionPublic(ctx, sessionId) };
}

export function composeFromModules(
  preamble: string,
  unknownSections: { title: string; body: string }[],
  modules: { key: ModuleKey; body: string }[],
  lang: "zh-CN" | "en",
): string {
  const parts: string[] = [];
  if (preamble.trim()) parts.push(preamble.trim());
  for (const m of modules) {
    const body = (m.body ?? "").trim();
    parts.push(`## ${standardTitle(m.key, lang)}${body ? `\n\n${body}` : ""}`);
  }
  for (const u of unknownSections) {
    parts.push(`## ${u.title}${u.body.trim() ? `\n\n${u.body.trim()}` : ""}`);
  }
  return parts.join("\n\n").trim() + "\n";
}

/** 导出 Markdown 文件内容与安全文件名（F06-03） */
export function buildExport(
  ctx: AppContext,
  sessionId: string,
  versionId?: string | null,
): { filename: string; content: string; versionNo: number } {
  const session = ctx.db.get<any>("SELECT * FROM sessions WHERE id = ?", sessionId);
  if (!session) throw new AppError("NOT_FOUND", "会话不存在");
  const vid = versionId || session.current_version_id;
  if (!vid) throw new AppError("NOT_FOUND", "尚无版本可导出");
  const version = getVersion(ctx, sessionId, vid);
  const safeTitle = sanitizeFilename(session.title || "提示词");
  const filename = `${safeTitle}_v${version.versionNo}.md`;
  return { filename, content: version.contentMd.replace(/\r\n?/g, "\n"), versionNo: version.versionNo };
}

export function sanitizeFilename(name: string): string {
  const cleaned = (name || "提示词")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/[. ]+$/g, "")
    .trim();
  return (cleaned || "提示词").slice(0, 60);
}

export { countChars, SLOT_LABELS };
export type { Brief };
