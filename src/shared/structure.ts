/** 8 模块固定结构：解析、序列化、校验、合并、行级 diff（§6.1、§6.4、§6.3.5、§9.3.10） */
export type ModuleKey = "role" | "task" | "context" | "constraints" | "format" | "tone" | "examples" | "steps";

export const MODULE_KEYS: ModuleKey[] = ["role", "task", "context", "constraints", "format", "tone", "examples", "steps"];

export const MODULE_TITLES_ZH: Record<ModuleKey, string> = {
  role: "角色与定位",
  task: "任务与目标",
  context: "背景与上下文",
  constraints: "约束与规则",
  format: "输出格式",
  tone: "语气与风格",
  examples: "参考示例",
  steps: "执行步骤与自检",
};

export const MODULE_TITLES_EN: Record<ModuleKey, string> = {
  role: "Role & Positioning",
  task: "Task & Objective",
  context: "Context & Background",
  constraints: "Constraints & Rules",
  format: "Output Format",
  tone: "Tone & Style",
  examples: "Examples",
  steps: "Execution Steps & Self-Check",
};

export function standardTitle(key: ModuleKey, lang: "zh-CN" | "en" | string = "zh-CN"): string {
  const idx = MODULE_KEYS.indexOf(key) + 1;
  const title = lang === "en" ? MODULE_TITLES_EN[key] : MODULE_TITLES_ZH[key];
  return `${idx}. ${title}`;
}

