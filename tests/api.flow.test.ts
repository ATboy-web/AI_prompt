import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { req, postSse, startTestServer, createGeneratedSession, type TestServer } from "./helpers";
import { setMockScenario, resetMockScenario } from "../src/server/llm/mockAdapter";

let ts: TestServer;
before(async () => {
  ts = await startTestServer();
});
after(async () => {
  await ts.close();
});

test("health + 会话 CRUD + 校验 + 幂等 + 列表搜索", async () => {
  const h = await req(ts.base, "GET", "/api/health");
  assert.equal(h.status, 200);
  assert.equal(h.body.ok, true);
  assert.equal(h.body.mockLlm, true);

  // 空输入校验
  let r = await req(ts.base, "POST", "/api/sessions", { rawInput: "   " });
  assert.equal(r.status, 400);
  assert.equal(r.body.error.code, "VALIDATION_FAILED");
  r = await req(ts.base, "POST", "/api/sessions", { rawInput: "！？。" });
  assert.equal(r.status, 400);
  r = await req(ts.base, "POST", "/api/sessions", { rawInput: "字".repeat(4001) });
  assert.equal(r.status, 400);

  // 创建 + 幂等键
  const key = "idem-" + Date.now();
  const c1 = await req(
    ts.base,
    "POST",
    "/api/sessions",
    { rawInput: "帮我写个周报，这周完成了登录模块、修复 3 个 bug、参加 2 次评审会" },
    { "Idempotency-Key": key },
  );
  assert.equal(c1.status, 201);
  assert.equal(c1.body.session.status, "draft");
  assert.equal(c1.body.session.title.length <= 20, true);
  const c2 = await req(
    ts.base,
    "POST",
    "/api/sessions",
    { rawInput: "帮我写个周报，这周完成了登录模块、修复 3 个 bug、参加 2 次评审会" },
    { "Idempotency-Key": key },
  );
  assert.equal(c2.body.session.id, c1.body.session.id);
  assert.equal(c2.headers.get("idempotency-replayed"), "true");
  const sid = c1.body.session.id;

  // 重命名
  r = await req(ts.base, "PATCH", `/api/sessions/${sid}`, { title: "周报草稿" });
  assert.equal(r.status, 200);
  assert.equal(r.body.session.title, "周报草稿");
  r = await req(ts.base, "PATCH", `/api/sessions/${sid}`, { title: "" });
  assert.equal(r.status, 400);
  r = await req(ts.base, "PATCH", `/api/sessions/${sid}`, { title: "标".repeat(31) });
  assert.equal(r.status, 400);

  // 列表与搜索过滤
  await req(ts.base, "POST", "/api/sessions", { rawInput: "写一篇小红书文案，介绍便携咖啡机，语气活泼" });
  r = await req(ts.base, "GET", "/api/sessions");
  assert.equal(r.status, 200);
  assert.ok(r.body.items.length >= 2);
  assert.equal(r.body.items[0].updatedAt >= r.body.items[1].updatedAt, true);
  r = await req(ts.base, "GET", "/api/sessions?q=" + encodeURIComponent("咖啡机"));
  assert.equal(r.body.items.length, 1);
  assert.ok(r.body.items[0].rawInputPreview.includes("咖啡机"));
  r = await req(ts.base, "GET", "/api/sessions?limit=1");
  assert.equal(r.body.items.length, 1);
  assert.equal(r.body.hasMore, true);
  assert.ok(r.body.nextCursor);
  const r2 = await req(ts.base, "GET", `/api/sessions?limit=1&cursor=${encodeURIComponent(r.body.nextCursor)}`);
  assert.equal(r2.body.items.length, 1);
  assert.notEqual(r2.body.items[0].id, r.body.items[0].id);

  // 删除
  const del = await req(ts.base, "DELETE", `/api/sessions/${sid}`);
  assert.equal(del.status, 204);
  r = await req(ts.base, "GET", `/api/sessions/${sid}`);
  assert.equal(r.status, 404);
  assert.equal(r.body.error.code, "NOT_FOUND");
});

