/** Skill 制作服务：从提示词库挑选/筛选提示词 → 打包为可离线复用的 Skill（SKILL.md + prompts/ + references/ + manifest）→ 落地到 skills 目录并导出 ZIP */
import fs from "node:fs";
import path from "node:path";
import { AppError } from "../../shared/errors";
import type { LibraryItem, LibraryItemSummary, SkillManifest, SkillPackage } from "../../shared/library";
import type { AppContext } from "../context";
import { nowIso, parseJson, uuid } from "../storage/db";
import { LIBRARY_CATEGORIES, rowToLibraryItem, rowToSummary, type LibraryRow } from "./libraryService";
import { createZip } from "../skills/zip";

const SKILL_NAME_MAX = 60;
const SKILL_DESC_MAX = 400;

export interface SkillRow {
  id: string;
  name: string;
  slug: string;
  description: string;
  version: string;
  category: string;
  tags_json: string;
  prompt_count: number;
  manifest_json: string;
  source_ids_json: string;
  zip_path: string | null;
  skill_dir: string | null;
  created_at: string;
  updated_at: string;
}

export function slugify(name: string): string {
  const base = String(name ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\u4e00-\u9fff]+/g, (m) => {
      // 中文：用稳定的拼音无关短哈希，保证文件系统安全
      let h = 0;
      for (const ch of m) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
      return "-zh" + h.toString(36).slice(0, 5);
    })
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return base || "prompt-skill";
}

function uniqueSlug(ctx: AppContext, base: string, excludeId?: string): string {
  const rows = ctx.db.all<{ id: string; slug: string }>("SELECT id, slug FROM skill_packages");
  const used = new Set(rows.filter((r) => !excludeId || r.id !== excludeId).map((r) => r.slug));
  if (!used.has(base)) return base;
  for (let i = 2; i < 100; i++) {
    const s = `${base}-${i}`;
    if (!used.has(s)) return s;
  }
  return `${base}-${Date.now().toString(36).slice(-4)}`;
}

