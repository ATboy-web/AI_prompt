/**
 * 运行时界面翻译引擎（无重渲染、低开销）：
 * - 不修改组件状态、不触发 React 整树重渲染；只在语言切换/新增 DOM 时遍历文本节点与少量属性
 * - 原文保存在 WeakMap，切回中文时逐节点恢复；之后 React 更新内容时 MutationObserver 增量翻译
 * - 不翻译用户内容与代码（textarea / input / select / option / pre / code / script / style / [data-no-i18n]）
 * - 字典为短语精确匹配 + 动态拼接片段的子串替换（最长匹配优先）
 */
import dict from "./zh-en.json";

const DICT: Record<string, string> = dict as Record<string, string>;
const ZERO_WIDTH = /[\u200b-\u200d\ufeff]/g;

/** 匹配优先级：按 key 长度降序缓存（子串扫描用） */
let sortedKeys: string[] | null = null;

function getSortedKeys(): string[] {
  if (sortedKeys) return sortedKeys;
  sortedKeys = Object.keys(DICT).sort((a, b) => b.length - a.length);
  return sortedKeys;
}

function lookup(text: string): string | undefined {
  return DICT[text];
}

/** 精确匹配 → 找到的译文；否则按最长片段替换（支持 "前缀：动态内容" 形式） */
export function translateText(text: string): string {
  if (!text) return text;
  const t = text.replace(ZERO_WIDTH, "");
  const trimmed = t.trim();
  if (!trimmed) return text;
  // 无中文直接返回
  if (!/[\u4e00-\u9fff]/.test(trimmed)) return text;

  // 1) 整句精确匹配（保留首尾空白）
  const exact = lookup(trimmed);
  if (exact !== undefined) {
    const lead = t.slice(0, t.indexOf(trimmed[0]));
    const tail = t.slice(t.lastIndexOf(trimmed[trimmed.length - 1]) + trimmed[trimmed.length - 1].length);
    return lead + exact + tail;
  }

  // 2) 动态拼接形式：尝试把 key 中含有相同固定前缀/后缀的片段替换
  // 例："共 12 条" 由模板 `${items} 条` 拼接；这里用子串贪心替换常见短语
  let out = t;
  const keys = getSortedKeys();
  for (const k of keys) {
    if (k.length < 2) continue;
    if (!out.includes(k)) continue;
    // 避免把完整单词中的短词误替换：仅对中文 key 直接替换（英文 key 不参与子串替换）
    if (!/[\u4e00-\u9fff]/.test(k)) continue;
    out = out.split(k).join(DICT[k]);
  }
  if (out !== t) return out;
  return text;
}

const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "TEXTAREA", "INPUT", "SELECT", "OPTION", "PRE", "CODE", "SVG", "NOSCRIPT"]);
const ATTRS = ["placeholder", "title", "aria-label"];

interface OriginalStore {
  texts: WeakMap<Text, string>;
  attrs: WeakMap<Element, Map<string, string>>;
}

const store: OriginalStore = { texts: new WeakMap(), attrs: new WeakMap() };
let activeLang: "zh-CN" | "en" = "zh-CN";
let observer: MutationObserver | null = null;
let scheduled = false;
let pendingRoots: Set<Node> = new Set();
let translating = false;

function shouldSkipElement(el: Element | null): boolean {
  let cur: Element | null = el;
  while (cur) {
    if (SKIP_TAGS.has(cur.tagName)) return true;
    if (cur.hasAttribute && cur.hasAttribute("data-no-i18n")) return true;
    cur = cur.parentElement;
  }
  return false;
}

function translateTextNode(node: Text): void {
  if (shouldSkipElement(node.parentElement)) return;
  if (translating) return;
  const cur = node.nodeValue ?? "";
  const saved = store.texts.get(node);
  if (activeLang === "zh-CN") {
    if (saved !== undefined && cur !== saved) {
      translating = true;
      try {
        node.nodeValue = saved;
      } finally {
        translating = false;
      }
      store.texts.delete(node);
    }
    return;
  }
  // 英文模式：若节点内容与上次原文不同（React 写入新中文），更新原文并翻译
  const original = saved !== undefined && cur === translateText(saved) ? saved : cur;
  if (!/[\u4e00-\u9fff]/.test(original)) return;
  const translated = translateText(original);
  if (translated === original) return;
  store.texts.set(node, original);
  if (cur !== translated) {
    translating = true;
    try {
      node.nodeValue = translated;
    } finally {
      translating = false;
    }
  }
}

function translateAttrs(el: Element): void {
  if (shouldSkipElement(el)) return;
  for (const a of ATTRS) {
    const val = el.getAttribute(a);
    if (!val || !/[\u4e00-\u9fff]/.test(val)) continue;
    let m = store.attrs.get(el);
    if (!m) {
      m = new Map();
      store.attrs.set(el, m);
    }
    if (activeLang === "zh-CN") {
      const saved = m.get(a);
      if (saved !== undefined && val !== saved) {
        translating = true;
        try {
          el.setAttribute(a, saved);
        } finally {
          translating = false;
        }
      }
      continue;
    }
    const original = m.get(a);
    if (original === undefined) m.set(a, val);
    const src = m.get(a)!;
    const translated = translateText(src);
    if (translated !== src) {
      translating = true;
      try {
        el.setAttribute(a, translated);
      } finally {
        translating = false;
      }
    }
  }
}

function walk(root: Node): void {
  if (root.nodeType === 3) {
    translateTextNode(root as Text);
    return;
  }
  if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return;
  if (root.nodeType === 1) {
    const el = root as Element;
    if (SKIP_TAGS.has(el.tagName)) return;
    if (el.hasAttribute && el.hasAttribute("data-no-i18n")) return;
    translateAttrs(el);
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let n: Node | null = walker.nextNode();
  while (n) {
    if (n.nodeType === 3) translateTextNode(n as Text);
    else if (n.nodeType === 1) {
      const el = n as Element;
      if (!SKIP_TAGS.has(el.tagName)) translateAttrs(el);
    }
    n = walker.nextNode();
  }
}

function flush(): void {
  scheduled = false;
  if (activeLang === "en") {
    for (const r of pendingRoots) {
      try {
        walk(r);
      } catch {
        /* ignore */
      }
    }
  }
  pendingRoots = new Set();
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
  if (observer) return;
  observer = new MutationObserver((mutations) => {
    if (translating) return;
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

/** 应用界面语言（由 prefs.ts 调用；切换时仅做一次 DOM 遍历） */
export function applyUiLanguage(lang: "zh-CN" | "en"): void {
  if (typeof document === "undefined" || !document.body) return;
  if (activeLang === lang) return;
  activeLang = lang;
  // 语言切换时清空增量队列，直接全量遍历一次
  pendingRoots = new Set();
  if (lang === "en") {
    ensureObserver();
    walk(document.body);
  } else {
    // 恢复所有已翻译节点
    walk(document.body);
  }
  try {
    document.documentElement.setAttribute("lang", lang);
  } catch {
    /* ignore */
  }
}

/** 供动态内容（如 toast）使用：在英文模式返回译文 */
export function trText(text: string, lang: "zh-CN" | "en"): string {
  return lang === "en" ? translateText(text) : text;
}

export function getUiLanguage(): "zh-CN" | "en" {
  return activeLang;
}
