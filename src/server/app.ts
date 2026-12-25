/** Fastify 应用工厂（测试与生产共用） */
import Fastify, { type FastifyInstance } from "fastify";
import { AppError, isAppError } from "../shared/errors";
import type { AppContext } from "./context";
import { registerApi, registerExternalApi, registerLibraryApi, registerBackupApi } from "./routes";
import { uuid } from "./storage/db";

export function buildApp(ctx: AppContext, opts: { serveStatic?: boolean; spaHtml?: () => string | null } = {}): FastifyInstance {
  const app = Fastify({
    logger: false,
    bodyLimit: 2 * 1024 * 1024,
    trustProxy: false,
  });

  // 请求 ID + 耗时日志（不记录请求体/响应体）
  app.addHook("onRequest", async (request, reply) => {
    (request as any).requestId = `req_${uuid().slice(0, 12)}`;
    (request as any).startedAt = Date.now();
    reply.header("X-Request-Id", (request as any).requestId);
  });

  // Host / Origin 防护（仅本机，S-04 / F17-08）
  app.addHook("onRequest", async (request, reply) => {
    const host = String(request.headers.host ?? "").toLowerCase();
    const allowedHosts = new Set([`127.0.0.1:${ctx.config.port}`, `localhost:${ctx.config.port}`, "127.0.0.1:5173", "localhost:5173"]);
    const isLocalHost = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host);
    // 仅本机监听；Host 允许本机任意端口（Electron 内嵌服务端口可能顺延）
    if (process.env.PC_ALLOW_ANY_HOST !== "1" && !isLocalHost) {
      return reply
        .code(403)
        .send({ error: { code: "FORBIDDEN", message: "仅允许本机访问", retryable: false, requestId: (request as any).requestId } });
    }
    const origin = request.headers.origin;
    if (origin) {
      const okOrigin = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(String(origin));
      if (!okOrigin) {
        return reply
          .code(403)
          .send({ error: { code: "FORBIDDEN", message: "不允许跨站请求", retryable: false, requestId: (request as any).requestId } });
      }
      reply.header("Access-Control-Allow-Origin", String(origin));
      reply.header("Vary", "Origin");
      reply.header("Access-Control-Allow-Headers", "Content-Type, Idempotency-Key, X-API-Key, Authorization");
      reply.header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    }
    void allowedHosts;
  });

  app.options("/*", async (_request, reply) => {
    return reply.code(204).send();
  });

  // 统一错误处理（§9.4）
  app.setErrorHandler((error: any, request, reply) => {
    const requestId = (request as any).requestId;
    if (error instanceof AppError || isAppError(error)) {
      const e = error as AppError;
      return reply
        .code(e.status)
        .send({ error: { code: e.code, message: e.message, details: e.details, retryable: e.retryable, requestId } });
    }
    // Fastify 校验/解析错误
    const status = Number(error?.statusCode) || 500;
    if (status === 400 || status === 413 || status === 415) {
      return reply
        .code(400)
        .send({ error: { code: "VALIDATION_FAILED", message: "请求格式不正确：" + (error?.message ?? ""), retryable: false, requestId } });
    }
    const code = status === 404 ? "NOT_FOUND" : "INTERNAL";
    const httpStatus = status === 404 ? 404 : 500;
    if (httpStatus === 500) ctx.log("error", `unhandled error ${request.method} ${request.url}: ${error?.message ?? error}`, { requestId });
    return reply
      .code(httpStatus)
      .send({ error: { code, message: code === "NOT_FOUND" ? "接口不存在" : "出现了一点问题，请重试", retryable: false, requestId } });
  });

  app.setNotFoundHandler((request, reply) => {
    const url = request.url || "";
    if (url.startsWith("/api/") || url.startsWith("/v1/")) {
      return reply.code(404).send({ error: { code: "NOT_FOUND", message: "接口不存在", retryable: false } });
    }
    const html = opts.spaHtml?.();
    if (html && (request.method === "GET" || request.method === "HEAD")) {
      reply.header("Cache-Control", "no-cache");
      return reply.type("text/html; charset=utf-8").send(html);
    }
    return reply.code(404).type("text/plain").send("Not Found");
  });

  app.addHook("onResponse", async (request, reply) => {
    const ms = Date.now() - ((request as any).startedAt ?? Date.now());
    const url = (request.url || "").split("?")[0];
    if (url !== "/api/health") {
      ctx.log("info", `${request.method} ${url} ${reply.statusCode} ${ms}ms`);
    }
  });

  registerApi(app, ctx);
  registerLibraryApi(app, ctx);
  registerBackupApi(app, ctx);
  registerExternalApi(app, ctx);
  return app;
}
