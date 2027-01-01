/** 服务启动、静态资源托管、优雅退出（Electron 主进程与测试共用） */
import fs from "node:fs";
import path from "node:path";
import FastifyStatic from "@fastify/static";
import { buildApp } from "./app";
import { loadConfig, type AppConfig, type AppContext } from "./context";
import { Db, recoverOnStartup, nowIso } from "./storage/db";
import { SecretStore } from "./storage/secretStore";
import { TemplateStore } from "./llm/templates";
import { LLMClient } from "./llm/llmClient";
import { createLogger } from "./logger";
import { setExternalApiEnabled, isExternalApiEnabled } from "./services/externalApiService";
import { ensureBuiltinLibrarySeeded } from "./services/libraryService";

export interface StartServerOptions {
  host?: string;
  port: number;
  dataDir: string;
  publicDir: string;
  templatesDir: string;
  logLevel?: string;
  mockLlm?: boolean;
  mockSearch?: boolean;
  searchEnabledByDefault?: boolean;
  externalApiDefaultEnabled?: boolean;
  disableRecovery?: boolean;
  /** 首次启动自动装载内置离线提示词库（桌面主进程/开发服务传 true；测试默认 false） */
  autoSeedLibrary?: boolean;
}

export interface RunningServer {
  url: string;
  port: number;
  ctx: AppContext;
  close: () => Promise<void>;
}

export function createContext(opts: StartServerOptions): AppContext {
  const config: AppConfig = loadConfig({
    host: opts.host,
    port: opts.port,
    dataDir: opts.dataDir,
    publicDir: opts.publicDir,
    templatesDir: opts.templatesDir,
    logLevel: opts.logLevel,
    mockLlm: opts.mockLlm,
    mockSearch: opts.mockSearch,
    searchEnabledByDefault: opts.searchEnabledByDefault,
    externalApiDefaultEnabled: opts.externalApiDefaultEnabled,
  });
  fs.mkdirSync(config.dataDir, { recursive: true });
  const dbFile = path.join(config.dataDir, "app.db");
  const db = new Db(dbFile);
  const secrets = new SecretStore(config.dataDir);
  const templates = new TemplateStore(config.templatesDir);
  const log = createLogger(config.logsDir, config.logLevel);
  const llm = new LLMClient({
    mockLlm: config.mockLlm,
    analyzeTimeoutMs: config.analyzeTimeoutMs,
    generateFirstTokenTimeoutMs: config.generateFirstTokenTimeoutMs,
    generateTotalTimeoutMs: config.generateTotalTimeoutMs,
    reviseTimeoutMs: config.reviseTimeoutMs,
    testConnectionTimeoutMs: config.testConnectionTimeoutMs,
    runFirstTokenTimeoutMs: config.runFirstTokenTimeoutMs,
    runTotalTimeoutMs: config.runTotalTimeoutMs,
    searchPlanTimeoutMs: config.searchPlanTimeoutMs,
  });
  const ctx: AppContext = { config, db, secrets, templates, llm, activeAborts: new Set(), log };
  if (!opts.disableRecovery) {
    const rec = recoverOnStartup(db);
    if (rec.recoveredSessions || rec.recoveredRuns || rec.recoveredSearches) {
      log("warn", `启动恢复：会话 ${rec.recoveredSessions}，试跑 ${rec.recoveredRuns}，搜索 ${rec.recoveredSearches}`);
    }
  }
  log("info", `PromptCraft 服务初始化完成 dataDir=${config.dataDir} mockLlm=${config.mockLlm} mockSearch=${config.mockSearch}`);
  // 首次启动自动装载内置离线词库（仅空库且只做一次；异步不阻塞启动）
  if (opts.autoSeedLibrary) {
    void ensureBuiltinLibrarySeeded(ctx).then((n) => {
      if (n > 0) log("info", `首次启动已自动装载内置提示词库：${n} 条`);
    });
  }
  return ctx;
}

export async function startServer(opts: StartServerOptions): Promise<RunningServer> {
  const ctx = createContext(opts);
  const indexFile = opts.publicDir ? path.join(opts.publicDir, "index.html") : "";
  const hasStatic = !!opts.publicDir && fs.existsSync(indexFile);
  let cachedIndex: string | null = null;
  // 每次读取（允许开发构建后刷新）；文件不存在返回 null
  const spaHtml = () => {
    if (!hasStatic) return null;
    try {
      cachedIndex = fs.readFileSync(indexFile, "utf8");
    } catch {
      /* keep previous */
    }
    return cachedIndex;
  };
  const app = buildApp(ctx, { serveStatic: hasStatic, spaHtml });

  // 静态资源（前端构建产物）
  if (hasStatic) {
    await app.register(FastifyStatic, {
      root: opts.publicDir,
      prefix: "/",
      wildcard: false,
      index: ["index.html"],
      setHeaders(res: any, filePath: string) {
        // @fastify/static v10 起 setHeaders 的第一个参数为 FastifyReply（不再是原始 Response）
        const cache = filePath.endsWith("index.html")
          ? "no-cache"
          : /\.(js|css|woff2?|png|svg|ico)$/.test(filePath)
            ? "public, max-age=31536000, immutable"
            : null;
        if (!cache) return;
        if (typeof res.header === "function") res.header("Cache-Control", cache);
        else if (typeof res.setHeader === "function") res.setHeader("Cache-Control", cache);
      },
    });
  }

  await app.listen({ host: opts.host || "127.0.0.1", port: opts.port });
  const addr = app.server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : opts.port;
  const url = `http://127.0.0.1:${actualPort}`;
  ctx.log("info", `PromptCraft 已启动：${url}`);

  // 每日清理任务
  const daily = setInterval(
    () => {
      try {
        ctx.db.cleanup();
      } catch {
        /* ignore */
      }
    },
    6 * 3600 * 1000,
  );
  if (typeof daily.unref === "function") daily.unref();

  // 优雅退出：中断进行中的流、回滚处理态会话
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    clearInterval(daily);
    for (const ac of ctx.activeAborts) {
      try {
        ac.abort();
      } catch {
        /* ignore */
      }
    }
    // 回滚可能仍在处理态的会话（写入数据库前被中断）
    try {
      const rows = ctx.db.all<any>(
        "SELECT id, status, prev_stable_status FROM sessions WHERE status IN ('analyzing','generating','revising')",
      );
      for (const s of rows) {
        const fallback = s.status === "analyzing" ? "draft" : s.status === "generating" ? "ready" : "reviewing";
        ctx.db.run(
          "UPDATE sessions SET status = ?, prev_stable_status = NULL, updated_at = ? WHERE id = ?",
          s.prev_stable_status || fallback,
          nowIso(),
          s.id,
        );
      }
      ctx.db.run(
        "UPDATE prompt_runs SET status='failed', error_code='INTERRUPTED', finished_at=? WHERE status IN ('queued','running')",
        nowIso(),
      );
      ctx.db.run("UPDATE search_runs SET status='failed', error_code='SEARCH_INTERRUPTED' WHERE status='running'");
    } catch {
      /* ignore */
    }
    try {
      await app.close();
    } catch {
      /* ignore */
    }
    await new Promise((r) => setTimeout(r, 50));
    ctx.db.close();
    ctx.log("info", "PromptCraft 服务已关闭");
  };

  return { url, port: actualPort, ctx, close };
}

export { setExternalApiEnabled, isExternalApiEnabled };
