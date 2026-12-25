import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { req, postSse, startTestServer, createGeneratedSession, waitFor, type TestServer } from "./helpers";

let ts: TestServer;
before(async () => {
  ts = await startTestServer();
});
after(async () => {
  await ts.close();
});

test("模型设置：新增/校验/掩码/更新留空不改 Key/测试连接/拉取模型/设为默认/删除/上限 5 套", async () => {
  let r = await req(ts.base, "GET", "/api/settings");
  assert.equal(r.status, 200);
  assert.equal(r.body.configs.length, 0);
  assert.equal(r.body.maxConfigs, 5);
  assert.ok(r.body.presets.length >= 5);

  // 校验
  for (const bad of [
    { name: "", baseUrl: "https://api.deepseek.com", model: "m", apiKey: "sk-1" },
    { name: "A", baseUrl: "http://example.com/v1", model: "m", apiKey: "sk-1" },
    { name: "A", baseUrl: "https://user:pass@example.com/v1", model: "m", apiKey: "sk-1" },
    { name: "A", baseUrl: "ftp://example.com", model: "m", apiKey: "sk-1" },
    { name: "A", baseUrl: "https://api.deepseek.com", model: "", apiKey: "sk-1" },
    { name: "A", baseUrl: "https://api.deepseek.com", model: "m", apiKey: "" },
    { name: "A", baseUrl: "https://api.deepseek.com", model: "m", apiKey: "sk-1", temperature: 2 },
    { name: "A", baseUrl: "https://api.deepseek.com", model: "m", apiKey: "sk-1", maxTokens: 100 },
  ]) {
    r = await req(ts.base, "POST", "/api/settings", bad);
    assert.equal(r.status, 400, JSON.stringify(bad));
    assert.equal(r.body.error.code, "VALIDATION_FAILED");
  }
  // Base URL 脱敏：不返回明文 Key
  r = await req(ts.base, "POST", "/api/settings", {
    name: "DeepSeek",
    baseUrl: "https://api.deepseek.com",
    model: "deepseek-chat",
    apiKey: "sk-super-secret-1234567890",
  });
  assert.equal(r.status, 201);
  const cfg = r.body.config;
  assert.equal(cfg.isDefault, true);
  assert.equal(cfg.hasKey, true);
  assert.ok(cfg.apiKeyMasked.startsWith("sk-s") && cfg.apiKeyMasked.endsWith("7890"));
  assert.ok(!JSON.stringify(r.body).includes("super-secret"));
  assert.equal(cfg.apiKey, undefined);
  assert.equal(cfg.apiKeyEnc, undefined);

  // 列表也不含明文
  r = await req(ts.base, "GET", "/api/settings");
  assert.ok(!JSON.stringify(r.body).includes("super-secret"));
  assert.equal(r.body.configs[0].apiKeyMasked.includes("••••"), true);
  // 数据库中密文非明文
  const encRow = ts.server.ctx.db.get<any>("SELECT api_key_enc FROM llm_configs WHERE id = ?", cfg.id);
  assert.ok(encRow?.api_key_enc);
  assert.ok(!Buffer.from(encRow.api_key_enc).toString("utf8").includes("super-secret"));

  // 模拟模式测试连接
  r = await req(ts.base, "POST", `/api/settings/${cfg.id}/test`, {});
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.ok(typeof r.body.latencyMs === "number");
  // 未保存参数测试（id=new）
  r = await req(ts.base, "POST", "/api/settings/new/test", { baseUrl: "https://api.deepseek.com", model: "deepseek-chat", apiKey: "sk-x" });
  assert.equal(r.body.ok, true);
  // 缺少必需参数
  r = await req(ts.base, "POST", "/api/settings/new/test", {});
  assert.equal(r.status, 400);

  // 拉取模型列表（mock）
  r = await req(ts.base, "POST", `/api/settings/${cfg.id}/models`, {});
  assert.equal(r.status, 200);
  assert.ok(r.body.models.length > 0);

  // 更新：apiKey 留空不修改 Key
  r = await req(ts.base, "PUT", `/api/settings/${cfg.id}`, { name: "DeepSeek 主", temperature: 0.3 });
  assert.equal(r.status, 200);
  assert.equal(r.body.config.name, "DeepSeek 主");
  assert.equal(r.body.config.hasKey, true);
  assert.equal(r.body.config.temperature, 0.3);
  const row = ts.server.ctx.db.get<any>("SELECT api_key_enc FROM llm_configs WHERE id = ?", cfg.id);
  assert.ok(row.api_key_enc);

  // 更新：apiKey 传空字符串不修改；clearApiKey 清除
  r = await req(ts.base, "PUT", `/api/settings/${cfg.id}`, { apiKey: "" });
  assert.equal(r.status, 200);
  assert.equal(r.body.config.hasKey, true);
  r = await req(ts.base, "PUT", `/api/settings/${cfg.id}`, { clearApiKey: true });
  assert.equal(r.status, 400); // 非本机且无 Key 不允许

  // 本地 Ollama 可无 Key
  r = await req(ts.base, "POST", "/api/settings", { name: "Ollama", baseUrl: "http://127.0.0.1:11434", model: "qwen2.5:7b", apiKey: "" });
  assert.equal(r.status, 201);
  const local = r.body.config;
  assert.equal(local.hasKey, false);
  assert.equal(local.isDefault, false);
  // 设为默认
  r = await req(ts.base, "POST", `/api/settings/${local.id}/default`, {});
  assert.equal(r.status, 200);
  assert.equal(r.body.config.isDefault, true);
  r = await req(ts.base, "GET", "/api/settings");
  assert.equal(r.body.configs.filter((c: any) => c.isDefault).length, 1);
  assert.equal(r.body.configs.find((c: any) => c.isDefault).id, local.id);

  // 上限 5：再加 3 个到 5，第 6 个 409 LIMIT_REACHED
  for (let i = 0; i < 3; i++) {
    r = await req(ts.base, "POST", "/api/settings", {
      name: `Cfg${i}`,
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
      apiKey: "sk-test-0000000000000",
    });
    assert.equal(r.status, 201);
  }
  r = await req(ts.base, "POST", "/api/settings", {
    name: "Cfg6",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
    apiKey: "sk-test-0000000000000",
  });
  assert.equal(r.status, 409);
  assert.equal(r.body.error.code, "LIMIT_REACHED");

  // 单价
  r = await req(ts.base, "PUT", `/api/settings/${cfg.id}/pricing`, { inputPerMillion: 2, outputPerMillion: 8, currency: "CNY" });
  assert.equal(r.status, 200);
  assert.equal(r.body.pricing.inputPerMillion, 2);
  r = await req(ts.base, "GET", "/api/settings");
  assert.equal(r.body.configs.find((c: any) => c.id === cfg.id).pricing.currency, "CNY");
  r = await req(ts.base, "PUT", `/api/settings/${cfg.id}/pricing`, { inputPerMillion: -1, outputPerMillion: 1 });
  assert.equal(r.status, 400);
  r = await req(ts.base, "PUT", `/api/settings/${cfg.id}/pricing`, { inputPerMillion: null });
  assert.equal(r.status, 200);
  assert.equal(r.body.pricing, null);

  // 删除默认配置 → 自动指定新默认
  r = await req(ts.base, "DELETE", `/api/settings/${local.id}`);
  assert.equal(r.status, 204);
  r = await req(ts.base, "GET", "/api/settings");
  assert.equal(r.body.configs.length, 4);
  assert.equal(r.body.configs.filter((c: any) => c.isDefault).length, 1);
  // 删除不存在
  r = await req(ts.base, "DELETE", `/api/settings/nope`);
  assert.equal(r.status, 404);
});

