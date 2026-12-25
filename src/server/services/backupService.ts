/** 备份 / 恢复 / 诊断包：全部导出（脱敏）、导入恢复、数据库快照、诊断信息 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AppError } from "../../shared/errors";
import { APP_VERSION, LIMITS } from "../../shared/constants";
import type { AppContext } from "../context";
import { nowIso, parseJson, uuid } from "../storage/db";
import { saveLibraryItem, sanitizeTags, normalizeCategory, type ImportResult } from "./libraryService";

export interface BackupPayload {
  format: "promptcraft-backup";
  formatVersion: 1;
  appVersion: string;
  exportedAt: string;
  /** 会话备份：按条导出（含全部版本、简报、试跑记录摘要、检索记录），不含任何 Key/密文 */
  sessions: Array<{
    title: string;
    status: string;
    rawInput: string;
    searchEnabled: boolean;
    lang: string;
    origin: string;
    createdAt: string;
    updatedAt: string;
    versions: Array<{
      versionNo: number;
      source: string;
      changeType: string;
      action: string | null;
      instruction: string | null;
      targetLang: string | null;
      scope: any;
      contentMd: string;
      changedModules: string[];
      summary: string;
      note: string;
      warnings: any[];
      incomplete: boolean;
      isPartial: boolean;
      createdAt: string;
    }>;
    brief: any | null;
    runs: Array<{
      versionNo: number;
      model: string;
      provider: string;
      status: string;
      answerMd: string;
      rating: number | null;
      note: string | null;
      isGolden: boolean;
      createdAt: string;
    }>;
  }>;
  library: any[];
  crawlSources: Array<{
    name: string;
    url: string;
    category: string;
    enabled: boolean;
    maxItems: number;
    delayMs: number;
    timeoutMs: number;
    concurrency: number;
    robotsMode: string;
    incremental: boolean;
    kind: string;
    sourceRef: string | null;
    note: string;
  }>;
  settings: {
    llmConfigs: Array<{
      name: string;
      providerType: string;
      baseUrl: string;
      model: string;
      temperature: number;
      maxTokens: number;
      disableThinking: boolean;
      isDefault: boolean;
    }>;
    searchConfigs: Array<{
      name: string;
      provider: string;
      baseUrl: string | null;
      maxResults: number;
      maxContextSources: number;
      depth: string;
      timeoutMs: number;
      monthlyLimit: number;
      isActive: boolean;
    }>;
    externalApiEnabled: boolean;
  };
  notes: string[];
}

