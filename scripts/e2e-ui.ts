/**
 * 端到端 UI 冒烟（真实 Electron 窗口 + 生产构建 + Mock 模型/搜索）：
 * 首页 → 追问 → 流式生成 → 8 模块结果 → 快捷操作 → 指令修改 → 手动编辑 → 版本对比 → 试跑 → 设置五个分区 → 历史会话。
 */
import { app, BrowserWindow } from "electron";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";

const root = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pc-e2e-"));
process.env.PORT = "3911";
process.env.MOCK_LLM = "1";
process.env.MOCK_SEARCH = "1";

const results: Array<{ name: string; ok: boolean; detail?: string }> = [];
function record(name: string, ok: boolean, detail?: string) {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let win: BrowserWindow;
async function js<T = any>(code: string): Promise<T> {
  return win.webContents.executeJavaScript(code, true);
}
async function waitJs(expr: string, timeoutMs = 15000, label = expr): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const v = await js<boolean>(`(() => { try { return !!(${expr}); } catch (e) { return false; } })()`);
    if (v) return true;
    await sleep(120);
  }
  record(`waitJs: ${label}`, false, "timeout");
  return false;
}
async function clickButtonByText(text: string, exact = false): Promise<boolean> {
  return js<boolean>(`(() => {
    const btns = [...document.querySelectorAll('button')];
    const b = btns.find(x => ${exact ? `x.innerText.trim() === ${JSON.stringify(text)}` : `x.innerText.includes(${JSON.stringify(text)})`});
    if (!b) return false;
    b.scrollIntoView({ block: 'center' });
    b.click();
    return true;
  })()`);
}
async function typeInto(selector: string, text: string, isTextArea = true): Promise<boolean> {
  return js<boolean>(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    el.focus();
    const proto = ${isTextArea} ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(el, ${JSON.stringify(text)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
}
async function closeDialog() {
  await js(
    `(() => { const dlg = document.querySelector('[role=dialog]'); if (!dlg) return; const b = dlg.querySelector('[aria-label="关闭"]'); if (b) b.click(); })()`,
  );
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
  const post = (u: string, b: unknown) =>
    fetch(server.url + u, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) }).then((r) =>
      r.json(),
    );
  await post("/api/settings", {
    name: "Mock 演示模型",
    baseUrl: "https://api.deepseek.com",
    model: "deepseek-chat",
    apiKey: "sk-mock-1234567890",
  });
  await post("/api/search/settings", { name: "Mock 搜索", provider: "searxng", baseUrl: "http://127.0.0.1:9999" });

  win = new BrowserWindow({
    width: 1440,
    height: 960,
    show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, preload: path.join(root, "dist/electron/preload.cjs") },
  });
  const consoleErrors: string[] = [];
  win.webContents.on("console-message", (event: any) => {
    const msg = event?.message ?? "";
    const level = event?.level;
    if (level === "error" && msg && !/Security Warning|Permissions-Policy|AdGuard|ERR_FILE_NOT_FOUND.*favicon/.test(msg))
      consoleErrors.push(msg);
  });

  await win.loadURL(server.url);
  await sleep(900);
  // 语言与主题偏好保存在 localStorage（按用户数据目录持久化）；走查前重置为默认中文/浅色
  await js(
    `(() => { try { localStorage.setItem("pc.lang", JSON.stringify("zh-CN")); localStorage.setItem("pc.theme", JSON.stringify("light")); localStorage.removeItem("pc.ui.help.seen"); } catch {} })()`,
  );
  await win.webContents.reload();
  await sleep(900);
  // 首次启动：新手引导自动弹出（可跳过），跳过即记住不再自动弹出
  const autoTour = await waitJs(
    "document.body.innerText.includes('新手引导') && document.body.innerText.includes('跳过引导')",
    6000,
    "首次启动自动弹出引导",
  );
  record("首次启动自动弹出新手引导", autoTour);
  if (autoTour) {
    await js(
      `(() => { const b = [...document.querySelectorAll('button')].find(x => x.innerText.trim() === '跳过引导'); if (b) b.click(); })()`,
    );
    await sleep(400);
    record("跳过引导后标记已看过", await js<boolean>("localStorage.getItem('pc.ui.help.seen') === 'true'"));
  }

  record("首页标题渲染", (await js<string>("document.querySelector('h1')?.innerText || ''")).includes("告诉我你想让 AI 做什么"));
  record("无未配置模型提示条", !(await js<boolean>("document.body.innerText.includes('尚未配置模型，点击前往设置')")));

  const raw = "帮我写个周报，我这周做了用户登录模块、修了 3 个 bug、开了两次评审会";
  record("输入原始需求", await typeInto("#raw-input", raw));
  await sleep(300);
  record("字数计数更新", (await js<string>("document.body.innerText")).includes(`${raw.length} / 4000`));
  record("点击开始生成", await clickButtonByText("开始生成提示词"));
  const gotClarify = await waitJs("document.body.innerText.includes('为了把提示词写得更贴合你的需要')", 20000, "追问卡片出现");
  record("进入追问页面", gotClarify);
  await sleep(250);

  if (gotClarify) {
    const answered = await js<number>(`(() => {
      let n = 0;
      const groups = [...document.querySelectorAll('[role=radiogroup], [role=group]')];
      for (const g of groups) {
        const radios = [...g.querySelectorAll('input[type=radio]')];
        const checks = [...g.querySelectorAll('input[type=checkbox]')];
        if (radios.length > 0) {
          const pick = radios.find((r) => !(r.closest('label')?.innerText || '').includes('其他')) || radios[0];
          if (pick && !pick.disabled) { pick.click(); n++; }
        } else if (checks.length > 0) {
          const good = checks.filter((c) => !(c.closest('label')?.innerText || '').includes('其他')).slice(0, 2);
          good.forEach((c) => { if (!c.disabled) { c.click(); n++; } });
        }
      }
      return n;
    })()`);
    record("选择追问选项", answered > 0, `clicked ${answered}`);
    await sleep(350);
    record("提交回答", await clickButtonByText("提交回答", true));
    await sleep(2200);
    const secondRound = await js<boolean>(
      "document.body.innerText.includes('再确认最后几个问题') || document.body.innerText.includes('第 2/2 轮')",
    );
    if (secondRound) {
      await clickButtonByText("全部跳过", true);
      await sleep(600);
      await clickButtonByText("提交回答", true);
      await sleep(1400);
    }
    const generating = await waitJs(
      "document.body.innerText.includes('正在生成') || document.body.innerText.includes('正在构思提示词结构') || document.body.innerText.includes('复制提示词')",
      15000,
      "进入生成流程",
    );
    record("进入生成流程", generating);
  }

  const reviewOk = await waitJs(
    "!!document.querySelector('[aria-label=\"选择模块 role\"]') || document.body.innerText.includes('复制提示词')",
    30000,
    "结果页出现",
  );
  record("生成完成并展示结果页", reviewOk);
  await sleep(600);
  record("结构化视图 8 个模块卡片", (await js<number>("document.querySelectorAll('[aria-label^=\"选择模块\"]').length")) === 8);
  record(
    "标准模块标题展示",
    await js<boolean>("document.body.innerText.includes('角色与定位') && document.body.innerText.includes('执行步骤与自检')"),
  );

  await clickButtonByText("原文视图", true);
  await sleep(300);
  record(
    "原文视图渲染完整 Markdown",
    await js<boolean>("[...document.querySelectorAll('pre')].some(p => p.innerText.includes('## 1. 角色与定位'))"),
  );
  await clickButtonByText("结构化视图", true);
  await sleep(250);

  record("点击快捷操作 加强", await clickButtonByText("加强", true));
  record("快捷操作生成新版本 v2", await waitJs("document.body.innerText.includes('v2')", 20000, "版本 v2"));
  await sleep(500);

  record("输入自然语言指令", await typeInto("#instruction-input", "加上字数不超过 300 字的限制"));
  await sleep(200);
  record(
    "发送指令",
    await js<boolean>(
      `(() => { const b = document.querySelector('[aria-label="发送修改指令"]'); if (!b || b.disabled) return false; b.click(); return true; })()`,
    ),
  );
  record("指令修改生成 v3", await waitJs("document.body.innerText.includes('v3')", 20000, "版本 v3"));
  await sleep(450);

  record("点击手动编辑", await clickButtonByText("手动编辑", true));
  await waitJs("!!document.querySelector('[role=dialog] textarea')", 5000, "编辑器打开");
  await sleep(300);
  const editorText = await js<string>("document.querySelector('[role=dialog] textarea')?.value || ''");
  record("编辑器载入当前版本内容", editorText.includes("## 1. 角色与定位"));
  const modified = editorText.replace("## 6. 语气与风格\n\n", "## 6. 语气与风格\n\n- 不使用感叹号。\n");
  await js(`(() => {
    const el = document.querySelector('[role=dialog] textarea');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(el, ${JSON.stringify(modified)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(200);
  await clickButtonByText("保存为新版本", true);
  record("手动编辑保存为 v4", await waitJs("document.body.innerText.includes('v4')", 20000, "版本 v4"));
  await sleep(450);

  record("点击对比", await clickButtonByText("对比", true));
  const compareOpen = await waitJs(
    "document.body.innerText.includes('版本对比') && document.body.innerText.includes('仅显示有差异的模块')",
    8000,
    "对比弹窗",
  );
  await sleep(500);
  record(
    "对比弹窗展示差异",
    compareOpen &&
      (await js<boolean>(
        "document.body.innerText.includes('已修改') || document.body.innerText.includes('内容完全一致') || document.body.innerText.includes('无变化')",
      )),
  );
  record("对比弹窗展示语义化变更摘要", await waitJs("document.body.innerText.includes('语义化变更摘要')", 6000, "语义化变更摘要"));
  await closeDialog();
  await sleep(300);

  record("点击试跑", await clickButtonByText("试跑", true));
  await waitJs("document.body.innerText.includes('试跑提示词')", 8000, "试跑面板");
  await sleep(450);
  await clickButtonByText("开始试跑", true);
  record(
    "试跑完成并展示回答与用量",
    await waitJs("document.body.innerText.includes('耗时') && document.body.innerText.includes('tokens')", 20000, "试跑完成"),
  );
  await sleep(350);
  // 关闭第一次试跑面板，再创建第二个模型配置后重新打开（重新挂载时加载完整模型列表）
  await closeDialog();
  await sleep(300);
  const cr = await post("/api/settings", {
    name: "Mock 对比模型 B",
    baseUrl: "https://api.moonshot.cn/v1",
    model: "kimi-k2-0905-preview",
    apiKey: "sk-mock-b-1234567890",
  });
  if (!cr?.data?.config) console.log("WARN create second model failed", JSON.stringify(cr).slice(0, 160));
  record("重新打开试跑面板", await clickButtonByText("试跑", true));
  await waitJs("document.body.innerText.includes('试跑提示词')", 8000, "试跑面板");
  await sleep(600);
  record("点击多模型对比切换", await clickButtonByText("多模型对比", false));
  await sleep(300);
  record("切换到多模型对比", await js<boolean>("document.body.innerText.includes('选择要对比的模型')"));
  await js(
    `(() => { const checks = [...document.querySelectorAll('input[type=checkbox][aria-label^="选择模型"]')]; checks.forEach(c => { if (!c.checked) c.click(); }); })()`,
  );
  await sleep(250);
  await clickButtonByText("开始多模型对比");
  record(
    "多模型对比完成并展示各模型回答",
    await waitJs("document.body.innerText.includes('多模型对比结果') && document.body.innerText.includes('成功')", 20000, "多模型对比结果"),
  );
  await sleep(300);
  await closeDialog();
  await sleep(300);

  // 返回首页 → 打开设置五个分区
  await js(`(() => { const b = [...document.querySelectorAll('button')].find(x => x.innerText.includes('← 返回')); if (b) b.click(); })()`);
  await sleep(800);
  record(
    "返回首页并显示历史会话",
    await waitJs("document.body.innerText.includes('历史会话') && !document.body.innerText.includes('还没有历史会话')", 8000, "历史会话"),
  );
  record("点击模型设置入口", await clickButtonByText("模型设置"));
  await waitJs("document.body.innerText.includes('AI 模型配置')", 8000, "设置抽屉打开");
  await sleep(400);
  record("设置-模型分区", await js<boolean>("document.body.innerText.includes('Mock 演示模型')"));
  await clickButtonByText("联网搜索", true);
  await sleep(500);
  record("设置-搜索分区", await js<boolean>("document.body.innerText.includes('联网搜索配置')"));
  await clickButtonByText("用量", true);
  await sleep(700);
  record(
    "设置-用量分区",
    await js<boolean>("document.body.innerText.includes('用量统计') && document.body.innerText.includes('调用次数')"),
  );
  await clickButtonByText("对外 API", true);
  await sleep(500);
  record("设置-对外 API 分区", await js<boolean>("document.body.innerText.includes('对外 API 服务')"));
  await clickButtonByText("数据与维护", true);
  await sleep(600);
  record(
    "设置-数据与维护分区",
    await js<boolean>("document.body.innerText.includes('数据备份、恢复与诊断') && document.body.innerText.includes('运行诊断')"),
  );
  await clickButtonByText("立即创建快照", true);
  await waitJs("document.body.innerText.includes('已创建的快照')", 8000, "快照创建");
  record(
    "诊断快照创建成功",
    await js<boolean>("document.body.innerText.includes('已创建的快照') && document.body.innerText.includes('.db')"),
  );
  await clickButtonByText("资源与关于", true);
  await sleep(450);
  record("设置-资源与关于", await js<boolean>("document.body.innerText.includes('数据与隐私')"));
  record("资源与关于含 v1.2 说明", await js<boolean>("document.body.innerText.includes('v1.2 增强')"));
  // 外观与语言：主题切换与语言切换
  await clickButtonByText("深色", true);
  await sleep(250);
  record("深色主题生效", await js<boolean>("document.documentElement.classList.contains('dark')"));
  await clickButtonByText("浅色", true);
  await sleep(250);
  record("浅色主题恢复", await js<boolean>("!document.documentElement.classList.contains('dark')"));
  await clickButtonByText("English", true);
  await sleep(300);
  record(
    "界面语言切换为 English",
    await js<boolean>(
      "document.documentElement.lang === 'en' && document.body.innerText.includes('Settings') && document.body.innerText.includes('Data & Maintenance')",
    ),
  );
  await clickButtonByText("中文", true);
  await sleep(300);
  record("界面语言切回中文", await js<boolean>("document.documentElement.lang === 'zh-CN' && document.body.innerText.includes('设置')"));
  // 使用帮助中心：从「资源与关于」打开，含分节与搜索
  await clickButtonByText("打开帮助中心", true);
  await sleep(500);
  const helpOpen = await js<boolean>(
    "document.body.innerText.includes('帮助中心') && document.body.innerText.includes('快速上手') && document.body.innerText.includes('常见问题') && !!document.querySelector('input[aria-label=\"搜索帮助\"]')",
  );
  record("帮助中心可从设置打开", helpOpen);
  if (helpOpen) {
    await js(
      `(() => { const el = document.querySelector('input[aria-label="搜索帮助"]'); const s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set; s.call(el, 'Skill'); el.dispatchEvent(new Event('input',{bubbles:true})); })()`,
    );
    await sleep(400);
    record(
      "帮助中心搜索生效",
      await js<boolean>(
        "(() => { const dlg = [...document.querySelectorAll('[role=dialog]')].find(d => (d.querySelector('h2')?.innerText || '').includes('帮助中心')); if (!dlg) return false; const nav = dlg.querySelector('nav'); return !!nav && nav.innerText.includes('Skill 工坊') && !nav.innerText.includes('固定 8 模块结构') && !nav.innerText.includes('快捷键'); })()",
      ),
    );
    await js(
      `(() => { const dlg = document.querySelector('[role=dialog]'); const b = dlg && [...dlg.querySelectorAll('button')].find(x => x.innerText.trim() === '关闭'); if (b) b.click(); })()`,
    );
    await sleep(300);
  }
  // 新手引导：可重看，含步骤指示与上一步/下一步
  await js(
    `(() => { const b = [...document.querySelectorAll('button')].find(x => x.innerText.trim() === '重新查看引导'); if (b) b.click(); })()`,
  );
  await sleep(500);
  const tourOpen = await js<boolean>(
    "document.body.innerText.includes('新手引导') && document.body.innerText.includes('第 1/4 步') && document.body.innerText.includes('跳过引导')",
  );
  record("新手引导可重看", tourOpen);
  if (tourOpen) {
    await js(
      `(() => { const b = [...document.querySelectorAll('button')].find(x => x.innerText.trim() === '下一步'); if (b) b.click(); })()`,
    );
    await sleep(300);
    record("新手引导可翻页", await js<boolean>("document.body.innerText.includes('第 2/4 步')"));
    await js(
      `(() => { const b = [...document.querySelectorAll('button')].find(x => x.innerText.trim() === '跳过引导'); if (b) b.click(); })()`,
    );
    await sleep(300);
    record("新手引导可跳过", await js<boolean>("!document.body.innerText.includes('第 2/4 步')"));
  }

  // 模型保存后自动继续（F01-03）：清空配置后从首页发起
  record("无页面 JS 错误", consoleErrors.length === 0, consoleErrors.slice(0, 3).join(" | "));

  const failed = results.filter((r) => !r.ok);
  console.log(`\nUI_SMOKE_RESULT ${failed.length === 0 ? "ALL_PASS" : "HAS_FAILURE"} total=${results.length} failed=${failed.length}`);
  for (const f of failed) console.log("FAILED:", f.name, f.detail ?? "");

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
    console.error("UI_SMOKE_CRASH", e);
    app.exit(1);
  });
