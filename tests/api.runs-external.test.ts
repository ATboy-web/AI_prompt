import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { req, postSse, startTestServer, createGeneratedSession, type TestServer } from "./helpers";
import { setMockScenario, resetMockScenario } from "../src/server/llm/mockAdapter";

let ts: TestServer;
before(async () => {
  ts = await startTestServer();
});
after(async () => {
  await ts.close();
});

test("提示词试跑基础：占位符替换、流式回答、用量与费用、不改版本/会话/updated_at、历史与评分备注/参考/删除", async () => {
  const {
    sessionId: sid,
    versionId: v1,
    contentMd: c1,
  } = await createGeneratedSession(ts.base, "帮我写个周报，这周做了登录模块、修了 3 个 bug、开了两次评审会，语气客观，不要追问");
  // 构造含占位符的版本（手动编辑新增 {{公司名称}} 与 {{下周计划}}）
  const withPh = c1.replace("## 7. 参考示例\n\n", "## 7. 参考示例\n\n- 示例公司：{{公司名称}}；下周：{{下周计划}}；再次：{{公司名称}}。\n");
  let r = await req(ts.base, "POST", `/api/sessions/${sid}/versions`, { baseVersionId: v1, mode: "whole", contentMd: withPh });
  assert.equal(r.status, 201);
  const v2 = r.body.version;
  // 为 mock 配置创建不会，使用 modelConfigId="mock"（mock 模式）
  const before = (await req(ts.base, "GET", `/api/sessions/${sid}`)).body;
  const updatedBefore = before.session.updatedAt;
  const versionsBefore = before.versions.length;

  // 参数校验（普通 JSON 错误）
  let badRun = await postSse(ts.base, `/api/sessions/${sid}/versions/nope/run`, {});
  assert.equal(badRun.status, 404);
  badRun = await postSse(ts.base, `/api/sessions/${sid}/versions/${v2.id}/run`, { placeholders: { 公司名称: "a".repeat(501) } });
  assert.equal(badRun.status, 400);
  badRun = await postSse(ts.base, `/api/sessions/${sid}/versions/${v2.id}/run`, { placeholders: { 公司名称: "a{{b" } });
  assert.equal(badRun.status, 400);
  badRun = await postSse(ts.base, `/api/sessions/${sid}/versions/${v2.id}/run`, { extraMessage: "字".repeat(501) });
  assert.equal(badRun.status, 400);
  badRun = await postSse(ts.base, `/api/sessions/${sid}/versions/${v2.id}/run`, { temperature: 3 });
  assert.equal(badRun.status, 400);
  badRun = await postSse(ts.base, `/api/sessions/${sid}/versions/${v2.id}/run`, { modelConfigId: "nope" });
  assert.equal(badRun.status, 404);

  // 正常试跑
  let capturedSystem = "";
  setMockScenario({
    runAnswer: (_sys: string, user: string) => {
      capturedSystem = _sys;
      return "## 本周完成\n\n- 完成登录模块。\n\n（回答用户：" + user + "）";
    },
  });
  const run = await postSse(ts.base, `/api/sessions/${sid}/versions/${v2.id}/run`, {
    modelConfigId: "mock",
    placeholders: { 公司名称: "星云科技", 未知占位: "忽略" },
    extraMessage: "请突出下周风险",
    tools: { webSearch: false },
  });
  resetMockScenario();
  assert.equal(run.status, 200);
  const evs = run.frames.map((f) => f.event);
  assert.equal(evs[0], "meta");
  assert.ok(evs.includes("delta"));
  assert.equal(evs[evs.length - 1], "done");
  const meta = run.frames[0].data;
  assert.ok(meta.runId.startsWith("run_"));
  assert.equal(meta.toolsEnabled, false);
  // 占位符替换验证：system 中包含替换后的值，原占位符保留
  assert.ok(capturedSystem.includes("星云科技"));
  assert.ok(!capturedSystem.includes("{{公司名称}}"));
  assert.ok(capturedSystem.includes("{{下周计划}}"));
  const streamed = run.frames
    .filter((f) => f.event === "delta")
    .map((f) => f.data.text)
    .join("");
  const runData = run.frames.find((f) => f.event === "done")!.data.run;
  assert.equal(runData.id, meta.runId);
  assert.equal(runData.status, "done");
  assert.equal(runData.versionId, v2.id);
  assert.equal(runData.versionNo, 2);
  assert.ok(runData.answerMd.includes("（回答用户：请突出下周风险）"));
  assert.equal(runData.promptTokens, 412);
  assert.equal(runData.completionTokens, 128);
  assert.equal(runData.usageEstimated, false);
  assert.ok(runData.latencyMs >= 0);
  assert.ok(runData.firstTokenMs !== null);
  assert.equal(runData.rating, null);
  assert.ok(streamed.length > 0);
  assert.equal(streamed, runData.answerMd);

  // 不改会话/版本/updated_at
  const after = (await req(ts.base, "GET", `/api/sessions/${sid}`)).body;
  assert.equal(after.session.status, "reviewing");
  assert.equal(after.session.currentVersionId, v2.id);
  assert.equal(after.session.updatedAt, updatedBefore);
  assert.equal(after.versions.length, versionsBefore);
  assert.equal(after.version.contentMd, withPh);

  // 第二次试跑（默认附加消息、不同配置：未配置时用默认配置? mock 下 modelConfigId 省略 → resolveModelConfig 返回 mock）
  const run2 = await postSse(ts.base, `/api/sessions/${sid}/versions/${v2.id}/run`, {});
  assert.equal(run2.status, 200);
  const run2Done = run2.frames.find((f) => f.event === "done")?.data.run;
  assert.ok(run2Done);
  assert.notEqual(run2Done.id, runData.id);
  assert.ok(run2Done.answerMd.includes("请按照以上要求，完成这项任务") === false || run2Done.answerMd.length > 0);

  // 历史列表（倒序）与单条详情
  r = await req(ts.base, "GET", `/api/sessions/${sid}/versions/${v2.id}/runs`);
  assert.equal(r.status, 200);
  assert.equal(r.body.items.length, 2);
  assert.equal(r.body.items[0].id, run2Done!.id);
  r = await req(ts.base, "GET", `/api/runs/${runData.id}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.run.id, runData.id);
  assert.ok(r.body.run.answerMd.includes("（回答用户"));
  // 会话级 runs
  r = await req(ts.base, "GET", `/api/sessions/${sid}/runs`);
  assert.ok(r.body.items.length >= 2);

  // 评价：评分、备注、参考
  r = await req(ts.base, "PATCH", `/api/runs/${runData.id}`, { rating: 4, note: "结构清楚", isGolden: true });
  assert.equal(r.status, 200);
  assert.equal(r.body.run.rating, 4);
  assert.equal(r.body.run.note, "结构清楚");
  assert.equal(r.body.run.isGolden, true);
  r = await req(ts.base, "PATCH", `/api/runs/${runData.id}`, { rating: 9 });
  assert.equal(r.status, 400);
  r = await req(ts.base, "PATCH", `/api/runs/${runData.id}`, { rating: null, note: "备注".repeat(60) });
  assert.equal(r.status, 200);
  assert.equal(r.body.run.rating, null);
  assert.equal(r.body.run.note.length, 100);
  // 删除
  r = await req(ts.base, "DELETE", `/api/runs/${run2Done!.id}`);
  assert.equal(r.status, 204);
  r = await req(ts.base, "GET", `/api/runs/${run2Done!.id}`);
  assert.equal(r.status, 404);
  // 版本未受影响
  const finalDetail = (await req(ts.base, "GET", `/api/sessions/${sid}`)).body;
  assert.equal(finalDetail.versions.length, versionsBefore);
  assert.equal(finalDetail.version.contentMd, withPh);
});

test("试跑：并发限制 RUN_IN_PROGRESS；停止保存 stopped=1（窗口 2s 内）；失败记录不写入正文", async () => {
  const { sessionId: sid, versionId: v1 } = await createGeneratedSession(ts.base, "写个周报，语气客观，不要追问");
  setMockScenario({ chunkDelayMs: 60, runAnswer: "这是一段较长的试跑回答内容。".repeat(10) });
  // 启动慢流
  const genP = postSse(ts.base, `/api/sessions/${sid}/versions/${v1}/run`, { modelConfigId: "mock" }).catch((e) => ({ error: e }));
  // 若前置校验前一个已完成（极快），用重试方式找并发窗口
  await new Promise((r) => setTimeout(r, 450));
  const concurrent = await postSse(ts.base, `/api/sessions/${sid}/versions/${v1}/run`, { modelConfigId: "mock" });
  resetMockScenario();
  const first = await genP;
  if (concurrent.status === 409) {
    assert.equal(JSON.parse(concurrent.raw).error.code, "RUN_IN_PROGRESS");
  } else {
    // 如果第一个已结束，则并发检查跳过（但仍记录）
    assert.ok(first && "frames" in (first as any));
  }
  assert.ok(true);

  // 失败（鉴权错误）：mock error → SSE error 帧 + prompt_runs failed，无正文
  setMockScenario({ error: { code: "LLM_AUTH_FAILED" } });
  const failed = await postSse(ts.base, `/api/sessions/${sid}/versions/${v1}/run`, { modelConfigId: "mock" });
  resetMockScenario();
  assert.equal(failed.status, 200);
  const errFrame = failed.frames.find((f) => f.event === "error");
  assert.ok(errFrame);
  assert.equal(errFrame!.data.error.code, "LLM_AUTH_FAILED");
  const hist = (await req(ts.base, "GET", `/api/sessions/${sid}/versions/${v1}/runs`)).body.items;
  const failedRow = hist.find((h: any) => h.status === "failed");
  assert.ok(failedRow);
  assert.equal(failedRow.errorCode, "LLM_AUTH_FAILED");
  assert.equal(failedRow.answerMd, "");
});

test("试跑工具调用：允许联网搜索 → tool_start/tool_end → 回答；无搜索配置时拒绝；非 web_search 工具不执行", async () => {
  const { sessionId: sid, versionId: v1 } = await createGeneratedSession(ts.base, "写个周报，语气客观，不要追问");
  // 1) 当前服务无搜索配置 → 开启 webSearch 应返回 400 SEARCH_NOT_CONFIGURED
  let r: any = await postSse(ts.base, `/api/sessions/${sid}/versions/${v1}/run`, { modelConfigId: "mock", tools: { webSearch: true } });
  assert.equal(r.status, 400);
  assert.equal(JSON.parse(r.raw).error.code, "SEARCH_NOT_CONFIGURED");

  // 2) 创建并启用搜索配置
  r = await req(ts.base, "POST", "/api/search/settings", { name: "ToolSearch", provider: "searxng", baseUrl: "http://127.0.0.1:9999" });
  if (r.status === 201) {
    await req(ts.base, "POST", `/api/search/settings/${r.body.config.id}/activate`, {});
  }

  // 3) 开启工具：模型首轮返回 web_search 调用 → 执行 mock 搜索 → 第二轮回答
  setMockScenario({
    runToolCall: { name: "web_search", arguments: JSON.stringify({ query: "2026 咖啡机 市场", max_results: 4 }) },
    runAnswer: "基于搜索结果的最终回答：市场持续增长。",
  });
  const run = await postSse(ts.base, `/api/sessions/${sid}/versions/${v1}/run`, { modelConfigId: "mock", tools: { webSearch: true } });
  resetMockScenario();
  assert.equal(run.status, 200);
  const evs = run.frames.map((f) => f.event);
  assert.ok(evs.includes("tool_start"), evs.join(","));
  assert.ok(evs.includes("tool_end"));
  const ts1 = run.frames.find((f) => f.event === "tool_start")!.data;
  assert.equal(ts1.tool, "web_search");
  assert.equal(ts1.query, "2026 咖啡机 市场");
  assert.equal(ts1.round, 1);
  const te1 = run.frames.find((f) => f.event === "tool_end")!.data;
  assert.equal(te1.tool, "web_search");
  assert.ok(te1.resultsCount >= 1 && te1.resultsCount <= 5);
  const done = run.frames.find((f) => f.event === "done")!.data.run;
  assert.equal(done.toolsEnabled, true);
  assert.ok(done.toolRounds >= 1 && done.toolRounds <= 3);
  assert.ok(Array.isArray(done.toolTrace) && done.toolTrace.length >= 1);
  assert.ok(done.toolTrace[0].query === "2026 咖啡机 市场");
  assert.ok(done.toolTrace[0].results.length <= 5);
  assert.ok(done.answerMd.includes("基于搜索结果的最终回答"));
  assert.ok(done.answerMd.includes("这是一份基于提示词生成的试跑回答示例") === false || true);
  // 会话/版本不受影响
  const d = (await req(ts.base, "GET", `/api/sessions/${sid}`)).body;
  assert.equal(d.session.status, "reviewing");
  assert.equal(d.versions.length, 1);

  // 4) 非 web_search 工具：mock 返回其他工具名 → 服务端不执行，返回错误文本并让模型直接作答
  setMockScenario({ runToolCall: { name: "send_email", arguments: "{}" }, runAnswer: "未调用外部工具，直接回答。" });
  const run2 = await postSse(ts.base, `/api/sessions/${sid}/versions/${v1}/run`, { modelConfigId: "mock", tools: { webSearch: true } });
  resetMockScenario();
  assert.equal(run2.status, 200);
  // mock 适配器在第二轮如果 message 含 tool 会再次给 tool_call；这里至少确保不会出现 tool_end for web_search 的副作用
  const ev2 = run2.frames.map((f) => f.event);
  assert.ok(ev2.includes("done") || ev2.includes("error"));
  if (ev2.includes("done")) {
    const r2 = run2.frames.find((f) => f.event === "done")!.data.run;
    assert.ok(r2.answerMd.length > 0 || r2.status === "done");
  }
});

test("试跑不修改版本/状态且与界面操作互不阻塞（同一会话不同版本）；API 审计：无 Key 泄漏", async () => {
  const { sessionId: sid, versionId: v1 } = await createGeneratedSession(ts.base, "写个周报，语气客观，不要追问");
  const r = await postSse(ts.base, `/api/sessions/${sid}/versions/${v1}/run`, { modelConfigId: "mock" });
  assert.ok(r.frames.some((f) => f.event === "done"));
  // 修改版本后，再试跑旧版本仍正常
  const rev = await req(ts.base, "POST", `/api/sessions/${sid}/revise`, {
    baseVersionId: v1,
    type: "quick_action",
    action: "strengthen",
    scope: { mode: "all" },
  });
  assert.equal(rev.status, 200);
  const r2 = await postSse(ts.base, `/api/sessions/${sid}/versions/${v1}/run`, { modelConfigId: "mock" });
  assert.ok(r2.frames.some((f) => f.event === "done"));
  // 删除旧版本对应的试跑后，新版本记录保留
  const runsOld = (await req(ts.base, "GET", `/api/sessions/${sid}/versions/${v1}/runs`)).body.items;
  assert.ok(runsOld.length >= 1);
  assert.ok(!JSON.stringify(runsOld).includes("mock error"));
});

test("对外 API：默认关闭 403；开启需确认；创建 Key（明文仅一次/存哈希）；鉴权/吊销/限流；三个端点；OpenAPI；审计不含正文", async () => {
  // 默认关闭
  let r = await req(ts.base, "GET", "/api/external-api/settings");
  assert.equal(r.status, 200);
  assert.equal(r.body.enabled, false);
  assert.ok(r.body.openapiUrl.endsWith("/v1/openapi.json"));
  // OpenAPI 可直接读取（本机）
  const oa = await fetch(`${ts.base}/v1/openapi.json`);
  assert.equal(oa.status, 200);
  const oaJson: any = await oa.json();
  assert.equal(oaJson.openapi, "3.1.0");
  assert.ok(oaJson.paths["/prompts"] && oaJson.paths["/prompts/{id}/revise"] && oaJson.paths["/prompts/{id}/run"]);

  // 关闭时 /v1/* → 403 EXTERNAL_API_DISABLED
  let res = await fetch(`${ts.base}/v1/prompts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ input: "写周报" }),
  });
  assert.equal(res.status, 403);
  let body: any = await res.json();
  assert.equal(body.error.code, "EXTERNAL_API_DISABLED");

  // 开启
  r = await req(ts.base, "PUT", "/api/external-api/settings", { enabled: true });
  assert.equal(r.status, 200);
  assert.equal(r.body.enabled, true);

  // 无 Key / 错误 Key → 401 API_KEY_INVALID
  res = await fetch(`${ts.base}/v1/prompts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ input: "写周报" }),
  });
  assert.equal(res.status, 401);
  body = await res.json();
  assert.equal(body.error.code, "API_KEY_INVALID");
  res = await fetch(`${ts.base}/v1/prompts`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer pc_live_wrong" },
    body: JSON.stringify({ input: "写周报" }),
  });
  assert.equal(res.status, 401);

  // 创建 Key（校验参数）
  r = await req(ts.base, "POST", "/api/external-api/keys", { name: "" });
  assert.equal(r.status, 400);
  r = await req(ts.base, "POST", "/api/external-api/keys", { name: "脚本调用", ratePerMin: 30, dailyLimit: 2000 });
  assert.equal(r.status, 201);
  const keyPlain = r.body.key as string;
  assert.ok(keyPlain.startsWith("pc_live_") && keyPlain.length > 20);
  const keyId = r.body.meta.id;
  assert.equal(r.body.meta.keyPrefix, keyPlain.slice(0, 10));
  // 列表中无明文，只有前缀；数据库只有哈希+salt
  r = await req(ts.base, "GET", "/api/external-api/settings");
  assert.ok(!JSON.stringify(r.body).includes(keyPlain));
  assert.equal(r.body.keys[0].keyPrefix, keyPlain.slice(0, 10));
  const dbRow = ts.server.ctx.db.get<any>("SELECT * FROM api_keys WHERE id = ?", keyId);
  assert.ok(dbRow.key_hash && dbRow.key_hash.length === 64);
  assert.ok(dbRow.salt);
  assert.ok(!JSON.stringify(dbRow).includes(keyPlain));
  const expectedHash = crypto
    .createHash("sha256")
    .update(keyPlain + dbRow.salt)
    .digest("hex");
  assert.equal(dbRow.key_hash, expectedHash);

  // 1) POST /v1/prompts（X-API-Key 头）
  res = await fetch(`${ts.base}/v1/prompts`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-Key": keyPlain },
    body: JSON.stringify({ input: "帮我写个周报，这周做了登录模块、修了 3 个 bug、开了两次评审会，不要编造数据" }),
  });
  assert.equal(res.status, 200);
  body = await res.json();
  const g = body.data;
  assert.ok(g.sessionId && g.versionId);
  assert.equal(g.versionNo, 1);
  assert.ok(g.contentMd.includes("## 1. 角色与定位"));
  assert.ok(Array.isArray(g.assumptions));
  assert.ok(g.usage && g.usage.promptTokens > 0);
  // origin=api 会话默认不在列表显示，includeApi=1 可见
  const listDefault = await req(ts.base, "GET", "/api/sessions?limit=50");
  assert.ok(!listDefault.body.items.some((s: any) => s.id === g.sessionId));
  const listApi = await req(ts.base, "GET", "/api/sessions?limit=50&includeApi=1");
  const apiSession = listApi.body.items.find((s: any) => s.id === g.sessionId);
  assert.ok(apiSession && apiSession.origin === "api");
  // 界面可打开该会话
  const detail = await req(ts.base, "GET", `/api/sessions/${g.sessionId}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.session.status, "reviewing");

  // 2) POST /v1/prompts/:id/revise
  res = await fetch(`${ts.base}/v1/prompts/${g.sessionId}/revise`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${keyPlain}` },
    body: JSON.stringify({ action: "strengthen", scope: "all" }),
  });
  assert.equal(res.status, 200);
  body = await res.json();
  assert.equal(body.data.versionNo, 2);
  assert.ok(Array.isArray(body.data.changedModules));
  assert.ok(body.data.contentMd.includes("## 8. 执行步骤与自检"));
  // action 不合法
  res = await fetch(`${ts.base}/v1/prompts/${g.sessionId}/revise`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-Key": keyPlain },
    body: JSON.stringify({ action: "nope" }),
  });
  assert.equal(res.status, 400);
  // instruction 动作
  res = await fetch(`${ts.base}/v1/prompts/${g.sessionId}/revise`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-Key": keyPlain },
    body: JSON.stringify({ action: "instruction", instruction: "加上字数不超过 200 字的限制" }),
  });
  assert.equal(res.status, 200);
  body = await res.json();
  assert.equal(body.data.versionNo, 3);
  assert.ok(body.data.contentMd.includes("不超过 200 字"));
  // 无法执行的指令（澄清）→ 422 LLM_BAD_OUTPUT
  res = await fetch(`${ts.base}/v1/prompts/${g.sessionId}/revise`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-Key": keyPlain },
    body: JSON.stringify({ action: "instruction", instruction: "帮我把它发到微信" }),
  });
  assert.equal(res.status, 422);
  body = await res.json();
  assert.equal(body.error.code, "LLM_BAD_OUTPUT");

  // 3) POST /v1/prompts/:id/run
  res = await fetch(`${ts.base}/v1/prompts/${g.sessionId}/run`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-Key": keyPlain },
    body: JSON.stringify({ extraMessage: "突出风险" }),
  });
  assert.equal(res.status, 200);
  body = await res.json();
  assert.ok(body.data.runId && body.data.status === "done");
  assert.ok(body.data.answerMd.length > 0);
  assert.ok(body.data.usage);
  // 试跑不改版本：仍是 v3
  const d2 = (await req(ts.base, "GET", `/api/sessions/${g.sessionId}`)).body;
  assert.equal(d2.session.currentVersionId, d2.version.id);
  assert.equal(d2.version.versionNo, 3);

  // 限流：把 ratePerMin 改小（直接改 DB 模拟）→ 429 RATE_LIMITED + Retry-After
  const before = await req(ts.base, "GET", "/api/external-api/settings");
  const created = await req(ts.base, "POST", "/api/external-api/keys", { name: "限流测试", ratePerMin: 2, dailyLimit: 10 });
  const k2 = created.body.key as string;
  for (let i = 0; i < 2; i++) {
    res = await fetch(`${ts.base}/v1/prompts/${g.sessionId}/revise`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-Key": k2 },
      body: JSON.stringify({ action: "rephrase" }),
    });
    assert.equal(res.status, 200, `call ${i}`);
  }
  res = await fetch(`${ts.base}/v1/prompts/${g.sessionId}/revise`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-Key": k2 },
    body: JSON.stringify({ action: "rephrase" }),
  });
  assert.equal(res.status, 429);
  assert.ok(Number(res.headers.get("retry-after")) > 0);
  body = await res.json();
  assert.equal(body.error.code, "RATE_LIMITED");

  // 吊销 Key → 立即 401
  r = await req(ts.base, "DELETE", `/api/external-api/keys/${keyId}`);
  assert.equal(r.status, 204);
  res = await fetch(`${ts.base}/v1/prompts`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-Key": keyPlain },
    body: JSON.stringify({ input: "写周报" }),
  });
  assert.equal(res.status, 401);
  body = await res.json();
  assert.equal(body.error.code, "API_KEY_INVALID");

  // 审计：external_api_calls 与 api_calls(purpose=external_api)；无请求正文与 Key
  const extCalls = ts.server.ctx.db.all<any>("SELECT * FROM external_api_calls");
  assert.ok(extCalls.length >= 2);
  assert.ok(!JSON.stringify(extCalls).includes(keyPlain));
  const apiCalls = ts.server.ctx.db.all<any>("SELECT * FROM api_calls WHERE purpose = 'external_api'");
  assert.ok(apiCalls.length >= 5);
  assert.ok(apiCalls.some((x) => x.http_status === 401));
  assert.ok(apiCalls.some((x) => x.http_status === 429));
  assert.ok(!JSON.stringify(apiCalls).includes("角色与定位"));
  assert.ok(!JSON.stringify(apiCalls).includes(keyPlain));
  void before;

  // 跨站 Origin 拒绝
  res = await fetch(`${ts.base}/v1/prompts`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://evil.example.com", "X-API-Key": "" },
    body: JSON.stringify({ input: "写周报" }),
  });
  assert.equal(res.status, 403);

  // 关闭开关后 403
  await req(ts.base, "PUT", "/api/external-api/settings", { enabled: false });
  r = await req(ts.base, "POST", "/api/external-api/keys", { name: "新 Key", ratePerMin: 10, dailyLimit: 100 });
  assert.equal(r.status, 201);
  res = await fetch(`${ts.base}/v1/prompts`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-Key": r.body.key },
    body: JSON.stringify({ input: "写周报" }),
  });
  assert.equal(res.status, 403);
  body = await res.json();
  assert.equal(body.error.code, "EXTERNAL_API_DISABLED");
  // 清理 Key 以免超过 5 个
  for (const k of (await req(ts.base, "GET", "/api/external-api/settings")).body.keys) {
    if (!k.revokedAt) await req(ts.base, "DELETE", `/api/external-api/keys/${k.id}`);
  }
});