test("完整主链路：分析 → 追问(跳过) → ready → Brief → SSE 生成 v1 → 8 模块", async () => {
  const c = await req(ts.base, "POST", "/api/sessions", { rawInput: "帮我写个周报，这周做了用户登录模块、修了 3 个 bug、开了两次评审会" });
  const sid = c.body.session.id;

  // 分析
  const a = await req(ts.base, "POST", `/api/sessions/${sid}/analyze`, {});
  assert.equal(a.status, 200);
  assert.equal(a.body.analysis.decision, "ask");
  assert.ok(a.body.analysis.questions.length >= 1 && a.body.analysis.questions.length <= 4);
  assert.equal(a.body.session.status, "clarifying");
  const qs = a.body.analysis.questions;
  // 槽位顺序 goal → audience → background → constraints → output_format → length → tone_style
  const prio: Record<string, number> = { goal: 1, audience: 2, background: 3, constraints: 4, output_format: 5, length: 6, tone_style: 7 };
  for (let i = 1; i < qs.length; i++) assert.ok(prio[qs[i].slot] >= prio[qs[i - 1].slot]);
  for (const q of qs) {
    assert.ok(["single", "multiple", "text"].includes(q.type));
    assert.ok(q.default && q.default.length > 0);
    assert.ok(q.id && q.reason);
    if (q.type === "single") {
      assert.ok(q.options.length >= 2 && q.options.length <= 4);
      assert.equal(q.options.filter((o: any) => o.recommended).length, 1);
      assert.ok(q.options.some((o: any) => o.value === q.default));
    }
  }
  // 缺项校验：没有任何答案且未点全部跳过
  let bad = await req(ts.base, "POST", `/api/sessions/${sid}/answers`, { round: 1, answers: [] });
  assert.equal(bad.status, 400);
  // 非当前轮问题
  bad = await req(ts.base, "POST", `/api/sessions/${sid}/answers`, { round: 1, answers: [{ questionId: "q_unknown_1", kind: "skip" }] });
  assert.equal(bad.status, 400);
  // 错误 round
  bad = await req(ts.base, "POST", `/api/sessions/${sid}/answers`, {
    round: 2,
    answers: qs.map((q: any) => ({ questionId: q.id, kind: "skip" })),
  });
  assert.equal(bad.status, 400);
  // 选项不在范围
  const singleQ = qs.find((q: any) => q.type === "single");
  if (singleQ) {
    bad = await req(ts.base, "POST", `/api/sessions/${sid}/answers`, {
      round: 1,
      answers: qs.map((q: any) => ({
        questionId: q.id,
        kind: q.id === singleQ.id ? "option" : "skip",
        value: q.id === singleQ.id ? "不存在的选项" : "",
      })),
    });
    assert.equal(bad.status, 400);
  }

  // 全部跳过
  const answers = qs.map((q: any) => ({ questionId: q.id, kind: "skip" }));
  const ans = await req(ts.base, "POST", `/api/sessions/${sid}/answers`, { round: 1, answers, extraNote: "下周计划待定" });
  assert.equal(ans.status, 200);
  if (ans.body.decision === "ask") {
    assert.equal(ans.body.round, 2);
    assert.ok(ans.body.analysis.questions.length >= 1 && ans.body.analysis.questions.length <= 2);
    // 幂等：相同 round 重复提交返回当前状态（不报错）
    const again = await req(ts.base, "POST", `/api/sessions/${sid}/answers`, { round: 1, answers });
    assert.equal(again.status, 200);
    const qs2 = ans.body.analysis.questions;
    const ans2 = await req(ts.base, "POST", `/api/sessions/${sid}/answers`, {
      round: 2,
      answers: qs2.map((q: any) => ({ questionId: q.id, kind: "skip" })),
    });
    assert.equal(ans2.status, 200);
    assert.equal(ans2.body.decision, "ready");
    assert.equal(ans2.body.session.status, "ready");
    assert.ok(ans2.body.brief);
  } else {
    assert.equal(ans.body.decision, "ready");
    assert.equal(ans.body.session.status, "ready");
    assert.ok(ans.body.brief);
  }
  // 状态幂等：ready 后再 answers 返回 ready 现状
  const idemReady = await req(ts.base, "POST", `/api/sessions/${sid}/answers`, { round: 1, answers });
  assert.equal(idemReady.status, 200);
  assert.equal(idemReady.body.decision, "ready");

  // Brief 结构
  const briefRes = await req(ts.base, "GET", `/api/sessions/${sid}/brief`);
  assert.equal(briefRes.status, 200);
  const brief = briefRes.body.brief;
  for (const k of ["goal", "audience", "background", "outputFormat", "toneStyle", "length"]) {
    assert.ok(typeof brief[k].value === "string" && brief[k].value.length > 0, `missing ${k}`);
    assert.ok(["user", "answer", "inferred", "default"].includes(brief[k].source));
  }
  assert.ok(brief.constraints.length >= 1);
  assert.ok(Array.isArray(brief.assumptions) && brief.assumptions.length > 0);
  assert.ok(brief.assumptions.some((a: string) => a.includes("未确认")));
  assert.equal(brief.rawInput, "帮我写个周报，这周做了用户登录模块、修了 3 个 bug、开了两次评审会");
  assert.ok(brief.task.domain && brief.task.action && brief.task.actionType);

  // 生成 SSE
  const gen = await postSse(ts.base, `/api/sessions/${sid}/generate`, { mode: "initial" });
  assert.equal(gen.status, 200);
  assert.ok(gen.contentType.includes("text/event-stream"));
  const events = gen.frames.map((f) => f.event);
  assert.ok(events.includes("meta"));
  assert.ok(events.filter((e) => e === "delta").length >= 2);
  assert.equal(events[events.length - 1], "done");
  const done = gen.frames.find((f) => f.event === "done")!.data;
  const v = done.version;
  assert.equal(v.versionNo, 1);
  assert.equal(v.modules.length, 8);
  assert.deepEqual(
    v.modules.map((m: any) => m.title),
    [
      "1. 角色与定位",
      "2. 任务与目标",
      "3. 背景与上下文",
      "4. 约束与规则",
      "5. 输出格式",
      "6. 语气与风格",
      "7. 参考示例",
      "8. 执行步骤与自检",
    ],
  );
  assert.ok(v.contentMd.includes("## 8. 执行步骤与自检"));
  const streamed = gen.frames
    .filter((f) => f.event === "delta")
    .map((f) => f.data.text)
    .join("");
  assert.equal(streamed.trim(), v.contentMd.trim());
  assert.equal(done.session.status, "reviewing");

  // 详情
  const detail = await req(ts.base, "GET", `/api/sessions/${sid}`);
  assert.equal(detail.body.session.status, "reviewing");
  assert.equal(detail.body.session.currentVersionId, v.id);
  assert.equal(detail.body.version.versionNo, 1);
  assert.equal(detail.body.versions.length, 1);
  assert.equal(detail.body.version.modules.length, 8);

  // 重复 initial 生成 → 409 状态冲突
  const conflict = await postSse(ts.base, `/api/sessions/${sid}/generate`, { mode: "initial" });
  assert.equal(conflict.status, 409);
  assert.equal(JSON.parse(conflict.raw).error.code, "SESSION_STATE_CONFLICT");

  // 导出
  const exp = await fetch(`${ts.base}/api/sessions/${sid}/export?format=md`);
  assert.equal(exp.status, 200);
  assert.ok((exp.headers.get("content-type") || "").includes("text/markdown"));
  assert.ok((exp.headers.get("content-disposition") || "").includes("attachment"));
  assert.ok((exp.headers.get("content-disposition") || "").includes(".md"));
  const expText = await exp.text();
  assert.equal(expText, v.contentMd);

  // 重新生成 v2
  const regen = await postSse(ts.base, `/api/sessions/${sid}/generate`, { mode: "regenerate" });
  const done2 = regen.frames.find((f) => f.event === "done")!.data;
  assert.equal(done2.version.versionNo, 2);
  assert.equal(done2.version.source, "regenerate");
  assert.equal(
    regen.frames.some((f) => f.event === "delta"),
    true,
  );
});

