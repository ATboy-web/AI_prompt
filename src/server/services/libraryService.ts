/** 提示词库服务：保存、去重、搜索、统计、导入导出（供对外 API 与 Skill 复用） */
import { AppError } from "../../shared/errors";
import type { LibraryItem, LibraryItemSource, LibraryItemSummary, LibraryListResult } from "../../shared/library";
import type { AppContext } from "../context";
import { nowIso, parseJson, uuid } from "../storage/db";

export const LIBRARY_LIMITS = {
  titleMax: 120,
  contentMin: 10,
  contentMax: 50_000,
  summaryMax: 300,
  categoryMax: 30,
  tagsMax: 8,
  tagLenMax: 20,
  itemMax: 20_000,
} as const;

export const LIBRARY_CATEGORIES: Array<{ id: string; label: string }> = [
  { id: "writing", label: "写作文案" },
  { id: "coding", label: "编程开发" },
  { id: "analysis", label: "分析研究" },
  { id: "design", label: "设计创意" },
  { id: "translation", label: "翻译润色" },
  { id: "learning", label: "学习教学" },
  { id: "business", label: "商业办公" },
  { id: "roleplay", label: "角色扮演" },
  { id: "productivity", label: "效率工具" },
  { id: "general", label: "通用" },
];

export const LIBRARY_SOURCE_LABELS: Record<string, string> = {
  generated: "本应用生成",
  manual: "手动保存",
  imported: "导入",
  crawled: "外部抓取",
  builtin: "内置示例",
};

export const LIBRARY_SOURCE_COLORS: Record<string, string> = {
  generated: "bg-emerald-50 text-emerald-700",
  manual: "bg-slate-100 text-slate-600",
  imported: "bg-sky-50 text-sky-700",
  crawled: "bg-violet-50 text-violet-700",
  builtin: "bg-amber-50 text-amber-800",
};

/** 归一化正文用于查重：去 CR、压缩空白、去首尾空白 */
export function normalizeForFingerprint(text: string): string {
  return (text ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** 指纹：标题 + 归一化正文 的 sha256 前 32 位（稳定去重） */
export async function computeFingerprint(title: string, contentMd: string): Promise<string> {
  const norm = normalizeForFingerprint(contentMd);
  const data = `${(title ?? "").toLowerCase().trim()}\n${norm}`;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(data));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 32);
}

export async function computeContentHash(contentMd: string): Promise<string> {
  const norm = normalizeForFingerprint(contentMd)
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(norm));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 32);
}

export function sanitizeTags(raw: unknown): string[] {
  const arr = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[,，;；\n]/) : [];
  const out: string[] = [];
  for (const t of arr) {
    const s = String(t ?? "")
      .replace(/^#+/, "")
      .trim()
      .slice(0, LIBRARY_LIMITS.tagLenMax);
    if (!s) continue;
    if (out.includes(s)) continue;
    out.push(s);
    if (out.length >= LIBRARY_LIMITS.tagsMax) break;
  }
  return out;
}

export function normalizeCategory(raw: unknown): string {
  const c = String(raw ?? "")
    .trim()
    .toLowerCase()
    .slice(0, LIBRARY_LIMITS.categoryMax);
  if (!c) return "general";
  return /^[a-z0-9_-]+$/.test(c) ? c : "general";
}

