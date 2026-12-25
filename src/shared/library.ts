/** 提示词库 / 抓取 / Skill 包 共享类型 */
export type LibraryItemSource = "generated" | "manual" | "imported" | "crawled" | "builtin";

export interface LibraryItem {
  id: string;
  title: string;
  contentMd: string;
  summary: string;
  category: string;
  tags: string[];
  lang: string;
  source: LibraryItemSource;
  sourceUrl: string | null;
  sourceSite: string | null;
  sourceDomain: string | null;
  sourceTitle: string;
  fingerprint: string;
  qualityScore: number;
  isFavorite: boolean;
  usedCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface LibraryItemSummary {
  id: string;
  title: string;
  summary: string;
  category: string;
  tags: string[];
  lang: string;
  source: LibraryItemSource;
  sourceUrl: string | null;
  sourceSite: string | null;
  sourceDomain: string | null;
  sourceTitle: string;
  qualityScore: number;
  isFavorite: boolean;
  usedCount: number;
  charCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface LibraryListResult {
  items: LibraryItemSummary[];
  total: number;
  limit: number;
  offset: number;
  stats: {
    total: number;
    bySource: Record<string, number>;
    byCategory: Array<{ category: string; count: number }>;
    favorites: number;
  };
  categories: string[];
  searchEngine?: "fts" | "like" | "none";
}

export interface LibrarySearchResultItem {
  id: string;
  title: string;
  category: string;
  tags: string[];
  summary: string;
  score: number;
  contentMd: string;
}

export interface CrawlSource {
  id: string;
  name: string;
  url: string;
  category: string;
  enabled: boolean;
  maxItems: number;
  delayMs: number;
  timeoutMs: number;
  kind: "page" | "github_raw" | "sitemap" | "builtin";
  sourceRef: string | null;
  lastCrawledAt: string | null;
  lastStatus: string | null;
  lastMessage: string | null;
  lastItemCount: number;
  note: string;
  builtin: boolean;
  /** 同一来源内的并发页数（1–5） */
  concurrency: number;
  /** 是否遵守 robots.txt */
  robotsMode: "respect" | "ignore";
  /** 增量抓取：跳过已抓取过且内容未变的 URL */
  incremental: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CrawlRun {
  id: string;
  startedAt: string;
  finishedAt: string | null;
  status: "running" | "done" | "failed" | "cancelled";
  sourceIds: string[];
  pagesFetched: number;
  pagesFailed: number;
  foundCount: number;
  addedCount: number;
  duplicateCount: number;
  skippedCount: number;
  /** 因增量缓存而跳过的 URL 数 */
  urlSkippedCount?: number;
  errorCode: string | null;
  errorMessage: string | null;
  warnings: string[];
}

export interface CrawlProgressEvent {
  type: "source_start" | "source_done" | "page" | "item" | "warning" | "done" | "error" | "robots";
  sourceId?: string;
  sourceName?: string;
  url?: string;
  message?: string;
  run?: CrawlRun;
  added?: number;
  found?: number;
  duplicates?: number;
  skipped?: number;
  item?: { title: string; category: string; score: number };
}

export interface SkillPackage {
  id: string;
  name: string;
  slug: string;
  description: string;
  version: string;
  category: string;
  tags: string[];
  promptCount: number;
  promptIds: string[];
  sourceSites: string[];
  files?: Array<{ path: string; size: number }>;
  manifest: SkillManifest;
  zipPath: string | null;
  skillDir: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SkillManifest {
  name: string;
  slug: string;
  version: string;
  description: string;
  generatedAt: string;
  promptCount: number;
  categories: Array<{ name: string; count: number }>;
  prompts: Array<{
    id?: string;
    file: string;
    title: string;
    category: string;
    tags: string[];
    source: string;
    sourceUrl?: string;
    score: number;
  }>;
  sources: string[];
  usage: string;
}