test("高分充分需求 + R6 不追问 → 直接 generate，不进入 clarifying", async () => {
  const c = await req(ts.base, "POST", "/api/sessions", {
    rawInput:
      "以资深产品经理口吻，为内部季度复盘会写一页执行摘要，Markdown 格式，含结论、数据、下季重点，不超过 600 字，语气客观，不要编造数据，不要追问",
  });
  const sid = c.body.session.id;
  const a = await req(ts.base, "POST", `/api/sessions/${sid}/analyze`, {});
  assert.equal(a.status, 200);
  assert.equal(a.body.analysis.decision, "generate");
  assert.equal(a.body.analysis.questions.length, 0);
  assert.equal(a.body.analysis.forced, true);
  assert.equal(a.body.session.status, "ready");
  assert.ok(a.body.brief);
});

test("手动编辑：整篇 / 单模块 / 无变化 / 草稿无关（服务端）→ 新版本", async () => {
  const {
    sessionId: sid,
    versionId: v1,
    contentMd,
  } = await createGeneratedSession(ts.base, "帮我写个周报，这周做了登录模块、修了 3 个 bug、开了两次评审会，语气客观");

  // 无变化
  let r = await req(ts.base, "POST", `/api/sessions/${sid}/versions`, { baseVersionId: v1, mode: "whole", contentMd });
  assert.equal(r.status, 409);
  assert.equal(r.body.error.code, "NO_CHANGES");

  // 版本冲突
  r = await req(ts.base, "POST", `/api/sessions/${sid}/versions`, {
    baseVersionId: "stale-id",
    mode: "whole",
    contentMd: contentMd + "\n",
  });
  assert.equal(r.status, 409);
  assert.equal(r.body.error.code, "VERSION_CONFLICT");

  // 整篇编辑
  const edited = contentMd.replace("## 6. 语气与风格\n\n", "## 6. 语气与风格\n\n- 不使用感叹号。\n");
  r = await req(ts.base, "POST", `/api/sessions/${sid}/versions`, { baseVersionId: v1, mode: "whole", contentMd: edited });
  assert.equal(r.status, 201);
  const v2 = r.body.version;
  assert.equal(v2.versionNo, 2);
  assert.equal(v2.source, "manual");
  assert.equal(v2.changeType, "manual_edit");
  assert.deepEqual(v2.changedModules, ["tone"]);
  assert.equal(v2.note, "手动编辑：整篇");

  // 单模块编辑
  const newBody = "- 客观、简洁、书面。\n- 不使用感叹号与口语。";
  r = await req(ts.base, "POST", `/api/sessions/${sid}/versions`, {
    baseVersionId: v2.id,
    mode: "module",
    moduleKey: "tone",
    body: newBody,
  });
  assert.equal(r.status, 201);
  const v3 = r.body.version;
  assert.equal(v3.versionNo, 3);
  assert.deepEqual(v3.changedModules, ["tone"]);
  assert.equal(v3.note, "手动编辑：6. 语气与风格");
  assert.equal(v3.modules.find((m: any) => m.key === "tone").body, newBody);
  assert.equal(v3.modules.find((m: any) => m.key === "role").body, v2.modules.find((m: any) => m.key === "role").body);

  // 非法模块
  r = await req(ts.base, "POST", `/api/sessions/${sid}/versions`, {
    baseVersionId: v3.id,
    mode: "module",
    moduleKey: "not_a_module",
    body: "x",
  });
  assert.equal(r.status, 400);
  // 超长
  r = await req(ts.base, "POST", `/api/sessions/${sid}/versions`, { baseVersionId: v3.id, mode: "whole", contentMd: "字".repeat(20001) });
  assert.equal(r.status, 400);
});

