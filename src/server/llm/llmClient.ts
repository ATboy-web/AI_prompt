/** LLMClient：统一入口、重试/超时/错误归一、用量记账、模型列表、测试连接（§5.8） */
import {
  LlmError,
  type CompleteRequest,
  type CompleteResult,
  type ListModelsResult,
  type LlmConfigInternal,
  type StreamChunk,
  type StreamRequest,
  type TestResult,
} from "./types";
import { openaiComplete, openaiListModels, openaiStream } from "./openaiAdapter";
import { anthropicComplete, anthropicListModels, anthropicStream } from "./anthropicAdapter";
import { mockComplete, mockListModels, mockStream } from "./mockAdapter";

export interface LlmClientOptions {
  mockLlm?: boolean;
  analyzeTimeoutMs?: number;
  generateFirstTokenTimeoutMs?: number;
  generateTotalTimeoutMs?: number;
  reviseTimeoutMs?: number;
  testConnectionTimeoutMs?: number;
  runFirstTokenTimeoutMs?: number;
  runTotalTimeoutMs?: number;
  searchPlanTimeoutMs?: number;
}

export interface StreamOptions extends StreamRequest {
  /** 首字超时时间（ms） */
  firstTokenTimeoutMs?: number;
  totalTimeoutMs?: number;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new LlmError("ABORTED", "aborted", { abortedByUser: true }));
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new LlmError("ABORTED", "aborted", { abortedByUser: true }));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export class LLMClient {
  opts: LlmClientOptions;
  constructor(opts: LlmClientOptions = {}) {
    this.opts = opts;
  }

  private isMock(cfg: LlmConfigInternal): boolean {
    return !!this.opts.mockLlm || cfg.providerType === "mock";
  }

  private timeoutFor(kind: "analyze" | "generate" | "revise" | "searchPlan" | "test", custom?: number): number {
    if (custom) return custom;
    switch (kind) {
      case "analyze":
        return this.opts.analyzeTimeoutMs ?? 60000;
      case "generate":
        return this.opts.generateTotalTimeoutMs ?? 180000;
      case "revise":
        return this.opts.reviseTimeoutMs ?? 90000;
      case "searchPlan":
        return this.opts.searchPlanTimeoutMs ?? 15000;
      case "test":
        return this.opts.testConnectionTimeoutMs ?? 10000;
    }
  }

  /** 非流式调用：网络/429/5xx/超时 指数退避重试 2 次（500ms、1500ms），4xx 不重试 */
  async complete(
    cfg: LlmConfigInternal,
    req: CompleteRequest,
    kind: "analyze" | "generate" | "revise" | "searchPlan" | "test" = "revise",
  ): Promise<CompleteResult> {
    const timeoutMs = req.timeoutMs ?? this.timeoutFor(kind, req.timeoutMs);
    const maxRetry = req.retry === false ? 0 : 2;
    const backoffs = [500, 1500];
    let lastErr: unknown;
    for (let attempt = 0; attempt <= maxRetry; attempt++) {
      try {
        if (this.isMock(cfg)) return await mockComplete(cfg, req);
        if (cfg.providerType === "anthropic") return await anthropicComplete(cfg, req, timeoutMs);
        return await openaiComplete(cfg, req, timeoutMs);
      } catch (e) {
        lastErr = e;
        if (e instanceof LlmError) {
          if (e.abortedByUser) throw e;
          if (!e.retryable) throw e;
        }
        if (attempt >= maxRetry) break;
        await sleep(backoffs[attempt] ?? 1500, req.signal);
      }
    }
    throw lastErr;
  }

  /**
   * 流式调用（async generator）。首字超时 15s / 总超时由调用方控制。
   * 建连前失败（尚未输出任何内容）由调用方决定是否重试一次；这里只做错误归一。
   */
  async *stream(cfg: LlmConfigInternal, req: StreamRequest): AsyncGenerator<StreamChunk> {
    if (this.isMock(cfg)) {
      if (req.firstTokenTimeoutMs || req.totalTimeoutMs) {
        const ac = new AbortController();
        const onAbort = () => ac.abort();
        req.signal?.addEventListener("abort", onAbort);
        let timer: ReturnType<typeof setTimeout> | null = null;
        const arm = () => {
          if (req.firstTokenTimeoutMs) {
            timer = setTimeout(() => ac.abort(), req.firstTokenTimeoutMs);
          }
        };
        arm();
        const linked: StreamRequest = { ...req, signal: ac.signal };
        let gotFirst = false;
        try {
          for await (const ch of mockStream(cfg, linked)) {
            if (ch.type === "text" && !gotFirst) {
              gotFirst = true;
              if (timer) clearTimeout(timer);
            }
            yield ch;
          }
        } catch (e) {
          if (ac.signal.aborted && !req.signal?.aborted) throw new LlmError("LLM_TIMEOUT");
          if (req.signal?.aborted) throw new LlmError("ABORTED", "aborted", { abortedByUser: true });
          throw e;
        } finally {
          if (timer) clearTimeout(timer);
          req.signal?.removeEventListener("abort", onAbort);
        }
        return;
      }
      yield* mockStream(cfg, req);
      return;
    }
    if (cfg.providerType === "anthropic") yield* anthropicStream(cfg, req);
    else yield* openaiStream(cfg, req);
  }

  /** 带重试的非流式 JSON 调用（分析/修改）：失败重试 1 次（修改），分析由业务层决定 */
  async completeJson<T = any>(
    cfg: LlmConfigInternal,
    req: CompleteRequest,
    kind: "analyze" | "revise" | "searchPlan",
    opts: { retryOnBadOutput?: boolean } = {},
  ): Promise<{
    json: T;
    raw: string;
    promptTokens: number | null;
    completionTokens: number | null;
    usageEstimated: boolean;
    latencyMs: number;
  }> {
    let lastError: unknown;
    const attempts = opts.retryOnBadOutput ? 2 : 1;
    for (let i = 0; i < attempts; i++) {
      try {
        const res = await this.complete(cfg, { ...req, json: true }, kind);
        const { extractJson } = await import("./types");
        const json = extractJson(res.text) as T;
        return {
          json,
          raw: res.text,
          promptTokens: res.promptTokens,
          completionTokens: res.completionTokens,
          usageEstimated: res.usageEstimated,
          latencyMs: res.latencyMs,
        };
      } catch (e) {
        lastError = e;
        if (e instanceof LlmError && (e.abortedByUser || e.code !== "LLM_BAD_OUTPUT")) {
          // JSON 解析失败不是 LlmError；真正的 HTTP 错误直接抛出
          throw e;
        }
        // JSON 解析失败 → 视作 LLM_BAD_OUTPUT 重试
        if (i < attempts - 1) continue;
      }
    }
    if (lastError instanceof LlmError) throw lastError;
    throw new LlmError("LLM_BAD_OUTPUT", lastError instanceof Error ? lastError.message : "bad output");
  }

  async listModels(cfg: LlmConfigInternal, timeoutMs = 10000): Promise<ListModelsResult> {
    if (this.isMock(cfg)) return mockListModels();
    if (cfg.providerType === "anthropic") return anthropicListModels(cfg, timeoutMs);
    return openaiListModels(cfg, timeoutMs);
  }

  /** 测试连接：1 token 请求 + 可选流式探测（失败不阻断，§5.8） */
  async testConnection(cfg: LlmConfigInternal): Promise<TestResult> {
    const timeoutMs = this.timeoutFor("test");
    const started = Date.now();
    try {
      const res = await this.complete(
        cfg,
        {
          messages: [{ role: "user", content: "ping" }],
          maxTokens: 1,
          temperature: 0,
          retry: false,
          timeoutMs,
        },
        "test",
      );
      const latencyMs = Date.now() - started;
      if (res.finishReason === "content_filter") {
        return { ok: false, latencyMs, model: cfg.model, message: "内容被安全策略拦截", errorCode: "CONTENT_BLOCKED" };
      }
      // 探测流式支持（超时 5s，失败不阻断）
      let streamSupported: boolean | null = null;
      try {
        const probe = await this.probeStream(cfg);
        streamSupported = probe;
      } catch {
        streamSupported = false;
      }
      return { ok: true, latencyMs: Math.min(latencyMs, Date.now() - started), model: cfg.model, message: "连接成功", streamSupported };
    } catch (e) {
      const latencyMs = Date.now() - started;
      if (e instanceof LlmError) {
        return { ok: false, latencyMs, model: cfg.model, message: testMessageFor(e.code), errorCode: e.code, httpStatus: e.httpStatus };
      }
      return {
        ok: false,
        latencyMs,
        model: cfg.model,
        message: "连接失败：" + (e instanceof Error ? e.message : String(e)),
        errorCode: "LLM_NETWORK_ERROR",
      };
    }
  }

  private async probeStream(cfg: LlmConfigInternal): Promise<boolean> {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 5000);
    try {
      for await (const ch of this.stream(cfg, {
        messages: [{ role: "user", content: "ping" }],
        maxTokens: 1,
        temperature: 0,
        signal: ac.signal,
        totalTimeoutMs: 5000,
      })) {
        if (ch.type === "text" || ch.type === "done") {
          clearTimeout(timer);
          ac.abort();
          return true;
        }
      }
      return true;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }
}

export function testMessageFor(code: string): string {
  switch (code) {
    case "LLM_AUTH_FAILED":
      return "API Key 无效或已过期";
    case "LLM_FORBIDDEN":
      return "无权访问该模型";
    case "LLM_MODEL_NOT_FOUND":
      return "Base URL 或模型名称不正确";
    case "LLM_TIMEOUT":
      return "连接超时（10 秒）";
    case "LLM_RATE_LIMITED":
      return "请求太频繁，请稍后再试";
    case "LLM_UPSTREAM_ERROR":
      return "模型服务暂时不可用，请稍后重试";
    case "LLM_NETWORK_ERROR":
      return "无法连接到服务，请检查 Base URL 与网络";
    case "LLM_BAD_OUTPUT":
      return "服务返回异常，请检查 Base URL 与模型名称";
    default:
      return "连接失败";
  }
}
