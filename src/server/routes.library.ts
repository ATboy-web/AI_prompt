/** 提示词库 / 抓取 / Skill / 备份与诊断 路由（从 routes.ts 拆出，注册到同一 Fastify 实例） */
import type { FastifyInstance } from "fastify";
import { AppError, isAppError } from "../shared/errors";
import type { AppContext } from "./context";
import { nowIso } from "./storage/db";
import { getVersion } from "./services/versionService";
import {
  saveLibraryItem,
  getLibraryItem,
  listLibraryItems,
  searchLibrary,
  updateLibraryItem,
  deleteLibraryItem,
  deleteLibraryItems,
  setLibraryFavorite,
  deleteLibraryByFilter,
  listLibraryTags,
  renameLibraryTag,
  findDuplicateLibraryItems,
  purgeDuplicateLibraryItems,
  importLibraryPayload,
  importLibraryText,
  exportLibraryItems,
  seedBuiltinPrompts,
  touchLibraryUse,
  LIBRARY_CATEGORIES,
  LIBRARY_LIMITS,
  LIBRARY_SOURCE_LABELS,
} from "./services/libraryService";
import {
  listSources as listCrawlSources,
  createSource as createCrawlSource,
  updateSource as updateCrawlSource,
  deleteSource as deleteCrawlSource,
  resetSourceStats,
  clearCrawledLibrary,
  clearUrlCache as clearCrawlUrlCache,
  listRuns as listCrawlRuns,
  runCrawl,
  cancelCrawl,
} from "./services/crawlService";
import {
  createSkillPackage,
  listSkillPackages,
  getSkillPackage,
  deleteSkillPackage,
  rebuildSkillFiles,
  getSkillZip,
  listSkillFiles,
  readSkillFile,
  previewSkillItems,
} from "./services/skillService";
import { exportBackup, restoreBackup, buildDiagnostics, createDbSnapshot, listDbSnapshots } from "./services/backupService";
import { startSse } from "./sse";

function ok(reply: any, data: unknown, status = 200) {
  return reply.code(status).send({ data });
}