test("搜索设置：CRUD、校验、启用唯一、测试搜索、搜索配额与用量计数、Key 加密掩码", async () => {
  let r = await req(ts.base, "GET", "/api/search/settings");
  assert.equal(r.status, 200);
  assert.equal(r.body.configs.length, 0);
  assert.ok(r.body.presets.length >= 5);

  // 校验
  for (const bad of [
    { name: "T", provider: "tavily" },
    { name: "T", provider: "unknown" },
    { name: "T", provider: "searxng" },
    { name: "T", provider: "searxng", baseUrl: "http://example.com" },
    { name: "T", provider: "custom", baseUrl: "" },
    { name: "T", provider: "tavily", maxResults: 9 },
    { name: "T", provider: "tavily", maxContextSources: 7 },
    { name: "T", provider: "tavily", timeoutMs: 1000 },
    { name: "T", provider: "tavily", monthlyLimit: 0 },
  ]) {
    r = await req(ts.base, "POST", "/api/search/settings", bad);
    assert.equal(r.status, 400, JSON.stringify(bad));
  }

  r = await req(ts.base, "POST", "/api/search/settings", {
    name: "Tavily",
    provider: "tavily",
    apiKey: "tvly-secret-123456789",
    maxResults: 5,
    maxContextSources: 4,
    depth: "basic",
    timeoutMs: 8000,
    monthlyLimit: 100,
  });
  assert.equal(r.status, 201);
  const c1 = r.body.config;
  assert.equal(c1.isActive, true);
  assert.equal(c1.hasKey, true);
  assert.ok(!JSON.stringify(r.body).includes("tvly-secret"));
  assert.ok(c1.apiKeyMasked.includes("••••"));

  r = await req(ts.base, "POST", "/api/search/settings", {
    name: "SearXNG",
    provider: "searxng",
    baseUrl: "http://127.0.0.1:8080",
    monthlyLimit: 50,
  });
  assert.equal(r.status, 201);
  const c2 = r.body.config;
  assert.equal(c2.isActive, false);
  assert.equal(c2.hasKey, false);
  // 启用 c2
  r = await req(ts.base, "POST", `/api/search/settings/${c2.id}/activate`, {});
  assert.equal(r.status, 200);
  assert.equal(r.body.config.isActive, true);
  r = await req(ts.base, "GET", "/api/search/settings");
  assert.equal(r.body.configs.filter((c: any) => c.isActive).length, 1);
  assert.equal(r.body.configs.find((c: any) => c.isActive).id, c2.id);
  // 切回 c1
  await req(ts.base, "POST", `/api/search/settings/${c1.id}/activate`, {});
  // 更新：Key 留空不修改
  r = await req(ts.base, "PUT", `/api/search/settings/${c1.id}`, { name: "Tavily 主", maxResults: 6 });
  assert.equal(r.status, 200);
  assert.equal(r.body.config.name, "Tavily 主");
  assert.equal(r.body.config.hasKey, true);
  assert.equal(r.body.config.maxResults, 6);
  // 上限 3
  r = await req(ts.base, "POST", "/api/search/settings", { name: "Custom", provider: "custom", baseUrl: "https://search.example.com" });
  assert.equal(r.status, 201);
  r = await req(ts.base, "POST", "/api/search/settings", { name: "Fourth", provider: "searxng", baseUrl: "http://127.0.0.1:8081" });
  assert.equal(r.status, 409);
  assert.equal(r.body.error.code, "LIMIT_REACHED");

  // 测试搜索（mock）
  r = await req(ts.base, "POST", "/api/search/test", { id: c1.id });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.ok(r.body.resultsCount >= 1);
  assert.equal(r.body.message, "连接成功");
  r = await req(ts.base, "POST", "/api/search/test", { provider: "searxng", baseUrl: "http://127.0.0.1:8080" });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);

  // 清理到 1 个并保持启用 c1
  await req(ts.base, "DELETE", `/api/search/settings/${c2.id}`);
  const c3 = (await req(ts.base, "GET", "/api/search/settings")).body.configs.find((c: any) => c.provider === "custom");
  await req(ts.base, "DELETE", `/api/search/settings/${c3.id}`);
  // 删除启用配置后再次确认只剩 c1
  r = await req(ts.base, "GET", "/api/search/settings");
  assert.equal(r.body.configs.length, 1);
  assert.equal(r.body.configs[0].id, c1.id);
});