test("版本列表、单版本、对比、恢复（任意历史版本，内容逐字节一致，恢复本身产生新版本）", async () => {
  const {
    sessionId: sid,
    versionId: v1,
    contentMd: c1,
  } = await createGeneratedSession(ts.base, "帮我写个周报，这周做了登录模块、修了 3 个 bug、开了两次评审会");
  const edited = c1.replace("## 1. 角色与定位\n\n", "## 1. 角色与定位\n\n- 你是资深职场写作教练。\n");
  let r = await req(ts.base, "POST", `/api/sessions/${sid}/versions`, { baseVersionId: v1, mode: "whole", contentMd: edited });
  const v2 = r.body.version;

  // 列表不含 contentMd
  r = await req(ts.base, "GET", `/api/sessions/${sid}/versions`);
  assert.equal(r.status, 200);
  assert.equal(r.body.items.length, 2);
  assert.equal(r.body.items[0].versionNo, 2);
  assert.equal(r.body.items[0].contentMd, undefined);
  assert.equal(r.body.currentVersionId, v2.id);

  // 单版本
  r = await req(ts.base, "GET", `/api/sessions/${sid}/versions/${v1}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.version.contentMd, c1);

  // 对比
  r = await req(ts.base, "GET", `/api/sessions/${sid}/versions/compare?baseVersionId=${v1}&targetVersionId=${v2.id}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.identical, false);
  assert.deepEqual(r.body.summary.changedModules, ["role"]);
  const roleMod = r.body.modules.find((m: any) => m.key === "role");
  assert.equal(roleMod.status, "changed");
  assert.ok(roleMod.lines.some((l: any) => l.type === "insert" && l.text.includes("资深职场写作教练")));
  assert.equal(r.body.modules.find((m: any) => m.key === "task").status, "unchanged");
  // 相同版本对比
  r = await req(ts.base, "GET", `/api/sessions/${sid}/versions/compare?baseVersionId=${v2.id}&targetVersionId=${v2.id}`);
  assert.equal(r.body.identical, true);
  // 缺少参数
  r = await req(ts.base, "GET", `/api/sessions/${sid}/versions/compare?baseVersionId=${v2.id}`);
  assert.equal(r.status, 400);

  // 恢复 v1（以当前 v2 为 base 校验）
  r = await req(ts.base, "POST", `/api/sessions/${sid}/versions/${v1}/restore`, { baseVersionId: v2.id });
  assert.equal(r.status, 201);
  const v3 = r.body.version;
  assert.equal(v3.versionNo, 3);
  assert.equal(v3.source, "restore");
  assert.equal(v3.changeType, "restore");
  assert.equal(v3.restoredFromVersionId, v1);
  assert.equal(v3.note, "恢复自 v1");
  assert.equal(v3.contentMd, c1);
  assert.deepEqual(v3.changedModules, ["role"]);
  assert.equal(r.body.session.currentVersionId, v3.id);

  // 再次恢复 v1（恢复为当前 v3 相同内容）→ 仍产生新版本，note 说明一致
  r = await req(ts.base, "POST", `/api/sessions/${sid}/versions/${v1}/restore`, { baseVersionId: v3.id });
  assert.equal(r.status, 201);
  assert.equal(r.body.version.versionNo, 4);
  assert.equal(r.body.version.note, "恢复自 v1（与当前版本内容一致）");
  assert.equal(r.body.version.contentMd, c1);
  assert.deepEqual(r.body.version.changedModules, []);

  // 版本冲突
  r = await req(ts.base, "POST", `/api/sessions/${sid}/versions/${v1}/restore`, { baseVersionId: v2.id });
  assert.equal(r.status, 409);
  assert.equal(r.body.error.code, "VERSION_CONFLICT");
  // 不存在版本
  r = await req(ts.base, "POST", `/api/sessions/${sid}/versions/nope/restore`, {
    baseVersionId: r.body.error.details?.currentVersionId ?? "x",
  });
  assert.equal(r.status, 404);

  // 历史仍完整
  r = await req(ts.base, "GET", `/api/sessions/${sid}/versions`);
  assert.equal(r.body.items.length, 4);
  assert.deepEqual(
    r.body.items.map((v: any) => v.versionNo),
    [4, 3, 2, 1],
  );
});