export function registerLibraryApi(app: FastifyInstance, ctx: AppContext) {
  // ======================= 提示词库（扩展） =======================
  app.get("/api/library/meta", async () => {
    return { data: { categories: LIBRARY_CATEGORIES, limits: LIBRARY_LIMITS, sourceLabels: LIBRARY_SOURCE_LABELS } };
  });

  app.get("/api/library/search", async (request) => {
    const q = request.query as any;
    const items = searchLibrary(ctx, String(q.q ?? ""), q.limit ? Number(q.limit) : 20);
    return {
      data: {
        items: items.map((i) => ({
          id: i.id,
          title: i.title,
          category: i.category,
          tags: i.tags,
          summary: i.summary,
          qualityScore: i.qualityScore,
          source: i.source,
        })),
      },
    };
  });

  app.get("/api/library/export", async (request, reply) => {
    const q = request.query as any;
    const ids = q.ids
      ? String(q.ids)
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean)
      : undefined;
    const items = exportLibraryItems(ctx, ids, {
      limit: q.limit ? Number(q.limit) : undefined,
      offset: q.offset ? Number(q.offset) : undefined,
    });
    const filename = `promptcraft-library-${nowIso().slice(0, 10)}.json`;
    if (q.download === "1") {
      reply.header("Content-Type", "application/json; charset=utf-8");
      reply.header("Content-Disposition", `attachment; filename="${filename}"`);
      return reply.send(JSON.stringify({ exportedAt: nowIso(), count: items.length, items }, null, 2));
    }
    return { data: { exportedAt: nowIso(), count: items.length, items } };
  });

  app.post("/api/library/import", async (request) => {
    const body = (request.body ?? {}) as any;
    if (body.payload !== undefined) {
      const r = await importLibraryPayload(ctx, body.payload);
      return { data: r };
    }
    if (typeof body.text === "string") {
      const fmt = body.format === "md" || body.format === "txt" || body.format === "json" ? body.format : "txt";
      const r = await importLibraryText(ctx, body.text, fmt);
      return { data: r };
    }
    throw new AppError("VALIDATION_FAILED", "请提供要导入的 JSON/文本内容（payload 或 text）");
  });

  app.post("/api/library/seed-builtin", async (request) => {
    const body = (request.body ?? {}) as any;
    const added = await seedBuiltinPrompts(ctx, body.includeCorpus === true);
    const total = Number(ctx.db.get<{ c: number }>("SELECT COUNT(*) AS c FROM library_items")?.c ?? 0);
    return { data: { added, total } };
  });

  app.delete("/api/library/crawled", async () => {
    const deleted = clearCrawledLibrary(ctx);
    return { data: { deleted } };
  });

  // ---------- 提示词库维护：标签 / 批量 / 重复 ----------
  app.get("/api/library/tags", async (request) => {
    const q = request.query as any;
    return { data: { tags: listLibraryTags(ctx, q.limit ? Number(q.limit) : 60) } };
  });

  app.post("/api/library/tags/rename", async (request) => {
    const body = (request.body ?? {}) as any;
    const r = renameLibraryTag(ctx, String(body.from ?? ""), String(body.to ?? ""));
    return { data: r };
  });

  app.post("/api/library/batch/favorite", async (request) => {
    const body = (request.body ?? {}) as any;
    const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
    const count = setLibraryFavorite(ctx, ids, !!body.favorite);
    return { data: { count } };
  });

  app.post("/api/library/batch/delete", async (request) => {
    const body = (request.body ?? {}) as any;
    const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
    if (ids.length === 0) throw new AppError("VALIDATION_FAILED", "请选择要删除的提示词");
    const deleted = deleteLibraryItems(ctx, ids);
    return { data: { deleted } };
  });

  app.post("/api/library/batch/delete-by-filter", async (request) => {
    const body = (request.body ?? {}) as any;
    const deleted = deleteLibraryByFilter(ctx, { source: body.source, category: body.category });
    return { data: { deleted } };
  });

  app.get("/api/library/duplicates", async () => {
    const groups = findDuplicateLibraryItems(ctx);
    return { data: { groups, duplicateCount: groups.reduce((n, g) => n + g.duplicates.length, 0) } };
  });

  app.post("/api/library/duplicates/purge", async () => {
    const deleted = purgeDuplicateLibraryItems(ctx);
    return { data: { deleted } };
  });

  app.get("/api/library", async (request) => {
    const q = request.query as any;
    const res = listLibraryItems(ctx, {
      q: q.q || undefined,
      category: q.category || undefined,
      source: q.source || undefined,
      tag: q.tag || undefined,
      favorite: q.favorite,
      sort: q.sort || undefined,
      filter: q.filter || undefined,
      limit: q.limit ? Number(q.limit) : undefined,
      offset: q.offset ? Number(q.offset) : undefined,
    });
    return { data: res };
  });

  app.post("/api/library", async (request, reply) => {
    const body = (request.body ?? {}) as any;
    if (body.fromSessionId && body.fromVersionId) {
      // 从会话版本保存：由服务端读取可信内容，避免前端伪造
      try {
        const v = getVersion(ctx, String(body.fromSessionId), String(body.fromVersionId));
        const srow = ctx.db.get<any>("SELECT title FROM sessions WHERE id = ?", String(body.fromSessionId));
        const r = await saveLibraryItem(
          ctx,
          {
            title: String(body.title ?? "").trim() || srow?.title || `提示词 v${v.versionNo}`,
            contentMd: v.contentMd,
            summary: body.summary,
            category: body.category,
            tags: body.tags,
            source: "generated",
            sourceTitle: srow?.title ? `会话：${srow.title}` : "本应用生成",
            sourceSite: "提示词工坊",
            qualityScore: typeof body.qualityScore === "number" ? body.qualityScore : 80,
          },
          { dedupe: body.overwrite ? "update" : "skip" },
        );
        return ok(reply, { item: r.item, created: r.created, duplicate: r.duplicate }, r.created ? 201 : 200);
      } catch (e) {
        if (e instanceof AppError && e.code !== "NOT_FOUND") throw e;
      }
    }
    const src = body.source;
    const r = await saveLibraryItem(
      ctx,
      {
        title: body.title,
        contentMd: body.contentMd,
        summary: body.summary,
        category: body.category,
        tags: body.tags,
        lang: body.lang,
        source: src && ["generated", "manual", "imported", "builtin"].includes(src) ? src : "manual",
        sourceUrl: body.sourceUrl ?? null,
        sourceSite: body.sourceSite ?? null,
        sourceTitle: body.sourceTitle ?? "",
        qualityScore: body.qualityScore,
      },
      { dedupe: body.overwrite ? "update" : "skip" },
    );
    return ok(reply, { item: r.item, created: r.created, duplicate: r.duplicate }, r.created ? 201 : 200);
  });

  app.get("/api/library/:id", async (request) => {
    const { id } = request.params as any;
    return { data: { item: getLibraryItem(ctx, id) } };
  });

  app.put("/api/library/:id", async (request) => {
    const { id } = request.params as any;
    const body = (request.body ?? {}) as any;
    const item = await updateLibraryItem(ctx, id, {
      title: body.title,
      contentMd: body.contentMd,
      summary: body.summary,
      category: body.category,
      tags: body.tags,
      isFavorite: typeof body.isFavorite === "boolean" ? body.isFavorite : undefined,
    });
    return { data: { item } };
  });

  app.delete("/api/library/:id", async (request, reply) => {
    const { id } = request.params as any;
    deleteLibraryItem(ctx, id);
    return reply.code(204).send();
  });

  app.post("/api/library/:id/use", async (request) => {
    const { id } = request.params as any;
    getLibraryItem(ctx, id);
    touchLibraryUse(ctx, id);
    return { data: { ok: true } };
  });

  // ======================= 抓取（Skill 工坊数据源） =======================
  app.get("/api/crawl/sources", async () => {
    return { data: { sources: listCrawlSources(ctx), maxSources: 30 } };
  });

  app.post("/api/crawl/sources", async (request, reply) => {
    const body = (request.body ?? {}) as any;
    const source = createCrawlSource(ctx, body);
    return ok(reply, { source }, 201);
  });

  app.put("/api/crawl/sources/:id", async (request) => {
    const { id } = request.params as any;
    const source = updateCrawlSource(ctx, id, (request.body ?? {}) as any);
    return { data: { source } };
  });

  app.delete("/api/crawl/sources/:id", async (request, reply) => {
    const { id } = request.params as any;
    deleteCrawlSource(ctx, id);
    return reply.code(204).send();
  });

  app.post("/api/crawl/sources/reset", async (request) => {
    const body = (request.body ?? {}) as any;
    resetSourceStats(ctx, body.id || undefined);
    return { data: { ok: true } };
  });

  app.post("/api/crawl/sources/clear-cache", async (request) => {
    const body = (request.body ?? {}) as any;
    const deleted = clearCrawlUrlCache(ctx, body.id || undefined);
    return { data: { deleted } };
  });

  app.get("/api/crawl/runs", async (request) => {
    const q = request.query as any;
    return { data: { runs: listCrawlRuns(ctx, q.limit ? Number(q.limit) : 20) } };
  });

  // 抓取（SSE 进度；也支持 {sync:true} 同步返回）
  app.post("/api/crawl/run", async (request, reply) => {
    const body = (request.body ?? {}) as any;
    const input = {
      sourceIds: Array.isArray(body.sourceIds) ? body.sourceIds.map(String) : undefined,
      onlyEnabled: body.onlyEnabled !== false,
      overrideMaxItems: body.maxItems ? Number(body.maxItems) : undefined,
      overrideMaxPages: body.maxPages ? Number(body.maxPages) : undefined,
      force: body.force === true,
    };
    if (body.sync === true) {
      const run = await runCrawl(ctx, input, () => {});
      return { data: { run } };
    }
    const emitter = startSse(request, reply);
    try {
      await runCrawl(ctx, input, (ev) => {
        if (!emitter.closed()) emitter.send(ev.type, ev);
      });
    } catch (e) {
      const err = isAppError(e) ? e : new AppError("INTERNAL", e instanceof Error ? e.message : String(e));
      if (!emitter.closed()) emitter.send("error", { error: { code: err.code, message: err.message, retryable: err.retryable } });
    } finally {
      emitter.close();
    }
  });

  app.post("/api/crawl/cancel/:runId", async (request) => {
    const { runId } = request.params as any;
    return { data: { cancelled: cancelCrawl(runId) } };
  });

  // ======================= Skill 制作 =======================
  app.post("/api/skills/preview", async (request) => {
    const body = (request.body ?? {}) as any;
    return { data: previewSkillItems(ctx, { name: "preview", itemIds: body.itemIds, filters: body.filters }) };
  });

  app.get("/api/skills", async () => {
    const list = listSkillPackages(ctx).map((s) => {
      const files = listSkillFiles(s);
      return { ...s, files, hasFiles: files.length > 0 };
    });
    return { data: { skills: list } };
  });

  app.post("/api/skills", async (request, reply) => {
    const body = (request.body ?? {}) as any;
    const r = createSkillPackage(ctx, {
      name: body.name,
      description: body.description,
      version: body.version,
      category: body.category,
      tags: body.tags,
      itemIds: body.itemIds,
      filters: body.filters,
    });
    return ok(reply, { skill: { ...r.skill, files: listSkillFiles(r.skill) }, persistedFiles: r.persistedFiles }, 201);
  });

  app.get("/api/skills/:id", async (request) => {
    const { id } = request.params as any;
    const skill = getSkillPackage(ctx, id);
    return { data: { skill: { ...skill, files: listSkillFiles(skill) } } };
  });

  app.delete("/api/skills/:id", async (request, reply) => {
    const { id } = request.params as any;
    deleteSkillPackage(ctx, id);
    return reply.code(204).send();
  });

  app.post("/api/skills/:id/rebuild", async (request) => {
    const { id } = request.params as any;
    const skill = rebuildSkillFiles(ctx, id);
    return { data: { skill: { ...skill, files: listSkillFiles(skill) } } };
  });

  app.get("/api/skills/:id/download", async (request, reply) => {
    const { id } = request.params as any;
    const zip = getSkillZip(ctx, id);
    reply.header("Content-Type", "application/zip");
    reply.header("Content-Disposition", `attachment; filename="${zip.filename}"; filename*=UTF-8''${encodeURIComponent(zip.filename)}`);
    return reply.send(zip.data);
  });

  app.get("/api/skills/:id/file", async (request) => {
    const { id } = request.params as any;
    const q = request.query as any;
    const skill = getSkillPackage(ctx, id);
    const filePath = String(q.path ?? "SKILL.md");
    const content = readSkillFile(skill, filePath);
    return { data: { path: filePath, content } };
  });
}

