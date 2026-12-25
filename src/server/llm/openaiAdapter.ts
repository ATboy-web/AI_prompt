/** OpenAI 兼容适配器（DeepSeek / 通义千问 / Kimi / OpenAI / Ollama / 自定义网关） */
import {
  LlmConfigInternal,
  LlmError,
  LlmMessage,
  StreamRequest,
  type CompleteRequest,
  type CompleteResult,
  type FinishReason,
  type ListModelsResult,
  type StreamChunk,
  type ToolCall,
} from "./types";

function isLocalHost(host: string): boolean {
  const h = host.toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]";
}

export function resolveOpenAiUrls(baseUrl: string): { chat: string; models: string } {
  const trimmed = (baseUrl || "").trim().replace(/\/+$/, "");
  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    return { chat: trimmed + "/chat/completions", models: trimmed + "/models" };
  }
  const path = u.pathname.replace(/\/+$/, "");
  const host = u.hostname.toLowerCase();
  let chat: string;
  let models: string;
  if (path.endsWith("/chat/completions")) {
    chat = trimmed;
    models = trimmed.replace(/\/chat\/completions$/, "/models");
  } else if (path === "" || path === "/") {
    if (host.includes("deepseek")) {
      chat = trimmed + "/chat/completions";
      models = trimmed + "/models";
    } else if (isLocalHost(host) && u.port === "11434") {
      // Ollama 原生地址默认带 /v1
      chat = trimmed + "/v1/chat/completions";
      models = trimmed + "/v1/models";
    } else {
      chat = trimmed + "/v1/chat/completions";
      models = trimmed + "/v1/models";
    }
  } else if (path.endsWith("/v1")) {
    chat = trimmed + "/chat/completions";
    models = trimmed + "/models";
  } else {
    // 用户填写了自定义前缀路径（如 /compatible-mode/v1 已在上方处理；/api/paas/v4 等）：补 /chat/completions
    chat = trimmed + "/chat/completions";
    models = trimmed + "/models";
  }
  return { chat, models };
}

export function mapHttpStatusToCode(status: number, bodyText: string): { code: string; message?: string } {
  const body = (bodyText || "").toLowerCase();
  if (
    body.includes("content_filter") ||
    body.includes("content policy") ||
    body.includes("moderation") ||
    body.includes("safety") ||
    body.includes("data_inspection_failed") ||
    body.includes("inappropriate content")
  ) {
    return { code: "CONTENT_BLOCKED" };
  }
  if (status === 401) return { code: "LLM_AUTH_FAILED" };
  if (status === 403) return { code: "LLM_FORBIDDEN" };
  if (status === 404) return { code: "LLM_MODEL_NOT_FOUND" };
  if (status === 429) return { code: "LLM_RATE_LIMITED" };
  if (status === 408 || status === 504) return { code: "LLM_TIMEOUT" };
  if (status >= 500) return { code: "LLM_UPSTREAM_ERROR" };
  if (status === 400 || status === 422) {
    if (/tool|function.call|tools\b|function calling/.test(body)) return { code: "LLM_BAD_REQUEST_TOOL" };
    if (/context length|maximum context|too long|tokens? exceed|max_tokens/.test(body)) return { code: "LLM_BAD_REQUEST_LENGTH" };
    return { code: "LLM_BAD_OUTPUT" };
  }
  return { code: "LLM_UPSTREAM_ERROR" };
}

function buildHeaders(cfg: LlmConfigInternal, json = true): Record<string, string> {
  const headers: Record<string, string> = {};
  if (json) headers["Content-Type"] = "application/json";
  if (cfg.apiKey) headers["Authorization"] = `Bearer ${cfg.apiKey}`;
  const blocked = new Set(["cookie", "host", "content-length", "connection", "transfer-encoding"]);
  for (const [k, v] of Object.entries(cfg.extraHeaders || {})) {
    if (!k || blocked.has(k.toLowerCase())) continue;
    headers[k] = String(v);
  }
  return headers;
}

interface BodyBuildOptions {
  json?: boolean;
  stream?: boolean;
  includeThinkingParam?: boolean;
  includeResponseFormat?: boolean;
}

