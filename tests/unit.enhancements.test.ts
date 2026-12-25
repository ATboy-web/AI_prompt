import test from "node:test";
import assert from "node:assert/strict";
import { parseRobotsTxt, allowAllRobots } from "../src/server/crawl/robots";
import { buildFtsQuery } from "../src/server/services/libraryService";
import { comparePrompts } from "../src/shared/structure";

test("robots.txt：User-agent 分组、Disallow/Allow 最长前缀、通配符与 $ 锚点", () => {
  const txt = `
# 注释
User-agent: SomeBot
Disallow: /

User-agent: *
Disallow: /private/
Disallow: /prompt/secret
Allow: /private/public/
Disallow: /*.json$
Crawl-delay: 1.5
`;
  const r = parseRobotsTxt(txt, "promptcraft");
  assert.equal(r.allowed("/prompt/1"), true);
  assert.equal(r.allowed("/private/x"), false);
  assert.equal(r.allowed("/private/public/page"), true, "Allow 更长前缀优先");
  assert.equal(r.allowed("/prompt/secret/1"), false);
  assert.equal(r.allowed("/prompt/secret"), false);
  assert.equal(r.allowed("/data/list.json"), false, "通配 + $ 锚点");
  assert.equal(r.allowed("/data/list.json?x=1"), true, "$ 锚定结尾");
  assert.equal(r.allowed("/data/list.jsonl"), true);

  // 专用 agent 段优先于 *
  const specific = parseRobotsTxt("User-agent: *\nDisallow:\n\nUser-agent: PromptCraft\nDisallow: /admin\n", "promptcraft/1.0");
  assert.equal(specific.allowed("/admin"), false);
  assert.equal(specific.allowed("/prompt/1"), true);

  // 空 Disallow = 允许全部
  const open = parseRobotsTxt("User-agent: *\nDisallow:\n");
  assert.equal(open.allowed("/anything"), true);
  // 允许全部工具
  assert.equal(allowAllRobots().allowed("/x"), true);
  // 没有规则时默认允许
  assert.equal(parseRobotsTxt("").allowed("/x"), true);
});

test("buildFtsQuery：长词走 FTS 短语、短词（1–2 字）交给 LIKE、特殊字符被清理", () => {
  const a = buildFtsQuery("周报");
  assert.equal(a.fts, null);
  assert.deepEqual(a.short, ["周报"]);

  const b = buildFtsQuery("工作周报 周报 写作指导");
  assert.equal(b.fts, '"工作周报" AND "写作指导"');
  assert.deepEqual(b.short, ["周报"]);

  const c = buildFtsQuery('SQL "性能优化" test* (db)');
  assert.ok(c.fts && c.fts.includes('"sql"') && c.fts.includes('"性能优化"') && c.fts.includes('"test"'));
  assert.ok(!c.fts.includes("*"));
  assert.ok(!c.fts.includes("("));
  assert.deepEqual(c.short, ["db"]);

  const d = buildFtsQuery("   ");
  assert.equal(d.fts, null);
  assert.deepEqual(d.short, []);
});

test("comparePrompts：语义化变更摘要（新增约束/示例/步骤/精简/语气迁移/占位符增删）", () => {
  const base = [
    "## 1. 角色与定位",
    "你是一名产品经理。",
    "",
    "## 2. 任务目标",
    "写一份周报。",
    "",
    "## 3. 背景信息",
    "本周完成登录模块。",
    "",
    "## 4. 约束与要求",
    "只使用提供的事实。",
    "",
    "## 5. 输出格式",
    "Markdown 输出。",
    "",
    "## 6. 语气与风格",
    "语气正式、严谨。",
    "",
    "## 7. 参考示例",
    "无。",
    "",
    "## 8. 执行步骤与自检",
    "直接输出。",
  ].join("\n");
  const target = [
    "## 1. 角色与定位",
    "你是一名产品经理。",
    "",
    "## 2. 任务目标",
    "写一份给 {{公司名称}} 管理层的周报。",
    "",
    "## 3. 背景信息",
    "本周完成登录模块。",
    "",
    "## 4. 约束与要求",
    "只使用提供的事实。必须避免编造数据，最多 500 字，不得出现表情符号。",
    "",
    "## 5. 输出格式",
    "Markdown 表格输出。",
    "",
    "## 6. 语气与风格",
    "语气亲切、口语化。",
    "",
    "## 7. 参考示例",
    "例如：本周完成 3 项需求。",
    "",
    "## 8. 执行步骤与自检",
    "1. 先列事实\n2. 再写周报\n3. 最后自检",
  ].join("\n");
  const r = comparePrompts(base, target, "zh-CN");
  assert.equal(r.identical, false);
  assert.ok(r.summary.details && r.summary.details.length >= 4);
  const det = Object.fromEntries(r.summary.details!.map((d) => [d.key, d]));
  assert.ok(det.task.kinds.includes("改写") || det.task.kinds.length > 0);
  assert.deepEqual(det.task.placeholdersAdded, ["公司名称"]);
  assert.ok(det.constraints.kinds.includes("新增约束"));
  assert.ok(det.examples.kinds.includes("新增示例"));
  assert.ok(det.steps.kinds.includes("补充步骤"));
  assert.ok(det.format.kinds.includes("明确输出格式") || det.format.kinds.includes("改写"));
  assert.ok(det.tone.kinds.length > 0);
  assert.ok(det.task.brief.includes(det.task.title.replace(/^\d+\.\s*/, "")));
  assert.ok(typeof det.constraints.charDelta === "number" && det.constraints.charDelta > 0);
  assert.equal(r.summary.toneShift, "正式 → 亲切口语");
  assert.ok(r.summary.charsBase && r.summary.charsTarget && r.summary.charsTarget > r.summary.charsBase);
  // 相同内容 → 无 details
  const same = comparePrompts(base, base, "zh-CN");
  assert.equal(same.identical, true);
  assert.equal(same.summary.details?.length ?? 0, 0);
});
