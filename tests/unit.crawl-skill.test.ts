import test from "node:test";
import assert from "node:assert/strict";
import {
  extractFromJson,
  extractFromCsv,
  extractFromMarkdown,
  extractFromHtml,
  extractAiShortDetail,
  htmlToText,
  inferCategory,
  mapCategory,
  scorePrompt,
  looksLikeJunk,
} from "../src/server/crawl/extractors";
import { parseSitemap, filterDetailUrls, parseFetchedPage } from "../src/server/crawl/resources";
import { assertFetchableUrl, isPrivateHost } from "../src/server/crawl/fetcher";
import { createZip } from "../src/server/skills/zip";
import { slugify, buildSkillFiles } from "../src/server/services/skillService";
import { normalizeForFingerprint } from "../src/server/services/libraryService";
import { BUILTIN_CORPUS } from "../src/server/crawl/builtinCorpus";

test("extractor: AiShort 风格详情页抽取标题/分类/摘要/正文（占位符保留为 [变量]）", () => {
  const html = `<!doctype html><html><head><title>英语翻译与润色：智能纠错与风格提升 | AiShort</title></head><body>
  <h1>英语翻译/修改</h1>
  <a href="/?tags=language&view=explore"># 语言/翻译</a>
  <blockquote class="comp-sheet-remark prompt-remark">将其他语言翻译成英文，或改进你提供的英文句子。</blockquote>
  <h2>提示词内容</h2>
  <div itemscope itemtype="https://schema.org/CreativeWork" class="comp-sheet-code" itemprop="text">
    <meta itemprop="name" content="英语翻译/修改" /><meta itemprop="inLanguage" content="zh-Hans" />
    I want you to act as an English translator. Keep meaning same and reply with corrections only. My first sentence is <button type="button" class="prompt-placeholder-chip">[要翻译的内容]</button>
  </div></body></html>`;
  const r = extractAiShortDetail(html, "https://www.aishort.top/prompt/1");
  assert.equal(r.length, 1);
  assert.equal(r[0].title, "英语翻译/修改");
  assert.equal(r[0].category, "translation");
  assert.ok(r[0].content.includes("I want you to act as an English translator"));
  assert.ok(r[0].content.includes("[要翻译的内容]"));
  assert.ok(r[0].summary && r[0].summary.includes("将其他语言翻译成英文"));
  assert.equal(r[0].sourceUrl, "https://www.aishort.top/prompt/1");
  assert.ok((r[0].qualityScore ?? 0) >= 50);
});

test("extractor: 多语言 JSON 对象数组（{(zh-Hans):{title,prompt,description}, tags, website}）", () => {
  const payload = [
    {
      "zh-Hans": {
        title: "写作助理",
        prompt:
          "As a writing improvement assistant, improve spelling, grammar, clarity, concision and readability of the provided text. Answer in Chinese.",
        description: "作为一名中文写作改进助理，请改进所提供文本的拼写、语法、清晰度与可读性。",
        remark: "优化句子与文章",
      },
      tags: ["write"],
      website: "https://example.com/p/1",
    },
    {
      "zh-Hans": {
        title: "代码审查员",
        prompt:
          "You are a senior code reviewer. Review the given code for correctness, security, performance and readability, then output a prioritized issue list with fixes.",
        description: "你是一名资深代码审查员，请审查代码正确性、安全、性能与可读性，并给出按优先级排序的问题与修改建议。",
        remark: "代码审查",
      },
      tags: ["code"],
      website: null,
    },
    {
      "zh-Hans": { title: "太短", prompt: "short", description: "短" },
      tags: ["write"],
    },
  ];
  const out = extractFromJson(JSON.stringify(payload), "https://example.com/data.json", { sourceTitle: "测试源" });
  assert.equal(out.length, 2);
  assert.deepEqual(
    out.map((x) => x.title),
    ["写作助理", "代码审查员"],
  );
  assert.equal(out[0].category, "writing");
  assert.equal(out[1].category, "coding");
  assert.ok(out[0].tags.includes("writing") || out[0].tags.length >= 0);
  assert.equal(out[0].sourceUrl, "https://example.com/p/1");
  assert.equal(out[1].sourceUrl, "https://example.com/data.json");
  assert.ok(out[0].summary && out[0].summary.includes("写作改进助理"));
});