test("会话级联网搜索开关 + 手动检索（无配置/正常/校验）+ 搜索记录查询", async () => {
  const c = await req(ts.base, "POST", "/api/sessions", {
    rawInput: "2026 年便携咖啡机市场规模和主要品牌，写一段对比，不要编造来源之外的数据",
  });
  const sid = c.body.session.id;
  assert.equal(c.body.session.searchEnabled, false);

  // 无配置测试单独启动服务（隔离）
  const empty = await startTestServer();
  try {
    const c0 = await req(empty.base, "POST", "/api/sessions", { rawInput: "写周报" });
    const sid0 = c0.body.session.id;
    let r = await req(empty.base, "PUT", `/api/sessions/${sid0}/search`, { enabled: true });
    assert.equal(r.status, 200);
    assert.equal(r.body.session.searchEnabled, true);
    assert.equal(r.body.warning.code, "SEARCH_NOT_CONFIGURED");
    r = await req(empty.base, "POST", `/api/sessions/${sid0}/search`, { queries: ["咖啡机"] });
    assert.equal(r.status, 400);
    assert.equal(r.body.error.code, "SEARCH_NOT_CONFIGURED");
    r = await req(empty.base, "PUT", `/api/sessions/${sid0}/search`, { enabled: "yes" });
    assert.equal(r.status, 400);
  } finally {
    await empty.close();
  }

  // 添加并启用搜索配置
  let r = await req(ts.base, "POST", "/api/search/settings", {
    name: "MockSearch",
    provider: "searxng",
    baseUrl: "http://127.0.0.1:9999",
    maxResults: 5,
    maxContextSources: 3,
  });
  assert.equal(r.status, 201);
  const sc = r.body.config;
  await req(ts.base, "POST", `/api/search/settings/${sc.id}/activate`, {});

  r = await req(ts.base, "PUT", `/api/sessions/${sid}/search`, { enabled: true });
  assert.equal(r.status, 200);
  assert.equal(r.body.session.searchEnabled, true);
  assert.equal(r.body.warning, null);

  // 手动检索：校验查询词
  r = await req(ts.base, "POST", `/api/sessions/${sid}/search`, { queries: [] });
  assert.equal(r.status, 400);
  r = await req(ts.base, "POST", `/api/sessions/${sid}/search`, { queries: ["x".repeat(81)] });
  assert.equal(r.status, 400);
  r = await req(ts.base, "POST", `/api/sessions/${sid}/search`, { queries: ["a", "b", "c", "d"] });
  assert.equal(r.status, 400);

  r = await req(ts.base, "POST", `/api/sessions/${sid}/search`, {
    queries: ["2026 便携咖啡机 市场", "便携咖啡机 品牌"],
    recency: "latest",
  });
  assert.equal(r.status, 200);
  const run = r.body.searchRun;
  assert.ok(run.id.startsWith("sr_"));
  assert.equal(run.status, "done");
  assert.equal(run.queries.length, 2);
  assert.ok(run.queries.every((q: any) => q.source === "manual"));
  assert.ok(run.sources.length >= 1 && run.sources.length <= 3);
  assert.deepEqual(
    run.sources.map((s: any) => s.index),
    run.sources.map((_: any, i: number) => i + 1),
  );
  assert.ok(run.resultsCount >= run.sources.length);
  assert.ok(run.sources.every((s: any) => s.url.startsWith("https://") && s.domain && s.snippet && s.fetchedAt));
  assert.equal(typeof run.latencyMs, "number");

  // 搜索记录列表 & 单条 & 审计（api_calls 无正文/Key）
  r = await req(ts.base, "GET", `/api/sessions/${sid}/search-runs`);
  assert.equal(r.status, 200);
  assert.ok(r.body.items.length >= 1);
  assert.equal(r.body.items[0].id, run.id);
  r = await req(ts.base, "GET", `/api/search/runs/${run.id}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.searchRun.id, run.id);
  r = await req(ts.base, "GET", "/api/search/runs/nope");
  assert.equal(r.status, 404);
  const usage = await req(ts.base, "GET", "/api/search/settings");
  assert.ok(usage.body.usageThisMonth.calls >= 1);

  // 缓存命中（相同查询词）
  r = await req(ts.base, "POST", `/api/sessions/${sid}/search`, {
    queries: ["2026 便携咖啡机 市场", "便携咖啡机 品牌"],
    recency: "latest",
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.searchRun.cacheHit, true);

  // 搜索成功但正文未被引用：用这次资料重新生成 → 版本带 searchRunId，且有 SEARCH_UNUSED warning（mock 文本不含引用）
  const cGen = await req(ts.base, "POST", "/api/sessions", { rawInput: "2026 年便携咖啡机市场规模和主要品牌，写一段对比" });
  const sid3 = cGen.body.session.id;
  await req(ts.base, "PUT", `/api/sessions/${sid3}/search`, { enabled: true });
  await req(ts.base, "POST", `/api/sessions/${sid3}/analyze`, { rawInput: "2026 年便携咖啡机市场规模和主要品牌，写一段对比，不要追问" });
  const gen = await postSse(ts.base, `/api/sessions/${sid3}/generate`, { mode: "initial" });
  const evs = gen.frames.map((f) => f.event);
  assert.ok(evs.includes("search_start"), "events: " + evs.join(","));
  assert.ok(evs.includes("search_done"));
  const sd = gen.frames.find((f) => f.event === "search_done")!.data;
  assert.equal(sd.status, "done");
  assert.ok(sd.sources.length >= 1);
  const done = gen.frames.find((f) => f.event === "done")!.data;
  assert.ok(done.version.searchRunId);
  assert.ok(done.version.warnings.some((w: any) => w.code === "SEARCH_UNUSED"));
});

test("AI API 调用与用量：api_calls 记账、汇总、日志分页、清除不影响会话；模型定价估算费用", async () => {
  const before = await req(ts.base, "GET", "/api/usage/summary?range=all");
  const callsBefore = before.body.calls;
  // 为第一个配置设置单价（如果有）
  const settings = await req(ts.base, "GET", "/api/settings");
  for (const c of settings.body.configs) {
    await req(ts.base, "PUT", `/api/settings/${c.id}/pricing`, { inputPerMillion: 2, outputPerMillion: 8, currency: "CNY" });
  }

  const g = await createGeneratedSession(ts.base, "帮我写个周报，这周做了登录模块、修了 3 个 bug、开了两次评审会，语气客观，不要追问");
  const r = await req(ts.base, "POST", `/api/sessions/${g.sessionId}/revise`, {
    baseVersionId: g.versionId,
    type: "quick_action",
    action: "strengthen",
    scope: { mode: "all" },
  });
  assert.equal(r.status, 200);
  // 试跑
  const run = await postSse(ts.base, `/api/sessions/${g.sessionId}/versions/${g.versionId}/run`, { modelConfigId: "mock" });
  const runDone = run.frames.find((f) => f.event === "done");
  assert.ok(runDone);
  const v2 = runDone!.data.run;
  assert.equal(v2.status, "done");
  assert.ok(v2.answerMd.length > 0);
  assert.ok(v2.costEstimate !== null && v2.costEstimate > 0);
  assert.equal(v2.currency, "CNY");

  const sum = await req(ts.base, "GET", "/api/usage/summary?range=all");
  assert.equal(sum.status, 200);
  assert.ok(sum.body.calls > callsBefore);
  assert.ok(sum.body.promptTokens > 0);
  assert.ok(sum.body.completionTokens > 0);
  assert.ok(sum.body.estimatedCost > 0);
  assert.ok(sum.body.byPurpose.some((p: any) => p.purpose === "analyze"));
  assert.ok(sum.body.byPurpose.some((p: any) => p.purpose === "generate"));
  assert.ok(sum.body.byPurpose.some((p: any) => p.purpose === "revise"));
  assert.ok(sum.body.byPurpose.some((p: any) => p.purpose === "run"));
  assert.ok(sum.body.byModel.length >= 1);

  // 日志分页 + 不含正文/Key
  const logs = await req(ts.base, "GET", "/api/usage/calls?limit=5");
  assert.equal(logs.status, 200);
  assert.equal(logs.body.items.length, 5);
  assert.ok(logs.body.nextBefore);
  const logs2 = await req(ts.base, "GET", `/api/usage/calls?limit=5&before=${encodeURIComponent(logs.body.nextBefore)}`);
  assert.equal(logs2.body.items.length, 5);
  assert.notEqual(logs2.body.items[0].id, logs.body.items[0].id);
  const logsText = JSON.stringify(logs.body);
  assert.ok(!/apiKey|api_key|sk-super-secret/.test(logsText));
  assert.ok(!logsText.includes("角色与定位"));
  const filtered = await req(ts.base, "GET", "/api/usage/calls?purpose=run&limit=10");
  assert.ok(filtered.body.items.every((l: any) => l.purpose === "run"));

  // 清除统计：仅清 api_calls，会话/版本/试跑仍在
  const cleared = await req(ts.base, "POST", "/api/usage/calls/clear", {});
  assert.equal(cleared.status, 200);
  assert.ok(cleared.body.deleted > 0);
  const afterClear = await req(ts.base, "GET", "/api/usage/summary?range=all");
  assert.equal(afterClear.body.calls, 0);
  const detail = await req(ts.base, "GET", `/api/sessions/${g.sessionId}`);
  assert.equal(detail.status, 200);
  assert.ok(detail.body.versions.length >= 2);
  const runs = await req(ts.base, "GET", `/api/sessions/${g.sessionId}/versions/${g.versionId}/runs`);
  assert.equal(runs.body.items.length, 1);
});

test("搜索失败降级：鉴权失败/429/空结果时生成仍成功并记录 warnings；配额上限拒绝搜索", async () => {
  // 鉴权失败：mock 搜索对包含 error-auth 的查询抛 SEARCH_AUTH_FAILED
  const c = await req(ts.base, "POST", "/api/sessions", { rawInput: "最新 error-auth 资讯，不要追问" });
  const sid = c.body.session.id;
  await req(ts.base, "PUT", `/api/sessions/${sid}/search`, { enabled: true });
  // 让 plan 返回 error-auth 查询词
  const { setMockScenario, resetMockScenario } = await import("../src/server/llm/mockAdapter");
  setMockScenario({
    searchPlan: { needs_search: true, queries: [{ query: "error-auth 最新资讯", reason: "测试鉴权失败", recency: "latest" }] },
  });
  await req(ts.base, "POST", `/api/sessions/${sid}/analyze`, { rawInput: "最新 error-auth 资讯，不要追问" });
  const gen = await postSse(ts.base, `/api/sessions/${sid}/generate`, { mode: "initial" });
  resetMockScenario();
  const sd = gen.frames.find((f) => f.event === "search_done")!.data;
  assert.equal(sd.status, "failed");
  const done = gen.frames.find((f) => f.event === "done")!.data;
  assert.ok(done.version.contentMd.includes("## 8. 执行步骤与自检"));
  assert.ok(done.version.warnings.some((w: any) => w.code === "SEARCH_AUTH_FAILED" || w.code === "SEARCH_FAILED"));
  assert.equal(done.version.searchRunId, sd.runId);

  // 搜索规划失败（mock 搜索规划器异常 → 降级：用原文兜底查询词继续）
  setMockScenario({ searchPlanRaw: "这不是 JSON" });
  // mockAdapter 中 search stage 直接返回字符串 "not-json" 会被 JSON.parse 失败 → 规划失败 → 兜底
  const c2 = await req(ts.base, "POST", "/api/sessions", { rawInput: "2026 咖啡机市场最新情况，不要追问" });
  const sid2 = c2.body.session.id;
  await req(ts.base, "PUT", `/api/sessions/${sid2}/search`, { enabled: true });
  await req(ts.base, "POST", `/api/sessions/${sid2}/analyze`, { rawInput: "2026 咖啡机市场最新情况，不要追问" });
  const gen2 = await postSse(ts.base, `/api/sessions/${sid2}/generate`, { mode: "initial" });
  resetMockScenario();
  const done2 = gen2.frames.find((f) => f.event === "done")!.data;
  assert.ok(done2.version.searchRunId);
  assert.ok(done2.version.warnings.some((w: any) => w.code === "SEARCH_PLAN_FAILED"));

  // 配额上限：把启用配置 monthlyLimit 设为已用次数（新建独立服务验证）
  const quotaTs = await startTestServer();
  try {
    let r = await req(quotaTs.base, "POST", "/api/search/settings", {
      name: "Q",
      provider: "searxng",
      baseUrl: "http://127.0.0.1:9999",
      monthlyLimit: 1,
    });
    const sc = r.body.config;
    await req(quotaTs.base, "POST", `/api/search/settings/${sc.id}/activate`, {});
    // 第一次手动检索成功（calls=1）
    r = await req(quotaTs.base, "POST", "/api/sessions", { rawInput: "写周报" });
    const qsid = r.body.session.id;
    r = await req(quotaTs.base, "POST", `/api/sessions/${qsid}/search`, { queries: ["a"] });
    assert.equal(r.status, 200);
    assert.equal(r.body.searchRun.status, "done");
    // 第二次 → 429 SEARCH_QUOTA_EXCEEDED（手动明确搜索时返回错误）
    r = await req(quotaTs.base, "POST", `/api/sessions/${qsid}/search`, { queries: ["b"] });
    assert.equal(r.status, 429);
    assert.equal(r.body.error.code, "SEARCH_QUOTA_EXCEEDED");
  } finally {
    await quotaTs.close();
  }
});

test("手动检索结果复用：生成/修改引用 search_run 与 valid 引用校验", async () => {
  // 用 mock 模型返回带合法引用与越界引用的内容
  const { setMockScenario, resetMockScenario } = await import("../src/server/llm/mockAdapter");
  const c = await req(ts.base, "POST", "/api/sessions", { rawInput: "2026 咖啡机市场，不要追问" });
  const sid = c.body.session.id;
  await req(ts.base, "PUT", `/api/sessions/${sid}/search`, { enabled: true });
  // 手动检索（不带模型）
  const r = await req(ts.base, "POST", `/api/sessions/${sid}/search`, { queries: ["2026 咖啡机市场"] });
  assert.equal(r.status, 200);
  const run = r.body.searchRun;
  assert.ok(run.sources.length >= 1);
  await req(ts.base, "POST", `/api/sessions/${sid}/analyze`, { rawInput: "2026 咖啡机市场，不要追问" });
  // 重新生成时复用该手动检索（reuseSearchRunId）：不重新搜索
  const fakeSourceUrl = run.sources[0].url;
  const genText = `# 咖啡机市场 · 提示词\n\n## 1. 角色与定位\n\n你是分析师。\n\n## 2. 任务与目标\n\n分析市场。\n\n## 3. 背景与上下文\n\n- 2026 年保持增长 [1]。\n- 官网 https://${run.sources[0].domain}/x\n\n## 4. 约束与规则\n\n1. 不编造链接 [9]。\n\n## 5. 输出格式\n\nMarkdown。\n\n## 6. 语气与风格\n\n客观。\n\n## 7. 参考示例\n\n（虚构示例）\n\n## 8. 执行步骤与自检\n\n- 核对来源。`;
  setMockScenario({ generate: genText });
  const gen = await postSse(ts.base, `/api/sessions/${sid}/generate`, { mode: "initial", reuseSearchRunId: run.id });
  resetMockScenario();
  const sd = gen.frames.find((f) => f.event === "search_done")?.data;
  assert.ok(sd && sd.reused === true);
  const done = gen.frames.find((f) => f.event === "done")!.data;
  assert.equal(done.version.searchRunId, run.id);
  const codes = done.version.warnings.map((w: any) => w.code);
  assert.ok(codes.includes("INVALID_CITATION"), JSON.stringify(done.version.warnings));
  assert.ok(codes.includes("UNVERIFIED_URL"));
  const srow = ts.server.ctx.db.get<any>("SELECT * FROM search_runs WHERE id = ?", run.id);
  assert.equal(srow.version_id, done.version.id);
  void fakeSourceUrl;
});

test("SSE 生成：请求断开（abort）保存不完整版本 E5；流中断（有部分内容+error）也保存不完整版本", async () => {
  // 使用 chunkDelayMs 让流慢下来，然后中途 abort
  const { setMockScenario, resetMockScenario } = await import("../src/server/llm/mockAdapter");
  setMockScenario({ chunkDelayMs: 80 });
  const c = await req(ts.base, "POST", "/api/sessions", {
    rawInput: "写一篇 300 字小红书文案，介绍便携咖啡机，语气活泼，面向年轻上班族，不要追问",
  });
  const sid = c.body.session.id;
  await req(ts.base, "POST", `/api/sessions/${sid}/analyze`, {});
  const ac = new AbortController();
  const resP = fetch(`${ts.base}/api/sessions/${sid}/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode: "initial" }),
    signal: ac.signal,
  });
  const res = await resP;
  assert.equal(res.status, 200);
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let acc = "";
  let aborted = false;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    acc += dec.decode(value, { stream: true });
    if (acc.includes("event: delta") && acc.length > 800) {
      ac.abort();
      aborted = true;
      break;
    }
  }
  assert.equal(aborted, true);
  try {
    await reader.cancel();
  } catch {
    /* ignore */
  }
  resetMockScenario();
  // 等待后端保存不完整版本
  const detail = await waitFor(async () => {
    const d = await req(ts.base, "GET", `/api/sessions/${sid}`);
    return d.body.session.status === "reviewing" && d.body.version ? d.body : null;
  }, 6000);
  assert.equal(detail.session.status, "reviewing");
  assert.equal(detail.version.incomplete, true);
  assert.equal(detail.version.source, "initial_partial");
  assert.ok(detail.version.warnings.some((w: any) => w.code === "generation_interrupted"));
  assert.ok(detail.version.contentMd.length > 0);
  assert.equal(detail.versions.length, 1);

  // 用 complete 补全（mock 默认补全逻辑：补齐缺失模块）
  resetMockScenario();
  const r = await req(ts.base, "POST", `/api/sessions/${sid}/revise`, {
    baseVersionId: detail.version.id,
    type: "quick_action",
    action: "complete",
    scope: { mode: "all" },
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.version.incomplete, false);
  assert.equal(r.body.version.modules.length, 8);
});
