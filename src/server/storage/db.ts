/** 数据库层：node:sqlite（Electron 45 内置 Node 24 支持），单文件 app.db，WAL，外键，迁移（§8.2） */
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export type Row = Record<string, any>;

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS llm_configs (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  provider_type    TEXT NOT NULL DEFAULT 'openai_compat',
  base_url         TEXT NOT NULL,
  model            TEXT NOT NULL,
  api_key_enc      BLOB,
  temperature      REAL NOT NULL DEFAULT 0.7 CHECK (temperature BETWEEN 0 AND 1.5),
  max_tokens       INTEGER NOT NULL DEFAULT 4096 CHECK (max_tokens BETWEEN 512 AND 8192),
  disable_thinking INTEGER NOT NULL DEFAULT 1 CHECK (disable_thinking IN (0,1)),
  extra_headers_json TEXT NOT NULL DEFAULT '{}',
  capabilities_json  TEXT NOT NULL DEFAULT '{}',
  is_default       INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0,1)),
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_llm_configs_default ON llm_configs(is_default) WHERE is_default = 1;

CREATE TABLE IF NOT EXISTS sessions (
  id                 TEXT PRIMARY KEY,
  title              TEXT NOT NULL,
  status             TEXT NOT NULL DEFAULT 'draft'
                     CHECK (status IN ('draft','analyzing','clarifying','ready','generating','reviewing','revising','error')),
  prev_stable_status TEXT,
  raw_input          TEXT NOT NULL DEFAULT '',
  input_len          INTEGER NOT NULL DEFAULT 0,
  search_enabled     INTEGER NOT NULL DEFAULT 0 CHECK (search_enabled IN (0,1)),
  origin             TEXT NOT NULL DEFAULT 'web' CHECK (origin IN ('web','api')),
  current_version_id TEXT,
  analysis_round     INTEGER NOT NULL DEFAULT 0,
  clarify_round      INTEGER NOT NULL DEFAULT 1,
  lang               TEXT NOT NULL DEFAULT 'zh-CN',
  error_code         TEXT,
  model_config_id    TEXT REFERENCES llm_configs(id) ON DELETE SET NULL,
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_sessions_updated ON sessions(updated_at DESC);
CREATE INDEX IF NOT EXISTS ix_sessions_status  ON sessions(status);
CREATE INDEX IF NOT EXISTS ix_sessions_origin  ON sessions(origin);

CREATE TABLE IF NOT EXISTS analyses (
  id                  TEXT PRIMARY KEY,
  session_id          TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  round               INTEGER NOT NULL,
  stage               TEXT NOT NULL,
  engine              TEXT NOT NULL,
  score               REAL NOT NULL,
  decision            TEXT NOT NULL,
  slots_json          TEXT NOT NULL,
  ambiguities_json    TEXT NOT NULL DEFAULT '[]',
  questions_json      TEXT NOT NULL DEFAULT '[]',
  brief_draft_json    TEXT NOT NULL DEFAULT '{}',
  factors_json        TEXT NOT NULL DEFAULT '{}',
  forced_no_clarify   INTEGER NOT NULL DEFAULT 0,
  template_version    TEXT,
  model_config_id     TEXT,
  prompt_tokens       INTEGER,
  completion_tokens   INTEGER,
  latency_ms          INTEGER,
  created_at          TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_analyses_session ON analyses(session_id, created_at);

CREATE TABLE IF NOT EXISTS briefs (
  id                  TEXT PRIMARY KEY,
  session_id          TEXT NOT NULL UNIQUE REFERENCES sessions(id) ON DELETE CASCADE,
  version             INTEGER NOT NULL DEFAULT 1,
  raw_input           TEXT NOT NULL,
  task_json           TEXT NOT NULL,
  fields_json         TEXT NOT NULL,
  assumptions_json    TEXT NOT NULL DEFAULT '[]',
  open_questions_json TEXT NOT NULL DEFAULT '[]',
  lang                TEXT NOT NULL DEFAULT 'zh-CN',
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS prompt_versions (
  id                      TEXT PRIMARY KEY,
  session_id              TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  version_no              INTEGER NOT NULL,
  parent_version_id       TEXT REFERENCES prompt_versions(id) ON DELETE SET NULL,
  source                  TEXT NOT NULL CHECK (source IN
                          ('initial','initial_partial','regenerate','manual','quick_action','instruction','restore')),
  change_type             TEXT NOT NULL CHECK (change_type IN
                          ('initial','regenerate','manual_edit','enrich','strengthen','simplify','rephrase',
                           'proofread','translate','instruction','restore','complete')),
  action                  TEXT,
  instruction             TEXT,
  target_lang             TEXT,
  scope_json              TEXT NOT NULL DEFAULT '{"mode":"all"}',
  content_md              TEXT NOT NULL,
  changed_modules_json    TEXT NOT NULL DEFAULT '[]',
  summary                 TEXT,
  note                    TEXT,
  warnings_json           TEXT NOT NULL DEFAULT '[]',
  incomplete              INTEGER NOT NULL DEFAULT 0 CHECK (incomplete IN (0,1)),
  is_partial              INTEGER NOT NULL DEFAULT 0 CHECK (is_partial IN (0,1)),
  restored_from_version_id TEXT REFERENCES prompt_versions(id) ON DELETE SET NULL,
  base_version_id         TEXT,
  search_run_id           TEXT,
  brief_id                TEXT REFERENCES briefs(id) ON DELETE SET NULL,
  template_version        TEXT,
  model_config_id         TEXT,
  prompt_tokens           INTEGER,
  completion_tokens       INTEGER,
  latency_ms              INTEGER,
  created_at              TEXT NOT NULL,
  UNIQUE (session_id, version_no)
);
CREATE INDEX IF NOT EXISTS ix_versions_session ON prompt_versions(session_id, version_no DESC);
CREATE TRIGGER IF NOT EXISTS trg_versions_no_delete BEFORE DELETE ON prompt_versions
BEGIN SELECT RAISE(ABORT, 'prompt_versions is append-only (session cascade delete handled by application)'); END;

CREATE TABLE IF NOT EXISTS idempotency_keys (
  key           TEXT PRIMARY KEY,
  session_id    TEXT,
  endpoint      TEXT NOT NULL,
  response_json TEXT NOT NULL,
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS analysis_cache (
  cache_key      TEXT PRIMARY KEY,
  analysis_json  TEXT NOT NULL,
  template_version TEXT NOT NULL,
  created_at     TEXT NOT NULL,
  expires_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS qa_stats (
  id              TEXT PRIMARY KEY,
  session_id      TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  action_type     TEXT NOT NULL,
  base_version_id TEXT,
  accepted        INTEGER NOT NULL DEFAULT 0 CHECK (accepted IN (0,1)),
  created_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS search_configs (
  id                   TEXT PRIMARY KEY,
  name                 TEXT NOT NULL,
  provider             TEXT NOT NULL CHECK (provider IN ('tavily','brave','serpapi','searxng','custom')),
  base_url             TEXT,
  api_key_enc          BLOB,
  max_results          INTEGER NOT NULL DEFAULT 5 CHECK (max_results BETWEEN 1 AND 8),
  max_context_sources  INTEGER NOT NULL DEFAULT 6 CHECK (max_context_sources BETWEEN 1 AND 6),
  depth                TEXT NOT NULL DEFAULT 'basic' CHECK (depth IN ('basic','advanced')),
  timeout_ms           INTEGER NOT NULL DEFAULT 8000 CHECK (timeout_ms BETWEEN 5000 AND 20000),
  monthly_limit        INTEGER NOT NULL DEFAULT 300 CHECK (monthly_limit BETWEEN 1 AND 5000),
  extra_json           TEXT NOT NULL DEFAULT '{}',
  is_active            INTEGER NOT NULL DEFAULT 0 CHECK (is_active IN (0,1)),
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_search_configs_active ON search_configs(is_active) WHERE is_active = 1;

CREATE TABLE IF NOT EXISTS search_runs (
  id                TEXT PRIMARY KEY,
  session_id        TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  stage             TEXT NOT NULL CHECK (stage IN ('generate','revise','run_tool')),
  version_id        TEXT,
  prompt_run_id     TEXT,
  config_id         TEXT REFERENCES search_configs(id) ON DELETE SET NULL,
  provider          TEXT NOT NULL,
  status            TEXT NOT NULL CHECK (status IN ('running','done','failed','skipped')),
  queries_json      TEXT NOT NULL DEFAULT '[]',
  results_json      TEXT NOT NULL DEFAULT '[]',
  sources_json      TEXT NOT NULL DEFAULT '[]',
  results_count     INTEGER NOT NULL DEFAULT 0,
  cache_hit         INTEGER NOT NULL DEFAULT 0 CHECK (cache_hit IN (0,1)),
  latency_ms        INTEGER,
  error_code        TEXT,
  warnings_json     TEXT NOT NULL DEFAULT '[]',
  filter_version    TEXT NOT NULL DEFAULT 'v1',
  credits_estimate  INTEGER,
  created_at        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_search_runs_session ON search_runs(session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_search_runs_version ON search_runs(version_id);

CREATE TABLE IF NOT EXISTS search_cache (
  cache_key     TEXT PRIMARY KEY,
  provider      TEXT NOT NULL,
  query         TEXT NOT NULL,
  results_json  TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  expires_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_search_cache_expires ON search_cache(expires_at);

CREATE TABLE IF NOT EXISTS search_usage_counter (
  config_id     TEXT NOT NULL REFERENCES search_configs(id) ON DELETE CASCADE,
  month         TEXT NOT NULL,
  calls         INTEGER NOT NULL DEFAULT 0,
  credits_sum   INTEGER NOT NULL DEFAULT 0,
  failed_calls  INTEGER NOT NULL DEFAULT 0,
  updated_at    TEXT NOT NULL,
  PRIMARY KEY (config_id, month)
);

CREATE TABLE IF NOT EXISTS prompt_runs (
  id                TEXT PRIMARY KEY,
  session_id        TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  version_id        TEXT NOT NULL,
  version_no        INTEGER NOT NULL,
  model_config_id   TEXT REFERENCES llm_configs(id) ON DELETE SET NULL,
  provider          TEXT NOT NULL,
  model             TEXT NOT NULL,
  status            TEXT NOT NULL CHECK (status IN ('queued','running','done','failed','stopped')),
  answer_md         TEXT NOT NULL DEFAULT '',
  finish_reason     TEXT,
  error_code        TEXT,
  incomplete        INTEGER NOT NULL DEFAULT 0 CHECK (incomplete IN (0,1)),
  stopped           INTEGER NOT NULL DEFAULT 0 CHECK (stopped IN (0,1)),
  prompt_tokens     INTEGER,
  completion_tokens INTEGER,
  usage_estimated   INTEGER NOT NULL DEFAULT 0 CHECK (usage_estimated IN (0,1)),
  latency_ms        INTEGER,
  first_token_ms    INTEGER,
  cost_estimate     REAL,
  currency          TEXT,
  tools_enabled     INTEGER NOT NULL DEFAULT 0 CHECK (tools_enabled IN (0,1)),
  tool_rounds       INTEGER NOT NULL DEFAULT 0,
  tool_trace_json   TEXT NOT NULL DEFAULT '[]',
  extra_message     TEXT,
  placeholder_json  TEXT NOT NULL DEFAULT '{}',
  temperature       REAL,
  rating            INTEGER CHECK (rating IS NULL OR rating BETWEEN 1 AND 5),
  note              TEXT,
  is_golden         INTEGER NOT NULL DEFAULT 0 CHECK (is_golden IN (0,1)),
  created_at        TEXT NOT NULL,
  finished_at       TEXT
);
CREATE INDEX IF NOT EXISTS ix_prompt_runs_session ON prompt_runs(session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_prompt_runs_version ON prompt_runs(version_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS ux_prompt_runs_active ON prompt_runs(session_id) WHERE status IN ('queued','running');

CREATE TABLE IF NOT EXISTS api_tokens (
  id                 TEXT PRIMARY KEY,
  model_config_id    TEXT NOT NULL UNIQUE REFERENCES llm_configs(id) ON DELETE CASCADE,
  input_per_million  REAL NOT NULL DEFAULT 0 CHECK (input_per_million >= 0),
  output_per_million REAL NOT NULL DEFAULT 0 CHECK (output_per_million >= 0),
  currency           TEXT NOT NULL DEFAULT 'CNY' CHECK (currency IN ('CNY','USD')),
  updated_at         TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS api_calls (
  id                TEXT PRIMARY KEY,
  created_at        TEXT NOT NULL,
  purpose           TEXT NOT NULL CHECK (purpose IN
                    ('analyze','generate','revise','repair','search_plan','run','run_tool','search','search_test','test_connection','models_list','external_api')),
  config_id         TEXT,
  provider          TEXT NOT NULL,
  model             TEXT,
  session_id        TEXT,
  run_id            TEXT,
  search_run_id     TEXT,
  latency_ms        INTEGER,
  first_token_ms    INTEGER,
  prompt_tokens     INTEGER,
  completion_tokens INTEGER,
  usage_estimated   INTEGER NOT NULL DEFAULT 0 CHECK (usage_estimated IN (0,1)),
  cost_estimate     REAL,
  currency          TEXT,
  status            TEXT NOT NULL CHECK (status IN ('ok','error','aborted','intercepted')),
  error_code        TEXT,
  http_status       INTEGER
);
CREATE INDEX IF NOT EXISTS ix_api_calls_created ON api_calls(created_at DESC);
CREATE INDEX IF NOT EXISTS ix_api_calls_purpose ON api_calls(purpose, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_api_calls_session ON api_calls(session_id, created_at DESC);

CREATE TABLE IF NOT EXISTS api_keys (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  key_hash      TEXT NOT NULL UNIQUE,
  key_prefix    TEXT NOT NULL,
  salt          TEXT NOT NULL,
  rate_per_min  INTEGER NOT NULL DEFAULT 30 CHECK (rate_per_min BETWEEN 1 AND 600),
  daily_limit   INTEGER NOT NULL DEFAULT 2000 CHECK (daily_limit BETWEEN 1 AND 100000),
  created_at    TEXT NOT NULL,
  last_used_at  TEXT,
  revoked_at    TEXT,
  expires_at    TEXT,
  scopes_json   TEXT NOT NULL DEFAULT '["generate","revise","run"]'
);
CREATE TABLE IF NOT EXISTS api_rate_limits (
  key_id     TEXT NOT NULL REFERENCES api_keys(id) ON DELETE CASCADE,
  day        TEXT NOT NULL,
  minute     TEXT NOT NULL,
  cnt        INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (key_id, day, minute)
);
CREATE TABLE IF NOT EXISTS external_api_calls (
  id           TEXT PRIMARY KEY,
  key_id       TEXT NOT NULL REFERENCES api_keys(id) ON DELETE CASCADE,
  method       TEXT NOT NULL,
  path         TEXT NOT NULL,
  status       INTEGER NOT NULL,
  error_code   TEXT,
  latency_ms   INTEGER,
  session_id   TEXT,
  request_hash TEXT,
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_external_calls_key ON external_api_calls(key_id, created_at DESC);

CREATE TABLE IF NOT EXISTS messages (
  id           TEXT PRIMARY KEY,
  session_id   TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  role         TEXT NOT NULL CHECK (role IN ('user','assistant','system')),
  type         TEXT NOT NULL,
  content_json TEXT NOT NULL,
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_messages_session ON messages(session_id, created_at);

CREATE TABLE IF NOT EXISTS app_settings (
  key        TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- ---------- 提示词库（保存/抓取的提示词，独立于会话版本） ----------
CREATE TABLE IF NOT EXISTS library_items (
  id              TEXT PRIMARY KEY,
  title           TEXT NOT NULL,
  content_md      TEXT NOT NULL,
  summary         TEXT NOT NULL DEFAULT '',
  category        TEXT NOT NULL DEFAULT 'general',
  tags_json       TEXT NOT NULL DEFAULT '[]',
  lang            TEXT NOT NULL DEFAULT 'zh-CN',
  source          TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('generated','manual','imported','crawled','builtin')),
  source_url      TEXT,
  source_site     TEXT,
  source_domain   TEXT,
  source_title    TEXT NOT NULL DEFAULT '',
  fingerprint     TEXT NOT NULL,
  content_hash    TEXT NOT NULL DEFAULT '',
  quality_score   REAL NOT NULL DEFAULT 60,
  is_favorite     INTEGER NOT NULL DEFAULT 0 CHECK (is_favorite IN (0,1)),
  used_count      INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_library_fingerprint ON library_items(fingerprint);
CREATE INDEX IF NOT EXISTS ix_library_updated ON library_items(updated_at DESC);
CREATE INDEX IF NOT EXISTS ix_library_category ON library_items(category);
CREATE INDEX IF NOT EXISTS ix_library_source ON library_items(source);
CREATE INDEX IF NOT EXISTS ix_library_content_hash ON library_items(content_hash);

-- ---------- 抓取站点源 ----------
CREATE TABLE IF NOT EXISTS crawl_sources (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  url              TEXT NOT NULL,
  category         TEXT NOT NULL DEFAULT 'general',
  enabled          INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  max_items        INTEGER NOT NULL DEFAULT 100 CHECK (max_items BETWEEN 1 AND 2000),
  delay_ms         INTEGER NOT NULL DEFAULT 250 CHECK (delay_ms BETWEEN 0 AND 5000),
  timeout_ms       INTEGER NOT NULL DEFAULT 15000,
  concurrency      INTEGER NOT NULL DEFAULT 3 CHECK (concurrency BETWEEN 1 AND 5),
  robots_mode      TEXT NOT NULL DEFAULT 'respect' CHECK (robots_mode IN ('respect','ignore')),
  incremental      INTEGER NOT NULL DEFAULT 1 CHECK (incremental IN (0,1)),
  kind             TEXT NOT NULL DEFAULT 'page' CHECK (kind IN ('page','github_raw','sitemap','builtin')),
  source_ref       TEXT,
  last_crawled_at  TEXT,
  last_status      TEXT,
  last_message     TEXT,
  last_item_count  INTEGER NOT NULL DEFAULT 0,
  note             TEXT NOT NULL DEFAULT '',
  builtin          INTEGER NOT NULL DEFAULT 0 CHECK (builtin IN (0,1)),
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);

-- ---------- 抓取运行记录 ----------
CREATE TABLE IF NOT EXISTS crawl_runs (
  id               TEXT PRIMARY KEY,
  started_at       TEXT NOT NULL,
  finished_at      TEXT,
  status           TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','done','failed','cancelled')),
  source_ids_json  TEXT NOT NULL DEFAULT '[]',
  pages_fetched    INTEGER NOT NULL DEFAULT 0,
  pages_failed     INTEGER NOT NULL DEFAULT 0,
  found_count      INTEGER NOT NULL DEFAULT 0,
  added_count      INTEGER NOT NULL DEFAULT 0,
  duplicate_count  INTEGER NOT NULL DEFAULT 0,
  skipped_count    INTEGER NOT NULL DEFAULT 0,
  error_code       TEXT,
  error_message    TEXT,
  warnings_json    TEXT NOT NULL DEFAULT '[]',
  url_skipped_count INTEGER NOT NULL DEFAULT 0
);

-- ---------- 抓取增量缓存：记录每个来源已抓过的 URL（用于跳过已知页面/识别改版） ----------
CREATE TABLE IF NOT EXISTS crawl_url_cache (
  source_id      TEXT NOT NULL,
  url            TEXT NOT NULL,
  first_seen_at  TEXT NOT NULL,
  last_seen_at   TEXT NOT NULL,
  last_status    TEXT NOT NULL DEFAULT 'done',
  item_count     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (source_id, url)
);
CREATE INDEX IF NOT EXISTS ix_crawl_url_cache_seen ON crawl_url_cache(source_id, last_seen_at DESC);

-- ---------- 已制作的 Skill 包 ----------
CREATE TABLE IF NOT EXISTS skill_packages (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  slug             TEXT NOT NULL,
  description      TEXT NOT NULL DEFAULT '',
  version          TEXT NOT NULL DEFAULT '1.0.0',
  category         TEXT NOT NULL DEFAULT 'general',
  tags_json        TEXT NOT NULL DEFAULT '[]',
  prompt_count     INTEGER NOT NULL DEFAULT 0,
  manifest_json    TEXT NOT NULL DEFAULT '{}',
  source_ids_json  TEXT NOT NULL DEFAULT '[]',
  zip_path         TEXT,
  skill_dir        TEXT,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
`;

export function nowIso(): string {
  return new Date().toISOString();
}

export function uuid(): string {
  return crypto.randomUUID();
}

export class Db {
  db: DatabaseSync;
  file: string;
  /** FTS5 是否可用（不可用时所有搜索回退 LIKE） */
  ftsReady = false;

  constructor(file: string) {
    this.file = file;
    if (file !== ":memory:") {
      fs.mkdirSync(path.dirname(file), { recursive: true });
    }
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA journal_mode=WAL;");
    this.db.exec("PRAGMA foreign_keys=ON;");
    this.db.exec("PRAGMA busy_timeout=5000;");
    this.migrate();
  }

  /** 迁移前备份（文件库，仅保留最近 3 份） */
  private backupBeforeMigrate() {
    if (this.file === ":memory:" || !fs.existsSync(this.file)) return;
    try {
      const bak = `${this.file}.bak.${Date.now()}`;
      // 先 checkpoint 保证 .db 本体完整（WAL 内容落盘）
      try {
        this.db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
      } catch {
        /* ignore */
      }
      fs.copyFileSync(this.file, bak);
      const dir = path.dirname(this.file);
      const base = path.basename(this.file);
      const baks = fs
        .readdirSync(dir)
        .filter((f) => f.startsWith(`${base}.bak.`))
        .sort()
        .reverse();
      for (const old of baks.slice(3)) fs.rmSync(path.join(dir, old), { force: true });
    } catch {
      /* ignore */
    }
  }

  private tableColumns(table: string): string[] {
    try {
      const rows = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
      return rows.map((r) => r.name);
    } catch {
      return [];
    }
  }

  private addColumnIfMissing(table: string, column: string, ddl: string) {
    const cols = this.tableColumns(table);
    if (cols.length > 0 && !cols.includes(column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl};`);
    }
  }

  /** v2 → v3 增量（老库升级路径；新库直接走 SCHEMA_SQL） */
  private upgradeToV3() {
    this.addColumnIfMissing("api_keys", "expires_at", "expires_at TEXT");
    this.addColumnIfMissing("api_keys", "scopes_json", `scopes_json TEXT NOT NULL DEFAULT '["generate","revise","run"]'`);
    this.addColumnIfMissing("crawl_sources", "concurrency", "concurrency INTEGER NOT NULL DEFAULT 3");
    this.addColumnIfMissing("crawl_sources", "robots_mode", "robots_mode TEXT NOT NULL DEFAULT 'respect'");
    this.addColumnIfMissing("crawl_sources", "incremental", "incremental INTEGER NOT NULL DEFAULT 1");
    this.addColumnIfMissing("crawl_runs", "url_skipped_count", "url_skipped_count INTEGER NOT NULL DEFAULT 0");
  }

  /** 全文索引（trigram；失败则回退到 LIKE 搜索） */
  private setupFts(): boolean {
    if (this.ftsReady) return true;
    try {
      // 表与触发器必须支持 trigram 分词：短词（1–2 字）无法用 trigram 命中，查询侧会回退 LIKE
      this.db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS library_fts USING fts5(
        title, summary, content_md, tags, source_site,
        tokenize='trigram'
      );`);
      this.db.exec(`CREATE TRIGGER IF NOT EXISTS trg_library_fts_ai AFTER INSERT ON library_items BEGIN
        INSERT INTO library_fts(rowid, title, summary, content_md, tags, source_site)
        VALUES (new.rowid, new.title, new.summary, new.content_md, new.tags_json, coalesce(new.source_site, ''));
      END;`);
      this.db.exec(`CREATE TRIGGER IF NOT EXISTS trg_library_fts_ad AFTER DELETE ON library_items BEGIN
        DELETE FROM library_fts WHERE rowid = old.rowid;
      END;`);
      this.db
        .exec(`CREATE TRIGGER IF NOT EXISTS trg_library_fts_au AFTER UPDATE OF title, summary, content_md, tags_json, source_site ON library_items BEGIN
        DELETE FROM library_fts WHERE rowid = old.rowid;
        INSERT INTO library_fts(rowid, title, summary, content_md, tags, source_site)
        VALUES (new.rowid, new.title, new.summary, new.content_md, new.tags_json, coalesce(new.source_site, ''));
      END;`);
      this.rebuildFtsIfNeeded();
      this.ftsReady = true;
    } catch {
      this.ftsReady = false;
    }
    return this.ftsReady;
  }

  /** 确保 FTS 行数与库表一致（首次迁移/异常退出后自愈） */
  rebuildFtsIfNeeded(force = false) {
    try {
      const total = Number((this.db.prepare("SELECT COUNT(*) AS c FROM library_items").get() as any)?.c ?? 0);
      const indexed = Number((this.db.prepare("SELECT COUNT(*) AS c FROM library_fts").get() as any)?.c ?? 0);
      if (force || total !== indexed) {
        this.db.exec("DELETE FROM library_fts;");
        this.db.exec(`INSERT INTO library_fts(rowid, title, summary, content_md, tags, source_site)
          SELECT rowid, title, summary, content_md, tags_json, coalesce(source_site, '') FROM library_items;`);
      }
    } catch {
      /* ignore */
    }
  }

  private migrate() {
    const version = Number((this.db.prepare("PRAGMA user_version").get() as any)?.user_version ?? 0);
    if (version >= 3) {
      // 已有库也确保表齐全（幂等）
      this.db.exec(SCHEMA_SQL);
      this.setupFts();
      return;
    }
    if (version === 2) {
      this.backupBeforeMigrate();
      this.db.exec("BEGIN IMMEDIATE;");
      try {
        this.db.exec(SCHEMA_SQL);
        this.upgradeToV3();
        this.db.exec("PRAGMA user_version = 3;");
        this.db.exec("COMMIT;");
      } catch (e) {
        this.db.exec("ROLLBACK;");
        throw e;
      }
      this.setupFts();
      return;
    }
    if (version === 1) {
      // v1 → v3：新增提示词库/抓取/Skill 表与新列，不影响既有数据
      this.backupBeforeMigrate();
      this.db.exec("BEGIN IMMEDIATE;");
      try {
        this.db.exec(SCHEMA_SQL);
        this.upgradeToV3();
        this.db.exec("PRAGMA user_version = 3;");
        this.db.exec("COMMIT;");
      } catch (e) {
        this.db.exec("ROLLBACK;");
        throw e;
      }
      this.setupFts();
      return;
    }
    // 全新库
    this.backupBeforeMigrate();
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      this.db.exec(SCHEMA_SQL);
      this.upgradeToV3();
      this.db.exec("PRAGMA user_version = 3;");
      this.db.exec("COMMIT;");
    } catch (e) {
      this.db.exec("ROLLBACK;");
      throw e;
    }
    this.setupFts();
  }

  get<T = Row>(sql: string, ...params: any[]): T | undefined {
    const stmt = this.db.prepare(sql);
    return stmt.get(...params) as T | undefined;
  }

  all<T = Row>(sql: string, ...params: any[]): T[] {
    const stmt = this.db.prepare(sql);
    return stmt.all(...params) as T[];
  }

  run(sql: string, ...params: any[]): { changes: number; lastInsertRowid: number } {
    const stmt = this.db.prepare(sql);
    const r = stmt.run(...params);
    return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
  }

  exec(sql: string) {
    this.db.exec(sql);
  }

  transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const out = fn();
      this.db.exec("COMMIT;");
      return out;
    } catch (e) {
      try {
        this.db.exec("ROLLBACK;");
      } catch {
        /* ignore */
      }
      throw e;
    }
  }

  close() {
    try {
      this.db.close();
    } catch {
      /* ignore */
    }
  }

  /** 启动清理（§8.2 清理） */
  cleanup() {
    const now = nowIso();
    try {
      this.run("DELETE FROM analysis_cache WHERE expires_at < ?", now);
      this.run("DELETE FROM search_cache WHERE expires_at < ?", now);
      const old = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
      this.run("DELETE FROM idempotency_keys WHERE created_at < ?", old);
      const week = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString().slice(0, 10);
      this.run("DELETE FROM api_rate_limits WHERE day < ?", week);
      this.run(`DELETE FROM api_calls WHERE id NOT IN (SELECT id FROM api_calls ORDER BY created_at DESC, id DESC LIMIT 5000)`);
      // 增量抓取缓存只保留 45 天，避免无限增长
      const cacheOld = new Date(Date.now() - 45 * 24 * 3600 * 1000).toISOString();
      this.run("DELETE FROM crawl_url_cache WHERE last_seen_at < ?", cacheOld);
      if (this.ftsReady) this.rebuildFtsIfNeeded();
    } catch {
      /* ignore */
    }
  }
}

/** 启动回滚（§8.3）：处理态会话回到上一稳定态；running 的试跑/搜索标记失败；写 system_note */
export function recoverOnStartup(db: Db): { recoveredSessions: number; recoveredRuns: number; recoveredSearches: number } {
  // 启动时自愈全文索引（上次异常退出可能留下不一致）
  try {
    db.rebuildFtsIfNeeded();
  } catch {
    /* ignore */
  }
  const processing = db.all<Row>(
    "SELECT id, status, prev_stable_status FROM sessions WHERE status IN ('analyzing','generating','revising')",
  );
  const now = nowIso();
  let recoveredSessions = 0;
  for (const s of processing) {
    const fallback = s.status === "analyzing" ? "draft" : s.status === "generating" ? "ready" : "reviewing";
    const target = s.prev_stable_status || fallback;
    db.run("UPDATE sessions SET status = ?, prev_stable_status = NULL, error_code = NULL, updated_at = ? WHERE id = ?", target, now, s.id);
    db.run(
      "INSERT INTO messages (id, session_id, role, type, content_json, created_at) VALUES (?,?,?,?,?,?)",
      uuid(),
      s.id,
      "system",
      "system_note",
      JSON.stringify({ text: "上次操作被中断，已恢复到可继续状态", interruptedStatus: s.status }),
      now,
    );
    recoveredSessions++;
  }
  const runs = db.run(
    "UPDATE prompt_runs SET status='failed', error_code='INTERRUPTED', finish_reason='interrupted', finished_at=? WHERE status IN ('queued','running')",
    now,
  );
  const searches = db.run("UPDATE search_runs SET status='failed', error_code='SEARCH_INTERRUPTED' WHERE status='running'");
  db.cleanup();
  return { recoveredSessions, recoveredRuns: runs.changes, recoveredSearches: searches.changes };
}

export function parseJson<T>(text: string | null | undefined, fallback: T): T {
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}
