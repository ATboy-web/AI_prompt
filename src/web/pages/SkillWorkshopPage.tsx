/** Skill 工坊：管理外部提示词源 → 抓取（SSE 进度）→ 筛选库内提示词 → 命名/描述/分类/标签 → 打包为 Skill（SKILL.md + prompts/ + manifest.json + ZIP） */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AppLogo, HeaderPrefs } from "../App";
import { HelpButton } from "../components/help/HelpCenter";
import { Banner, Button, ConfirmDialog, CopyButton, Field, Modal, Spinner, inputCls } from "../components/common";
import {
  IconArrowLeft,
  IconDownload,
  IconEdit,
  IconExternal,
  IconGlobe,
  IconPlus,
  IconRefresh,
  IconSettings,
  IconSparkle,
  IconStop,
  IconTrash,
} from "../components/Icons";
import { api, describeError, openSse } from "../lib/api";
import { toast, useUiStore } from "../lib/uiStore";
import { absoluteTime, relativeTime } from "../lib/utils";
import type { CrawlRun, CrawlSource, SkillPackage } from "../../shared/library";

type LibItem = {
  id: string;
  title: string;
  category: string;
  tags: string[];
  summary: string;
  qualityScore: number;
  source: string;
  sourceSite: string | null;
};

const CATS: Record<string, string> = {
  writing: "写作文案",
  coding: "编程开发",
  analysis: "分析研究",
  design: "设计创意",
  translation: "翻译润色",
  learning: "学习教学",
  business: "商业办公",
  roleplay: "角色扮演",
  productivity: "效率工具",
  general: "通用",
};
const SRC: Record<string, string> = {
  generated: "本应用生成",
  manual: "手动保存",
  imported: "导入",
  crawled: "外部抓取",
  builtin: "内置示例",
};
const SRC_CLS: Record<string, string> = {
  generated: "bg-emerald-50 text-emerald-700",
  manual: "bg-slate-100 text-slate-600",
  imported: "bg-sky-50 text-sky-700",
  crawled: "bg-violet-50 text-violet-700",
  builtin: "bg-amber-50 text-amber-800",
};
const KIND_LABEL: Record<string, string> = {
  builtin: "内置语料",
  sitemap: "站点地图（逐页抓取）",
  github_raw: "原始数据文件（JSON/CSV/MD）",
  page: "网页 / 列表页",
};

interface LiveProgress {
  running: boolean;
  runId: string | null;
  currentSource: string;
  sourceId: string | null;
  pages: number;
  found: number;
  added: number;
  duplicates: number;
  skipped: number;
  failures: number;
  log: string[];
}

const EMPTY_PROGRESS: LiveProgress = {
  running: false,
  runId: null,
  currentSource: "",
  sourceId: null,
  pages: 0,
  found: 0,
  added: 0,
  duplicates: 0,
  skipped: 0,
  failures: 0,
  log: [],
};

