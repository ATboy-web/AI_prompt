/** 安全抓取器：仅 https（可选允许本机测试）、拒绝内网/回环主机、大小与超时限制、礼貌限速、并发上限（抓取外部提示词站点用） */
import { AppError } from "../../shared/errors";

const MAX_RESPONSE_BYTES = 20 * 1024 * 1024; // 20MB
const MAX_REDIRECTS = 4;

export interface FetchPageOptions {
  timeoutMs?: number;
  maxBytes?: number;
  signal?: AbortSignal;
  allowHttpLocal?: boolean;
}

export interface FetchedPage {
  url: string;
  finalUrl: string;
  status: number;
  contentType: string;
  text: string;
  bytes: number;
  fromCache: boolean;
}

export class FetchError extends Error {
  code: string;
  status?: number;
  constructor(code: string, message?: string, status?: number) {
    super(message || code);
    this.name = "FetchError";
    this.code = code;
    this.status = status;
  }
}

export function isPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h === "::1" || h === "0.0.0.0") return true;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h) || /^0\./.test(h)) return true;
  const m = /^172\.(\d+)\./.exec(h);
  if (m) return Number(m[1]) >= 16 && Number(m[1]) <= 31;
  if (/^fc00:|^fd[0-9a-f]{2}:|^fe80:/.test(h)) return true;
  return false;
}

/** 校验抓取 URL：仅 https（测试可放开 http://127.0.0.1），拒绝私网主机 */
export function assertFetchableUrl(raw: string, opts: { allowHttpLocal?: boolean } = {}): URL {
  let u: URL;
  try {
    u = new URL(String(raw ?? "").trim());
  } catch {
    throw new AppError("VALIDATION_FAILED", "抓取地址格式不正确");
  }
  if (u.username || u.password) throw new AppError("VALIDATION_FAILED", "抓取地址不能包含用户名或密码");
  const isLocal = u.hostname.toLowerCase() === "127.0.0.1" || u.hostname.toLowerCase() === "localhost";
  if (u.protocol !== "https:" && !(opts.allowHttpLocal && isLocal && u.protocol === "http:")) {
    throw new AppError("VALIDATION_FAILED", "抓取地址必须为 https:// 链接");
  }
  if (isPrivateHost(u.hostname) && !(opts.allowHttpLocal && isLocal)) {
    throw new AppError("VALIDATION_FAILED", "不允许抓取内网或本机地址");
  }
  if (u.hostname.toLowerCase() === "169.254.169.254") throw new AppError("VALIDATION_FAILED", "不允许抓取该地址");
  return u;
}

async function readTextLimited(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          /* ignore */
        }
        throw new FetchError("PAGE_TOO_LARGE", `响应内容超过 ${Math.round(maxBytes / 1024 / 1024)}MB 上限`);
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* ignore */
    }
  }
  const buf = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    buf.set(c, off);
    off += c.byteLength;
  }
  return new TextDecoder("utf-8").decode(buf);
}

/**
 * 抓取网页/JSON/CSV：手动跟随重定向（每次校验目标地址），带超时、大小上限、可选内存缓存
 */
export async function fetchPage(
  url: string,
  opts: FetchPageOptions & { cache?: Map<string, { at: number; page: FetchedPage }>; cacheTtlMs?: number } = {},
): Promise<FetchedPage> {
  const allowLocal = opts.allowHttpLocal ?? process.env.ALLOW_LOCAL_CRAWL === "1";
  const maxBytes = opts.maxBytes ?? MAX_RESPONSE_BYTES;
  const timeoutMs = opts.timeoutMs ?? 15000;
  const cacheKey = url;
  const cacheTtl = opts.cacheTtlMs ?? 0;
  if (opts.cache && cacheTtl > 0) {
    const hit = opts.cache.get(cacheKey);
    if (hit && Date.now() - hit.at < cacheTtl) return { ...hit.page, fromCache: true };
  }
  assertFetchableUrl(url, { allowHttpLocal: allowLocal });
  let current = url;
  const started = Date.now();
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    assertFetchableUrl(current, { allowHttpLocal: allowLocal });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onOuterAbort = () => controller.abort();
    if (opts.signal) {
      if (opts.signal.aborted) controller.abort();
      else opts.signal.addEventListener("abort", onOuterAbort, { once: true });
    }
    let res: Response;
    try {
      res = await fetch(current, {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36 PromptCraft/1.0",
          Accept: "text/html,application/json,text/plain,text/csv,application/xml,*/*;q=0.8",
          "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        },
      });
    } catch (e: any) {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onOuterAbort);
      if (opts.signal?.aborted) throw new FetchError("ABORTED", "已取消");
      if (controller.signal.aborted) throw new FetchError("TIMEOUT", "页面请求超时");
      throw new FetchError("NETWORK", `请求失败：${e?.message ?? "网络错误"}`);
    }
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onOuterAbort);

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) throw new FetchError("BAD_REDIRECT", `HTTP ${res.status} 缺少重定向地址`, res.status);
      try {
        current = new URL(loc, current).toString();
      } catch {
        throw new FetchError("BAD_REDIRECT", "重定向地址不合法", res.status);
      }
      if (hop === MAX_REDIRECTS) throw new FetchError("TOO_MANY_REDIRECTS", "重定向次数过多");
      continue;
    }
    if (!res.ok) {
      throw new FetchError("HTTP_ERROR", `HTTP ${res.status}`, res.status);
    }
    const contentType = (res.headers.get("content-type") || "").toLowerCase();
    let text: string;
    try {
      text = await readTextLimited(res, maxBytes);
    } catch (e) {
      if (e instanceof FetchError) throw e;
      throw new FetchError("READ_ERROR", e instanceof Error ? e.message : "读取失败");
    }
    const page: FetchedPage = {
      url,
      finalUrl: current,
      status: res.status,
      contentType,
      text,
      bytes: Buffer.byteLength(text, "utf8"),
      fromCache: false,
    };
    if (opts.cache) opts.cache.set(cacheKey, { at: Date.now(), page });
    void started;
    return page;
  }
  throw new FetchError("TOO_MANY_REDIRECTS", "重定向次数过多");
}

/** 简单串行限速器：每次请求间隔 delayMs */
export async function politeDelay(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (delayMs <= 0) return;
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    const onAbort = () => {
      clearTimeout(t);
      reject(new FetchError("ABORTED", "已取消"));
    };
    if (signal?.aborted) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
  });
}
