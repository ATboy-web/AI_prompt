/** 供应商与搜索预设（前端不硬编码，通过 /api/settings 与 /api/search/settings 返回） */
import type { ProviderPreset, SearchPreset } from "../../shared/types";

export const PROVIDER_PRESETS: Array<ProviderPreset & { note?: string }> = [
  {
    id: "deepseek",
    name: "DeepSeek",
    providerType: "openai_compat",
    baseUrl: "https://api.deepseek.com",
    models: ["deepseek-chat", "deepseek-reasoner"],
    needsKey: true,
  },
  {
    id: "dashscope",
    name: "通义千问（兼容模式）",
    providerType: "openai_compat",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    models: ["qwen-plus", "qwen-max", "qwen-turbo", "qwen3-max"],
    needsKey: true,
  },
  {
    id: "moonshot",
    name: "Kimi（Moonshot）",
    providerType: "openai_compat",
    baseUrl: "https://api.moonshot.cn/v1",
    models: ["kimi-k2-0905-preview", "kimi-k2-turbo-preview", "moonshot-v1-8k"],
    needsKey: true,
  },
  {
    id: "openai",
    name: "OpenAI",
    providerType: "openai_compat",
    baseUrl: "https://api.openai.com/v1",
    models: ["gpt-4.1-mini", "gpt-4.1", "gpt-4o-mini"],
    needsKey: true,
  },
  {
    id: "anthropic",
    name: "Anthropic",
    providerType: "anthropic",
    baseUrl: "https://api.anthropic.com",
    models: ["claude-sonnet-4-5", "claude-haiku-4-5"],
    needsKey: true,
  },
  {
    id: "ollama",
    name: "Ollama（本地）",
    providerType: "openai_compat",
    baseUrl: "http://127.0.0.1:11434/v1",
    models: ["qwen2.5:7b", "llama3.1:8b", "deepseek-r1:7b"],
    needsKey: false,
  },
  { id: "custom", name: "自定义（OpenAI 兼容）", providerType: "openai_compat", baseUrl: "", models: [], needsKey: true },
];

export const SEARCH_PRESETS: SearchPreset[] = [
  {
    id: "tavily",
    name: "Tavily",
    baseUrl: null,
    needsKey: true,
    needsBaseUrl: false,
    defaultMonthlyLimit: 300,
    note: "面向 AI 的搜索 API；默认 https://api.tavily.com；advanced 深度消耗更多 credit",
  },
  {
    id: "brave",
    name: "Brave Search",
    baseUrl: null,
    needsKey: true,
    needsBaseUrl: false,
    defaultMonthlyLimit: 300,
    note: "独立索引；默认 https://api.search.brave.com；按次计费",
  },
  {
    id: "serpapi",
    name: "SerpAPI",
    baseUrl: null,
    needsKey: true,
    needsBaseUrl: false,
    defaultMonthlyLimit: 300,
    note: "Google 结果 JSON；默认 https://serpapi.com；免费额度有限",
  },
  {
    id: "searxng",
    name: "SearXNG（自建）",
    baseUrl: "http://127.0.0.1:8080",
    needsKey: false,
    needsBaseUrl: true,
    defaultMonthlyLimit: 300,
    note: "自建元搜索，需在 settings.yml 的 search.formats 中加入 json",
  },
  {
    id: "custom",
    name: "自定义搜索代理",
    baseUrl: "",
    needsKey: false,
    needsBaseUrl: true,
    defaultMonthlyLimit: 300,
    note: "POST {baseUrl}/search 返回 { results: [{ title, url, snippet, publishedAt? }] }",
  },
];

export const DEFAULT_SEARCH_BASE_URLS: Record<string, string> = {
  tavily: "https://api.tavily.com",
  brave: "https://api.search.brave.com",
  serpapi: "https://serpapi.com",
};
