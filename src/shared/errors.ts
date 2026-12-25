/** 统一错误码与用户可读文案映射（§9.4） */

export const ERROR_MESSAGES: Record<string, string> = {
  VALIDATION_FAILED: "提交的内容不符合要求",
  NOT_FOUND: "内容不存在或已被删除",
  SESSION_STATE_CONFLICT: "页面状态已变化，请刷新后重试",
  VERSION_CONFLICT: "内容已在别处更新，请载入最新版本",
  NO_CHANGES: "内容没有变化",
  INSUFFICIENT_INPUT: "需求太简略，请再补充一句你想让 AI 做什么",
  LIMIT_REACHED: "配置数量已达上限",
  NOT_CONFIGURED: "尚未配置模型，请先前往设置",
  CONTENT_BLOCKED: "内容未通过模型安全校验，请调整后重试",
  LLM_NOT_CONFIGURED: "尚未配置模型，请先前往设置",
  LLM_AUTH_FAILED: "API Key 无效或已过期，请到设置中检查",
  LLM_FORBIDDEN: "当前 Key 无权访问该模型",
  LLM_MODEL_NOT_FOUND: "模型名称或 Base URL 不正确",
  LLM_RATE_LIMITED: "请求太频繁，请稍后再试",
  LLM_TIMEOUT: "模型响应超时，请重试",
  LLM_UPSTREAM_ERROR: "模型服务暂时不可用，请稍后重试",
  LLM_NETWORK_ERROR: "无法连接到模型服务，请检查网络和 Base URL",
  LLM_BAD_OUTPUT: "AI 返回的结果不符合要求，请重试或换个说法",
  INTERNAL: "出现了一点问题，请重试",
  SEARCH_NOT_CONFIGURED: "尚未配置搜索服务，请到设置中配置",
  SEARCH_AUTH_FAILED: "搜索服务的 API Key 无效或已过期，请检查",
  SEARCH_RATE_LIMITED: "搜索服务请求太频繁，请稍后再试",
  SEARCH_TIMEOUT: "搜索超时，请稍后重试",
  SEARCH_UPSTREAM_ERROR: "搜索服务暂时不可用，请稍后重试",
  SEARCH_BAD_REQUEST: "搜索服务拒绝了请求，请检查搜索配置",
  SEARCH_BAD_RESPONSE: "搜索服务返回了无法识别的结果",
  SEARCH_QUOTA_EXCEEDED: "本月搜索调用已达上限，可在设置中调整",
  SEARCH_INTERRUPTED: "搜索被中断",
  MODELS_UNSUPPORTED: "该供应商不支持自动拉取，请手动输入模型名称",
  RUN_IN_PROGRESS: "已有一次试跑正在进行，请等待完成或先停止",
  RUN_QUEUE_FULL: "当前试跑任务较多，请稍后再试",
  SEARCH_QUEUE_FULL: "搜索请求较多，请稍后再试",
  EXTERNAL_API_DISABLED: "对外 API 未启用，请在设置中开启",
  API_KEY_INVALID: "API Key 无效或已吊销",
  API_KEY_EXPIRED: "API Key 已过期",
  API_KEY_SCOPE_FORBIDDEN: "当前 API Key 没有调用该端点的权限",
  RATE_LIMITED: "请求过于频繁，请稍后再试",
  EXTERNAL_API_UNAVAILABLE: "尚未配置可用的 AI API，无法生成",
};

export const ERROR_HTTP_STATUS: Record<string, number> = {
  VALIDATION_FAILED: 400,
  NOT_CONFIGURED: 400,
  LLM_NOT_CONFIGURED: 400,
  SEARCH_NOT_CONFIGURED: 400,
  NOT_FOUND: 404,
  SESSION_STATE_CONFLICT: 409,
  VERSION_CONFLICT: 409,
  NO_CHANGES: 409,
  INSUFFICIENT_INPUT: 409,
  LIMIT_REACHED: 409,
  RUN_IN_PROGRESS: 409,
  CONTENT_BLOCKED: 422,
  LLM_AUTH_FAILED: 502,
  LLM_FORBIDDEN: 502,
  LLM_MODEL_NOT_FOUND: 502,
  LLM_RATE_LIMITED: 502,
  LLM_UPSTREAM_ERROR: 502,
  LLM_NETWORK_ERROR: 502,
  LLM_BAD_OUTPUT: 502,
  LLM_TIMEOUT: 504,
  SEARCH_AUTH_FAILED: 502,
  SEARCH_RATE_LIMITED: 502,
  SEARCH_TIMEOUT: 504,
  SEARCH_UPSTREAM_ERROR: 502,
  SEARCH_BAD_REQUEST: 502,
  SEARCH_BAD_RESPONSE: 502,
  SEARCH_QUOTA_EXCEEDED: 429,
  SEARCH_QUEUE_FULL: 429,
  RUN_QUEUE_FULL: 429,
  RATE_LIMITED: 429,
  API_KEY_INVALID: 401,
  API_KEY_EXPIRED: 401,
  API_KEY_SCOPE_FORBIDDEN: 403,
  EXTERNAL_API_DISABLED: 403,
  EXTERNAL_API_UNAVAILABLE: 503,
  INTERNAL: 500,
};

export const RETRYABLE_CODES = new Set([
  "LLM_RATE_LIMITED",
  "LLM_TIMEOUT",
  "LLM_UPSTREAM_ERROR",
  "LLM_NETWORK_ERROR",
  "LLM_BAD_OUTPUT",
  "SEARCH_RATE_LIMITED",
  "SEARCH_TIMEOUT",
  "SEARCH_UPSTREAM_ERROR",
  "RUN_QUEUE_FULL",
  "SEARCH_QUEUE_FULL",
  "RATE_LIMITED",
  "INTERNAL",
]);

export class AppError extends Error {
  code: string;
  status: number;
  details?: Record<string, unknown>;
  retryable: boolean;
  expose: boolean;
  constructor(code: string, message?: string, details?: Record<string, unknown>, status?: number) {
    super(message || ERROR_MESSAGES[code] || code);
    this.name = "AppError";
    this.code = code;
    this.details = details;
    this.status = status ?? ERROR_HTTP_STATUS[code] ?? 500;
    this.retryable = RETRYABLE_CODES.has(code);
    this.expose = true;
  }
}

export function isAppError(e: unknown): e is AppError {
  return e instanceof AppError;
}
