import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { req, startTestServer, type TestServer } from "./helpers";

let ts: TestServer;
let fixture: http.Server;
let fixtureBase = "";

before(async () => {
  ts = await startTestServer();
  // 本地夹具站点：仅用于测试抓取管线的 HTML/JSON/sitemap 解析（测试进程内 fetch 不受生产 https 校验限制？
  // 生产校验要求 https 或 ALLOW_LOCAL_CRAWL=1 允许 127.0.0.1，这里开启该环境变量）
  process.env.ALLOW_LOCAL_CRAWL = "1";
  fixture = http.createServer((request, res) => {
    const url = request.url || "/";
    if (url === "/sitemap.xml") {
      res.writeHead(200, { "Content-Type": "application/xml" });
      res.end(
        `<?xml version="1.0"?><urlset><url><loc>${fixtureBase}/prompt/1</loc></url><url><loc>${fixtureBase}/prompt/2</loc></url></urlset>`,
      );
      return;
    }
    if (url === "/prompt/1" || url === "/prompt/2") {
      const title = url.endsWith("/1") ? "产品经理周报" : "英语学术翻译";
      const body = url.endsWith("/1")
        ? "你是一名资深项目经理，请把本周进展整理成给管理层看的周报，包含完成事项、风险与下周计划，每节不超过 4 条，只用提供的事实，不编造数据，Markdown 输出。"
        : "You are an academic translator. Translate the following Chinese paragraph into precise academic English, keeping terminology consistent and outputting only the translation without explanations.";
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(
        `<!doctype html><html><head><title>${title} | AiShort</title></head><body><h1>${title}</h1><a href="/?tags=write&view=explore"># 写作</a><blockquote class="comp-sheet-remark prompt-remark">用于 ${title} 的示例提示词</blockquote><div class="comp-sheet-code" itemprop="text"><meta itemprop="name" content="${title}">${body}</div></body></html>`,
      );
      return;
    }
    if (url === "/data.json") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          prompts: [
            {
              title: "SQL 优化专家",
              content:
                "You are a database performance expert. Analyze the given SQL, identify bottlenecks, propose indexes and rewrite it with explanations. Respond concisely.",
              category: "coding",
              tags: ["SQL"],
            },
            {
              title: "会议纪要整理",
              content:
                "你是一名会议秘书，请把会议记录整理为结构化纪要：会议信息、讨论要点、决议事项与行动项表格，不要编造未出现的信息，缺失处标注待确认。",
              category: "productivity",
              tags: ["会议"],
            },
            {
              title: "重复内容",
              content:
                "You are a database performance expert. Analyze the given SQL, identify bottlenecks, propose indexes and rewrite it with explanations. Respond concisely.",
              category: "coding",
              tags: ["SQL"],
            },
          ],
        }),
      );
      return;
    }
    if (url === "/table.md") {
      res.writeHead(200, { "Content-Type": "text/markdown; charset=utf-8" });
      res.end(
        `# 提示词表格\n\n| 类型 | prompt类型 | prompt实例 | 实测 |\n| --- | --- | --- | --- |\n| 文案 | 个人助理 | 现在你是我的个人助理，我是产品总监，请针对我接下来的问题给出建议并说明理由，保持简洁。 | ![img](https://x/a.png) |\n| 代码 | 正则助手 | 你是一名正则表达式专家，请为指定需求编写正则，逐段解释含义并给出测试样例与性能风险提示。 | ![img](https://x/b.png) |\n`,
      );
      return;
    }
    if (url === "/empty.html") {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<html><body><nav>登录 注册 首页</nav></body></html>");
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

test("提示词库 CRUD：保存/去重/校验/搜索/收藏/编辑/删除/统计/导出导入", async () => {
  let r = await req(ts.base, "GET", "/api/library");
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 0);
  assert.ok(Array.isArray(r.body.categories));
  const meta = await req(ts.base, "GET", "/api/library/meta");
  assert.equal(meta.status, 200);
  assert.ok(meta.body.categories.length >= 8);

  // 校验
  r = await req(ts.base, "POST", "/api/library", { title: "", contentMd: "内容".repeat(20) });
  assert.equal(r.status, 400);
  r = await req(ts.base, "POST", "/api/library", { title: "标题", contentMd: "太短" });
  assert.equal(r.status, 400);
  r = await req(ts.base, "POST", "/api/library", { title: "标题", contentMd: "字".repeat(50001) });
  assert.equal(r.status, 400);

  // 保存
  const content =
    "你是一名资深职场写作教练，请将本周工作要点整理成给直属领导的工作周报，包含本周完成、问题与风险、下周计划三节，每节不超过五条，只使用提供的事实，不编造数据。";
  r = await req(ts.base, "POST", "/api/library", {
    title: "周报助手",
    contentMd: content,
    category: "writing",
    tags: ["周报", "职场", "周报"],
    summary: "",
  });
  assert.equal(r.status, 201);
  assert.equal(r.body.created, true);
  assert.equal(r.body.duplicate, false);
  const id1 = r.body.item.id;
  assert.deepEqual(r.body.item.tags, ["周报", "职场"]);
  assert.ok(r.body.item.summary.length > 0);
  assert.equal(r.body.item.source, "manual");

  // 去重（同标题同内容）
  r = await req(ts.base, "POST", "/api/library", { title: "周报助手", contentMd: content });
  assert.equal(r.status, 200);
  assert.equal(r.body.created, false);
  assert.equal(r.body.duplicate, true);
  assert.equal(r.body.item.id, id1);

  // 去重（不同标题但正文内容相同 → 内容哈希去重，返回 200 + duplicate）
  r = await req(ts.base, "POST", "/api/library", { title: "另一个名字", contentMd: content + "\n\n" });
  assert.equal(r.status, 200);
  assert.equal(r.body.duplicate, true);
  assert.equal(r.body.item.id, id1);

  // 再存一条不同内容
  r = await req(ts.base, "POST", "/api/library", {
    title: "SQL 优化",
    contentMd:
      "You are a database expert. Analyze the given SQL query, identify performance bottlenecks, propose indexes, and rewrite the query with a short explanation.",
    category: "coding",
    tags: ["SQL"],
  });
  assert.equal(r.status, 201);
  const id2 = r.body.item.id;

  // 列表与筛选
  r = await req(ts.base, "GET", "/api/library?q=周报");
  assert.equal(r.body.total, 1);
  assert.equal(r.body.items[0].id, id1);
  r = await req(ts.base, "GET", "/api/library?category=coding");
  assert.equal(r.body.total, 1);
  assert.equal(r.body.items[0].id, id2);
  r = await req(ts.base, "GET", "/api/library?tag=SQL");
  assert.equal(r.body.total, 1);
  r = await req(ts.base, "GET", "/api/library?sort=quality");
  assert.equal(r.body.items.length, 2);
  assert.equal(r.body.stats.total, 2);

  // 搜索接口
  r = await req(ts.base, "GET", "/api/library/search?q=" + encodeURIComponent("SQL"));
  assert.ok(r.body.items.length >= 1);
  assert.equal(r.body.items[0].id, id2);

  // 编辑（改标题/正文/收藏）
  r = await req(ts.base, "PUT", `/api/library/${id1}`, { title: "周报助手（升级）", isFavorite: true, category: "business" });
  assert.equal(r.status, 200);
  assert.equal(r.body.item.title, "周报助手（升级）");
  assert.equal(r.body.item.isFavorite, true);
  assert.equal(r.body.item.category, "business");
  // 收藏筛选
  r = await req(ts.base, "GET", "/api/library?favorite=1");
  assert.equal(r.body.total, 1);

  // 使用计数
  r = await req(ts.base, "POST", `/api/library/${id1}/use`, {});
  assert.equal(r.status, 200);
  r = await req(ts.base, "GET", `/api/library/${id1}`);
  assert.equal(r.body.item.usedCount, 1);

  // 导出（API + 下载）
  r = await req(ts.base, "GET", "/api/library/export");
  assert.equal(r.status, 200);
  assert.equal(r.body.count, 2);
  const dl = await fetch(`${ts.base}/api/library/export?download=1`);
  assert.equal(dl.status, 200);
  assert.equal(dl.headers.get("content-type")?.includes("application/json"), true);
  const exported = await dl.json();
  assert.equal(exported.items.length, 2);
  assert.ok(exported.items[0].contentMd);

  // 导入（JSON 数组，含重复与新增与无效）
  r = await req(ts.base, "POST", "/api/library/import", {
    payload: [
      { title: "周报助手（升级）", contentMd: content },
      {
        title: "新导入-翻译",
        contentMd: "你是一名专业的学术翻译，请把下列中文段落翻译为准确流畅的英文，保留术语与引用编号，仅输出译文。",
        category: "translation",
        tags: ["翻译"],
      },
      { title: "", contentMd: "invalid" },
    ],
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.added, 1);
  assert.ok(r.body.duplicates >= 1);
  assert.ok(r.body.skipped >= 1);

  // 导入 Markdown 多节
  r = await req(ts.base, "POST", "/api/library/import", {
    text: "## 标题A\n\n这是第一条提示词正文，内容足够长用于通过长度校验，请作为助手完成任务。\n\n---\n\n## 标题B\n\n这是第二条提示词正文，同样足够长用于通过校验，请用中文输出结构化结果。",
    format: "md",
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.added, 2);

  // 删除
  r = await req(ts.base, "DELETE", `/api/library/${id2}`);
  assert.equal(r.status, 204);
  r = await req(ts.base, "GET", `/api/library/${id2}`);
  assert.equal(r.status, 404);
  r = await req(ts.base, "DELETE", `/api/library/${id2}`);
  assert.equal(r.status, 404);

  // 内置示例装载
  r = await req(ts.base, "POST", "/api/library/seed-builtin", {});
  assert.equal(r.status, 200);
  assert.equal(r.body.added, 10);
  assert.ok(r.body.total >= 13);
  // 再次装载不重复
  r = await req(ts.base, "POST", "/api/library/seed-builtin", {});
  assert.equal(r.body.added, 0);
});

test("从会话版本保存到提示词库（服务端读取可信内容）", async () => {
  await req(ts.base, "POST", "/api/settings", {
    name: "Mock",
    baseUrl: "https://api.deepseek.com",
    model: "deepseek-chat",
    apiKey: "sk-mock-123456789",
  });
  const c = await req(ts.base, "POST", "/api/sessions", { rawInput: "帮我写个周报，这周做了登录模块、修了 3 个 bug，不要追问" });
  const sid = c.body.session.id;
  await req(ts.base, "POST", `/api/sessions/${sid}/analyze`, {});
  const gen = await fetch(`${ts.base}/api/sessions/${sid}/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode: "initial" }),
  });
  const text = await gen.text();
  const doneLine = text.split("\n\n").find((b) => b.startsWith("event: done"))!;
  const done = JSON.parse(doneLine.split("\n")[1].slice(6));
  const vid = done.version.id;

  let r = await req(ts.base, "POST", "/api/library", {
    fromSessionId: sid,
    fromVersionId: vid,
    title: "会话周报提示词",
    category: "writing",
    tags: ["周报", "会话"],
  });
  assert.equal(r.status, 201);
  assert.equal(r.body.item.source, "generated");
  assert.equal(r.body.item.contentMd, done.version.contentMd.trim());
  assert.ok(r.body.item.sourceTitle.includes("会话"));
  // 重复保存去重
  r = await req(ts.base, "POST", "/api/library", { fromSessionId: sid, fromVersionId: vid, title: "会话周报提示词" });
  assert.equal(r.status, 200);
  assert.equal(r.body.duplicate, true);
  // 版本不存在回退到前端提交内容
  r = await req(ts.base, "POST", "/api/library", {
    fromSessionId: sid,
    fromVersionId: "nope",
    title: "回退内容",
    contentMd: "你是一名测试助手，请根据以下要求输出结构化结果，不要编造未提供的信息，并给出三条建议。",
  });
  assert.equal(r.status, 201);
  assert.equal(r.body.item.source, "manual");
});

test("抓取来源管理：内置来源初始化、新增/校验/修改/删除、内置不可删", async () => {
  let r = await req(ts.base, "GET", "/api/crawl/sources");
  assert.equal(r.status, 200);
  const builtin = r.body.sources.filter((s: any) => s.builtin);
  assert.equal(builtin.length, 5);
  assert.ok(builtin.some((s: any) => s.kind === "builtin"));
  assert.ok(builtin.some((s: any) => s.kind === "sitemap"));
  assert.ok(builtin.some((s: any) => s.kind === "github_raw"));
  const internalId = builtin.find((s: any) => s.kind === "builtin").id;

  // 校验
  for (const bad of [
    { name: "", url: "https://example.com/a.json", kind: "github_raw" },
    { name: "X", url: "http://example.com/a.json", kind: "github_raw" },
    { name: "X", url: "https://127.0.0.1/a.json", kind: "github_raw" },
    { name: "X", url: "https://example.com/a.json", kind: "github_raw", maxItems: 0 },
    { name: "X", url: "https://example.com/a.json", kind: "github_raw", delayMs: 9999 },
    { name: "X", url: "https://example.com/a.json", kind: "github_raw", timeoutMs: 100 },
    { name: "X", url: "https://example.com/sitemap.xml", kind: "sitemap", sourceRef: "{bad json" },
  ]) {
    r = await req(ts.base, "POST", "/api/crawl/sources", bad);
    assert.equal(r.status, 400, JSON.stringify(bad));
  }
  // 新增自定义（本地夹具需允许 http 127：来源校验对 page/github_raw 仍要求 https，因此使用 https 占位）
  r = await req(ts.base, "POST", "/api/crawl/sources", {
    name: "自定义源",
    url: "https://raw.githubusercontent.com/example/repo/main/prompts.json",
    kind: "github_raw",
    category: "coding",
    maxItems: 50,
    delayMs: 100,
    timeoutMs: 15000,
    note: "测试",
  });
  assert.equal(r.status, 201);
  const customId = r.body.source.id;
  assert.equal(r.body.source.enabled, true);
  assert.equal(r.body.source.builtin, false);
  // 修改
  r = await req(ts.base, "PUT", `/api/crawl/sources/${customId}`, {
    name: "自定义源2",
    url: "https://raw.githubusercontent.com/example/repo/main/prompts.json",
    kind: "github_raw",
    category: "writing",
    maxItems: 80,
    enabled: false,
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.source.name, "自定义源2");
  assert.equal(r.body.source.maxItems, 80);
  assert.equal(r.body.source.enabled, false);
  // 内置不可删除
  r = await req(ts.base, "DELETE", `/api/crawl/sources/${internalId}`);
  assert.equal(r.status, 400);
  // 删除自定义
  r = await req(ts.base, "DELETE", `/api/crawl/sources/${customId}`);
  assert.equal(r.status, 204);
  // 重置状态
  r = await req(ts.base, "POST", "/api/crawl/sources/reset", {});
  assert.equal(r.status, 200);
});

test("抓取管线：内置语料、本地 HTTP 夹具（JSON/HTML/sitemap/Markdown）、去重、失败降级、清空抓取、运行记录", async () => {
  // 1) 内置语料同步抓取
  let srcs = (await req(ts.base, "GET", "/api/crawl/sources")).body.sources;
  const builtinId = srcs.find((s: any) => s.kind === "builtin").id;
  let r = await req(ts.base, "POST", "/api/crawl/run", { sync: true, sourceIds: [builtinId], maxItems: 60 });
  assert.equal(r.status, 200);
  assert.equal(r.body.run.status, "done");
  assert.ok(r.body.run.addedCount >= 50);
  assert.equal(r.body.run.pagesFailed, 0);
  // 再次抓取全部重复
  r = await req(ts.base, "POST", "/api/crawl/run", { sync: true, sourceIds: [builtinId], maxItems: 60 });
  assert.equal(r.body.run.addedCount, 0);
  assert.ok(r.body.run.duplicateCount >= 50);
  // 来源状态更新
  srcs = (await req(ts.base, "GET", "/api/crawl/sources")).body.sources;
  const bi = srcs.find((s: any) => s.kind === "builtin");
  assert.equal(bi.lastStatus, "done");
  assert.ok(bi.lastCrawledAt);

  // 2) 通过 dataDir 直接插入测试来源（模拟 https 校验下的本地夹具，使用 ALLOW_LOCAL_CRAWL 不适用于 validateSourceInput 的 https 校验，
  //    因此测试中直接向数据库插入 kind=github_raw/page 的来源并用 http://127.0.0.1 抓取；validateSourceInput 仅约束 API 输入）
  const ctx = ts.server.ctx;
  const insertSource = (id: string, name: string, url: string, kind: string, ref: string | null = null, maxItems = 50) => {
    ctx.db.run(
      "INSERT INTO crawl_sources (id, name, url, category, enabled, max_items, delay_ms, timeout_ms, kind, source_ref, note, builtin, created_at, updated_at) VALUES (?,?,?,?,1,?,0,10000,?,?,?,0,datetime('now'),datetime('now'))",
      id,
      name,
      url,
      "general",
      maxItems,
      kind,
      ref,
      "test",
    );
  };
  insertSource("src_fx_json", "夹具 JSON 源", `${fixtureBase}/data.json`, "github_raw", null, 20);
  insertSource("src_fx_md", "夹具 Markdown 表格", `${fixtureBase}/table.md`, "github_raw", null, 20);
  insertSource(
    "src_fx_sitemap",
    "夹具 sitemap 源",
    `${fixtureBase}/sitemap.xml`,
    "sitemap",
    JSON.stringify({ pattern: "^/prompt/\\d+$", maxPages: 10 }),
    10,
  );
  insertSource("src_fx_empty", "夹具空页源", `${fixtureBase}/empty.html`, "github_raw", null, 10);
  insertSource("src_fx_404", "夹具 404 源", `${fixtureBase}/missing.json`, "github_raw", null, 10);

  // JSON 源：3 条中重复 1 条 → 新增 2
  r = await req(ts.base, "POST", "/api/crawl/run", { sync: true, sourceIds: ["src_fx_json"] });
  assert.equal(r.status, 200);
  assert.equal(r.body.run.status, "done");
  assert.equal(r.body.run.foundCount, 2, "JSON 抽取阶段已按正文去重");
  assert.equal(r.body.run.addedCount, 2);
  assert.equal(r.body.run.pagesFetched, 1);

  // Markdown 表格源：2 条
  r = await req(ts.base, "POST", "/api/crawl/run", { sync: true, sourceIds: ["src_fx_md"] });
  assert.equal(r.body.run.status, "done");
  assert.equal(r.body.run.addedCount, 2);

  // sitemap 源：2 个详情页各 1 条（首次抓取，全部成功，写入增量缓存）
  r = await req(ts.base, "POST", "/api/crawl/run", { sync: true, sourceIds: ["src_fx_sitemap"] });
  assert.equal(r.body.run.status, "done");
  assert.equal(r.body.run.foundCount, 2);
  assert.equal(r.body.run.addedCount, 2);
  assert.ok(r.body.run.pagesFetched >= 2, `pages=${r.body.run.pagesFetched}`);
  // 增量：已抓成功的 URL 第二次直接跳过（不再请求详情页）
  r = await req(ts.base, "POST", "/api/crawl/run", { sync: true, sourceIds: ["src_fx_sitemap"] });
  assert.equal(r.status, 200);
  assert.equal(r.body.run.foundCount, 0);
  assert.ok(r.body.run.urlSkippedCount >= 2, `urlSkipped=${r.body.run.urlSkippedCount}`);
  assert.equal(r.body.run.pagesFailed, 0);
  // 强制全量：忽略增量缓存重新抓取（内容已存在 → 全部判重）
  r = await req(ts.base, "POST", "/api/crawl/run", { sync: true, sourceIds: ["src_fx_sitemap"], force: true });
  assert.equal(r.body.run.status, "done");
  assert.ok(r.body.run.pagesFetched >= 2, `pages=${r.body.run.pagesFetched}`);
  assert.ok(r.body.run.duplicateCount >= 2);
  // robots.txt：夹具返回 404 / 文本 → 视为允许全部，不影响抓取
  r = await req(ts.base, "POST", "/api/crawl/run", { sync: true, sourceIds: ["src_fx_sitemap"], force: true });
  assert.equal(r.body.run.pagesFailed, 0);

  // 空页源：无内容 → 失败但不抛错，status failed 且 sources 记录
  r = await req(ts.base, "POST", "/api/crawl/run", { sync: true, sourceIds: ["src_fx_empty"] });
  assert.equal(r.status, 200);
  assert.equal(r.body.run.status, "failed");
  assert.ok(r.body.run.pagesFailed >= 1);
  assert.equal(r.body.run.addedCount, 0);

  // 404 源：失败但其它来源不受影响（JSON 源此时全部重复，仍算 done）
  r = await req(ts.base, "POST", "/api/crawl/run", { sync: true, sourceIds: ["src_fx_404", "src_fx_json"], force: true });
  assert.equal(r.status, 200);
  assert.equal(r.body.run.status, "done");
  assert.equal(r.body.run.addedCount, 0);
  assert.ok(r.body.run.duplicateCount >= 0);
  assert.ok(r.body.run.pagesFailed >= 1, JSON.stringify(r.body.run));

  // 校验：不存在的 sourceIds → 400
  r = await req(ts.base, "POST", "/api/crawl/run", { sync: true, sourceIds: ["src_missing"] });
  assert.equal(r.status, 400, JSON.stringify(r.body));

  // 抓取后的库内容含来源与分类
  r = await req(ts.base, "GET", "/api/library?source=crawled&limit=100");
  assert.ok(r.body.total >= 8);
  const titles = r.body.items.map((i: any) => i.title);
  assert.ok(titles.includes("产品经理周报"));
  assert.ok(titles.includes("SQL 优化专家"));
  assert.ok(titles.includes("会议纪要整理"));
  const sample = r.body.items.find((i: any) => i.title === "产品经理周报");
  assert.equal(sample.category, "writing");
  assert.ok(sample.sourceUrl && sample.sourceUrl.includes("/prompt/1"));
  assert.ok(sample.sourceSite.includes("夹具 sitemap 源"));

  // 运行记录列表
  r = await req(ts.base, "GET", "/api/crawl/runs?limit=10");
  assert.ok(r.body.runs.length >= 5);
  assert.ok(["done", "failed"].includes(r.body.runs[0].status));

  // 清空抓取内容（只删 source=crawled）
  const beforeTotal = (await req(ts.base, "GET", "/api/library?limit=1")).body.total;
  const crawledBefore = (await req(ts.base, "GET", "/api/library?source=crawled&limit=1")).body.total;
  r = await req(ts.base, "DELETE", "/api/library/crawled");
  assert.equal(r.status, 200);
  assert.equal(r.body.deleted, crawledBefore);
  const afterTotal = (await req(ts.base, "GET", "/api/library?limit=1")).body.total;
  assert.equal(afterTotal, beforeTotal - crawledBefore);
  // 非抓取内容保留
  assert.ok(afterTotal >= 10);
});

test("Skill 制作：预览选题、创建（显式 id / 筛选器）、文件落盘、SKILL.md 内容、ZIP 下载与 ZIP 结构、重建、删除", async () => {
  // 准备若干提示词（内置 + 抓取）
  await req(ts.base, "POST", "/api/library/seed-builtin", {});
  // includeCorpus=true：把精编模板与开源语料一并装载（内置精编模板 150 条、带摘要与质量分）
  let seedAll = await req(ts.base, "POST", "/api/library/seed-builtin", { includeCorpus: true });
  assert.equal(seedAll.status, 200);
  assert.ok(seedAll.body.added >= 600, `added=${seedAll.body.added}`);
  const tpl = (await req(ts.base, "GET", "/api/library?source=builtin&limit=200&sort=quality")).body;
  const tplItem = tpl.items.find((i: any) => i.sourceSite === "内置精编模板");
  assert.ok(tplItem, "应存在来源为「内置精编模板」的条目");
  assert.ok(tplItem.summary.length >= 8 && tplItem.qualityScore >= 80);
  // 再次 includeCorpus 装载不重复
  seedAll = await req(ts.base, "POST", "/api/library/seed-builtin", { includeCorpus: true });
  assert.equal(seedAll.body.added, 0);
  const lib = (await req(ts.base, "GET", "/api/library?limit=100")).body;
  const picked = lib.items.slice(0, 8).map((i: any) => i.id);

  // 预览：显式 id
  let r = await req(ts.base, "POST", "/api/skills/preview", { itemIds: picked });
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 8);
  assert.equal(r.body.items.length, 8);
  // 预览：筛选器
  r = await req(ts.base, "POST", "/api/skills/preview", { filters: { categories: ["coding"], limit: 5, sort: "quality" } });
  assert.equal(r.status, 200);
  assert.ok(r.body.total >= 1);
  assert.ok(r.body.items.every((i: any) => i.category === "coding"));

  // 创建校验
  for (const bad of [
    { name: "A", description: "描述足够长用于测试的 Skill 包", itemIds: picked },
    { name: "有效名称", description: "短", itemIds: picked },
    { name: "有效名称", description: "描述足够长用于测试的 Skill 包", itemIds: [] },
    { name: "a/b", description: "描述足够长用于测试的 Skill 包", filters: { limit: 5 } },
    { name: "有效名称", description: "描述足够长用于测试的 Skill 包", version: "abc", itemIds: picked },
  ]) {
    r = await req(ts.base, "POST", "/api/skills", bad);
    assert.equal(r.status, 400, JSON.stringify(bad));
  }

  // 创建（显式 id）
  r = await req(ts.base, "POST", "/api/skills", {
    name: "中文提示词宝典",
    description: "包含写作、编程与职场提示词，适合在需要撰写或优化中文内容时调用。",
    version: "1.2.0",
    category: "writing",
    tags: ["中文", "写作"],
    itemIds: picked,
  });
  assert.equal(r.status, 201);
  const skill = r.body.skill;
  assert.equal(r.body.persistedFiles, true);
  assert.equal(skill.promptCount, 8);
  assert.ok(skill.slug.length > 0);
  assert.ok(skill.skillDir.includes("skills"));
  assert.ok(skill.zipPath && skill.zipPath.endsWith(".zip"));
  assert.ok(skill.files.length >= 8 + 4, `files=${skill.files.length}`);
  const paths = skill.files.map((f: any) => f.path);
  assert.ok(paths.includes("SKILL.md"));
  assert.ok(paths.includes("manifest.json"));
  assert.ok(paths.includes("README.md"));
  assert.ok(paths.includes("references/sources.md"));
  assert.equal(paths.filter((p: string) => p.startsWith("prompts/")).length, 8);
  assert.equal(skill.manifest.promptCount, 8);
  assert.ok(skill.promptIds.length === 8);

  // 读取 SKILL.md / manifest.json / 某个 prompt 文件，拒绝路径穿越
  r = await req(ts.base, "GET", `/api/skills/${skill.id}/file?path=SKILL.md`);
  assert.equal(r.status, 200);
  assert.ok(r.body.content.includes("## 这是什么"));
  assert.ok(r.body.content.includes("## 使用方法"));
  assert.ok(r.body.content.includes("提示词索引"));
  assert.ok(r.body.content.includes("中文提示词宝典"));
  r = await req(ts.base, "GET", `/api/skills/${skill.id}/file?path=manifest.json`);
  const manifest = JSON.parse(r.body.content);
  assert.equal(manifest.promptCount, 8);
  assert.equal(manifest.prompts.length, 8);
  r = await req(ts.base, "GET", `/api/skills/${skill.id}/file?path=../app.db`);
  assert.ok(r.status === 400 || r.status === 404);
  r = await req(ts.base, "GET", `/api/skills/${skill.id}/file?path=../../package.json`);
  assert.ok(r.status === 400 || r.status === 404);

  // ZIP 下载与结构校验（PK 头、EOCD、包含根目录 slug/ 与关键文件）
  r = await req(ts.base, "GET", `/api/skills/${skill.id}/download`);
  assert.equal(r.status, 200);
  const buf = Buffer.from(r.text, "binary");
  assert.equal(buf.slice(0, 2).toString("latin1"), "PK");
  assert.ok(buf.length > 1500);
  assert.ok(buf.includes(Buffer.from(`${skill.slug}/SKILL.md`)));

  // 创建（筛选器自动选题）
  r = await req(ts.base, "POST", "/api/skills", {
    name: "编程提示词集",
    description: "覆盖编程与SQL优化等开发提示词，适合代码审查、调试与性能优化场景。",
    filters: { categories: ["coding"], limit: 6, sort: "quality" },
  });
  assert.equal(r.status, 201);
  const skill2 = r.body.skill;
  assert.ok(skill2.promptCount >= 1 && skill2.promptCount <= 6);
  assert.ok(skill2.slug !== skill.slug, "同名 slug 应自动去重");

  // 列表
  r = await req(ts.base, "GET", "/api/skills");
  assert.equal(r.status, 200);
  assert.equal(r.body.skills.length, 2);
  assert.ok(r.body.skills.every((s: any) => s.hasFiles));

  // 重建（删除一条提示词后重建）
  await req(ts.base, "DELETE", `/api/library/${picked[0]}`);
  r = await req(ts.base, "POST", `/api/skills/${skill.id}/rebuild`, {});
  assert.equal(r.status, 200);
  assert.equal(r.body.skill.promptCount, 7);
  assert.equal(r.body.skill.manifest.prompts.length, 7);

  // 删除 Skill（连带文件）
  r = await req(ts.base, "DELETE", `/api/skills/${skill.id}`);
  assert.equal(r.status, 204);
  r = await req(ts.base, "GET", `/api/skills/${skill.id}`);
  assert.equal(r.status, 404);
  r = await req(ts.base, "GET", `/api/skills/${skill.id}/download`);
  assert.equal(r.status, 404);
});
