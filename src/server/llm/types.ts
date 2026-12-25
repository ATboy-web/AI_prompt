/** LLM 适配层类型定义（§5.8） */

export type ProviderType = "openai_compat" | "anthropic" | "mock";

export interface LlmConfigInternal {
  id: string;
  name: string;
  providerType: ProviderType;
  baseUrl: string;
  model: string;
  apiKey: string | null;
  temperature: number;
  maxTokens: number;
  disableThinking: boolean;
  extraHeaders: Record<string, string>;
  capabilities: Record<string, any>;
  isDefault: boolean;
}

export interface LlmMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  /** assistant 消息携带的工具调用（OpenAI tool_calls / Anthropic tool_use） */
  toolCalls?: ToolCall[];
  /** role=tool 时引用 */
  toolCallId?: string;
  toolName?: string;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface LlmTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export type FinishReason = "stop" | "length" | "tool_calls" | "content_filter" | "unknown";

export type StreamChunk =
  | { type: "text"; text: string }
  | { type: "tool_call"; id: string; name: string; arguments: string }
  | { type: "usage"; promptTokens?: number; completionTokens?: number }
  | { type: "done"; finishReason: FinishReason };

export interface CompleteRequest {
  messages: LlmMessage[];
  temperature?: number;
  maxTokens?: number;
  json?: boolean;
  tools?: LlmTool[];
  toolChoice?: "auto" | "none";
  signal?: AbortSignal;
  timeoutMs?: number;
  /** 是否启用重试（默认 true，非流式） */
  retry?: boolean;
}

export interface CompleteResult {
  text: string;
  toolCalls: ToolCall[];
  promptTokens: number | null;
  completionTokens: number | null;
  usageEstimated: boolean;
  latencyMs: number;
  finishReason: FinishReason;
  streamFallback?: boolean;
}

export interface StreamRequest {
  messages: LlmMessage[];
  temperature?: number;
  maxTokens?: number;
  tools?: LlmTool[];
  toolChoice?: "auto" | "none";
  signal?: AbortSignal;
  firstTokenTimeoutMs?: number;
  totalTimeoutMs?: number;
  json?: boolean;
}

export interface StreamMeta {
  firstTokenMs: number | null;
  streamFallback: boolean;
}

export interface ListModelsResult {
  models: string[];
  latencyMs: number;
}

export interface TestResult {
  ok: boolean;
  latencyMs: number;
  model: string;
  message: string;
  errorCode?: string;
  httpStatus?: number;
  streamSupported?: boolean | null;
  toolsSupported?: string | null;
}

export class LlmError extends Error {
  code: string;
  httpStatus?: number;
  retryable: boolean;
  abortedByUser?: boolean;
  toolUnsupported?: boolean;
  constructor(code: string, message?: string, opts: { httpStatus?: number; abortedByUser?: boolean; toolUnsupported?: boolean } = {}) {
    super(message || code);
    this.name = "LlmError";
    this.code = code;
    this.httpStatus = opts.httpStatus;
    this.abortedByUser = opts.abortedByUser;
    this.toolUnsupported = opts.toolUnsupported;
    this.retryable = ["LLM_RATE_LIMITED", "LLM_UPSTREAM_ERROR", "LLM_TIMEOUT", "LLM_NETWORK_ERROR"].includes(code);
  }
}

export function stripFence(text: string): string {
  let t = (text ?? "").trim();
  const m = /^```(?:json|JSON|markdown|md)?\s*\n([\s\S]*?)\n```\s*$/.exec(t);
  if (m) t = m[1].trim();
  // 部分模型会在 JSON 前后加说明文字：截取第一个 { 到最后一个 }
  return t;
}

export function extractJson(text: string): any {
  const t = stripFence(text);
  try {
    return JSON.parse(t);
  } catch {
    const first = t.indexOf("{");
    const last = t.lastIndexOf("}");
    if (first >= 0 && last > first) {
      const sub = t.slice(first, last + 1);
      return JSON.parse(sub);
    }
    throw new Error("JSON_PARSE_FAILED");
  }
}