/** 导出完整备份（脱敏：不含 API Key、密文、调用日志明细） */
export function exportBackup(ctx: AppContext, opts: { includeSessions?: boolean; includeLibrary?: boolean } = {}): BackupPayload {
  const includeSessions = opts.includeSessions !== false;
  const includeLibrary = opts.includeLibrary !== false;
  const payload: BackupPayload = {
    format: "promptcraft-backup",
    formatVersion: 1,
    appVersion: APP_VERSION,
    exportedAt: nowIso(),
    sessions: [],
    library: [],
    crawlSources: [],
    settings: { llmConfigs: [], searchConfigs: [], externalApiEnabled: false },
    notes: [],
  };

  const sessions = ctx.db.all<any>("SELECT * FROM sessions ORDER BY updated_at DESC LIMIT 2000");
  for (const s of sessions) {
    if (includeSessions) {
      const versions = ctx.db.all<any>("SELECT * FROM prompt_versions WHERE session_id = ? ORDER BY version_no ASC", s.id);
      const briefRow = ctx.db.get<any>("SELECT * FROM briefs WHERE session_id = ?", s.id);
      const runRows = ctx.db.all<any>("SELECT * FROM prompt_runs WHERE session_id = ? ORDER BY created_at ASC LIMIT 500", s.id);
      payload.sessions.push({
        title: s.title,
        status: s.status,
        rawInput: s.raw_input,
        searchEnabled: !!s.search_enabled,
        lang: s.lang,
        origin: s.origin,
        createdAt: s.created_at,
        updatedAt: s.updated_at,
        versions: versions.map((v) => ({
          versionNo: v.version_no,
          source: v.source,
          changeType: v.change_type,
          action: v.action ?? null,
          instruction: v.instruction ?? null,
          targetLang: v.target_lang ?? null,
          scope: parseJson(v.scope_json, { mode: "all" }),
          contentMd: v.content_md,
          changedModules: parseJson<string[]>(v.changed_modules_json, []),
          summary: v.summary ?? "",
          note: v.note ?? "",
          warnings: parseJson<any[]>(v.warnings_json, []),
          incomplete: !!v.incomplete,
          isPartial: !!v.is_partial,
          createdAt: v.created_at,
        })),
        brief: briefRow
          ? {
              version: briefRow.version,
              rawInput: briefRow.raw_input,
              task: parseJson(briefRow.task_json, {}),
              fields: parseJson(briefRow.fields_json, {}),
              assumptions: parseJson(briefRow.assumptions_json, []),
              openQuestions: parseJson(briefRow.open_questions_json, []),
              lang: briefRow.lang,
              updatedAt: briefRow.updated_at,
            }
          : null,
        runs: runRows.map((r) => ({
          versionNo: r.version_no,
          model: r.model,
          provider: r.provider,
          status: r.status,
          answerMd: r.answer_md ?? "",
          rating: r.rating ?? null,
          note: r.note ?? null,
          isGolden: !!r.is_golden,
          createdAt: r.created_at,
        })),
      });
    }
  }

  if (includeLibrary) {
    const rows = ctx.db.all<any>("SELECT * FROM library_items ORDER BY updated_at DESC LIMIT 20000");
    payload.library = rows.map((r) => ({
      title: r.title,
      contentMd: r.content_md,
      summary: r.summary,
      category: r.category,
      tags: parseJson<string[]>(r.tags_json, []),
      lang: r.lang,
      source: r.source,
      sourceUrl: r.source_url,
      sourceSite: r.source_site,
      sourceTitle: r.source_title,
      qualityScore: r.quality_score,
      isFavorite: !!r.is_favorite,
      createdAt: r.created_at,
    }));
  }

  payload.crawlSources = ctx.db.all<any>("SELECT * FROM crawl_sources WHERE builtin = 0 ORDER BY created_at ASC").map((r) => ({
    name: r.name,
    url: r.url,
    category: r.category,
    enabled: !!r.enabled,
    maxItems: r.max_items,
    delayMs: r.delay_ms,
    timeoutMs: r.timeout_ms,
    concurrency: r.concurrency ?? 3,
    robotsMode: r.robots_mode ?? "respect",
    incremental: r.incremental === undefined ? true : !!r.incremental,
    kind: r.kind,
    sourceRef: r.source_ref ?? null,
    note: r.note ?? "",
  }));

  payload.settings.llmConfigs = ctx.db.all<any>("SELECT * FROM llm_configs ORDER BY created_at ASC").map((r) => ({
    name: r.name,
    providerType: r.provider_type,
    baseUrl: r.base_url,
    model: r.model,
    temperature: r.temperature,
    maxTokens: r.max_tokens,
    disableThinking: !!r.disable_thinking,
    isDefault: !!r.is_default,
  }));
  payload.settings.searchConfigs = ctx.db.all<any>("SELECT * FROM search_configs ORDER BY created_at ASC").map((r) => ({
    name: r.name,
    provider: r.provider,
    baseUrl: r.base_url ?? null,
    maxResults: r.max_results,
    maxContextSources: r.max_context_sources,
    depth: r.depth,
    timeoutMs: r.timeout_ms,
    monthlyLimit: r.monthly_limit,
    isActive: !!r.is_active,
  }));
  try {
    const row = ctx.db.get<{ value_json: string }>("SELECT value_json FROM app_settings WHERE key = 'external_api_enabled'");
    payload.settings.externalApiEnabled = row ? !!parseJson(row.value_json, false) : false;
  } catch {
    payload.settings.externalApiEnabled = false;
  }
  payload.notes.push(
    "本备份不包含任何 API Key、密钥密文、对外 API Key 哈希与调用日志明细；恢复后需要重新填写模型/搜索 Key。",
    "会话与版本按原样导出用于留存或阅读；导入恢复时仅导入提示词库与自定义抓取来源，不会覆盖现有会话。",
  );
  return payload;
}