export function buildOpenAiBody(
  cfg: LlmConfigInternal,
  req: CompleteRequest | StreamRequest,
  opts: BodyBuildOptions,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: cfg.model,
    messages: req.messages.map((m) => toOpenAiMessage(m)),
    temperature: req.temperature ?? cfg.temperature ?? 0.7,
    max_tokens: req.maxTokens ?? cfg.maxTokens ?? 4096,
  };
  if (req.tools && req.tools.length > 0) {
    body.tools = req.tools.map((t) => ({
      type: "function",
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
    body.tool_choice = req.toolChoice ?? "auto";
  }
  if (opts.stream) {
    body.stream = true;
    body.stream_options = { include_usage: true };
  }
  if (opts.json && opts.includeResponseFormat !== false) {
    body.response_format = { type: "json_object" };
  }
  if (cfg.disableThinking && opts.includeThinkingParam !== false) {
    const host = safeHost(cfg.baseUrl);
    if (host.includes("dashscope") || host.includes("aliyuncs") || cfg.model.toLowerCase().startsWith("qwen")) {
      body.enable_thinking = false;
    } else if (host.includes("deepseek") && /reasoner|r1/i.test(cfg.model)) {
      body.thinking = { type: "disabled" };
    } else if (host.includes("moonshot") || host.includes("kimi") || /kimi|k2/i.test(cfg.model)) {
      body.thinking = { type: "disabled" };
    } else if (cfg.capabilities?.sendEnableThinking) {
      body.enable_thinking = false;
    }
  }
  return body;
}

function safeHost(baseUrl: string): string {
  try {
    return new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return "";
  }
}

export function toOpenAiMessage(m: LlmMessage): Record<string, unknown> {
  if (m.role === "tool") {
    return { role: "tool", tool_call_id: m.toolCallId ?? "", content: m.content };
  }
  if (m.role === "assistant" && m.toolCalls && m.toolCalls.length > 0) {
    return {
      role: "assistant",
      content: m.content || null,
      tool_calls: m.toolCalls.map((t) => ({ id: t.id, type: "function", function: { name: t.name, arguments: t.arguments } })),
    };
  }
  return { role: m.role, content: m.content };
}

function parseUsage(u: any): { promptTokens: number | null; completionTokens: number | null } {
  if (!u || typeof u !== "object") return { promptTokens: null, completionTokens: null };
  const p = u.prompt_tokens ?? u.input_tokens;
  const c = u.completion_tokens ?? u.output_tokens;
  return {
    promptTokens: typeof p === "number" ? p : null,
    completionTokens: typeof c === "number" ? c : null,
  };
}

function normalizeFinishReason(r: any): FinishReason {
  switch (r) {
    case "stop":
      return "stop";
    case "length":
      return "length";
    case "tool_calls":
    case "function_call":
      return "tool_calls";
    case "content_filter":
      return "content_filter";
    default:
      return r ? "stop" : "unknown";
  }
}

async function safeReadText(res: Response): Promise<string> {
  try {
    return await res.text();
  } catch {
    return "";
  }
}

function abortError(): LlmError {
  return new LlmError("LLM_TIMEOUT");
}

function userAbortError(): LlmError {
  return new LlmError("ABORTED", "aborted by user", { abortedByUser: true });
}

/** 非流式调用（带重试由上层 LLMClient 统一处理） */
export async function openaiComplete(cfg: LlmConfigInternal, req: CompleteRequest, timeoutMs: number): Promise<CompleteResult> {
  const { chat } = resolveOpenAiUrls(cfg.baseUrl);
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onUserAbort = () => controller.abort();
  req.signal?.addEventListener("abort", onUserAbort);
  let includeResponseFormat = true;
  let includeThinkingParam = true;
  let response: Response | null = null;
  let bodyText = "";
  let body: Record<string, unknown> = {};
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      body = buildOpenAiBody(cfg, req, { json: req.json, includeResponseFormat, includeThinkingParam });
      try {
        response = await fetch(chat, {
          method: "POST",
          headers: buildHeaders(cfg),
          body: JSON.stringify(body),
          signal: controller.signal,
        });
      } catch (e: any) {
        if (req.signal?.aborted) throw userAbortError();
        if (controller.signal.aborted) throw abortError();
        throw new LlmError("LLM_NETWORK_ERROR", e?.message);
      }
      if (response.ok) break;
      bodyText = await safeReadText(response);
      const mapped = mapHttpStatusToCode(response.status, bodyText);
      // 兼容性回退：不支持 response_format / 思考参数时去掉重试一次
      if (response.status === 400 && includeResponseFormat && /response_format|json_object|json mode/i.test(bodyText)) {
        includeResponseFormat = false;
        continue;
      }
      if (
        response.status === 400 &&
        includeThinkingParam &&
        /thinking|enable_thinking|extra.*field|unknown|unrecognized|invalid.*param/i.test(bodyText)
      ) {
        includeThinkingParam = false;
        continue;
      }
      throw new LlmError(mapped.code, `HTTP ${response.status}: ${bodyText.slice(0, 300)}`, {
        httpStatus: response.status,
        toolUnsupported: mapped.code === "LLM_BAD_REQUEST_TOOL",
      });
    }
    if (!response || !response.ok) {
      const mapped = mapHttpStatusToCode(response?.status ?? 500, bodyText);
      throw new LlmError(mapped.code, `HTTP ${response?.status}: ${bodyText.slice(0, 300)}`, { httpStatus: response?.status });
    }
    const contentType = response.headers.get("content-type") || "";
    if (contentType.includes("text/event-stream")) {
      // 上游忽略 stream:false 返回 SSE：整体读取并拼接
      const raw = await safeReadText(response);
      const collected = consumeSseText(raw);
      return {
        text: collected.text,
        toolCalls: collected.toolCalls,
        promptTokens: collected.promptTokens,
        completionTokens: collected.completionTokens,
        usageEstimated: false,
        latencyMs: Date.now() - started,
        finishReason: collected.finishReason,
        streamFallback: true,
      };
    }
    const json = (await response.json()) as any;
    const choice = json?.choices?.[0];
    const msg = choice?.message ?? {};
    const text =
      typeof msg.content === "string" ? msg.content : Array.isArray(msg.content) ? msg.content.map((c: any) => c?.text ?? "").join("") : "";
    const toolCalls: ToolCall[] = [];
    if (Array.isArray(msg.tool_calls)) {
      for (const tc of msg.tool_calls) {
        toolCalls.push({
          id: String(tc.id ?? `call_${toolCalls.length}`),
          name: String(tc.function?.name ?? ""),
          arguments: typeof tc.function?.arguments === "string" ? tc.function.arguments : JSON.stringify(tc.function?.arguments ?? {}),
        });
      }
    }
    const usage = parseUsage(json?.usage);
    return {
      text,
      toolCalls,
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      usageEstimated: false,
      latencyMs: Date.now() - started,
      finishReason: normalizeFinishReason(choice?.finish_reason),
    };
  } finally {
    clearTimeout(timer);
    req.signal?.removeEventListener("abort", onUserAbort);
  }
}

