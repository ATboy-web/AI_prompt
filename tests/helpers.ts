/** 集成测试辅助：启动进程内服务（独立临时数据目录 + Mock 模型 + Mock 搜索） */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startServer, type RunningServer } from "../src/server/index";

export interface TestServer {
  base: string;
  server: RunningServer;
  dataDir: string;
  close: () => Promise<void>;
}

export async function startTestServer(opts: { mockSearch?: boolean; searchEnabledByDefault?: boolean } = {}): Promise<TestServer> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "pc-test-"));
  const server = await startServer({
    host: "127.0.0.1",
    port: 0,
    dataDir,
    publicDir: "",
    templatesDir: path.join(process.cwd(), "src/server/templates"),
    logLevel: "error",
    mockLlm: true,
    mockSearch: opts.mockSearch ?? true,
    searchEnabledByDefault: opts.searchEnabledByDefault ?? false,
  });
  return {
    base: server.url,
    server,
    dataDir,
    async close() {
      await server.close();
      try {
        fs.rmSync(dataDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    },
  };
}

export interface JsonRes<T = any> {
  status: number;
  body: T;
  headers: Headers;
  text: string;
}

export async function req<T = any>(
  base: string,
  method: string,
  url: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<JsonRes<T>> {
  const res = await fetch(base + url, {
    method,
    headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed: any = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* not json */
  }
  return { status: res.status, body: (parsed?.data !== undefined ? parsed.data : parsed) as T, headers: res.headers, text };
}

export interface SseFrame {
  event: string;
  data: any;
}

export function parseSse(text: string): SseFrame[] {
  const frames: SseFrame[] = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    if (!block.trim()) continue;
    let event = "message";
    const lines: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith(":")) continue;
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) lines.push(line.slice(5).trim());
    }
    if (lines.length === 0) continue;
    let data: any = lines.join("\n");
    try {
      data = JSON.parse(data);
    } catch {
      /* keep */
    }
    frames.push({ event, data });
  }
  return frames;
}

export async function postSse(
  base: string,
  url: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; frames: SseFrame[]; raw: string; contentType: string }> {
  const res = await fetch(base + url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream", ...headers },
    body: JSON.stringify(body ?? {}),
  });
  const raw = await res.text();
  return { status: res.status, frames: parseSse(raw), raw, contentType: res.headers.get("content-type") || "" };
}

/** 轮询直到条件满足（用于异步落库） */
export async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, timeoutMs = 5000, intervalMs = 50): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error("waitFor timeout");
}

/** 快速走完：创建会话 → 分析 → 若追问则全部跳过 → 生成 → 返回 sessionId 与版本 */
export async function createGeneratedSession(
  base: string,
  rawInput: string,
  opts: { search?: boolean } = {},
): Promise<{ sessionId: string; versionId: string; versionNo: number; contentMd: string; frames: SseFrame[] }> {
  const c = await req(base, "POST", "/api/sessions", { rawInput });
  if (c.status !== 201) throw new Error("create failed: " + JSON.stringify(c.body));
  const sessionId = c.body.session.id as string;
  if (opts.search) await req(base, "PUT", `/api/sessions/${sessionId}/search`, { enabled: true });
  const a = await req(base, "POST", `/api/sessions/${sessionId}/analyze`, {});
  if (a.status !== 200) throw new Error("analyze failed: " + JSON.stringify(a.body));
  let decision = a.body.analysis.decision as string;
  let round = 1;
  while (decision === "ask" && round <= 2) {
    const detail = await req(base, "GET", `/api/sessions/${sessionId}`);
    const questions = detail.body.currentAnalysis.questions as any[];
    const ans = await req(base, "POST", `/api/sessions/${sessionId}/answers`, {
      round,
      answers: questions.map((q: any) => ({ questionId: q.id, kind: "skip" })),
    });
    if (ans.status !== 200) throw new Error("answers failed: " + JSON.stringify(ans.body));
    decision = ans.body.decision;
    round++;
  }
  const gen = await postSse(base, `/api/sessions/${sessionId}/generate`, { mode: "initial" });
  const done = gen.frames.find((f) => f.event === "done");
  if (!done) throw new Error("generate failed: " + gen.raw.slice(0, 400));
  return {
    sessionId,
    versionId: done.data.version.id,
    versionNo: done.data.version.versionNo,
    contentMd: done.data.version.contentMd,
    frames: gen.frames,
  };
}
