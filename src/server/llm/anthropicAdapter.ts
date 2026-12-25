/** Anthropic Messages API 适配器（/v1/messages、x-api-key、content_block_delta、tool_use/tool_result） */
import {
  LlmConfigInternal,
  LlmError,
  StreamRequest,
  type CompleteRequest,
  type CompleteResult,
  type FinishReason,
  type ListModelsResult,
  type StreamChunk,
  type ToolCall,
} from "./types";
import { mapHttpStatusToCode } from "./openaiAdapter";

const ANTHROPIC_VERSION = "2023-06-01";

export function resolveAnthropicUrl(baseUrl: string): { messages: string; models: string } {
  let trimmed = (baseUrl || "https://api.anthropic.com").trim().replace(/\/+$/, "");
  if (trimmed.endsWith("/v1/messages")) {
    return { messages: trimmed, models: trimmed.replace(/\/messages$/, "/models") };
  }
  if (trimmed.endsWith("/v1")) trimmed = trimmed.slice(0, -3);
  return { messages: `${trimmed}/v1/messages`, models: `${trimmed}/v1/models` };
}

function headers(cfg: LlmConfigInternal): Record<string, string> {
  const h: Record<string, string> = {
    "Content-Type": "application/json",
    "anthropic-version": ANTHROPIC_VERSION,
  };
  if (cfg.apiKey) h["x-api-key"] = cfg.apiKey;
  const blocked = new Set(["cookie", "host", "content-length", "connection"]);
  for (const [k, v] of Object.entries(cfg.extraHeaders || {})) {
    if (!k || blocked.has(k.toLowerCase())) continue;
    h[k] = String(v);
  }
  return h;
}

export function buildAnthropicBody(cfg: LlmConfigInternal, req: CompleteRequest | StreamRequest, stream: boolean): Record<string, unknown> {
  const systemParts: string[] = [];
  const messages: any[] = [];
  for (const m of req.messages) {
    if (m.role === "system") {
      systemParts.push(m.content);
      continue;
    }
    if (m.role === "tool") {
      messages.push({
        role: "user",
        content: [{ type: "tool_result", tool_use_id: m.toolCallId ?? "", content: m.content }],
      });
      continue;
    }
    if (m.role === "assistant" && m.toolCalls && m.toolCalls.length > 0) {
      const blocks: any[] = [];
      if (m.content) blocks.push({ type: "text", text: m.content });
      for (const tc of m.toolCalls) {
        let input: any = {};
        try {
          input = tc.arguments ? JSON.parse(tc.arguments) : {};
        } catch {
          input = {};
        }
        blocks.push({ type: "tool_use", id: tc.id, name: tc.name, input });
      }
      messages.push({ role: "assistant", content: blocks });
      continue;
    }
    messages.push({ role: m.role === "assistant" ? "assistant" : "user", content: m.content });
  }
  const body: Record<string, unknown> = {
    model: cfg.model,
    max_tokens: req.maxTokens ?? cfg.maxTokens ?? 4096,
    temperature: req.temperature ?? cfg.temperature ?? 0.7,
    messages,
  };
  if (systemParts.length > 0) body.system = systemParts.join("\n\n");
  if (stream) body.stream = true;
  if (req.tools && req.tools.length > 0) {
    body.tools = req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
    body.tool_choice = { type: req.toolChoice === "none" ? "none" : "auto" };
  }
  return body;
}

function normalizeStop(reason: any): FinishReason {
  switch (reason) {
    case "end_turn":
    case "stop_sequence":
      return "stop";
    case "max_tokens":
      return "length";
    case "tool_use":
      return "tool_calls";
    case "refusal":
      return "content_filter";
    default:
      return reason ? "stop" : "unknown";
  }
}

