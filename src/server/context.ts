/** 运行时配置与上下文 */
import path from "node:path";
import { Db } from "./storage/db";
import { SecretStore } from "./storage/secretStore";
import { TemplateStore } from "./llm/templates";
import { LLMClient } from "./llm/llmClient";
import { LIMITS } from "../shared/constants";

export interface AppConfig {
  host: string;
  port: number;
  dataDir: string;
  publicDir: string;
  templatesDir: string;
  logsDir: string;
  logLevel: string;
  mockLlm: boolean;
  mockSearch: boolean;
  searchEnabledByDefault: boolean;
  externalApiDefaultEnabled: boolean;
  analyzeTimeoutMs: number;
  generateFirstTokenTimeoutMs: number;
  generateTotalTimeoutMs: number;
  reviseTimeoutMs: number;
  testConnectionTimeoutMs: number;
  runFirstTokenTimeoutMs: number;
  runTotalTimeoutMs: number;
  searchPlanTimeoutMs: number;
  runMaxConcurrency: number;
  llmMaxConcurrencyPerConfig: number;
  searchQueryTimeoutMs: number;
  searchRunTimeoutMs: number;
  searchCacheTtlHours: number;
  searchCacheLatestTtlHours: number;
  rulesVersion: string;
}

export function loadConfig(overrides: Partial<AppConfig> & { dataDir: string; templatesDir: string; publicDir: string }): AppConfig {
  const env = process.env;
  const num = (key: string, def: number) => {
    const v = Number(env[key]);
    return Number.isFinite(v) && v > 0 ? v : def;
  };
  return {
    host: overrides.host ?? env.HOST ?? "127.0.0.1",
    port: overrides.port ?? num("PORT", 3001),
    dataDir: overrides.dataDir,
    publicDir: overrides.publicDir,
    templatesDir: overrides.templatesDir,
    logsDir: path.join(overrides.dataDir, "logs"),
    logLevel: overrides.logLevel ?? env.LOG_LEVEL ?? "info",
    mockLlm: overrides.mockLlm ?? env.MOCK_LLM === "1",
    mockSearch: overrides.mockSearch ?? env.MOCK_SEARCH === "1",
    searchEnabledByDefault: overrides.searchEnabledByDefault ?? env.SEARCH_ENABLED_BY_DEFAULT === "true",
    externalApiDefaultEnabled: overrides.externalApiDefaultEnabled ?? env.EXTERNAL_API_DEFAULT_ENABLED === "true",
    analyzeTimeoutMs: num("ANALYZE_TIMEOUT_MS", LIMITS.rawInputMax > 0 ? 60000 : 60000),
    generateFirstTokenTimeoutMs: num("GENERATE_FIRST_TOKEN_TIMEOUT_MS", 15000),
    generateTotalTimeoutMs: num("GENERATE_TOTAL_TIMEOUT_MS", 180000),
    reviseTimeoutMs: num("REVISE_TIMEOUT_MS", 90000),
    testConnectionTimeoutMs: num("TEST_CONNECTION_TIMEOUT_MS", 10000),
    runFirstTokenTimeoutMs: num("RUN_FIRST_TOKEN_TIMEOUT_MS", 15000),
    runTotalTimeoutMs: num("RUN_TOTAL_TIMEOUT_MS", 300000),
    searchPlanTimeoutMs: num("SEARCH_PLAN_TIMEOUT_MS", 15000),
    runMaxConcurrency: num("RUN_MAX_CONCURRENCY", 2),
    llmMaxConcurrencyPerConfig: num("LLM_MAX_CONCURRENCY_PER_CONFIG", 4),
    searchQueryTimeoutMs: num("SEARCH_QUERY_TIMEOUT_MS", 8000),
    searchRunTimeoutMs: num("SEARCH_RUN_TIMEOUT_MS", 20000),
    searchCacheTtlHours: num("SEARCH_CACHE_TTL_HOURS", 24),
    searchCacheLatestTtlHours: num("SEARCH_CACHE_LATEST_TTL_HOURS", 1),
    rulesVersion: "1",
  };
}

export interface AppContext {
  config: AppConfig;
  db: Db;
  secrets: SecretStore;
  templates: TemplateStore;
  llm: LLMClient;
  /** 当前进行中的流式请求（用于优雅退出时中止） */
  activeAborts: Set<AbortController>;
  log: (level: "info" | "warn" | "error" | "debug", msg: string, meta?: Record<string, unknown>) => void;
}