/** 解析整段 SSE 文本（非流式回退/测试用） */
export function consumeSseText(raw: string): {
  text: string;
  toolCalls: ToolCall[];
  promptTokens: number | null;
  completionTokens: number | null;
  finishReason: FinishReason;
} {
  let text = "";
  let promptTokens: number | null = null;
  let completionTokens: number | null = null;
  let finishReason: FinishReason = "unknown";
  const toolAcc = new Map<number, { id: string; name: string; args: string }>();
  for (const block of raw.split(/\r?\n\r?\n/)) {
    for (const line of block.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const data = trimmed.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      try {
        const j = JSON.parse(data);
        if (j.usage) {
          const u = parseUsage(j.usage);
          if (u.promptTokens !== null) promptTokens = u.promptTokens;
          if (u.completionTokens !== null) completionTokens = u.completionTokens;
        }
        const choice = j.choices?.[0];
        if (!choice) continue;
        const delta = choice.delta ?? choice.message ?? {};
        if (typeof delta.content === "string" && delta.content) text += delta.content;
        if (Array.isArray(delta.tool_calls)) {
          for (const tc of delta.tool_calls) {
            const idx = Number(tc.index ?? 0);
            const acc = toolAcc.get(idx) ?? { id: tc.id ?? `call_${idx}`, name: "", args: "" };
            if (tc.id) acc.id = tc.id;
            if (tc.function?.name) acc.name += tc.function.name;
            if (tc.function?.arguments) acc.args += tc.function.arguments;
            toolAcc.set(idx, acc);
          }
        }
        if (choice.finish_reason) finishReason = normalizeFinishReason(choice.finish_reason);
      } catch {
        /* ignore malformed frame */
      }
    }
  }
  const toolCalls: ToolCall[] = [...toolAcc.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, v]) => ({ id: v.id, name: v.name, arguments: v.args }));
  if (toolCalls.length > 0 && finishReason === "unknown") finishReason = "tool_calls";
  return { text, toolCalls, promptTokens, completionTokens, finishReason };
}