export async function anthropicComplete(cfg: LlmConfigInternal, req: CompleteRequest, timeoutMs: number): Promise<CompleteResult> {
  const { messages } = resolveAnthropicUrl(cfg.baseUrl);
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  req.signal?.addEventListener("abort", onAbort);
  try {
    let res: Response;
    try {
      res = await fetch(messages, {
        method: "POST",
        headers: headers(cfg),
        body: JSON.stringify(buildAnthropicBody(cfg, req, false)),
        signal: controller.signal,
      });
    } catch (e: any) {
      if (req.signal?.aborted) throw new LlmError("ABORTED", "aborted by user", { abortedByUser: true });
      if (controller.signal.aborted) throw new LlmError("LLM_TIMEOUT");
      throw new LlmError("LLM_NETWORK_ERROR", e?.message);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      const mapped = mapHttpStatusToCode(res.status, text);
      throw new LlmError(mapped.code, `HTTP ${res.status}: ${text.slice(0, 300)}`, {
        httpStatus: res.status,
        toolUnsupported: mapped.code === "LLM_BAD_REQUEST_TOOL",
      });
    }
    const json = (await res.json()) as any;
    let text = "";
    const toolCalls: ToolCall[] = [];
    for (const block of json?.content ?? []) {
      if (block?.type === "text" && typeof block.text === "string") text += block.text;
      else if (block?.type === "tool_use") {
        toolCalls.push({
          id: String(block.id ?? `tool_${toolCalls.length}`),
          name: String(block.name ?? ""),
          arguments: JSON.stringify(block.input ?? {}),
        });
      }
      // 忽略 thinking 块
    }
    const usage = json?.usage ?? {};
    return {
      text,
      toolCalls,
      promptTokens: typeof usage.input_tokens === "number" ? usage.input_tokens : null,
      completionTokens: typeof usage.output_tokens === "number" ? usage.output_tokens : null,
      usageEstimated: false,
      latencyMs: Date.now() - started,
      finishReason: normalizeStop(json?.stop_reason),
    };
  } finally {
    clearTimeout(timer);
    req.signal?.removeEventListener("abort", onAbort);
  }
}

