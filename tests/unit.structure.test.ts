import test from "node:test";
import assert from "node:assert/strict";
import {
  MODULE_KEYS,
  parsePrompt,
  serializePrompt,
  validateStructure,
  mergeModules,
  diffLines,
  comparePrompts,
  extractPlaceholders,
  standardTitle,
  stripLeadingModuleHeadings,
  countChars,
} from "../src/shared/structure";

const STANDARD_ZH = `# 本周工作周报 · 提示词

## 1. 角色与定位

你是一名项目成员。

## 2. 任务与目标

撰写本周工作周报。

## 3. 背景与上下文

本周完成登录模块。

## 4. 约束与规则

1. 不编造数据。

## 5. 输出格式

Markdown 文档，不超过 500 字。

## 6. 语气与风格

客观、简洁。

## 7. 参考示例

（示例数据为虚构）

## 8. 执行步骤与自检

步骤：
1. 阅读背景。

自检：
- 是否遵守约束？
`;

const STANDARD_EN = `# Weekly Report · Prompt

## 1. Role & Positioning

You are a team member.

## 2. Task & Objective

Write a weekly report.

## 3. Context & Background

Completed login module.

## 4. Constraints & Rules

1. Do not fabricate data.

## 5. Output Format

Markdown document, under 500 words.

## 6. Tone & Style

Objective and concise.

## 7. Examples

(Fictional example data)

## 8. Execution Steps & Self-Check

Steps:
1. Read the context.

Self-check:
- Followed constraints?
`;

test("parsePrompt: 标准 8 模块解析、标题与正文", () => {
  const p = parsePrompt(STANDARD_ZH);
  assert.equal(p.modules.length, 8);
  assert.deepEqual(
    p.modules.map((m) => m.key),
    MODULE_KEYS,
  );
  assert.equal(p.preamble, "# 本周工作周报 · 提示词");
  assert.equal(p.detectedLang, "zh-CN");
  assert.equal(p.modules[0].body, "你是一名项目成员。");
  assert.equal(p.duplicateKeys.length, 0);
  assert.equal(p.unknownSections.length, 0);
});

test("parsePrompt: 英文标准标题识别为 en", () => {
  const p = parsePrompt(STANDARD_EN);
  assert.equal(p.modules.length, 8);
  assert.equal(p.detectedLang, "en");
  assert.deepEqual(
    p.modules.map((m) => m.key),
    MODULE_KEYS,
  );
});

test("parsePrompt: 缺模块 + 未知编号段落", () => {
  const text = `## 1. 角色与定位\n\nA\n\n## 3. 背景与上下文\n\nB\n\n## 9. 额外章节\n\nX\n\n## 无编号标题\n\nY`;
  const p = parsePrompt(text);
  assert.deepEqual(
    p.modules.map((m) => m.key),
    ["role", "context"],
  );
  assert.equal(p.unknownSections.length, 2);
  const v = validateStructure(p);
  assert.equal(v.ok, false);
  assert.deepEqual(v.missingKeys, ["task", "constraints", "format", "tone", "examples", "steps"]);
});

test("parsePrompt: 重复编号合并到同一模块并记 duplicateKeys", () => {
  const text = STANDARD_ZH.replace("## 5. 输出格式", "## 2. 任务与目标");
  const p = parsePrompt(text);
  const task = p.modules.find((m) => m.key === "task")!;
  assert.ok(task.body.includes("撰写本周工作周报"));
  assert.ok(task.body.includes("Markdown 文档"));
  assert.deepEqual(p.duplicateKeys, ["task"]);
  assert.equal(
    p.modules.some((m) => m.key === "format"),
    false,
  );
});

test("parsePrompt: 全角数字与空格容错、模块乱序重排", () => {
  const text = `## ２．任务与目标\n\nT\n\n## １．角色与定位\n\nR\n`;
  const p = parsePrompt(text);
  assert.deepEqual(
    p.modules.map((m) => m.key),
    ["task", "role"],
  );
  const v = validateStructure(p);
  assert.equal(v.wrongOrder, true);
  const s = serializePrompt(p, { lang: "zh-CN" });
  assert.ok(s.indexOf("## 1. 角色与定位") < s.indexOf("## 2. 任务与目标"));
});

