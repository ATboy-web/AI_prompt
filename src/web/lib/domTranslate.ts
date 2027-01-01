/**
 * 运行时界面翻译引擎（无重渲染、低开销）：
 * - 不修改组件状态、不触发 React 整树重渲染；只在语言切换/新增 DOM 时遍历文本节点与少量属性
 * - 原文与译文保存在 WeakMap；切回中文时逐节点恢复；之后 React 更新内容时 MutationObserver 增量翻译
 * - 匹配策略：整句精确匹配 → 模板匹配（词典 key 含 {0}/{1} 占位符，整句锚定）；
 *   不做任何子串替换，避免 "条/次/行" 等短词被误塞进长句
 * - 不翻译用户内容与代码：textarea / pre / code / script / style / svg / [data-no-i18n] 子树整体跳过；
 *   input 不翻译 value，只翻译 placeholder/title/aria-label；select / option 的可见文案会翻译
 */
import dict from "./zh-en.json";

const RAW_DICT: Record<string, string> = dict as Record<string, string>;
const ZERO_WIDTH = /[\u200b-\u200d\ufeff]/g;
const CJK = /[\u4e00-\u9fff]/;

/** 归一化空白后的精确词典：key 为 "折叠空白 + trim" 后的原文 */
const EXACT: Map<string, string> = (() => {
  const m = new Map<string, string>();
  for (const [k, v] of Object.entries(RAW_DICT)) {
    if (typeof v !== "string") continue;
    const nk = norm(k);
    if (nk && !m.has(nk)) m.set(nk, v);
  }
  return m;
})();

interface CompiledTemplate {
  key: string;
  value: string;
  regex: RegExp;
  /** 捕获组顺序 → 占位符序号 */
  slots: number[];
  literalLen: number;
}

/** 模板词典：key 含 {0}/{1} 等数字占位符 */
const TEMPLATES: CompiledTemplate[] = (() => {
  const out: CompiledTemplate[] = [];
  for (const [k, v] of EXACT) {
    if (!/\{\d+\}/.test(k)) continue;
    const parts = k.split(/\{(\d+)\}/);
    let re = "^";
    const slots: number[] = [];
    let literalLen = 0;
    for (let i = 0; i < parts.length; i++) {
      const seg = parts[i];
      if (i % 2 === 0) {
        literalLen += seg.length;
        re += escapeRegExp(seg);
      } else {
        slots.push(Number(seg));
        re += "(.+?)";
      }
    }
    re += "$";
    try {
      out.push({ key: k, value: v, regex: new RegExp(re, "s"), slots, literalLen });
    } catch {
      /* 忽略非法模板 */
    }
  }
  // 固定文本更多（更具体）的模板优先；占位符更少优先
  out.sort((a, b) => b.literalLen - a.literalLen || a.slots.length - b.slots.length);
  return out;
})();

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function norm(s: string): string {
  return s.replace(ZERO_WIDTH, "").replace(/\s+/g, " ").trim();
}

function fillTemplate(tpl: CompiledTemplate, groups: string[], depth: number): string {
  return tpl.value.replace(/\{(\d+)\}/g, (_, n: string) => {
    const idx = Number(n);
    const pos = tpl.slots.indexOf(idx);
    if (pos < 0) return "";
    const raw = groups[pos] ?? "";
    // 捕获段若仍是中文（例如标签里的中文）做有限深度递归翻译
    return depth > 0 ? translateText(raw, depth - 1) : raw;
  });
}

function lookupTrimmed(trimmed: string, depth: number): string | undefined {
  const exact = EXACT.get(trimmed);
  if (exact !== undefined) return exact;
  for (const tpl of TEMPLATES) {
    const m = tpl.regex.exec(trimmed);
    if (m) return fillTemplate(tpl, m.slice(1), depth);
  }
  return undefined;
}

/**
 * 翻译一段界面文案（保留首尾空白）。无中文直接返回原样。
 * 支持：整句精确匹配、模板匹配（{0}）。
 */
export function translateText(text: string, depth = 2): string {
  if (!text) return text;
  const cleaned = text.replace(ZERO_WIDTH, "");
  if (!CJK.test(cleaned)) return text;
  const trimmed = norm(cleaned);
  if (!trimmed) return text;
  const translated = lookupTrimmed(trimmed, depth);
  if (translated === undefined) return text;
  const leadLen = cleaned.length - cleaned.replace(/^\s+/, "").length;
  const tailStart = cleaned.replace(/\s+$/, "").length;
  const lead = cleaned.slice(0, leadLen);
  const tail = cleaned.slice(tailStart);
  return `${lead}${translated}${tail}`.replace(/[ \t]{2,}/g, " ");
}

/** 子树内文本完全不翻译（用户内容/代码） */
const SKIP_TEXT_TAGS = new Set(["SCRIPT", "STYLE", "TEXTAREA", "PRE", "CODE", "SVG", "NOSCRIPT"]);
const ATTRS = ["placeholder", "title", "aria-label"];

interface TextRec {
  src: string;
  out: string;
}
interface AttrRec {
  src: string;
  out: string;
}

interface Store {
  texts: WeakMap<Text, TextRec>;
  attrs: WeakMap<Element, Map<string, AttrRec>>;
}

const store: Store = { texts: new WeakMap(), attrs: new WeakMap() };
let activeLang: "zh-CN" | "en" = "zh-CN";
let observer: MutationObserver | null = null;
let scheduled = false;
let pendingRoots: Set<Node> = new Set();
let savedTitle: string | null = null;