export async function* anthropicStream(cfg: LlmConfigInternal, req: StreamRequest): AsyncGenerator<StreamChunk> {
  const { messages } = resolveAnthropicUrl(cfg.baseUrl);
  const controller = new AbortController();
  let abortedByUser = false;
  let timedOut: "first" | "total" | null = null;
  let firstTimer: ReturnType<typeof setTimeout> | null = null;
  let totalTimer: ReturnType<typeof setTimeout> | null = null;
  const onAbort = () => {
    abortedByUser = true;
    controller.abort();
  };
  if (req.signal) {
    if (req.signal.aborted) throw new LlmError("ABORTED", "aborted by user", { abortedByUser: true });
    req.signal.addEventListener("abort", onAbort);
  }
  if (req.firstTokenTimeoutMs) {
    firstTimer = setTimeout(() => {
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
  try {
    let res: Response;
    try {
      res = await fetch(messages, {
        method: "POST",
        headers: { ...headers(cfg), Accept: "text/event-stream" },
        body: JSON.stringify(buildAnthropicBody(cfg, req, true)),
        signal: controller.signal,
      });
    } catch (e: any) {
      if (abortedByUser) throw new LlmError("ABORTED", "aborted by user", { abortedByUser: true });
      if (timedOut) throw new LlmError("LLM_TIMEOUT");
      throw new LlmError("LLM_NETWORK_ERROR", e?.message);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      const mapped = mapHttpStatusToCode(res.status, text);
      throw new LlmError(mapped.code, `HTTP ${res.status}: ${text.slice(0, 300)}`, {
        httpStatus: res.status,
        toolUnsupported: mapped.code === "LLM_BAD_REQUEST_TOOL",
      });
    }
    const contentType = res.headers.get("content-type") || "";
    if (!contentType.includes("text/event-stream") || !res.body) {
      const json = (await res.json()) as any;
      if (firstTimer) clearTimeout(firstTimer);
      let text = "";
      const toolCalls: ToolCall[] = [];
      for (const block of json?.content ?? []) {
        if (block?.type === "text") text += block.text ?? "";
        else if (block?.type === "tool_use")
          toolCalls.push({ id: String(block.id), name: String(block.name), arguments: JSON.stringify(block.input ?? {}) });
      }
      if (text) yield { type: "text", text };
      for (const tc of toolCalls) yield { type: "tool_call", ...tc };
      const usage = json?.usage ?? {};
      if (typeof usage.input_tokens === "number" || typeof usage.output_tokens === "number") {
        yield { type: "usage", promptTokens: usage.input_tokens, completionTokens: usage.output_tokens };
      }
      yield { type: "done", finishReason: normalizeStop(json?.stop_reason) };
      return;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    let gotFirst = false;
    let promptTokens: number | undefined;
    let completionTokens: number | undefined;
    let finishReason: FinishReason = "unknown";
    const toolBlocks = new Map<number, { id: string; name: string; args: string }>();

    const processFrame = function* (frame: string): Generator<StreamChunk> {
      let eventName = "";
      const dataLines: string[] = [];
      for (const line of frame.split(/\r?\n/)) {
        const t = line.trim();
        if (t.startsWith("event:")) eventName = t.slice(6).trim();
        else if (t.startsWith("data:")) dataLines.push(t.slice(5).trim());
      }
      const data = dataLines.join("\n");
      if (!data) return;
      let j: any;
      try {
        j = JSON.parse(data);
      } catch {
        return;
      }
      const type = j.type || eventName;
      if (type === "message_start") {
        const u = j.message?.usage;
        if (typeof u?.input_tokens === "number") promptTokens = u.input_tokens;
        if (typeof u?.output_tokens === "number") completionTokens = u.output_tokens;
      } else if (type === "content_block_start") {
        const cb = j.content_block;
        if (cb?.type === "tool_use") {
          toolBlocks.set(Number(j.index ?? 0), { id: String(cb.id ?? ""), name: String(cb.name ?? ""), args: "" });
        }
      } else if (type === "content_block_delta") {
        const delta = j.delta;
        if (delta?.type === "text_delta" && delta.text) {
          if (!gotFirst) {
            gotFirst = true;
            if (firstTimer) clearTimeout(firstTimer);
          }
          yield { type: "text", text: delta.text };
        } else if (delta?.type === "input_json_delta" && delta.partial_json) {
          const acc = toolBlocks.get(Number(j.index ?? 0));
          if (acc) acc.args += delta.partial_json;
        }
      } else if (type === "content_block_stop") {
        const acc = toolBlocks.get(Number(j.index ?? 0));
        if (acc) {
          yield { type: "tool_call", id: acc.id, name: acc.name, arguments: acc.args || "{}" };
          toolBlocks.delete(Number(j.index ?? 0));
        }
      } else if (type === "message_delta") {
        if (j.delta?.stop_reason) finishReason = normalizeStop(j.delta.stop_reason);
        const u = j.usage;
        if (typeof u?.output_tokens === "number") completionTokens = u.output_tokens;
        if (typeof u?.input_tokens === "number") promptTokens = u.input_tokens;
      } else if (type === "message_stop") {
        finishReason = finishReason === "unknown" ? "stop" : finishReason;
      } else if (type === "error") {
        throw new LlmError("LLM_UPSTREAM_ERROR", j.error?.message || "anthropic stream error");
      }
    };

    let ended = false;
    while (!ended) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (e: any) {
        if (abortedByUser) throw new LlmError("ABORTED", "aborted by user", { abortedByUser: true });
        if (timedOut) throw new LlmError("LLM_TIMEOUT");
        throw new LlmError("LLM_NETWORK_ERROR", e?.message);
      }
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      let idx: number;
      while ((idx = buffer.search(/\r?\n\r?\n/)) !== -1) {
        const frame = buffer.slice(0, idx);
        const sep = /\r\n\r\n/.test(buffer.slice(idx, idx + 4)) ? 4 : 2;
        buffer = buffer.slice(idx + sep);
        for (const ch of processFrame(frame)) {
          if (ch.type === "done") ended = true;
          yield ch;
        }
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) for (const ch of processFrame(buffer)) yield ch;
    for (const [, acc] of toolBlocks) {
      yield { type: "tool_call", id: acc.id, name: acc.name, arguments: acc.args || "{}" };
    }
    if (promptTokens !== undefined || completionTokens !== undefined) {
      yield { type: "usage", promptTokens, completionTokens };
    }
    yield { type: "done", finishReason };
  } finally {
    if (firstTimer) clearTimeout(firstTimer);
    if (totalTimer) clearTimeout(totalTimer);
    req.signal?.removeEventListener("abort", onAbort);
  }
}

export async function anthropicListModels(cfg: LlmConfigInternal, timeoutMs = 10000): Promise<ListModelsResult> {
  const { models } = resolveAnthropicUrl(cfg.baseUrl);
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let res: Response;
    try {
      res = await fetch(models, { method: "GET", headers: headers(cfg), signal: controller.signal });
    } catch (e: any) {
      if (controller.signal.aborted) throw new LlmError("LLM_TIMEOUT");
      throw new LlmError("LLM_NETWORK_ERROR", e?.message);
    }
    if (res.status === 404) throw new LlmError("MODELS_UNSUPPORTED", "该供应商不支持自动拉取", { httpStatus: 404 });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new LlmError(mapHttpStatusToCode(res.status, text).code, `HTTP ${res.status}`, { httpStatus: res.status });
    }
    const json = (await res.json()) as any;
    const list: any[] = Array.isArray(json?.data) ? json.data : [];
    return { models: [...new Set(list.map((x) => String(x?.id ?? "")).filter(Boolean))], latencyMs: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}
