/** 日志：控制台 + 文件轮转（10MB × 3），自动脱敏（§10.3） */
import fs from "node:fs";
import path from "node:path";

const LEVELS: Record<string, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const SECRET_KEY_RE = /(api[_-]?key|authorization|token|secret|password)(["']?\s*[:=]\s*["']?)([^\s"',}&]+)/gi;

export function redact(text: string): string {
  return text.replace(SECRET_KEY_RE, (_m, k, sep) => `${k}${sep}***`).replace(/(Bearer\s+)[A-Za-z0-9._\-]+/gi, "$1***");
}

export type Logger = (level: "debug" | "info" | "warn" | "error", msg: string, meta?: Record<string, unknown>) => void;

/** 读取最近日志（用于诊断包；只读文本，自动脱敏） */
export function readRecentLogs(
  logsDir: string,
  maxLines = 500,
  maxBytes = 512 * 1024,
): { lines: string[]; truncated: boolean; files: string[] } {
  const out: string[] = [];
  const files: string[] = [];
  let truncated = false;
  try {
    const all = fs
      .readdirSync(logsDir)
      .filter((f) => f.endsWith(".log") || /\.log\.\d+$/.test(f))
      .sort();
    for (const f of all) files.push(f);
    const ordered = [...all].sort((a, b) => {
      // app.log 最新，其次 app.log.1 ...
      const rank = (n: string) => (n === "app.log" ? 0 : Number(n.split(".").pop()) || 99);
      return rank(a) - rank(b);
    });
    let total = 0;
    for (const f of ordered) {
      let text = "";
      try {
        const st = fs.statSync(path.join(logsDir, f));
        const fd = fs.openSync(path.join(logsDir, f), "r");
        try {
          const len = Math.min(st.size, maxBytes);
          const buf = Buffer.alloc(len);
          fs.readSync(fd, buf, 0, len, Math.max(0, st.size - len));
          text = buf.toString("utf8");
          if (st.size > len) truncated = true;
        } finally {
          fs.closeSync(fd);
        }
      } catch {
        continue;
      }
      const lines = text.split(/\r?\n/).filter(Boolean);
      for (const l of lines) {
        out.push(redact(l));
        total += l.length;
        if (out.length >= maxLines || total >= maxBytes) {
          truncated = true;
          break;
        }
      }
      if (truncated) break;
    }
  } catch {
    /* ignore */
  }
  return { lines: out, truncated, files };
}

export function createLogger(logsDir: string, levelName = "info"): Logger {
  const threshold = LEVELS[levelName] ?? 20;
  fs.mkdirSync(logsDir, { recursive: true });
  const file = path.join(logsDir, "app.log");
  const MAX = 10 * 1024 * 1024;
  const KEEP = 3;

  const rotateIfNeeded = () => {
    try {
      const st = fs.statSync(file);
      if (st.size >= MAX) {
        for (let i = KEEP - 1; i >= 1; i--) {
          const from = i === 1 ? file : `${file}.${i - 1}`;
          const to = `${file}.${i}`;
          if (fs.existsSync(from)) {
            if (fs.existsSync(to)) fs.rmSync(to, { force: true });
            fs.renameSync(from, to);
          }
        }
        // 移动到 .1 后重建
        try {
          if (fs.existsSync(`${file}.1`)) fs.rmSync(`${file}.1`, { force: true });
          fs.renameSync(file, `${file}.1`);
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* file may not exist */
    }
  };

  return (level, msg, meta) => {
    if ((LEVELS[level] ?? 20) < threshold) return;
    const line = `${new Date().toISOString()} [${level.toUpperCase()}] ${redact(msg)}${meta ? " " + redact(JSON.stringify(meta)) : ""}`;
    try {
      rotateIfNeeded();
      fs.appendFileSync(file, line + "\n", "utf8");
    } catch {
      /* ignore */
    }
    if (level === "error") console.error(line);
    else if (level === "warn") console.warn(line);
    else if (process.env.LOG_LEVEL === "debug" || level === "info") console.log(line);
  };
}
