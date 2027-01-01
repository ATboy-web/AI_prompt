/** 抓取服务：站点源管理、内置来源初始化、SSE 抓取管线（限速/并发/取消/去重入库）、运行记录 */
import { AppError } from "../../shared/errors";
import type { CrawlProgressEvent, CrawlRun, CrawlSource } from "../../shared/library";
import type { AppContext } from "../context";
import { nowIso, parseJson, uuid } from "../storage/db";
import { politeDelay, fetchPage, FetchError, assertFetchableUrl, type FetchedPage } from "../crawl/fetcher";
import { parseRobotsTxt, allowAllRobots, type RobotsRules } from "../crawl/robots";
import {
  extractFromCsv,
  extractFromHtml,
  extractFromJson,
  extractFromMarkdown,
  finalizeExtractedPrompts,
  type ExtractedPrompt,
} from "../crawl/extractors";
import { parseFetchedPage, parseSitemap, filterDetailUrls } from "../crawl/resources";
import { BUILTIN_CORPUS } from "../crawl/builtinCorpus";
import { computeContentHash, existsLibraryByContentHash, saveLibraryItem, normalizeCategory } from "./libraryService";

const MAX_PAGES_PER_SOURCE_DEFAULT = 320;
const SOURCE_CONCURRENCY = 3;

export const BUILTIN_SOURCE_DEFS: Array<
  Omit<
    CrawlSource,
    | "id"
    | "lastCrawledAt"
    | "lastStatus"
    | "lastMessage"
    | "lastItemCount"
    | "createdAt"
    | "updatedAt"
    | "concurrency"
    | "incremental"
    | "robotsMode"
  > & { ref?: string }
> = [
  {
    name: "内置离线提示词语料",
    url: "builtin://corpus",
    category: "general",
    enabled: true,
    maxItems: 200,
    delayMs: 0,
    timeoutMs: 5000,
    kind: "builtin",
    sourceRef: null,
    note: "内置 150 条精编模板（10 大分类各 15 条）+ 开源语料，不联网即可导入，适合离线体验",
    builtin: true,
  },
  {
    name: "AiShort 社区提示词（中文）",
    url: "https://www.aishort.top/sitemap.xml",
    category: "writing",
    enabled: true,
    maxItems: 280,
    delayMs: 200,
    timeoutMs: 12000,
    kind: "sitemap",
    sourceRef: JSON.stringify({ pattern: "^/prompt/\\d+$" }),
    note: "导航收录站点 AiShort 的提示词详情页（中文标题/分类/正文），经 sitemap 逐条抓取",
    builtin: true,
  },
  {
    name: "ChatGPT-Shortcut 中文提示词库",
    url: "https://raw.githubusercontent.com/rockbenben/ChatGPT-Shortcut/main/src/data/prompt_zh-Hans.json",
    category: "writing",
    enabled: true,
    maxItems: 300,
    delayMs: 0,
    timeoutMs: 20000,
    kind: "github_raw",
    sourceRef: null,
    note: "中文提示词 JSON（280 条，含标题、正文、描述、中文备注、标签）",
    builtin: true,
  },
  {
    name: "Best Chinese Prompt 中文表格",
    url: "https://raw.githubusercontent.com/K-Render/best-chinese-prompt/main/README.md",
    category: "general",
    enabled: true,
    maxItems: 200,
    delayMs: 0,
    timeoutMs: 20000,
    kind: "github_raw",
    sourceRef: null,
    note: "GitHub 中文提示词表格合集（类型/提示词类型/prompt 实例）",
    builtin: true,
  },
  {
    name: "Awesome ChatGPT Prompts（英文）",
    url: "https://raw.githubusercontent.com/f/awesome-chatgpt-prompts/main/prompts.csv",
    category: "roleplay",
    enabled: true,
    maxItems: 800,
    delayMs: 0,
    timeoutMs: 30000,
    kind: "github_raw",
    sourceRef: null,
    note: "开源英文提示词数据集（3,259 条，CSV：act/prompt）；默认抓取前 800 条，可在来源中调整上限",
    builtin: true,
  },
];

interface SourceRow {
  id: string;
  name: string;
  url: string;
  category: string;
  enabled: number;
  max_items: number;
  delay_ms: number;
  timeout_ms: number;
  concurrency: number;
  robots_mode: string;
  incremental: number;
  kind: string;
  source_ref: string | null;
  last_crawled_at: string | null;
  last_status: string | null;
  last_message: string | null;
  last_item_count: number;
  note: string;
  builtin: number;
  created_at: string;
  updated_at: string;
}