export function languageOfHeading(heading: string): "zh-CN" | "en" {
  const stripped = heading.replace(/^##\s*\d+\s*[.、．]\s*/, "").trim();
  if (/[\u4e00-\u9fff]/.test(stripped)) return "zh-CN";
  if (/[A-Za-z]{3,}/.test(stripped)) return "en";
  return "zh-CN";
}

export interface ParsedModule {
  index: number;
  key: ModuleKey;
  rawTitle: string;
  title: string;
  body: string;
  startLine: number;
  endLine: number;
}

export interface UnknownSection {
  title: string;
  body: string;
}

export interface ParsedPrompt {
  preamble: string;
  modules: ParsedModule[];
  unknownSections: UnknownSection[];
  strippedPrefix: string;
  inCodeFence: boolean;
  duplicateKeys: ModuleKey[];
  detectedLang: "zh-CN" | "en";
}

const HEADING_RE = /^##\s*([0-9０-９]+)\s*[.、．]\s*(.+?)\s*$/;
const H2_ANY_RE = /^##\s+(.+?)\s*$/;

function toAsciiDigits(s: string): string {
  return s.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
}

function stripOuterFence(text: string): { text: string; fenced: boolean } {
  const lines = text.split("\n");
  let start = 0;
  let end = lines.length - 1;
  while (start <= end && lines[start].trim() === "") start++;
  while (end >= start && lines[end].trim() === "") end--;
  if (start <= end && /^```[a-zA-Z0-9_-]*\s*$/.test(lines[start].trim()) && /^```\s*$/.test(lines[end].trim())) {
    let fenceCount = 0;
    for (let i = start; i <= end; i++) if (/^```/.test(lines[i].trim())) fenceCount++;
    // 只有当围栏成对且外层围栏包住全部内容时才剥离（内部围栏应成对出现 => 总数为偶数且首尾均为 ```）
    if (fenceCount >= 2 && fenceCount % 2 === 0) {
      return { text: lines.slice(start + 1, end).join("\n"), fenced: true };
    }
  }
  return { text, fenced: false };
}

/** 解析提示词 Markdown 为固定结构（§6.4） */
export function parsePrompt(rawText: string): ParsedPrompt {
  let text = (rawText ?? "").replace(/\r\n?/g, "\n");
  const { text: unfenced, fenced } = stripOuterFence(text);
  text = unfenced;
  const lines = text.split("\n");

  // 找到第一个标题行（# 或 ##）之前的内容
  let firstHeadingIdx = lines.findIndex((l) => /^#{1,2}\s+/.test(l));
  if (firstHeadingIdx === -1) firstHeadingIdx = lines.length;

  let strippedPrefix = "";
  const preambleLines: string[] = [];
  const preLines = lines.slice(0, firstHeadingIdx);
  const nonEmptyPre = preLines.filter((l) => l.trim() !== "");
  // §6.4-3：第一个 # / ## 之前的客套行（少于 2 行、不是标题）剥离为 strippedPrefix
  if (nonEmptyPre.length > 0 && nonEmptyPre.length < 2 && !/^#{1,2}\s+/.test(nonEmptyPre[0].trim())) {
    strippedPrefix = nonEmptyPre.join("\n").trim();
  } else {
    preambleLines.push(...preLines);
  }

  const modules: ParsedModule[] = [];
  const unknownSections: UnknownSection[] = [];
  const seenKeys = new Set<ModuleKey>();
  const duplicateKeys: ModuleKey[] = [];
  let preamble = preambleLines.join("\n");

  let current: { kind: "preamble" | "module" | "unknown"; module?: ParsedModule; unknown?: { title: string; lines: string[] } } = {
    kind: "preamble",
  };
  let inFence = false;
  const moduleBodyLines = new Map<ModuleKey, string[]>();

  const flushUnknown = () => {
    if (current.kind === "unknown" && current.unknown) {
      unknownSections.push({ title: current.unknown.title, body: current.unknown.lines.join("\n").trim() });
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    const isFenceLine = /^(```|~~~)/.test(trimmed);
    if (isFenceLine) inFence = !inFence;

    // 外围前缀（第一标题前）已处理，跳过前面的行
    if (i < firstHeadingIdx) {
      if (strippedPrefix) continue;
      // preamble: 记录 # 一级标题行，其余归 preamble
      continue;
    }

    if (!inFence && !isFenceLine) {
      const h1 = /^#\s+(.+?)\s*$/.exec(line);
      if (h1 && modules.length === 0 && current.kind === "preamble") {
        preamble = preamble ? `${preamble}\n${line}` : line;
        continue;
      }
      const m = HEADING_RE.exec(line);
      if (m) {
        const no = Number(toAsciiDigits(m[1]));
        const rawTitle = `${no}. ${m[2]}`;
        const idx = no - 1;
        if (idx >= 0 && idx < MODULE_KEYS.length) {
          flushUnknown();
          const key = MODULE_KEYS[idx];
          if (seenKeys.has(key)) {
            // 同一编号重复出现：内容追加到已有模块（§6.4-5）
            duplicateKeys.push(key);
            current = { kind: "module", module: modules.find((x) => x.key === key) };
          } else {
            seenKeys.add(key);
            const mod: ParsedModule = {
              index: no,
              key,
              rawTitle,
              title: rawTitle,
              body: "",
              startLine: i + 1,
              endLine: i + 1,
            };
            modules.push(mod);
            moduleBodyLines.set(key, []);
            current = { kind: "module", module: mod };
          }
          continue;
        }
        // 编号不在 1..8 的二级标题 → unknownSections
        flushUnknown();
        current = { kind: "unknown", unknown: { title: rawTitle, lines: [] } };
        continue;
      }
      if (H2_ANY_RE.test(line)) {
        flushUnknown();
        const title = H2_ANY_RE.exec(line)![1];
        current = { kind: "unknown", unknown: { title, lines: [] } };
        continue;
      }
    }

    if (current.kind === "preamble") {
      preamble = preamble ? `${preamble}\n${line}` : line;
    } else if (current.kind === "unknown" && current.unknown) {
      current.unknown.lines.push(line);
    } else if (current.kind === "module" && current.module) {
      moduleBodyLines.get(current.module.key)!.push(line);
      current.module.endLine = i + 1;
    }
  }
  flushUnknown();

  for (const mod of modules) {
    mod.body = (moduleBodyLines.get(mod.key) ?? []).join("\n").trim();
  }

  // 语言检测：按模块标题判断
  let zhCount = 0;
  let enCount = 0;
  for (const mod of modules) {
    if (/[\u4e00-\u9fff]/.test(mod.rawTitle)) zhCount++;
    else if (/[A-Za-z]{3,}/.test(mod.rawTitle)) enCount++;
  }
  const detectedLang: "zh-CN" | "en" = enCount > zhCount ? "en" : "zh-CN";

  return {
    preamble: preamble.trim(),
    modules,
    unknownSections,
    strippedPrefix,
    inCodeFence: fenced,
    duplicateKeys,
    detectedLang,
  };
}

export interface StructureValidation {
  ok: boolean;
  missingKeys: ModuleKey[];
  emptyKeys: ModuleKey[];
  duplicateKeys: ModuleKey[];
  unknownSections: UnknownSection[];
  wrongOrder: boolean;
  tooLong: boolean;
  warnings: { code: string; message: string }[];
}

export function validateStructure(parsed: ParsedPrompt, opts: { lang?: "zh-CN" | "en" } = {}): StructureValidation {
  const present = new Map<ModuleKey, ParsedModule>();
  for (const m of parsed.modules) present.set(m.key, m);
  const missingKeys: ModuleKey[] = [];
  const emptyKeys: ModuleKey[] = [];
  for (const key of MODULE_KEYS) {
    const m = present.get(key);
    if (!m) missingKeys.push(key);
    else if (m.body.trim() === "") emptyKeys.push(key);
  }
  const indices = parsed.modules.map((m) => m.index);
  let wrongOrder = false;
  for (let i = 1; i < indices.length; i++) {
    if (indices[i] < indices[i - 1]) {
      wrongOrder = true;
      break;
    }
  }
  const totalChars = parsed.modules.reduce((n, m) => n + m.body.length, 0) + parsed.preamble.length;
  const tooLong = totalChars > 6000;
  const warnings: { code: string; message: string }[] = [];
  if (missingKeys.length) warnings.push({ code: "missing_module", message: `缺少模块：${missingKeys.join(", ")}` });
  if (emptyKeys.length) warnings.push({ code: "empty_module", message: `模块正文为空：${emptyKeys.join(", ")}` });
  if (parsed.duplicateKeys.length) warnings.push({ code: "duplicate_module", message: "检测到重复的模块标题，已合并" });
  if (wrongOrder) warnings.push({ code: "wrong_order", message: "模块顺序与规范不一致，已按编号重排" });
  if (parsed.unknownSections.length) warnings.push({ code: "unknown_sections", message: "存在未识别的二级标题段落" });
  if (tooLong) warnings.push({ code: "too_long", message: "提示词内容超过 6000 字，建议精简" });
  if (opts.lang && parsed.modules.length > 0 && parsed.detectedLang !== opts.lang) {
    // 仅当期望语言与检测语言不同且模块存在时提示（翻译/切换语言时可能出现）
  }
  return {
    ok: missingKeys.length === 0 && emptyKeys.length === 0,
    missingKeys,
    emptyKeys,
    duplicateKeys: parsed.duplicateKeys,
    unknownSections: parsed.unknownSections,
    wrongOrder,
    tooLong,
    warnings,
  };
}

export interface SerializeOptions {
  lang?: "zh-CN" | "en" | string;
  /** 若为 true，保留模型返回的原始标题；默认使用标准标题 */
  keepRawTitles?: boolean;
}

/** 序列化为规范格式（8 模块按编号顺序 + 未知段落追加末尾），幂等（§6.4） */
export function serializePrompt(parsed: ParsedPrompt, opts: SerializeOptions = {}): string {
  const lang = opts.lang ?? parsed.detectedLang ?? "zh-CN";
  const mods = [...parsed.modules].sort((a, b) => a.index - b.index);
  const parts: string[] = [];
  const preamble = parsed.preamble.trim();
  if (preamble) parts.push(preamble);
  for (const m of mods) {
    const title = opts.keepRawTitles ? m.rawTitle : standardTitle(m.key, lang);
    const body = m.body.trim();
    parts.push(`## ${title}${body ? `\n\n${body}` : ""}`);
  }
  for (const u of parsed.unknownSections) {
    const title = /^\d+\s*[.、．]/.test(u.title) || u.title.startsWith("##") ? u.title : u.title;
    parts.push(`## ${title}${u.body.trim() ? `\n\n${u.body.trim()}` : ""}`);
  }
  return parts.join("\n\n").trim() + "\n";
}

/** 将正文中误带的二级标题行剥掉（§6.3.5） */
export function stripLeadingModuleHeadings(body: string): { body: string; stripped: boolean } {
  const lines = body.replace(/\r\n?/g, "\n").split("\n");
  let stripped = false;
  while (lines.length > 0) {
    const first = lines[0].trim();
    if (first === "") {
      lines.shift();
      continue;
    }
    if (HEADING_RE.test(first) || H2_ANY_RE.test(first)) {
      stripped = true;
      lines.shift();
      continue;
    }
    break;
  }
  return { body: lines.join("\n").trim(), stripped };
}

export interface MergeChange {
  key: string;
  title?: string;
  body: string;
}

export type Scope = { mode: "all" } | { mode: "module"; keys: ModuleKey[] };

export interface MergeResult {
  contentMd: string;
  changedModules: ModuleKey[];
  warnings: { code: string; message: string }[];
  parsed: ParsedPrompt;
}

/**
 * 将模型返回的 changes 按模块合并进 base 文本（§6.3.5 mergeModules、F08-02/03/04）
 * - 只允许合法模块 key；重复 key 取第一条
 * - scope=module 时越界 key 丢弃并记 warning
 * - 未返回的模块保持 base 原文（逐字符保留）
 * - 标题一律采用标准标题（按 lang）
 */
export function mergeModules(baseText: string, changes: MergeChange[], scope: Scope, opts: { lang?: "zh-CN" | "en" } = {}): MergeResult {
  const warnings: { code: string; message: string }[] = [];
  const lang = opts.lang ?? parsePrompt(baseText).detectedLang ?? "zh-CN";
  const baseParsed = parsePrompt(baseText);
  const baseMap = new Map<ModuleKey, ParsedModule>();
  for (const m of baseParsed.modules) baseMap.set(m.key, m);

  const allowed = new Set<ModuleKey>(MODULE_KEYS);
  const scopeKeys = scope.mode === "module" ? new Set(scope.keys.filter((k) => MODULE_KEYS.includes(k))) : null;

  const accepted = new Map<ModuleKey, string>();
  for (const ch of changes ?? []) {
    if (!ch || typeof ch.key !== "string") continue;
    const key = ch.key as ModuleKey;
    if (!allowed.has(key)) {
      warnings.push({ code: "invalid_module_key", message: `忽略未知模块：${String(ch.key)}` });
      continue;
    }
    if (scopeKeys && !scopeKeys.has(key)) {
      warnings.push({ code: "scope_violation", message: `忽略越界模块：${key}` });
      continue;
    }
    if (accepted.has(key)) continue; // 重复取第一条
    const { body, stripped } = stripLeadingModuleHeadings(String(ch.body ?? ""));
    if (stripped) warnings.push({ code: "heading_stripped", message: `模块 ${key} 正文包含标题行，已剥离` });
    accepted.set(key, body);
  }

  const changedModules: ModuleKey[] = [];
  const newParsed: ParsedPrompt = {
    preamble: baseParsed.preamble,
    modules: [],
    unknownSections: baseParsed.unknownSections,
    strippedPrefix: "",
    inCodeFence: false,
    duplicateKeys: [],
    detectedLang: lang,
  };

  for (const key of MODULE_KEYS) {
    const baseMod = baseMap.get(key);
    const hasChange = accepted.has(key);
    const beforeBody = baseMod ? baseMod.body : "";
    const afterBody = hasChange ? accepted.get(key)! : beforeBody;
    const bodyChanged = hasChange && afterBody.trim() !== beforeBody.trim();
    if (bodyChanged) changedModules.push(key);
    if (!baseMod && !hasChange) continue; // 缺失且未提供 → 保持缺失
    newParsed.modules.push({
      index: MODULE_KEYS.indexOf(key) + 1,
      key,
      rawTitle: standardTitle(key, lang),
      title: standardTitle(key, lang),
      body: afterBody,
      startLine: 0,
      endLine: 0,
    });
  }

  const contentMd = serializePrompt(newParsed, { lang });
  return { contentMd, changedModules, warnings, parsed: parsePrompt(contentMd) };
}

export interface DiffLine {
  type: "equal" | "insert" | "delete";
  oldLineNo: number | null;
  newLineNo: number | null;
  text: string;
}

/** 行级 LCS diff（§9.3.10、P-04） */
export function diffLines(oldText: string, newText: string): DiffLine[] {
  const a = (oldText ?? "").replace(/\r\n?/g, "\n").split("\n");
  const b = (newText ?? "").replace(/\r\n?/g, "\n").split("\n");
  const n = a.length;
  const m = b.length;
  // 去掉公共前后缀以减小 DP 规模
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;

  const result: DiffLine[] = [];
  for (let i = 0; i < prefix; i++) result.push({ type: "equal", oldLineNo: i + 1, newLineNo: i + 1, text: a[i] });

  const aMid = a.slice(prefix, n - suffix);
  const bMid = b.slice(prefix, m - suffix);
  const naive = aMid.length * bMid.length > 4_000_000; // 保护：超大文本退化为整段替换
  if (naive) {
    aMid.forEach((t, i) => result.push({ type: "delete", oldLineNo: prefix + i + 1, newLineNo: null, text: t }));
    bMid.forEach((t, j) => result.push({ type: "insert", oldLineNo: null, newLineNo: prefix + j + 1, text: t }));
  } else {
    const dp: Uint32Array[] = Array.from({ length: aMid.length + 1 }, () => new Uint32Array(bMid.length + 1));
    for (let i = aMid.length - 1; i >= 0; i--) {
      for (let j = bMid.length - 1; j >= 0; j--) {
        dp[i][j] = aMid[i] === bMid[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < aMid.length && j < bMid.length) {
      if (aMid[i] === bMid[j]) {
        result.push({ type: "equal", oldLineNo: prefix + i + 1, newLineNo: prefix + j + 1, text: aMid[i] });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        result.push({ type: "delete", oldLineNo: prefix + i + 1, newLineNo: null, text: aMid[i] });
        i++;
      } else {
        result.push({ type: "insert", oldLineNo: null, newLineNo: prefix + j + 1, text: bMid[j] });
        j++;
      }
    }
    while (i < aMid.length) {
      result.push({ type: "delete", oldLineNo: prefix + i + 1, newLineNo: null, text: aMid[i] });
      i++;
    }
    while (j < bMid.length) {
      result.push({ type: "insert", oldLineNo: null, newLineNo: prefix + j + 1, text: bMid[j] });
      j++;
    }
  }
  for (let k = 0; k < suffix; k++) {
    result.push({ type: "equal", oldLineNo: n - suffix + k + 1, newLineNo: m - suffix + k + 1, text: a[n - suffix + k] });
  }
  return result;
}

export interface ComparedModule {
  key: string;
  title: string;
  status: "unchanged" | "changed" | "only_base" | "only_target";
  lines: DiffLine[];
}

export interface ModuleChangeDetail {
  key: ModuleKey;
  title: string;
  status: ComparedModule["status"];
  charsBase: number;
  charsTarget: number;
  charDelta: number;
  lineAdded: number;
  lineRemoved: number;
  /** 变化类型（按规则推测）：新增约束/示例/步骤/删减/精简/重写等 */
  kinds: string[];
  /** 新增或删除的占位符 */
  placeholdersAdded: string[];
  placeholdersRemoved: string[];
  /** 单行变更摘要（供列表展示，≤80 字） */
  brief: string;
}

export interface CompareResult {
  identical: boolean;
  modules: ComparedModule[];
  unknownSections?: { base: UnknownSection[]; target: UnknownSection[] };
  summary: {
    added: number;
    removed: number;
    changedModules: string[];
    /** 语义化变更摘要（模块级 + 规则推测的类型） */
    details?: ModuleChangeDetail[];
    charsBase?: number;
    charsTarget?: number;
    toneShift?: string | null;
  };
}

/** 版本对比：按模块对齐并给出模块级/行级差异（§9.3.10） */
export function comparePrompts(baseText: string, targetText: string, lang?: "zh-CN" | "en"): CompareResult {
  const baseParsed = parsePrompt(baseText);
  const targetParsed = parsePrompt(targetText);
  const useLang = lang ?? targetParsed.detectedLang ?? baseParsed.detectedLang ?? "zh-CN";
  const baseMap = new Map<ModuleKey, ParsedModule>();
  const targetMap = new Map<ModuleKey, ParsedModule>();
  for (const m of baseParsed.modules) baseMap.set(m.key, m);
  for (const m of targetParsed.modules) targetMap.set(m.key, m);

  const modules: ComparedModule[] = [];
  const changedModules: string[] = [];
  let added = 0;
  let removed = 0;

  for (const key of MODULE_KEYS) {
    const b = baseMap.get(key);
    const t = targetMap.get(key);
    const title = standardTitle(key, useLang);
    if (!b && !t) continue;
    if (b && !t) {
      const lines = diffLines(b.body, "");
      for (const l of lines) if (l.type === "delete") removed++;
      modules.push({ key, title, status: "only_base", lines });
      changedModules.push(key);
      continue;
    }
    if (!b && t) {
      const lines = diffLines("", t.body);
      for (const l of lines) if (l.type === "insert") added++;
      modules.push({ key, title, status: "only_target", lines });
      changedModules.push(key);
      continue;
    }
    const bb = b ? b.body : "";
    const tb = t ? t.body : "";
    if (bb.trim() === tb.trim()) {
      modules.push({ key, title, status: "unchanged", lines: [] });
      continue;
    }
    const lines = diffLines(bb, tb);
    for (const l of lines) {
      if (l.type === "insert") added++;
      else if (l.type === "delete") removed++;
    }
    modules.push({ key, title, status: "changed", lines });
    changedModules.push(key);
  }

  // 未知段落差异
  const unknownChanged =
    JSON.stringify(baseParsed.unknownSections) !== JSON.stringify(targetParsed.unknownSections) ||
    baseParsed.preamble.trim() !== targetParsed.preamble.trim();
  const identical = changedModules.length === 0 && !unknownChanged;
  if (!identical && unknownChanged) {
    // 记录 preamble 变化到 added/removed 以便前端展示差异提示
    const pd = diffLines(baseParsed.preamble, targetParsed.preamble);
    let pAdd = 0;
    let pDel = 0;
    for (const l of pd) {
      if (l.type === "insert") pAdd++;
      else if (l.type === "delete") pDel++;
    }
    added += pAdd;
    removed += pDel;
  }

  const details = buildModuleChangeDetails(baseMap, targetMap, modules, useLang);
  const toneShift = detectToneShift(
    (baseMap.get("tone")?.body ?? "") + " " + (baseMap.get("context")?.body ?? ""),
    (targetMap.get("tone")?.body ?? "") + " " + (targetMap.get("context")?.body ?? ""),
  );
  return {
    identical,
    modules,
    unknownSections: { base: baseParsed.unknownSections, target: targetParsed.unknownSections },
    summary: {
      added,
      removed,
      changedModules,
      details,
      charsBase: countChars(baseText),
      charsTarget: countChars(targetText),
      toneShift,
    },
  };
}

/** 为发生变化的模块生成语义化变更摘要（规则驱动，无需模型） */
function buildModuleChangeDetails(
  baseMap: Map<ModuleKey, ParsedModule>,
  targetMap: Map<ModuleKey, ParsedModule>,
  modules: ComparedModule[],
  lang: "zh-CN" | "en",
): ModuleChangeDetail[] {
  const out: ModuleChangeDetail[] = [];
  const strongConstraintRe = /(必须|不得|不要|禁止|避免|最多|至少|不超过|不能|务必|must|never|avoid|do not|don't|at most|at least)/i;
  const weakConstraintRe = /(只|仅|limit|only)/gi;
  const exampleRe = /(例如|示例|比如|举例|示例：|e\.g\.|for example|example)/i;
  const outputRe = /(表格|列表|Markdown|JSON|分点|编号|条目|格式|输出|template|format|json|table|list|outline|section)/i;
  const stepRe = /(^\s*(\d+[.)、]|[-*]\s)|步骤|step|首先|然后|最后|先.*再)/im;
  const shortWordRe = /(精简|简化|压缩|缩短|去掉|删除|删减|减少|更短|concise|shorter|simplify|trim)/i;
  const expandRe = /(补充|增加|扩展|细化|更详细|更多|expand|detail|add|more)/i;
  for (const m of modules) {
    if (m.status === "unchanged") continue;
    const b = baseMap.get(m.key as ModuleKey);
    const t = targetMap.get(m.key as ModuleKey);
    const bb = b?.body ?? "";
    const tb = t?.body ?? "";
    const cb = countChars(bb);
    const ct = countChars(tb);
    let lineAdded = 0;
    let lineRemoved = 0;
    for (const l of m.lines) {
      if (l.type === "insert") lineAdded++;
      else if (l.type === "delete") lineRemoved++;
    }
    const kinds: string[] = [];
    if (m.status === "only_base") kinds.push("删除模块");
    else if (m.status === "only_target") kinds.push("新增模块");
    else {
      const addedText = m.lines
        .filter((l) => l.type === "insert")
        .map((l) => l.text)
        .join("\n");
      const deletedText = m.lines
        .filter((l) => l.type === "delete")
        .map((l) => l.text)
        .join("\n");
      const addedStrong = strongConstraintRe.test(addedText);
      const removedStrong = strongConstraintRe.test(deletedText);
      const addedWeak = (addedText.match(weakConstraintRe) ?? []).length;
      const removedWeak = (deletedText.match(weakConstraintRe) ?? []).length;
      if (addedStrong && !removedStrong) kinds.push("新增约束");
      else if (!addedStrong && removedStrong) kinds.push("放宽约束");
      else if (addedWeak > removedWeak) kinds.push("新增约束");
      else if (addedWeak < removedWeak) kinds.push("放宽约束");
      if (exampleRe.test(addedText) && !exampleRe.test(bb)) kinds.push("新增示例");
      if (outputRe.test(addedText) && !outputRe.test(bb)) kinds.push("明确输出格式");
      if (stepRe.test(tb) && !stepRe.test(bb)) kinds.push("补充步骤");
      if (ct < cb * 0.75 && cb - ct >= 10) kinds.push("精简");
      else if (ct > cb * 1.25 && ct - cb >= 10) kinds.push("扩写");
      if (kinds.length === 0) {
        if (expandRe.test(addedText)) kinds.push("补充细节");
        else if (shortWordRe.test(tb)) kinds.push("精简");
        else kinds.push("改写");
      }
    }
    const pa = extractPlaceholders(tb);
    const pb = extractPlaceholders(bb);
    const placeholdersAdded = pa.filter((x) => !pb.includes(x));
    const placeholdersRemoved = pb.filter((x) => !pa.includes(x));
    const delta = ct - cb;
    const words =
      lang === "en"
        ? kinds.map(
            (k) =>
              (
                ({
                  新增模块: "added",
                  删除模块: "removed",
                  新增约束: "constraints+",
                  放宽约束: "constraints-",
                  新增示例: "examples+",
                  明确输出格式: "format",
                  补充步骤: "steps+",
                  精简: "shortened",
                  扩写: "expanded",
                  补充细节: "details+",
                  改写: "rewritten",
                }) as Record<string, string>
              )[k] ?? k,
          )
        : kinds;
    const brief = `${m.title.replace(/^\d+\.\s*/, "")}：${words.join("、")}${delta === 0 ? "" : delta > 0 ? `（+${delta} 字）` : `（${delta} 字）`}`;
    out.push({
      key: m.key as ModuleKey,
      title: m.title,
      status: m.status,
      charsBase: cb,
      charsTarget: ct,
      charDelta: delta,
      lineAdded,
      lineRemoved,
      kinds,
      placeholdersAdded,
      placeholdersRemoved,
      brief: brief.slice(0, 90),
    });
  }
  return out;
}

/** 粗略判断语气/风格迁移（如正式 ↔ 口语、英文 ↔ 中文） */
function detectToneShift(baseTone: string, targetTone: string): string | null {
  if (baseTone.trim() === targetTone.trim()) return null;
  const pairs: Array<[RegExp, RegExp, string]> = [
    [/(正式|严谨|专业|书面|formal|professional)/i, /(口语|亲切|活泼|轻松|casual|friendly|playful)/i, "正式 → 亲切口语"],
    [/(口语|亲切|活泼|轻松|casual|friendly|playful)/i, /(正式|严谨|专业|书面|formal|professional)/i, "亲切口语 → 正式专业"],
  ];
  for (const [a, b, label] of pairs) if (a.test(baseTone) && b.test(targetTone)) return label;
  const cjkBase = (baseTone.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const cjkTarget = (targetTone.match(/[\u4e00-\u9fff]/g) ?? []).length;
  if (cjkBase > 2 && cjkTarget === 0) return "中文 → 英文";
  if (cjkBase === 0 && cjkTarget > 2) return "英文 → 中文";
  return null;
}

/** 提取占位符 {{名称}}（去重保序，§6.3.4 F05-05） */
export function extractPlaceholders(text: string): string[] {
  const out: string[] = [];
  const re = /\{\{([^{}\n]{1,30})\}\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text ?? ""))) {
    const name = m[1].trim();
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

/** 字数统计（不含空白） */
export function countChars(text: string): number {
  return (text ?? "").replace(/\s/g, "").length;
}

/** 确保文本含标准 8 模块标题（供 mock 与修复使用） */
export function moduleIndex(key: ModuleKey): number {
  return MODULE_KEYS.indexOf(key) + 1;
}
