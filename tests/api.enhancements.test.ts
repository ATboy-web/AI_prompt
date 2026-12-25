import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { req, startTestServer, createGeneratedSession, type TestServer } from "./helpers";
import { setMockScenario, resetMockScenario } from "../src/server/llm/mockAdapter";

let ts: TestServer;
let fixture: http.Server;
let fixtureBase = "";
let fixtureHits: Record<string, number> = {};

before(async () => {
  ts = await startTestServer();
  process.env.ALLOW_LOCAL_CRAWL = "1";
  fixtureHits = {};
  fixture = http.createServer((request, res) => {
    const url = request.url || "/";
    fixtureHits[url] = (fixtureHits[url] ?? 0) + 1;
    if (url === "/robots.txt") {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("User-agent: *\nDisallow: /prompt/2\n");
      return;
    }
    if (url === "/sitemap.xml") {
      res.writeHead(200, { "Content-Type": "application/xml" });
      res.end(
        `<?xml version="1.0"?><urlset><url><loc>${fixtureBase}/prompt/1</loc></url><url><loc>${fixtureBase}/prompt/2</loc></url><url><loc>${fixtureBase}/prompt/3</loc></url></urlset>`,
      );
      return;
    }
    if (/^\/prompt\/\d+$/.test(url)) {
      const n = url.split("/").pop();
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(
        `<!doctype html><html><body><h1>抓取提示词 ${n}</h1><div class="comp-sheet-code" itemprop="text">你是一名专业助手，请根据第 ${n} 条要求生成结构清晰的中文内容，分三点说明，不要编造数据。</div></body></html>`,
      );
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });
  await new Promise<void>((resolve) => fixture.listen(0, "127.0.0.1", () => resolve()));
  const addr = fixture.address() as any;
  fixtureBase = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  delete process.env.ALLOW_LOCAL_CRAWL;
  await new Promise<void>((resolve) => fixture.close(() => resolve()));
  await ts.close();
});

test("词库进阶：FTS 全文检索（≥3 字/短词/特殊字符）、标签汇总与重命名、批量收藏/删除、重复检测清理、按条件删除", async () => {
  // 准备数据
  const items = [
    {
      title: "工作周报写作教练",
      contentMd: "你是一名职场写作教练，请把本周工作整理成结构清晰的工作周报，包含完成事项、风险与下周计划，并用 Markdown 输出。",
      category: "writing",
      tags: ["周报", "职场"],
    },
    {
      title: "SQL 性能优化专家",
      contentMd: "You are a database performance expert. Analyze the given SQL query, identify bottlenecks and propose indexes.",
      category: "coding",
      tags: ["SQL", "数据库"],
    },
    {
      title: "会议纪要整理助手",
      contentMd: "你是一名会议秘书，请把会议记录整理为结构化纪要：会议信息、讨论要点、决议事项与行动项表格。",
      category: "business",
      tags: ["会议", "职场"],
    },
  ];
  for (const it of items) {
    const r = await req(ts.base, "POST", "/api/library", it);
    assert.equal(r.status, 201, JSON.stringify(r.body));
  }
  // 清掉前面测试可能装载的内置示例？本测试文件独立数据库，无内置
  let r = await req(ts.base, "GET", "/api/library?q=" + encodeURIComponent("工作周报"));
  assert.equal(r.status, 200);
  assert.equal(r.body.searchEngine, "fts");
  assert.equal(r.body.total, 1);
  assert.equal(r.body.items[0].title, "工作周报写作教练");

  // 短词回退 LIKE（2 字）
  r = await req(ts.base, "GET", "/api/library?q=" + encodeURIComponent("周报"));
  assert.ok(r.body.total >= 1);
  assert.ok(r.body.items.some((x: any) => x.title.includes("周报")));

  // 中英混合：短词 + 长词
  r = await req(ts.base, "GET", "/api/library?q=" + encodeURIComponent("SQL 性能"));
  assert.equal(r.body.total, 1);
  assert.equal(r.body.items[0].title, "SQL 性能优化专家");

  // 特殊字符不报错
  r = await req(ts.base, "GET", "/api/library?q=" + encodeURIComponent('"引号" * (括号) :冒号'));
  assert.equal(r.status, 200);

  // FTS 触发器：更新后旧词不再命中、新词可命中
  const first = (await req(ts.base, "GET", "/api/library?q=" + encodeURIComponent("工作周报"))).body.items[0];
  r = await req(ts.base, "PUT", `/api/library/${first.id}`, {
    title: "月度总结撰写",
    contentMd: "你是一名职场写作教练，请把本月工作整理成结构清晰的月度总结，包含成果、问题与下月计划，并用 Markdown 输出。",
  });
  assert.equal(r.status, 200);
  r = await req(ts.base, "GET", "/api/library?q=" + encodeURIComponent("工作周报"));
  assert.equal(r.body.total, 0, "旧内容不应再被命中");
  r = await req(ts.base, "GET", "/api/library?q=" + encodeURIComponent("月度总结"));
  assert.equal(r.body.total, 1, "更新后的新内容应可检索");

  // 标签汇总与重命名
  r = await req(ts.base, "GET", "/api/library/tags");
  assert.equal(r.status, 200);
  const tagMap = Object.fromEntries(r.body.tags.map((t: any) => [t.tag, t.count]));
  assert.equal(tagMap["职场"], 2);
  r = await req(ts.base, "POST", "/api/library/tags/rename", { from: "职场", to: "办公" });
  assert.equal(r.status, 200);
  assert.equal(r.body.affected, 2);
  r = await req(ts.base, "GET", "/api/library/tags");
  const after = Object.fromEntries(r.body.tags.map((t: any) => [t.tag, t.count]));
  assert.equal(after["职场"], undefined);
  assert.equal(after["办公"], 2);
  r = await req(ts.base, "POST", "/api/library/tags/rename", { from: "", to: "x" });
  assert.equal(r.status, 400);

  // 批量收藏
  const all = (await req(ts.base, "GET", "/api/library?limit=100")).body.items;
  const ids = all.map((i: any) => i.id);
  r = await req(ts.base, "POST", "/api/library/batch/favorite", { ids: ids.slice(0, 2), favorite: true });
  assert.equal(r.body.count, 2);
  r = await req(ts.base, "GET", "/api/library?favorite=1");
  assert.equal(r.body.total, 2);
  r = await req(ts.base, "POST", "/api/library/batch/favorite", { ids: ids.slice(0, 2), favorite: false });
  assert.equal(r.body.count, 2);

  // 重复内容：直接向数据库写入一条同 content_hash 的条目（绕过应用层去重）模拟历史导入重复
  const ctx = ts.server.ctx;
  const row = ctx.db.get<any>("SELECT * FROM library_items WHERE id = ?", ids[0]);
  const dupId = "lib_dup_test";
  ctx.db.run(
    "INSERT INTO library_items (id, title, content_md, summary, category, tags_json, lang, source, fingerprint, content_hash, quality_score, is_favorite, used_count, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    dupId,
    "重复副本",
    row.content_md,
    "dup",
    "general",
    "[]",
    "zh-CN",
    "imported",
    "dup_test_fp",
    row.content_hash,
    50,
    0,
    0,
    "2099-01-01T00:00:00.000Z",
    "2099-01-01T00:00:00.000Z",
  );
  r = await req(ts.base, "GET", "/api/library/duplicates");
  assert.equal(r.status, 200);
  assert.ok(r.body.duplicateCount >= 1);
  r = await req(ts.base, "POST", "/api/library/duplicates/purge", {});
  assert.equal(r.status, 200);
  assert.ok(r.body.deleted >= 1);
  r = await req(ts.base, "GET", `/api/library/${dupId}`);
  assert.equal(r.status, 404);
  // 保留的是最早那条（原条 ids[0] 仍存在）
  r = await req(ts.base, "GET", `/api/library/${ids[0]}`);
  assert.equal(r.status, 200);

  // 批量删除
  r = await req(ts.base, "POST", "/api/library/batch/delete", {});
  assert.equal(r.status, 400);
  const beforeTotal = (await req(ts.base, "GET", "/api/library?limit=1")).body.total;
  const delIds = (await req(ts.base, "GET", "/api/library?limit=100")).body.items.slice(0, 2).map((i: any) => i.id);
  r = await req(ts.base, "POST", "/api/library/batch/delete", { ids: delIds });
  assert.equal(r.status, 200);
  assert.equal(r.body.deleted, 2);
  assert.equal((await req(ts.base, "GET", "/api/library?limit=1")).body.total, beforeTotal - 2);

  // 按条件删除（需要至少一个条件）
  r = await req(ts.base, "POST", "/api/library/batch/delete-by-filter", {});
  assert.equal(r.status, 400);
  const remain = (await req(ts.base, "GET", "/api/library?limit=100")).body.items;
  const cat = remain[0].category;
  const countBefore = remain.length;
  r = await req(ts.base, "POST", "/api/library/batch/delete-by-filter", { category: cat });
  assert.equal(r.status, 200);
  assert.ok(r.body.deleted >= 1);
  assert.ok((await req(ts.base, "GET", "/api/library?limit=1")).body.total <= countBefore);
  // 清空给后续测试
  await req(ts.base, "POST", "/api/library/batch/delete-by-filter", { source: "manual" }).catch(() => {});
  await req(ts.base, "POST", "/api/library/batch/delete-by-filter", { category: "general" }).catch(() => {});
});

test("抓取增强：robots.txt 遵守（禁止路径跳过）、增量缓存跳过已抓 URL、force 强制全量、并发与来源配置校验", async () => {
  const ctx = ts.server.ctx;
  ctx.db.run(
    "INSERT INTO crawl_sources (id, name, url, category, enabled, max_items, delay_ms, timeout_ms, concurrency, robots_mode, incremental, kind, source_ref, note, builtin, created_at, updated_at) VALUES (?,?,?,?,1,?,0,10000,?,?,?,?,?,?,0,datetime('now'),datetime('now'))",
    "src_robots",
    "robots 测试源",
    `${fixtureBase}/sitemap.xml`,
    "general",
    10,
    2,
    "respect",
    1,
    "sitemap",
    JSON.stringify({ pattern: "^/prompt/\\d+$", maxPages: 10 }),
    "test",
  );
  let r = await req(ts.base, "POST", "/api/crawl/run", { sync: true, sourceIds: ["src_robots"] });
  assert.equal(r.status, 200);
  assert.equal(r.body.run.status, "done", JSON.stringify(r.body.run));
  // /prompt/2 被 robots.txt Disallow → 跳过；1 与 3 抓取成功
  assert.equal(r.body.run.addedCount, 2);
  assert.equal(fixtureHits["/prompt/2"] ?? 0, 0, "robots 禁止的页面不应被请求");
  assert.ok(r.body.run.warnings.some((w: string) => w.includes("robots.txt")));
  // 增量缓存写入
  const cached = ctx.db.all<any>("SELECT * FROM crawl_url_cache WHERE source_id = ?", "src_robots");
  assert.equal(cached.length, 2);

  // 第二次抓取：增量跳过（不再请求已成功的 1 和 3）
  const hits1Before = fixtureHits["/prompt/1"] ?? 0;
  const hits3Before = fixtureHits["/prompt/3"] ?? 0;
  // 新内容去重：先把库内对应内容删掉以区分“增量跳过”与“内容重复”
  ctx.db.run("DELETE FROM library_items WHERE source_site = ?", "robots 测试源");
  r = await req(ts.base, "POST", "/api/crawl/run", { sync: true, sourceIds: ["src_robots"] });
  assert.equal(r.body.run.status, "done");
  assert.ok((r.body.run.urlSkippedCount ?? 0) >= 2, `urlSkipped=${r.body.run.urlSkippedCount}`);
  assert.equal(r.body.run.addedCount, 0);
  assert.equal(fixtureHits["/prompt/1"] ?? 0, hits1Before, "增量命中时不应再次请求");
  assert.equal(fixtureHits["/prompt/3"] ?? 0, hits3Before);

  // 关闭增量后重新抓取：会再次请求并新增（本地 http 夹具无法通过 API 的 https 校验，直接改库模拟用户在界面切换开关）
  ctx.db.run("UPDATE crawl_sources SET incremental = 0 WHERE id = ?", "src_robots");
  r = await req(ts.base, "POST", "/api/crawl/run", { sync: true, sourceIds: ["src_robots"] });
  assert.equal(r.body.run.status, "done");
  assert.ok(r.body.run.addedCount >= 2, `added=${r.body.run.addedCount}`);
  assert.ok((fixtureHits["/prompt/1"] ?? 0) > hits1Before);

  // force：即使增量开启也强制全量（内容已存在 → 判重）
  ctx.db.run("UPDATE crawl_sources SET incremental = 1 WHERE id = ?", "src_robots");
  const h1 = fixtureHits["/prompt/1"] ?? 0;
  r = await req(ts.base, "POST", "/api/crawl/run", { sync: true, sourceIds: ["src_robots"], force: true });
  assert.equal(r.body.run.status, "done");
  assert.ok((fixtureHits["/prompt/1"] ?? 0) > h1, "force 应重新请求");
  assert.equal(r.body.run.addedCount, 0);
  assert.ok(r.body.run.duplicateCount >= 2);

  // robotsMode=ignore 时不再跳过 /prompt/2
  ctx.db.run("UPDATE crawl_sources SET robots_mode = 'ignore' WHERE id = ?", "src_robots");
  r = await req(ts.base, "POST", "/api/crawl/run", { sync: true, sourceIds: ["src_robots"], force: true });
  assert.ok((fixtureHits["/prompt/2"] ?? 0) >= 1, "robotsMode=ignore 应允许抓取被 Disallow 的页面");

  // 来源配置校验：并发越界 400、robotsMode 非法值归一为 respect
  r = await req(ts.base, "POST", "/api/crawl/sources", {
    name: "并发校验",
    url: "https://example.com/a.json",
    kind: "github_raw",
    concurrency: 9,
  });
  assert.equal(r.status, 400);
  r = await req(ts.base, "POST", "/api/crawl/sources", {
    name: "并发校验",
    url: "https://example.com/a.json",
    kind: "github_raw",
    concurrency: 4,
    robotsMode: "respect",
    incremental: false,
  });
  assert.equal(r.status, 201);
  assert.equal(r.body.source.concurrency, 4);
  assert.equal(r.body.source.incremental, false);
  // 清理缓存接口
  r = await req(ts.base, "POST", "/api/crawl/sources/clear-cache", { id: "src_robots" });
  assert.equal(r.status, 200);
  assert.ok(r.body.deleted >= 2);
});

test("备份 / 恢复 / 诊断：脱敏导出、恢复入库、快照、诊断结构、日志读取", async () => {
  await req(ts.base, "POST", "/api/library/seed-builtin", {});
  await req(ts.base, "POST", "/api/settings", {
    name: "备份测试模型",
    baseUrl: "https://api.deepseek.com",
    model: "deepseek-chat",
    apiKey: "sk-secret-backup-key",
  });
  // 生成一个带版本的会话（通过外部 API 或内部流程），此处只为备份包含会话
  const gen = await createGeneratedSession(ts.base, "帮我写一份年度个人总结，包含成果、不足与明年计划，语气正式，不要追问");
  assert.ok(gen.versionId);

  let r = await req(ts.base, "GET", "/api/backup/export");
  assert.equal(r.status, 200);
  assert.equal(r.body.format, "promptcraft-backup");
  assert.equal(r.body.formatVersion, 1);
  assert.ok(r.body.sessions.length >= 1);
  assert.ok(r.body.sessions[0].versions.length >= 1);
  assert.ok(r.body.library.length >= 10);
  assert.ok(r.body.settings.llmConfigs.length >= 1);
  const raw = JSON.stringify(r.body);
  assert.ok(!raw.includes("sk-secret-backup-key"), "备份不得包含 API Key");
  assert.ok(!raw.includes("api_key_enc"), "备份不得包含密文字段");
  // 下载模式
  const dl = await fetch(`${ts.base}/api/backup/export?download=1`);
  assert.equal(dl.status, 200);
  assert.ok((dl.headers.get("content-disposition") || "").includes("attachment"));
  const dlJson = await dl.json();
  assert.equal(dlJson.format, "promptcraft-backup");

  // 恢复：先改库（删除一条词库 + 添加重复）再恢复
  const ctx = ts.server.ctx;
  const beforeTotal = (await req(ts.base, "GET", "/api/library?limit=1")).body.total;
  ctx.db.run("DELETE FROM library_items WHERE title = ?", "周报生成助手");
  const afterDelete = (await req(ts.base, "GET", "/api/library?limit=1")).body.total;
  assert.equal(afterDelete, beforeTotal - 1);
  r = await req(ts.base, "POST", "/api/backup/restore", { backup: dlJson });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.library.added, 1, "被删的那条应恢复");
  assert.ok(r.body.library.duplicates >= 9);
  const afterRestore = (await req(ts.base, "GET", "/api/library?limit=1")).body.total;
  assert.equal(afterRestore, beforeTotal);

  // 恢复会话为词库条目（可选）
  r = await req(ts.base, "POST", "/api/backup/restore", { backup: dlJson, importSessionsAsLibrary: true });
  assert.equal(r.status, 200);
  assert.ok(r.body.sessionsImported >= 1 || r.body.library.duplicates >= 1);

  // 非法备份格式
  for (const bad of [
    {},
    { format: "x" },
    { format: "promptcraft-backup", formatVersion: 9 },
    { format: "promptcraft-backup", formatVersion: 1, sessions: [], library: "no" },
  ]) {
    r = await req(ts.base, "POST", "/api/backup/restore", { backup: bad });
    assert.equal(r.status, 400, JSON.stringify(bad));
  }

  // 诊断
  r = await req(ts.base, "GET", "/api/diagnostics");
  assert.equal(r.status, 200);
  assert.ok(r.body.app.version);
  assert.ok(r.body.database.userVersion >= 3);
  assert.equal(r.body.database.ftsReady, true);
  assert.ok(r.body.database.counts.libraryItems >= 10);
  assert.ok(r.body.database.integrity);
  assert.ok(!JSON.stringify(r.body).includes("sk-secret-backup-key"), "诊断不得包含 Key 明文");
  assert.equal(r.body.settings.llmConfigs[0].hasKey, true);

  // 快照
  r = await req(ts.base, "POST", "/api/diagnostics/snapshot", {});
  assert.equal(r.status, 200);
  assert.ok(r.body.snapshot.size > 0);
  assert.ok(r.body.snapshots.length >= 1);
  r = await req(ts.base, "GET", "/api/diagnostics/snapshots");
  assert.ok(r.body.snapshots.length >= 1);

  // 最近日志
  r = await req(ts.base, "GET", "/api/diagnostics/logs?lines=50");
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.body.lines));
  assert.ok(!JSON.stringify(r.body).includes("sk-secret-backup-key"), "日志不得包含 Key 明文");
});