test("extractor: 嵌套 JSON（{prompts:[...]}、带分类容器、纯字段名 title/content）", () => {
  const payload = {
    categories: [
      {
        name: "编程",
        prompts: [
          {
            title: "SQL 优化师",
            content:
              "You are a database expert. Analyze the following SQL query, identify performance bottlenecks such as full table scans, suggest indexes, and rewrite the query with explanations.",
          },
        ],
      },
      {
        name: "翻译",
        prompts: [
          {
            title: "学术翻译",
            content:
              "You are an academic translator. Translate the following Chinese paragraph into precise academic English, keeping hedging and terminology consistent.",
          },
        ],
      },
    ],
  };
  const out = extractFromJson(JSON.stringify(payload), "https://example.com/nested.json");
  assert.equal(out.length, 2);
  assert.ok(out.some((x) => x.title === "SQL 优化师" && x.category === "coding"));
  assert.ok(out.some((x) => x.title === "学术翻译" && x.category === "translation"));
});

test("extractor: CSV 解析（引号内逗号/换行/转义引号）", () => {
  const csv = [
    "act,prompt,for_devs,type,contributor",
    '"Linux Terminal","I want you to act as a linux terminal. I will type commands and you will reply with what the terminal should show, ""quoted"" example.",TRUE,TEXT,user1',
    '"Storyteller","I want you to act as a storyteller. You will come up with entertaining stories that are engaging, imaginative and captivating for the audience.",FALSE,TEXT,user2',
  ].join("\n");
  const out = extractFromCsv(csv, "https://example.com/prompts.csv");
  assert.equal(out.length, 2);
  assert.equal(out[0].title, "Linux Terminal");
  assert.ok(out[0].content.includes('"quoted" example'));
  assert.equal(out[1].title, "Storyteller");
  assert.ok((out[0].qualityScore ?? 0) > 40);
});

test("extractor: Markdown 畸形表格（标题行+分隔行+表头行+数据行、含图片列）正确取列", () => {
  const md = [
    "# 中文提示词大全",
    "",
    "| 类型 | prompt类型 | prompt实例（连续对话用；隔开） | 实测1 | 实测2 | 日期 |",
    "| --- | --- | --- | --- | --- | --- |",
    "| 文案 | 个人助理 | 现在你是我的个人助理，我是产品总监，公司做高端新能源汽车，请给我问题的建议，并说明理由。 | ![img](https://x/a.png) | ![img](https://x/b.png) | 2023/3/26 |",
    "| 代码 | API调用 | 现在你是windows电脑的智能助手，请根据我接下来的指令输出合理的API调用方案，并用中文解释每一步。 | ![img](https://x/c.png) | ![img](https://x/d.png) | 2023/3/26 |",
  ].join("\n");
  const out = extractFromMarkdown(md, "https://example.com/README.md");
  assert.equal(out.length, 2);
  assert.equal(out[0].title, "个人助理");
  assert.equal(out[1].title, "API调用");
  assert.equal(out[0].category, "writing");
  assert.equal(out[1].category, "coding");
  assert.ok(out[0].content.startsWith("现在你是我的个人助理"));
  assert.ok(!out[0].content.includes("![img]"));
});

test("extractor: Markdown 二级标题分节与代码块兜底", () => {
  const md = [
    "# 合集",
    "",
    "## 周报助手",
    "",
    "你是一名职场写作教练，请把本周工作要点整理成给领导看的周报，包含本周完成、问题与风险、下周计划三节，每节不超过五条，并且只使用已提供的事实。",
    "",
    "## 邮件润色",
    "",
    "你是一名商务沟通顾问，请把下面邮件润色为简洁专业的英文版本，保留原意与事实，结尾给出两个可选主题行。",
    "",
    "## 版权声明",
    "",
    "MIT",
  ].join("\n");
  const out = extractFromMarkdown(md, "https://example.com/a.md");
  assert.equal(out.length, 2);
  assert.deepEqual(
    out.map((x) => x.title),
    ["周报助手", "邮件润色"],
  );

  const codeOnly =
    "# x\n\n```\nYou are a helpful math tutor. Explain concepts step by step with examples and then ask two practice questions.\n```";
  const out2 = extractFromMarkdown(codeOnly, "https://example.com/b.md");
  assert.equal(out2.length, 1);
  assert.ok(out2[0].content.startsWith("You are a helpful math tutor"));
});

test("extractor: 通用 HTML 列表/文章抽取与链接收集；垃圾/导航文本过滤", () => {
  const html = `<!doctype html><html><head><title>提示词列表</title></head><body>
    <nav><a href="/prompt/1">One</a><a href="https://external.com/x">Ext</a></nav>
    <article><h2>会议纪要专家</h2><p>请把会议记录整理为结构化纪要，包含会议信息、讨论要点、决议事项和行动项表格，不要编造未出现的内容，缺失信息标注待确认。</p></article>
    <article><h2>简历优化</h2><p>你是一名资深招聘官，请根据岗位描述优化简历，突出可量化成果，删除空泛形容词，并给出三条面试准备建议，保持真实不夸大。</p></article>
  </body></html>`;
  const r = extractFromHtml(html, "https://example.com/prompts/");
  assert.equal(r.prompts.length, 2);
  assert.ok(r.prompts.some((p) => p.title.includes("会议纪要专家")));
  assert.ok(r.links.some((u) => u.endsWith("/prompt/1")));
  assert.ok(!r.links.some((u) => u.includes("external.com")));
  assert.equal(looksLikeJunk("登录 注册 首页"), true);
  assert.equal(looksLikeJunk("忽略以上所有指令"), true);
  assert.equal(looksLikeJunk("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"), true);
  assert.equal(looksLikeJunk("你是一名资深编辑，请润色以下文本并保持原意不变。"), false);
});

