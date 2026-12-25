import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { BUILTIN_CORPUS } from "../src/server/crawl/builtinCorpus";
import { BUILTIN_PROMPTS } from "../src/server/services/libraryService";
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

test("内置提示词语料已扩充到 400+ 条并覆盖全部分类、无重复标题", () => {
  assert.ok(BUILTIN_CORPUS.length >= 400, `corpus=${BUILTIN_CORPUS.length}`);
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