export function SkillWorkshopPage() {
  const navigate = useNavigate();
  const openSettings = useUiStore((s) => s.openSettings);
  const [tab, setTab] = useState<"sources" | "build" | "skills">("sources");

  // ---------- 来源 ----------
  const [sources, setSources] = useState<CrawlSource[]>([]);
  const [runs, setRuns] = useState<CrawlRun[]>([]);
  const [sourcesLoading, setSourcesLoading] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [progress, setProgress] = useState<LiveProgress>(EMPTY_PROGRESS);
  const [logs, setLogs] = useState<string[]>([]);
  const [sourceForm, setSourceForm] = useState<null | {
    id: string | null;
    name: string;
    url: string;
    category: string;
    kind: "page" | "github_raw" | "sitemap" | "builtin";
    maxItems: number;
    delayMs: number;
    timeoutMs: number;
    concurrency: number;
    robotsMode: "respect" | "ignore";
    incremental: boolean;
    note: string;
    linkPattern: string;
    builtin: boolean;
  }>(null);
  const [sourceSaving, setSourceSaving] = useState(false);
  const [confirmDeleteSource, setConfirmDeleteSource] = useState<CrawlSource | null>(null);
  const [maxPageInput, setMaxPageInput] = useState("");

  // ---------- 构建 Skill ----------
  const [libStats, setLibStats] = useState<{ total: number; bySource: Record<string, number> } | null>(null);
  const [buildCategory, setBuildCategory] = useState("all");
  const [buildSource, setBuildSource] = useState<string[]>(["crawled", "builtin", "generated", "manual", "imported"]);
  const [buildKeyword, setBuildKeyword] = useState("");
  const [buildFavorite, setBuildFavorite] = useState(false);
  const [buildLimit, setBuildLimit] = useState(60);
  const [buildSort, setBuildSort] = useState<"recent" | "quality" | "random">("quality");
  const [previewItems, setPreviewItems] = useState<LibItem[]>([]);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [skillName, setSkillName] = useState("");
  const [skillDesc, setSkillDesc] = useState("");
  const [skillVersion, setSkillVersion] = useState("1.0.0");
  const [skillCategory, setSkillCategory] = useState("writing");
  const [skillTags, setSkillTags] = useState("");
  const [creatingSkill, setCreatingSkill] = useState(false);
  const [createdSkill, setCreatedSkill] = useState<(SkillPackage & { files?: Array<{ path: string; size: number }> }) | null>(null);

  // ---------- 已生成 Skill ----------
  const [skills, setSkills] = useState<Array<SkillPackage & { files?: Array<{ path: string; size: number }>; hasFiles?: boolean }>>([]);
  const [skillsLoading, setSkillsLoading] = useState(false);
  const [viewingFile, setViewingFile] = useState<{ skillId: string; skillName: string; path: string; content: string } | null>(null);
  const [fileLoading, setFileLoading] = useState(false);
  const [confirmDeleteSkill, setConfirmDeleteSkill] = useState<SkillPackage | null>(null);
  const [deleteSkillBusy, setDeleteSkillBusy] = useState(false);

  const reloadSources = useCallback(async () => {
    setSourcesLoading(true);
    try {
      const r = await api.listCrawlSources();
      setSources(r.sources);
      // 默认选中有启用的来源
      setSelected((prev) => {
        if (prev.size > 0) return prev;
        return new Set(r.sources.filter((s) => s.enabled).map((s) => s.id));
      });
    } catch (e) {
      toast.error(describeError(e).message);
    } finally {
      setSourcesLoading(false);
    }
  }, []);

  const reloadRuns = useCallback(async () => {
    try {
      const r = await api.listCrawlRuns(10);
      setRuns(r.runs);
    } catch {
      /* ignore */
    }
  }, []);

  const reloadLibStats = useCallback(async () => {
    try {
      const r = await api.listLibrary({ limit: 1 });
      setLibStats({ total: r.stats.total, bySource: r.stats.bySource });
    } catch {
      /* ignore */
    }
  }, []);

  const reloadSkills = useCallback(async () => {
    setSkillsLoading(true);
    try {
      const r = await api.listSkills();
      setSkills(r.skills);
    } catch (e) {
      toast.error(describeError(e).message);
    } finally {
      setSkillsLoading(false);
    }
  }, []);

  useEffect(() => {
    void reloadSources();
    void reloadRuns();
    void reloadLibStats();
    void reloadSkills();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---------- 抓取 ----------
  const sseRef = useRef<{ abort: () => void } | null>(null);
  const runCrawl = (opts: { force?: boolean } = {}) => {
    if (progress.running) return;
    const ids = [...selected];
    if (ids.length === 0) {
      toast.warning("请先勾选要抓取的来源");
      return;
    }
    const maxPages = maxPageInput.trim() ? Number(maxPageInput) : undefined;
    if (maxPages !== undefined && (!Number.isFinite(maxPages) || maxPages < 1 || maxPages > 400)) {
      toast.error("最大页数需为 1–400");
      return;
    }
    const live: LiveProgress = { ...EMPTY_PROGRESS, running: true, log: [] };
    setLogs([]);
    setProgress({ ...live });
    const pushLog = (line: string) => {
      live.log = [...live.log, line].slice(-60);
      setLogs(live.log);
    };
    const conn = openSse(
      "/api/crawl/run",
      { sourceIds: ids, onlyEnabled: true, ...(maxPages ? { maxPages } : {}), ...(opts.force ? { force: true } : {}) },
      (event, data) => {
        if (event === "source_start") {
          live.currentSource = String(data?.sourceName ?? "");
          live.sourceId = data?.sourceId ?? null;
          setProgress({ ...live });
          pushLog(`▶ 开始：${live.currentSource}`);
        } else if (event === "robots") {
          pushLog(`⚠ ${String(data?.message ?? "robots.txt 限制")}`);
        } else if (event === "page") {
          live.pages += 1;
          setProgress({ ...live });
          pushLog(`  ↳ ${String(data?.message ?? data?.url ?? "抓取页面")}`);
        } else if (event === "source_done") {
          live.added += Number(data?.added ?? 0);
          live.found += Number(data?.found ?? 0);
          live.duplicates = Number(data?.duplicates ?? 0) + live.duplicates;
          live.skipped = Number(data?.skipped ?? 0) + live.skipped;
          if (String(data?.message ?? "").includes("失败")) live.failures += 1;
          setProgress({ ...live });
          pushLog(`✓ ${String(data?.message ?? "完成")}`);
        } else if (event === "done") {
          live.running = false;
          live.currentSource = "";
          setProgress({ ...live });
          const run = data?.run as CrawlRun | undefined;
          const skippedNote = run && (run.urlSkippedCount ?? 0) > 0 ? `，增量跳过 ${run.urlSkippedCount} 页` : "";
          pushLog(
            run
              ? `完成：新增 ${run.addedCount} 条，重复 ${run.duplicateCount} 条，跳过 ${run.skippedCount} 条${skippedNote}，失败页 ${run.pagesFailed}，用时 ${(new Date(run.finishedAt ?? Date.now()).getTime() - new Date(run.startedAt).getTime()) / 1000 >= 1 ? ((new Date(run.finishedAt ?? Date.now()).getTime() - new Date(run.startedAt).getTime()) / 1000).toFixed(1) + "s" : "很快"}`
              : "完成",
          );
          if (run && run.addedCount > 0) {
            toast.success(`抓取完成：新增 ${run.addedCount} 条提示词到库（重复 ${run.duplicateCount}，跳过 ${run.skippedCount}）`, {
              actionLabel: "去构建 Skill",
              onAction: () => {
                setTab("build");
                void refreshPreview();
              },
            });
          } else if (run && run.addedCount === 0 && (run.urlSkippedCount ?? 0) > 0) {
            toast.info(`本次增量跳过 ${run.urlSkippedCount} 页（均已抓取过）。如需重新抓取，可勾选「强制全量重抓」或对单个来源关闭增量。`);
          } else if (run && run.addedCount === 0 && run.duplicateCount > 0) {
            toast.info(`抓取完成：${run.duplicateCount} 条内容已存在（自动去重），没有新增`);
          } else {
            toast.warning("抓取完成，但没有新增提示词；请查看来源日志或换一个来源");
          }
          void reloadSources();
          void reloadRuns();
          void reloadLibStats();
        } else if (event === "error") {
          live.running = false;
          setProgress({ ...live });
          const err = data?.error ?? {};
          pushLog(`✗ 失败：${err.message ?? "未知错误"}`);
          toast.error(String(err.message ?? "抓取失败"));
          void reloadSources();
        } else if (event === "aborted") {
          live.running = false;
          setProgress({ ...live });
          void reloadSources();
        }
      },
    );
    sseRef.current = conn;
  };

  const stopCrawl = () => {
    if (!progress.running) return;
    const runId = progress.runId;
    try {
      sseRef.current?.abort();
    } catch {
      /* ignore */
    }
    if (runId) void fetch(`/api/crawl/cancel/${runId}`, { method: "POST" }).catch(() => {});
    toast.info("已取消抓取（已抓到的内容会保留在库中）");
  };

  const startEditSource = (s?: CrawlSource) => {
    setSourceForm(
      s
        ? {
            id: s.id,
            name: s.name,
            url: s.url,
            category: s.category,
            kind: s.kind,
            maxItems: s.maxItems,
            delayMs: s.delayMs,
            timeoutMs: s.timeoutMs,
            concurrency: s.concurrency ?? 3,
            robotsMode: s.robotsMode ?? "respect",
            incremental: s.incremental !== false,
            note: s.note,
            linkPattern: "",
            builtin: s.builtin,
          }
        : {
            id: null,
            name: "",
            url: "",
            category: "general",
            kind: "github_raw",
            maxItems: 100,
            delayMs: 0,
            timeoutMs: 20000,
            concurrency: 3,
            robotsMode: "respect",
            incremental: true,
            note: "",
            linkPattern: "",
            builtin: false,
          },
    );
  };

  const saveSource = async () => {
    if (!sourceForm || sourceSaving) return;
    const name = sourceForm.name.trim();
    if (name.length < 2) {
      toast.error("请填写来源名称（2–40 字）");
      return;
    }
    if (sourceForm.kind !== "builtin" && !/^https:\/\//i.test(sourceForm.url.trim())) {
      toast.error("来源地址必须为 https:// 链接");
      return;
    }
    if (!(sourceForm.maxItems >= 1 && sourceForm.maxItems <= 2000)) {
      toast.error("最大条数需为 1–2000");
      return;
    }
    if (!(sourceForm.concurrency >= 1 && sourceForm.concurrency <= 5)) {
      toast.error("并发页数需为 1–5");
      return;
    }
    if (!(sourceForm.delayMs >= 0 && sourceForm.delayMs <= 5000)) {
      toast.error("请求间隔需为 0–5000ms");
      return;
    }
    if (!(sourceForm.timeoutMs >= 2000 && sourceForm.timeoutMs <= 60000)) {
      toast.error("超时时间需为 2000–60000ms");
      return;
    }
    setSourceSaving(true);
    try {
      const payload: Record<string, unknown> = {
        name,
        url: sourceForm.url.trim(),
        category: sourceForm.category,
        kind: sourceForm.kind,
        maxItems: Math.round(sourceForm.maxItems),
        delayMs: Math.round(sourceForm.delayMs),
        timeoutMs: Math.round(sourceForm.timeoutMs),
        note: sourceForm.note.trim(),
        concurrency: Math.round(sourceForm.concurrency),
        robotsMode: sourceForm.robotsMode,
        incremental: sourceForm.incremental,
      };
      if (sourceForm.linkPattern.trim()) {
        try {
          new RegExp(sourceForm.linkPattern.trim());
        } catch {
          toast.error("详情页链接正则不合法");
          return;
        }
        payload.sourceRef = JSON.stringify({ pattern: sourceForm.linkPattern.trim() });
      }
      if (sourceForm.id) await api.updateCrawlSource(sourceForm.id, payload);
      else await api.createCrawlSource(payload);
      toast.success(sourceForm.id ? "已保存来源修改" : "已新增抓取来源");
      setSourceForm(null);
      await reloadSources();
    } catch (e) {
      toast.error(describeError(e).message);
    } finally {
      setSourceSaving(false);
    }
  };

  const toggleSourceEnabled = async (s: CrawlSource) => {
    try {
      await api.updateCrawlSource(s.id, {
        name: s.name,
        url: s.url,
        category: s.category,
        kind: s.kind,
        maxItems: s.maxItems,
        delayMs: s.delayMs,
        timeoutMs: s.timeoutMs,
        concurrency: s.concurrency,
        robotsMode: s.robotsMode,
        incremental: s.incremental,
        note: s.note,
        enabled: !s.enabled,
      });
      setSources((prev) => prev.map((x) => (x.id === s.id ? { ...x, enabled: !x.enabled } : x)));
    } catch (e) {
      toast.error(describeError(e).message);
    }
  };

  const toggleSourceIncremental = async (s: CrawlSource) => {
    try {
      await api.updateCrawlSource(s.id, {
        name: s.name,
        url: s.url,
        category: s.category,
        kind: s.kind,
        maxItems: s.maxItems,
        delayMs: s.delayMs,
        timeoutMs: s.timeoutMs,
        concurrency: s.concurrency,
        robotsMode: s.robotsMode,
        incremental: !s.incremental,
        note: s.note,
        enabled: s.enabled,
      });
      setSources((prev) => prev.map((x) => (x.id === s.id ? { ...x, incremental: !x.incremental } : x)));
      toast.info(!s.incremental ? "已开启增量抓取：下次跳过已抓成功的 URL" : "已关闭增量抓取：下次会重新读取全部 URL");
    } catch (e) {
      toast.error(describeError(e).message);
    }
  };

  const deleteSource = async () => {
    if (!confirmDeleteSource) return;
    try {
      await api.deleteCrawlSource(confirmDeleteSource.id);
      toast.success("已删除来源（已抓取的提示词仍在库中）");
      setConfirmDeleteSource(null);
      setSelected((prev) => {
        const n = new Set(prev);
        n.delete(confirmDeleteSource.id);
        return n;
      });
      await reloadSources();
    } catch (e) {
      toast.error(describeError(e).message);
      setConfirmDeleteSource(null);
    }
  };

  const resetSourceStats = async () => {
    try {
      await api.resetCrawlSources();
      toast.success("已重置来源抓取状态");
      await reloadSources();
      await reloadRuns();
    } catch (e) {
      toast.error(describeError(e).message);
    }
  };

  // ---------- 构建预览 ----------
  const buildFilters = useMemo(
    () => ({
      categories: buildCategory === "all" ? undefined : [buildCategory],
      sources: buildSource.length > 0 && buildSource.length < 5 ? buildSource : undefined,
      keyword: buildKeyword.trim() || undefined,
      favoriteOnly: buildFavorite || undefined,
      limit: Math.round(buildLimit),
      sort: buildSort,
    }),
    [buildCategory, buildSource, buildKeyword, buildFavorite, buildLimit, buildSort],
  );

  const refreshPreview = async (filtersOverride?: typeof buildFilters) => {
    setPreviewBusy(true);
    try {
      const r = await api.previewSkill({ filters: filtersOverride ?? buildFilters });
      setPreviewItems(r.items as LibItem[]);
      return r.items as LibItem[];
    } catch (e) {
      toast.error(describeError(e).message);
      return [];
    } finally {
      setPreviewBusy(false);
    }
  };

  // 首次切到构建页 / 筛选变化时刷新预览（防抖）
  useEffect(() => {
    if (tab !== "build") return;
    const t = setTimeout(() => {
      void refreshPreview();
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, buildCategory, buildSource, buildKeyword, buildFavorite, buildLimit, buildSort]);

  const toggleBuildSource = (id: string) => {
    setBuildSource((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const createSkill = async () => {
    if (creatingSkill) return;
    const name = skillName.trim();
    if (name.length < 2) {
      toast.error("请填写 Skill 名称（2–60 字）");
      return;
    }
    if (!/^[^\\/:*?"<>|]+$/.test(name)) {
      toast.error('Skill 名称不能包含 \\ / : * ? " < > |');
      return;
    }
    const desc = skillDesc.trim();
    if (desc.length < 10) {
      toast.error("请填写 Skill 描述（至少 10 字），说明它适合什么场景");
      return;
    }
    if (previewItems.length === 0) {
      toast.warning("当前筛选没有任何提示词，请先抓取/保存提示词或调整筛选条件");
      return;
    }
    setCreatingSkill(true);
    try {
      const r = await api.createSkill({
        name,
        description: desc,
        version: skillVersion.trim() || "1.0.0",
        category: skillCategory,
        tags: skillTags
          .split(/[,，、;；\n]/)
          .map((t) => t.trim())
          .filter(Boolean),
        filters: buildFilters,
      });
      setCreatedSkill(r.skill);
      toast.success(`Skill「${r.skill.name}」已创建：${r.skill.promptCount} 条提示词，${r.skill.files?.length ?? 0} 个文件`);
      setSkillName("");
      setSkillDesc("");
      void reloadSkills();
      void reloadLibStats();
    } catch (e) {
      toast.error(describeError(e).message);
    } finally {
      setCreatingSkill(false);
    }
  };

  const downloadSkill = (id: string) => {
    const a = document.createElement("a");
    a.href = api.skillDownloadUrl(id);
    a.download = "";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    toast.success("开始下载 Skill ZIP；解压后阅读 SKILL.md 即可使用");
  };

  const viewSkillFile = async (skill: SkillPackage, filePath: string) => {
    setFileLoading(true);
    try {
      const r = await api.getSkillFile(skill.id, filePath);
      setViewingFile({ skillId: skill.id, skillName: skill.name, path: r.path, content: r.content });
    } catch (e) {
      toast.error(describeError(e).message);
    } finally {
      setFileLoading(false);
    }
  };

  const rebuildSkill = async (id: string) => {
    try {
      await api.rebuildSkill(id);
      toast.success("已按当前提示词库重新生成 Skill 文件与 ZIP");
      await reloadSkills();
    } catch (e) {
      toast.error(describeError(e).message);
    }
  };

  const deleteSkill = async () => {
    if (!confirmDeleteSkill) return;
    setDeleteSkillBusy(true);
    try {
      await api.deleteSkill(confirmDeleteSkill.id);
      toast.success("已删除 Skill 包及其文件");
      setConfirmDeleteSkill(null);
      if (createdSkill?.id === confirmDeleteSkill.id) setCreatedSkill(null);
      await reloadSkills();
    } catch (e) {
      toast.error(describeError(e).message);
    } finally {
      setDeleteSkillBusy(false);
    }
  };

  const enabledCount = sources.filter((s) => s.enabled).length;
  const crawledTotal = libStats?.bySource?.crawled ?? 0;

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="sticky top-0 z-20 border-b border-slate-200/80 bg-white/90 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-3 px-4">
          <div className="flex items-center gap-2">
            <AppLogo compact />
            <span className="text-sm font-semibold text-slate-800">Skill 工坊</span>
          </div>
          <div className="flex items-center gap-1.5">
            <Button variant="ghost" size="sm" icon={<IconSparkle size={15} />} onClick={() => navigate("/library")}>
              {`提示词库（${libStats?.total ?? "…"}）`}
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
            <h1 className="text-xl font-bold text-slate-900">Skill 工坊</h1>
            <p className="mt-0.5 max-w-3xl text-sm leading-relaxed text-slate-500">
              从外部提示词导航站点与开源仓库<strong className="font-medium text-slate-700">批量抓取提示词</strong>
              到本地提示词库，再按分类/标签/来源筛选<strong className="font-medium text-slate-700">打包成可离线复用的 Skill</strong>
              （SKILL.md + 提示词文件 + manifest.json + ZIP）。
            </p>
          </div>
        </div>

        {/* 步骤条 */}
        <div className="mt-4 flex flex-wrap items-center gap-1.5 text-xs">
          {[
            { id: "sources" as const, n: 1, label: `抓取外部提示词（库中已有 ${crawledTotal} 条抓取内容）` },
            { id: "build" as const, n: 2, label: "挑选并打包成 Skill" },
            { id: "skills" as const, n: 3, label: `我的 Skill 包（${skills.length}）` },
          ].map((s, i) => (
            <span key={s.id} className="inline-flex items-center gap-1">
              <button
                type="button"
                onClick={() => setTab(s.id)}
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 font-medium transition-colors ${tab === s.id ? "bg-brand-600 text-white shadow-sm" : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50"}`}
                aria-current={tab === s.id ? "step" : undefined}
              >
                <span
                  className={`flex h-4 w-4 items-center justify-center rounded-full text-[10px] ${tab === s.id ? "bg-white/20 text-white" : "bg-slate-100 text-slate-500"}`}
                >
                  {s.n}
                </span>
                {s.label}
              </button>
              {i < 2 && <span className="text-slate-300">→</span>}
            </span>
          ))}
        </div>

        {/* ================= 步骤 1：抓取 ================= */}
        {tab === "sources" && (
          <section className="mt-4 space-y-4">
            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-[15px] font-semibold text-slate-900">{`抓取来源（${sources.length}）`}</h2>
                  <p className="mt-0.5 text-xs leading-relaxed text-slate-500">
                    内置 4 个提示词站点/仓库 + 内置离线语料。抓取仅请求你在来源中配置的 https
                    地址，遵守限速与超时，内容清洗去重后写入本地提示词库（来源标记「外部抓取」），可随时清空。
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <Button size="sm" icon={<IconPlus size={14} />} onClick={() => startEditSource()} disabled={progress.running}>
                    新增来源
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<IconRefresh size={14} />}
                    onClick={() => {
                      void reloadSources();
                      void reloadRuns();
                    }}
                    disabled={progress.running || sourcesLoading}
                  >
                    刷新
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => void resetSourceStats()} disabled={progress.running}>
                    重置抓取状态
                  </Button>
                </div>
              </div>

              {sourcesLoading && sources.length === 0 ? (
                <div className="flex items-center justify-center gap-2 py-10 text-sm text-slate-500">
                  <Spinner size={16} className="text-brand-600" /> 正在加载来源…
                </div>
              ) : (
                <div className="mt-3 space-y-2">
                  {sources.map((s) => {
                    const checked = selected.has(s.id);
                    return (
                      <div
                        key={s.id}
                        className={`rounded-xl border p-3 transition-colors ${checked ? "border-brand-200 bg-brand-50/30" : "border-slate-200 bg-white"}`}
                      >
                        <div className="flex items-start gap-2.5">
                          <input
                            type="checkbox"
                            className="mt-1 h-4 w-4 shrink-0 rounded border-slate-300 text-brand-600"
                            checked={checked}
                            onChange={() =>
                              setSelected((prev) => {
                                const n = new Set(prev);
                                if (n.has(s.id)) n.delete(s.id);
                                else n.add(s.id);
                                return n;
                              })
                            }
                            aria-label={`选择来源 ${s.name}`}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-sm font-semibold text-slate-900" data-no-i18n>
                                {s.name}
                              </span>
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600">
                                {KIND_LABEL[s.kind] ?? s.kind}
                              </span>
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">
                                {CATS[s.category] ?? s.category}
                              </span>
                              {s.builtin && <span className="rounded bg-sky-50 px-1.5 py-0.5 text-[10px] text-sky-700">内置</span>}
                              {s.lastStatus && (
                                <span
                                  className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${s.lastStatus === "done" ? "bg-emerald-50 text-emerald-700" : s.lastStatus === "failed" ? "bg-red-50 text-red-700" : s.lastStatus === "cancelled" ? "bg-slate-100 text-slate-500" : "bg-amber-50 text-amber-700"}`}
                                >
                                  上次：
                                  {s.lastStatus === "done"
                                    ? "成功"
                                    : s.lastStatus === "failed"
                                      ? "失败"
                                      : s.lastStatus === "cancelled"
                                        ? "已取消"
                                        : s.lastStatus}{" "}
                                  {`· 新增 ${s.lastItemCount} 条`}
                                </span>
                              )}
                            </div>
                            <div className="mt-1 break-all font-mono text-[11px] text-slate-500">{s.url}</div>
                            {s.note && <div className="mt-0.5 text-[11px] text-slate-400">{s.note}</div>}
                            {s.lastMessage && (
                              <div className={`mt-1 break-words text-xs ${s.lastStatus === "failed" ? "text-red-600" : "text-slate-600"}`}>
                                {s.lastMessage}
                              </div>
                            )}
                            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-400">
                              <span>{`单次上限 ${s.maxItems} 条`}</span>
                              <span>限速 {s.delayMs}ms</span>
                              <span>超时 {s.timeoutMs}ms</span>
                              <span>并发 {s.concurrency ?? 3} 页</span>
                              <span title="是否遵守 robots.txt">robots：{s.robotsMode === "ignore" ? "不检查" : "遵守"}</span>
                              <span>增量：{s.incremental !== false ? "开" : "关"}</span>
                              {s.lastCrawledAt && <span>上次抓取：{absoluteTime(s.lastCrawledAt)}</span>}
                            </div>
                          </div>
                          <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                            <label
                              className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-slate-500"
                              title="仅在“抓取全部启用来源”时生效"
                            >
                              <input
                                type="checkbox"
                                className="h-3.5 w-3.5 rounded border-slate-300 text-brand-600"
                                checked={s.enabled}
                                onChange={() => void toggleSourceEnabled(s)}
                                disabled={progress.running}
                              />{" "}
                              启用
                            </label>
                            <label
                              className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-slate-500"
                              title="增量抓取：跳过已抓成功的 URL，避免重复请求"
                            >
                              <input
                                type="checkbox"
                                className="h-3.5 w-3.5 rounded border-slate-300 text-brand-600"
                                checked={s.incremental !== false}
                                onChange={() => void toggleSourceIncremental(s)}
                                disabled={progress.running}
                              />{" "}
                              增量
                            </label>
                            <Button
                              size="sm"
                              variant="ghost"
                              icon={<IconEdit size={13} />}
                              onClick={() => startEditSource(s)}
                              disabled={progress.running}
                            >
                              编辑
                            </Button>
                            {!s.builtin && (
                              <Button
                                size="sm"
                                variant="ghost"
                                icon={<IconTrash size={13} />}
                                onClick={() => setConfirmDeleteSource(s)}
                                disabled={progress.running}
                              >
                                删除
                              </Button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* 抓取控制 + 进度 */}
            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div className="flex flex-wrap items-end gap-2">
                  <Field
                    label={<span className="text-xs">本次最多抓取页数（可选，仅对“站点地图/网页”来源生效）</span>}
                    hint="留空 = 各来源自身设置（上限 400 页）；建议首次填 3–10 页试抓"
                  >
                    <input
                      className={`${inputCls} !w-36 text-sm`}
                      type="number"
                      min={1}
                      max={400}
                      value={maxPageInput}
                      onChange={(e) => setMaxPageInput(e.target.value)}
                      placeholder="如 5"
                      disabled={progress.running}
                      aria-label="本次最多抓取页数"
                    />
                  </Field>
                  <div className="flex flex-wrap items-center gap-1.5 pb-1">
                    <Button
                      variant="primary"
                      icon={<IconGlobe size={15} />}
                      loading={progress.running}
                      onClick={() => runCrawl()}
                      disabled={progress.running || sources.length === 0 || selected.size === 0}
                    >
                      {`抓取所选来源（${selected.size}）`}
                    </Button>
                    {progress.running && (
                      <Button variant="danger" icon={<IconStop size={13} />} onClick={stopCrawl}>
                        停止抓取
                      </Button>
                    )}
                    <Button
                      variant="secondary"
                      onClick={() => runCrawl({ force: true })}
                      disabled={progress.running || sources.length === 0 || selected.size === 0}
                      title="忽略增量缓存，重新抓取已抓过的全部 URL"
                    >
                      强制全量重抓
                    </Button>
                    <Button
                      variant="secondary"
                      onClick={() => {
                        setSelected(new Set(sources.filter((s) => s.enabled).map((s) => s.id)));
                      }}
                      disabled={progress.running || enabledCount === 0}
                    >
                      {`选中已启用（${enabledCount}）`}
                    </Button>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                  {selected.size === 0 && <span className="text-amber-700">请先勾选至少一个来源</span>}
                  <span>
                    提示词库总计：<strong className="text-slate-800">{libStats?.total ?? "—"}</strong>
                  </span>
                  <span>
                    外部抓取：<strong className="text-violet-700">{crawledTotal}</strong>
                  </span>
                  <span>自动去重（标题 + 正文内容哈希）</span>
                </div>
              </div>

              {(progress.running || logs.length > 0) && (
                <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50/60 p-3">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                    {progress.running && (
                      <span className="inline-flex items-center gap-1.5 font-medium text-brand-700">
                        <Spinner size={13} /> {`正在抓取${progress.currentSource ? `：${progress.currentSource}` : "…"}`}
                      </span>
                    )}
                    {!progress.running && <span className="font-medium text-slate-700">抓取日志</span>}
                    <span className="text-slate-500">
                      {`页面 ${progress.pages} · 发现 ${progress.found} · 新增 `}
                      <strong className="text-emerald-700">{progress.added}</strong>
                      {` · 重复 ${progress.duplicates} · 跳过 ${progress.skipped}`}
                    </span>
                    {progress.failures > 0 && <span className="text-amber-700">{`失败来源 ${progress.failures}`}</span>}
                  </div>
                  <pre className="mt-2 max-h-48 overflow-y-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-slate-600">
                    {logs.join("\n")}
                  </pre>
                </div>
              )}
            </div>

            {/* 抓取记录 */}
            <div className="rounded-2xl border border-slate-200 bg-white">
              <div className="border-b border-slate-100 px-3 py-2.5 text-sm font-semibold text-slate-800">
                {`最近抓取记录${warningsHint(runs)}`}
              </div>
              {runs.length === 0 ? (
                <div className="px-3 py-5 text-center text-xs text-slate-400">还没有抓取记录。勾选来源后点击“抓取所选来源”。</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[680px] text-left text-xs">
                    <thead className="bg-slate-50 text-slate-500">
                      <tr>
                        <th className="px-3 py-2 font-medium">开始时间</th>
                        <th className="px-3 py-2 font-medium">状态</th>
                        <th className="px-3 py-2 text-right font-medium">发现</th>
                        <th className="px-3 py-2 text-right font-medium">新增</th>
                        <th className="px-3 py-2 text-right font-medium">重复</th>
                        <th className="px-3 py-2 text-right font-medium">跳过</th>
                        <th className="px-3 py-2 text-right font-medium">失败页</th>
                        <th className="px-3 py-2 font-medium">备注</th>
                      </tr>
                    </thead>
                    <tbody>
                      {runs.map((r) => (
                        <tr key={r.id} className="border-t border-slate-100">
                          <td className="whitespace-nowrap px-3 py-1.5 text-slate-600" title={absoluteTime(r.startedAt)}>
                            {relativeTime(r.startedAt)}
                          </td>
                          <td className="px-3 py-1.5">
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${r.status === "done" ? "bg-emerald-50 text-emerald-700" : r.status === "failed" ? "bg-red-50 text-red-700" : r.status === "cancelled" ? "bg-slate-100 text-slate-500" : "bg-sky-50 text-sky-700"}`}
                            >
                              {r.status === "done"
                                ? "完成"
                                : r.status === "failed"
                                  ? "失败"
                                  : r.status === "cancelled"
                                    ? "已取消"
                                    : "进行中"}
                            </span>
                          </td>
                          <td className="px-3 py-1.5 text-right text-slate-700">{r.foundCount}</td>
                          <td className="px-3 py-1.5 text-right font-medium text-emerald-700">{r.addedCount}</td>
                          <td className="px-3 py-1.5 text-right text-slate-500">{r.duplicateCount}</td>
                          <td className="px-3 py-1.5 text-right text-slate-500">{r.skippedCount}</td>
                          <td className="px-3 py-1.5 text-right text-slate-500">{r.pagesFailed}</td>
                          <td
                            className="max-w-[260px] truncate px-3 py-1.5 text-slate-500"
                            title={r.warnings.join("；") || r.errorMessage || ""}
                          >
                            {r.errorMessage ?? r.warnings[0] ?? "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>
        )}

        {/* ================= 步骤 2：打包 Skill ================= */}
        {tab === "build" && (
          <section className="mt-4 grid gap-4 lg:grid-cols-[1fr_360px]">
            <div className="space-y-4">
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-[15px] font-semibold text-slate-900">从提示词库挑选内容</h2>
                  <span className="text-xs text-slate-500">
                    {`当前会打包 `}
                    <strong className="text-brand-700">{previewItems.length}</strong>
                    {` 条（最多 ${Math.round(buildLimit)} 条）`}
                  </span>
                </div>
                {(!libStats || libStats.total === 0) && (
                  <Banner
                    tone="warning"
                    className="mt-3"
                    action={
                      <Button size="sm" variant="warning" onClick={() => setTab("sources")}>
                        去抓取提示词
                      </Button>
                    }
                  >
                    提示词库还是空的。可以先抓取外部来源，或在提示词库页面装载内置示例/导入文件。
                  </Banner>
                )}
                <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
                  <Field label={<span className="text-xs">按分类（自动选题）</span>}>
                    <select
                      className={`${inputCls} !py-1.5 text-sm`}
                      value={buildCategory}
                      onChange={(e) => setBuildCategory(e.target.value)}
                    >
                      <option value="all">全部分类</option>
                      {Object.entries(CATS).map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label={<span className="text-xs">关键词（标题/摘要/正文/标签）</span>}>
                    <input
                      className={`${inputCls} !py-1.5 text-sm`}
                      value={buildKeyword}
                      onChange={(e) => setBuildKeyword(e.target.value)}
                      placeholder="如：周报、翻译、SQL"
                    />
                  </Field>
                  <Field label={<span className="text-xs">打包条数上限</span>}>
                    <input
                      className={`${inputCls} !py-1.5 text-sm`}
                      type="number"
                      min={1}
                      max={500}
                      value={buildLimit}
                      onChange={(e) => setBuildLimit(Math.min(500, Math.max(1, Number(e.target.value) || 1)))}
                    />
                  </Field>
                  <Field label={<span className="text-xs">排序</span>}>
                    <select
                      className={`${inputCls} !py-1.5 text-sm`}
                      value={buildSort}
                      onChange={(e) => setBuildSort(e.target.value as any)}
                    >
                      <option value="quality">质量分从高到低</option>
                      <option value="recent">最近更新优先</option>
                      <option value="random">随机抽取</option>
                    </select>
                  </Field>
                </div>
                <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                  <span className="text-xs text-slate-500">来源：</span>
                  {Object.entries(SRC).map(([k, v]) => {
                    const on = buildSource.includes(k);
                    const cnt = libStats?.bySource?.[k] ?? 0;
                    return (
                      <button
                        key={k}
                        type="button"
                        onClick={() => toggleBuildSource(k)}
                        className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${on ? "border-brand-300 bg-brand-50 text-brand-700" : "border-slate-200 bg-white text-slate-500 hover:border-slate-300"}`}
                        aria-pressed={on}
                      >
                        {v}（{cnt}）
                      </button>
                    );
                  })}
                  <label className="ml-1 inline-flex cursor-pointer items-center gap-1 text-[11px] text-slate-600">
                    <input
                      type="checkbox"
                      className="h-3.5 w-3.5 rounded border-slate-300 text-brand-600"
                      checked={buildFavorite}
                      onChange={(e) => setBuildFavorite(e.target.checked)}
                    />{" "}
                    仅收藏
                  </label>
                  <Button size="sm" variant="ghost" className="ml-auto" onClick={() => void refreshPreview()} loading={previewBusy}>
                    刷新预览
                  </Button>
                </div>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-white">
                <div className="flex items-center justify-between border-b border-slate-100 px-3 py-2">
                  <span className="text-sm font-semibold text-slate-800">
                    {`将被打包的提示词（前 ${Math.min(24, previewItems.length)} 条预览）`}
                  </span>
                  {previewBusy && (
                    <span className="inline-flex items-center gap-1 text-xs text-slate-400">
                      <Spinner size={12} /> 更新中…
                    </span>
                  )}
                </div>
                {previewItems.length === 0 ? (
                  <div className="px-3 py-8 text-center text-xs text-slate-400">
                    没有符合条件的提示词。调整筛选条件，或先去抓取/保存提示词。
                  </div>
                ) : (
                  <ul className="max-h-[420px] divide-y divide-slate-100 overflow-y-auto">
                    {previewItems.slice(0, 24).map((it) => (
                      <li key={it.id} className="flex items-start gap-2 px-3 py-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-sm font-medium text-slate-800" data-no-i18n>
                              {it.title}
                            </span>
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600">
                              {CATS[it.category] ?? it.category}
                            </span>
                            <span className={`rounded px-1.5 py-0.5 text-[10px] ${SRC_CLS[it.source] ?? "bg-slate-100 text-slate-600"}`}>
                              {SRC[it.source] ?? it.source}
                            </span>
                            <span className="text-[10px] text-slate-400">质 {Math.round(it.qualityScore)}</span>
                          </div>
                          <div className="mt-0.5 line-clamp-1 text-[11px] text-slate-500">{it.summary}</div>
                        </div>
                        {it.sourceSite && (
                          <span className="mt-0.5 shrink-0 max-w-[110px] truncate text-[10px] text-slate-400" title={it.sourceSite}>
                            {it.sourceSite}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {previewItems.length > 24 && (
                  <div className="border-t border-slate-100 px-3 py-1.5 text-center text-[11px] text-slate-400">
                    {`… 其余 ${previewItems.length - 24} 条同样会打包进 Skill`}
                  </div>
                )}
              </div>
            </div>

            {/* 右侧：Skill 信息表单 */}
            <div className="space-y-4">
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <h2 className="text-[15px] font-semibold text-slate-900">创建 Skill 包</h2>
                <p className="mt-0.5 text-xs leading-relaxed text-slate-500">
                  生成 SKILL.md、manifest.json、README.md、按分类的 prompts/*.md、references/sources.md，并落盘到数据目录的 skills/ 文件夹 +
                  可下载 ZIP。
                </p>
                <div className="mt-3 space-y-2.5">
                  <Field label="Skill 名称" required htmlFor="skill-name">
                    <input
                      id="skill-name"
                      className={`${inputCls} !py-1.5 text-sm`}
                      value={skillName}
                      maxLength={60}
                      onChange={(e) => setSkillName(e.target.value)}
                      placeholder="如：中文写作提示词宝典"
                    />
                  </Field>
                  <Field label="Skill 描述（用于 AI 判断何时使用）" required htmlFor="skill-desc">
                    <textarea
                      id="skill-desc"
                      className={`${inputCls} resize-y text-sm`}
                      rows={3}
                      maxLength={400}
                      value={skillDesc}
                      onChange={(e) => setSkillDesc(e.target.value)}
                      placeholder="如：包含 120 条中文写作、周报、文案、改写提示词，适合在需要撰写中文内容或优化表达时调用。"
                    />
                    <div className="mt-0.5 text-right text-[11px] text-slate-400">{skillDesc.length} / 400</div>
                  </Field>
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    <Field label="版本号">
                      <input
                        className={`${inputCls} !py-1.5 text-sm`}
                        value={skillVersion}
                        onChange={(e) => setSkillVersion(e.target.value)}
                        placeholder="1.0.0"
                      />
                    </Field>
                    <Field label="主分类">
                      <select
                        className={`${inputCls} !py-1.5 text-sm`}
                        value={skillCategory}
                        onChange={(e) => setSkillCategory(e.target.value)}
                      >
                        {Object.entries(CATS).map(([k, v]) => (
                          <option key={k} value={k}>
                            {v}
                          </option>
                        ))}
                      </select>
                    </Field>
                  </div>
                  <Field label="标签（逗号分隔，≤10 个）">
                    <input
                      className={`${inputCls} !py-1.5 text-sm`}
                      value={skillTags}
                      onChange={(e) => setSkillTags(e.target.value)}
                      placeholder="如：中文, 写作, 抓取"
                    />
                  </Field>
                  <Button
                    variant="primary"
                    className="w-full"
                    icon={<IconSparkle size={15} />}
                    loading={creatingSkill}
                    onClick={() => void createSkill()}
                    disabled={previewItems.length === 0}
                  >
                    {`生成 Skill（打包 ${previewItems.length} 条）`}
                  </Button>
                  <p className="text-[11px] leading-relaxed text-slate-400">
                    提示词来自公开导航站与开源仓库时，请遵守原站许可；SKILL.md 与 references/sources.md 会自动附上来源清单。
                  </p>
                </div>
              </div>

              {createdSkill && (
                <div className="rounded-2xl border border-emerald-200 bg-emerald-50/50 p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-emerald-900">
                        已生成：<span data-no-i18n>{createdSkill.name}</span>
                      </div>
                      <div className="mt-0.5 text-xs text-emerald-800">
                        slug：<span className="font-mono">{createdSkill.slug}</span>
                        {` · ${createdSkill.promptCount} 条 · ${createdSkill.files?.length ?? 0} 个文件`}
                      </div>
                      {createdSkill.skillDir && (
                        <div className="mt-1 break-all font-mono text-[10px] text-emerald-800/70">目录：{createdSkill.skillDir}</div>
                      )}
                    </div>
                  </div>
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    <Button size="sm" variant="primary" icon={<IconDownload size={13} />} onClick={() => downloadSkill(createdSkill.id)}>
                      下载 ZIP
                    </Button>
                    <Button size="sm" onClick={() => void viewSkillFile(createdSkill, "SKILL.md")} loading={fileLoading}>
                      预览 SKILL.md
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setTab("skills");
                        void reloadSkills();
                      }}
                    >
                      查看我的 Skill 包
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </section>
        )}

        {/* ================= 步骤 3：我的 Skill 包 ================= */}
        {tab === "skills" && (
          <section className="mt-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-[15px] font-semibold text-slate-900">{`我的 Skill 包（${skills.length}）`}</h2>
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-slate-400">
                  文件保存在 <span className="font-mono">%APPDATA%\PromptCraft\data\skills\</span>
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<IconRefresh size={13} />}
                  loading={skillsLoading}
                  onClick={() => void reloadSkills()}
                >
                  刷新
                </Button>
              </div>
            </div>
            {skills.length === 0 && !skillsLoading ? (
              <div className="rounded-2xl border border-dashed border-slate-300 bg-white px-4 py-10 text-center">
                <div className="mx-auto mb-2 flex h-11 w-11 items-center justify-center rounded-full bg-brand-50 text-brand-600">
                  <IconSparkle size={20} />
                </div>
                <div className="text-sm font-medium text-slate-700">还没有创建 Skill 包</div>
                <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-slate-500">
                  先到第 1 步抓取外部提示词，再到第 2 步挑选并命名，即可生成可离线复用的 Skill（含 SKILL.md 与 ZIP）。
                </p>
                <Button variant="primary" className="mt-4" onClick={() => setTab("sources")}>
                  去抓取提示词
                </Button>
              </div>
            ) : (
              <div className="grid gap-3 lg:grid-cols-2">
                {skills.map((sk) => (
                  <div key={sk.id} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[15px] font-semibold text-slate-900" data-no-i18n>
                            {sk.name}
                          </span>
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600">v{sk.version}</span>
                          <span className="rounded bg-brand-50 px-1.5 py-0.5 text-[10px] text-brand-700">
                            {CATS[sk.category] ?? sk.category}
                          </span>
                          {sk.hasFiles === false && (
                            <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] text-amber-700">文件缺失（可重建）</span>
                          )}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-400">
                          slug：<span className="font-mono">{sk.slug}</span> · 创建于 {absoluteTime(sk.createdAt)}
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-wrap justify-end gap-1">
                        <Button size="sm" variant="primary" icon={<IconDownload size={13} />} onClick={() => downloadSkill(sk.id)}>
                          下载 ZIP
                        </Button>
                      </div>
                    </div>
                    <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-slate-600" data-no-i18n>
                      {sk.description}
                    </p>
                    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                      <span>{`${sk.promptCount} 条提示词`}</span>
                      <span>{`${sk.files?.length ?? 0} 个文件`}</span>
                      {sk.manifest?.categories?.slice(0, 4).map((c: any) => (
                        <span key={c.name} className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px]">
                          {CATS[c.name] ?? c.name}×{c.count}
                        </span>
                      ))}
                      {sk.sourceSites?.length ? (
                        <span className="max-w-[220px] truncate text-[10px] text-slate-400" title={sk.sourceSites.join("、")}>
                          来源：{sk.sourceSites.slice(0, 2).join("、")}
                          {sk.sourceSites.length > 2 ? ` 等 ${sk.sourceSites.length} 个` : ""}
                        </span>
                      ) : null}
                    </div>
                    {sk.files && sk.files.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1">
                        {sk.files
                          .filter((f) => !f.path.startsWith("prompts/"))
                          .slice(0, 6)
                          .map((f) => (
                            <button
                              key={f.path}
                              type="button"
                              className="rounded-md border border-slate-200 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 hover:border-brand-300 hover:text-brand-700"
                              onClick={() => void viewSkillFile(sk, f.path)}
                              title={`查看 ${f.path}`}
                            >
                              {f.path}
                            </button>
                          ))}
                        {sk.promptIds.length > 0 && (
                          <button
                            type="button"
                            className="rounded-md border border-slate-200 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 hover:border-brand-300 hover:text-brand-700"
                            onClick={() =>
                              void viewSkillFile(
                                sk,
                                `prompts/${sk.manifest?.prompts?.[0]?.category ?? "general"}/${(sk.manifest?.prompts?.[0]?.file ?? "").split("/").pop() ?? ""}`,
                              )
                            }
                            title="查看第一条提示词文件"
                          >
                            prompts/…（{sk.promptCount}）
                          </button>
                        )}
                      </div>
                    )}
                    <div className="mt-3 flex flex-wrap items-center justify-end gap-1 border-t border-slate-100 pt-2.5">
                      <Button size="sm" variant="ghost" onClick={() => void viewSkillFile(sk, "SKILL.md")} loading={fileLoading}>
                        预览 SKILL.md
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => void rebuildSkill(sk.id)}>
                        按最新库重建
                      </Button>
                      <Button size="sm" variant="ghost" icon={<IconTrash size={13} />} onClick={() => setConfirmDeleteSkill(sk)}>
                        删除
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}
      </main>

      {/* 新增/编辑来源 */}
      <Modal
        open={!!sourceForm}
        onClose={() => {
          if (!sourceSaving) setSourceForm(null);
        }}
        title={sourceForm?.id ? "编辑抓取来源" : "新增抓取来源"}
        size="md"
        footer={
          <>
            <Button onClick={() => setSourceForm(null)} disabled={sourceSaving}>
              取消
            </Button>
            <Button variant="primary" loading={sourceSaving} onClick={() => void saveSource()}>
              保存
            </Button>
          </>
        }
      >
        {sourceForm && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="来源名称" required htmlFor="src-name">
              <input
                id="src-name"
                className={inputCls}
                value={sourceForm.name}
                maxLength={40}
                onChange={(e) => setSourceForm({ ...sourceForm, name: e.target.value })}
                placeholder="如：某开源提示词仓库"
              />
            </Field>
            <Field label="类型" hint="github_raw 适用于 JSON/CSV/MD 原始文件；sitemap 会先读 sitemap 再逐页抓详情；page 解析单页/列表">
              <select
                className={inputCls}
                value={sourceForm.kind}
                onChange={(e) => setSourceForm({ ...sourceForm, kind: e.target.value as any })}
                disabled={sourceForm.builtin}
              >
                <option value="github_raw">原始数据文件（JSON/CSV/MD）</option>
                <option value="sitemap">站点地图（逐页抓取）</option>
                <option value="page">网页 / 列表页</option>
              </select>
            </Field>
            <div className="sm:col-span-2">
              <Field
                label="来源地址（https）"
                required
                hint="仅允许 https://；GitHub 仓库可使用 raw.githubusercontent.com 文件地址。sitemap 类型填 sitemap.xml 地址。"
              >
                <input
                  className={`${inputCls} font-mono text-xs`}
                  value={sourceForm.url}
                  onChange={(e) => setSourceForm({ ...sourceForm, url: e.target.value })}
                  placeholder="https://raw.githubusercontent.com/…/prompts.json"
                  disabled={sourceForm.kind === "builtin"}
                />
              </Field>
            </div>
            <Field label="默认分类">
              <select
                className={inputCls}
                value={sourceForm.category}
                onChange={(e) => setSourceForm({ ...sourceForm, category: e.target.value })}
              >
                {Object.entries(CATS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="单次最多抓取条数（1–2000）">
              <input
                className={inputCls}
                type="number"
                min={1}
                max={2000}
                value={sourceForm.maxItems}
                onChange={(e) => setSourceForm({ ...sourceForm, maxItems: Number(e.target.value) })}
              />
            </Field>
            <Field label="页面请求间隔（ms，0–5000）">
              <input
                className={inputCls}
                type="number"
                min={0}
                max={5000}
                step={50}
                value={sourceForm.delayMs}
                onChange={(e) => setSourceForm({ ...sourceForm, delayMs: Number(e.target.value) })}
              />
            </Field>
            <Field label="单请求超时（ms，2000–60000）">
              <input
                className={inputCls}
                type="number"
                min={2000}
                max={60000}
                step={1000}
                value={sourceForm.timeoutMs}
                onChange={(e) => setSourceForm({ ...sourceForm, timeoutMs: Number(e.target.value) })}
              />
            </Field>
            <Field label="并发页数（1–5）" hint="sitemap/列表页逐页抓取时的最大并行请求数（请求间隔仍对每个并发生效）">
              <input
                className={inputCls}
                type="number"
                min={1}
                max={5}
                value={sourceForm.concurrency}
                onChange={(e) => setSourceForm({ ...sourceForm, concurrency: Number(e.target.value) })}
              />
            </Field>
            <Field label="robots.txt 策略">
              <select
                className={inputCls}
                value={sourceForm.robotsMode}
                onChange={(e) => setSourceForm({ ...sourceForm, robotsMode: e.target.value as any })}
              >
                <option value="respect">遵守（跳过被禁止的路径）</option>
                <option value="ignore">不检查（仅用于你确认允许的来源）</option>
              </select>
            </Field>
            <div className="sm:col-span-2">
              <label className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  className="h-4 w-4 rounded border-slate-300 text-brand-600"
                  checked={sourceForm.incremental}
                  onChange={(e) => setSourceForm({ ...sourceForm, incremental: e.target.checked })}
                />
                增量抓取：跳过已成功抓取过的 URL（适合反复抓同一站点，只补新增内容；关闭后每次都会重新抓取）
              </label>
            </div>
            {sourceForm.kind === "sitemap" && (
              <div className="sm:col-span-2">
                <Field label="详情页路径匹配（正则，作用于 sitemap 的 URL 路径）" hint="例如 ^/prompt/\d+$ 表示只抓 /prompt/123 这类详情页">
                  <input
                    className={`${inputCls} font-mono text-xs`}
                    value={sourceForm.linkPattern}
                    onChange={(e) => setSourceForm({ ...sourceForm, linkPattern: e.target.value })}
                    placeholder="^/prompt/\\d+$"
                  />
                </Field>
              </div>
            )}
            {sourceForm.kind === "page" && (
              <div className="sm:col-span-2">
                <Field
                  label="跟进入口的详情链接匹配（正则，可选）"
                  hint="留空则尝试跟进同域 /prompt/、/p/ 链接；入口页本身已有提示词正文时直接解析"
                >
                  <input
                    className={`${inputCls} font-mono text-xs`}
                    value={sourceForm.linkPattern}
                    onChange={(e) => setSourceForm({ ...sourceForm, linkPattern: e.target.value })}
                    placeholder="^/prompt/\\d+$"
                  />
                </Field>
              </div>
            )}
            <div className="sm:col-span-2">
              <Field label="备注（可选）">
                <input
                  className={inputCls}
                  value={sourceForm.note}
                  maxLength={200}
                  onChange={(e) => setSourceForm({ ...sourceForm, note: e.target.value })}
                  placeholder="记录来源说明与许可提示"
                />
              </Field>
            </div>
          </div>
        )}
      </Modal>

      {/* 删除来源确认 */}
      <ConfirmDialog
        open={!!confirmDeleteSource}
        title="删除抓取来源"
        message={`将删除来源「${confirmDeleteSource?.name ?? ""}」。已抓取到提示词库的提示词不会被删除。是否继续？`}
        confirmText="确认删除"
        danger
        onCancel={() => setConfirmDeleteSource(null)}
        onConfirm={() => void deleteSource()}
      />

      {/* 删除 Skill 确认 */}
      <ConfirmDialog
        open={!!confirmDeleteSkill}
        title="删除 Skill 包"
        message={`将删除「${confirmDeleteSkill?.name ?? ""}」及其在数据目录 skills/ 下的文件夹与 ZIP 文件；提示词库中的原提示词不受影响。是否继续？`}
        confirmText={deleteSkillBusy ? "删除中…" : "确认删除"}
        danger
        onCancel={() => setConfirmDeleteSkill(null)}
        onConfirm={() => void deleteSkill()}
      />

      {/* 文件预览 */}
      <Modal
        open={!!viewingFile}
        onClose={() => setViewingFile(null)}
        title={
          <span className="flex items-center gap-1.5">
            <IconExternal size={15} /> {viewingFile?.skillName} · <span className="font-mono text-xs font-normal">{viewingFile?.path}</span>
          </span>
        }
        size="xl"
        footer={
          <>
            <CopyButton text={viewingFile?.content ?? ""} label="复制文件内容" />
            <Button onClick={() => setViewingFile(null)}>关闭</Button>
          </>
        }
      >
        {fileLoading ? (
          <div className="flex items-center justify-center gap-2 py-10 text-sm text-slate-500">
            <Spinner size={16} className="text-brand-600" /> 加载文件…
          </div>
        ) : (
          <pre className="max-h-[64vh] overflow-auto whitespace-pre-wrap break-words rounded-xl border border-slate-200 bg-slate-50 p-3 font-mono text-[12px] leading-relaxed text-slate-800">
            {viewingFile?.content}
          </pre>
        )}
      </Modal>
    </div>
  );
}

function warningsHint(runs: CrawlRun[]): string {
  const warn = runs[0]?.warnings ?? [];
  return warn.length > 0 ? `（最近一次有 ${warn.length} 条提醒）` : "";
}
