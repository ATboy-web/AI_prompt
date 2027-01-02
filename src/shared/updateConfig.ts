/** 自动更新配置解析（纯函数，供主进程与单元测试共用） */

export interface UpdateConfigInfo {
  provider: string;
  owner?: string;
  repo?: string;
  url?: string;
}

/** 解析 app-update.yml 风格的简单键值文本（每行 key: value，忽略注释与空行） */
export function parseUpdateConfig(text: string): UpdateConfigInfo | null {
  const map: Record<string, string> = {};
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    let value = line.slice(idx + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    map[key] = value;
  }
  if (!map.provider) return null;
  return { provider: map.provider.toLowerCase(), owner: map.owner, repo: map.repo, url: map.url };
}

const PLACEHOLDER_RE = /promptcraft\.local|example\.com|localhost|127\.0\.0\.1/i;

/**
 * 判断更新配置是否有效：
 * - github：必须有 owner 与 repo，且不是占位域名；
 * - generic：必须有 http(s) 的 url，且不是占位/本机地址；
 * - 其他 provider 当前不支持（返回 false）。
 */
export function isValidUpdateConfig(text: string): boolean {
  if (!text || PLACEHOLDER_RE.test(text)) return false;
  const cfg = parseUpdateConfig(text);
  if (!cfg) return false;
  if (cfg.provider === "github") return !!(cfg.owner && cfg.repo);
  if (cfg.provider === "generic") return !!cfg.url && /^https?:\/\//i.test(cfg.url);
  return false;
}