/** 流式调用：yield StreamChunk 序列（text / tool_call / usage / done） */
export async function* openaiStream(cfg: LlmConfigInternal, req: StreamRequest): AsyncGenerator<StreamChunk> {
  const { chat } = resolveOpenAiUrls(cfg.baseUrl);
  const controller = new AbortController();
  let abortedByUser = false;
  let firstTokenTimer: ReturnType<typeof setTimeout> | null = null;
  let totalTimer: ReturnType<typeof setTimeout> | null = null;
  let timedOut: "first" | "total" | null = null;
  const onUserAbort = () => {
    abortedByUser = true;
    controller.abort();
  };
  if (req.signal) {
    if (req.signal.aborted) throw userAbortError();
    req.signal.addEventListener("abort", onUserAbort);
  }
  if (req.firstTokenTimeoutMs) {
    firstTokenTimer = setTimeout(() => {
      timedOut = "first";
      controller.abort();
    }, req.firstTokenTimeoutMs);
  }
  if (req.totalTimeoutMs) {
    totalTimer = setTimeout(() => {
      timedOut = "total";
      controller.abort();
    }, req.totalTimeoutMs);
  }
  const cleanup = () => {
    if (firstTokenTimer) clearTimeout(firstTokenTimer);
    if (totalTimer) clearTimeout(totalTimer);
    req.signal?.removeEventListener("abort", onUserAbort);
  };

  let includeResponseFormat = true;
  let includeThinkingParam = true;
  let response: Response | null = null;
  try {
    // 建连阶段：400 参数兼容回退（不消耗流式重试次数）
    for (let attempt = 0; attempt < 3; attempt++) {
      const body = buildOpenAiBody(cfg, req, { json: req.json, stream: true, includeResponseFormat, includeThinkingParam });
      try {
        response = await fetch(chat, {
          method: "POST",
          headers: { ...buildHeaders(cfg), Accept: "text/event-stream" },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
      } catch (e: any) {
        if (abortedByUser) throw userAbortError();
        if (timedOut) throw abortError();
        throw new LlmError("LLM_NETWORK_ERROR", e?.message);
      }
      if (response.ok) break;
      const errText = await safeReadText(response);
      const mapped = mapHttpStatusToCode(response.status, errText);
      if (response.status === 400 && includeResponseFormat && /response_format|json_object|json mode/i.test(errText)) {
        includeResponseFormat = false;
        continue;
      }
      if (
        response.status === 400 &&
        includeThinkingParam &&
        /thinking|enable_thinking|unknown|unrecognized|invalid.*param/i.test(errText)
      ) {
        includeThinkingParam = false;
        continue;
      }
      throw new LlmError(mapped.code, `HTTP ${response.status}: ${errText.slice(0, 300)}`, {
        httpStatus: response.status,
        toolUnsupported: mapped.code === "LLM_BAD_REQUEST_TOOL",
      });
    }
    if (!response || !response.ok) {
      throw new LlmError("LLM_UPSTREAM_ERROR", `HTTP ${response?.status}`);
    }
    const contentType = response.headers.get("content-type") || "";
    if (!contentType.includes("text/event-stream") || !response.body) {
      // 非流式响应退化为整体读取，作为单个 delta 返回（§5.5）
      const json = (await response.json()) as any;
      const choice = json?.choices?.[0];
      const msg = choice?.message ?? {};
      const text = typeof msg.content === "string" ? msg.content : "";
      if (firstTokenTimer) clearTimeout(firstTokenTimer);
      if (text) yield { type: "text", text };
      const toolCalls: ToolCall[] = [];
      if (Array.isArray(msg.tool_calls)) {
        for (const tc of msg.tool_calls) {
          toolCalls.push({
            id: String(tc.id ?? `call_${toolCalls.length}`),
            name: String(tc.function?.name ?? ""),
            arguments: typeof tc.function?.arguments === "string" ? tc.function.arguments : JSON.stringify(tc.function?.arguments ?? {}),
          });
        }
      }
      for (const tc of toolCalls) {
        yield { type: "tool_call", id: tc.id, name: tc.name, arguments: tc.arguments };
      }
      const u = parseUsage(json?.usage);
      if (u.promptTokens !== null || u.completionTokens !== null) {
        yield { type: "usage", promptTokens: u.promptTokens ?? undefined, completionTokens: u.completionTokens ?? undefined };
      }
      yield { type: "done", finishReason: toolCalls.length ? "tool_calls" : normalizeFinishReason(choice?.finish_reason) };
      return;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    let gotFirst = false;
    let finishReason: FinishReason = "unknown";
    let promptTokens: number | undefined;
    let completionTokens: number | undefined;
    const toolAcc = new Map<number, { id: string; name: string; args: string }>();

    const handleData = (data: string): boolean => {
      if (!data) return false;
      if (data === "[DONE]") return true;
      let j: any;
      try {
        j = JSON.parse(data);
      } catch {
        return false;
      }
      if (j?.usage) {
        const u = parseUsage(j.usage);
        if (u.promptTokens !== null) promptTokens = u.promptTokens;
        if (u.completionTokens !== null) completionTokens = u.completionTokens;
      }
      const choice = j?.choices?.[0];
      if (!choice) return false;
      const delta = choice.delta ?? {};
      // 忽略 reasoning_content / thinking 字段（§5.4）
      if (typeof delta.content === "string" && delta.content) {
        if (!gotFirst) {
          gotFirst = true;
          if (firstTokenTimer) clearTimeout(firstTokenTimer);
        }
        pendingText.push(j);
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const idx = Number(tc.index ?? 0);
          const acc = toolAcc.get(idx) ?? { id: tc.id ?? `call_${idx}`, name: "", args: "" };
          if (tc.id) acc.id = tc.id;
          if (tc.function?.name) acc.name += tc.function.name;
          if (tc.function?.arguments) acc.args += tc.function.arguments;
          toolAcc.set(idx, acc);
        }
      }
      if (choice.finish_reason) finishReason = normalizeFinishReason(choice.finish_reason);
      return false;
    };
    // 一次性收集文本再批量 yield（在流循环外处理）
    const pendingText: any[] = [];
    // 重新实现流循环（避免闭包中 yield）
    let done = false;
    while (!done) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (e: any) {
        if (abortedByUser) throw userAbortError();
        if (timedOut) throw abortError();
        throw new LlmError("LLM_NETWORK_ERROR", e?.message);
      }
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      let idx: number;
      // SSE 以空行分帧；同时兼容 \n\n 与 \r\n\r\n
      while ((idx = findFrameEnd(buffer)) !== -1) {
        const rawFrame = buffer.slice(0, idx);
        buffer = buffer.slice(idx + frameSepLen(buffer, idx));
        const dataLines: string[] = [];
        for (const line of rawFrame.split(/\r?\n/)) {
          const t = line.trim();
          if (t.startsWith("data:")) dataLines.push(t.slice(5).trim());
        }
        if (dataLines.length === 0) continue;
        const data = dataLines.join("\n");
        if (data === "[DONE]") {
          done = true;
          break;
        }
        let j: any;
        try {
          j = JSON.parse(data);
        } catch {
          continue;
        }
        if (j?.usage) {
          const u = parseUsage(j.usage);
          if (u.promptTokens !== null) promptTokens = u.promptTokens;
          if (u.completionTokens !== null) completionTokens = u.completionTokens;
        }
        const choice = j?.choices?.[0];
        if (!choice) continue;
        const delta = choice.delta ?? {};
        if (typeof delta.content === "string" && delta.content) {
          if (!gotFirst) {
            gotFirst = true;
            if (firstTokenTimer) clearTimeout(firstTokenTimer);
          }
          yield { type: "text", text: delta.content };
        }
        if (Array.isArray(delta.tool_calls)) {
          for (const tc of delta.tool_calls) {
            const ti = Number(tc.index ?? 0);
            const acc = toolAcc.get(ti) ?? { id: tc.id ?? `call_${ti}`, name: "", args: "" };
            if (tc.id) acc.id = tc.id;
            if (tc.function?.name) acc.name += tc.function.name;
            if (tc.function?.arguments) acc.args += tc.function.arguments;
            toolAcc.set(ti, acc);
          }
        }
        if (choice.finish_reason) finishReason = normalizeFinishReason(choice.finish_reason);
      }
      if (done) break;
    }
    // 处理剩余 buffer（无结尾空行）
    buffer += decoder.decode();
    if (buffer.trim()) {
      for (const line of buffer.split(/\r?\n/)) {
        const t = line.trim();
        if (!t.startsWith("data:")) continue;
        const data = t.slice(5).trim();
        if (!data || data === "[DONE]") continue;
        try {
          const j = JSON.parse(data);
          if (j?.usage) {
            const u = parseUsage(j.usage);
            if (u.promptTokens !== null) promptTokens = u.promptTokens;
            if (u.completionTokens !== null) completionTokens = u.completionTokens;
          }
          const choice = j?.choices?.[0];
          const delta = choice?.delta ?? {};
          if (typeof delta.content === "string" && delta.content) {
            if (!gotFirst) {
              gotFirst = true;
              if (firstTokenTimer) clearTimeout(firstTokenTimer);
            }
            yield { type: "text", text: delta.content };
          }
          if (choice?.finish_reason) finishReason = normalizeFinishReason(choice.finish_reason);
        } catch {
          /* ignore */
        }
      }
    }
    void handleData;
    void pendingText;
    for (const [, acc] of [...toolAcc.entries()].sort((a, b) => a[0] - b[0])) {
      yield { type: "tool_call", id: acc.id, name: acc.name, arguments: acc.args };
    }
    if (promptTokens !== undefined || completionTokens !== undefined) {
      yield { type: "usage", promptTokens, completionTokens };
    }
    if (toolAcc.size > 0 && finishReason === "unknown") finishReason = "tool_calls";
    yield { type: "done", finishReason };
  } finally {
    cleanup();
  }
}

function findFrameEnd(buf: string): number {
  const a = buf.indexOf("\n\n");
  const b = buf.indexOf("\r\n\r\n");
  if (a === -1) return b;
  if (b === -1) return a;
  return Math.min(a, b);
}
function frameSepLen(buf: string, idx: number): number {
  return buf.startsWith("\r\n\r\n", idx) ? 4 : 2;
}

export async function openaiListModels(cfg: LlmConfigInternal, timeoutMs = 10000): Promise<ListModelsResult> {
  const { models } = resolveOpenAiUrls(cfg.baseUrl);
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let res: Response;
    try {
      res = await fetch(models, { method: "GET", headers: buildHeaders(cfg, false), signal: controller.signal });
    } catch (e: any) {
      if (controller.signal.aborted) throw new LlmError("LLM_TIMEOUT");
      throw new LlmError("LLM_NETWORK_ERROR", e?.message);
    }
    if (res.status === 404) {
      throw new LlmError("MODELS_UNSUPPORTED", "该供应商不支持自动拉取", { httpStatus: 404 });
    }
    if (!res.ok) {
      const text = await safeReadText(res);
      const mapped = mapHttpStatusToCode(res.status, text);
      throw new LlmError(mapped.code, `HTTP ${res.status}: ${text.slice(0, 200)}`, { httpStatus: res.status });
    }
    const json = (await res.json()) as any;
    const list: any[] = Array.isArray(json?.data) ? json.data : Array.isArray(json?.models) ? json.models : Array.isArray(json) ? json : [];
    const ids = list.map((x) => (typeof x === "string" ? x : String(x?.id ?? x?.name ?? ""))).filter(Boolean);
    return { models: [...new Set(ids)], latencyMs: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}