export function rowToSkill(r: SkillRow): SkillPackage {
  const manifest = parseJson<SkillManifest>(r.manifest_json, {} as SkillManifest);
  return {
    id: r.id,
    name: r.name,
    slug: r.slug,
    description: r.description,
    version: r.version,
    category: r.category,
    tags: parseJson<string[]>(r.tags_json, []),
    promptCount: r.prompt_count,
    promptIds: manifest.prompts ? manifest.prompts.map((p: any) => p.id).filter(Boolean) : parseJson<string[]>(r.source_ids_json, []),
    sourceSites: Array.isArray(manifest.sources) ? manifest.sources : [],
    manifest,
    zipPath: r.zip_path,
    skillDir: r.skill_dir,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function normalizeSkillName(raw: unknown): string {
  const n = String(raw ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (n.length < 2) throw new AppError("VALIDATION_FAILED", "Skill 名称需为 2–60 个字符");
  if (n.length > SKILL_NAME_MAX) throw new AppError("VALIDATION_FAILED", `Skill 名称最多 ${SKILL_NAME_MAX} 个字符`);
  if (/[\\/:*?"<>|]/.test(n)) throw new AppError("VALIDATION_FAILED", 'Skill 名称不能包含 \\ / : * ? " < > |');
  return n;
}

export interface CreateSkillInput {
  name: string;
  description?: string;
  version?: string;
  category?: string;
  tags?: string[];
  /** 显式选择：提示词 id 列表；为空时用 filters 选题 */
  itemIds?: string[];
  /** 自动选题：按分类/来源/关键词/收藏/数量 */
  filters?: {
    categories?: string[];
    sources?: string[];
    keyword?: string;
    favoriteOnly?: boolean;
    limit?: number;
    sort?: "quality" | "recent" | "random";
  };
}

export function selectItemsForSkill(ctx: AppContext, input: CreateSkillInput): LibraryItem[] {
  if (Array.isArray(input.itemIds) && input.itemIds.length > 0) {
    const ids = [...new Set(input.itemIds.map(String))].slice(0, 500);
    const ph = ids.map(() => "?").join(",");
    const rows = ctx.db.all<LibraryRow>(`SELECT * FROM library_items WHERE id IN (${ph})`, ...ids);
    const order = new Map(ids.map((id, i) => [id, i]));
    return rows.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0)).map(rowToLibraryItem);
  }
  const f = input.filters ?? {};
  const conds: string[] = [];
  const args: any[] = [];
  if (f.categories && f.categories.length > 0 && !f.categories.includes("all")) {
    const cats = f.categories.map((c) => String(c)).slice(0, 20);
    conds.push(`category IN (${cats.map(() => "?").join(",")})`);
    args.push(...cats);
  }
  if (f.sources && f.sources.length > 0) {
    const srcs = f.sources.map(String).slice(0, 10);
    conds.push(`source IN (${srcs.map(() => "?").join(",")})`);
    args.push(...srcs);
  }
  if (f.favoriteOnly) conds.push("is_favorite = 1");
  if (typeof f.keyword === "string" && f.keyword.trim()) {
    const pat = `%${f.keyword.trim().replace(/[%_\\]/g, (m) => "\\" + m)}%`;
    conds.push("(title LIKE ? ESCAPE '\\' OR summary LIKE ? ESCAPE '\\' OR content_md LIKE ? ESCAPE '\\' OR tags_json LIKE ? ESCAPE '\\')");
    args.push(pat, pat, pat, pat);
  }
  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  const limit = Math.min(1000, Math.max(1, Number(f.limit) || 60));
  const order = f.sort === "quality" ? "quality_score DESC, updated_at DESC" : f.sort === "random" ? "RANDOM()" : "updated_at DESC";
  const rows = ctx.db.all<LibraryRow>(`SELECT * FROM library_items ${where} ORDER BY ${order} LIMIT ?`, ...args, limit);
  return rows.map(rowToLibraryItem);
}

export function previewSkillItems(ctx: AppContext, input: CreateSkillInput): { items: LibraryItemSummary[]; total: number } {
  const items = selectItemsForSkill(ctx, input);
  return {
    items: items.map((it) => rowToSummary(ctx.db.get<LibraryRow>("SELECT * FROM library_items WHERE id = ?", it.id)!)),
    total: items.length,
  };
}

/** 生成 Skill 的全部文件内容（纯函数，便于测试与产物校验） */
export function buildSkillFiles(
  meta: { name: string; slug: string; description: string; version: string; category: string; tags: string[] },
  items: LibraryItem[],
  generatedAt: string,
): { files: Array<{ path: string; content: string }>; manifest: SkillManifest } {
  const byCat = new Map<string, number>();
  for (const it of items) byCat.set(it.category, (byCat.get(it.category) ?? 0) + 1);
  const catLabel = (c: string) => LIBRARY_CATEGORIES.find((x) => x.id === c)?.label ?? c;
  const sources = [
    ...new Set(
      items
        .map(
          (i) =>
            i.sourceSite ||
            i.sourceDomain ||
            (i.source === "generated"
              ? "本应用生成"
              : i.source === "builtin"
                ? "内置示例"
                : i.source === "crawled"
                  ? "外部抓取"
                  : i.source === "imported"
                    ? "导入"
                    : "手动保存"),
        )
        .filter(Boolean),
    ),
  ] as string[];
  const prompts: SkillManifest["prompts"] = [];
  const files: Array<{ path: string; content: string }> = [];

  // prompts 文件：按分类子目录 + 序号-标题.md，保留来源与标签元数据
  const usedNames = new Set<string>();
  items.forEach((it, idx) => {
    const cat = String(it.category || "general").replace(/[^a-z0-9_-]/g, "") || "general";
    let fname = `${String(idx + 1).padStart(3, "0")}-${slugify(it.title).slice(0, 40)}.md`;
    while (usedNames.has(fname)) fname = fname.replace(/\.md$/, "-x.md");
    usedNames.add(fname);
    const rel = `prompts/${cat}/${fname}`;
    const provenance = it.sourceUrl
      ? `来源：${it.sourceSite || it.sourceDomain || "外部"}（${it.sourceUrl}）`
      : `来源：${it.sourceSite || (it.source === "generated" ? "本应用生成" : it.source === "builtin" ? "内置示例" : "手动保存")}`;
    const body = [
      `# ${it.title}`,
      "",
      `> 分类：${catLabel(cat)}${it.tags.length ? ` · 标签：${it.tags.join("、")}` : ""} · 质量分：${Math.round(it.qualityScore)}`,
      `> ${provenance}`,
      "",
      it.contentMd,
      "",
    ].join("\n");
    files.push({ path: rel, content: body });
    prompts.push({
      id: it.id,
      file: rel,
      title: it.title,
      category: cat,
      tags: it.tags,
      source: it.source,
      sourceUrl: it.sourceUrl ?? undefined,
      score: Math.round(it.qualityScore),
    });
  });

  const categories = [...byCat.entries()].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count }));
  const manifest: SkillManifest = {
    name: meta.name,
    slug: meta.slug,
    version: meta.version,
    description: meta.description,
    generatedAt,
    promptCount: items.length,
    categories,
    prompts,
    sources,
    usage: "读取 SKILL.md 了解使用方式；按分类浏览 prompts/ 目录并按需引用其中的提示词；所有提示词来自本机提示词库，可离线使用。",
  };

  // SKILL.md：技能入口（YAML frontmatter + 使用说明 + 分类索引 + 提示词总表）
  const indexRows = prompts.map(
    (p) => `| ${p.file} | ${p.title.replace(/\|/g, "／")} | ${catLabel(p.category)} | ${p.tags.join("、") || "—"} | ${p.score} |`,
  );
  const catSummary = categories.map((c) => `- ${catLabel(c.name)}：${c.count} 条`).join("\n");
  const md = [
    "---",
    `name: ${meta.slug}`,
    `description: ${meta.description.replace(/\r?\n/g, " ")}`,
    `version: ${meta.version}`,
    `category: ${meta.category}`,
    `tags: ${meta.tags.join(", ")}`,
    `prompt_count: ${items.length}`,
    `generated_at: ${generatedAt}`,
    "---",
    "",
    `# ${meta.name}`,
    "",
    meta.description || "由提示词工坊 PromptCraft 制作的提示词 Skill。",
    "",
    "## 这是什么",
    "",
    `这是一个可直接在本地复用的提示词 Skill，共收录 **${items.length}** 条提示词，覆盖 **${categories.length}** 个分类。每条提示词保存在 \`prompts/\` 目录下的 Markdown 文件中，包含标题、分类、标签、质量分与来源信息。`,
    "",
    "## 何时使用",
    "",
    "- 当用户的任务与下列分类相关时，可直接选用对应提示词作为系统提示或任务模板；",
    "- 需要快速找到可复用提示词模板时，先按 `manifest.json` 的 `prompts` 索引检索标题/标签；",
    "- 作为 AI 助手 Skills 使用时：先读本文件，再按需打开具体 `prompts/**/*.md` 引用。",
    "",
    "## 目录结构",
    "",
    "```",
    `${meta.slug}/`,
    "├── SKILL.md                 # 本文件：使用说明与总索引",
    "├── manifest.json            # 机器可读清单（提示词列表/分类/来源）",
    "├── README.md                # 快速使用说明",
    "├── prompts/                 # 按分类组织的提示词 Markdown 文件",
    "└── references/sources.md    # 来源与版权说明",
    "```",
    "",
    "## 分类概览",
    "",
    catSummary || "- （无）",
    "",
    "## 提示词索引",
    "",
    "| 文件 | 标题 | 分类 | 标签 | 质量分 |",
    "|---|---|---|---|---|",
    ...indexRows,
    "",
    "## 使用方法",
    "",
    "1. 直接复用：打开对应 `prompts/分类/xxx.md`，复制正文作为提示词使用；",
    "2. 作为 AI Skill：在支持 Skills/插件的工作区解压本包，使 AI 读取 `SKILL.md` 与 `manifest.json` 后按需调用；",
    "3. 继续加工：把提示词内容粘贴回「提示词工坊 PromptCraft」进行修改、生成新版本或试跑验证。",
    "",
    "## 来源与合规",
    "",
    "本 Skill 由用户本机提示词库打包生成。部分提示词来自公开网页/仓库抓取（仅保存标题、正文、来源 URL 与标签，不抓取账号信息）；请遵守原站许可与当地法律使用，勿用于违法违规内容。详见 `references/sources.md`。",
    "",
  ].join("\n");
  files.unshift({ path: "SKILL.md", content: md });

  files.push({ path: "manifest.json", content: JSON.stringify(manifest, null, 2) + "\n" });
  files.push({
    path: "README.md",
    content: [
      `# ${meta.name}（Skill 包）`,
      "",
      `- 版本：${meta.version}`,
      `- 提示词数量：${items.length} 条`,
      `- 生成时间：${generatedAt}`,
      "",
      "## 安装/使用",
      "",
      "1. 解压本 ZIP 到任意目录（或直接使用已生成的 skill 目录）；",
      "2. 阅读 `SKILL.md` 了解技能说明与索引；",
      "3. 在 AI 工具的 Skills 目录放入解压后的文件夹，即可被识别（支持 Skill 的工具）；",
      "4. 也可直接用文本编辑器打开 `prompts/` 下的 `.md` 文件复制提示词。",
      "",
      "## 许可提醒",
      "",
      "部分提示词来自第三方公开站点（见 `manifest.json` 的 `prompts[].sourceUrl` 与 `references/sources.md`），请遵守原站条款。",
      "",
    ].join("\n"),
  });
  const srcLines = items.map((it, i) => `${i + 1}. ${it.title} — ${it.sourceUrl ? it.sourceUrl : it.sourceSite || it.source}`).join("\n");
  files.push({
    path: "references/sources.md",
    content: `# 来源清单\n\n本 Skill 共 ${items.length} 条提示词，来源如下（由提示词工坊在本机整理）：\n\n${srcLines}\n`,
  });
  return { files, manifest };
}