function rowToSource(r: SourceRow): CrawlSource {
  return {
    id: r.id,
    name: r.name,
    url: r.url,
    category: r.category,
    enabled: !!r.enabled,
    maxItems: r.max_items,
    delayMs: r.delay_ms,
    timeoutMs: r.timeout_ms,
    concurrency: Number(r.concurrency ?? 3) || 3,
    robotsMode: r.robots_mode === "ignore" ? "ignore" : "respect",
    incremental: r.incremental === undefined || r.incremental === null ? true : !!r.incremental,
    kind: (["page", "github_raw", "sitemap", "builtin"].includes(r.kind) ? r.kind : "page") as CrawlSource["kind"],
    sourceRef: r.source_ref,
    lastCrawledAt: r.last_crawled_at,
    lastStatus: r.last_status,
    lastMessage: r.last_message,
    lastItemCount: r.last_item_count,
    note: r.note,
    builtin: !!r.builtin,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/** 初始化内置来源（首次或缺失时补齐，不覆盖用户改动） */
export function ensureBuiltinSources(ctx: AppContext): void {
  const existing = ctx.db.all<SourceRow>("SELECT * FROM crawl_sources WHERE builtin = 1");
  const names = new Set(existing.map((r) => r.url));
  for (const def of BUILTIN_SOURCE_DEFS) {
    if (names.has(def.url)) continue;
    const id = `src_${uuid().slice(0, 8)}`;
    const now = nowIso();
    ctx.db.run(
      `INSERT INTO crawl_sources (id, name, url, category, enabled, max_items, delay_ms, timeout_ms, kind, source_ref, note, builtin, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id,
      def.name,
      def.url,
      normalizeCategory(def.category),
      def.enabled ? 1 : 0,
      def.maxItems,
      def.delayMs,
      def.timeoutMs,
      def.kind,
      def.sourceRef ?? null,
      def.note,
      1,
      now,
      now,
    );
  }
}

export function listSources(ctx: AppContext): CrawlSource[] {
  ensureBuiltinSources(ctx);
  return ctx.db.all<SourceRow>("SELECT * FROM crawl_sources ORDER BY builtin DESC, created_at ASC").map(rowToSource);
}

export function getSource(ctx: AppContext, id: string): CrawlSource {
  const row = ctx.db.get<SourceRow>("SELECT * FROM crawl_sources WHERE id = ?", id);
  if (!row) throw new AppError("NOT_FOUND", "抓取来源不存在");
  return rowToSource(row);
}

function validateSourceInput(
  body: any,
  isUpdate: boolean,
): {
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
} {
  const name = String(body.name ?? "")
    .trim()
    .slice(0, 40);
  if (!name) throw new AppError("VALIDATION_FAILED", "请填写来源名称");
  const kindRaw = String(body.kind ?? "page");
  const kind = ["page", "github_raw", "sitemap", "builtin"].includes(kindRaw) ? kindRaw : "page";
  const urlRaw = String(body.url ?? "").trim();
  if (kind !== "builtin") {
    if (!urlRaw) throw new AppError("VALIDATION_FAILED", "请填写来源地址 URL");
    if (kind === "page") assertFetchableUrl(urlRaw);
    else if (kind === "github_raw" || kind === "sitemap") {
      // 允许 github raw / https 链接；抓取时仍会统一校验
      assertFetchableUrl(urlRaw);
    }
  }
  const num = (v: unknown, def: number, min: number, max: number, field: string): number => {
    if (v === undefined || v === null || v === "") return def;
    const n = Number(v);
    if (!Number.isFinite(n) || n < min || n > max) throw new AppError("VALIDATION_FAILED", `${field} 需在 ${min}–${max} 之间`);
    return Math.round(n);
  };
  const maxItems = num(body.maxItems, 100, 1, 2000, "单次最大条数");
  const delayMs = num(body.delayMs, 200, 0, 5000, "请求间隔");
  const timeoutMs = num(body.timeoutMs, 15000, 2000, 60000, "超时时间");
  const concurrency = num(body.concurrency, 3, 1, 5, "并发页数");
  const robotsMode = body.robotsMode === "ignore" ? "ignore" : "respect";
  const incremental = body.incremental === undefined ? true : !!body.incremental;
  const note = String(body.note ?? "")
    .trim()
    .slice(0, 200);
  let sourceRef: string | null = null;
  if (body.sourceRef !== undefined && body.sourceRef !== null && String(body.sourceRef).trim() !== "") {
    const raw = typeof body.sourceRef === "string" ? body.sourceRef.trim() : JSON.stringify(body.sourceRef);
    try {
      JSON.parse(raw);
      sourceRef = raw.slice(0, 1000);
    } catch {
      throw new AppError("VALIDATION_FAILED", 'sourceRef 需为合法 JSON（例如 {"pattern":"^/prompt/\\\\d+$"}）');
    }
  } else if (kind === "page" && typeof body.linkPattern === "string" && body.linkPattern.trim()) {
    try {
      new RegExp(body.linkPattern.trim());
    } catch {
      throw new AppError("VALIDATION_FAILED", "链接匹配正则不合法");
    }
    sourceRef = JSON.stringify({ pattern: body.linkPattern.trim() });
  }
  const enabled = body.enabled === undefined ? !isUpdate : !!body.enabled;
  return {
    name,
    url: urlRaw,
    category: normalizeCategory(body.category),
    enabled,
    maxItems,
    delayMs,
    timeoutMs,
    concurrency,
    robotsMode,
    incremental,
    kind,
    sourceRef,
    note,
  };
}

export function createSource(ctx: AppContext, body: any): CrawlSource {
  ensureBuiltinSources(ctx);
  const v = validateSourceInput(body, false);
  const count = Number(ctx.db.get<{ c: number }>("SELECT COUNT(*) AS c FROM crawl_sources")?.c ?? 0);
  if (count >= 30) throw new AppError("LIMIT_REACHED", "最多保存 30 个抓取来源");
  const id = `src_${uuid().slice(0, 8)}`;
  const now = nowIso();
  ctx.db.run(
    `INSERT INTO crawl_sources (id, name, url, category, enabled, max_items, delay_ms, timeout_ms, concurrency, robots_mode, incremental, kind, source_ref, note, builtin, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?)`,
    id,
    v.name,
    v.kind === "builtin" ? "builtin://corpus" : v.url,
    v.category,
    v.enabled ? 1 : 0,
    v.maxItems,
    v.delayMs,
    v.timeoutMs,
    v.concurrency,
    v.robotsMode,
    v.incremental ? 1 : 0,
    v.kind,
    v.sourceRef,
    v.note,
    now,
    now,
  );
  return getSource(ctx, id);
}

export function updateSource(ctx: AppContext, id: string, body: any): CrawlSource {
  const row = ctx.db.get<SourceRow>("SELECT * FROM crawl_sources WHERE id = ?", id);
  if (!row) throw new AppError("NOT_FOUND", "抓取来源不存在");
  const v = validateSourceInput(body, true);
  const enabled = body.enabled !== undefined ? (body.enabled ? 1 : 0) : row.enabled;
  ctx.db.run(
    "UPDATE crawl_sources SET name = ?, url = ?, category = ?, enabled = ?, max_items = ?, delay_ms = ?, timeout_ms = ?, concurrency = ?, robots_mode = ?, incremental = ?, kind = ?, source_ref = ?, note = ?, updated_at = ? WHERE id = ?",
    v.name,
    v.kind === "builtin" ? "builtin://corpus" : v.url,
    v.category,
    enabled,
    v.maxItems,
    v.delayMs,
    v.timeoutMs,
    v.concurrency,
    v.robotsMode,
    v.incremental ? 1 : 0,
    v.kind,
    v.sourceRef,
    v.note,
    nowIso(),
    id,
  );
  return getSource(ctx, id);
}

export function deleteSource(ctx: AppContext, id: string): void {
  const row = ctx.db.get<SourceRow>("SELECT * FROM crawl_sources WHERE id = ?", id);
  if (!row) throw new AppError("NOT_FOUND", "抓取来源不存在");
  if (row.builtin) throw new AppError("VALIDATION_FAILED", "内置来源不可删除，可关闭开关或清空其抓取结果");
  ctx.db.run("DELETE FROM crawl_sources WHERE id = ?", id);
  ctx.db.run("DELETE FROM crawl_url_cache WHERE source_id = ?", id);
}

export function resetSourceStats(ctx: AppContext, id?: string): void {
  if (id) getSource(ctx, id);
  if (id) {
    ctx.db.run(
      "UPDATE crawl_sources SET last_crawled_at = NULL, last_status = NULL, last_message = NULL, last_item_count = 0 WHERE id = ?",
      id,
    );
    // 重置来源状态同时清空其增量抓取缓存（下次可重新全量抓取）
    ctx.db.run("DELETE FROM crawl_url_cache WHERE source_id = ?", id);
  } else {
    ctx.db.run("UPDATE crawl_sources SET last_crawled_at = NULL, last_status = NULL, last_message = NULL, last_item_count = 0");
    ctx.db.run("DELETE FROM crawl_url_cache");
  }
}

/** 清空某来源的增量缓存（也可按来源全部清空） */
export function clearUrlCache(ctx: AppContext, sourceId?: string): number {
  if (sourceId) return ctx.db.run("DELETE FROM crawl_url_cache WHERE source_id = ?", sourceId).changes;
  return ctx.db.run("DELETE FROM crawl_url_cache").changes;
}

/** 清空某来源抓取的提示词（默认删除 source='crawled' 的全部） */
export function clearCrawledLibrary(ctx: AppContext): number {
  return ctx.db.run("DELETE FROM library_items WHERE source = 'crawled'").changes;
}

// ---------------- 抓取记录 ----------------

export function rowToRun(r: any): CrawlRun {
  return {
    id: r.id,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
    status: r.status,
    sourceIds: parseJson<string[]>(r.source_ids_json, []),
    pagesFetched: r.pages_fetched,
    pagesFailed: r.pages_failed,
    foundCount: r.found_count,
    addedCount: r.added_count,
    duplicateCount: r.duplicate_count,
    skippedCount: r.skipped_count,
    urlSkippedCount: Number(r.url_skipped_count ?? 0),
    errorCode: r.error_code,
    errorMessage: r.error_message,
    warnings: parseJson<string[]>(r.warnings_json, []),
  };
}

export function listRuns(ctx: AppContext, limit = 20): CrawlRun[] {
  return ctx.db.all<any>("SELECT * FROM crawl_runs ORDER BY started_at DESC LIMIT ?", Math.min(50, Math.max(1, limit))).map(rowToRun);
}

// ---------------- 抓取执行 ----------------

export interface CrawlRunInput {
  sourceIds?: string[];
  onlyEnabled?: boolean;
  /** 本次覆盖每个来源的最大条数（用于小规模试抓） */
  overrideMaxItems?: number;
  /** 仅抓取某站点源中的前 N 页（分页/详情页） */
  overrideMaxPages?: number;
  /** 强制全量：忽略增量缓存，重新抓取所有已抓过的 URL */
  force?: boolean;
}

interface ActiveRun {
  ac: AbortController;
  startedAt: number;
  runId: string;
}

const activeRuns = new Map<string, ActiveRun>();

export function cancelCrawl(runId: string): boolean {
  const r = activeRuns.get(runId);
  if (!r) return false;
  r.ac.abort();
  return true;
}

export function activeCrawlIds(): string[] {
  return [...activeRuns.keys()];
}

function parseRef(ref: string | null): Record<string, any> {
  if (!ref) return {};
  try {
    const j = JSON.parse(ref);
    return j && typeof j === "object" ? j : {};
  } catch {
    return {};
  }
}

export async function runCrawl(
  ctx: AppContext,
  input: CrawlRunInput,
  emit: (ev: CrawlProgressEvent) => void,
  outerSignal?: AbortSignal,
): Promise<CrawlRun> {
  ensureBuiltinSources(ctx);
  const all = listSources(ctx);
  let selected: CrawlSource[];
  if (input.sourceIds && input.sourceIds.length > 0) {
    selected = all.filter((s) => input.sourceIds!.includes(s.id));
    if (selected.length === 0) throw new AppError("VALIDATION_FAILED", "未找到所选抓取来源");
  } else {
    selected = all.filter((s) => (input.onlyEnabled === false ? true : s.enabled));
    if (selected.length === 0) {
      throw new AppError("VALIDATION_FAILED", "没有已启用的抓取来源，请在 Skill 工坊中启用或新增来源");
    }
  }
  if (selected.length > 8) selected = selected.slice(0, 8);

  const runId = `cr_${uuid().slice(0, 10)}`;
  const startedAt = nowIso();
  ctx.db.run(
    "INSERT INTO crawl_runs (id, started_at, status, source_ids_json, warnings_json) VALUES (?,?,?,?,?)",
    runId,
    startedAt,
    "running",
    JSON.stringify(selected.map((s) => s.id)),
    "[]",
  );
  const ac = new AbortController();
  activeRuns.set(runId, { ac, startedAt: Date.now(), runId });
  const signal = ac.signal;
  const onOuter = () => ac.abort();
  outerSignal?.addEventListener("abort", onOuter, { once: true });

  const warnings: string[] = [];
  const totals = { pagesFetched: 0, pagesFailed: 0, found: 0, added: 0, duplicates: 0, skipped: 0, urlSkipped: 0 };
  let cancelled = false;
  const pageCache = new Map<string, { at: number; page: FetchedPage }>();
  const robotsCache = new Map<string, RobotsRules>();
  // 同一次运行内用于早判重的已知内容哈希（避免逐条查库；库内已有条目一次性载入）
  const knownHashes = new Set<string>();
  try {
    for (const r of ctx.db.all<{ content_hash: string }>("SELECT content_hash FROM library_items WHERE content_hash <> ''")) {
      knownHashes.add(r.content_hash);
    }
  } catch {
    /* ignore */
  }
  const urlCacheGet = (sourceId: string, url: string): { last_seen_at: string; last_status: string } | undefined =>
    ctx.db.get<{ last_seen_at: string; last_status: string }>(
      "SELECT last_seen_at, last_status FROM crawl_url_cache WHERE source_id = ? AND url = ?",
      sourceId,
      url,
    );
  const urlCachePut = (sourceId: string, url: string, status: string, itemCount: number): void => {
    try {
      const now = nowIso();
      ctx.db.run(
        `INSERT INTO crawl_url_cache (source_id, url, first_seen_at, last_seen_at, last_status, item_count) VALUES (?,?,?,?,?,?)
         ON CONFLICT(source_id, url) DO UPDATE SET last_seen_at = excluded.last_seen_at, last_status = excluded.last_status, item_count = excluded.item_count`,
        sourceId,
        url,
        now,
        now,
        status,
        itemCount,
      );
    } catch {
      /* ignore */
    }
  };
  const robotsFor = async (source: CrawlSource, signal: AbortSignal): Promise<RobotsRules> => {
    if (source.robotsMode === "ignore" || source.kind === "builtin") return allowAllRobots();
    let origin = "";
    try {
      origin = new URL(source.url).origin;
    } catch {
      return allowAllRobots();
    }
    const hit = robotsCache.get(origin);
    if (hit) return hit;
    try {
      const rp = await fetchPage(`${origin}/robots.txt`, {
        timeoutMs: Math.min(source.timeoutMs, 8000),
        signal,
        cache: pageCache,
        cacheTtlMs: 10 * 60 * 1000,
      });
      const rules = parseRobotsTxt(rp.text);
      robotsCache.set(origin, rules);
      return rules;
    } catch {
      // 无 robots.txt / 获取失败：视为允许全部（不阻断抓取）
      const rules = allowAllRobots();
      robotsCache.set(origin, rules);
      return rules;
    }
  };
  /** 是否需要跳过该 URL（robots 不允许 或 增量缓存命中） */
  const shouldSkipUrl = (
    source: CrawlSource,
    robots: RobotsRules,
    url: string,
    force: boolean,
  ): { skip: boolean; reason?: "robots" | "incremental" } => {
    try {
      const u = new URL(url);
      if (!robots.allowed(u.pathname + u.search)) return { skip: true, reason: "robots" };
    } catch {
      /* ignore */
    }
    if (!force && source.incremental) {
      const hit = urlCacheGet(source.id, url);
      if (hit && hit.last_status === "done") return { skip: true, reason: "incremental" };
    }
    return { skip: false };
  };

  try {
    for (const source of selected) {
      if (signal.aborted) {
        cancelled = true;
        break;
      }
      emit({ type: "source_start", sourceId: source.id, sourceName: source.name, message: `开始抓取：${source.name}` });
      const maxItems = Math.max(
        1,
        Math.min(2000, input.overrideMaxItems && input.overrideMaxItems > 0 ? input.overrideMaxItems : source.maxItems),
      );
      let srcFound = 0;
      let srcAdded = 0;
      let srcPages = 0;
      let srcFailedPages = 0;
      let srcStatus: "done" | "failed" | "cancelled" = "done";
      let srcMessage = "";
      let items: ExtractedPrompt[] = [];

      const ingest = async (extracted: ExtractedPrompt[], originLabel: string) => {
        // 批内同来源去重；found 计批内去重后的候选数（含库内已有但重复的条目），added 只计真正新增
        const seen = new Set<string>();
        for (const p of extracted) {
          if (signal.aborted) break;
          const ch = await computeContentHash(p.content);
          if (seen.has(ch)) {
            totals.duplicates++;
            continue;
          }
          seen.add(ch);
          srcFound++;
          totals.found++;
          if (knownHashes.has(ch) || existsLibraryByContentHash(ctx, ch)) {
            totals.duplicates++;
            continue;
          }
          try {
            const saved = await saveLibraryItem(ctx, {
              title: p.title,
              contentMd: p.content,
              summary: p.summary,
              category: p.category,
              tags: p.tags,
              lang: undefined,
              source: "crawled",
              sourceUrl: p.sourceUrl ?? null,
              sourceSite: originLabel,
              sourceTitle: p.sourceTitle ?? p.title,
              qualityScore: typeof p.qualityScore === "number" ? p.qualityScore : 60,
            });
            if (saved.created) {
              knownHashes.add(ch);
              totals.added++;
              srcAdded++;
            } else {
              totals.duplicates++;
            }
          } catch {
            totals.skipped++;
            if (warnings.length < 30) warnings.push(`${originLabel}：有 1 条因格式或长度被跳过`);
          }
        }
      };

      try {
        if (source.kind === "builtin") {
          const corpus: ExtractedPrompt[] = BUILTIN_CORPUS.slice(0, maxItems).map((c) => ({
            title: c.title,
            content: c.content,
            summary: c.summary,
            category: mapCorpusCategory(c.category),
            tags: c.tags,
            sourceUrl: "builtin://corpus",
            sourceTitle: "内置离线提示词语料",
            qualityScore: typeof c.qualityScore === "number" ? c.qualityScore : undefined,
          }));
          items = finalizeExtractedPrompts(corpus, source.name, { maxItems });
          await ingest(items, source.name);
          srcPages = 1;
          totals.pagesFetched++;
          srcMessage = `离线语料 ${items.length} 条`;
        } else if (source.kind === "sitemap") {
          const ref = parseRef(source.sourceRef);
          const pattern = new RegExp(typeof ref.pattern === "string" ? ref.pattern : "^/prompt/\\d+$");
          emit({ type: "page", sourceId: source.id, sourceName: source.name, url: source.url, message: "读取 sitemap…" });
          const sm = await fetchPage(source.url, { timeoutMs: source.timeoutMs, signal, cache: pageCache, cacheTtlMs: 10 * 60 * 1000 });
          srcPages++;
          totals.pagesFetched++;
          const parsed = parseSitemap(sm.text);
          let detailUrls = filterDetailUrls(
            parsed.urls.map((u) => u.loc),
            pattern,
            Math.max(1, Math.min(ref.maxPages ?? MAX_PAGES_PER_SOURCE_DEFAULT, input.overrideMaxPages ?? 400)),
          );
          if (parsed.sitemaps.length > 0) {
            for (const child of parsed.sitemaps.slice(0, 3)) {
              if (signal.aborted) break;
              try {
                const cp = await fetchPage(child, { timeoutMs: source.timeoutMs, signal, cache: pageCache, cacheTtlMs: 10 * 60 * 1000 });
                srcPages++;
                detailUrls = detailUrls.concat(
                  filterDetailUrls(
                    parseSitemap(cp.text).urls.map((u) => u.loc),
                    pattern,
                    400,
                  ),
                );
                detailUrls = [...new Set(detailUrls)].slice(
                  0,
                  Math.min(ref.maxPages ?? MAX_PAGES_PER_SOURCE_DEFAULT, input.overrideMaxPages ?? 400),
                );
              } catch {
                /* skip child sitemap */
              }
            }
          }
          if (detailUrls.length === 0) throw new FetchError("NO_ITEMS", "sitemap 中未匹配到提示词详情页链接");
          const robots = await robotsFor(source, signal);
          // 应用 robots.txt 与增量缓存过滤（跳过已抓且状态成功的 URL）
          const skippedBefore = detailUrls.length;
          let robotsBlocked = 0;
          const candidates: string[] = [];
          for (const u of detailUrls) {
            const r = shouldSkipUrl(source, robots, u, !!input.force);
            if (r.skip) {
              totals.urlSkipped++;
              if (r.reason === "robots") robotsBlocked++;
              continue;
            }
            candidates.push(u);
          }
          if (robotsBlocked > 0) {
            if (warnings.length < 30) warnings.push(`${source.name}：robots.txt 禁止抓取 ${robotsBlocked} 个页面，已跳过`);
            emit({ type: "robots", sourceId: source.id, sourceName: source.name, message: `robots.txt 跳过 ${robotsBlocked} 页` });
          }
          if (candidates.length === 0) {
            if (skippedBefore > 0 && totals.urlSkipped > 0) {
              srcMessage = `共 ${skippedBefore} 页均已抓取过（增量跳过 ${skippedBefore} 页）；可关闭「增量抓取」或点「强制全量」重新抓取`;
              srcStatus = "done";
            } else {
              throw new FetchError("NO_ITEMS", "sitemap 中匹配到的详情页均被 robots.txt 禁止抓取");
            }
          }
          // 分页并发（来源配置 concurrency，1–5；各自限速）
          const limit = candidates.length;
          let nextIdx = 0;
          const pagesDone = { n: 0 };
          const srcConcurrency = Math.max(1, Math.min(5, source.concurrency || SOURCE_CONCURRENCY));
          const worker = async () => {
            while (!signal.aborted) {
              const idx = nextIdx++;
              if (idx >= limit) break;
              if (srcFound >= maxItems) break;
              const url = candidates[idx];
              try {
                if (idx > 0) await politeDelay(source.delayMs, signal);
                const page = await fetchPage(url, { timeoutMs: source.timeoutMs, signal, cache: pageCache, cacheTtlMs: 10 * 60 * 1000 });
                srcPages++;
                totals.pagesFetched++;
                const r = parseFetchedPage(page);
                if (r.prompts.length > 0) {
                  await ingest(r.prompts, source.name);
                  urlCachePut(source.id, url, "done", r.prompts.length);
                } else {
                  // 页面可访问但暂无可用内容：记为 empty，下次仍会重试（不当作已抓成功的增量）
                  urlCachePut(source.id, url, "empty", 0);
                }
                pagesDone.n++;
                emit({
                  type: "page",
                  sourceId: source.id,
                  sourceName: source.name,
                  url,
                  message: `已抓取 ${pagesDone.n}/${limit} 页，累计 ${srcFound} 条`,
                });
              } catch (e) {
                srcFailedPages++;
                totals.pagesFailed++;
                urlCachePut(source.id, url, "failed", 0);
                if (signal.aborted || (e instanceof FetchError && e.code === "ABORTED")) break;
              }
            }
          };
          await Promise.all(Array.from({ length: Math.min(srcConcurrency, candidates.length) }, () => worker()));
          if (srcFound === 0 && srcPages > 1 && srcFailedPages > 0) throw new FetchError("ALL_FAILED", `全部 ${srcFailedPages} 页抓取失败`);
          srcMessage =
            `扫描详情页 ${srcPages} 个，得到 ${srcFound} 条，新增 ${srcAdded} 条` +
            (totals.urlSkipped > 0 ? `；增量跳过 ${totals.urlSkipped} 页` : "");
        } else {
          // page / github_raw：先抓入口页，再按需跟进详情链接（page 类型）
          emit({ type: "page", sourceId: source.id, sourceName: source.name, url: source.url, message: `抓取 ${source.url}` });
          const robots = await robotsFor(source, signal);
          const entrySkip = shouldSkipUrl(source, robots, source.url, !!input.force);
          if (entrySkip.skip) {
            totals.urlSkipped++;
            srcMessage =
              entrySkip.reason === "robots"
                ? "robots.txt 禁止抓取入口页"
                : "入口页已抓取过（增量跳过）；可关闭「增量抓取」或点「强制全量」";
            srcStatus = "done";
            items = [];
          } else {
            const page = await fetchPage(source.url, { timeoutMs: source.timeoutMs, signal, cache: pageCache, cacheTtlMs: 10 * 60 * 1000 });
            srcPages++;
            totals.pagesFetched++;
            const parsed = parseFetchedPage(page);
            let found = parsed.prompts;
            const ref = parseRef(source.sourceRef);
            let detailUrls: string[] = [];
            if (source.kind === "page" && parsed.links.length > 0 && found.length < Math.min(5, maxItems)) {
              const pat = typeof ref.pattern === "string" ? new RegExp(ref.pattern) : undefined;
              detailUrls = parsed.links
                .filter((u) => (pat ? pat.test(new URL(u).pathname) : true))
                .slice(0, Math.max(1, Math.min(ref.maxPages ?? 20, input.overrideMaxPages ?? 20, maxItems)));
            }
            if (detailUrls.length > 0) {
              for (const du of detailUrls) {
                if (signal.aborted) break;
                if (shouldSkipUrl(source, robots, du, !!input.force).skip) {
                  totals.urlSkipped++;
                  continue;
                }
                try {
                  await politeDelay(source.delayMs, signal);
                  const dp = await fetchPage(du, { timeoutMs: source.timeoutMs, signal, cache: pageCache, cacheTtlMs: 10 * 60 * 1000 });
                  srcPages++;
                  totals.pagesFetched++;
                  const dr = parseFetchedPage(dp);
                  if (dr.prompts.length > 0) urlCachePut(source.id, du, "done", dr.prompts.length);
                  found = found.concat(dr.prompts);
                  if (found.length >= maxItems) break;
                } catch {
                  srcFailedPages++;
                  totals.pagesFailed++;
                }
              }
            } else if (source.kind === "page" && parsed.links.length > 0 && found.length === 0) {
              // 列表页：入口页本身没有正文，跟进入口链接中匹配模式的页面
              const pat = typeof ref.pattern === "string" ? new RegExp(ref.pattern) : undefined;
              const links = parsed.links
                .filter((u) => (pat ? pat.test(new URL(u).pathname) : true))
                .slice(0, Math.max(1, Math.min(ref.maxPages ?? 20, input.overrideMaxPages ?? 20, maxItems)));
              for (const du of links) {
                if (signal.aborted) break;
                if (shouldSkipUrl(source, robots, du, !!input.force).skip) {
                  totals.urlSkipped++;
                  continue;
                }
                try {
                  await politeDelay(source.delayMs, signal);
                  const dp = await fetchPage(du, { timeoutMs: source.timeoutMs, signal, cache: pageCache, cacheTtlMs: 10 * 60 * 1000 });
                  srcPages++;
                  totals.pagesFetched++;
                  const dr = parseFetchedPage(dp);
                  if (dr.prompts.length > 0) urlCachePut(source.id, du, "done", dr.prompts.length);
                  found = found.concat(dr.prompts);
                  if (found.length >= maxItems) break;
                } catch {
                  srcFailedPages++;
                  totals.pagesFailed++;
                }
              }
            }
            items = finalizeExtractedPrompts(found, source.name, { maxItems });
            if (items.length === 0)
              throw new FetchError("NO_ITEMS", "页面中未识别到提示词内容（可能需要登录、为动态渲染或页面结构已变化）");
            await ingest(items, source.name);
            if (items.length > 0) urlCachePut(source.id, source.url, "done", items.length);
            srcMessage = `解析得到 ${items.length} 条，新增 ${srcAdded} 条` + (srcFailedPages > 0 ? `；${srcFailedPages} 页失败` : "");
          }
        }
      } catch (e) {
        if (signal.aborted) {
          srcStatus = "cancelled";
          srcMessage = "已取消";
          cancelled = true;
        } else {
          srcStatus = "failed";
          const msg = e instanceof FetchError ? e.message : e instanceof Error ? e.message : String(e);
          srcMessage = `抓取失败：${msg}`;
          srcFailedPages++;
          totals.pagesFailed++;
          if (warnings.length < 30) warnings.push(`${source.name}：${msg}`);
        }
      }

      const statusText = srcStatus === "failed" ? "failed" : srcStatus === "cancelled" ? "cancelled" : "done";
      ctx.db.run(
        "UPDATE crawl_sources SET last_crawled_at = ?, last_status = ?, last_message = ?, last_item_count = ?, updated_at = ? WHERE id = ?",
        nowIso(),
        statusText,
        srcMessage.slice(0, 300),
        srcAdded,
        nowIso(),
        source.id,
      );
      emit({
        type: "source_done",
        sourceId: source.id,
        sourceName: source.name,
        added: srcAdded,
        found: srcFound,
        duplicates: totals.duplicates,
        skipped: totals.skipped,
        message: `${source.name}：${srcMessage}`,
      });
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (warnings.length < 30) warnings.push(`执行异常：${msg}`);
    if (!(e instanceof AppError)) cancelled = signal.aborted;
    if (e instanceof AppError && e.code === "VALIDATION_FAILED") throw e;
  } finally {
    outerSignal?.removeEventListener("abort", onOuter);
    activeRuns.delete(runId);
  }

  const finishedAt = nowIso();
  const finalStatus: CrawlRun["status"] = cancelled ? "cancelled" : totals.found === 0 && totals.pagesFailed > 0 ? "failed" : "done";
  ctx.db.run(
    `UPDATE crawl_runs SET finished_at = ?, status = ?, pages_fetched = ?, pages_failed = ?, found_count = ?, added_count = ?, duplicate_count = ?, skipped_count = ?, url_skipped_count = ?, error_code = ?, error_message = ?, warnings_json = ? WHERE id = ?`,
    finishedAt,
    finalStatus,
    totals.pagesFetched,
    totals.pagesFailed,
    totals.found,
    totals.added,
    totals.duplicates,
    totals.skipped,
    totals.urlSkipped,
    finalStatus === "failed" ? "CRAWL_FAILED" : null,
    finalStatus === "failed" ? (warnings[0] ?? "抓取失败") : null,
    JSON.stringify(warnings),
    runId,
  );
  const runRow = ctx.db.get<any>("SELECT * FROM crawl_runs WHERE id = ?", runId);
  const run = rowToRun(runRow);
  emit({ type: "done", run });
  return run;
}

function mapCorpusCategory(c: string): string {
  return normalizeCategory(c);
}

export { extractFromCsv, extractFromHtml, extractFromJson, extractFromMarkdown };