export function registerBackupApi(app: FastifyInstance, ctx: AppContext) {
  // ======================= 备份 / 恢复 / 诊断 =======================
  app.get("/api/backup/export", async (request, reply) => {
    const q = request.query as any;
    const payload = exportBackup(ctx, { includeSessions: q.sessions !== "0", includeLibrary: q.library !== "0" });
    const filename = `promptcraft-backup-${nowIso().slice(0, 10)}.json`;
    if (q.download === "1") {
      reply.header("Content-Type", "application/json; charset=utf-8");
      reply.header("Content-Disposition", `attachment; filename="${filename}"`);
      return reply.send(JSON.stringify(payload, null, 2));
    }
    return {
      data: {
        ...payload,
        stats: { sessions: payload.sessions.length, library: payload.library.length, crawlSources: payload.crawlSources.length },
      },
    };
  });

  app.post("/api/backup/restore", { bodyLimit: 32 * 1024 * 1024 }, async (request) => {
    const body = (request.body ?? {}) as any;
    const payload = body.backup ?? body;
    const res = await restoreBackup(ctx, payload, { importSessionsAsLibrary: !!body.importSessionsAsLibrary });
    return { data: res };
  });

  app.get("/api/diagnostics", async () => {
    return { data: buildDiagnostics(ctx) };
  });

  app.post("/api/diagnostics/snapshot", async () => {
    const snap = createDbSnapshot(ctx);
    return { data: { snapshot: snap, snapshots: listDbSnapshots(ctx) } };
  });

  app.get("/api/diagnostics/snapshots", async () => {
    return { data: { snapshots: listDbSnapshots(ctx) } };
  });

  app.get("/api/diagnostics/logs", async (request) => {
    const q = request.query as any;
    const { readRecentLogs } = await import("./logger");
    const r = readRecentLogs(ctx.config.logsDir, Math.min(2000, Math.max(50, Number(q.lines) || 300)), 1024 * 1024);
    return { data: r };
  });
}
