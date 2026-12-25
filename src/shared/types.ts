/** 前后端共享类型（§9.5） */
import type { ModuleKey, Scope } from "./structure";

export type SessionStatus = "draft" | "analyzing" | "clarifying" | "ready" | "generating" | "reviewing" | "revising" | "error";

export interface Session {
  id: string;
  title: string;
  status: SessionStatus;
  rawInput: string;
  inputLen: number;
  searchEnabled: boolean;
  origin: "web" | "api";
  currentVersionId: string | null;
  analysisRound: number;
  clarifyRound: number;
  lang: "zh-CN" | "en";
  errorCode: string | null;
  modelConfigId: string | null;
  createdAt: string;
  updatedAt: string;
  currentVersionNo?: number | null;
}

export interface SessionSummary {
  id: string;
  title: string;
  status: SessionStatus;
  rawInputPreview: string;
  currentVersionNo: number | null;
  origin: "web" | "api";
  searchEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface QuestionOption {
  value: string;
  recommended?: boolean;
}

export interface Question {
  id: string;
  slot: string;
  label: string;
  question: string;
  type: "single" | "multiple" | "text";
  options: QuestionOption[];
  default: string;
  required: boolean;
  reason: string;
  placeholder?: string;
}

export interface Ambiguity {
  description: string;
  options: string[];
}

export interface Analysis {
  id: string;
  round: number;
  engine: "llm" | "rule_fallback" | "cache" | "partial_rule";
  score: number;
  decision: "ask" | "generate" | "generate_for_force";
  forced: boolean;
  knownSummary: string;
  ambiguities: Ambiguity[];
  questions: Question[];
  factors: Record<string, unknown>;
  searchSuggestion?: { suggest: boolean; reason?: string; keywords?: string[] } | null;
  createdAt?: string;
}

export interface SlotValue {
  value: string;
  source: "user" | "answer" | "inferred" | "default";
  confidence?: number;
}

export interface BriefConstraint {
  value: string;
  source: "user" | "answer" | "inferred" | "default";
  hard: boolean;
  confidence?: number;
}

export interface Brief {
  id?: string;
  version: number;
  rawInput: string;
  lang: "zh-CN" | "en";
  task: { domain: string; action: string; actionType: string; subject?: string };
  goal: SlotValue;
  audience: SlotValue;
  background: SlotValue;
  constraints: BriefConstraint[];
  outputFormat: SlotValue;
  toneStyle: SlotValue;
  length: SlotValue;
  assumptions: string[];
  openQuestions: string[];
  updatedAt?: string;
}

export interface WarningItem {
  code: string;
  message: string;
  provider?: string;
  detail?: string;
}

export interface VersionSummary {
  id: string;
  versionNo: number;
  parentVersionId: string | null;
  source: string;
  changeType: string;
  action: string | null;
  changedModules: ModuleKey[];
  note: string;
  summary: string;
  warnings: WarningItem[];
  incomplete: boolean;
  isPartial: boolean;
  restoredFromVersionId: string | null;
  searchRunId: string | null;
  createdAt: string;
}

export interface PromptModule {
  key: string;
  index: number;
  title: string;
  body: string;
}

export interface PromptVersion extends VersionSummary {
  sessionId: string;
  scope: Scope;
  instruction: string | null;
  targetLang: string | null;
  contentMd: string;
  modules: PromptModule[];
  unknownSections?: { title: string; body: string }[];
  preamble?: string;
  lang: "zh-CN" | "en";
  templateVersion: string | null;
  modelConfigId: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  latencyMs: number | null;
  baseVersionId: string | null;
  assistantSummary?: string | null;
}

export interface SearchSource {
  index: number;
  title: string;
  url: string;
  domain: string;
  snippet: string;
  fetchedAt: string;
  publishedAt?: string | null;
}

export interface SearchRun {
  id: string;
  sessionId: string;
  stage: string;
  versionId: string | null;
  promptRunId?: string | null;
  configId?: string | null;
  provider: string;
  status: "running" | "done" | "failed" | "skipped";
  queries: { query: string; reason: string; recency: "any" | "latest"; source: "model" | "manual" | "fallback" }[];
  results?: Array<SearchSource & { index: number }>;
  sources: SearchSource[];
  resultsCount: number;
  cacheHit: boolean;
  latencyMs: number | null;
  errorCode: string | null;
  warnings: WarningItem[];
  filterVersion?: string;
  creditsEstimate?: number | null;
  createdAt: string;
}

export interface ToolTraceItem {
  round: number;
  tool: string;
  query: string;
  resultsCount: number;
  latencyMs: number;
  error?: string | null;
  results?: { title: string; url: string; domain: string; snippet: string }[];
}

export interface PromptRun {
  id: string;
  sessionId: string;
  versionId: string;
  versionNo: number;
  modelConfigId: string | null;
  provider: string;
  model: string;
  status: "queued" | "running" | "done" | "failed" | "stopped";
  answerMd: string;
  finishReason: string | null;
  errorCode: string | null;
  errorMessage?: string | null;
  incomplete: boolean;
  stopped: boolean;
  promptTokens: number | null;
  completionTokens: number | null;
  usageEstimated: boolean;
  latencyMs: number | null;
  firstTokenMs: number | null;
  costEstimate: number | null;
  currency: string | null;
  toolsEnabled: boolean;
  toolRounds: number;
  toolTrace: ToolTraceItem[];
  extraMessage?: string | null;
  placeholders?: Record<string, string>;
  temperature?: number | null;
  rating: number | null;
  note: string | null;
  isGolden: boolean;
  createdAt: string;
  finishedAt: string | null;
}

export interface LlmConfig {
  id: string;
  name: string;
  providerType: "openai_compat" | "anthropic";
  baseUrl: string;
  model: string;
  hasKey: boolean;
  apiKeyMasked: string;
  temperature: number;
  maxTokens: number;
  disableThinking: boolean;
  extraHeaders: Record<string, string>;
  capabilities: Record<string, unknown>;
  isDefault: boolean;
  pricing?: Pricing | null;
  createdAt: string;
  updatedAt: string;
}

export interface Pricing {
  inputPerMillion: number;
  outputPerMillion: number;
  currency: "CNY" | "USD";
}

export interface ProviderPreset {
  id: string;
  name: string;
  providerType: "openai_compat" | "anthropic";
  baseUrl: string;
  models: string[];
  needsKey: boolean;
}

export interface SearchConfig {
  id: string;
  name: string;
  provider: "tavily" | "brave" | "serpapi" | "searxng" | "custom";
  baseUrl: string | null;
  hasKey: boolean;
  apiKeyMasked: string;
  maxResults: number;
  maxContextSources: number;
  depth: "basic" | "advanced";
  timeoutMs: number;
  monthlyLimit: number;
  extra: Record<string, unknown>;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SearchPreset {
  id: string;
  name: string;
  baseUrl: string | null;
  needsKey: boolean;
  needsBaseUrl: boolean;
  defaultMonthlyLimit: number;
  note?: string;
}

export interface UsageSummary {
  range: string;
  currency?: string;
  from: string | null;
  to: string;
  calls: number;
  failed: number;
  aborted: number;
  promptTokens: number;
  completionTokens: number;
  usageEstimatedCalls: number;
  estimatedCost: number | null;
  costPartial: boolean;
  byPurpose: Array<{
    purpose: string;
    calls: number;
    promptTokens: number;
    completionTokens: number;
    estimatedCost: number | null;
  }>;
  byModel: Array<{
    configId: string | null;
    provider: string;
    model: string | null;
    calls: number;
    promptTokens: number;
    completionTokens: number;
    estimatedCost: number | null;
  }>;
}

export interface ApiCallLog {
  id: string;
  createdAt: string;
  purpose: string;
  configId: string | null;
  provider: string;
  model: string | null;
  sessionId: string | null;
  runId: string | null;
  searchRunId: string | null;
  latencyMs: number | null;
  firstTokenMs: number | null;
  promptTokens: number | null;
  completionTokens: number | null;
  usageEstimated: boolean;
  costEstimate: number | null;
  currency: string | null;
  status: string;
  errorCode: string | null;
  httpStatus?: number | null;
}

export type ExternalApiScope = "generate" | "revise" | "run";

export interface ExternalApiKey {
  id: string;
  name: string;
  keyPrefix: string;
  ratePerMin: number;
  dailyLimit: number;
  /** 过期时间（null 表示永不过期） */
  expiresAt?: string | null;
  /** 允许的端点范围；缺省视为全部 */
  scopes?: ExternalApiScope[];
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface ExternalApiSettings {
  enabled: boolean;
  openapiUrl: string;
  keys: ExternalApiKey[];
  maxKeys: number;
}

export interface SessionDetail {
  session: Session;
  currentAnalysis: Analysis | null;
  brief: Brief | null;
  version: PromptVersion | null;
  versions: VersionSummary[];
  events: { id: string; type: string; role: string; text: string; createdAt: string }[];
  latestSearchRun: SearchRun | null;
  searchRuns: SearchRun[];
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
    retryable?: boolean;
    requestId?: string;
  };
}

export interface CompareResponse {
  base: { versionId: string; versionNo: number };
  target: { versionId: string; versionNo: number };
  identical: boolean;
  modules: Array<{
    key: string;
    title: string;
    status: "unchanged" | "changed" | "only_base" | "only_target";
    lines: Array<{ type: "equal" | "insert" | "delete"; oldLineNo: number | null; newLineNo: number | null; text: string }>;
  }>;
  summary: {
    added: number;
    removed: number;
    changedModules: string[];
    details?: Array<{
      key: string;
      title: string;
      status: "unchanged" | "changed" | "only_base" | "only_target";
      charsBase: number;
      charsTarget: number;
      charDelta: number;
      lineAdded: number;
      lineRemoved: number;
      kinds: string[];
      placeholdersAdded: string[];
      placeholdersRemoved: string[];
      brief: string;
    }>;
    charsBase?: number;
    charsTarget?: number;
    toneShift?: string | null;
  };
}

export interface ApiResponse<T> {
  data: T;
}

export type SseEvent =
  | { event: "meta"; data: Record<string, unknown> }
  | { event: "delta"; data: { text: string } }
  | { event: "warning"; data: WarningItem }
  | { event: "done"; data: Record<string, unknown> }
  | { event: "error"; data: ApiErrorBody }
  | { event: "search_start"; data: { runId: string; queries: string[]; provider: string } }
  | { event: "search_progress"; data: { runId: string; done: number; total: number; resultsCount: number } }
  | { event: "search_done"; data: Record<string, unknown> }
  | { event: "tool_start"; data: { round: number; tool: string; query: string } }
  | {
      event: "tool_end";
      data: { round: number; tool: string; query: string; resultsCount: number; latencyMs: number; error?: string | null };
    };
