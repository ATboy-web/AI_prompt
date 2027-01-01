import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startServer, type RunningServer } from "../src/server/index";
import { req, postSse, type JsonRes } from "./helpers";

// 不使用 MOCK_LLM=1 的普通服务（等价于真实打包版默认行为）：完全不配置任何模型/API Key
let srv: RunningServer;
let base = "";
let dataDir = "";

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "pc-offline-"));
  srv = await startServer({
    host: "127.0.0.1",
    port: 0,
    dataDir,
    publicDir: "",
    templatesDir: path.join(process.cwd(), "src/server/templates"),
    logLevel: "error",
    mockLlm: false,
    mockSearch: false,
    autoSeedLibrary: true,
  });
  base = srv.url;
});

after(async () => {
  await srv.close();
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

test("离线可用：完全未配置模型/API Key → 分析、生成、修改、试跑、词库全部可用（内置离线引擎）", async () => {
  // 0) 首次启动自动装载内置词库（600+ 条：10 条内置示例 + 150 条精编模板 + 开源语料）：启动后异步装载，轮询等待完成
  const waitStart = Date.now();
  let lib = await req(base, "GET", "/api/library?limit=1");
  while (lib.body.stats.total < 600 && Date.now() - waitStart < 12000) {
    await new Promise((r) => setTimeout(r, 120));
    lib = await req(base, "GET", "/api/library?limit=1");
  }
  assert.equal(lib.status, 200);
  assert.ok(lib.body.stats.total >= 600, `total=${lib.body.stats.total}（应自动装载内置词库）`);
  // 10 大分类下均应有内置条目
  const byCat = new Map<string, number>((lib.body.stats.byCategory ?? []).map((c: any) => [c.category, c.count]));
  for (const cat of [
    "writing",
    "coding",
    "analysis",
    "design",
    "translation",
    "learning",
    "business",
    "roleplay",
    "productivity",
    "general",
  ]) {
    assert.ok((byCat.get(cat) ?? 0) >= 15, `分类 ${cat} 内置条目不足：${byCat.get(cat)}`);
  }

  // 1) 设置中确实没有任何模型配置
  let r: JsonRes<any> = await req(base, "GET", "/api/settings");
  assert.equal(r.status, 200);
  assert.equal(r.body.configs.length, 0);

  // 2) 创建会话并分析：不配置模型也能完成分析（无需 API Key）
  r = await req(base, "POST", "/api/sessions", {
    rawInput: "帮我写个周报，这周做了登录模块、修了 3 个 bug、开了两次评审会，不要编造数据，不要追问",
  });
  assert.equal(r.status, 201);
  const sid = r.body.session.id;
  r = await req(base, "POST", `/api/sessions/${sid}/analyze`, {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.analysis && r.body.brief);
  // 需要追问时全部跳过 → 进入 ready
  let round = r.body.session.clarifyRound || 1;
  let decision = r.body.analysis.decision;
  while (decision === "ask" && round <= 2) {
    const qs = (await req(base, "GET", `/api/sessions/${sid}`)).body.currentAnalysis.questions;
    const ans = await req(base, "POST", `/api/sessions/${sid}/answers`, {
      round,
      answers: qs.map((q: any) => ({ questionId: q.id, kind: "skip" })),
    });
    assert.equal(ans.status, 200, JSON.stringify(ans.body));
    decision = ans.body.decision;
    round++;
    if (decision !== "ask") break;
  }
  const detail0 = await req(base, "GET", `/api/sessions/${sid}`);
  assert.equal(detail0.body.session.status, "ready");

  // 3) 生成：SSE 返回 8 模块提示词，不报 LLM_NOT_CONFIGURED
  const gen = await postSse(base, `/api/sessions/${sid}/generate`, { mode: "initial" });
  assert.equal(gen.status, 200);
  assert.ok(!gen.raw.includes("LLM_NOT_CONFIGURED"));
  const done = gen.frames.find((f) => f.event === "done");
  assert.ok(done, "应收到 done 帧");
  const v1 = done!.data.version;
  assert.equal(v1.versionNo, 1);
  assert.equal(v1.modules.length, 8);
  assert.ok(v1.contentMd.includes("## 1. 角色与定位"));
  assert.ok(v1.contentMd.includes("## 8. 执行步骤与自检"));
  // 版本不引用不存在的 llm_configs 外键（写 null）
  assert.ok(v1.modelConfigId === null || typeof v1.modelConfigId === "string");

  // 4) 修改：快捷操作可用
  r = await req(base, "POST", `/api/sessions/${sid}/revise`, {
    baseVersionId: v1.id,
    type: "quick_action",
    action: "strengthen",
    scope: { mode: "all" },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.decision, "applied");
  const v2 = r.body.version;
  assert.equal(v2.versionNo, 2);
  // 5) 试跑：未配置模型也可用内置离线引擎试跑
  const run = await postSse(base, `/api/sessions/${sid}/versions/${v2.id}/run`, {});
  assert.equal(run.status, 200);
  assert.ok(
    run.frames.some((f) => f.event === "done"),
    run.raw.slice(0, 300),
  );
  const runDone = run.frames.find((f) => f.event === "done")!.data.run;
  assert.equal(runDone.status, "done");
  assert.ok(runDone.answerMd.length > 0);

  // 6) 多模型回归（默认模型/离线引擎）也可用
  r = await req(base, "POST", `/api/sessions/${sid}/versions/${v2.id}/regression`, { repeats: 1 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.items.length >= 1);

  // 7) 词库检索内置语料（不联网）
  r = await req(base, "GET", "/api/library?q=" + encodeURIComponent("周报") + "&limit=10");
  assert.equal(r.status, 200);
  assert.ok(r.body.total >= 1);
});

test("离线模式对外 API：未配置真实模型时仍可通过内置离线引擎生成", async () => {
  await req(base, "PUT", "/api/external-api/settings", { enabled: true });
  const r = await req(base, "POST", "/api/external-api/keys", { name: "离线脚本", ratePerMin: 30, dailyLimit: 2000 });
  assert.equal(r.status, 201);
  const key = r.body.key;
  const res = await fetch(`${base}/v1/prompts`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({ input: "帮我写一份产品发布会的开场致辞，时长 3 分钟，面向媒体与合作伙伴，语气正式，不要追问" }),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body.data.contentMd.includes("## 1. 角色与定位"));
});
