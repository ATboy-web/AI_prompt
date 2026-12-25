import { parseJson } from "../storage/db";
import type { SearchRun, SearchSource, WarningItem } from "../../shared/types";

export function rowToSearchRun(row: any): SearchRun {
  return {
    id: row.id,
    sessionId: row.session_id,
    stage: row.stage,
    versionId: row.version_id ?? null,
    promptRunId: row.prompt_run_id ?? null,
    configId: row.config_id ?? null,
    provider: row.provider,
    status: row.status,
    queries: parseJson(row.queries_json, []),
    results: parseJson<SearchSource[]>(row.results_json, []),
    sources: parseJson<SearchSource[]>(row.sources_json, []),
    resultsCount: row.results_count,
    cacheHit: !!row.cache_hit,
    latencyMs: row.latency_ms,
    errorCode: row.error_code,
    warnings: parseJson<WarningItem[]>(row.warnings_json, []),
    filterVersion: row.filter_version,
    creditsEstimate: row.credits_estimate,
    createdAt: row.created_at,
  };
}