/** 自动摘要：取正文前若干句/行压缩 */
export function makeSummary(contentMd: string, max = 140): string {
  const text = (contentMd ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/^#{1,6}\s*/gm, "")
    .replace(/[*_`>\-]{1,}/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > max ? text.slice(0, max - 1) + "…" : text;
}

/** 检测提示词语言（中文/英文为主） */
export function detectLibraryLang(text: string): string {
  const cjk = (text.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const latin = (text.match(/[a-zA-Z]/g) ?? []).length;
  if (cjk === 0 && latin > 20) return "en";
  return "zh-CN";
}

export interface LibraryRow {
  id: string;
  title: string;
  content_md: string;
  summary: string;
  category: string;
  tags_json: string;
  lang: string;
  source: string;
  source_url: string | null;
  source_site: string | null;
  source_domain: string | null;
  source_title: string;
  fingerprint: string;
  content_hash: string;
  quality_score: number;
  is_favorite: number;
  used_count: number;
  created_at: string;
  updated_at: string;
}

export function rowToLibraryItem(r: LibraryRow): LibraryItem {
  return {
    id: r.id,
    title: r.title,
    contentMd: r.content_md,
    summary: r.summary,
    category: r.category,
    tags: parseJson<string[]>(r.tags_json, []),
    lang: r.lang,
    source: r.source as LibraryItemSource,
    sourceUrl: r.source_url,
    sourceSite: r.source_site,
    sourceDomain: r.source_domain,
    sourceTitle: r.source_title,
    fingerprint: r.fingerprint,
    qualityScore: r.quality_score,
    isFavorite: !!r.is_favorite,
    usedCount: r.used_count,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function rowToSummary(r: LibraryRow): LibraryItemSummary {
  return {
    id: r.id,
    title: r.title,
    summary: r.summary,
    category: r.category,
    tags: parseJson<string[]>(r.tags_json, []),
    lang: r.lang,
    source: r.source as LibraryItemSource,
    sourceUrl: r.source_url,
    sourceSite: r.source_site,
    sourceDomain: r.source_domain,
    sourceTitle: r.source_title,
    qualityScore: r.quality_score,
    isFavorite: !!r.is_favorite,
    usedCount: r.used_count,
    charCount: (r.content_md ?? "").replace(/\s/g, "").length,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export interface SaveLibraryInput {
  title: string;
  contentMd: string;
  summary?: string;
  category?: string;
  tags?: string[];
  lang?: string;
  source?: LibraryItemSource;
  sourceUrl?: string | null;
  sourceSite?: string | null;
  sourceTitle?: string;
  qualityScore?: number;
  /** 来自会话的版本 id（可选记录在 source_site 里? 不记录，仅通过 source_title/url） */
}

function validateItemInput(input: SaveLibraryInput): { title: string; contentMd: string } {
  const title = String(input.title ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, LIBRARY_LIMITS.titleMax);
  if (!title) throw new AppError("VALIDATION_FAILED", "标题不能为空");
  const contentMd = String(input.contentMd ?? "")
    .replace(/\r\n?/g, "\n")
    .trim();
  if (contentMd.length < LIBRARY_LIMITS.contentMin) throw new AppError("VALIDATION_FAILED", "提示词内容太短（至少 10 个字符）");
  if (contentMd.length > LIBRARY_LIMITS.contentMax)
    throw new AppError("VALIDATION_FAILED", `提示词内容最多 ${LIBRARY_LIMITS.contentMax} 字`);
  return { title, contentMd };
}

/** 保存一条到提示词库；默认按指纹去重（duplicates: 'skip' | 'update'） */
export async function saveLibraryItem(
  ctx: AppContext,
  input: SaveLibraryInput,
  opts: { dedupe?: "skip" | "update" } = {},
): Promise<{ item: LibraryItem; created: boolean; duplicate: boolean }> {
  const { title, contentMd } = validateItemInput(input);
  const fingerprint = await computeFingerprint(title, contentMd);
  const contentHash = await computeContentHash(contentMd);
  // content_hash 去重（跨来源同内容提示词只留第一条）
  const sameContent = ctx.db.get<LibraryRow>(
    "SELECT * FROM library_items WHERE content_hash = ? ORDER BY created_at ASC LIMIT 1",
    contentHash,
  );
  if (sameContent) {
    if ((opts.dedupe ?? "skip") === "skip") return { item: rowToLibraryItem(sameContent), created: false, duplicate: true };
  }
  const existing = ctx.db.get<LibraryRow>("SELECT * FROM library_items WHERE fingerprint = ?", fingerprint);
  if (existing) {
    if ((opts.dedupe ?? "skip") === "skip") {
      return { item: rowToLibraryItem(existing), created: false, duplicate: true };
    }
    // update 模式：补充缺失的标签/摘要，不覆盖用户已改标题
    const tags = [...new Set([...parseJson<string[]>(existing.tags_json, []), ...sanitizeTags(input.tags)])].slice(
      0,
      LIBRARY_LIMITS.tagsMax,
    );
    const summary =
      existing.summary ||
      String(input.summary ?? "")
        .trim()
        .slice(0, LIBRARY_LIMITS.summaryMax) ||
      makeSummary(contentMd);
    const now = nowIso();
    ctx.db.run(
      "UPDATE library_items SET tags_json = ?, summary = ?, updated_at = ? WHERE id = ?",
      JSON.stringify(tags),
      summary,
      now,
      existing.id,
    );
    return { item: getLibraryItem(ctx, existing.id), created: false, duplicate: true };
  }
  const id = `lib_${uuid()}`;
  const now = nowIso();
  const summary =
    String(input.summary ?? "")
      .trim()
      .slice(0, LIBRARY_LIMITS.summaryMax) || makeSummary(contentMd);
  const category = normalizeCategory(input.category);
  const tags = sanitizeTags(input.tags);
  const lang = input.lang === "en" ? "en" : input.lang === "zh-CN" ? "zh-CN" : detectLibraryLang(contentMd);
  const quality = typeof input.qualityScore === "number" ? Math.max(0, Math.min(100, Math.round(input.qualityScore))) : 60;
  let domain: string | null = null;
  const url = input.sourceUrl ? String(input.sourceUrl).trim().slice(0, 500) : null;
  if (url) {
    try {
      domain = new URL(url).hostname.toLowerCase();
    } catch {
      domain = null;
    }
  }
  ctx.db.run(
    `INSERT INTO library_items (id, title, content_md, summary, category, tags_json, lang, source, source_url, source_site, source_domain, source_title, fingerprint, content_hash, quality_score, is_favorite, used_count, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id,
    title,
    contentMd,
    summary,
    category,
    JSON.stringify(tags),
    lang,
    input.source && ["generated", "manual", "imported", "crawled", "builtin"].includes(input.source) ? input.source : "manual",
    url,
    input.sourceSite ? String(input.sourceSite).slice(0, 60) : null,
    domain,
    String(input.sourceTitle ?? "").slice(0, LIBRARY_LIMITS.titleMax),
    fingerprint,
    contentHash,
    quality,
    0,
    0,
    now,
    now,
  );
  return { item: getLibraryItem(ctx, id), created: true, duplicate: false };
}

export function getLibraryItem(ctx: AppContext, id: string): LibraryItem {
  const row = ctx.db.get<LibraryRow>("SELECT * FROM library_items WHERE id = ?", id);
  if (!row) throw new AppError("NOT_FOUND", "提示词不存在或已被删除");
  return rowToLibraryItem(row);
}

export interface ListLibraryParams {
  q?: string;
  category?: string;
  source?: string;
  tag?: string;
  favorite?: "1" | "0" | boolean;
  sort?: "recent" | "quality" | "used" | "title";
  limit?: number;
  offset?: number;
  /** 只看缺摘要/短正文等需要整理的条目（维护视图用） */
  filter?: "noTags" | "shortContent" | "noSummary";
}

/** 生成 FTS 匹配语句：≥3 字的词用短语匹配（trigram），更短的词交给 LIKE 兜底 */
export function buildFtsQuery(raw: string): { fts: string | null; short: string[] } {
  const terms = (raw ?? "")
    .toLowerCase()
    .split(/[\s,，、;；|/]+/)
    .map((t) => t.replace(/["'*^:(){}[\]]/g, " ").trim())
    .filter(Boolean)
    .slice(0, 6);
  const long: string[] = [];
  const short: string[] = [];
  for (const t of terms) {
    // trigram 至少需要 3 个字符（按 Unicode 码点计）
    if ([...t].length >= 3) long.push(t);
    else short.push(t);
  }
  const fts = long.length > 0 ? long.map((t) => `"${t.replace(/"/g, '""')}"`).join(" AND ") : null;
  return { fts, short };
}

function likePattern(q: string): string {
  return `%${q.replace(/[%_\\]/g, (m) => "\\" + m)}%`;
}

/** LIKE 搜索（FTS 不可用或输入过短时使用） */
function likeMatchSql(): string {
  return "(title LIKE ? ESCAPE '\\' OR summary LIKE ? ESCAPE '\\' OR content_md LIKE ? ESCAPE '\\' OR tags_json LIKE ? ESCAPE '\\' OR source_site LIKE ? ESCAPE '\\')";
}

/** 用 FTS 找出命中的 rowid（失败返回 null 交给 LIKE） */
function ftsRowIds(ctx: AppContext, ftsQuery: string, extraFilter: string, extraArgs: any[]): number[] | null {
  if (!ctx.db.ftsReady) return null;
  try {
    const rows = ctx.db.all<{ rowid: number }>(
      `SELECT f.rowid AS rowid FROM library_fts f JOIN library_items i ON i.rowid = f.rowid
       WHERE library_fts MATCH ?${extraFilter ? ` AND ${extraFilter}` : ""}`,
      ftsQuery,
      ...extraArgs,
    );
    return rows.map((r) => Number(r.rowid));
  } catch {
    return null;
  }
}

export function listLibraryItems(ctx: AppContext, params: ListLibraryParams = {}): LibraryListResult {
  const limit = Math.min(100, Math.max(1, Number(params.limit) || 20));
  const offset = Math.min(1_000_000, Math.max(0, Number(params.offset) || 0));
  const conds: string[] = [];
  const args: any[] = [];
  const q = String(params.q ?? "")
    .trim()
    .slice(0, 100);
  let rowidFilter: number[] | null = null;
  if (q) {
    const { fts, short } = buildFtsQuery(q);
    const shortClause = short.length > 0 ? ` AND ${short.map(() => likeMatchSql()).join(" AND ")}` : "";
    const shortArgs = short.flatMap((t) => {
      const p = likePattern(t);
      return [p, p, p, p, p];
    });
    if (fts) {
      rowidFilter = ftsRowIds(ctx, fts, "", []);
      if (rowidFilter === null) {
        // FTS 不可用 → 整体 LIKE
        conds.push(likeMatchSql());
        args.push(...Array(5).fill(likePattern(q)));
        rowidFilter = null;
      } else {
        // 长词走 FTS，短词用 LIKE 组合过滤
        conds.push("rowid IN (SELECT rowid FROM library_fts WHERE library_fts MATCH ?)");
        args.push(fts);
        if (shortClause) {
          conds.push(shortClause.replace(/^ AND /, ""));
          args.push(...shortArgs);
        }
      }
    } else {
      const pat = likePattern(q);
      conds.push(likeMatchSql());
      args.push(pat, pat, pat, pat, pat);
    }
  }
  if (params.category && params.category !== "all") {
    conds.push("category = ?");
    args.push(normalizeCategory(params.category));
  }
  if (params.source && params.source !== "all") {
    conds.push("source = ?");
    args.push(String(params.source));
  }
  if (params.tag) {
    conds.push("tags_json LIKE ? ESCAPE '\\'");
    args.push(`%"${String(params.tag).replace(/[%_\\"]/g, (m) => "\\" + m)}"%`);
  }
  if (params.favorite === true || params.favorite === "1") conds.push("is_favorite = 1");
  if (params.filter === "noTags") conds.push("(tags_json = '[]' OR tags_json = '')");
  if (params.filter === "noSummary") conds.push("summary = ''");
  if (params.filter === "shortContent") conds.push("length(content_md) < 40");
  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  const order =
    params.sort === "quality"
      ? "quality_score DESC, updated_at DESC"
      : params.sort === "used"
        ? "used_count DESC, updated_at DESC"
        : params.sort === "title"
          ? "title COLLATE NOCASE ASC"
          : "updated_at DESC, created_at DESC";
  const total = Number(ctx.db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM library_items ${where}`, ...args)?.c ?? 0);
  const rows = ctx.db.all<LibraryRow>(`SELECT * FROM library_items ${where} ORDER BY ${order} LIMIT ? OFFSET ?`, ...args, limit, offset);

  const statsRow = ctx.db.all<{ source: string; c: number }>("SELECT source, COUNT(*) AS c FROM library_items GROUP BY source");
  const bySource: Record<string, number> = {};
  let all = 0;
  for (const s of statsRow) {
    bySource[s.source] = s.c;
    all += s.c;
  }
  const catRows = ctx.db.all<{ category: string; c: number }>(
    "SELECT category, COUNT(*) AS c FROM library_items GROUP BY category ORDER BY c DESC",
  );
  const favorites = Number(ctx.db.get<{ c: number }>("SELECT COUNT(*) AS c FROM library_items WHERE is_favorite = 1")?.c ?? 0);
  const knownCats = new Set(LIBRARY_CATEGORIES.map((c) => c.id));
  for (const c of catRows) knownCats.add(c.category);
  return {
    items: rows.map(rowToSummary),
    total,
    limit,
    offset,
    stats: { total: all, bySource, byCategory: catRows.map((c) => ({ category: c.category, count: c.c })), favorites },
    categories: [...knownCats],
    searchEngine: q ? (rowidFilter ? "fts" : ctx.db.ftsReady ? "like" : "like") : "none",
  };
}

/** 本地关键词 + 标签检索（FTS 优先，短词用 LIKE；用于 Skill 选择提示词与跨库补全） */
export function searchLibrary(ctx: AppContext, query: string, limit = 20): LibraryItem[] {
  const q = (query ?? "").trim();
  if (!q) return [];
  const max = Math.min(100, Math.max(1, limit));
  const { fts, short } = buildFtsQuery(q);
  let rows: LibraryRow[] | null = null;
  if (fts) {
    const ids = ftsRowIds(ctx, fts, "", []);
    if (ids && ids.length > 0) {
      const shortClause = short.length > 0 ? ` AND ${short.map(() => likeMatchSql()).join(" AND ")}` : "";
      const shortArgs = short.flatMap((t) => {
        const p = likePattern(t);
        return [p, p, p, p, p];
      });
      rows = ctx.db.all<LibraryRow>(
        `SELECT * FROM library_items WHERE rowid IN (${ids
          .slice(0, 5000)
          .map(() => "?")
          .join(",")})${shortClause}
         ORDER BY quality_score DESC, updated_at DESC LIMIT 200`,
        ...ids.slice(0, 5000),
        ...shortArgs,
      );
    }
  }
  if (!rows || rows.length === 0) {
    // 回退：LIKE + 打分（含 FTS 完全无命中的情况）
    const terms = q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
    const pat = likePattern(q);
    const candidates = ctx.db.all<LibraryRow>(
      `SELECT * FROM library_items WHERE ${likeMatchSql()} OR ${terms.map(() => "content_md LIKE ? ESCAPE '\\'").join(" OR ")}
       ORDER BY quality_score DESC, updated_at DESC LIMIT 5000`,
      pat,
      pat,
      pat,
      pat,
      pat,
      ...terms.map((t) => likePattern(t)),
    );
    const scored: Array<{ row: LibraryRow; score: number }> = [];
    for (const r of candidates) {
      const hay = `${r.title}\n${r.summary}\n${r.tags_json}\n${r.category}\n${r.content_md}`.toLowerCase();
      let score = 0;
      for (const t of terms) {
        if (!t) continue;
        if (!hay.includes(t)) continue;
        score += 3;
        if (r.title.toLowerCase().includes(t)) score += 6;
        if (r.tags_json.toLowerCase().includes(t)) score += 4;
        if (r.summary.toLowerCase().includes(t)) score += 2;
      }
      if (score > 0) scored.push({ row: r, score });
    }
    scored.sort((a, b) => b.score - a.score || b.row.quality_score - a.row.quality_score);
    rows = scored.slice(0, 200).map((s) => s.row);
  }
  return rows.slice(0, max).map(rowToLibraryItem);
}

/** 标签汇总（用于标签云与重命名） */
export function listLibraryTags(ctx: AppContext, limit = 60): Array<{ tag: string; count: number }> {
  const rows = ctx.db.all<{ tags_json: string }>("SELECT tags_json FROM library_items");
  const counter = new Map<string, number>();
  for (const r of rows) {
    for (const t of parseJson<string[]>(r.tags_json, [])) {
      if (!t) continue;
      counter.set(t, (counter.get(t) ?? 0) + 1);
    }
  }
  return [...counter.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, "zh-Hans-CN"))
    .slice(0, Math.max(1, limit));
}

/** 重命名标签（全库范围），返回受影响条数 */
export function renameLibraryTag(ctx: AppContext, from: string, to: string): { affected: number } {
  const src = String(from ?? "").trim();
  const dst = String(to ?? "")
    .trim()
    .slice(0, LIBRARY_LIMITS.tagLenMax);
  if (!src) throw new AppError("VALIDATION_FAILED", "请提供要重命名的标签");
  if (!dst) throw new AppError("VALIDATION_FAILED", "新标签不能为空");
  const rows = ctx.db.all<{ id: string; tags_json: string }>(
    "SELECT id, tags_json FROM library_items WHERE tags_json LIKE ?",
    likePattern(src),
  );
  let affected = 0;
  ctx.db.transaction(() => {
    for (const r of rows) {
      const tags = parseJson<string[]>(r.tags_json, []);
      if (!tags.includes(src)) continue;
      const next = [...new Set(tags.map((t) => (t === src ? dst : t)))].slice(0, LIBRARY_LIMITS.tagsMax);
      ctx.db.run("UPDATE library_items SET tags_json = ?, updated_at = ? WHERE id = ?", JSON.stringify(next), nowIso(), r.id);
      affected++;
    }
  });
  return { affected };
}

/** 批量删除（按 id 列表） */
export function deleteLibraryItems(ctx: AppContext, ids: string[]): number {
  const list = [...new Set((ids ?? []).map((x) => String(x ?? "").trim()).filter(Boolean))].slice(0, 1000);
  if (list.length === 0) return 0;
  let deleted = 0;
  ctx.db.transaction(() => {
    for (const id of list) {
      deleted += ctx.db.run("DELETE FROM library_items WHERE id = ?", id).changes;
    }
  });
  return deleted;
}

/** 批量收藏/取消收藏 */
export function setLibraryFavorite(ctx: AppContext, ids: string[], favorite: boolean): number {
  const list = [...new Set((ids ?? []).map((x) => String(x ?? "").trim()).filter(Boolean))].slice(0, 1000);
  if (list.length === 0) return 0;
  let n = 0;
  ctx.db.transaction(() => {
    for (const id of list) {
      n += ctx.db.run("UPDATE library_items SET is_favorite = ?, updated_at = ? WHERE id = ?", favorite ? 1 : 0, nowIso(), id).changes;
    }
  });
  return n;
}

/** 按筛选条件删除（最多一次 5000 条，避免误删全库时无提示） */
export function deleteLibraryByFilter(ctx: AppContext, params: { source?: string; category?: string }): number {
  const conds: string[] = [];
  const args: any[] = [];
  if (params.source && params.source !== "all") {
    conds.push("source = ?");
    args.push(String(params.source));
  }
  if (params.category && params.category !== "all") {
    conds.push("category = ?");
    args.push(normalizeCategory(params.category));
  }
  if (conds.length === 0) throw new AppError("VALIDATION_FAILED", "请至少指定一个筛选条件（来源或分类）");
  const ids = ctx.db
    .all<{ id: string }>(`SELECT id FROM library_items WHERE ${conds.join(" AND ")} ORDER BY updated_at DESC LIMIT 5001`, ...args)
    .map((r) => r.id);
  if (ids.length > 5000) throw new AppError("LIMIT_REACHED", "一次最多删除 5000 条，请按分类分批删除");
  return deleteLibraryItems(ctx, ids);
}

/** 查找重复内容（content_hash 相同，保留最早创建的一条） */
export function findDuplicateLibraryItems(
  ctx: AppContext,
): Array<{ keptId: string; keptTitle: string; duplicates: Array<{ id: string; title: string; source: string; createdAt: string }> }> {
  const groups = ctx.db.all<{ content_hash: string; c: number }>(
    "SELECT content_hash, COUNT(*) AS c FROM library_items WHERE content_hash <> '' GROUP BY content_hash HAVING c > 1",
  );
  const out: Array<{
    keptId: string;
    keptTitle: string;
    duplicates: Array<{ id: string; title: string; source: string; createdAt: string }>;
  }> = [];
  for (const g of groups.slice(0, 500)) {
    const rows = ctx.db.all<LibraryRow>(
      "SELECT * FROM library_items WHERE content_hash = ? ORDER BY created_at ASC, id ASC",
      g.content_hash,
    );
    if (rows.length < 2) continue;
    const [keep, ...rest] = rows;
    out.push({
      keptId: keep.id,
      keptTitle: keep.title,
      duplicates: rest.map((r) => ({ id: r.id, title: r.title, source: r.source, createdAt: r.created_at })),
    });
  }
  return out;
}

/** 清理重复内容（保留最早一条），返回删除条数 */
export function purgeDuplicateLibraryItems(ctx: AppContext): number {
  const groups = findDuplicateLibraryItems(ctx);
  let deleted = 0;
  const ids: string[] = [];
  for (const g of groups) for (const d of g.duplicates) ids.push(d.id);
  if (ids.length > 0) deleted = deleteLibraryItems(ctx, ids);
  return deleted;
}

export async function updateLibraryItem(
  ctx: AppContext,
  id: string,
  patch: Partial<SaveLibraryInput> & { isFavorite?: boolean },
): Promise<LibraryItem> {
  const row = ctx.db.get<LibraryRow>("SELECT * FROM library_items WHERE id = ?", id);
  if (!row) throw new AppError("NOT_FOUND", "提示词不存在或已被删除");
  const title = patch.title !== undefined ? String(patch.title).replace(/\s+/g, " ").trim().slice(0, LIBRARY_LIMITS.titleMax) : row.title;
  if (!title) throw new AppError("VALIDATION_FAILED", "标题不能为空");
  const contentMd = patch.contentMd !== undefined ? String(patch.contentMd).replace(/\r\n?/g, "\n").trim() : row.content_md;
  if (contentMd.length < LIBRARY_LIMITS.contentMin) throw new AppError("VALIDATION_FAILED", "提示词内容太短（至少 10 个字符）");
  if (contentMd.length > LIBRARY_LIMITS.contentMax)
    throw new AppError("VALIDATION_FAILED", `提示词内容最多 ${LIBRARY_LIMITS.contentMax} 字`);
  const category = patch.category !== undefined ? normalizeCategory(patch.category) : row.category;
  const tags = patch.tags !== undefined ? sanitizeTags(patch.tags) : parseJson<string[]>(row.tags_json, []);
  // 正文变化且未显式传摘要时，自动重算摘要（避免旧摘要残留旧正文关键词）
  const summary =
    patch.summary !== undefined
      ? String(patch.summary).trim().slice(0, LIBRARY_LIMITS.summaryMax)
      : contentMd !== row.content_md
        ? makeSummary(contentMd)
        : row.summary;
  const isFavorite = patch.isFavorite !== undefined ? (patch.isFavorite ? 1 : 0) : row.is_favorite;
  const contentChanged = contentMd !== row.content_md || title !== row.title;
  const fingerprint = contentChanged ? `edited:${uuid()}` : row.fingerprint;
  const contentHash = contentMd !== row.content_md ? await computeContentHash(contentMd) : row.content_hash;
  const now = nowIso();
  ctx.db.run(
    "UPDATE library_items SET title = ?, content_md = ?, summary = ?, category = ?, tags_json = ?, is_favorite = ?, fingerprint = ?, content_hash = ?, updated_at = ? WHERE id = ?",
    title,
    contentMd,
    summary,
    category,
    JSON.stringify(tags),
    isFavorite,
    fingerprint,
    contentHash,
    now,
    id,
  );
  return getLibraryItem(ctx, id);
}

export function existsLibraryByContentHash(ctx: AppContext, contentHash: string): boolean {
  return !!ctx.db.get<{ id: string }>("SELECT id FROM library_items WHERE content_hash = ? LIMIT 1", contentHash);
}

export function touchLibraryUse(ctx: AppContext, id: string): void {
  try {
    ctx.db.run("UPDATE library_items SET used_count = used_count + 1 WHERE id = ?", id);
  } catch {
    /* ignore */
  }
}

export function deleteLibraryItem(ctx: AppContext, id: string): void {
  const row = ctx.db.get<{ id: string }>("SELECT id FROM library_items WHERE id = ?", id);
  if (!row) throw new AppError("NOT_FOUND", "提示词不存在或已被删除");
  ctx.db.run("DELETE FROM library_items WHERE id = ?", id);
}

/** 删除某来源站点的抓取条目（可选按 sourceSite / sourceDomain） */
export function deleteLibraryBySource(ctx: AppContext, source: LibraryItemSource, domainOrSite: string): number {
  const d = String(domainOrSite ?? "")
    .trim()
    .toLowerCase();
  if (!d) return 0;
  const res = ctx.db.run("DELETE FROM library_items WHERE source = ? AND (source_domain = ? OR source_site = ?)", source, d, domainOrSite);
  return res.changes;
}

export interface ImportResult {
  added: number;
  duplicates: number;
  skipped: number;
  errors: string[];
}

/** 批量导入 JSON / Markdown / TXT / 单条对象（支持 {items:[...]} 或数组或 {title,contentMd}） */
export async function importLibraryPayload(
  ctx: AppContext,
  payload: unknown,
  defaultSource: LibraryItemSource = "imported",
): Promise<ImportResult> {
  const items: any[] = Array.isArray(payload)
    ? payload
    : payload && typeof payload === "object" && Array.isArray((payload as any).items)
      ? (payload as any).items
      : payload && typeof payload === "object" && ((payload as any).contentMd || (payload as any).content || (payload as any).text)
        ? [payload]
        : [];
  const res: ImportResult = { added: 0, duplicates: 0, skipped: 0, errors: [] };
  let processed = 0;
  for (const raw of items) {
    if (processed >= 1000) {
      res.skipped += items.length - processed;
      break;
    }
    processed++;
    if (!raw || typeof raw !== "object") {
      res.skipped++;
      continue;
    }
    const title = String((raw as any).title ?? "").trim();
    const contentMd = String((raw as any).contentMd ?? (raw as any).content ?? (raw as any).text ?? "").trim();
    if (!title || contentMd.length < 10 || contentMd.length > 50_000) {
      res.skipped++;
      if (res.errors.length < 5) res.errors.push(`第 ${processed} 条缺少标题或正文无效`);
      continue;
    }
    try {
      const r = await saveLibraryItem(ctx, {
        title,
        contentMd,
        summary: (raw as any).summary,
        category: (raw as any).category,
        tags: (raw as any).tags,
        lang: (raw as any).lang,
        source: defaultSource,
        sourceUrl: (raw as any).sourceUrl ?? null,
        sourceSite: (raw as any).sourceSite ?? null,
        sourceTitle: (raw as any).sourceTitle ?? "",
        qualityScore: typeof (raw as any).qualityScore === "number" ? (raw as any).qualityScore : 60,
      }).catch((e) => {
        if (e instanceof AppError) {
          res.skipped++;
          if (res.errors.length < 5) res.errors.push(`第 ${processed} 条：${e.message}`);
          return null;
        }
        throw e;
      });
      if (!r) continue;
      if (r.duplicate) res.duplicates++;
      else res.added++;
    } catch {
      res.skipped++;
    }
  }
  return res;
}

/** 纯文本 / Markdown 导入：以 "## " 分隔或按 "---" 分隔或单条 */
export async function importLibraryText(ctx: AppContext, text: string, format: "md" | "txt" | "json"): Promise<ImportResult> {
  const t = String(text ?? "").trim();
  if (!t) return { added: 0, duplicates: 0, skipped: 0, errors: ["文件内容为空"] };
  if (format === "json") {
    try {
      return await importLibraryPayload(ctx, JSON.parse(t));
    } catch {
      return { added: 0, duplicates: 0, skipped: 0, errors: ["JSON 格式不正确"] };
    }
  }
  // JSON 自动嗅探
  if (t.startsWith("{") || t.startsWith("[")) {
    try {
      return await importLibraryPayload(ctx, JSON.parse(t));
    } catch {
      /* treat as text */
    }
  }
  // Markdown/TXT：按 --- 分隔（至少一个分隔），或按 "## 标题" 分块
  let blocks: string[] = [];
  if (/\n\s*---+\s*\n/.test(t)) {
    blocks = t
      .split(/\n\s*---+\s*\n/)
      .map((b) => b.trim())
      .filter(Boolean);
  } else {
    const parts = t
      .split(/\n(?=##\s+)/g)
      .map((b) => b.trim())
      .filter(Boolean);
    blocks = parts.length >= 2 ? parts : [t];
  }
  const payload = blocks.map((b) => {
    const firstLine = b.split("\n")[0] ?? "";
    let title = firstLine
      .replace(/^#{1,6}\s*/, "")
      .trim()
      .slice(0, 120);
    let content = b;
    if (/^#/.test(firstLine) && title) content = b.slice(firstLine.length).trim();
    if (!title) title = `导入提示词 ${new Date().toISOString().slice(0, 16)}`;
    if (content.length < 10) content = b;
    return { title, contentMd: content, category: "general", tags: [] };
  });
  return await importLibraryPayload(ctx, payload);
}

/** 导出一条/多条为 JSON（用于备份/迁移），支持分页避免大库一次性拉爆 */
export function exportLibraryItems(ctx: AppContext, ids?: string[], opts: { limit?: number; offset?: number } = {}): any[] {
  const limit = Math.min(20_000, Math.max(1, Number(opts.limit) || 10000));
  const offset = Math.max(0, Number(opts.offset) || 0);
  let rows: LibraryRow[];
  if (ids && ids.length > 0) {
    const ph = ids.map(() => "?").join(",");
    rows = ctx.db.all<LibraryRow>(`SELECT * FROM library_items WHERE id IN (${ph})`, ...ids);
  } else {
    rows = ctx.db.all<LibraryRow>("SELECT * FROM library_items ORDER BY updated_at DESC LIMIT ? OFFSET ?", limit, offset);
  }
  return rows.map((r) => {
    const it = rowToLibraryItem(r);
    return {
      title: it.title,
      contentMd: it.contentMd,
      summary: it.summary,
      category: it.category,
      tags: it.tags,
      lang: it.lang,
      source: it.source,
      sourceUrl: it.sourceUrl,
      sourceSite: it.sourceSite,
      sourceTitle: it.sourceTitle,
      qualityScore: it.qualityScore,
      createdAt: it.createdAt,
    };
  });
}

// ---------------- 内置示例提示词（首次启动可一键装载，保证空库也能用） ----------------

export const BUILTIN_PROMPTS: SaveLibraryInput[] = [
  {
    title: "周报生成助手",
    category: "writing",
    tags: ["周报", "汇报", "写作"],
    contentMd:
      "你是一名经验丰富的职场写作教练。请根据以下本周事实撰写一份给直属领导的工作周报，Markdown 输出，包含「本周完成 / 问题与风险 / 下周计划」三节，每节不超过 5 条，总量不超过 500 字。只使用已提供的事实，不得编造数据、数字、人名或成果；缺失信息用 {{占位符}} 标注，不出现表情符号和感叹号。",
    source: "builtin",
    sourceSite: "内置示例",
    qualityScore: 86,
  },
  {
    title: "小红书爆款文案",
    category: "writing",
    tags: ["小红书", "文案", "营销"],
    contentMd:
      "你是一名熟悉小红书平台的内容运营专家。请围绕 {{产品卖点}} 写一篇 300–500 字的小红书种草文案：包含吸引眼球的标题（含 1–2 个合适 emoji）、真实使用场景开头、3 个核心卖点（每个卖点配具体细节或对比）、使用感受、行动号召和 5–8 个精准话题标签。语气亲切真诚，避免夸大其词和绝对化用语。",
    source: "builtin",
    sourceSite: "内置示例",
    qualityScore: 88,
  },
  {
    title: "代码审查专家",
    category: "coding",
    tags: ["代码审查", "编程"],
    contentMd:
      "你是一名严谨的前端/后端工程师，请审查以下代码（语言：{{语言}}），从正确性、边界条件、性能、安全、可读性与可维护性六个维度逐项检查。输出格式：先给出按严重程度（阻断/重要/建议）排序的问题清单，每条包含位置、原因、修复建议；最后给出修改后的完整代码，并用注释标出改动处。不得引入未说明的新依赖。",
    source: "builtin",
    sourceSite: "内置示例",
    qualityScore: 90,
  },
  {
    title: "会议纪要整理",
    category: "business",
    tags: ["会议纪要", "办公", "总结"],
    contentMd:
      "请把下面的会议记录整理成结构化会议纪要：①会议信息（时间、参会人、议题）；②讨论要点（按议题分条，只保留事实与观点，区分结论与待定项）；③决议事项（每项标明负责人与截止时间，没有则写「待确认」）；④行动项清单（表格：事项/负责人/截止时间/状态）；⑤下一步会议安排。不要编造未出现的内容。",
    source: "builtin",
    sourceSite: "内置示例",
    qualityScore: 84,
  },
  {
    title: "中英学术翻译",
    category: "translation",
    tags: ["翻译", "学术", "英文"],
    contentMd:
      "你是一名专业的学术翻译，请将以下中文学术段落翻译成英文：保持原文的论证结构与逻辑关系；专业术语首次出现时给出中英对照；保留公式、引用编号与图表标号；不添加原文没有的内容，不省略重要限定语；使用正式、简洁的学术英语。仅输出译文。",
    source: "builtin",
    sourceSite: "内置示例",
    qualityScore: 82,
  },
  {
    title: "SQL 查询优化",
    category: "coding",
    tags: ["SQL", "优化", "数据库"],
    contentMd:
      "你是一名数据库性能优化专家，请分析下面这条 SQL（数据库：{{数据库类型}}）：说明它的执行思路与可能的性能瓶颈，给出索引建议、改写方案和改写后的 SQL，并说明预期收益与风险评估。如果信息不足，先列出需要确认的表结构或数据量假设，再给出方案。",
    source: "builtin",
    sourceSite: "内置示例",
    qualityScore: 85,
  },
  {
    title: "竞品分析报告",
    category: "analysis",
    tags: ["竞品分析", "报告", "研究"],
    contentMd:
      "你是一名产品分析师，请根据我提供的竞品资料（{{资料或链接}}）完成竞品分析报告：包含市场概览、核心竞品拆解（定位/目标用户/核心功能/定价/渠道/优势与短板）、对比矩阵（表格）、差异化机会与风险、给我们的 3 条可执行建议。只基于提供资料与明确标注的公开常识，不确定之处标注「假设」。",
    source: "builtin",
    sourceSite: "内置示例",
    qualityScore: 87,
  },
  {
    title: "文章润色改写",
    category: "writing",
    tags: ["润色", "改写", "编辑"],
    contentMd:
      "你是一名资深编辑，请在保持原意与信息量不变的前提下润色以下文本：修正错别字、语病、标点和指代不清；删除冗余与重复表述；统一用语与风格；长句拆分，使表达更流畅。输出分两部分：①润色后的完整文本；②简短修改说明（不超过 5 条）。不要新增原文没有的事实。",
    source: "builtin",
    sourceSite: "内置示例",
    qualityScore: 80,
  },
  {
    title: "需求转 PRD 草稿",
    category: "business",
    tags: ["PRD", "需求分析", "产品"],
    contentMd:
      "你是一名高级产品经理。请把下面一句话需求整理成一份 PRD 草稿（Markdown）：背景与问题、用户与场景、目标与成功指标、功能需求（按优先级 P0/P1/P2）、非功能需求、边界与非目标、交互与异常流程、依赖与风险、验收标准。缺少的信息用「待确认：…」列出，不编造业务数据。",
    source: "builtin",
    sourceSite: "内置示例",
    qualityScore: 89,
  },
  {
    title: "英语口语外教（角色扮演）",
    category: "roleplay",
    tags: ["英语", "口语", "角色扮演"],
    contentMd:
      "You are a friendly English conversation tutor. Act as a native English speaker working in {{职业场景}}. Reply naturally in English, keep each response under 80 words, correct my notable grammar or word-choice mistakes at the end in a section called 'Corrections:' with a short explanation, and ask one follow-up question to keep the conversation going. If I write Chinese, gently prompt me to try in English first.",
    source: "builtin",
    sourceSite: "内置示例",
    qualityScore: 83,
  },
];

/** 将内置离线词库（10 条内置示例 + 150 条精编模板 + 约 450 条开源语料）导入提示词库；已存在的内容自动跳过 */
export async function seedBuiltinCorpus(ctx: AppContext, opts: { includeCorpus?: boolean; onlyTemplates?: boolean } = {}): Promise<number> {
  let added = 0;
  for (const p of BUILTIN_PROMPTS) {
    const r = await saveLibraryItem(ctx, { ...p, source: "builtin" });
    if (r.created) added++;
  }
  if (opts.includeCorpus !== false) {
    const { BUILTIN_CORPUS } = await import("../crawl/builtinCorpus");
    for (const c of BUILTIN_CORPUS) {
      try {
        const isTemplate = c.collection === "template";
        if (opts.onlyTemplates && !isTemplate) continue;
        const r = await saveLibraryItem(ctx, {
          title: c.title,
          contentMd: c.content,
          summary: c.summary,
          category: c.category,
          tags: c.tags,
          source: "builtin",
          sourceSite: isTemplate ? "内置精编模板" : "内置离线语料",
          sourceTitle: c.title,
          qualityScore: typeof c.qualityScore === "number" ? c.qualityScore : 78,
        });
        if (r.created) added++;
      } catch {
        /* 单条无效跳过 */
      }
    }
  }
  return added;
}

/** 兼容旧接口：仅装载 10 条内置示例（/api/library/seed-builtin 默认行为）；传 includeCorpus 时同时导入开源语料 */
export async function seedBuiltinPrompts(ctx: AppContext, includeCorpus = false): Promise<number> {
  return seedBuiltinCorpus(ctx, { includeCorpus });
}

/** 内置语料版本号：语料扩充后递增，老版本升级时可自动补入新增条目（按内容指纹去重，不改动用户已有内容） */
export const BUILTIN_SEED_VERSION = 2;

/** 首次启动/版本升级时自动装载或补齐内置词库（按内容去重，不动用户已有数据） */
export async function ensureBuiltinLibrarySeeded(ctx: AppContext): Promise<number> {
  try {
    const row = ctx.db.get<any>("SELECT value_json FROM app_settings WHERE key = 'builtin_library_seeded'");
    // 旧版本写入的是布尔 true，视为版本 1
    const seededVersion = row ? Number(JSON.parse(String(row.value_json))) || 1 : 0;
    if (seededVersion >= BUILTIN_SEED_VERSION) return 0;
    const count = Number(ctx.db.get<{ c: number }>("SELECT COUNT(*) AS c FROM library_items")?.c ?? 0);
    // 空库：完整装载全部内置内容；已有数据的库（老版本升级）：只补入精编模板，不批量塞入开源语料，也不改动用户数据
    const added = await seedBuiltinCorpus(ctx, { includeCorpus: true, onlyTemplates: count > 0 });
    ctx.db.run(
      `INSERT INTO app_settings (key, value_json, updated_at) VALUES (?,?,?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      "builtin_library_seeded",
      JSON.stringify(BUILTIN_SEED_VERSION),
      nowIso(),
    );
    return added;
  } catch {
    return 0;
  }
}
