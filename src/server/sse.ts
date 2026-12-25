/** SSE 帧输出（基于原生 HTTP 响应） */
import type { FastifyReply, FastifyRequest } from "fastify";
import type { SseEmitter } from "./services/generationService";

export function startSse(request: FastifyRequest, reply: FastifyReply): SseEmitter & { close(): void } {
  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  // 立即刷新头部与一个注释帧，避免代理缓冲
  res.write(": connected\n\n");
  let closed = false;
  const closeCbs: Array<() => void> = [];
  const markClosed = () => {
    if (closed) return;
    closed = true;
    for (const cb of closeCbs) {
      try {
        cb();
      } catch {
        /* ignore */
      }
    }
  };
  // 客户端断开（浏览器 abort / 关闭标签页）→ 触发回调保存部分内容。
  // 注意：Node 16+ 中 request 的 'close' 表示请求体接收完毕而非连接关闭，不能用于检测断开；
  // 应监听响应流的 'close'（未正常结束即视为客户端主动断开）以及 socket 关闭。
  request.raw.on("aborted", markClosed);
  res.on("close", () => {
    if (!res.writableFinished) markClosed();
  });
  const socket = request.raw.socket;
  if (socket) {
    socket.on("close", () => {
      if (!res.writableFinished) markClosed();
    });
  }
  const heartbeat = setInterval(() => {
    if (closed) return;
    try {
      res.write(": ping\n\n");
    } catch {
      markClosed();
    }
  }, 15000);
  if (typeof heartbeat.unref === "function") heartbeat.unref();

  return {
    send(event: string, data: unknown) {
      if (closed || res.writableEnded || res.destroyed) return;
      try {
        const payload = typeof data === "string" ? data : JSON.stringify(data);
        res.write(`event: ${event}\ndata: ${payload}\n\n`);
      } catch {
        markClosed();
      }
    },
    closed: () => closed,
    onClose(cb: () => void) {
      if (closed) {
        try {
          cb();
        } catch {
          /* ignore */
        }
      } else {
        closeCbs.push(cb);
      }
    },
    close() {
      clearInterval(heartbeat);
      markClosed();
      try {
        if (!res.writableEnded) res.end();
      } catch {
        /* ignore */
      }
    },
  };
}
