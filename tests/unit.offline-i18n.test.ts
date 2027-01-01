import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { BUILTIN_CORPUS } from "../src/server/crawl/builtinCorpus";
import { BUILTIN_PROMPTS } from "../src/server/services/libraryService";
import { HELP_SECTIONS, TOUR_STEPS } from "../src/web/lib/helpContent";
import {
  BUILTIN_OFFLINE_MODEL,
  resolveModelConfig,
  isConfigUsable,
  persistableModelConfigId,
} from "../src/server/services/settingsService";
import type { AppContext } from "../src/server/context";

// 读取翻译词典：覆盖常见 UI 文案
const dictPath = path.join(process.cwd(), "src/web/lib/zh-en.json");
const dict: Record<string, string> = JSON.parse(fs.readFileSync(dictPath, "utf8"));

test("内置离线引擎：无任何模型配置时自动回退内置离线引擎；外键持久化 id 为 null", () => {
  assert.equal(BUILTIN_OFFLINE_MODEL.providerType, "mock");
  assert.equal(BUILTIN_OFFLINE_MODEL.id, "builtin-offline");
  assert.equal(persistableModelConfigId(BUILTIN_OFFLINE_MODEL), null);
  assert.equal(persistableModelConfigId({ ...BUILTIN_OFFLINE_MODEL, id: "cfg_1" }), "cfg_1");
  assert.equal(persistableModelConfigId({ ...BUILTIN_OFFLINE_MODEL, id: "mock" }), null);
  // 伪造空库上下文：没有 llm_configs 行 → resolveModelConfig 回退到内置离线引擎
  const fakeCtx: any = {
    config: { mockLlm: false },
    db: { get: () => undefined, all: () => [] },
  };
  const cfg = resolveModelConfig(fakeCtx as AppContext, null);
  assert.equal(cfg?.id, "builtin-offline");
  assert.equal(isConfigUsable(fakeCtx as AppContext, cfg), true);
  // MOCK_LLM=1 且未配置模型：返回 Mock 离线演示引擎（测试兼容）
  const mockCtx: any = { config: { mockLlm: true }, db: { get: () => undefined, all: () => [] } };
  assert.equal(resolveModelConfig(mockCtx as AppContext, null)?.id, "mock");
});

test("内置提示词语料已扩充到 600+ 条并覆盖全部分类、无重复标题；精编模板 10 分类均衡", () => {
  assert.ok(BUILTIN_CORPUS.length >= 600, `corpus=${BUILTIN_CORPUS.length}`);
  const titles = new Set(BUILTIN_CORPUS.map((c) => c.title));
  assert.equal(titles.size, BUILTIN_CORPUS.length, "标题不应重复");
  const cats = new Set(BUILTIN_CORPUS.map((c) => c.category));
  for (const c of [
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
    assert.ok(cats.has(c), `缺少分类 ${c}`);
  }
  for (const c of BUILTIN_CORPUS) {
    assert.ok(c.content.length >= 25 && c.content.length <= 20000, `${c.title} 长度异常=${c.content.length}`);
    assert.ok(Array.isArray(c.tags));
  }
  // 精编模板：150 条、10 分类各 15 条、均带一句话摘要与质量分
  const templates = BUILTIN_CORPUS.filter((c) => c.collection === "template");
  const tplByCat: Record<string, number> = {};
  for (const c of templates) {
    tplByCat[c.category] = (tplByCat[c.category] ?? 0) + 1;
    assert.ok(c.title.length >= 3 && c.title.length <= 30, `模板标题长度：${c.title}`);
    assert.ok(c.summary && c.summary.length >= 8 && c.summary.length <= 80, `模板摘要缺失：${c.title}`);
    assert.ok(typeof c.qualityScore === "number" && c.qualityScore >= 80, `模板质量分缺失：${c.title}`);
    assert.ok(c.tags.length >= 2, `模板标签不足：${c.title}`);
  }
  for (const [cat, n] of Object.entries(tplByCat)) {
    assert.ok(n >= 15, `分类 ${cat} 精编模板不足 15 条（${n}）`);
  }
  assert.ok(templates.length >= 150, `templates=${templates.length}`);
  // 10 条内置示例保持不变
  assert.equal(BUILTIN_PROMPTS.length, 10);
});

test("中英词典：包含核心 UI 文案（按钮/设置/提示词库/模型设置等），且值非空", () => {
  const required = [
    "保存",
    "取消",
    "删除",
    "编辑",
    "刷新",
    "复制",
    "关闭",
    "设置",
    "模型",
    "联网搜索",
    "用量",
    "提示词库",
    "返回首页",
    "浅色",
    "深色",
    "跟随系统",
  ];
  for (const k of required) {
    assert.ok(typeof dict[k] === "string" && dict[k].trim().length > 0, `缺少译文：${k}`);
  }
  assert.ok(Object.keys(dict).length >= 1000, `词条数=${Object.keys(dict).length}`);
});

test("帮助中心与新手引导：中英双语内容完整、无空条目", () => {
  const cjk = /[\u4e00-\u9fff]/;
  const checkPair = (v: { zh: string; en: string }, label: string) => {
    assert.ok(v.zh.trim().length >= 2, `${label} 缺少中文`);
    assert.ok(v.en.trim().length >= 2, `${label} 缺少英文`);
    assert.ok(cjk.test(v.zh), `${label} 中文应为中文`);
    // 英文文案不应残留中文（允许「中文」「English」等界面语言名称的说明性提及）
    const enStripped = v.en.replace(/中文/g, "");
    assert.ok(!cjk.test(enStripped), `${label} 英文含中文：${v.en}`);
  };
  assert.ok(HELP_SECTIONS.length >= 8, `帮助分节=${HELP_SECTIONS.length}`);
  const ids = new Set<string>();
  let itemCount = 0;
  for (const s of HELP_SECTIONS) {
    assert.ok(!ids.has(s.id), `重复分节 ${s.id}`);
    ids.add(s.id);
    checkPair(s.title, `分节 ${s.id}.title`);
    if (s.intro) checkPair(s.intro, `分节 ${s.id}.intro`);
    for (const g of s.groups ?? []) {
      if (g.heading) checkPair(g.heading, `分节 ${s.id}.heading`);
      for (const [i, it] of g.items.entries()) {
        checkPair(it, `分节 ${s.id}.item[${i}]`);
        itemCount++;
      }
    }
  }
  assert.ok(itemCount >= 60, `帮助条目数=${itemCount}`);
  // 覆盖核心主题
  for (const id of ["start", "modules", "revise", "library", "skill", "models", "data", "shortcuts", "faq"]) {
    assert.ok(ids.has(id), `缺少帮助分节 ${id}`);
  }
  assert.ok(TOUR_STEPS.length >= 4, `引导步数=${TOUR_STEPS.length}`);
  for (const [i, t] of TOUR_STEPS.entries()) {
    checkPair(t.title, `引导第 ${i + 1} 步标题`);
    checkPair(t.body, `引导第 ${i + 1} 步正文`);
    for (const tip of t.tips ?? []) checkPair(tip, `引导第 ${i + 1} 步要点`);
  }
});