test("parsePrompt: 剥离开头客套行（strippedPrefix）与外层 ```markdown 围栏", () => {
  const fenced = "```markdown\n" + STANDARD_ZH + "```";
  const p1 = parsePrompt(fenced);
  assert.equal(p1.modules.length, 8);
  assert.equal(p1.inCodeFence, true);
  const withPrefix = "好的，以下是提示词：\n\n" + STANDARD_ZH;
  const p2 = parsePrompt(withPrefix);
  assert.equal(p2.strippedPrefix, "好的，以下是提示词：");
  assert.equal(p2.modules.length, 8);
  assert.ok(p2.preamble.startsWith("# 本周工作周报"));
});

test("parsePrompt: ### 不切分模块，代码块内的 ## 不切分", () => {
  const text = `## 1. 角色与定位\n\n### 子标题\n\n内容\n\n\`\`\`\n## 代码注释\n\`\`\`\n\n## 2. 任务与目标\n\nT`;
  const p = parsePrompt(text);
  assert.deepEqual(
    p.modules.map((m) => m.key),
    ["role", "task"],
  );
  assert.ok(p.modules[0].body.includes("## 代码注释"));
});

test("parsePrompt: 空正文模块视为缺失（emptyKeys）", () => {
  const text = STANDARD_ZH.replace("你是一名项目成员。", "   ");
  const p = parsePrompt(text);
  const v = validateStructure(p);
  assert.equal(v.ok, false);
  assert.deepEqual(v.emptyKeys, ["role"]);
});

test("serializePrompt: 幂等，未知段落保留末尾", () => {
  const p = parsePrompt(STANDARD_ZH);
  const once = serializePrompt(p, { lang: "zh-CN" });
  const twice = serializePrompt(parsePrompt(once), { lang: "zh-CN" });
  assert.equal(once, twice);
  assert.ok(once.endsWith("\n"));
  const withUnknown = parsePrompt(STANDARD_ZH + "\n## 9. 附录\n\n附录内容\n");
  const out = serializePrompt(withUnknown, { lang: "zh-CN" });
  assert.ok(out.includes("## 9. 附录\n\n附录内容"));
});

test("serializePrompt: 英文标准标题切换", () => {
  const p = parsePrompt(STANDARD_ZH);
  const out = serializePrompt(p, { lang: "en" });
  assert.ok(out.includes("## 1. Role & Positioning"));
  assert.ok(out.includes("## 8. Execution Steps & Self-Check"));
  assert.equal(parsePrompt(out).detectedLang, "en");
});

test("validateStructure: 正常标准文本通过；超长与重复警告", () => {
  const ok = validateStructure(parsePrompt(STANDARD_ZH));
  assert.equal(ok.ok, true);
  assert.equal(ok.warnings.length, 0);
  const long = STANDARD_ZH.replace("你是一名项目成员。", "字".repeat(7000));
  const v = validateStructure(parsePrompt(long));
  assert.equal(v.tooLong, true);
  assert.ok(v.warnings.some((w) => w.code === "too_long"));
});

test("stripLeadingModuleHeadings: 剥离正文首部误带的二级标题", () => {
  const r = stripLeadingModuleHeadings("## 5. 输出格式\n\n正文内容\n\n## 6. 语气\n\n继续");
  assert.equal(r.stripped, true);
  assert.equal(r.body, "正文内容\n\n## 6. 语气\n\n继续");
});

test("mergeModules: 全量替换、未返回模块保持原文、preamble 保留", () => {
  const r = mergeModules(
    STANDARD_ZH,
    [{ key: "constraints", title: "x", body: "- 新约束 1\n- 新约束 2" }],
    { mode: "all" },
    { lang: "zh-CN" },
  );
  assert.deepEqual(r.changedModules, ["constraints"]);
  const parsed = parsePrompt(r.contentMd);
  assert.equal(parsed.preamble, "# 本周工作周报 · 提示词");
  assert.equal(parsed.modules.find((m) => m.key === "role")!.body, "你是一名项目成员。");
  assert.equal(parsed.modules.find((m) => m.key === "constraints")!.body, "- 新约束 1\n- 新约束 2");
  assert.equal(parsed.modules.length, 8);
});

