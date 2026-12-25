/** Meta-Prompt 模板加载、校验和检查与变量填充（§6.3.1） */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { AppError } from "../../shared/errors";

export interface TemplateMeta {
  file: string;
  stage: string;
  version: string;
  output_mode: "json" | "markdown";
  max_output_tokens: number;
  temperature: number;
  checksum: string;
  changelog?: string;
}

export interface Manifest {
  version: string;
  templates: Record<string, TemplateMeta>;
}

export interface LoadedTemplate {
  id: string;
  meta: TemplateMeta;
  system: string;
  user: string;
}

export class TemplateStore {
  dir: string;
  manifest: Manifest;
  templates = new Map<string, LoadedTemplate>();

  constructor(dir: string) {
    this.dir = dir;
    const manifestPath = path.join(dir, "manifest.json");
    if (!fs.existsSync(manifestPath)) {
      throw new Error(`模板清单缺失：${manifestPath}`);
    }
    this.manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Manifest;
    for (const [id, meta] of Object.entries(this.manifest.templates ?? {})) {
      const file = path.join(dir, meta.file);
      if (!fs.existsSync(file)) throw new Error(`模板文件缺失：${file}`);
      const raw = fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
      const sha = crypto.createHash("sha256").update(raw, "utf8").digest("hex");
      if (meta.checksum && sha !== meta.checksum) {
        throw new Error(`模板校验和失败：${meta.file}（期望 ${meta.checksum.slice(0, 8)}…，实际 ${sha.slice(0, 8)}…）`);
      }
      const { system, user } = splitTemplate(raw);
      this.templates.set(id, { id, meta, system, user });
    }
  }

  get(id: string): LoadedTemplate {
    const t = this.templates.get(id);
    if (!t) throw new AppError("INTERNAL", `模板不存在：${id}`);
    return t;
  }

  /** 填充模板变量：只做字面替换，变量值中的 {{ 被转义；值为空的整行不输出 */
  fill(id: string, vars: Record<string, string>): { system: string; user: string; meta: TemplateMeta } {
    const t = this.get(id);
    return { system: t.system, user: renderTemplate(t.user, vars), meta: t.meta };
  }
}

function splitTemplate(raw: string): { system: string; user: string } {
  const sysIdx = raw.indexOf("[SYSTEM]");
  const userIdx = raw.indexOf("[USER]");
  if (sysIdx === -1 || userIdx === -1 || userIdx < sysIdx) {
    return { system: raw.trim(), user: "" };
  }
  const system = raw.slice(sysIdx + "[SYSTEM]".length, userIdx).trim();
  const user = raw.slice(userIdx + "[USER]".length).trim();
  return { system, user };
}

export function renderTemplate(template: string, vars: Record<string, string>): string {
  // 单遍扫描替换：变量值不会被二次扫描，因此提示词正文中的占位符 {{名称}} 会原样保留
  const lines = template.split("\n");
  const out: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    const onlyVar = /^\{\{([a-zA-Z0-9_]+)\}\}$/.exec(trimmed);
    if (onlyVar) {
      const raw = vars[onlyVar[1]];
      if (raw === undefined || raw === "") continue; // 空值整行不输出
      out.push(String(raw));
      continue;
    }
    out.push(
      line.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (_m, name) => {
        const v = vars[name];
        return v === undefined ? "" : String(v);
      }),
    );
  }
  return out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