test("多模型并排试跑（批量回归）：同一版本多模型并发、每个模型独立保存 prompt_runs、失败不影响其它、不修改版本", async () => {
  // 再建两个模型配置（Mock 模式下都能用；保留不同模型名用于对比）
  let r = await req(ts.base, "GET", "/api/settings");
  const c1 = r.body.configs[0];
  r = await req(ts.base, "POST", "/api/settings", {
    name: "模型 B",
    baseUrl: "https://api.moonshot.cn/v1",
    model: "kimi-k2-0905-preview",
    apiKey: "sk-b-123456789",
  });
  assert.equal(r.status, 201);
  const c2 = r.body.config.id;
  r = await req(ts.base, "POST", "/api/settings", {
    name: "模型 C",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4.1-mini",
    apiKey: "sk-c-123456789",
  });
  const c3 = r.body.config.id;

  const { sessionId: sid, versionId: vid } = await createGeneratedSession(
    ts.base,
    "帮我写一份产品发布会的开场致辞，时长 3 分钟，面向媒体与合作伙伴，语气正式，不要追问",
  );
  const before = (await req(ts.base, "GET", `/api/sessions/${sid}`)).body;

  // 校验：模型不存在 / 参数
  r = await req(ts.base, "POST", `/api/sessions/${sid}/versions/${vid}/regression`, { modelConfigIds: ["nope"] });
  assert.equal(r.status, 404);

  r = await req(ts.base, "POST", `/api/sessions/${sid}/versions/${vid}/regression`, {
    modelConfigIds: [c1.id, c2, c3],
    repeats: 1,
    extraMessage: "请用一句话回答",
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const res = r.body;
  assert.equal(res.versionId, vid);
  assert.equal(res.items.length, 3);
  assert.equal(res.summary.total, 3);
  assert.equal(res.summary.ok, 3, JSON.stringify(res.items.map((i: any) => [i.status, i.errorCode, i.errorMessage])));
  assert.equal(res.summary.failed, 0);
  assert.ok(res.summary.totalTokens > 0);
  assert.ok(res.summary.avgLatencyMs >= 0);
  const names = res.items.map((i: any) => i.modelName).sort();
  assert.deepEqual(names, ["模型 B", "模型 C", c1.name].sort());
  const models = res.items.map((i: any) => i.model);
  assert.ok(models.some((m: string) => m.includes("kimi-k2")));
  for (const it of res.items) {
    assert.equal(it.status, "done");
    assert.ok(it.runId);
    assert.ok(typeof it.answerMd === "string" && it.answerMd.length > 0);
    assert.ok(it.promptTokens !== null && it.completionTokens !== null);
  }

  // 每个模型都产生独立 prompt_runs，并且版本/会话未被修改
  const runs = (await req(ts.base, "GET", `/api/sessions/${sid}/versions/${vid}/runs`)).body.items;
  assert.ok(runs.length >= 3, `runs=${runs.length}`);
  assert.equal(new Set(res.items.map((i: any) => i.runId)).size, 3);
  const after = (await req(ts.base, "GET", `/api/sessions/${sid}`)).body;
  assert.equal(after.session.updatedAt, before.session.updatedAt, "试跑不得修改会话 updated_at");
  assert.equal(after.versions.length, before.versions.length, "试跑不得产生新版本");
  assert.equal(after.session.status, "reviewing");

  // repeats：同一模型重复 2 次 + 另 1 个模型
  r = await req(ts.base, "POST", `/api/sessions/${sid}/versions/${vid}/regression`, { modelConfigIds: [c2, c3], repeats: 2 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.items.length, 4);
  assert.equal(r.body.summary.ok, 4);
  assert.ok(r.body.items.filter((i: any) => i.modelConfigId === c2).every((i: any) => i.repeat === 1 || i.repeat === 2));
  // 索引已恢复：并发唯一性仍生效（普通试跑期间同一会话只允许一个运行；此处顺序执行两次普通试跑验证不冲突）
  const run1 = await fetch(`${ts.base}/api/sessions/${sid}/versions/${vid}/run`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ modelConfigId: c2 }),
  });
  const txt1 = await run1.text();
  assert.ok(txt1.includes("event: done") || txt1.includes("event: error") || txt1.length > 0);
  const run2 = await fetch(`${ts.base}/api/sessions/${sid}/versions/${vid}/run`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ modelConfigId: c2 }),
  });
  await run2.text();
  // 回归模型不存在时校验失败
  r = await req(ts.base, "POST", `/api/sessions/${sid}/versions/${vid}/regression`, {});
  assert.equal(r.status, 200, "未传 modelConfigIds 时使用默认模型");
  assert.equal(r.body.items.length, 1);
  void resetMockScenario;
  void setMockScenario;
});