test("mergeModules: 局部 scope 忽略越界 key 并记 warning", () => {
  const r = mergeModules(
    STANDARD_ZH,
    [
      { key: "constraints", body: "- 修改后的约束" },
      { key: "role", body: "被越界修改的角色" },
    ],
    { mode: "module", keys: ["constraints"] },
    { lang: "zh-CN" },
  );
  assert.deepEqual(r.changedModules, ["constraints"]);
  assert.ok(r.warnings.some((w) => w.code === "scope_violation"));
  assert.equal(parsePrompt(r.contentMd).modules.find((m) => m.key === "role")!.body, "你是一名项目成员。");
});

test("mergeModules: 正文与原文相同不计入 changedModules；重复 key 取第一条；剥离标题行", () => {
  const r = mergeModules(
    STANDARD_ZH,
    [
      { key: "role", body: "你是一名项目成员。" },
      { key: "task", body: "## 2. 任务与目标\n\n新的任务描述" },
      { key: "task", body: "第二条被忽略" },
      { key: "badkey", body: "x" },
    ],
    { mode: "all" },
    { lang: "zh-CN" },
  );
  assert.deepEqual(r.changedModules, ["task"]);
  assert.ok(r.warnings.some((w) => w.code === "heading_stripped"));
  assert.ok(r.warnings.some((w) => w.code === "invalid_module_key"));
  assert.equal(parsePrompt(r.contentMd).modules.find((m) => m.key === "task")!.body, "新的任务描述");
});

test("diffLines: 纯新增、纯删除、替换、无差异", () => {
  const same = diffLines("a\nb", "a\nb");
  assert.ok(same.every((l) => l.type === "equal"));
  const add = diffLines("a", "a\nb");
  assert.deepEqual(
    add.map((l) => l.type),
    ["equal", "insert"],
  );
  const del = diffLines("a\nb", "a");
  assert.deepEqual(
    del.map((l) => l.type),
    ["equal", "delete"],
  );
  const rep = diffLines("a\nb\nc", "a\nx\nc");
  assert.ok(rep.some((l) => l.type === "delete" && l.text === "b"));
  assert.ok(rep.some((l) => l.type === "insert" && l.text === "x"));
});

test("comparePrompts: 模块对齐、相同/不同版本、仅一侧模块", () => {
  const identical = comparePrompts(STANDARD_ZH, STANDARD_ZH);
  assert.equal(identical.identical, true);
  assert.equal(identical.summary.changedModules.length, 0);

  const modified = STANDARD_ZH.replace("1. 不编造数据。", "- 不编造数据。\n- 不出现表情符号。");
  const cmp = comparePrompts(STANDARD_ZH, modified);
  assert.equal(cmp.identical, false);
  assert.deepEqual(cmp.summary.changedModules, ["constraints"]);
  const mod = cmp.modules.find((m) => m.key === "constraints")!;
  assert.equal(mod.status, "changed");
  assert.ok(mod.lines.some((l) => l.type === "insert" && l.text.includes("不出现表情符号")));
  assert.equal(cmp.modules.find((m) => m.key === "role")!.status, "unchanged");

  const missing = STANDARD_ZH.replace(/## 7\. 参考示例[\s\S]*?(?=## 8\.)/, "");
  const cmp2 = comparePrompts(STANDARD_ZH, missing);
  const ex = cmp2.modules.find((m) => m.key === "examples")!;
  assert.equal(ex.status, "only_base");
  assert.ok(ex.lines.some((l) => l.type === "delete"));
  assert.ok(ex.lines.filter((l) => l.type === "insert").every((l) => l.text === ""));
});

test("extractPlaceholders: 提取去重占位符", () => {
  assert.deepEqual(extractPlaceholders("{{公司名称}} 与 {{ 产品名 }} 以及 {{公司名称}}"), ["公司名称", "产品名"]);
  assert.deepEqual(extractPlaceholders("没有占位符"), []);
});

test("standardTitle 与 countChars", () => {
  assert.equal(standardTitle("role", "zh-CN"), "1. 角色与定位");
  assert.equal(standardTitle("steps", "en"), "8. Execution Steps & Self-Check");
  assert.equal(countChars("a b\nc"), 3);
});