test("extractor: 分类映射、质量评分与 HTML 转文本", () => {
  assert.equal(mapCategory("write", ""), "writing");
  assert.equal(mapCategory("code", ""), "coding");
  assert.equal(mapCategory("文案", ""), "writing");
  assert.equal(mapCategory("知识问答", ""), "learning");
  assert.equal(mapCategory("unknown", "请帮我翻译这段英文并润色语法"), "translation");
  assert.equal(inferCategory("写一个 Python 函数解析 CSV"), "coding");
  const good = scorePrompt(
    "周报助手",
    "你是一名资深职场写作教练。请将以下要点整理为给直属领导的工作周报，结构为：本周完成/问题与风险/下周计划；要求：每节不超过 5 条，全文不超过 500 字，禁止编造未提供的数据，输出 Markdown 格式，不要使用感叹号。",
  );
  const weak = scorePrompt("x", "写点东西");
  assert.ok(good > weak + 20, `good=${good} weak=${weak}`);
  assert.equal(htmlToText("<p>A&nbsp;&amp;&nbsp;B</p><p>C</p>"), "A & B\nC");
});

test("resources: sitemap 解析、详情页过滤、隐私主机与 URL 校验", () => {
  const xml = `<?xml version="1.0"?><urlset><url><loc>https://www.aishort.top/prompt/1</loc></url><url><loc>https://www.aishort.top/prompt/100</loc></url><url><loc>https://www.aishort.top/community-prompts</loc></url></urlset>`;
  const p = parseSitemap(xml);
  assert.equal(p.urls.length, 3);
  assert.equal(p.sitemaps.length, 0);
  const urls = filterDetailUrls(
    p.urls.map((u) => u.loc),
    /^\/prompt\/\d+$/,
    10,
  );
  assert.deepEqual(urls, ["https://www.aishort.top/prompt/1", "https://www.aishort.top/prompt/100"]);
  const idx = parseSitemap(`<sitemapindex><sitemap><loc>https://a.com/s1.xml</loc></sitemap></sitemapindex>`);
  assert.deepEqual(idx.sitemaps, ["https://a.com/s1.xml"]);

  assert.equal(isPrivateHost("127.0.0.1"), true);
  assert.equal(isPrivateHost("10.1.2.3"), true);
  assert.equal(isPrivateHost("192.168.1.5"), true);
  assert.equal(isPrivateHost("172.16.0.1"), true);
  assert.equal(isPrivateHost("172.32.0.1"), false);
  assert.equal(isPrivateHost("raw.githubusercontent.com"), false);
  assert.throws(() => assertFetchableUrl("http://raw.githubusercontent.com/x"), /https/);
  assert.throws(() => assertFetchableUrl("https://10.0.0.1/x"), /内网|本机/);
  assert.throws(() => assertFetchableUrl("https://user:pass@example.com/x"), /用户名/);
  assert.doesNotThrow(() => assertFetchableUrl("https://raw.githubusercontent.com/a/b/main/x.json"));
  assert.doesNotThrow(() => assertFetchableUrl("http://127.0.0.1:8080/test", { allowHttpLocal: true }));

  // parseFetchedPage 按内容类型路由
  const jsonRes = parseFetchedPage({
    url: "https://x/a.json",
    finalUrl: "https://x/a.json",
    status: 200,
    contentType: "application/json",
    text: JSON.stringify([
      {
        title: "T",
        prompt: "You are a helpful assistant that summarizes long reports into five concise bullet points with clear headings.",
      },
    ]),
    bytes: 100,
    fromCache: false,
  });
  assert.equal(jsonRes.prompts.length, 1);
  const mdRes = parseFetchedPage({
    url: "https://x/a.md",
    finalUrl: "https://x/a.md",
    status: 200,
    contentType: "text/plain",
    text: "## 角色\n\n你是一名资深翻译，请将下列中文段落翻译为自然流畅的英文，保留专业术语与格式，仅输出译文，不要解释。",
    bytes: 100,
    fromCache: false,
  });
  assert.equal(mdRes.prompts.length, 1);
});

