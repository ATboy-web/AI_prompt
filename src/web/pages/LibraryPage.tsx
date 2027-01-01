/** 提示词库页面：搜索、分类/来源/标签/收藏筛选、排序、分页、查看详情、复制、编辑、删除、导入/导出、内置示例 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { AppLogo, HeaderPrefs } from "../App";
import { HelpButton } from "../components/help/HelpCenter";
import { useI18n } from "../lib/i18n";
import { Banner, Button, ConfirmDialog, CopyButton, Field, Modal, Spinner, inputCls } from "../components/common";
import {
  IconArrowLeft,
  IconCopy,
  IconDownload,
  IconEdit,
  IconRefresh,
  IconSearch,
  IconSettings,
  IconSparkle,
  IconStar,
  IconTrash,
  IconUpload,
  IconX,
} from "../components/Icons";
import { api, describeError } from "../lib/api";
import { toast, useUiStore } from "../lib/uiStore";
import { absoluteTime, copyText, relativeTime, triggerDownload } from "../lib/utils";

type Item = {
  id: string;
  title: string;
  summary: string;
  category: string;
  tags: string[];
  lang: string;
  source: string;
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
};
type Meta = { categories: Array<{ id: string; label: string }>; limits: Record<string, number>; sourceLabels: Record<string, string> };
type FullItem = Item & { contentMd: string; fingerprint: string };

const SOURCE_KEYS: Array<{ id: string; label: string; cls: string }> = [
  { id: "generated", label: "本应用生成", cls: "bg-emerald-50 text-emerald-700" },
  { id: "manual", label: "手动保存", cls: "bg-slate-100 text-slate-600" },
  { id: "imported", label: "导入", cls: "bg-sky-50 text-sky-700" },
  { id: "crawled", label: "外部抓取", cls: "bg-violet-50 text-violet-700" },
  { id: "builtin", label: "内置示例", cls: "bg-amber-50 text-amber-800" },
];

const PAGE_SIZE = 24;

const DEFAULT_CATS: Array<{ id: string; label: string }> = [
  { id: "writing", label: "写作文案" },
  { id: "coding", label: "编程开发" },
  { id: "analysis", label: "分析研究" },
  { id: "design", label: "设计创意" },
  { id: "translation", label: "翻译润色" },
  { id: "learning", label: "学习教学" },
  { id: "business", label: "商业办公" },
  { id: "roleplay", label: "角色扮演" },
  { id: "productivity", label: "效率工具" },
  { id: "general", label: "通用" },
];

export function LibraryPage() {
  const navigate = useNavigate();
  const { t } = useI18n();
  const openSettings = useUiStore((s) => s.openSettings);
  const [params, setParams] = useSearchParams();
  const focusId = params.get("focus");

  const [meta, setMeta] = useState<Meta | null>(null);
  const cats = meta?.categories ?? DEFAULT_CATS;
  const catLabel = (id: string) => cats.find((c) => c.id === id)?.label ?? id;
  const sourceLabel = (id: string) => SOURCE_KEYS.find((s) => s.id === id)?.label ?? meta?.sourceLabels?.[id] ?? id;
  const sourceCls = (id: string) => SOURCE_KEYS.find((s) => s.id === id)?.cls ?? "bg-slate-100 text-slate-600";

  const [q, setQ] = useState("");
  const [category, setCategory] = useState("all");
  const [source, setSource] = useState("all");
  const [tag, setTag] = useState<string | null>(null);
  const [favorite, setFavorite] = useState(false);
  const [sort, setSort] = useState<"recent" | "quality" | "used" | "title">("recent");
  const [offset, setOffset] = useState(0);

  const [items, setItems] = useState<Item[]>([]);
  const [total, setTotal] = useState(0);
  const [stats, setStats] = useState<{
    total: number;
    bySource: Record<string, number>;
    byCategory: Array<{ category: string; count: number }>;
    favorites: number;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [debouncedQ, setDebouncedQ] = useState("");

  // 详情/编辑
  const [viewing, setViewing] = useState<FullItem | null>(null);
  const [viewLoading, setViewLoading] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [editCategory, setEditCategory] = useState("general");
  const [editTags, setEditTags] = useState("");
  const [editContent, setEditContent] = useState("");
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<Item | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  // 导入/导出/内置
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [importFormat, setImportFormat] = useState<"txt" | "md" | "json">("json");
  const [importBusy, setImportBusy] = useState(false);
  const [importResult, setImportResult] = useState<{ added: number; duplicates: number; skipped: number; errors: string[] } | null>(null);
  const [seeding, setSeeding] = useState(false);
  const [clearingCrawled, setClearingCrawled] = useState(false);
  const [confirmClearCrawled, setConfirmClearCrawled] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  // 批量选择 / 标签管理 / 重复清理 / 按条件删除
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const [confirmBatchDelete, setConfirmBatchDelete] = useState(false);
  const [allTags, setAllTags] = useState<Array<{ tag: string; count: number }>>([]);
  const [tagManageOpen, setTagManageOpen] = useState(false);
  const [tagRenameFrom, setTagRenameFrom] = useState("");
  const [tagRenameTo, setTagRenameTo] = useState("");
  const [tagRenameBusy, setTagRenameBusy] = useState(false);
  const [dupOpen, setDupOpen] = useState(false);
  const [dupLoading, setDupLoading] = useState(false);
  const [dupGroups, setDupGroups] = useState<
    Array<{ keptId: string; keptTitle: string; duplicates: Array<{ id: string; title: string; source: string; createdAt: string }> }>
  >([]);
  const [dupPurgeBusy, setDupPurgeBusy] = useState(false);
  const [confirmPurge, setConfirmPurge] = useState(false);
  const [filterDeleteOpen, setFilterDeleteOpen] = useState(false);
  const [filterDeleteSource, setFilterDeleteSource] = useState("crawled");
  const [filterDeleteCategory, setFilterDeleteCategory] = useState("all");
  const [filterDeleteBusy, setFilterDeleteBusy] = useState(false);
  const [searchEngine, setSearchEngine] = useState<string>("");

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    api
      .getLibraryMeta()
      .then(setMeta)
      .catch(() => {});
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await api.listLibrary({
        q: debouncedQ || undefined,
        category,
        source,
        tag: tag ?? undefined,
        favorite: favorite ? true : undefined,
        sort,
        limit: PAGE_SIZE,
        offset,
      });
      setItems(r.items as Item[]);
      setTotal(r.total);
      setStats({ total: r.stats.total, bySource: r.stats.bySource, byCategory: r.stats.byCategory ?? [], favorites: r.stats.favorites });
      setSearchEngine(r.searchEngine ?? "");
    } catch (e) {
      setError(describeError(e).message);
    } finally {
      setLoading(false);
    }
  }, [debouncedQ, category, source, tag, favorite, sort, offset]);

  useEffect(() => {
    void load();
  }, [load]);

  // 筛选条件变化时回到第一页
  useEffect(() => {
    setOffset(0);
    setSelectedIds(new Set());
  }, [debouncedQ, category, source, tag, favorite, sort]);

  // 标签云（服务端汇总全部条目，不只看当前页）
  const loadTags = useCallback(async () => {
    try {
      const r = await api.listLibraryTags(200);
      setAllTags(r.tags);
    } catch {
      /* ignore */
    }
  }, []);
  useEffect(() => {
    void loadTags();
  }, [loadTags]);

  /** 尝试加载实际顺序与锚点（跳转同一 id 时重新定位） */
  const openDetail = async (id: string) => {
    setViewLoading(true);
    setViewing(null);
    setEditing(false);
    try {
      const r = await api.getLibraryItem(id);
      const it = r.item as unknown as FullItem;
      setViewing(it);
      setEditTitle(it.title);
      setEditCategory(it.category);
      setEditTags(it.tags.join(", "));
      setEditContent(it.contentMd);
      setEditError(null);
    } catch (e) {
      toast.error(describeError(e).message);
    } finally {
      setViewLoading(false);
    }
  };

  // 同页面内跳转到 focus（同一 session 内 searchParams 变化）
  useEffect(() => {
    if (focusId) {
      void openDetail(focusId);
      const sp = new URLSearchParams(params);
      sp.delete("focus");
      setParams(sp, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId]);

  const refreshStatsAfterMutation = async () => {
    await load();
  };

  useEffect(() => {
    if (!editing) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        void saveEdit();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, viewing, editTitle, editCategory, editTags, editContent, editBusy]);

  const startEdit = async () => {
    if (!viewing) return;
    setEditTitle(viewing.title);
    setEditCategory(viewing.category);
    setEditTags(viewing.tags.join(", "));
    setEditContent(viewing.contentMd);
    setEditError(null);
    setEditing(true);
  };

  const saveEdit = async () => {
    if (!viewing || editBusy) return;
    const title = editTitle.trim();
    if (!title) {
      setEditError("标题不能为空");
      return;
    }
    if (editContent.trim().length < 10) {
      setEditError("内容至少 10 个字符");
      return;
    }
    setEditBusy(true);
    setEditError(null);
    try {
      const r = await api.updateLibraryItem(viewing.id, {
        title,
        category: editCategory,
        tags: editTags
          .split(/[,，、;；\n]/)
          .map((t) => t.trim())
          .filter(Boolean),
        contentMd: editContent,
      });
      const updated = r.item as unknown as FullItem;
      setViewing(updated);
      setEditing(false);
      await refreshStatsAfterMutation();
      toast.success("已保存修改");
    } catch (e) {
      setEditError(describeError(e).message);
    } finally {
      setEditBusy(false);
    }
  };

  const toggleFavorite = async (it: { id: string; isFavorite: boolean }) => {
    try {
      await api.updateLibraryItem(it.id, { isFavorite: !it.isFavorite });
      setItems((prev) => prev.map((x) => (x.id === it.id ? { ...x, isFavorite: !it.isFavorite } : x)));
      if (viewing?.id === it.id) setViewing({ ...viewing, isFavorite: !it.isFavorite });
      setStats((s) => (s ? { ...s, favorites: s.favorites + (!it.isFavorite ? 1 : -1) } : s));
      toast.success(!it.isFavorite ? "已收藏" : "已取消收藏");
    } catch (e) {
      toast.error(describeError(e).message);
    }
  };

  const copyItem = async (it: FullItem) => {
    const ok = await copyText(it.contentMd);
    if (ok) {
      api.markLibraryUsed(it.id).catch(() => {});
      setItems((prev) => prev.map((x) => (x.id === it.id ? { ...x, usedCount: x.usedCount + 1 } : x)));
      toast.success("已复制提示词内容");
    } else toast.warning("复制失败，请手动选择文本复制");
  };

  const doDelete = async () => {
    if (!confirmDelete) return;
    setDeleteBusy(true);
    try {
      await api.deleteLibraryItem(confirmDelete.id);
      setConfirmDelete(null);
      if (viewing?.id === confirmDelete.id) setViewing(null);
      const remaining = total - 1;
      if (offset >= remaining && offset > 0) setOffset(Math.max(0, offset - PAGE_SIZE));
      else await load();
      toast.success("已删除");
    } catch (e) {
      toast.error(describeError(e).message);
    } finally {
      setDeleteBusy(false);
    }
  };

  const exportAll = async () => {
    try {
      const res = await fetch("/api/library/export?download=1");
      if (res.ok) {
        triggerDownload(
          `promptcraft-library-${new Date().toISOString().slice(0, 10)}.json`,
          await res.text(),
          "application/json;charset=utf-8",
        );
        toast.success("已导出提示词库 JSON 备份");
      } else {
        toast.error("导出失败，请重试");
      }
    } catch {
      toast.error("导出失败，请检查本地服务");
    }
  };

  const exportOne = async (it: FullItem) => {
    const payload = {
      title: it.title,
      contentMd: it.contentMd,
      summary: it.summary,
      category: it.category,
      tags: it.tags,
      lang: it.lang,
      source: it.source,
      sourceUrl: it.sourceUrl,
      sourceSite: it.sourceSite,
      sourceTitle: it.sourceTitle,
      qualityScore: it.qualityScore,
    };
    triggerDownload(
      `${it.title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").slice(0, 40) || "prompt"}.json`,
      JSON.stringify(payload, null, 2),
      "application/json;charset=utf-8",
    );
    triggerDownload(
      `${it.title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").slice(0, 40) || "prompt"}.md`,
      it.contentMd,
      "text/markdown;charset=utf-8",
    );
    toast.success("已导出该提示词（.md + .json）");
  };

  const runImport = async () => {
    if (importBusy) return;
    const text = importText.trim();
    if (!text) {
      toast.warning("请粘贴内容或先选择文件");
      return;
    }
    setImportBusy(true);
    setImportResult(null);
    try {
      const r = await api.importLibrary({ text, format: importFormat });
      setImportResult(r);
      if (r.added > 0) {
        toast.success(`导入完成：新增 ${r.added} 条，重复 ${r.duplicates} 条，跳过 ${r.skipped} 条`);
        await load();
      } else if (r.duplicates > 0) {
        toast.info(`没有新增：${r.duplicates} 条内容已存在（自动去重）`);
      } else {
        toast.warning(`没有成功导入任何条目${r.errors[0] ? `：${r.errors[0]}` : ""}`);
      }
    } catch (e) {
      toast.error(describeError(e).message);
    } finally {
      setImportBusy(false);
    }
  };

  const onPickFile = async (file: File | null) => {
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) {
      toast.error("文件过大（最多 8MB），请拆分后分批导入");
      return;
    }
    try {
      const text = await file.text();
      setImportText(text);
      const lower = file.name.toLowerCase();
      setImportFormat(lower.endsWith(".json") ? "json" : lower.endsWith(".md") ? "md" : "txt");
      setImportOpen(true);
    } catch {
      toast.error("读取文件失败");
    } finally {
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const seedBuiltin = async (includeCorpus = false) => {
    if (seeding) return;
    setSeeding(true);
    try {
      const r = await api.seedBuiltinLibrary(includeCorpus);
      const label = includeCorpus ? "内置模板与离线语料" : "内置示例提示词";
      toast.success(r.added > 0 ? `已装载 ${r.added} 条${label}（库中共 ${r.total} 条）` : `${label}已全部存在（未重复添加）`);
      await load();
      await loadTags();
    } catch (e) {
      toast.error(describeError(e).message);
    } finally {
      setSeeding(false);
    }
  };

  const clearCrawled = async () => {
    setClearingCrawled(true);
    try {
      const r = await api.clearCrawledLibrary();
      toast.success(r.deleted > 0 ? `已清空 ${r.deleted} 条外部抓取的提示词` : "当前没有外部抓取的提示词");
      setConfirmClearCrawled(false);
      setOffset(0);
      await load();
    } catch (e) {
      toast.error(describeError(e).message);
    } finally {
      setClearingCrawled(false);
    }
  };

  const pageMax = Math.max(0, Math.ceil(total / PAGE_SIZE) - 1);
  const currentPage = Math.floor(offset / PAGE_SIZE);
  const activeFilters =
    (category !== "all" ? 1 : 0) + (source !== "all" ? 1 : 0) + (tag ? 1 : 0) + (favorite ? 1 : 0) + (debouncedQ ? 1 : 0);
  const clearFilters = () => {
    setQ("");
    setCategory("all");
    setSource("all");
    setTag(null);
    setFavorite(false);
    setSort("recent");
  };
  const topTags = useMemo(() => allTags.slice(0, 16).map((t) => t.tag), [allTags]);
  const allPageSelected = items.length > 0 && items.every((it) => selectedIds.has(it.id));
  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const n = new Set(prev);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  };
  const selectAllPage = () => {
    setSelectedIds((prev) => {
      const n = new Set(prev);
      if (allPageSelected) for (const it of items) n.delete(it.id);
      else for (const it of items) n.add(it.id);
      return n;
    });
  };
  const exitSelectMode = () => {
    setSelectMode(false);
    setSelectedIds(new Set());
  };
  const batchFavorite = async (favorite: boolean) => {
    if (selectedIds.size === 0 || batchBusy) return;
    setBatchBusy(true);
    try {
      const r = await api.batchFavoriteLibrary([...selectedIds], favorite);
      toast.success(favorite ? `已收藏 ${r.count} 条` : `已取消收藏 ${r.count} 条`);
      await load();
    } catch (e) {
      toast.error(describeError(e).message);
    } finally {
      setBatchBusy(false);
    }
  };
  const batchDelete = async () => {
    if (selectedIds.size === 0 || batchBusy) return;
    setBatchBusy(true);
    try {
      const r = await api.batchDeleteLibrary([...selectedIds]);
      toast.success(`已删除 ${r.deleted} 条提示词`);
      setConfirmBatchDelete(false);
      setSelectedIds(new Set());
      setOffset(0);
      await load();
      await loadTags();
    } catch (e) {
      toast.error(describeError(e).message);
    } finally {
      setBatchBusy(false);
    }
  };
  const doTagRename = async () => {
    if (tagRenameBusy) return;
    const from = tagRenameFrom.trim();
    const to = tagRenameTo.trim();
    if (!from || !to) {
      toast.warning("请填写原标签与新标签名称");
      return;
    }
    setTagRenameBusy(true);
    try {
      const r = await api.renameLibraryTag(from, to);
      toast.success(r.affected > 0 ? `已将标签 #${from} 重命名为 #${to}（影响 ${r.affected} 条）` : "没有找到使用该标签的提示词");
      await load();
      await loadTags();
      if (tag === from) setTag(to);
    } catch (e) {
      toast.error(describeError(e).message);
    } finally {
      setTagRenameBusy(false);
    }
  };
  const openDuplicates = async () => {
    setDupOpen(true);
    setDupLoading(true);
    try {
      const r = await api.getLibraryDuplicates();
      setDupGroups(r.groups);
    } catch (e) {
      toast.error(describeError(e).message);
    } finally {
      setDupLoading(false);
    }
  };
  const purgeDuplicates = async () => {
    if (dupPurgeBusy) return;
    setDupPurgeBusy(true);
    try {
      const r = await api.purgeLibraryDuplicates();
      toast.success(r.deleted > 0 ? `已清理 ${r.deleted} 条重复提示词（保留每组最早的一条）` : "没有重复内容需要清理");
      setConfirmPurge(false);
      setDupOpen(false);
      await load();
      await loadTags();
    } catch (e) {
      toast.error(describeError(e).message);
    } finally {
      setDupPurgeBusy(false);
    }
  };
  const doFilterDelete = async () => {
    if (filterDeleteBusy) return;
    setFilterDeleteBusy(true);
    try {
      const r = await api.deleteLibraryByFilter({
        source: filterDeleteSource === "all" ? undefined : filterDeleteSource,
        category: filterDeleteCategory === "all" ? undefined : filterDeleteCategory,
      });
      toast.success(`已删除 ${r.deleted} 条符合条件的提示词`);
      setFilterDeleteOpen(false);
      setOffset(0);
      await load();
      await loadTags();
    } catch (e) {
      toast.error(describeError(e).message);
    } finally {
      setFilterDeleteBusy(false);
    }
  };
  const dupTotal = dupGroups.reduce((n, g) => n + g.duplicates.length, 0);

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="sticky top-0 z-20 border-b border-slate-200/80 bg-white/90 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-3 px-4">
          <div className="flex items-center gap-2">
            <AppLogo compact />
            <span className="text-sm font-semibold text-slate-800">提示词库</span>
          </div>
          <div className="flex items-center gap-1.5">
            <Button variant="ghost" size="sm" icon={<IconSparkle size={15} />} onClick={() => navigate("/skills")}>
              Skill 工坊
            </Button>
            <Button variant="ghost" size="sm" icon={<IconArrowLeft size={15} />} onClick={() => navigate("/")}>
              返回首页
            </Button>
            <Button variant="ghost" size="sm" icon={<IconSettings size={15} />} onClick={() => openSettings("models")}>
              模型设置
            </Button>
            <HelpButton />
            <HeaderPrefs />
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 pb-16 pt-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-slate-900">提示词库</h1>
            <p className="mt-0.5 text-sm text-slate-500">
              把生成的、手动保存的、导入的与外部抓取的提示词集中管理在本机，随时搜索、复制复用或打包成 Skill。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button size="sm" icon={<IconDownload size={14} />} onClick={() => void exportAll()} disabled={total === 0}>
              导出 JSON 备份
            </Button>
            <Button
              size="sm"
              icon={<IconUpload size={14} />}
              onClick={() => {
                setImportResult(null);
                setImportOpen(true);
              }}
            >
              导入
            </Button>
            <Button size="sm" variant="primary" icon={<IconSparkle size={14} />} onClick={() => navigate("/skills")}>
              用库里的提示词制作 Skill
            </Button>
          </div>
        </div>

        {/* 统计条 */}
        <div className="mt-4 grid gap-2 sm:grid-cols-4">
          <StatCard label="提示词总数" value={stats ? String(stats.total) : "—"} sub="内置模板、开源语料与个人收藏" />
          <StatCard label="外部抓取" value={stats ? String(stats.bySource?.crawled ?? 0) : "—"} sub="来自内置来源抓取的导航站/仓库" />
          <StatCard
            label="本应用生成 / 手动保存"
            value={stats ? String((stats.bySource?.generated ?? 0) + (stats.bySource?.manual ?? 0)) : "—"}
          />
          <StatCard label="已收藏" value={stats ? String(stats.favorites) : "—"} />
        </div>

        {/* 分类概览：一眼看清 10 大分类的数量，点击即按分类筛选 */}
        {stats && stats.total > 0 && (
          <div className="mt-3 rounded-2xl border border-slate-200 bg-white p-3 shadow-sm sm:p-4">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-700">按分类浏览</span>
              <span className="text-[11px] text-slate-400">{`共 ${cats.length} 个分类 · 点击可筛选`}</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setCategory("all")}
                aria-pressed={category === "all"}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs transition-colors ${
                  category === "all"
                    ? "border-brand-300 bg-brand-50 font-medium text-brand-700"
                    : "border-slate-200 bg-white text-slate-600 hover:border-brand-200 hover:bg-brand-50/60"
                }`}
              >
                全部分类
                <span className="rounded bg-slate-100 px-1 text-[10px] text-slate-500">{stats.total}</span>
              </button>
              {cats.map((c) => {
                const n = stats.byCategory.find((x) => x.category === c.id)?.count ?? 0;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setCategory(c.id)}
                    aria-pressed={category === c.id}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs transition-colors ${
                      category === c.id
                        ? "border-brand-300 bg-brand-50 font-medium text-brand-700"
                        : "border-slate-200 bg-white text-slate-600 hover:border-brand-200 hover:bg-brand-50/60"
                    }`}
                  >
                    {c.label}
                    <span className="rounded bg-slate-100 px-1 text-[10px] text-slate-500">{n}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* 搜索与筛选 */}
        <div className="mt-4 rounded-2xl border border-slate-200 bg-white p-3 shadow-sm sm:p-4">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[200px] flex-1">
              <IconSearch size={15} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                className={`${inputCls} !pl-8 text-sm`}
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder={t("library.searchPlaceholder", "搜索标题、摘要、正文或标签…")}
                aria-label="搜索提示词库"
              />
            </div>
            <select
              className={`${inputCls} !w-auto text-sm`}
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              aria-label="按分类筛选"
            >
              <option value="all">全部分类</option>
              {cats.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
            <select
              className={`${inputCls} !w-auto text-sm`}
              value={source}
              onChange={(e) => setSource(e.target.value)}
              aria-label="按来源筛选"
            >
              <option value="all">全部来源</option>
              {SOURCE_KEYS.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
            <select
              className={`${inputCls} !w-auto text-sm`}
              value={sort}
              onChange={(e) => setSort(e.target.value as any)}
              aria-label="排序方式"
            >
              <option value="recent">最近更新</option>
              <option value="quality">质量分最高</option>
              <option value="used">最常使用</option>
              <option value="title">按标题</option>
            </select>
            <button
              type="button"
              onClick={() => setFavorite((v) => !v)}
              className={`inline-flex h-9 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition-colors ${favorite ? "border-amber-300 bg-amber-50 text-amber-700" : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50"}`}
              aria-pressed={favorite}
            >
              <IconStar size={13} filled={favorite} /> 仅看收藏
            </button>
            {activeFilters > 0 && (
              <button
                type="button"
                className="inline-flex h-9 items-center gap-1 rounded-lg px-2 text-xs text-brand-700 hover:bg-brand-50"
                onClick={clearFilters}
              >
                <IconX size={12} /> 清除筛选（{activeFilters}）
              </button>
            )}
          </div>
          {topTags.length > 0 && (
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-slate-400">标签：</span>
              {topTags.map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTag((cur) => (cur === t ? null : t))}
                  className={`rounded-full px-2 py-0.5 text-[11px] transition-colors ${tag === t ? "bg-brand-600 text-white" : "bg-slate-100 text-slate-600 hover:bg-brand-50 hover:text-brand-700"}`}
                >
                  #{t}
                </button>
              ))}
              {tag && <span className="text-[11px] text-brand-700">当前按 #{tag} 过滤</span>}
              <button
                type="button"
                className="ml-1 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] text-slate-500 hover:bg-slate-100 hover:text-slate-700"
                onClick={() => {
                  setTagRenameFrom(tag ?? topTags[0] ?? "");
                  setTagRenameTo("");
                  setTagManageOpen(true);
                }}
              >
                管理标签
              </button>
              {debouncedQ && (
                <span className="ml-1 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">
                  {searchEngine === "fts" ? "全文索引检索" : "关键词检索"}
                </span>
              )}
            </div>
          )}
        </div>

        {error && (
          <Banner
            tone="error"
            className="mt-3"
            action={
              <Button size="sm" onClick={() => void load()}>
                重试
              </Button>
            }
          >
            {error}
          </Banner>
        )}

        {/* 列表 */}
        <div className="mt-4">
          {loading && items.length === 0 ? (
            <div className="flex items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-white py-14 text-sm text-slate-500">
              <Spinner size={17} className="text-brand-600" /> 正在加载提示词库…
            </div>
          ) : items.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white px-4 py-12 text-center">
              <div className="mx-auto mb-2 flex h-11 w-11 items-center justify-center rounded-full bg-slate-100 text-slate-400">
                <IconCopy size={20} />
              </div>
              <div className="text-sm font-medium text-slate-700">{activeFilters > 0 ? "没有匹配的提示词" : "提示词库还是空的"}</div>
              <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-slate-500">
                {activeFilters > 0
                  ? "试试调整关键词或清除筛选条件。"
                  : "你可以：① 在生成结果页点「保存到提示词库」；② 点下方「装载内置示例」立即体验；③ 在 Skill 工坊里抓取外部导航站的提示词；④ 导入已有 JSON/Markdown。"}
              </p>
              {activeFilters === 0 && (
                <div className="mt-4 flex flex-wrap justify-center gap-2">
                  <Button variant="primary" loading={seeding} onClick={() => void seedBuiltin(true)}>
                    一键装载内置模板与语料
                  </Button>
                  <Button loading={seeding} onClick={() => void seedBuiltin(false)}>
                    装载内置示例（10 条）
                  </Button>
                  <Button onClick={() => navigate("/skills")}>去 Skill 工坊抓取提示词</Button>
                  <Button
                    onClick={() => {
                      setImportResult(null);
                      setImportOpen(true);
                    }}
                  >
                    导入文件
                  </Button>
                </div>
              )}
            </div>
          ) : (
            <>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                <span>{`共 ${total} 条${activeFilters > 0 ? "（已筛选）" : ""} · 第 ${currentPage + 1}/${pageMax + 1} 页`}</span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {loading && (
                    <span className="inline-flex items-center gap-1 text-slate-400">
                      <Spinner size={12} /> 刷新中…
                    </span>
                  )}
                  {selectMode ? (
                    <>
                      <button
                        type="button"
                        className="rounded-md border border-slate-200 px-2 py-0.5 text-[11px] text-slate-700 hover:bg-slate-50"
                        onClick={selectAllPage}
                      >
                        {allPageSelected ? "取消本页全选" : `全选本页（${items.length}）`}
                      </button>
                      <span className="text-[11px] text-brand-700">{`已选 ${selectedIds.size} 条`}</span>
                      <button
                        type="button"
                        className="rounded-md border border-slate-200 px-2 py-0.5 text-[11px] text-slate-700 hover:bg-slate-50"
                        onClick={exitSelectMode}
                      >
                        退出批量
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="rounded-md border border-slate-200 px-2 py-0.5 text-[11px] text-slate-700 hover:bg-slate-50"
                      onClick={() => setSelectMode(true)}
                      disabled={items.length === 0}
                    >
                      批量选择
                    </button>
                  )}
                </div>
              </div>
              {selectMode && selectedIds.size > 0 && (
                <div className="mb-2 flex flex-wrap items-center gap-1.5 rounded-lg border border-brand-200 bg-brand-50/60 px-2.5 py-1.5 text-xs">
                  <span className="font-medium text-brand-800">{`对已选的 ${selectedIds.size} 条：`}</span>
                  <Button size="sm" variant="ghost" loading={batchBusy} onClick={() => void batchFavorite(true)}>
                    收藏
                  </Button>
                  <Button size="sm" variant="ghost" loading={batchBusy} onClick={() => void batchFavorite(false)}>
                    取消收藏
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="!text-red-600 hover:!bg-red-50"
                    icon={<IconTrash size={12} />}
                    disabled={batchBusy}
                    onClick={() => setConfirmBatchDelete(true)}
                  >
                    批量删除
                  </Button>
                </div>
              )}
              <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                {items.map((it) => (
                  <ItemCard
                    key={it.id}
                    item={it}
                    catLabel={catLabel(it.category)}
                    sourceLabel={sourceLabel(it.source)}
                    sourceCls={sourceCls(it.source)}
                    onOpen={() => void openDetail(it.id)}
                    onToggleFavorite={() => void toggleFavorite(it)}
                    selectMode={selectMode}
                    selected={selectedIds.has(it.id)}
                    onToggleSelect={() => toggleSelect(it.id)}
                  />
                ))}
              </div>
              {pageMax > 0 && (
                <div className="mt-4 flex items-center justify-center gap-2">
                  <Button size="sm" disabled={offset === 0 || loading} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>
                    上一页
                  </Button>
                  <span className="text-xs text-slate-500">{`第 ${currentPage + 1} / ${pageMax + 1} 页`}</span>
                  <Button size="sm" disabled={offset + PAGE_SIZE >= total || loading} onClick={() => setOffset(offset + PAGE_SIZE)}>
                    下一页
                  </Button>
                </div>
              )}
            </>
          )}
        </div>

        {/* 底部管理区 */}
        <div className="mt-6 flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white p-3 text-xs text-slate-500">
          <span className="font-medium text-slate-700">批量/维护：</span>
          <Button size="sm" variant="ghost" loading={seeding} onClick={() => void seedBuiltin(true)}>
            装载内置模板与语料
          </Button>
          <Button size="sm" variant="ghost" loading={seeding} onClick={() => void seedBuiltin(false)}>
            装载内置示例
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void openDuplicates()} disabled={total === 0}>
            检查重复内容
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setFilterDeleteSource("crawled");
              setFilterDeleteCategory("all");
              setFilterDeleteOpen(true);
            }}
            disabled={total === 0}
          >
            按条件删除…
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setConfirmClearCrawled(true)} disabled={(stats?.bySource?.crawled ?? 0) === 0}>
            {`清空外部抓取（${stats?.bySource?.crawled ?? 0}）`}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon={<IconRefresh size={13} />}
            onClick={() => {
              void load();
              void loadTags();
            }}
          >
            刷新
          </Button>
          <span className="ml-auto text-slate-400">提示词库保存在本机 SQLite 数据库，随数据目录一起备份；同内容自动去重。</span>
        </div>
      </main>

      {/* 详情/编辑弹窗 */}
      <Modal
        open={!!viewing || viewLoading}
        onClose={() => {
          if (editBusy) return;
          setViewing(null);
          setEditing(false);
        }}
        title={
          <span className="flex items-center gap-2">
            {editing ? (
              <>
                <IconEdit size={16} /> 编辑提示词
              </>
            ) : (
              <>
                <IconCopy size={16} /> 提示词详情
              </>
            )}
            {viewing && (
              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-normal text-slate-500">
                {catLabel(viewing.category)}
              </span>
            )}
          </span>
        }
        size="lg"
        footer={
          editing ? (
            <>
              <Button onClick={() => setEditing(false)} disabled={editBusy}>
                取消编辑
              </Button>
              <Button variant="primary" loading={editBusy} onClick={() => void saveEdit()}>
                保存修改
              </Button>
            </>
          ) : viewing ? (
            <>
              <Button variant="ghost" onClick={() => setViewing(null)}>
                关闭
              </Button>
              <Button variant="ghost" icon={<IconTrash size={14} />} onClick={() => setConfirmDelete(viewing)}>
                删除
              </Button>
              <Button onClick={() => void exportOne(viewing)} icon={<IconDownload size={14} />}>
                导出 .md/.json
              </Button>
              <Button onClick={startEdit} icon={<IconEdit size={14} />}>
                编辑
              </Button>
              <Button variant="primary" icon={<IconCopy size={14} />} onClick={() => void copyItem(viewing)}>
                复制提示词
              </Button>
            </>
          ) : null
        }
      >
        {viewLoading && !viewing ? (
          <div className="flex items-center justify-center gap-2 py-10 text-sm text-slate-500">
            <Spinner size={16} className="text-brand-600" /> 加载中…
          </div>
        ) : viewing && editing ? (
          <div className="space-y-3">
            <Field label="标题" required htmlFor="lib-edit-title">
              <input
                id="lib-edit-title"
                className={inputCls}
                value={editTitle}
                maxLength={120}
                onChange={(e) => setEditTitle(e.target.value)}
              />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="分类">
                <select className={inputCls} value={editCategory} onChange={(e) => setEditCategory(e.target.value)}>
                  {cats.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="标签（逗号分隔，最多 8 个）">
                <input className={inputCls} value={editTags} onChange={(e) => setEditTags(e.target.value)} placeholder="如：周报, 职场" />
              </Field>
            </div>
            <Field label="提示词正文" required hint="改动正文后会自动更新内容去重指纹">
              <textarea
                className={`${inputCls} min-h-[260px] resize-y font-mono text-[13px] leading-relaxed`}
                value={editContent}
                onChange={(e) => setEditContent(e.target.value)}
              />
            </Field>
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>Ctrl/Cmd + Enter 保存</span>
              <span>{editContent.length} / 50000 字</span>
            </div>
            {editError && <Banner tone="error">{editError}</Banner>}
          </div>
        ) : viewing ? (
          <div className="space-y-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-base font-semibold text-slate-900" data-no-i18n>
                  {viewing.title}
                </h3>
                <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${sourceCls(viewing.source)}`}>
                  {sourceLabel(viewing.source)}
                </span>
                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600">
                  {`质量分 ${Math.round(viewing.qualityScore)}`}
                </span>
                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600">
                  {viewing.lang === "en" ? "English" : "中文"}
                </span>
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500">
                <span>{`分类：${catLabel(viewing.category)}`}</span>
                {viewing.tags.length > 0 && (
                  <span>
                    标签：<span data-no-i18n>{viewing.tags.map((t) => `#${t}`).join(" ")}</span>
                  </span>
                )}
                <span>{`使用 ${viewing.usedCount} 次 · 更新于 ${relativeTime(viewing.updatedAt)}`}</span>
                {viewing.sourceUrl && (
                  <a
                    className="text-brand-700 underline underline-offset-2"
                    href={/^https?:\/\//i.test(viewing.sourceUrl) ? viewing.sourceUrl : "#"}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={viewing.sourceUrl}
                  >
                    来源链接
                  </a>
                )}
                {viewing.sourceSite && (
                  <span>
                    来源：<span data-no-i18n>{viewing.sourceSite}</span>
                  </span>
                )}
              </div>
              {viewing.summary && (
                <p className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-xs leading-relaxed text-slate-600" data-no-i18n>
                  {viewing.summary}
                </p>
              )}
            </div>
            <div className="rounded-xl border border-slate-200 bg-white">
              <div className="flex items-center justify-between border-b border-slate-100 px-3 py-2">
                <span className="text-xs font-medium text-slate-500">完整正文</span>
                <CopyButton text={viewing.contentMd} label="复制正文" />
              </div>
              <pre
                className="max-h-[46vh] overflow-auto whitespace-pre-wrap break-words p-3 font-sans text-sm leading-relaxed text-slate-800"
                data-no-i18n
              >
                {viewing.contentMd}
              </pre>
            </div>
            <button
              type="button"
              className="inline-flex items-center gap-1 text-xs text-amber-600 hover:text-amber-800"
              onClick={() => void toggleFavorite(viewing)}
            >
              <IconStar size={13} filled={viewing.isFavorite} /> {viewing.isFavorite ? "已收藏（点击取消）" : "收藏这条提示词"}
            </button>
          </div>
        ) : null}
      </Modal>

      <ConfirmDialog
        open={!!confirmDelete}
        title="删除提示词"
        message={
          <div>
            删除后无法恢复；如果它已被打包进某个 Skill，该 Skill 仍保留已生成的文件，但将无法再基于此条重建。
            <div className="mt-2 rounded-lg bg-slate-50 px-2.5 py-2 text-xs text-slate-600">「{confirmDelete?.title}」</div>
          </div>
        }
        confirmText={deleteBusy ? "删除中…" : "确认删除"}
        danger
        onCancel={() => setConfirmDelete(null)}
        onConfirm={() => void doDelete()}
      />

      <ConfirmDialog
        open={confirmClearCrawled}
        title="清空外部抓取的提示词"
        message={`将删除所有来源为「外部抓取」的提示词（当前 ${stats?.bySource?.crawled ?? 0} 条），不会影响本应用生成、手动保存或导入的提示词。删除后可通过 Skill 工坊重新抓取。是否继续？`}
        confirmText={clearingCrawled ? "清理中…" : "确认清空"}
        danger
        onCancel={() => setConfirmClearCrawled(false)}
        onConfirm={() => void clearCrawled()}
      />

      {/* 导入弹窗 */}
      <Modal
        open={importOpen}
        onClose={() => {
          if (!importBusy) setImportOpen(false);
        }}
        title={
          <span className="flex items-center gap-1.5">
            <IconUpload size={16} /> 导入提示词
          </span>
        }
        size="lg"
        footer={
          <>
            <Button onClick={() => setImportOpen(false)} disabled={importBusy}>
              关闭
            </Button>
            <Button variant="primary" loading={importBusy} onClick={() => void runImport()}>
              开始导入
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <p className="text-xs leading-relaxed text-slate-500">
            支持四种方式：① 选择 JSON 备份文件（本应用导出的格式或数组）；② 粘贴 JSON（{"{ items: [...] }"} 或{" "}
            <code className="rounded bg-slate-100 px-1">[{"{title, contentMd}"}]</code>）；③ Markdown（多个{" "}
            <code className="rounded bg-slate-100 px-1">## 标题</code> 分节或 <code className="rounded bg-slate-100 px-1">---</code>{" "}
            分隔）；④ 纯文本单条。自动按「标题 + 正文」去重。
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileRef}
              type="file"
              accept=".json,.md,.markdown,.txt,application/json,text/markdown,text/plain"
              className="hidden"
              onChange={(e) => void onPickFile(e.target.files?.[0] ?? null)}
            />
            <Button size="sm" icon={<IconUpload size={14} />} onClick={() => fileRef.current?.click()} disabled={importBusy}>
              选择文件（JSON / MD / TXT）
            </Button>
            <select
              className={`${inputCls} !h-8 !w-auto !py-1 text-xs`}
              value={importFormat}
              onChange={(e) => setImportFormat(e.target.value as any)}
              aria-label="内容格式"
            >
              <option value="json">JSON 格式</option>
              <option value="md">Markdown 分节</option>
              <option value="txt">纯文本（单条）</option>
            </select>
          </div>
          <textarea
            className={`${inputCls} min-h-[180px] resize-y font-mono text-xs leading-relaxed`}
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            placeholder='例如 JSON：[{"title":"周报助手","contentMd":"你是职场写作教练，请……","category":"writing","tags":["周报"]}]'
            aria-label="待导入内容"
          />
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span>最多单次 1000 条；单条正文 10–50000 字；超大文件请拆分导入</span>
            <span>{`${importText.length.toLocaleString()} 字符`}</span>
          </div>
          {importResult && (
            <Banner tone={importResult.added > 0 ? "success" : importResult.errors.length > 0 ? "warning" : "info"}>
              {`导入结果：新增 ${importResult.added} 条 · 重复 ${importResult.duplicates} 条 · 跳过 ${importResult.skipped} 条`}
              {importResult.errors.length > 0 && (
                <div className="mt-1 text-xs" data-no-i18n>{`问题示例：${importResult.errors.slice(0, 3).join("；")}`}</div>
              )}
            </Banner>
          )}
        </div>
      </Modal>

      {/* 批量删除确认 */}
      <ConfirmDialog
        open={confirmBatchDelete}
        title="批量删除提示词"
        message={
          <div>
            将删除已选中的 <b>{selectedIds.size}</b> 条提示词，删除后无法恢复。若它们已被打包进某个 Skill，Skill
            的已生成文件不受影响但无法再基于这些条目重建。是否继续？
          </div>
        }
        confirmText={batchBusy ? "删除中…" : `确认删除 ${selectedIds.size} 条`}
        danger
        onCancel={() => setConfirmBatchDelete(false)}
        onConfirm={() => void batchDelete()}
      />

      {/* 标签管理弹窗 */}
      <Modal
        open={tagManageOpen}
        onClose={() => {
          if (!tagRenameBusy) setTagManageOpen(false);
        }}
        title="管理标签（重命名 / 筛选）"
        size="md"
        footer={
          <Button onClick={() => setTagManageOpen(false)} disabled={tagRenameBusy}>
            关闭
          </Button>
        }
      >
        <div className="space-y-3">
          <p className="text-xs text-slate-500">重命名会把提示词库中所有使用该标签的条目一起更新（新标签最多 20 字）。</p>
          <div className="grid gap-2 sm:grid-cols-2">
            <Field label="原标签" required>
              <select className={inputCls} value={tagRenameFrom} onChange={(e) => setTagRenameFrom(e.target.value)} aria-label="原标签">
                <option value="">请选择…</option>
                {allTags.map((t) => (
                  <option key={t.tag} value={t.tag}>
                    #{t.tag}（{t.count}）
                  </option>
                ))}
              </select>
            </Field>
            <Field label="新标签" required>
              <input
                className={inputCls}
                value={tagRenameTo}
                maxLength={20}
                onChange={(e) => setTagRenameTo(e.target.value)}
                placeholder="如：周报"
                aria-label="新标签"
              />
            </Field>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="primary"
              size="sm"
              loading={tagRenameBusy}
              onClick={() => void doTagRename()}
              disabled={!tagRenameFrom || !tagRenameTo.trim()}
            >
              重命名标签
            </Button>
            <span className="text-[11px] text-slate-400">{`共 ${allTags.length} 个标签`}</span>
          </div>
          <div className="max-h-40 overflow-y-auto rounded-lg border border-slate-200 p-2">
            <div className="flex flex-wrap gap-1.5">
              {allTags.map((t) => (
                <button
                  key={t.tag}
                  type="button"
                  onClick={() => setTagRenameFrom(t.tag)}
                  className={`rounded-full px-2 py-0.5 text-[11px] ${tagRenameFrom === t.tag ? "bg-brand-600 text-white" : "bg-slate-100 text-slate-600 hover:bg-brand-50"}`}
                >
                  #{t.tag} · {t.count}
                </button>
              ))}
            </div>
          </div>
        </div>
      </Modal>

      {/* 重复内容检查弹窗 */}
      <Modal
        open={dupOpen}
        onClose={() => {
          if (!dupPurgeBusy) {
            setConfirmPurge(false);
            setDupOpen(false);
          }
        }}
        title="检查重复内容"
        size="lg"
        footer={
          <>
            <Button onClick={() => setDupOpen(false)} disabled={dupPurgeBusy}>
              关闭
            </Button>
            <Button variant="danger" disabled={dupLoading || dupTotal === 0 || dupPurgeBusy} onClick={() => setConfirmPurge(true)}>
              {`清理 ${dupTotal} 条重复（保留最早一条）`}
            </Button>
          </>
        }
      >
        {dupLoading ? (
          <div className="flex items-center gap-2 py-8 text-sm text-slate-500">
            <Spinner size={15} className="text-brand-600" /> 正在检查…
          </div>
        ) : dupGroups.length === 0 ? (
          <Banner tone="success">没有发现正文内容完全相同的重复提示词（按「去空白与标点后的小写正文」比较）。</Banner>
        ) : (
          <div className="space-y-2">
            <p className="text-xs text-slate-500">
              {`${dupGroups.length} 组重复，共 ${dupTotal} 条可清理；每组保留创建时间最早的一条，其余删除。`}
            </p>
            {dupGroups.slice(0, 30).map((g) => (
              <div key={g.keptId} className="rounded-lg border border-slate-200 p-2 text-xs">
                <div className="font-medium text-slate-700">
                  保留：<span data-no-i18n>{g.keptTitle}</span>
                </div>
                <ul className="mt-1 space-y-0.5 text-[11px] text-slate-500">
                  {g.duplicates.slice(0, 8).map((d) => (
                    <li key={d.id} className="truncate">
                      • <span data-no-i18n>{d.title}</span>
                      {`（${d.source} · ${relativeTime(d.createdAt)}）`}
                    </li>
                  ))}
                  {g.duplicates.length > 8 && <li>{`… 另有 ${g.duplicates.length - 8} 条`}</li>}
                </ul>
              </div>
            ))}
            {dupGroups.length > 30 && <div className="text-[11px] text-slate-400">{`仅展示前 30 组，实际共 ${dupGroups.length} 组。`}</div>}
          </div>
        )}
        <ConfirmDialog
          open={confirmPurge}
          title="清理重复内容"
          message={`将删除 ${dupTotal} 条重复条目（每组保留最早一条），删除后无法恢复。是否继续？`}
          confirmText={dupPurgeBusy ? "清理中…" : "确认清理"}
          danger
          onCancel={() => setConfirmPurge(false)}
          onConfirm={() => void purgeDuplicates()}
        />
      </Modal>

      {/* 按条件删除弹窗 */}
      <Modal
        open={filterDeleteOpen}
        onClose={() => {
          if (!filterDeleteBusy) setFilterDeleteOpen(false);
        }}
        title="按条件删除提示词"
        size="md"
        footer={
          <>
            <Button onClick={() => setFilterDeleteOpen(false)} disabled={filterDeleteBusy}>
              取消
            </Button>
            <Button variant="danger" loading={filterDeleteBusy} onClick={() => void doFilterDelete()}>
              确认删除
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <p className="text-xs text-slate-500">按「来源 + 分类」筛选并删除，一次最多 5000 条；适合在大量抓取后快速清理某一类内容。</p>
          <div className="grid gap-2 sm:grid-cols-2">
            <Field label="来源" required>
              <select
                className={inputCls}
                value={filterDeleteSource}
                onChange={(e) => setFilterDeleteSource(e.target.value)}
                aria-label="按来源删除"
              >
                <option value="all">全部来源（需同时指定分类）</option>
                {SOURCE_KEYS.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="分类">
              <select
                className={inputCls}
                value={filterDeleteCategory}
                onChange={(e) => setFilterDeleteCategory(e.target.value)}
                aria-label="按分类删除"
              >
                <option value="all">全部分类</option>
                {cats.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <Banner tone="warning">删除前请确认筛选条件，删除后无法恢复；Skill 包已生成的文件不会受影响。</Banner>
        </div>
      </Modal>
    </div>
  );
}

function StatCard({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3">
      <div className="text-xs text-slate-500">{label}</div>
      <div className="mt-0.5 text-xl font-semibold text-slate-900">{value}</div>
      {sub && <div className="mt-0.5 text-[11px] text-slate-400">{sub}</div>}
    </div>
  );
}

function ItemCard({
  item,
  catLabel,
  sourceLabel,
  sourceCls,
  onOpen,
  onToggleFavorite,
  selectMode,
  selected,
  onToggleSelect,
}: {
  item: Item;
  catLabel: string;
  sourceLabel: string;
  sourceCls: string;
  onOpen: () => void;
  onToggleFavorite: () => void;
  selectMode: boolean;
  selected: boolean;
  onToggleSelect: () => void;
}) {
  return (
    <div
      className={`group flex flex-col rounded-xl border p-3 transition-colors hover:border-brand-200 hover:shadow-sm ${selected ? "border-brand-400 bg-brand-50/40" : "border-slate-200 bg-white"}`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-start gap-2">
          {selectMode && (
            <input
              type="checkbox"
              className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300 text-brand-600"
              checked={selected}
              onChange={onToggleSelect}
              aria-label={`选择 ${item.title}`}
            />
          )}
          <button type="button" className="min-w-0 text-left" onClick={onOpen}>
            <div className="line-clamp-1 text-sm font-semibold text-slate-900 group-hover:text-brand-700" title={item.title} data-no-i18n>
              {item.title}
            </div>
          </button>
        </div>
        <button
          type="button"
          className={`shrink-0 rounded p-1 ${item.isFavorite ? "text-amber-500" : "text-slate-300 hover:text-amber-400"}`}
          onClick={onToggleFavorite}
          aria-label={item.isFavorite ? "取消收藏" : "收藏"}
          title={item.isFavorite ? "取消收藏" : "收藏"}
        >
          <IconStar size={14} filled={item.isFavorite} />
        </button>
      </div>
      <p className="mt-1.5 line-clamp-2 min-h-[2.4em] break-words text-xs leading-relaxed text-slate-500">
        <span data-no-i18n>{item.summary || "（无摘要）"}</span>
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-1">
        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600">{catLabel}</span>
        <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${sourceCls}`}>{sourceLabel}</span>
        <span className="rounded bg-slate-50 px-1.5 py-0.5 text-[10px] text-slate-400">{`质 ${Math.round(item.qualityScore)}`}</span>
        {item.tags.slice(0, 2).map((t) => (
          <span key={t} className="rounded bg-brand-50 px-1.5 py-0.5 text-[10px] text-brand-700" data-no-i18n>
            #{t}
          </span>
        ))}
        {item.tags.length > 2 && <span className="text-[10px] text-slate-400">+{item.tags.length - 2}</span>}
      </div>
      <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-slate-100 pt-2">
        <span className="min-w-0 truncate text-[11px] text-slate-400" title={item.sourceSite ?? ""}>
          <span data-no-i18n>{item.sourceSite ?? "—"}</span>
          {` · ${item.charCount} 字 · ${absoluteTime(item.updatedAt).slice(5, 10)}`}
        </span>
        <button
          type="button"
          className="shrink-0 rounded-md border border-slate-200 px-2 py-0.5 text-[11px] text-slate-700 hover:border-brand-300 hover:bg-brand-50 hover:text-brand-700"
          onClick={onOpen}
        >
          查看
        </button>
      </div>
    </div>
  );
}
