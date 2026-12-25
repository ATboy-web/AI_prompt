/** robots.txt 解析器（RFC 9309 简化实现）：按 User-agent 分组匹配 Allow/Disallow 最长前缀规则 */
export interface RobotsRules {
  /** 是否允许抓取该路径（无规则/path 为空视为允许） */
  allowed(path: string): boolean;
  /** 命中的规则说明（用于日志与调试） */
  matchedRule?: string;
}

/** 解析 robots.txt 文本；`agent` 默认 "*"（也识别包含 PromptCraft 的专用段） */
export function parseRobotsTxt(text: string, agent = "promptcraft"): RobotsRules {
  const lines = String(text ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.replace(/#.*$/, "").trim())
    .filter(Boolean);

  interface Group {
    agents: string[];
    rules: Array<{ type: "allow" | "disallow"; path: string }>;
    crawlDelay?: number;
  }
  const groups: Group[] = [];
  let current: Group | null = null;
  let sawRule = false;
  for (const raw of lines) {
    const idx = raw.indexOf(":");
    if (idx <= 0) continue;
    const key = raw.slice(0, idx).trim().toLowerCase();
    const val = raw.slice(idx + 1).trim();
    if (key === "user-agent") {
      if (!current || sawRule) {
        current = { agents: [], rules: [] };
        groups.push(current);
        sawRule = false;
      }
      current.agents.push(val.toLowerCase());
    } else if (key === "allow" || key === "disallow") {
      if (!current) continue;
      sawRule = true;
      if (val === "") continue; // 空 Disallow = 允许全部
      current.rules.push({ type: key, path: val });
    } else if (key === "crawl-delay") {
      if (!current) continue;
      const n = Number(val);
      if (Number.isFinite(n) && n >= 0 && n <= 30) current.crawlDelay = n;
    }
  }

  const lowerAgent = agent.toLowerCase();
  const specific = groups.filter((g) => g.agents.some((a) => a !== "*" && lowerAgent.includes(a)));
  const wildcard = groups.filter((g) => g.agents.includes("*"));
  const active = specific.length > 0 ? specific : wildcard;
  const rules = active.flatMap((g) => g.rules).filter((r) => r.path !== "");

  // 最长匹配优先；同长度时 Allow 优先（RFC 9309）
  const evaluate = (path: string): { allow: boolean; rule: string | null } => {
    const target = path.startsWith("/") ? path : `/${path}`;
    let best: { type: "allow" | "disallow"; path: string } | null = null;
    for (const r of rules) {
      const pattern = r.path.endsWith("$") ? r.path.slice(0, -1) : r.path;
      const anchorsEnd = r.path.endsWith("$");
      const hasStar = pattern.includes("*");
      let matched = false;
      if (hasStar) {
        const re = new RegExp("^" + pattern.split("*").map(escapeRegExp).join(".*") + (anchorsEnd ? "$" : ""));
        matched = re.test(target);
      } else if (anchorsEnd) {
        matched = target === pattern;
      } else {
        matched = target.startsWith(pattern);
      }
      if (!matched) continue;
      if (
        !best ||
        pattern.length > best.path.length ||
        (pattern.length === best.path.length && r.type === "allow" && best.type === "disallow")
      ) {
        best = r;
      }
    }
    if (!best) return { allow: true, rule: null };
    return { allow: best.type === "allow", rule: `${best.type} ${best.path}` };
  };

  const rulesObj: RobotsRules = {
    allowed(path: string): boolean {
      const r = evaluate(path);
      rulesObj.matchedRule = r.rule ?? undefined;
      return r.allow;
    },
  };
  if (active.some((g) => g.crawlDelay !== undefined)) {
    const delays = active.map((g) => g.crawlDelay).filter((x): x is number => x !== undefined);
    (rulesObj as any).crawlDelay = Math.max(...delays);
  }
  return rulesObj;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 允许全部（抓取 robots.txt 失败或未启用遵守时使用） */
export function allowAllRobots(): RobotsRules {
  return { allowed: () => true, matchedRule: undefined };
}