test("快捷操作：加强/精简/翻译/局部 scope/越界忽略/失败不产生版本", async () => {
  const { sessionId: sid, versionId: v1 } = await createGeneratedSession(
    ts.base,
    "帮我写个周报，这周做了登录模块、修了 3 个 bug、开了两次评审会",
  );
  const detail0 = await req(ts.base, "GET", `/api/sessions/${sid}`);
  const versionsBefore = detail0.body.versions.length;

  // 加强（全量，mock 默认返回 constraints, steps）
  let r = await req(ts.base, "POST", `/api/sessions/${sid}/revise`, {
    baseVersionId: v1,
    type: "quick_action",
    action: "strengthen",
    scope: { mode: "all" },
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.decision, "applied");
  const v2 = r.body.version;
  assert.equal(v2.versionNo, 2);
  assert.equal(v2.source, "quick_action");
  assert.equal(v2.action, "strengthen");
  assert.equal(v2.note, "加强：全部模块");
  assert.deepEqual(v2.changedModules, ["constraints", "steps"]);
  assert.equal(r.body.session.status, "reviewing");

  // 局部：仅 format。mock 返回 format, steps（不在 scope）→ steps 越界被忽略并警告
  setMockScenario({
    revise: {
      summary: "已精简",
      need_clarify: false,
      clarify_question: "",
      changes: [
        { key: "format", title: "x", body: "新的格式要求（精简）" },
        { key: "steps", title: "x", body: "越界的步骤修改" },
      ],
    },
  });
  r = await req(ts.base, "POST", `/api/sessions/${sid}/revise`, {
    baseVersionId: v2.id,
    type: "quick_action",
    action: "simplify",
    scope: { mode: "module", keys: ["format"] },
  });
  resetMockScenario();
  assert.equal(r.status, 200);
  const v3 = r.body.version;
  assert.deepEqual(v3.changedModules, ["format"]);
  assert.ok(v3.warnings.some((w: any) => w.code === "scope_violation"));
  assert.equal(v3.modules.find((m: any) => m.key === "steps").body, v2.modules.find((m: any) => m.key === "steps").body);
  assert.equal(v3.note, "精简：模块：输出格式");
  assert.equal(v3.modules.find((m: any) => m.key === "format").body, "新的格式要求（精简）");

  // 翻译为 English（全量、切换标准标题与 lang）
  r = await req(ts.base, "POST", `/api/sessions/${sid}/revise`, {
    baseVersionId: v3.id,
    type: "quick_action",
    action: "translate",
    targetLang: "en",
    scope: { mode: "all" },
  });
  assert.equal(r.status, 200);
  const v4 = r.body.version;
  assert.equal(v4.lang, "en");
  assert.equal(v4.changedModules.length, 8);
  assert.ok(v4.contentMd.includes("## 1. Role & Positioning"));
  assert.ok(v4.contentMd.includes("## 8. Execution Steps & Self-Check"));
  assert.ok(!v4.contentMd.includes("## 1. 角色与定位"));
  // 翻译到相同语言 → 校验失败
  r = await req(ts.base, "POST", `/api/sessions/${sid}/revise`, {
    baseVersionId: v4.id,
    type: "quick_action",
    action: "translate",
    targetLang: "en",
    scope: { mode: "all" },
  });
  assert.equal(r.status, 400);
  // 翻译回中文
  r = await req(ts.base, "POST", `/api/sessions/${sid}/revise`, {
    baseVersionId: v4.id,
    type: "quick_action",
    action: "translate",
    targetLang: "zh-CN",
    scope: { mode: "all" },
  });
  assert.equal(r.status, 200);
  const v5 = r.body.version;
  assert.equal(v5.lang, "zh-CN");
  assert.ok(v5.contentMd.includes("## 1. 角色与定位"));

  // 非法 action
  r = await req(ts.base, "POST", `/api/sessions/${sid}/revise`, {
    baseVersionId: v5.id,
    type: "quick_action",
    action: "explode",
    scope: { mode: "all" },
  });
  assert.equal(r.status, 400);

  // 模型失败 → 502，不产生版本，保持 reviewing
  setMockScenario({ error: { code: "LLM_UPSTREAM_ERROR" } });
  r = await req(ts.base, "POST", `/api/sessions/${sid}/revise`, {
    baseVersionId: v5.id,
    type: "quick_action",
    action: "enrich",
    scope: { mode: "all" },
  });
  resetMockScenario();
  assert.equal(r.status, 502);
  assert.equal(r.body.error.code, "LLM_UPSTREAM_ERROR");
  const detail = await req(ts.base, "GET", `/api/sessions/${sid}`);
  assert.equal(detail.body.session.status, "reviewing");
  assert.equal(detail.body.session.currentVersionId, v5.id);
  assert.equal(detail.body.versions.length, 5);
  assert.ok(versionsBefore >= 1);

  // 旧 baseVersionId → 409 VERSION_CONFLICT
  r = await req(ts.base, "POST", `/api/sessions/${sid}/revise`, {
    baseVersionId: v1,
    type: "quick_action",
    action: "enrich",
    scope: { mode: "all" },
  });
  assert.equal(r.status, 409);
  assert.equal(r.body.error.code, "VERSION_CONFLICT");
});

test("自然语言指令：成功应用 / 澄清气泡与连续澄清上限 / 无内容变化说明", async () => {
  const { sessionId: sid, versionId: v1 } = await createGeneratedSession(
    ts.base,
    "帮我写个周报，这周做了登录模块、修了 3 个 bug、开了两次评审会",
  );

  // 不可执行指令：mock 返回 need_clarify
  setMockScenario({
    revise: {
      summary: "超出能力范围",
      need_clarify: true,
      clarify_question: "我无法直接发送消息，你希望改成补充语气要求吗？",
      changes: [],
    },
  });
  let r = await req(ts.base, "POST", `/api/sessions/${sid}/revise`, {
    baseVersionId: v1,
    type: "instruction",
    instruction: "帮我发到微信",
    scope: { mode: "all" },
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.decision, "clarify");
  assert.equal(r.body.clarify.attempt, 1);
  assert.ok(r.body.clarify.question.includes("无法直接发送"));
  assert.equal(r.body.version, undefined);
  // 第二次相同指令 → clarify attempt 2
  r = await req(ts.base, "POST", `/api/sessions/${sid}/revise`, {
    baseVersionId: v1,
    type: "instruction",
    instruction: "帮我发到微信",
    scope: { mode: "all" },
  });
  assert.equal(r.body.decision, "clarify");
  assert.equal(r.body.clarify.attempt, 2);
  // 第三次 → 502 LLM_BAD_OUTPUT，建议手动编辑
  r = await req(ts.base, "POST", `/api/sessions/${sid}/revise`, {
    baseVersionId: v1,
    type: "instruction",
    instruction: "帮我发到微信",
    scope: { mode: "all" },
  });
  assert.equal(r.status, 502);
  assert.equal(r.body.error.code, "LLM_BAD_OUTPUT");
  assert.equal(r.body.error.details.suggestManualEdit, true);
  const detail0 = await req(ts.base, "GET", `/api/sessions/${sid}`);
  assert.equal(detail0.body.versions.length, 1);
  resetMockScenario();

  // 正常指令：加一条约束（默认 mock 分支匹配"加上/不超过"）
  r = await req(ts.base, "POST", `/api/sessions/${sid}/revise`, {
    baseVersionId: v1,
    type: "instruction",
    instruction: "加上字数不超过 300 字的限制",
    scope: { mode: "all" },
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.decision, "applied");
  const v2 = r.body.version;
  assert.equal(v2.source, "instruction");
  assert.equal(v2.changeType, "instruction");
  assert.equal(v2.instruction, "加上字数不超过 300 字的限制");
  assert.deepEqual(v2.changedModules, ["constraints"]);
  assert.ok(v2.contentMd.includes("不超过 300 字"));
  assert.ok(v2.summary.length > 0 && v2.summary.length <= 80);

  // 指令校验：空 / 超长
  r = await req(ts.base, "POST", `/api/sessions/${sid}/revise`, {
    baseVersionId: v2.id,
    type: "instruction",
    instruction: "   ",
    scope: { mode: "all" },
  });
  assert.equal(r.status, 400);
  r = await req(ts.base, "POST", `/api/sessions/${sid}/revise`, {
    baseVersionId: v2.id,
    type: "instruction",
    instruction: "字".repeat(201),
    scope: { mode: "all" },
  });
  assert.equal(r.status, 400);
  // 局部指令越界
  setMockScenario({
    revise: {
      summary: "只改了格式",
      need_clarify: false,
      clarify_question: "",
      changes: [
        { key: "task", title: "x", body: "aaaa" },
        { key: "format", title: "x", body: "改为表格呈现" },
      ],
    },
  });
  r = await req(ts.base, "POST", `/api/sessions/${sid}/revise`, {
    baseVersionId: v2.id,
    type: "instruction",
    instruction: "只改输出格式",
    scope: { mode: "module", keys: ["format"] },
  });
  resetMockScenario();
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.version.changedModules, ["format"]);
  assert.equal(r.body.version.modules.find((m: any) => m.key === "task").body, v2.modules.find((m: any) => m.key === "task").body);

  // 无变化：mock 返回与原文一致的 content
  const v3 = r.body.version;
  setMockScenario({
    revise: {
      summary: "相等内容",
      need_clarify: false,
      clarify_question: "",
      changes: [{ key: "constraints", title: "x", body: v3.modules.find((m: any) => m.key === "constraints").body }],
    },
  });
  r = await req(ts.base, "POST", `/api/sessions/${sid}/revise`, {
    baseVersionId: v3.id,
    type: "instruction",
    instruction: "随便改改约束",
    scope: { mode: "all" },
  });
  resetMockScenario();
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.version.changedModules, []);
  assert.ok(r.body.version.summary.includes("未产生内容变化"));
  assert.equal(r.body.version.contentMd, v3.contentMd);
});

test("单轮完成：作答（含其他选项与多选）→ 直接 ready；第二轮：首轮跳过关键题 → 第二轮最多 2 题", async () => {
  // 1) 构造需要追问的会话
  const c = await req(ts.base, "POST", "/api/sessions", { rawInput: "帮我写个周报，这周做了登录模块、修了 3 个 bug、开了两次评审会" });
  const sid = c.body.session.id;
  let a = await req(ts.base, "POST", `/api/sessions/${sid}/analyze`, {});
  const qs = a.body.analysis.questions;
  // 全为 single/multiple 且非跳过：若存在 text 题则选文本值
  const answers = qs.map((q: any) => {
    if (q.type === "text") return { questionId: q.id, kind: "text", value: "本周完成了登录模块开发" };
    if (q.type === "multiple") return { questionId: q.id, kind: "multiple", values: q.options.slice(0, 2).map((o: any) => o.value) };
    const nonOther = q.options.filter((o: any) => !/^其他/.test(o.value));
    return { questionId: q.id, kind: "option", value: nonOther[nonOther.length - 1].value };
  });
  let ans = await req(ts.base, "POST", `/api/sessions/${sid}/answers`, { round: 1, answers, extraNote: "希望突出风险与下周计划" });
  assert.equal(ans.status, 200);
  assert.equal(ans.body.decision, "ready");
  assert.equal(ans.body.session.status, "ready");
  assert.ok(["answer", "user", "inferred", "default"].includes(ans.body.brief.goal.source));
  assert.ok(ans.body.brief.goal.value.length > 0);

  // 2) 第一轮跳过 goal → 第二轮（≤2 题，不重复已跳过题面）
  const c2 = await req(ts.base, "POST", "/api/sessions", {
    rawInput: "帮我写个周报，这周做了登录模块、修了 3 个 bug、开了两次评审会，不要编造数据",
  });
  const sid2 = c2.body.session.id;
  a = await req(ts.base, "POST", `/api/sessions/${sid2}/analyze`, {});
  const qs2 = a.body.analysis.questions;
  const answers2 = qs2.map((q: any) => {
    if (q.slot === "goal") return { questionId: q.id, kind: "skip" };
    if (q.type === "text") return { questionId: q.id, kind: "text", value: "补充：下周有 2 个需求待排期" };
    if (q.type === "multiple") return { questionId: q.id, kind: "multiple", values: [q.options[0].value] };
    const nonOther = q.options.filter((o: any) => !/^其他/.test(o.value));
    return { questionId: q.id, kind: "option", value: nonOther[0].value };
  });
  ans = await req(ts.base, "POST", `/api/sessions/${sid2}/answers`, { round: 1, answers: answers2 });
  assert.equal(ans.status, 200);
  if (ans.body.decision === "ask") {
    assert.equal(ans.body.round, 2);
    assert.equal(ans.body.session.status, "clarifying");
    const q2 = ans.body.analysis.questions;
    assert.ok(q2.length >= 1 && q2.length <= 2);
    assert.ok(q2.every((q: any) => q.slot === "goal" || q.slot === "output_format" || q.type === "single"));
    // 第二轮选择"其他"必须提供 otherText
    const goalQ = q2.find((q: any) => q.slot === "goal");
    if (goalQ) {
      const otherVal = goalQ.options.find((o: any) => /^其他/.test(o.value)).value;
      const bad = await req(ts.base, "POST", `/api/sessions/${sid2}/answers`, {
        round: 2,
        answers: q2.map((q: any) =>
          q.id === goalQ.id ? { questionId: q.id, kind: "option", value: otherVal, otherText: "" } : { questionId: q.id, kind: "skip" },
        ),
      });
      assert.equal(bad.status, 400);
      const ok = await req(ts.base, "POST", `/api/sessions/${sid2}/answers`, {
        round: 2,
        answers: q2.map((q: any) =>
          q.id === goalQ.id
            ? { questionId: q.id, kind: "option", value: otherVal, otherText: "向老板争取下周人力" }
            : { questionId: q.id, kind: "skip" },
        ),
      });
      assert.equal(ok.status, 200);
      assert.equal(ok.body.decision, "ready");
      assert.equal(ok.body.brief.goal.value, "向老板争取下周人力");
      assert.equal(ok.body.brief.goal.source, "answer");
    } else {
      const ok = await req(ts.base, "POST", `/api/sessions/${sid2}/answers`, {
        round: 2,
        answers: q2.map((q: any) => ({ questionId: q.id, kind: "skip" })),
      });
      assert.equal(ok.status, 200);
      assert.equal(ok.body.decision, "ready");
    }
  }
});

test("分析降级（模型失败 → 规则问题）与取消/重开分析；短需求 R1 动作确认题", async () => {
  // 模型失败 → 规则降级
  setMockScenario({ error: { code: "LLM_AUTH_FAILED" } });
  const c = await req(ts.base, "POST", "/api/sessions", { rawInput: "帮我写个周报，这周做了登录模块、修了 3 个 bug、开了两次评审会" });
  const sid = c.body.session.id;
  const a = await req(ts.base, "POST", `/api/sessions/${sid}/analyze`, {});
  resetMockScenario();
  assert.equal(a.status, 200);
  assert.equal(a.body.analysis.engine, "rule_fallback");
  assert.equal(a.body.analysis.decision, "ask");
  assert.ok(a.body.analysis.questions.length >= 1 && a.body.analysis.questions.length <= 4);
  assert.equal(a.body.session.status, "clarifying");
  // 规则降级后全部跳过：若仍需确认关键项则进入第二轮（最多 2 题），再跳过 → ready（F03-11 / §7.5）
  let ans = await req(ts.base, "POST", `/api/sessions/${sid}/answers`, {
    round: 1,
    answers: a.body.analysis.questions.map((q: any) => ({ questionId: q.id, kind: "skip" })),
  });
  assert.equal(ans.status, 200);
  if (ans.body.decision === "ask") {
    assert.equal(ans.body.round, 2);
    assert.ok(ans.body.analysis.questions.length >= 1 && ans.body.analysis.questions.length <= 2);
    assert.ok(ans.body.analysis.questions.every((q: any) => q.slot === "goal" || q.slot === "output_format"));
    ans = await req(ts.base, "POST", `/api/sessions/${sid}/answers`, {
      round: 2,
      answers: ans.body.analysis.questions.map((q: any) => ({ questionId: q.id, kind: "skip" })),
    });
    assert.equal(ans.status, 200);
  }
  assert.equal(ans.body.decision, "ready");
  assert.ok(ans.body.brief.assumptions.length >= 1);

  // R1 极短输入：动作确认题
  const c2 = await req(ts.base, "POST", "/api/sessions", { rawInput: "帮我写一下" });
  const sid2 = c2.body.session.id;
  const a2 = await req(ts.base, "POST", `/api/sessions/${sid2}/analyze`, {});
  assert.equal(a2.status, 200);
  assert.equal(a2.body.analysis.decision, "ask");
  assert.ok(a2.body.analysis.questions.length >= 1 && a2.body.analysis.questions.length <= 2);
  assert.equal(a2.body.analysis.questions[0].slot, "goal");
  assert.ok(a2.body.analysis.questions[0].question.includes("具体"));

  // 修改原始需求重新分析（restart）
  let r = await req(ts.base, "POST", `/api/sessions/${sid2}/analyze`, {
    rawInput: "帮我写一篇 300 字的小红书文案，介绍便携咖啡机，语气活泼，面向年轻上班族，不要追问",
    restart: true,
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.analysis.decision, "generate");
  assert.equal(r.body.session.status, "ready");
  assert.ok(r.body.brief.rawInput.includes("便携咖啡机"));
  // 已 ready 的会话再次 analyze（不带新原文）→ 409
  r = await req(ts.base, "POST", `/api/sessions/${sid2}/analyze`, {});
  assert.equal(r.status, 409);
  assert.equal(r.body.error.code, "SESSION_STATE_CONFLICT");
});

test("SSE 结构修复：缺失模块自动修复；修复失败填占位并标 isPartial；生成失败返回 error 帧不产生版本", async () => {
  // 缺失 examples + steps → mock repair 补回
  setMockScenario({ missingModules: ["examples", "steps"] });
  const c = await req(ts.base, "POST", "/api/sessions", {
    rawInput: "写一篇 300 字的小红书文案，介绍便携咖啡机，语气活泼，面向年轻上班族，不要追问",
  });
  const sid = c.body.session.id;
  await req(ts.base, "POST", `/api/sessions/${sid}/analyze`, {});
  const gen = await postSse(ts.base, `/api/sessions/${sid}/generate`, { mode: "initial" });
  resetMockScenario();
  const done = gen.frames.find((f) => f.event === "done")!.data;
  assert.equal(done.version.modules.length, 8);
  assert.equal(done.version.isPartial, false);
  assert.ok(gen.frames.some((f) => f.event === "warning"));
  const ex = done.version.modules.find((m: any) => m.key === "examples");
  assert.ok(ex.body.includes("示例数据为虚构"));

  // 缺失模块且修复返回不可用模块 → 占位 + isPartial + warning
  setMockScenario({ missingModules: ["examples"], repairModules: [] });
  const c2 = await req(ts.base, "POST", "/api/sessions", {
    rawInput: "写一篇 300 字的小红书文案，介绍便携咖啡机，语气活泼，面向年轻上班族，不要追问",
  });
  const sid2 = c2.body.session.id;
  await req(ts.base, "POST", `/api/sessions/${sid2}/analyze`, {});
  const gen2 = await postSse(ts.base, `/api/sessions/${sid2}/generate`, { mode: "initial" });
  resetMockScenario();
  const done2 = gen2.frames.find((f) => f.event === "done")!.data;
  assert.equal(done2.version.isPartial, true);
  assert.equal(done2.version.modules.length, 8);
  assert.ok(done2.version.modules.find((m: any) => m.key === "examples").body.includes("（待补充"));
  assert.ok(done2.version.warnings.some((w: any) => w.code === "missing_module"));
  // 占位版本 → complete 快捷操作可用（mock revise complete）
  setMockScenario({
    revise: {
      summary: "已补全缺失模块",
      need_clarify: false,
      clarify_question: "",
      changes: [{ key: "examples", title: "x", body: "（示例数据为虚构）\n\n```markdown\n# 标题\n- 要点\n```" }],
    },
  });
  const r = await req(ts.base, "POST", `/api/sessions/${sid2}/revise`, {
    baseVersionId: done2.version.id,
    type: "quick_action",
    action: "complete",
    scope: { mode: "all" },
  });
  resetMockScenario();
  assert.equal(r.status, 200);
  assert.ok(!r.body.version.contentMd.includes("（待补充"));
  // 完整版本上 complete 不允许
  const rBad = await req(ts.base, "POST", `/api/sessions/${sid2}/revise`, {
    baseVersionId: r.body.version.id,
    type: "quick_action",
    action: "complete",
    scope: { mode: "all" },
  });
  assert.equal(rBad.status, 400);

  // 生成失败：SSE error 帧，不产生版本，回到 ready
  const c3 = await req(ts.base, "POST", "/api/sessions", {
    rawInput: "写一篇 300 字的小红书文案，介绍便携咖啡机，语气活泼，面向年轻上班族，不要追问",
  });
  const sid3 = c3.body.session.id;
  await req(ts.base, "POST", `/api/sessions/${sid3}/analyze`, {});
  setMockScenario({ error: { code: "CONTENT_BLOCKED" } });
  const gen3 = await postSse(ts.base, `/api/sessions/${sid3}/generate`, { mode: "initial" });
  resetMockScenario();
  const errFrame = gen3.frames.find((f) => f.event === "error");
  assert.ok(errFrame, "should emit error frame");
  assert.equal(errFrame!.data.error.code, "CONTENT_BLOCKED");
  assert.equal(
    gen3.frames.some((f) => f.event === "delta"),
    false,
  );
  const d3 = await req(ts.base, "GET", `/api/sessions/${sid3}`);
  assert.equal(d3.body.session.status, "ready");
  assert.equal(d3.body.session.currentVersionId, null);
  assert.equal(d3.body.versions.length, 0);
  // 重试成功
  const gen3b = await postSse(ts.base, `/api/sessions/${sid3}/generate`, { mode: "initial" });
  assert.ok(gen3b.frames.some((f) => f.event === "done"));
});
