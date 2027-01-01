/** 真实网络抓取 UI 验证：勾选 AiShort/ChatGPT-Shortcut 来源（限 3 页/10 条）→ 观察进度 → 结果入库 → 打包 Skill */
import { app, BrowserWindow } from "electron";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";

const root = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pc-live-ui-"));
process.env.PORT = "3916";
process.env.MOCK_LLM = "1";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let win: BrowserWindow;
const js = <T = any>(code: string) => win.webContents.executeJavaScript(code, true) as Promise<T>;

async function waitFor(expr: string, timeout = 60000): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if (await js<boolean>(`(() => { try { return !!(${expr}); } catch { return false; } })()`)) return true;
    await sleep(200);
  }
  return false;
}

async function main() {
  const { startServer } = require(path.join(root, "dist/server/server.cjs"));
  const server = await startServer({
    port: 3916,
    dataDir: tmpDir,
    publicDir: path.join(root, "dist", "web"),
    templatesDir: path.join(root, "dist", "templates"),
    logLevel: "warn",
    mockLlm: true,
    mockSearch: true,
  });
  win = new BrowserWindow({ width: 1440, height: 980, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false } });
  const errors: string[] = [];
  win.webContents.on("console-message", (e: any) => {
    const m = e?.message ?? "";
    if (e?.level === "error" && m && !/Security|Permissions-Policy|AdGuard/.test(m)) errors.push(m);
  });
  await win.loadURL(server.url + "/#/skills");
  await sleep(1200);
  await js(`(() => { try { localStorage.setItem("pc.ui.help.seen", JSON.stringify(true)); } catch {} })()`);
  await win.webContents.reload();
  await sleep(900);
  const hasSources = await waitFor("document.body.innerText.includes('AiShort 社区提示词')", 15000);
  console.log((hasSources ? "PASS" : "FAIL") + " 真实来源列表加载");

  // 取消全部勾选，仅勾选 ChatGPT-Shortcut（JSON，速度快、结果稳定）
  await js(`(() => {
    document.querySelectorAll('input[type=checkbox][aria-label^="选择来源"]').forEach((el) => {
      const label = el.getAttribute('aria-label') || '';
      const want = label.includes('ChatGPT-Shortcut');
      if (want !== el.checked) el.click();
    });
  })()`);
  await sleep(300);
  // 设置页数限制 2（AiShort 未选，不影响）
  await js(
    `(() => { const el = document.querySelector('input[aria-label="本次最多抓取页数"]'); if (!el) return; const s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set; s.call(el, '2'); el.dispatchEvent(new Event('input',{bubbles:true})); })()`,
  );
  await sleep(200);
  const clicked = await js<boolean>(
    `(() => { const b = [...document.querySelectorAll('button')].find(x => x.innerText.includes('抓取所选来源')); if (!b || b.disabled) return false; b.click(); return true; })()`,
  );
  console.log((clicked ? "PASS" : "FAIL") + " 点击抓取源站");
  const started = await waitFor("document.body.innerText.includes('正在抓取')", 10000);
  console.log((started ? "PASS" : "FAIL") + " 显示抓取进度");
  const finished = await waitFor("document.body.innerText.includes('抓取日志') && !document.body.innerText.includes('正在抓取：')", 90000);
  console.log((finished ? "PASS" : "FAIL") + " 抓取完成并显示日志");
  const logText = await js<string>("(document.querySelector('pre')?.innerText || '')");
  console.log("LOG:", logText.split("\n").slice(-4).join(" ⏎ ").slice(0, 400));

  // 校验入库
  const crawled = await js<number>(
    `(async () => { const r = await (await fetch('/api/library?source=crawled&limit=1')).json(); return r.data.total; })()`,
  );
  console.log((crawled > 0 ? "PASS" : "FAIL") + ` 真实抓取内容入库：${crawled} 条`);

  // 构建 Skill（选用抓取来源）
  await js(
    `(() => { const b = [...document.querySelectorAll('button')].find(x => x.innerText.includes('挑选并打包成 Skill')); if (b) b.click(); })()`,
  );
  await sleep(1500);
  // 仅保留 crawled 来源
  await js(`(() => {
    [...document.querySelectorAll('button')].filter(b => /^(外部抓取|内置示例|本应用生成|手动保存|导入)（/.test(b.innerText.trim())).forEach((b) => {
      const wantCrawled = b.innerText.startsWith('外部抓取');
      const pressed = b.getAttribute('aria-pressed') === 'true';
      if (wantCrawled !== pressed) b.click();
    });
  })()`);
  await sleep(1200);
  const countText = await js<string>("document.body.innerText.match(/当前会打包 (\\d+) 条/)?.[1] || '0'");
  console.log((Number(countText) > 0 ? "PASS" : "FAIL") + ` 构建页显示将打包 ${countText} 条`);
  await js(
    `(() => { const el = document.querySelector('#skill-name'); const s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set; s.call(el, 'AiShort 中文提示词精选'); el.dispatchEvent(new Event('input',{bubbles:true})); })()`,
  );
  await js(
    `(() => { const el = document.querySelector('#skill-desc'); const s = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set; s.call(el, '从 AiShort 与开源提示词仓库抓取的中文提示词，适合写作、职场与学习场景直接复用。'); el.dispatchEvent(new Event('input',{bubbles:true})); })()`,
  );
  await sleep(400);
  await js(
    `(() => { const b = [...document.querySelectorAll('button')].find(x => x.innerText.includes('生成 Skill（打包')); if (b && !b.disabled) b.click(); })()`,
  );
  const created = await waitFor("document.body.innerText.includes('已生成：AiShort 中文提示词精选')", 30000);
  console.log((created ? "PASS" : "FAIL") + " 真实抓取内容打包成 Skill");
  const zipInfo = await js<any>(
    `(async () => { const l = await (await fetch('/api/skills')).json(); const s = l.data.skills.find(x => x.name.includes('AiShort')); if (!s) return null; const r = await fetch('/api/skills/' + s.id + '/download'); const b = await r.arrayBuffer(); const f = await (await fetch('/api/skills/' + s.id + '/file?path=SKILL.md')).json(); return { size: b.byteLength, files: s.files.length, count: s.promptCount, skillHead: f.data.content.slice(0, 80) }; })()`,
  );
  console.log(
    (zipInfo && zipInfo.size > 1000 ? "PASS" : "FAIL") +
      ` ZIP 与文件正常：${zipInfo ? `${zipInfo.count} 条 / ${zipInfo.files} 文件 / ${zipInfo.size} 字节` : "无"}`,
  );
  console.log("SKILL_HEAD:", zipInfo?.skillHead?.replace(/\n/g, " ⏎ "));
  console.log((errors.length === 0 ? "PASS" : "FAIL") + " 无页面 JS 错误");
  win.destroy();
  await server.close();
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {}
  app.exit(0);
}
app
  .whenReady()
  .then(main)
  .catch((e) => {
    console.error("CRASH", e);
    app.exit(1);
  });