function translateTextNode(node: Text, noI18n: boolean): void {
  const parent = node.parentElement;
  if (parent && parent.isContentEditable) return;
  const cur = node.nodeValue ?? "";
  const rec = store.texts.get(node);

  if (activeLang === "zh-CN") {
    if (rec) {
      if (cur === rec.out && cur !== rec.src) node.nodeValue = rec.src;
      store.texts.delete(node);
    }
    return;
  }
  if (noI18n) return;
  if (rec) {
    if (cur === rec.out) return; // 已是译文
    if (cur === rec.src) {
      node.nodeValue = rec.out; // React 写回同一份中文原文：重新应用译文
      return;
    }
    store.texts.delete(node); // 内容变了，按新内容处理
  }
  if (!CJK.test(cur)) return;
  const out = translateText(cur);
  if (out === cur) return;
  store.texts.set(node, { src: cur, out });
  node.nodeValue = out;
}

function translateAttrs(el: Element, noI18n: boolean): void {
  if (noI18n && activeLang === "en") return;
  let m = store.attrs.get(el);
  for (const a of ATTRS) {
    const val = el.getAttribute(a);
    const rec = m?.get(a);
    if (activeLang === "zh-CN") {
      if (rec) {
        if (val === rec.out && val !== rec.src) el.setAttribute(a, rec.src);
        m!.delete(a);
      }
      continue;
    }
    if (val === null || !CJK.test(val)) continue;
    if (rec) {
      if (val === rec.out) continue;
      if (val === rec.src) {
        el.setAttribute(a, rec.out);
        continue;
      }
      m!.delete(a);
    }
    const out = translateText(val);
    if (out === val) continue;
    if (!m) {
      m = new Map();
      store.attrs.set(el, m);
    }
    m.set(a, { src: val, out });
    el.setAttribute(a, out);
  }
}

interface WalkCtx {
  skipText: boolean;
  noI18n: boolean;
}

function walkNode(node: Node, ctx: WalkCtx): void {
  if (node.nodeType === 3) {
    if (!ctx.skipText) translateTextNode(node as Text, ctx.noI18n);
    return;
  }
  if (node.nodeType === 1) {
    const el = node as Element;
    const noI18n = ctx.noI18n || el.hasAttribute("data-no-i18n");
    const skipText = ctx.skipText || SKIP_TEXT_TAGS.has(el.tagName);
    if (!skipText) translateAttrs(el, noI18n);
    const childCtx: WalkCtx = { skipText, noI18n };
    for (let c = el.firstChild; c; c = c.nextSibling) walkNode(c, childCtx);
    return;
  }
  if (node.nodeType === 9 || node.nodeType === 11) {
    for (let c = node.firstChild; c; c = c.nextSibling) walkNode(c, ctx);
  }
}

function walk(root: Node): void {
  walkNode(root, { skipText: false, noI18n: false });
}

function flush(): void {
  scheduled = false;
  if (activeLang !== "en") {
    pendingRoots = new Set();
    return;
  }
  const roots = pendingRoots;
  pendingRoots = new Set();
  for (const r of roots) {
    try {
      if (r.nodeType !== 9 && !r.isConnected) continue;
      walk(r);
    } catch {
      /* ignore */
    }
  }
}

function schedule(root: Node): void {
  if (activeLang !== "en") return;
  pendingRoots.add(root);
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => {
    flush();
  });
}

function ensureObserver(): void {
  if (observer || typeof document === "undefined" || !document.body) return;
  observer = new MutationObserver((mutations) => {
    if (activeLang !== "en") return;
    for (const m of mutations) {
      if (m.type === "childList") {
        for (const n of Array.from(m.addedNodes)) schedule(n);
      } else if (m.type === "characterData") {
        schedule(m.target);
      } else if (m.type === "attributes") {
        schedule(m.target);
      }
    }
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ATTRS,
  });
}

function applyTitle(lang: "zh-CN" | "en"): void {
  try {
    if (lang === "en") {
      if (savedTitle === null) savedTitle = document.title;
      const out = translateText(savedTitle);
      if (out && out !== document.title) document.title = out;
    } else if (savedTitle !== null) {
      document.title = savedTitle;
      savedTitle = null;
    }
  } catch {
    /* ignore */
  }
}

/** 应用界面语言（切换时仅做一次 DOM 遍历；同语言重复调用为幂等） */
export function applyUiLanguage(lang: "zh-CN" | "en"): void {
  if (typeof document === "undefined" || !document.body) return;
  const changed = activeLang !== lang;
  activeLang = lang;
  if (!changed) return;
  pendingRoots = new Set();
  ensureObserver();
  walk(document.body);
  applyTitle(lang);
  try {
    document.documentElement.setAttribute("lang", lang);
  } catch {
    /* ignore */
  }
}

/** 供动态内容（toast、title 计算等）使用：英文模式返回译文 */
export function trText(text: string, lang: "zh-CN" | "en"): string {
  return lang === "en" ? translateText(text) : text;
}

export function getUiLanguage(): "zh-CN" | "en" {
  return activeLang;
}

/** 重置翻译器内部状态（仅测试使用） */
export function resetTranslatorForTest(): void {
  pendingRoots = new Set();
  scheduled = false;
  activeLang = "zh-CN";
  store.texts = new WeakMap();
  store.attrs = new WeakMap();
  savedTitle = null;
}