export interface CreateSkillResult {
  skill: SkillPackage;
  /** 是否已写入 skills 目录与 zip 文件（取决于配置） */
  persistedFiles: boolean;
}

export function getSkillsDir(ctx: AppContext): string {
  return path.join(ctx.config.dataDir, "skills");
}

export function createSkillPackage(ctx: AppContext, input: CreateSkillInput): CreateSkillResult {
  const name = normalizeSkillName(input.name);
  const description = String(input.description ?? "")
    .replace(/\r\n?/g, "\n")
    .trim()
    .slice(0, SKILL_DESC_MAX);
  if (description.length < 6) throw new AppError("VALIDATION_FAILED", "请填写 Skill 描述（至少 6 个字，说明它适合在什么场景使用）");
  if (!description) throw new AppError("VALIDATION_FAILED", "请填写 Skill 描述（说明它适合在什么场景使用）");
  const version = String(input.version ?? "1.0.0").trim() || "1.0.0";
  if (!/^\d+\.\d+(\.\d+)?([-+][A-Za-z0-9.]+)?$/.test(version)) throw new AppError("VALIDATION_FAILED", "版本号格式应类似 1.0.0");
  const hasExplicitIds = Array.isArray(input.itemIds) && input.itemIds.length > 0;
  const hasFilters =
    !!input.filters &&
    Object.values(input.filters).some((v) => (Array.isArray(v) ? v.length > 0 : v !== undefined && v !== null && v !== "" && v !== false));
  if (!hasExplicitIds && !hasFilters) throw new AppError("VALIDATION_FAILED", "请选择要打包的提示词（至少一条）");
  const items = selectItemsForSkill(ctx, input);
  if (items.length === 0) throw new AppError("VALIDATION_FAILED", "没有符合筛选条件的提示词，请调整筛选或先保存/抓取提示词");
  if (items.length > 500) throw new AppError("VALIDATION_FAILED", "单个 Skill 最多包含 500 条提示词，请缩小范围");
  const category =
    String(input.category ?? "general")
      .trim()
      .slice(0, 30) || "general";
  const tags = Array.isArray(input.tags)
    ? [...new Set(input.tags.map((t) => String(t).trim().slice(0, 20)).filter(Boolean))].slice(0, 10)
    : [];
  const slug = uniqueSlug(ctx, slugify(name));
  const id = `skl_${uuid().slice(0, 10)}`;
  const now = nowIso();
  const { files, manifest } = buildSkillFiles({ name, slug, description, version, category, tags }, items, now);
  const manifestFull = { ...manifest, prompts: manifest.prompts.map((p, i) => ({ ...p, id: items[i]?.id ?? undefined })) } as SkillManifest;

  // 落地到 data/skills/{slug}/ 与 data/skills/{slug}.zip（失败不阻断，仅记录）
  let skillDir: string | null = null;
  let zipPath: string | null = null;
  let persisted = false;
  try {
    const skillsRoot = getSkillsDir(ctx);
    fs.mkdirSync(skillsRoot, { recursive: true });
    const dir = path.join(skillsRoot, slug);
    fs.rmSync(dir, { recursive: true, force: true });
    for (const f of files) {
      const full = path.join(dir, ...f.path.split("/"));
      const relDir = path.dirname(full);
      if (!path.resolve(full).startsWith(path.resolve(dir))) continue; // 防路径穿越
      fs.mkdirSync(relDir, { recursive: true });
      fs.writeFileSync(full, f.content, "utf8");
    }
    skillDir = dir;
    zipPath = path.join(skillsRoot, `${slug}.zip`);
    const zip = createZip(files.map((f) => ({ name: `${slug}/${f.path}`, data: f.content })));
    fs.writeFileSync(zipPath, zip);
    persisted = true;
  } catch (e) {
    ctx.log("warn", `skill persist failed: ${e instanceof Error ? e.message : String(e)}`);
  }

  ctx.db.run(
    `INSERT INTO skill_packages (id, name, slug, description, version, category, tags_json, prompt_count, manifest_json, source_ids_json, zip_path, skill_dir, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id,
    name,
    slug,
    description,
    version,
    category,
    JSON.stringify(tags),
    items.length,
    JSON.stringify(manifestFull),
    JSON.stringify(items.map((i) => i.id)),
    zipPath,
    skillDir,
    now,
    now,
  );
  return { skill: getSkillPackage(ctx, id), persistedFiles: persisted };
}

export function getSkillPackage(ctx: AppContext, id: string): SkillPackage {
  const row = ctx.db.get<SkillRow>("SELECT * FROM skill_packages WHERE id = ?", id);
  if (!row) throw new AppError("NOT_FOUND", "Skill 包不存在或已删除");
  return rowToSkill(row);
}

export function listSkillPackages(ctx: AppContext): SkillPackage[] {
  return ctx.db.all<SkillRow>("SELECT * FROM skill_packages ORDER BY created_at DESC").map(rowToSkill);
}

export function deleteSkillPackage(ctx: AppContext, id: string, opts: { deleteFiles?: boolean } = { deleteFiles: true }): void {
  const row = ctx.db.get<SkillRow>("SELECT * FROM skill_packages WHERE id = ?", id);
  if (!row) throw new AppError("NOT_FOUND", "Skill 包不存在或已删除");
  ctx.db.run("DELETE FROM skill_packages WHERE id = ?", id);
  if (opts.deleteFiles !== false) {
    try {
      if (row.zip_path && fs.existsSync(row.zip_path)) fs.rmSync(row.zip_path, { force: true });
      if (row.skill_dir && fs.existsSync(row.skill_dir)) fs.rmSync(row.skill_dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

/** 重新生成 Skill 文件（例如提示词库更新后刷新，或文件丢失时恢复） */
export function rebuildSkillFiles(ctx: AppContext, id: string): SkillPackage {
  const skill = getSkillPackage(ctx, id);
  const ids = skill.promptIds;
  const rows =
    ids.length > 0 ? ctx.db.all<LibraryRow>(`SELECT * FROM library_items WHERE id IN (${ids.map(() => "?").join(",")})`, ...ids) : [];
  const items = rows.map(rowToLibraryItem);
  if (items.length === 0) throw new AppError("SESSION_STATE_CONFLICT", "该 Skill 引用的提示词已全部被删除，无法重建");
  const { files, manifest } = buildSkillFiles(
    {
      name: skill.name,
      slug: skill.slug,
      description: skill.description,
      version: skill.version,
      category: skill.category,
      tags: skill.tags,
    },
    items,
    nowIso(),
  );
  const manifestFull = { ...manifest, prompts: manifest.prompts.map((p, i) => ({ ...p, id: items[i]?.id })) } as SkillManifest;
  const skillsRoot = getSkillsDir(ctx);
  fs.mkdirSync(skillsRoot, { recursive: true });
  const dir = path.join(skillsRoot, skill.slug);
  fs.rmSync(dir, { recursive: true, force: true });
  for (const f of files) {
    const full = path.join(dir, ...f.path.split("/"));
    if (!path.resolve(full).startsWith(path.resolve(dir))) continue;
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, f.content, "utf8");
  }
  const zipPath = path.join(skillsRoot, `${skill.slug}.zip`);
  fs.writeFileSync(zipPath, createZip(files.map((f) => ({ name: `${skill.slug}/${f.path}`, data: f.content }))));
  ctx.db.run(
    "UPDATE skill_packages SET manifest_json = ?, source_ids_json = ?, prompt_count = ?, zip_path = ?, skill_dir = ?, updated_at = ? WHERE id = ?",
    JSON.stringify(manifestFull),
    JSON.stringify(items.map((i) => i.id)),
    items.length,
    zipPath,
    dir,
    nowIso(),
    id,
  );
  return getSkillPackage(ctx, id);
}

/** 获取 Skill 的 ZIP 文件内容（存在则读盘，不存在则现场生成） */
export function getSkillZip(ctx: AppContext, id: string): { filename: string; data: Buffer } {
  const skill = getSkillPackage(ctx, id);
  if (skill.zipPath && fs.existsSync(skill.zipPath)) {
    return { filename: `${skill.slug}.zip`, data: fs.readFileSync(skill.zipPath) };
  }
  const ids = skill.promptIds;
  const rows =
    ids.length > 0 ? ctx.db.all<LibraryRow>(`SELECT * FROM library_items WHERE id IN (${ids.map(() => "?").join(",")})`, ...ids) : [];
  const items = rows.map(rowToLibraryItem);
  if (items.length === 0) throw new AppError("NOT_FOUND", "Skill 包文件已丢失且无提示词可重建");
  const { files } = buildSkillFiles(
    {
      name: skill.name,
      slug: skill.slug,
      description: skill.description,
      version: skill.version,
      category: skill.category,
      tags: skill.tags,
    },
    items,
    skill.createdAt,
  );
  return { filename: `${skill.slug}.zip`, data: createZip(files.map((f) => ({ name: `${skill.slug}/${f.path}`, data: f.content }))) };
}

/** 读取 Skill 的文件列表（用于界面预览 / 导出核对） */
export function listSkillFiles(skill: SkillPackage): Array<{ path: string; size: number }> {
  const out: Array<{ path: string; size: number }> = [];
  if (skill.skillDir && fs.existsSync(skill.skillDir)) {
    const walk = (dir: string, rel: string) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        const r = rel ? `${rel}/${ent.name}` : ent.name;
        if (ent.isDirectory()) walk(full, r);
        else out.push({ path: r, size: fs.statSync(full).size });
      }
    };
    try {
      walk(skill.skillDir, "");
      out.sort((a, b) => a.path.localeCompare(b.path));
    } catch {
      /* ignore */
    }
  }
  return out;
}

export function readSkillFile(skill: SkillPackage, relPath: string): string {
  if (!skill.skillDir) throw new AppError("NOT_FOUND", "Skill 文件不存在");
  const base = path.resolve(skill.skillDir);
  const full = path.resolve(base, relPath);
  if (!full.startsWith(base + path.sep) && full !== base) throw new AppError("VALIDATION_FAILED", "非法文件路径");
  if (!fs.existsSync(full)) throw new AppError("NOT_FOUND", "文件不存在");
  if (!fs.statSync(full).isFile()) throw new AppError("VALIDATION_FAILED", "不是文件");
  return fs.readFileSync(full, "utf8");
}
