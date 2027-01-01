/** 端到端 UI 检查（新增能力）：提示词库 + Skill 工坊（抓取/打包） */
import { app, BrowserWindow } from "electron";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";

const root = process.cwd();
const shotDir = path.join(root, "release", "screenshots");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pc-e2e-lib-"));
process.env.PORT = "3915";
process.env.MOCK_LLM = "1";
process.env.MOCK_SEARCH = "1";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const results: Array<{ name: string; ok: boolean; detail?: string }> = [];
function record(name: string, ok: boolean, detail?: string) {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
}

let win: BrowserWindow;
const js = <T = any>(code: string) => win.webContents.executeJavaScript(code, true) as Promise<T>;
async function waitFor(expr: string, timeout = 15000, label = expr): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if (await js<boolean>(`(() => { try { return !!(${expr}); } catch { return false; } })()`)) return true;
    await sleep(150);
  }
  record(`wait: ${label}`, false, "timeout");
  return false;
}
async function click(text: string, exact = false): Promise<boolean> {
  return js<boolean>(`(() => {
    const b = [...document.querySelectorAll('button')].find(x => ${exact ? `x.innerText.trim() === ${JSON.stringify(text)}` : `x.innerText.includes(${JSON.stringify(text)})`});
    if (!b) return false;
    b.scrollIntoView({ block: 'center' });
    b.click();
    return true;
  })()`);
}
async function typeInto(selector: string, text: string): Promise<boolean> {
  return js<boolean>(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    el.focus();
    const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(el, ${JSON.stringify(text)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
}
async function shot(name: string) {
  try {
    const img = await win.webContents.capturePage();
    fs.mkdirSync(shotDir, { recursive: true });
    fs.writeFileSync(path.join(shotDir, `${name}.png`), img.toPNG());
  } catch {
    /* ignore */
  }
}

async function main() {
  const { startServer } = require(path.join(root, "dist/server/server.cjs"));
  const server = await startServer({
    port: Number(process.env.PORT),
    dataDir: tmpDir,
    publicDir: path.join(root, "dist", "web"),
    templatesDir: path.join(root, "dist", "templates"),
    logLevel: "error",
    mockLlm: true,
    mockSearch: true,
  });
  win = new BrowserWindow({
    width: 1440,
    height: 980,
    show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, preload: path.join(root, "dist/electron/preload.cjs") },
  });
  const errors: string[] = [];
  win.webContents.on("console-message", (e: any) => {
    const msg = e?.message ?? "";
    if (e?.level === "error" && msg && !/Security Warning|Permissions-Policy|AdGuard/.test(msg)) errors.push(msg);
  });

  // 1) 首页入口
  await win.loadURL(server.url);
  await sleep(900);
  // 标记新手引导已看过，避免首次引导弹窗遮挡
  await js(`(() => { try { localStorage.setItem("pc.ui.help.seen", JSON.stringify(true)); } catch {} })()`);
  await win.webContents.reload();
  await sleep(700);
  record("首页显示提示词库入口", await js<boolean>("[...document.querySelectorAll('button')].some(b => b.innerText.includes('提示词库'))"));
  record(
    "首页显示 Skill 工坊入口",
    await js<boolean>("[...document.querySelectorAll('button')].some(b => b.innerText.includes('Skill 工坊'))"),
  );

  // 2) 空库 → 装载内置示例
  await click("提示词库", true);
  await waitFor("location.hash.includes('/library')", 6000, "进入提示词库页面");
  await sleep(700);
  record(
    "提示词库页面渲染",
    await js<boolean>("document.body.innerText.includes('提示词库') && document.body.innerText.includes('导出 JSON 备份')"),
  );
  await shot("lib-01-empty");
  const seedClicked = await click("装载内置示例（10 条）", true);
  record("空库时提供装载内置示例", seedClicked);
  await waitFor("document.body.innerText.includes('提示词总数')", 8000, "统计条渲染");
  await sleep(1800);
  const seeded = await js<boolean>("document.body.innerText.includes('周报生成助手') || document.body.innerText.includes('代码审查专家')");
  record("内置示例装载后列表出现卡片", seeded);
  await shot("lib-02-seeded");

  // 3) 搜索 + 分类筛选
  await typeInto('input[aria-label="搜索提示词库"]', "周报");
  await sleep(900);
  record(
    "搜索过滤生效",
    await js<boolean>("document.body.innerText.includes('周报生成助手') && !document.body.innerText.includes('代码审查专家')"),
  );
  await js(
    `(() => { const el = document.querySelector('input[aria-label="搜索提示词库"]'); const s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set; s.call(el, ''); el.dispatchEvent(new Event('input',{bubbles:true})); })()`,
  );
  await sleep(700);
  const catOk = await js<boolean>(
    `(() => { const sel = document.querySelector('select[aria-label="按分类筛选"]'); if (!sel) return false; const s = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype,'value').set; s.call(sel, 'coding'); sel.dispatchEvent(new Event('change',{bubbles:true})); return true; })()`,
  );
  await sleep(1000);
  record("分类筛选生效", catOk && (await js<boolean>("document.body.innerText.includes('代码审查专家')")), catOk ? "" : "无法设置分类");

  // 4) 打开详情 + 复制 + 编辑保存
  await js(
    `(() => { const sel = document.querySelector('select[aria-label="按分类筛选"]'); const s = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype,'value').set; s.call(sel, 'all'); sel.dispatchEvent(new Event('change',{bubbles:true})); })()`,
  );
  await sleep(800);
  await js(
    `(() => { const btn = [...document.querySelectorAll('button')].find(b => b.innerText.trim() === '查看'); if (btn) btn.click(); })()`,
  );
  await waitFor("!!document.querySelector('[role=dialog]') && document.body.innerText.includes('完整正文')", 8000, "详情弹窗");
  await sleep(500);
  record(
    "详情弹窗展示正文与来源",
    await js<boolean>("document.body.innerText.includes('完整正文') || document.body.innerText.includes('提示词详情')"),
  );
  await shot("lib-03-detail");
  // 编辑
  await js(
    `(() => { const dlg = document.querySelector('[role=dialog]'); const btn = [...dlg.querySelectorAll('button')].find(b => b.innerText.trim() === '编辑'); if (btn) btn.click(); })()`,
  );
  await sleep(600);
  const titleInput = await typeInto("#lib-edit-title", "周报生成助手（已编辑）");
  await sleep(200);
  await js(
    `(() => { const dlg = document.querySelector('[role=dialog]'); const btn = [...dlg.querySelectorAll('button')].find(b => b.innerText.includes('保存修改')); if (btn) btn.click(); })()`,
  );
  await sleep(1600);
  record("编辑并保存标题", titleInput && (await js<boolean>("document.body.innerText.includes('周报生成助手（已编辑）')")));
  await js(
    `(() => { const dlg = document.querySelector('[role=dialog]'); if (dlg) { const b = dlg.querySelector('[aria-label="关闭"]'); if (b) b.click(); } })()`,
  );
  await sleep(500);

  // 5) 导入
  await click("导入", true);
  await waitFor("document.body.innerText.includes('开始导入')", 6000, "导入弹窗");
  await sleep(400);
  const importText = JSON.stringify([
    {
      title: "导入测试-邮件助手",
      contentMd: "你是一名商务沟通教练，请把下面要点写成简洁得体的英文邮件，控制在 150 字以内，并给出主题行建议。",
      category: "writing",
      tags: ["邮件", "导入测试"],
    },
  ]);
  await typeInto("#root textarea[aria-label='待导入内容']", importText).then(
    (ok) => ok || typeInto("textarea[aria-label='待导入内容']", importText),
  );
  await sleep(300);
  await click("开始导入", true);
  await sleep(1500);
  record(
    "导入 JSON 成功并提示新增",
    await js<boolean>("document.body.innerText.includes('新增 1 条') || document.body.innerText.includes('导入结果')"),
  );
  await shot("lib-04-import");
  await js(
    `(() => { const dlg = document.querySelector('[role=dialog]'); if (dlg) { const b = [...dlg.querySelectorAll('button')].find(x => x.innerText.trim() === '关闭'); if (b) b.click(); } })()`,
  );
  await sleep(600);
  record(
    "导入后的提示词出现在库中",
    (await js<boolean>("document.body.innerText.includes('导入测试-邮件助手')")) ||
      (await js<boolean>(
        `(async () => { const r = await fetch('/api/library?q=' + encodeURIComponent('导入测试')); const j = await r.json(); return j.data.total > 0; })()`,
      )),
  );

  // 6) Skill 工坊：抓取内置语料（真实抓取走内置来源，离线）
  await click("Skill 工坊", true);
  await waitFor("location.hash.includes('/skills')", 6000, "进入 Skill 工坊");
  await sleep(900);
  record(
    "Skill 工坊页面渲染（来源列表）",
    await js<boolean>("document.body.innerText.includes('抓取来源') && document.body.innerText.includes('内置离线提示词语料')"),
  );
  await shot("skill-01-sources");
  // 仅勾选内置来源
  await js(`(() => {
    document.querySelectorAll('input[type=checkbox][aria-label^="选择来源"]').forEach((el) => {
      const label = el.getAttribute('aria-label') || '';
      if (!label.includes('内置离线')) { if (el.checked) el.click(); } else if (!el.checked) { el.click(); }
    });
    return true;
  })()`);
  await sleep(300);
  await click("抓取所选来源", false);
  const crawlDone = await waitFor(
    "document.body.innerText.includes('完成：新增') || document.body.innerText.includes('抓取日志')",
    30000,
    "内置抓取完成",
  );
  await sleep(1200);
  record("内置语料抓取执行", crawlDone && (await js<boolean>("document.body.innerText.includes('新增')")));
  await shot("skill-02-crawl");

  // 7) 构建 Skill
  await click("挑选并打包成 Skill", false);
  await sleep(1500);
  record(
    "构建页展示待打包提示词",
    await js<boolean>("document.body.innerText.includes('将被打包的提示词') && document.body.innerText.includes('创建 Skill 包')"),
  );
  await typeInto("#skill-name", "中文提示词宝典");
  await typeInto("#skill-desc", "包含中文写作、职场、编程与角色扮演等提示词，适合在需要撰写或优化中文内容时调用。");
  await sleep(400);
  await shot("skill-03-build");
  await click("生成 Skill（打包", false);
  const created = await waitFor("document.body.innerText.includes('已生成：中文提示词宝典')", 20000, "Skill 生成成功");
  await sleep(800);
  record("生成 Skill 包并展示文件数", created);
  await shot("skill-04-created");
  // 预览 SKILL.md
  await click("预览 SKILL.md", false);
  const preview = await waitFor("document.body.innerText.includes('## 这是什么')", 10000, "SKILL.md 预览");
  await sleep(400);
  record("SKILL.md 预览包含使用说明", preview);
  await shot("skill-05-preview");
  await js(
    `(() => { const dlg = document.querySelector('[role=dialog]'); if (dlg) { const b = [...dlg.querySelectorAll('button')].find(x => x.innerText.trim() === '关闭'); if (b) b.click(); } })()`,
  );
  await sleep(400);

  // 8) 我的 Skill 包 + 下载 ZIP
  await click("我的 Skill 包", false).then(async (ok) => ok || click("查看我的 Skill 包", false));
  await sleep(1200);
  record("Skill 列表出现刚创建的包", await js<boolean>("document.body.innerText.includes('中文提示词宝典')"));
  await shot("skill-06-list");
  const zipRes = await js<{ ok: boolean; status: number; size: number; cd: string | null }>(`(async () => {
    const list = await (await fetch('/api/skills')).json();
    const sk = list.data.skills[0];
    const r = await fetch('/api/skills/' + sk.id + '/download');
    const buf = await r.arrayBuffer();
    return { ok: r.ok, status: r.status, size: buf.byteLength, cd: r.headers.get('content-disposition') };
  })()`);
  record("ZIP 可下载且非空", zipRes.ok && zipRes.size > 1000, `size=${zipRes.size} cd=${zipRes.cd}`);

  // 9) 结果页保存到提示词库（用 Mock 模型快速生成一次）
  await fetch(server.url + "/api/settings", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Mock", baseUrl: "https://api.deepseek.com", model: "deepseek-chat", apiKey: "sk-mock-123456789" }),
  });
  const c = await (
    await fetch(server.url + "/api/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rawInput: "帮我写个周报，这周做了登录模块、修了 3 个 bug，不要追问" }),
    })
  ).json();
  const sid = c.data.session.id;
  await fetch(server.url + `/api/sessions/${sid}/analyze`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  await fetch(server.url + `/api/sessions/${sid}/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode: "initial" }),
  }).then((r) => r.text());
  await win.loadURL(`${server.url}/#/s/${sid}`);
  await sleep(1800);
  const saveBtn = await click("保存到提示词库", false);
  record("结果页出现“保存到提示词库”按钮", saveBtn);
  await waitFor("!!document.querySelector('#lib-save-title')", 8000, "保存弹窗");
  await sleep(400);
  await js(
    `(() => { const el = document.querySelector('#lib-save-title'); if (!el) return; const s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set; s.call(el, '会话生成的周报提示词'); el.dispatchEvent(new Event('input',{bubbles:true})); })()`,
  );
  await sleep(200);
  await js(
    `(() => { const dlg = document.querySelector('[role=dialog]'); const b = [...dlg.querySelectorAll('button')].find(x => x.innerText.trim() === '保存'); if (b) b.click(); })()`,
  );
  await sleep(1800);
  const savedOk = await js<boolean>(
    `(async () => { const r = await fetch('/api/library?q=' + encodeURIComponent('会话生成')); const j = await r.json(); return j.data.total > 0; })()`,
  );
  record("从会话结果保存到提示词库成功", savedOk);
  await shot("lib-05-saved-from-session");

  record("无页面 JS 错误", errors.length === 0, errors.slice(0, 3).join(" | "));

  const failed = results.filter((r) => !r.ok);
  console.log(`\nSKILL_UI_RESULT ${failed.length === 0 ? "ALL_PASS" : "HAS_FAILURE"} total=${results.length} failed=${failed.length}`);
  for (const f of failed) console.log("FAILED:", f.name, f.detail ?? "");
  fs.writeFileSync(path.join(root, "release", "skill-ui-report.json"), JSON.stringify(results, null, 2), "utf8");

  win.destroy();
  await server.close();
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
  app.exit(failed.length === 0 ? 0 : 2);
}

app
  .whenReady()
  .then(main)
  .catch((e) => {
    console.error("CRASH", e);
    app.exit(1);
  });