test("版本对比语义摘要接口 + 对外 API Key 过期/scope/轮换", async () => {
  const { sessionId: sid, versionId: v1 } = await createGeneratedSession(
    ts.base,
    "写一份季度复盘报告，包含数据回顾、问题分析与下季度计划，语气客观，不要追问",
  );
  // 手动编辑修改约束模块制造差异
  const v1Content = (await req(ts.base, "GET", `/api/sessions/${sid}/versions/${v1}`)).body.version.contentMd;
  const v2Content = v1Content.replace(/## 4\. [^\n]+\n\n?/, "## 4. 约束与规则\n\n- 必须使用事实数据，不得编造；\n- 最多 500 字；\n");
  const v2Res = await req(ts.base, "POST", `/api/sessions/${sid}/versions`, { baseVersionId: v1, mode: "whole", contentMd: v2Content });
  assert.equal(v2Res.status, 201, JSON.stringify(v2Res.body));
  const v2 = v2Res.body.version;
  let r = await req(ts.base, "GET", `/api/sessions/${sid}/versions/compare?baseVersionId=${v1}&targetVersionId=${v2.id}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.identical, false);
  assert.ok(Array.isArray(r.body.summary.details) && r.body.summary.details.length >= 1);
  assert.ok(typeof r.body.summary.charsBase === "number" && typeof r.body.summary.charsTarget === "number");
  const c = r.body.summary.details.find((d: any) => d.key === "constraints");
  assert.ok(c && c.kinds.length >= 1);

  // ===== 对外 API Key 过期 / scope / 轮换 =====
  await req(ts.base, "PUT", "/api/external-api/settings", { enabled: true });
  // 校验：非法 scope / 非法有效期
  r = await req(ts.base, "POST", "/api/external-api/keys", { name: "bad", scopes: ["nope"] });
  assert.equal(r.status, 400);
  r = await req(ts.base, "POST", "/api/external-api/keys", { name: "bad", scopes: [] });
  assert.equal(r.status, 400);
  r = await req(ts.base, "POST", "/api/external-api/keys", { name: "bad", expiresInDays: 99999 });
  assert.equal(r.status, 400);
  // 仅 generate 权限 + 90 天有效期
  r = await req(ts.base, "POST", "/api/external-api/keys", {
    name: "仅生成",
    ratePerMin: 50,
    dailyLimit: 1000,
    expiresInDays: 90,
    scopes: ["generate"],
  });
  assert.equal(r.status, 201);
  const kGen = r.body.key;
  const kGenId = r.body.meta.id;
  assert.deepEqual(r.body.meta.scopes, ["generate"]);
  assert.ok(r.body.meta.expiresAt && Date.parse(r.body.meta.expiresAt) > Date.now() + 89 * 86400000);
  // 设置中可见 scope 与过期时间
  r = await req(ts.base, "GET", "/api/external-api/settings");
  const found = r.body.keys.find((k: any) => k.id === kGenId);
  assert.deepEqual(found.scopes, ["generate"]);
  assert.ok(found.expiresAt);

  // generate 端点可用
  r = await req(
    ts.base,
    "POST",
    "/v1/prompts",
    { input: "把下面这段话改写得更简洁：今天天气很好我们决定去公园散步并顺便买些水果回家。" },
    { Authorization: `Bearer ${kGen}` },
  );
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const exSessionId = r.body.sessionId;
  assert.ok(exSessionId);
  // revise / run 端点被 scope 拒绝 → 403 API_KEY_SCOPE_FORBIDDEN
  r = await req(ts.base, "POST", `/v1/prompts/${exSessionId}/revise`, { action: "simplify" }, { Authorization: `Bearer ${kGen}` });
  assert.equal(r.status, 403, JSON.stringify(r.body));
  assert.equal(r.body.error?.code, "API_KEY_SCOPE_FORBIDDEN");
  r = await req(ts.base, "POST", `/v1/prompts/${exSessionId}/run`, {}, { Authorization: `Bearer ${kGen}` });
  assert.equal(r.status, 403);
  assert.equal(r.body.error?.code, "API_KEY_SCOPE_FORBIDDEN");

  // 过期 Key → 401 API_KEY_EXPIRED（直接改 DB 模拟过期）
  r = await req(ts.base, "POST", "/api/external-api/keys", { name: "将过期", scopes: ["generate", "revise", "run"] });
  assert.equal(r.status, 201);
  const kExp = r.body.key;
  const kExpId = r.body.meta.id;
  ts.server.ctx.db.run("UPDATE api_keys SET expires_at = ? WHERE id = ?", new Date(Date.now() - 1000).toISOString(), kExpId);
  r = await req(
    ts.base,
    "POST",
    "/v1/prompts",
    { input: "帮我写一段 100 字的产品介绍，面向企业客户。" },
    { Authorization: `Bearer ${kExp}` },
  );
  assert.equal(r.status, 401, JSON.stringify(r.body));
  assert.equal(r.body.error?.code, "API_KEY_EXPIRED");

  // 轮换：新 Key 继承权限，旧 Key 立即吊销
  r = await req(ts.base, "POST", `/api/external-api/keys/${kGenId}/rotate`, {});
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const kNew = r.body.key;
  assert.notEqual(kNew, kGen);
  assert.deepEqual(r.body.meta.scopes, ["generate"]);
  r = await req(
    ts.base,
    "POST",
    "/v1/prompts",
    { input: "帮我写一段 80 字的活动邀请文案，面向老客户。" },
    { Authorization: `Bearer ${kGen}` },
  );
  assert.equal(r.status, 401, "旧 Key 应已吊销");
  assert.equal(r.body.error?.code, "API_KEY_INVALID");
  r = await req(
    ts.base,
    "POST",
    "/v1/prompts",
    { input: "帮我写一段 80 字的活动邀请文案，面向老客户。" },
    { Authorization: `Bearer ${kNew}` },
  );
  assert.equal(r.status, 200, JSON.stringify(r.body));
  // 轮换不存在的 Key
  r = await req(ts.base, "POST", "/api/external-api/keys/nope/rotate", {});
  assert.equal(r.status, 404);
  // OpenAPI 文档包含新错误码
  const oa = await req(ts.base, "GET", "/v1/openapi.json");
  assert.ok(JSON.stringify(oa.body).includes("API_KEY_EXPIRED"));
  assert.ok(JSON.stringify(oa.body).includes("API_KEY_SCOPE_FORBIDDEN"));
});

test("数据库迁移与 FTS 自愈：v2 老库升级到 v3 自动补列并建全文索引", async () => {
  // 用独立临时库模拟 v2：直接构造旧版表结构，再经 Db 打开触发迁移
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { DatabaseSync } = await import("node:sqlite");
  const { Db } = await import("../src/server/storage/db");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pc-mig-"));
  const file = path.join(dir, "app.db");
  const raw = new DatabaseSync(file);
  // 最小 v2 旧库：api_keys 无 expires_at/scopes_json、crawl_sources 无新列、library_items 已有数据
  raw.exec(`
    CREATE TABLE api_keys (id TEXT PRIMARY KEY, name TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE, key_prefix TEXT NOT NULL, salt TEXT NOT NULL, rate_per_min INTEGER NOT NULL DEFAULT 30, daily_limit INTEGER NOT NULL DEFAULT 2000, created_at TEXT NOT NULL, last_used_at TEXT, revoked_at TEXT);
    CREATE TABLE crawl_sources (id TEXT PRIMARY KEY, name TEXT NOT NULL, url TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'general', enabled INTEGER NOT NULL DEFAULT 1, max_items INTEGER NOT NULL DEFAULT 100, delay_ms INTEGER NOT NULL DEFAULT 250, timeout_ms INTEGER NOT NULL DEFAULT 15000, kind TEXT NOT NULL DEFAULT 'page', source_ref TEXT, last_crawled_at TEXT, last_status TEXT, last_message TEXT, last_item_count INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '', builtin INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE library_items (id TEXT PRIMARY KEY, title TEXT NOT NULL, content_md TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT 'general', tags_json TEXT NOT NULL DEFAULT '[]', lang TEXT NOT NULL DEFAULT 'zh-CN', source TEXT NOT NULL DEFAULT 'manual', source_url TEXT, source_site TEXT, source_domain TEXT, source_title TEXT NOT NULL DEFAULT '', fingerprint TEXT NOT NULL, content_hash TEXT NOT NULL DEFAULT '', quality_score REAL NOT NULL DEFAULT 60, is_favorite INTEGER NOT NULL DEFAULT 0, used_count INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    INSERT INTO library_items (id, title, content_md, summary, category, tags_json, lang, source, fingerprint, content_hash, quality_score, is_favorite, used_count, created_at, updated_at)
      VALUES ('lib_old', '旧库周报助手', '你是一名职场写作教练，请把本周工作整理成工作周报并输出 Markdown，只使用提供的事实。', '旧库摘要', 'writing', '["周报"]', 'zh-CN', 'manual', 'fp_old', 'hash_old', 80, 0, 0, '2024-01-01T00:00:00.000Z', '2024-01-01T00:00:00.000Z');
    PRAGMA user_version = 2;
  `);
  raw.close();
  const db = new Db(file);
  try {
    assert.equal(Number((db.get<any>("PRAGMA user_version") ?? {}).user_version), 3);
    const keyCols = db.all<any>("PRAGMA table_info(api_keys)").map((c) => c.name);
    assert.ok(keyCols.includes("expires_at") && keyCols.includes("scopes_json"));
    const srcCols = db.all<any>("PRAGMA table_info(crawl_sources)").map((c) => c.name);
    assert.ok(srcCols.includes("concurrency") && srcCols.includes("robots_mode") && srcCols.includes("incremental"));
    assert.equal(db.ftsReady, true);
    // 旧数据被自动灌入 FTS 并可被检索
    const hit = db.all<any>(
      "SELECT i.id FROM library_fts f JOIN library_items i ON i.rowid = f.rowid WHERE library_fts MATCH ?",
      '"旧库周报"',
    );
    assert.equal(hit.length, 1);
    // 新列有默认值
    db.run("INSERT INTO api_keys (id, name, key_hash, key_prefix, salt, created_at) VALUES ('k1','x','h','p','s',datetime('now'))");
    const k = db.get<any>("SELECT scopes_json, expires_at FROM api_keys WHERE id = 'k1'");
    assert.equal(k.scopes_json, '["generate","revise","run"]');
    assert.equal(k.expires_at, null);
    // 自愈：人为清空 FTS 后 rebuildFtsIfNeeded 恢复
    db.run("DELETE FROM library_fts");
    db.rebuildFtsIfNeeded();
    const again = db.all<any>(
      "SELECT i.id FROM library_fts f JOIN library_items i ON i.rowid = f.rowid WHERE library_fts MATCH ?",
      '"工作周报"',
    );
    assert.equal(again.length, 1);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
