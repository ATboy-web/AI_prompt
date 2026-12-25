import test, { after } from "node:test";
import assert from "node:assert/strict";
import { req, startTestServer } from "./helpers";

const cleanups: Array<() => Promise<void>> = [];
after(async () => {
  for (const fn of cleanups) await fn();
});

test("健康检查与诊断可反映免安装（便携）模式（不设置环境变量时为普通安装版语义）", async () => {
  // 普通模式
  const normal = await startTestServer();
  cleanups.push(() => normal.close());
  let h = await req(normal.base, "GET", "/api/health");
  assert.equal(h.status, 200);
  assert.equal(h.body.portable, false);
  assert.equal(h.body.portableDir, null);
  let diag = await req(normal.base, "GET", "/api/diagnostics");
  assert.equal(diag.body.app.portable, false);
  assert.equal(diag.body.app.portableDir, null);

  // 模拟免安装（便携）运行时（主进程 preparePortablePaths 会写入这两个环境变量）
  const prevPortable = process.env.PC_PORTABLE;
  const prevDir = process.env.PC_PORTABLE_DIR;
  process.env.PC_PORTABLE = "1";
  process.env.PC_PORTABLE_DIR = "D:\PromptCraft\PromptCraft-Data";
  const portable = await startTestServer();
  cleanups.push(() => portable.close());
  try {
    h = await req(portable.base, "GET", "/api/health");
    assert.equal(h.status, 200);
    assert.equal(h.body.portable, true);
    assert.equal(h.body.portableDir, "D:\PromptCraft\PromptCraft-Data");
    assert.ok(h.body.dataDir);
    diag = await req(portable.base, "GET", "/api/diagnostics");
    assert.equal(diag.body.app.portable, true);
    assert.equal(diag.body.app.portableDir, "D:\PromptCraft\PromptCraft-Data");
  } finally {
    if (prevPortable === undefined) delete process.env.PC_PORTABLE;
    else process.env.PC_PORTABLE = prevPortable;
    if (prevDir === undefined) delete process.env.PC_PORTABLE_DIR;
    else process.env.PC_PORTABLE_DIR = prevDir;
  }
});