export interface RestoreResult {
  sessionsImported: number;
  versionsImported: number;
  library: ImportResult;
  crawlSources: { added: number; skipped: number };
  settings: { llmConfigs: number; searchConfigs: number };
}

/** 从备份恢复：提示词库 + 自定义抓取来源 + （可选）模型/搜索配置壳（无 Key）；会话可选导入为提示词库条目 */
export async function restoreBackup(
  ctx: AppContext,
  payload: any,
  opts: { importSessionsAsLibrary?: boolean } = {},
): Promise<RestoreResult> {
  if (!payload || typeof payload !== "object" || payload.format !== "promptcraft-backup") {
    throw new AppError("VALIDATION_FAILED", "备份文件格式不正确（缺少 format=promptcraft-backup）");
  }
  if (Number(payload.formatVersion) !== 1) {
    throw new AppError("VALIDATION_FAILED", "不支持的备份版本（仅支持 formatVersion=1）");
  }
  if (!Array.isArray(payload.library) || !Array.isArray(payload.sessions)) {
    throw new AppError("VALIDATION_FAILED", "备份内容缺少必要字段（sessions/library）");
  }
  const res: RestoreResult = {
    sessionsImported: 0,
    versionsImported: 0,
    library: { added: 0, duplicates: 0, skipped: 0, errors: [] },
    crawlSources: { added: 0, skipped: 0 },
    settings: { llmConfigs: 0, searchConfigs: 0 },
  };

  // 1) 提示词库
  for (const raw of payload.library) {
    if (!raw || typeof raw !== "object") {
      res.library.skipped++;
      continue;
    }
    const title = String((raw as any).title ?? "").trim();
    const contentMd = String((raw as any).contentMd ?? "").trim();
    if (!title || contentMd.length < 10 || contentMd.length > 50_000) {
      res.library.skipped++;
      if (res.library.errors.length < 5) res.library.errors.push(`库条目「${title || "未命名"}」无效，已跳过`);
      continue;
    }
    try {
      const r = await saveLibraryItem(ctx, {
        title,
        contentMd,
        summary: (raw as any).summary,
        category: normalizeCategory((raw as any).category),
        tags: sanitizeTags((raw as any).tags),
        lang: (raw as any).lang,
        source: ["generated", "manual", "imported", "crawled", "builtin"].includes((raw as any).source) ? (raw as any).source : "imported",
        sourceUrl: (raw as any).sourceUrl ?? null,
        sourceSite: (raw as any).sourceSite ?? null,
        sourceTitle: (raw as any).sourceTitle ?? "",
        qualityScore: typeof (raw as any).qualityScore === "number" ? (raw as any).qualityScore : 60,
      });
      if (r.created) {
        res.library.added++;
      } else res.library.duplicates++;
    } catch {
      res.library.skipped++;
    }
  }

  // 2) 会话 → 作为提示词库条目导入（不覆盖现有会话，仅最终版本）
  if (opts.importSessionsAsLibrary) {
    for (const s of payload.sessions) {
      if (!s || !Array.isArray(s.versions) || s.versions.length === 0) continue;
      const last = s.versions[s.versions.length - 1];
      const contentMd = String(last?.contentMd ?? "").trim();
      if (!contentMd) continue;
      try {
        const r = await saveLibraryItem(ctx, {
          title: String(s.title || "导入的提示词").slice(0, 120),
          contentMd,
          summary: `从备份会话导入（共 ${s.versions.length} 个版本，取最终版）`,
          category: "general",
          tags: [],
          source: "imported",
          sourceTitle: `备份会话：${String(s.title || "").slice(0, 80)}`,
          qualityScore: 75,
        });
        if (r.created) {
          res.sessionsImported++;
          res.versionsImported += s.versions.length;
          res.library.added++;
        } else res.library.duplicates++;
      } catch {
        res.library.skipped++;
      }
    }
  }

  // 3) 抓取来源（自定义；按 url 去重）
  if (Array.isArray(payload.crawlSources)) {
    for (const src of payload.crawlSources.slice(0, 30)) {
      if (!src || !src.url || !src.name) {
        res.crawlSources.skipped++;
        continue;
      }
      const exists = ctx.db.get<{ id: string }>("SELECT id FROM crawl_sources WHERE url = ?", String(src.url));
      if (exists) {
        res.crawlSources.skipped++;
        continue;
      }
      const count = Number(ctx.db.get<{ c: number }>("SELECT COUNT(*) AS c FROM crawl_sources")?.c ?? 0);
      if (count >= 30) {
        res.crawlSources.skipped++;
        continue;
      }
      const now = nowIso();
      try {
        ctx.db.run(
          `INSERT INTO crawl_sources (id, name, url, category, enabled, max_items, delay_ms, timeout_ms, concurrency, robots_mode, incremental, kind, source_ref, note, builtin, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?)`,
          `src_${uuid().slice(0, 8)}`,
          String(src.name).slice(0, 40),
          String(src.url).slice(0, 500),
          normalizeCategory(src.category),
          src.enabled === false ? 0 : 1,
          Math.min(2000, Math.max(1, Number(src.maxItems) || 100)),
          Math.min(5000, Math.max(0, Number(src.delayMs) || 0)),
          Math.min(60000, Math.max(2000, Number(src.timeoutMs) || 15000)),
          Math.min(5, Math.max(1, Number(src.concurrency) || 3)),
          src.robotsMode === "ignore" ? "ignore" : "respect",
          src.incremental === false ? 0 : 1,
          ["page", "github_raw", "sitemap", "builtin"].includes(src.kind) ? src.kind : "page",
          typeof src.sourceRef === "string" ? src.sourceRef : src.sourceRef ? JSON.stringify(src.sourceRef) : null,
          String(src.note ?? "").slice(0, 200),
          now,
          now,
        );
        res.crawlSources.added++;
      } catch {
        res.crawlSources.skipped++;
      }
    }
  }

  // 4) 模型/搜索配置壳（无 Key，仅便于用户快速补 Key）；同名同 baseUrl 已存在时跳过
  const settings = payload.settings;
  if (settings && typeof settings === "object") {
    if (Array.isArray(settings.llmConfigs)) {
      const maxCfg = LIMITS.maxLlmConfigs;
      for (const c of settings.llmConfigs.slice(0, maxCfg)) {
        if (!c || !c.baseUrl || !c.model || !c.name) continue;
        const count = Number(ctx.db.get<{ c: number }>("SELECT COUNT(*) AS c FROM llm_configs")?.c ?? 0);
        if (count >= maxCfg) break;
        const exists = ctx.db.get<{ id: string }>(
          "SELECT id FROM llm_configs WHERE name = ? AND base_url = ? AND model = ?",
          String(c.name),
          String(c.baseUrl),
          String(c.model),
        );
        if (exists) continue;
        const now = nowIso();
        ctx.db.run(
          `INSERT INTO llm_configs (id, name, provider_type, base_url, model, api_key_enc, temperature, max_tokens, disable_thinking, extra_headers_json, capabilities_json, is_default, created_at, updated_at)
           VALUES (?,?,?,?,?,NULL,?,?,?,?,?,0,?,?)`,
          `cfg_${uuid().slice(0, 8)}`,
          String(c.name).slice(0, 30),
          c.providerType === "anthropic" ? "anthropic" : "openai_compat",
          String(c.baseUrl).slice(0, 300),
          String(c.model).slice(0, 100),
          Math.min(1.5, Math.max(0, Number(c.temperature) || 0.7)),
          Math.min(8192, Math.max(512, Number(c.maxTokens) || 4096)),
          c.disableThinking === false ? 0 : 1,
          "{}",
          "{}",
          now,
          now,
        );
        res.settings.llmConfigs++;
      }
    }
    if (Array.isArray(settings.searchConfigs)) {
      for (const c of settings.searchConfigs.slice(0, LIMITS.maxSearchConfigs)) {
        if (!c || !c.name || !["tavily", "brave", "serpapi", "searxng", "custom"].includes(c.provider)) continue;
        const exists = ctx.db.get<{ id: string }>(
          "SELECT id FROM search_configs WHERE name = ? AND provider = ?",
          String(c.name),
          String(c.provider),
        );
        if (exists) continue;
        const now = nowIso();
        ctx.db.run(
          `INSERT INTO search_configs (id, name, provider, base_url, api_key_enc, max_results, max_context_sources, depth, timeout_ms, monthly_limit, extra_json, is_active, created_at, updated_at)
           VALUES (?,?,?,?,NULL,?,?,?,?,?,'{}',0,?,?)`,
          `sc_${uuid().slice(0, 8)}`,
          String(c.name).slice(0, 30),
          c.provider,
          c.baseUrl ? String(c.baseUrl).slice(0, 300) : null,
          Math.min(8, Math.max(1, Number(c.maxResults) || 5)),
          Math.min(6, Math.max(1, Number(c.maxContextSources) || 6)),
          c.depth === "advanced" ? "advanced" : "basic",
          Math.min(20000, Math.max(5000, Number(c.timeoutMs) || 8000)),
          Math.min(5000, Math.max(1, Number(c.monthlyLimit) || 300)),
          now,
          now,
        );
        res.settings.searchConfigs++;
      }
    }
  }
  return res;
}