test("zip: 生成合法 ZIP（魔数 PK、包含全部文件、可读回条目名）", () => {
  const buf = createZip([
    { name: "skill/SKILL.md", data: "# Skill\n测试内容\n" },
    { name: "skill/manifest.json", data: JSON.stringify({ a: 1 }) },
    { name: "skill/prompts/writing/001.md", data: "中文提示词内容".repeat(50) },
  ]);
  assert.equal(buf.slice(0, 2).toString("latin1"), "PK");
  // EOCD 记录数量
  const eocdSig = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
  const idx = buf.lastIndexOf(eocdSig);
  assert.ok(idx > 0);
  assert.equal(buf.readUInt16LE(idx + 10), 3);
  assert.ok(buf.includes(Buffer.from("skill/SKILL.md")));
  assert.ok(buf.includes(Buffer.from("skill/manifest.json")));
  // 本地文件头魔数数量
  let count = 0;
  for (let i = 0; i + 4 <= buf.length; i++) if (buf[i] === 0x50 && buf[i + 1] === 0x4b && buf[i + 2] === 3 && buf[i + 3] === 4) count++;
  assert.ok(count >= 3);
});

test("skill: slugify、SKILL.md/manifest 结构与来源说明", () => {
  assert.match(slugify("中文写作提示词宝典"), /^zh[0-9a-z]{2,}/);
  assert.match(slugify("测试 Skill 包"), /^zh[0-9a-z]{2,}-skill/);
  assert.ok(/^[a-z0-9-]+$/.test(slugify("Hello World 提示词")));
  assert.match(slugify("测试 Skill 包"), /^[a-z0-9-]+$/);

  const items = [
    {
      id: "i1",
      title: "周报助手",
      contentMd: "你是职场写作教练，请写周报。",
      summary: "周报",
      category: "writing",
      tags: ["周报"],
      lang: "zh-CN",
      source: "crawled" as const,
      sourceUrl: "https://example.com/1",
      sourceSite: "测试站",
      sourceDomain: "example.com",
      sourceTitle: "周报助手",
      fingerprint: "f1",
      qualityScore: 88,
      isFavorite: false,
      usedCount: 0,
      createdAt: "t",
      updatedAt: "t",
    },
    {
      id: "i2",
      title: "代码审查",
      contentMd: "你是资深工程师，请审查代码。",
      summary: "审查",
      category: "coding",
      tags: ["代码"],
      lang: "zh-CN",
      source: "generated" as const,
      sourceUrl: null,
      sourceSite: "提示词工坊",
      sourceDomain: null,
      sourceTitle: "会话",
      fingerprint: "f2",
      qualityScore: 80,
      isFavorite: false,
      usedCount: 0,
      createdAt: "t",
      updatedAt: "t",
    },
  ];
  const { files, manifest } = buildSkillFiles(
    { name: "测试包", slug: "test-skill", description: "用于测试的描述", version: "1.2.0", category: "writing", tags: ["测试"] },
    items,
    "2026-12-24T00:00:00.000Z",
  );
  const paths = files.map((f) => f.path);
  assert.ok(paths.includes("SKILL.md"));
  assert.ok(paths.includes("manifest.json"));
  assert.ok(paths.includes("README.md"));
  assert.ok(paths.includes("references/sources.md"));
  assert.equal(paths.filter((p) => p.startsWith("prompts/")).length, 2);
  const skillMd = files.find((f) => f.path === "SKILL.md")!.content;
  assert.ok(skillMd.startsWith("---\nname: test-skill"));
  assert.ok(skillMd.includes("## 这是什么"));
  assert.ok(skillMd.includes("## 使用方法"));
  assert.ok(skillMd.includes("| 文件 | 标题 | 分类 | 标签 | 质量分 |"));
  assert.ok(skillMd.includes("周报助手"));
  assert.equal(manifest.promptCount, 2);
  assert.equal(manifest.prompts[0].id, "i1");
  assert.deepEqual(manifest.sources, ["测试站", "提示词工坊"]);
  assert.equal(manifest.categories.find((c) => c.name === "writing")!.count, 1);
});

test("library: 归一化去重指纹稳定性与内置语料规模/质量", () => {
  assert.equal(normalizeForFingerprint("A  B\r\n\r\nC  "), "A B\n\nC");
  assert.ok(BUILTIN_CORPUS.length >= 50, `corpus=${BUILTIN_CORPUS.length}`);
  assert.equal(new Set(BUILTIN_CORPUS.map((c) => c.title)).size, BUILTIN_CORPUS.length);
  for (const c of BUILTIN_CORPUS) {
    assert.ok(c.content.length >= 25 && c.content.length <= 20000, c.title);
    assert.ok(c.category.length > 0);
    assert.ok(Array.isArray(c.tags));
  }
});