/** 生成诊断信息（全部脱敏：不含 Key、不含提示词/回答正文） */
export function buildDiagnostics(ctx: AppContext): Record<string, any> {
  const db = ctx.db;
  const count = (table: string): number => Number(db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM ${table}`)?.c ?? 0);
  const safeCount = (table: string): number => {
    try {
      return count(table);
    } catch {
      return 0;
    }
  };
  const userVersion = Number((db.get<any>("PRAGMA user_version") ?? {}).user_version ?? 0);
  const dbFile = ctx.config.dataDir ? path.join(ctx.config.dataDir, "app.db") : "";
  const dbSize = dbFile && fs.existsSync(dbFile) ? fs.statSync(dbFile).size : 0;
  const logsDir = ctx.config.logsDir;
  let logSize = 0;
  let logFiles: string[] = [];
  try {
    logFiles = fs.readdirSync(logsDir).filter((f) => f.endsWith(".log"));
    logSize = logFiles.reduce((n, f) => n + fs.statSync(path.join(logsDir, f)).size, 0);
  } catch {
    /* ignore */
  }
  const skillsDir = path.join(ctx.config.dataDir, "skills");
  let skillFiles = 0;
  try {
    skillFiles = fs.readdirSync(skillsDir).length;
  } catch {
    /* ignore */
  }
  const errorStats = db
    .all<{ code: string; c: number }>(
      "SELECT COALESCE(error_code,'unknown') AS code, COUNT(*) AS c FROM api_calls WHERE status <> 'ok' GROUP BY error_code ORDER BY c DESC LIMIT 10",
    )
    .map((r) => ({ code: r.code, count: r.c }));
  const recentPurposes = db.all<{ purpose: string; c: number; avg_ms: number | null }>(
    "SELECT purpose, COUNT(*) AS c, AVG(latency_ms) AS avg_ms FROM api_calls GROUP BY purpose ORDER BY c DESC LIMIT 15",
  );
  let integrity: string | null = null;
  try {
    const r = db.get<any>("PRAGMA integrity_check");
    integrity = r ? String(Object.values(r)[0]) : null;
  } catch (e) {
    integrity = e instanceof Error ? e.message : String(e);
  }
  return {
    generatedAt: nowIso(),
    app: {
      version: APP_VERSION,
      platform: process.platform,
      arch: process.arch,
      node: process.versions.node,
      electron: process.versions.electron ?? null,
      osRelease: os.release(),
      hostname: os.hostname(),
      cpus: os.cpus()?.length ?? null,
      totalMemMB: Math.round(os.totalmem() / 1024 / 1024),
      freeMemMB: Math.round(os.freemem() / 1024 / 1024),
      uptimeSec: Math.round(process.uptime()),
      portable: process.env.PC_PORTABLE === "1",
      portableDir: process.env.PC_PORTABLE_DIR || null,
    },
    config: {
      host: ctx.config.host,
      port: ctx.config.port,
      dataDir: ctx.config.dataDir,
      logsDir: ctx.config.logsDir,
      logLevel: ctx.config.logLevel,
      mockLlm: ctx.config.mockLlm,
      mockSearch: ctx.config.mockSearch,
      searchEnabledByDefault: ctx.config.searchEnabledByDefault,
      externalApiDefaultEnabled: ctx.config.externalApiDefaultEnabled,
      rulesVersion: ctx.config.rulesVersion,
    },
    database: {
      file: dbFile,
      userVersion,
      ftsReady: db.ftsReady,
      sizeBytes: dbSize,
      integrity,
      counts: {
        sessions: safeCount("sessions"),
        versions: safeCount("prompt_versions"),
        analyses: safeCount("analyses"),
        messages: safeCount("messages"),
        searchRuns: safeCount("search_runs"),
        promptRuns: safeCount("prompt_runs"),
        llmConfigs: safeCount("llm_configs"),
        searchConfigs: safeCount("search_configs"),
        apiCalls: safeCount("api_calls"),
        apiKeys: safeCount("api_keys"),
        externalApiCalls: safeCount("external_api_calls"),
        libraryItems: safeCount("library_items"),
        crawlSources: safeCount("crawl_sources"),
        crawlRuns: safeCount("crawl_runs"),
        crawlUrlCache: safeCount("crawl_url_cache"),
        skillPackages: safeCount("skill_packages"),
      },
    },
    files: { logs: logFiles, logSizeBytes: logSize, skillFiles },
    apiStats: {
      errorCodes: errorStats,
      purposes: recentPurposes.map((p) => ({
        purpose: p.purpose,
        count: p.c,
        avgLatencyMs: p.avg_ms !== null ? Math.round(Number(p.avg_ms)) : null,
      })),
    },
    /** 已注册路由清单（仅路径模式，不含参数值） */
    settings: {
      llmConfigs: db
        .all<any>(
          "SELECT name, provider_type, base_url, model, is_default, capabilities_json, (api_key_enc IS NOT NULL) AS has_key FROM llm_configs",
        )
        .map((r) => ({
          name: r.name,
          providerType: r.provider_type,
          baseUrl: r.base_url,
          model: r.model,
          isDefault: !!r.is_default,
          hasKey: !!r.has_key,
          capabilities: parseJson(r.capabilities_json, {}),
        })),
      searchConfigs: db
        .all<any>(
          "SELECT name, provider, base_url, is_active, depth, max_results, (api_key_enc IS NOT NULL) AS has_key FROM search_configs",
        )
        .map((r) => ({
          name: r.name,
          provider: r.provider,
          baseUrl: r.base_url,
          isActive: !!r.is_active,
          depth: r.depth,
          maxResults: r.max_results,
          hasKey: !!r.has_key,
        })),
      externalApiEnabled: (() => {
        try {
          const row = db.get<{ value_json: string }>("SELECT value_json FROM app_settings WHERE key = 'external_api_enabled'");
          return row ? !!parseJson(row.value_json, false) : false;
        } catch {
          return false;
        }
      })(),
    },
  };
}

/** 数据库在线快照（VACUUM INTO，一致性副本） */
export function createDbSnapshot(ctx: AppContext): { file: string; size: number; createdAt: string } {
  const dir = path.join(ctx.config.dataDir, "backups");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `app-${new Date().toISOString().replace(/[:.]/g, "-")}.db`);
  ctx.db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  const size = fs.statSync(file).size;
  // 只保留最近 10 份快照
  try {
    const snaps = fs
      .readdirSync(dir)
      .filter((f) => f.startsWith("app-") && f.endsWith(".db"))
      .sort();
    for (const old of snaps.slice(0, Math.max(0, snaps.length - 10))) fs.rmSync(path.join(dir, old), { force: true });
  } catch {
    /* ignore */
  }
  return { file, size, createdAt: nowIso() };
}

export function listDbSnapshots(ctx: AppContext): Array<{ file: string; size: number; createdAt: string }> {
  const dir = path.join(ctx.config.dataDir, "backups");
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => f.startsWith("app-") && f.endsWith(".db"))
      .sort()
      .reverse()
      .map((f) => {
        const st = fs.statSync(path.join(dir, f));
        return { file: path.join(dir, f), size: st.size, createdAt: st.mtime.toISOString() };
      });
  } catch {
    return [];
  }
}
