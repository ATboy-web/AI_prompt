/** 结果页（status=reviewing）：8 模块卡片 / 原文视图、复制导出、手动编辑、修改面板（快捷操作 + 指令 + 澄清）、版本时间线、来源面板、对比、试跑、需求简报 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { Brief, PromptVersion, SessionDetail, VersionSummary, WarningItem } from "../../../shared/types";
import { LIMITS, QUICK_ACTIONS } from "../../../shared/constants";
import { validateStructure, parsePrompt, type ModuleKey, type Scope } from "../../../shared/structure";
import { api, describeError } from "../../lib/api";
import { toast, useUiStore } from "../../lib/uiStore";
import { Banner, Button, Collapsible, ConfirmDialog, CopyButton, Modal, inputCls } from "../common";
import {
  IconCopy,
  IconDownload,
  IconEdit,
  IconRefresh,
  IconSend,
  IconPlay,
  IconCompare,
  IconHistory,
  IconAlert,
  IconInfo,
  IconSearch,
  IconSparkle,
  IconStar,
} from "../Icons";
import { VersionTimeline } from "./VersionTimeline";
import { CompareModal } from "./CompareModal";
import { ManualEditorModal } from "./ManualEditorModal";
import { RunPanel } from "./RunPanel";
import { SearchSourcesPanel } from "./SearchSourcesPanel";
import { copyText, triggerDownload, safeFileName, charCount } from "../../lib/utils";

const MODULE_SHORT: Record<string, string> = {
  role: "角色与定位",
  task: "任务与目标",
  context: "背景与上下文",
  constraints: "约束与规则",
  format: "输出格式",
  tone: "语气与风格",
  examples: "参考示例",
  steps: "执行步骤与自检",
};

interface Props {
  detail: SessionDetail;
  onReload: (silent?: boolean) => Promise<void>;
  onStartGenerate: (opts?: { mode?: "regenerate"; searchRetry?: boolean; reuseSearchRunId?: string; noSearch?: boolean }) => void;
  generating: boolean;
  streamText?: string;
  streamSearch?: {
    queries: string[];
    provider: string;
    done: number;
    total: number;
    resultsCount: number;
    status?: string | null;
    sourcesCount?: number;
  } | null;
  onStopGenerate: () => void;
  onBackHome: () => void;
  focusRun?: { versionId: string; nonce: number } | null;
  forceOpenRunPanel?: boolean;
}

export function ReviewView({ detail, onReload, onStartGenerate, generating, onBackHome, focusRun, forceOpenRunPanel }: Props) {
  const navigate = useNavigate();
  const session = detail.session;
  const currentVersion = detail.version;
  const [viewingVersionId, setViewingVersionId] = useState<string | null>(null);
  const [viewedVersion, setViewedVersion] = useState<PromptVersion | null>(null);
  const [viewingLoading, setViewingLoading] = useState(false);
  const [viewMode, setViewMode] = useState<"structured" | "raw">("structured");
  const [selectedModules, setSelectedModules] = useState<Set<string>>(new Set());
  const [recentChanged, setRecentChanged] = useState<Set<string>>(new Set());
  const [highlightModules, setHighlightModules] = useState<Set<string>>(new Set());
  const [expandedModules, setExpandedModules] = useState<Set<string>>(new Set());
  const [bannerWarnings, setBannerWarnings] = useState<WarningItem[]>([]);
  const [editor, setEditor] = useState<{ mode: "whole" | "module"; moduleKey?: string } | null>(null);
  const [compareInit, setCompareInit] = useState<{ base?: string | null; target?: string | null } | null>(null);
  const [runTarget, setRunTarget] = useState<{ versionId: string; versionNo: number; contentMd: string; incomplete: boolean } | null>(null);
  const [searchPanelKey, setSearchPanelKey] = useState(0);
  const [searchSuggestionShown, setSearchSuggestionShown] = useState(true);
  const [restoreBusy, setRestoreBusy] = useState(false);

  // 修改面板状态
  const [instruction, setInstruction] = useState("");
  const [instructionClarify, setInstructionClarify] = useState<{ question: string; attempt: number } | null>(null);
  const [clarifyDraft, setClarifyDraft] = useState("");
  const [instructionSending, setInstructionSending] = useState(false);
  const [quickBusy, setQuickBusy] = useState<string | null>(null);
  const [translatePick, setTranslatePick] = useState(false);
  const [noSearchThisEdit, setNoSearchThisEdit] = useState(false);
  const [lastSummary, setLastSummary] = useState<string | null>(null);
  // 手动编辑优先提示（有未保存草稿时）
  const [showUnsavedPrompt, setShowUnsavedPrompt] = useState(false);

  const [showRestoreNotice, setShowRestoreNotice] = useState<string | null>(null);
  const moduleRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const stageRef = useRef<HTMLDivElement>(null);

  const displayVersion = viewingVersionId && viewedVersion && viewedVersion.id === viewingVersionId ? viewedVersion : currentVersion;
  const isViewingHistory = !!viewingVersionId && viewingVersionId !== session.currentVersionId;
  const effectiveVersion = isViewingHistory ? viewedVersion : currentVersion;
  // 当前展示版本若关联了联网检索，则来源面板展示该次检索；否则展示最近一次检索
  const activeSearchRun =
    (displayVersion?.searchRunId ? detail.searchRuns.find((r) => r.id === displayVersion.searchRunId) : null) ?? detail.latestSearchRun;

  // 当前版本变更时：高亮并滚动；有草稿则提示
  const lastVersionIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!currentVersion) return;
    if (lastVersionIdRef.current && lastVersionIdRef.current !== currentVersion.id) {
      if (lastVersionIdRef.current === "__initial__" || lastVersionIdRef.current) {
        const changed = new Set(currentVersion.changedModules);
        if (changed.size > 0) {
          setHighlightModules(changed);
          setRecentChanged((prev) => new Set([...prev, ...currentVersion.changedModules]));
          const firstKey = currentVersion.changedModules[0];
          setTimeout(() => {
            const el = moduleRefs.current[firstKey];
            if (el) el.scrollIntoView({ block: "nearest", behavior: "smooth" });
          }, 80);
          setTimeout(() => setHighlightModules(new Set()), 2400);
        }
      }
    }
    lastVersionIdRef.current = currentVersion.id;
  }, [currentVersion?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // 清除已不在当前版本的"已修改"标记之外，保留即可
  // 版本有 warnings 时显示提示条
  useEffect(() => {
    if (currentVersion && currentVersion.warnings.length > 0) setBannerWarnings(currentVersion.warnings);
    else setBannerWarnings([]);
  }, [currentVersion?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // 历史版本查看：加载版本内容
  const viewVersion = useCallback(
    async (versionId: string) => {
      if (versionId === session.currentVersionId) {
        setViewingVersionId(null);
        setViewedVersion(null);
        return;
      }
      setViewingLoading(true);
      try {
        const r = await api.getVersion(session.id, versionId);
        setViewedVersion(r.version);
        setViewingVersionId(versionId);
        setViewMode("structured");
        setSelectedModules(new Set());
      } catch (e) {
        toast.error(describeError(e).message);
      } finally {
        setViewingLoading(false);
      }
    },
    [session.id, session.currentVersionId],
  );
  const viewLatest = () => {
    setViewingVersionId(null);
    setViewedVersion(null);
  };

  // 切换会话/当前版本被删除（视图版本不存在）时重置
  useEffect(() => {
    if (viewingVersionId && !detail.versions.some((v) => v.id === viewingVersionId)) {
      viewLatest();
    }
  }, [detail.versions, viewingVersionId]);

  // 重新生成（重新生成前重置查看态）
  const regenerate = (opts: { searchRetry?: boolean; reuseSearchRunId?: string; noSearch?: boolean } = {}) => {
    viewLatest();
    setBannerWarnings([]);
    onStartGenerate({ mode: "regenerate", ...opts });
  };

  // 有手动编辑草稿保护（§3.5 手动编辑优先）
  const hasEditDraft = useCallback((): boolean => {
    try {
      const raw = localStorage.getItem(`pc.draft.edit.${session.id}`);
      if (!raw) return false;
      const d = JSON.parse(raw);
      return !!d?.baseVersionId && d.content && d.baseVersionId === session.currentVersionId;
    } catch {
      return false;
    }
  }, [session.id, session.currentVersionId]);

  const guardEditDraft = (proceed: () => void) => {
    if (hasEditDraft()) {
      setShowUnsavedPrompt(true);
      (window as any).__pcPending = proceed;
      return;
    }
    proceed();
  };

  // ---------- 快捷操作 ----------
  const runQuick = async (action: string, targetLang?: string | null) => {
    if (!effectiveVersion || isViewingHistory) return;
    if (quickBusy || instructionSending) return;
    setQuickBusy(action);
    setTranslatePick(false);
    setLastSummary(null);
    const scope: Scope =
      selectedModules.size > 0 && action !== "translate" && action !== "complete"
        ? { mode: "module", keys: [...selectedModules] as ModuleKey[] }
        : { mode: "all" };
    try {
      const r = await api.revise(session.id, {
        baseVersionId: effectiveVersion.id,
        type: "quick_action",
        action,
        scope,
        targetLang: action === "translate" ? targetLang : null,
        noSearch: noSearchThisEdit,
      });
      if (r.session?.currentVersionId && r.version) {
        setInstructionClarify(null);
        await onReload(true);
        setLastSummary(r.version.summary);
        const changedText =
          r.version.changedModules.length > 0
            ? `，改动了：${r.version.changedModules.map((k) => MODULE_SHORT[k] ?? k).join("、")}`
            : "，内容无实质变化";
        toast.success(
          `已完成「${QUICK_ACTIONS.find((q) => q.action === action)?.label ?? action}」→ v${r.version.versionNo}${changedText}`,
          {
            actionLabel: "查看改动",
            onAction: () => setCompareInit({ base: effectiveVersion.id, target: r.version!.id }),
          },
        );
        setSelectedModules(new Set());
      }
    } catch (e) {
      const d = describeError(e);
      handleActionError(d, () => void runQuick(action, targetLang));
    } finally {
      setQuickBusy(null);
    }
  };

  // ---------- 自然语言指令 ----------
  const sendInstruction = async (textArg?: string, isClarifyReply = false) => {
    if (!effectiveVersion || isViewingHistory) return;
    const text = (textArg ?? instruction).trim();
    if (!text) {
      toast.warning("请输入修改要求");
      return;
    }
    if (text.length > LIMITS.instructionMax) {
      toast.warning(`修改要求最多 ${LIMITS.instructionMax} 字`);
      return;
    }
    if (instructionSending || quickBusy) return;
    if (instructionClarify && instructionClarify.attempt >= 2 && !isClarifyReply) {
      toast.warning("连续两次没太明白，请换个说法，或直接手动编辑");
      return;
    }
    setInstructionSending(true);
    setLastSummary(null);
    const scope: Scope = selectedModules.size > 0 ? { mode: "module", keys: [...selectedModules] as ModuleKey[] } : { mode: "all" };
    try {
      const r = await api.revise(session.id, {
        baseVersionId: effectiveVersion.id,
        type: "instruction",
        instruction: text,
        scope,
        noSearch: noSearchThisEdit,
      });
      if (r.decision === "clarify" && r.clarify) {
        setInstructionClarify(r.clarify);
        setClarifyDraft("");
        return;
      }
      if (r.version) {
        setInstruction("");
        setInstructionClarify(null);
        await onReload(true);
        setLastSummary(r.version.summary);
        const changed = r.version.changedModules;
        const summary = r.version.summary || "已完成修改";
        const extra =
          scope.mode === "all" && changed.length > 0 && changed.length < 8
            ? `（改动了：${changed.map((k) => MODULE_SHORT[k] ?? k).join("、")}）`
            : "";
        toast.success(`${summary} → v${r.version.versionNo}${extra}`, {
          actionLabel: "查看改动",
          onAction: () => setCompareInit({ base: effectiveVersion.id, target: r.version!.id }),
        });
      }
    } catch (e) {
      const d = describeError(e);
      handleActionError(d, () => void sendInstruction(text));
    } finally {
      setInstructionSending(false);
    }
  };

  const handleActionError = (d: ReturnType<typeof describeError>, retry: () => void) => {
    if (d.code === "SESSION_STATE_CONFLICT" || d.code === "VERSION_CONFLICT") {
      toast.error("页面状态已变化（可能在其他标签页更新了内容），已为你刷新", {
        actionLabel: "刷新到最新版本",
        onAction: () => void onReload(),
      });
      return;
    }
    if (d.action === "settings") {
      toast.error(d.message, { actionLabel: "去设置", onAction: () => useUiStore.getState().openSettings("models") });
      return;
    }
    if (d.code === "LLM_BAD_OUTPUT" && d.action === "manual-edit") {
      toast.warning(d.message, { actionLabel: "手动编辑", onAction: () => setEditor({ mode: "whole" }) });
      return;
    }
    if (d.retryable) toast.error(d.message, { actionLabel: "重试", onAction: retry });
    else toast.error(d.message);
  };

  // 澄清气泡中"补充说明"发送：把澄清问题 + 补充拼起来作为新的指令再次调用
  const sendClarifyReply = async () => {
    const extra = clarifyDraft.trim();
    if (!extra) {
      toast.warning("请补充说明你的修改要求");
      return;
    }
    const combined = `${instruction}；补充说明：${extra}`.slice(0, LIMITS.instructionMax);
    await sendInstruction(combined, true);
    // 若成功，外层已清空 instruction/clarify；若仍 clarify，则保留输入
  };

  // 推荐指令芯片（按 Brief 判定）
  const suggestedInstructions = useMemo(() => {
    const b = detail.brief;
    const out: string[] = [];
    if (b) {
      if (b.length?.source === "default") out.push("加上字数限制：全文不超过 500 字");
      if (b.toneStyle?.source === "default") out.push("指定语气风格：更专业、更有说服力");
      if (b.outputFormat?.source === "default") out.push("明确输出格式，使用分节清晰的 Markdown");
    }
    if (out.length < 3) out.push("加上一条约束：不要出现表情符号和感叹号");
    if (out.length < 3) out.push("在末尾补充一个 3 步执行清单");
    return out.slice(0, 3);
  }, [detail.brief]);

  // ---------- 恢复 ----------
  const restore = async (v: VersionSummary) => {
    if (!session.currentVersionId) return;
    setRestoreBusy(true);
    try {
      const r = await api.restoreVersion(session.id, v.id, session.currentVersionId);
      viewLatest();
      await onReload(true);
      setShowRestoreNotice(`已恢复到 v${v.versionNo}，当前为 v${r.version.versionNo}（内容同 v${v.versionNo}）`);
      setTimeout(() => setShowRestoreNotice(null), 6000);
      toast.success(`已恢复 v${v.versionNo} → 新版本 v${r.version.versionNo}`);
    } catch (e) {
      const d = describeError(e);
      if (d.code === "VERSION_CONFLICT" || d.code === "SESSION_STATE_CONFLICT") {
        toast.error("页面状态已变化，已刷新到最新", { actionLabel: "刷新", onAction: () => void onReload() });
      } else toast.error(d.message);
    } finally {
      setRestoreBusy(false);
    }
  };

  // ---------- 手动编辑保存 ----------
  const saveManualEdit = async (payload: any) => {
    if (!effectiveVersion) return;
    try {
      const r = await api.saveManualEdit(session.id, { baseVersionId: effectiveVersion.id, ...payload });
      await onReload(true);
      setRecentChanged(new Set(r.version.changedModules));
      toast.success(`已保存为 v${r.version.versionNo}（手动编辑）`);
      setTimeout(() => setHighlightModules(new Set(r.version.changedModules)), 30);
      setTimeout(() => setHighlightModules(new Set()), 2500);
    } catch (e) {
      const d = describeError(e);
      if (d.code === "NO_CHANGES") {
        toast.warning("内容没有变化，未生成新版本");
        throw new Error("内容没有变化，请修改后再保存");
      }
      if (d.code === "VERSION_CONFLICT") {
        toast.error("内容已在别处更新，请先载入最新版本再保存", { actionLabel: "载入最新版本", onAction: () => void onReload() });
        throw new Error("版本冲突");
      }
      toast.error(d.message);
      throw e;
    }
  };

  // ---------- 搜索：手动检索 / 用这次资料重新生成 ----------
  const research = async (queries: string[]) => {
    try {
      await api.manualSearch(session.id, { queries });
      await onReload(true);
      setSearchPanelKey((k) => k + 1);
      toast.success("已重新检索，来源面板已更新（未修改当前版本）");
    } catch (e) {
      const d = describeError(e);
      if (d.action === "search-settings") {
        toast.error(d.message, { actionLabel: "去配置搜索", onAction: () => useUiStore.getState().openSettings("search") });
      } else toast.error(d.message);
    }
  };

  // ---------- 导出 / 复制 ----------
  const exportMd = async () => {
    if (!displayVersion) return;
    const filename = `${safeFileName(session.title || "提示词")}_v${displayVersion.versionNo}.md`;
    const content = displayVersion.contentMd.replace(/\r\n?/g, "\n");
    try {
      // 优先走服务端导出（Content-Disposition）；Electron/浏览器不支持时降级为本地 Blob 下载
      const res = await fetch(`/api/sessions/${session.id}/export?versionId=${encodeURIComponent(displayVersion.id)}&format=md`);
      if (res.ok) {
        triggerDownload(filename, await res.text());
      } else {
        triggerDownload(filename, content);
      }
      toast.success(`已导出 ${filename}`);
    } catch {
      triggerDownload(filename, content);
      toast.success(`已导出 ${filename}`);
    }
  };

  const copyWhole = async () => {
    if (!displayVersion) return;
    const ok = await copyText(displayVersion.contentMd);
    if (ok) toast.success("已复制完整提示词（8 模块 Markdown）");
    else toast.warning("复制到剪贴板失败，请切换到原文视图手动选择复制");
  };

  // ---------- 保存到提示词库 ----------
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveBusy, setSaveBusy] = useState(false);
  const [saveTitle, setSaveTitle] = useState("");
  const [saveCategory, setSaveCategory] = useState("writing");
  const [saveTags, setSaveTags] = useState("");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [libCategoriesLocal, setLibCategoriesLocal] = useState<Array<{ id: string; label: string }>>([]);
  const [savedVersionIds, setSavedVersionIds] = useState<Record<string, boolean>>({});
  useEffect(() => {
    api
      .getLibraryMeta()
      .then((m) => setLibCategoriesLocal(m.categories))
      .catch(() => {});
  }, []);
  const openSaveDialog = () => {
    if (!displayVersion) return;
    const catLabel = (label: string) => libCategoriesLocal.find((c) => c.label === label || c.id === label)?.id;
    setSaveTitle(session.title || `提示词 v${displayVersion.versionNo}`);
    setSaveCategory(catLabel(detail.brief?.task?.domain ?? "") ?? "writing");
    setSaveTags((detail.brief?.task?.subject ?? "").trim());
    setSaveError(null);
    setSaveOpen(true);
  };
  const submitSaveToLibrary = async () => {
    if (!displayVersion || saveBusy) return;
    const title = saveTitle.trim();
    if (!title) {
      setSaveError("请填写提示词标题");
      return;
    }
    if (title.length > 120) {
      setSaveError("标题最多 120 字");
      return;
    }
    setSaveBusy(true);
    setSaveError(null);
    try {
      const r = await api.createLibraryItem({
        fromSessionId: session.id,
        fromVersionId: displayVersion.id,
        title,
        category: saveCategory,
        tags: saveTags
          .split(/[,，、;；\n]/)
          .map((x) => x.trim())
          .filter(Boolean),
        sourceTitle: `会话：${session.title}`,
        qualityScore: 85,
      });
      setSavedVersionIds((prev) => ({ ...prev, [displayVersion.id]: true }));
      setSaveOpen(false);
      if (r.duplicate && !r.created) {
        toast.info("提示词库中已有相同内容（已去重，未重复保存）", { actionLabel: "查看提示词库", onAction: () => navigate("/library") });
      } else {
        toast.success("已保存到提示词库", {
          actionLabel: "去提示词库查看",
          onAction: () => navigate("/library?focus=" + encodeURIComponent(r.item.id)),
        });
      }
    } catch (e) {
      const d = describeError(e);
      setSaveError(d.message);
    } finally {
      setSaveBusy(false);
    }
  };

  // 选中模块切换
  const toggleSelectModule = (key: string) => {
    setSelectedModules((prev) => {
      const n = new Set(prev);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });
  };

  // 运行面板打开入口（版本时间线或工具栏）
  const openRun = (versionId: string) => {
    const v = versionId === currentVersion?.id ? currentVersion : viewedVersion?.id === versionId ? viewedVersion : null;
    if (v) {
      setRunTarget({ versionId: v.id, versionNo: v.versionNo, contentMd: v.contentMd, incomplete: v.incomplete });
      return;
    }
    api
      .getVersion(session.id, versionId)
      .then((r) =>
        setRunTarget({
          versionId: r.version.id,
          versionNo: r.version.versionNo,
          contentMd: r.version.contentMd,
          incomplete: r.version.incomplete,
        }),
      )
      .catch((e) => toast.error(describeError(e).message));
  };

  useEffect(() => {
    if (focusRun) openRun(focusRun.versionId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusRun?.nonce]);

  useEffect(() => {
    if (forceOpenRunPanel && currentVersion) {
      setRunTarget({
        versionId: currentVersion.id,
        versionNo: currentVersion.versionNo,
        contentMd: currentVersion.contentMd,
        incomplete: currentVersion.incomplete,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [forceOpenRunPanel]);

  // 当前展示版本的解析结果（结构化视图由原文派生，F06-05 / F06-04）
  const parsedModules = useMemo<{
    modules: ReturnType<typeof parsePrompt>["modules"];
    unknown: ReturnType<typeof parsePrompt>["unknownSections"];
    preamble: string;
    incompleteParsed: boolean;
  }>(() => {
    if (!displayVersion) return { modules: [], unknown: [], preamble: "", incompleteParsed: false };
    const parsed = parsePrompt(displayVersion.contentMd);
    const struct = validateStructure(parsed);
    // 保留未知段落以纯文本卡片展示
    return {
      modules: parsed.modules,
      unknown: parsed.unknownSections,
      preamble: parsed.preamble,
      incompleteParsed: !struct.ok,
    };
  }, [displayVersion?.contentMd]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!currentVersion) {
    return <div className="flex h-full items-center justify-center text-sm text-slate-500">尚无版本数据，请稍候或刷新页面。</div>;
  }

  const warningsToShow = isViewingHistory ? (viewedVersion?.warnings ?? []) : bannerWarnings;
  const versionUnavailable = isViewingHistory && viewingLoading;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* 顶部工具栏 */}
      <div className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-[1400px] flex-wrap items-center gap-2 px-4 py-2.5">
          <Button variant="ghost" size="sm" icon={<IconHistory size={15} />} onClick={onBackHome} title="返回首页">
            ← 返回
          </Button>
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
              <h1 className="truncate text-[15px] font-semibold text-slate-900" title={session.title}>
                {session.title}
              </h1>
              <span className="shrink-0 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">已保存</span>
              <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600">
                {isViewingHistory ? `查看 v${displayVersion?.versionNo}（只读）` : `当前 v${displayVersion?.versionNo}`}
              </span>
              {displayVersion?.incomplete && (
                <span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800">生成被中断</span>
              )}
              {displayVersion?.isPartial && (
                <span className="shrink-0 rounded-full bg-orange-100 px-2 py-0.5 text-[11px] font-medium text-orange-800">含占位模块</span>
              )}
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              icon={<IconRefresh size={14} />}
              onClick={() => regenerate()}
              disabled={generating || quickBusy !== null || instructionSending}
              loading={generating}
            >
              重新生成
            </Button>
            <Button
              size="sm"
              variant="primary"
              icon={<IconPlay size={13} />}
              onClick={() => openRun(displayVersion!.id)}
              disabled={generating || versionUnavailable}
            >
              试跑
            </Button>
            <Button size="sm" icon={<IconDownload size={14} />} onClick={() => void exportMd()} disabled={!displayVersion}>
              导出
            </Button>
          </div>
        </div>
      </div>

      {/* 主内容区：两栏布局 */}
      <div ref={stageRef} className="mx-auto flex w-full max-w-[1400px] min-h-0 flex-1 flex-col gap-4 px-4 py-4 lg:flex-row">
        {/* 左：结果 */}
        <div className="min-w-0 flex-1 space-y-3">
          {showRestoreNotice && (
            <Banner
              tone="info"
              action={
                <Button size="sm" variant="ghost" onClick={() => setShowRestoreNotice(null)}>
                  知道了
                </Button>
              }
            >
              {showRestoreNotice}
            </Banner>
          )}
          {isViewingHistory && (
            <Banner
              tone="info"
              action={
                <Button size="sm" variant="primary" onClick={viewLatest}>
                  回到最新
                </Button>
              }
            >
              正在查看历史版本 v{displayVersion?.versionNo}（只读）。
              {versionUnavailable ? "正在载入内容…" : "此状态下不能修改；可对比或恢复。"}
            </Banner>
          )}
          {warningsToShow.length > 0 && (
            <div className="space-y-1.5">
              {warningsToShow.map((w, i) => (
                <Banner
                  key={i}
                  tone="warning"
                  action={
                    w.code === "missing_module" ||
                    w.code === "incomplete_modules" ||
                    w.code === "generation_interrupted" ||
                    w.code === "incomplete_modules" ? (
                      <Button
                        size="sm"
                        variant="warning"
                        onClick={() => void runQuick("complete")}
                        disabled={!!quickBusy || isViewingHistory}
                      >
                        补充（AI 补全）
                      </Button>
                    ) : w.code.startsWith("SEARCH_") && w.code !== "SEARCH_UNUSED" ? (
                      detail.searchRuns.length > 0 && w.code === "SEARCH_UNUSED" ? undefined : (
                        <Button
                          size="sm"
                          variant="warning"
                          onClick={() => regenerate({ searchRetry: true })}
                          disabled={generating || isViewingHistory}
                        >
                          重试搜索并重新生成
                        </Button>
                      )
                    ) : undefined
                  }
                >
                  <span className="break-words">{w.message}</span>
                  {w.code && <span className="ml-1 font-mono text-[10px] opacity-60">[{w.code}]</span>}
                </Banner>
              ))}
            </div>
          )}
          {!session.searchEnabled &&
            displayVersion &&
            detail.brief &&
            (() => {
              const raw = session.rawInput;
              const r7 =
                /(最新|目前|当前|现在|今年|去年|2024|2025|2026|最近|近期|今日|今天|实时|价格|报价|发布|上线|政策|法规|官网|版本|更新|竞品|新闻|天气|股价|汇率|赛事|排名|榜单|发布会)/.test(
                  raw,
                );
              const declined = /(不要搜索|不联网|不用查资料|不要联网)/.test(raw);
              if (!r7 || declined || searchSuggestionShown === false) return null;
              return (
                <Banner
                  tone="info"
                  action={
                    <Button
                      size="sm"
                      onClick={() => {
                        setSearchSuggestionShown(false);
                        navigate(`/s/${session.id}`);
                        void toggleSearchOn();
                      }}
                      icon={<IconSearch size={13} />}
                    >
                      开启联网搜索
                    </Button>
                  }
                >
                  这条需求可能涉及最新/时效信息，开启联网搜索可在后续生成/修改时补充外部资料（可选，不开启也能正常生成）。
                </Banner>
              );
            })()}
          {lastSummary && (
            <Banner
              tone="success"
              action={
                <Button size="sm" variant="ghost" onClick={() => setLastSummary(null)}>
                  知道了
                </Button>
              }
            >
              <span className="font-medium">最近一次修改：</span>
              {lastSummary}
            </Banner>
          )}

          {/* 工具栏第二行：视图切换、复制、编辑 */}
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white px-2.5 py-2">
            <div className="flex rounded-lg bg-slate-100 p-0.5" role="tablist" aria-label="视图切换">
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === "structured"}
                className={`rounded-md px-2.5 py-1 text-xs font-medium ${viewMode === "structured" ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-700"}`}
                onClick={() => setViewMode("structured")}
              >
                结构化视图
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === "raw"}
                className={`rounded-md px-2.5 py-1 text-xs font-medium ${viewMode === "raw" ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-700"}`}
                onClick={() => setViewMode("raw")}
              >
                原文视图
              </button>
            </div>
            <div className="ml-auto flex flex-wrap items-center gap-1.5">
              <Button size="sm" variant="primary" icon={<IconCopy size={13} />} onClick={() => void copyWhole()} disabled={!displayVersion}>
                复制提示词
              </Button>
              <Button
                size="sm"
                icon={<IconStar size={13} />}
                onClick={openSaveDialog}
                disabled={!displayVersion || !!savedVersionIds[displayVersion?.id ?? ""] || generating}
                title="把当前版本保存到提示词库，供以后复用或打包成 Skill"
              >
                {displayVersion && savedVersionIds[displayVersion.id] ? "已保存到库" : "保存到提示词库"}
              </Button>
              <Button
                size="sm"
                icon={<IconEdit size={13} />}
                onClick={() => setEditor({ mode: "whole" })}
                disabled={isViewingHistory || generating || versionUnavailable}
              >
                手动编辑
              </Button>
              <Button
                size="sm"
                icon={<IconCompare size={13} />}
                onClick={() =>
                  setCompareInit({
                    base: detail.versions.find((v) => v.versionNo === (displayVersion?.versionNo ?? 1) - 1)?.id ?? displayVersion?.id,
                    target: displayVersion?.id,
                  })
                }
                disabled={detail.versions.length < 2}
                title={detail.versions.length < 2 ? "至少需要两个版本才能对比" : "与上一版本并排对比"}
              >
                对比
              </Button>
            </div>
          </div>

          {viewMode === "raw" ? (
            <div className="rounded-xl border border-slate-200 bg-white">
              <div className="flex items-center justify-between border-b border-slate-100 px-3 py-2">
                <span className="text-xs font-medium text-slate-500">完整 Markdown 原文（与导出/复制内容完全一致）</span>
                <CopyButton text={displayVersion?.contentMd ?? ""} label="复制原文" />
              </div>
              <pre
                className="max-h-[70vh] overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-[12.5px] leading-relaxed text-slate-800"
                aria-label="提示词原文"
              >
                {displayVersion?.contentMd}
              </pre>
            </div>
          ) : (
            <div className="space-y-2.5">
              {parsedModules.preamble && (
                <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5">
                  <div className="mb-1 text-[11px] font-medium text-slate-400">标题 / 前言</div>
                  <pre className="whitespace-pre-wrap break-words font-mono text-xs text-slate-700">{parsedModules.preamble}</pre>
                </div>
              )}
              {parsedModules.modules.map((m) => {
                const key = m.key;
                const selected = selectedModules.has(key);
                const changed = highlightModules.has(key);
                const isRecent = recentChanged.has(key) && !changed;
                const expanded = expandedModules.has(key) || changed;
                const bodyChars = charCount(m.body);
                const isEmpty = !m.body.trim();
                return (
                  <div
                    key={key}
                    ref={(el) => {
                      moduleRefs.current[key] = el;
                    }}
                    className={`group rounded-xl border bg-white transition-shadow ${changed ? "animate-highlight border-amber-300 shadow-sm" : selected ? "border-brand-300 ring-1 ring-brand-200" : "border-slate-200"}`}
                  >
                    <div className="flex flex-wrap items-center gap-2 px-3.5 py-2.5">
                      <label className="inline-flex cursor-pointer items-center gap-1.5" title="勾选后快捷操作/指令默认仅作用于所选模块">
                        <input
                          type="checkbox"
                          className="h-3.5 w-3.5 rounded border-slate-300 text-brand-600 disabled:opacity-40"
                          checked={selected}
                          onChange={() => toggleSelectModule(key)}
                          disabled={isViewingHistory || generating}
                          aria-label={`选择模块 ${m.title}`}
                        />
                        <span className="text-sm font-semibold text-slate-900">
                          {m.index}. {MODULE_SHORT[key] ?? m.title}
                        </span>
                      </label>
                      {(changed || (isRecent && !changed)) && (
                        <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">
                          {changed ? "刚刚修改" : "已修改"}
                        </span>
                      )}
                      {selected && <span className="rounded bg-brand-50 px-1.5 py-0.5 text-[10px] font-medium text-brand-700">已选</span>}
                      <span className="ml-auto flex items-center gap-1">
                        <span className="mr-1 text-[11px] text-slate-400">{`${bodyChars} 字`}</span>
                        <CopyButton text={m.body} label="复制" />
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={<IconEdit size={12} />}
                          onClick={() => setEditor({ mode: "module", moduleKey: key })}
                          disabled={isViewingHistory || generating || versionUnavailable}
                        >
                          编辑
                        </Button>
                        <button
                          type="button"
                          className="rounded-md px-2 py-1 text-xs text-slate-500 hover:bg-slate-100"
                          onClick={() =>
                            setExpandedModules((prev) => {
                              const n = new Set(prev);
                              if (n.has(key)) n.delete(key);
                              else n.add(key);
                              return n;
                            })
                          }
                          aria-expanded={expanded}
                        >
                          {expanded ? "收起" : "展开"}
                        </button>
                      </span>
                    </div>
                    {expanded ? (
                      <div className="border-t border-slate-100 px-3.5 py-3">
                        {isEmpty ? (
                          <div className="text-sm italic text-slate-400">（空）</div>
                        ) : (
                          <pre className="whitespace-pre-wrap break-words font-sans text-sm leading-relaxed text-slate-700" data-no-i18n>
                            {m.body}
                          </pre>
                        )}
                      </div>
                    ) : (
                      <div className="border-t border-slate-100 px-3.5 py-2">
                        <p className="line-clamp-2 break-words text-sm leading-relaxed text-slate-500" data-no-i18n>
                          {isEmpty ? "（空）" : m.body}
                        </p>
                      </div>
                    )}
                  </div>
                );
              })}
              {parsedModules.unknown.length > 0 &&
                parsedModules.unknown.map((u, i) => (
                  <div key={`u-${i}`} className="rounded-xl border border-dashed border-amber-300 bg-amber-50/40">
                    <div className="flex items-center justify-between px-3.5 py-2">
                      <span className="text-sm font-semibold text-amber-900">{`未识别模块：${u.title}`}</span>
                      <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">未识别模块</span>
                    </div>
                    <pre className="whitespace-pre-wrap break-words border-t border-amber-100 px-3.5 py-2.5 font-sans text-sm leading-relaxed text-slate-700">
                      {u.body || "（空）"}
                    </pre>
                  </div>
                ))}
              {parsedModules.incompleteParsed && (
                <div className="rounded-lg border border-dashed border-slate-200 px-3 py-2 text-xs text-slate-500">
                  当前展示的结构化视图仅识别到部分标准模块；完整内容以原文视图为准（原文视图与复制/导出内容一致）。
                </div>
              )}
            </div>
          )}

          {/* 来源面板 */}
          <SearchSourcesPanel
            key={`${searchPanelKey}-${activeSearchRun?.id ?? "none"}`}
            activeRun={activeSearchRun}
            allRuns={detail.searchRuns}
            busy={generating || quickBusy !== null}
            onResearch={research}
            onRegenerateWithRun={(runId) => regenerate({ reuseSearchRunId: runId })}
            onOpenSearchSettings={() => useUiStore.getState().openSettings("search")}
          />

          {/* 需求简报 */}
          <Collapsible
            title={
              <span className="inline-flex items-center gap-1.5">
                <IconInfo size={14} /> 查看需求简报
                {detail.brief && <span className="text-xs font-normal text-slate-400">{`（Brief v${detail.brief.version} · 只读）`}</span>}
              </span>
            }
            defaultOpen={false}
          >
            {detail.brief ? <BriefPanel brief={detail.brief} /> : <div className="text-xs text-slate-400">尚无需求简报</div>}
          </Collapsible>
        </div>

        {/* 右：版本历史 + 修改方式 */}
        <aside className="w-full shrink-0 space-y-3 lg:w-[340px]">
          {/* 修改方式 */}
          <div className="rounded-xl border border-slate-200 bg-white">
            <div className="border-b border-slate-100 px-3 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-sm font-semibold text-slate-800">
                  <IconSparkle size={14} /> 修改方式
                </span>
                {isViewingHistory && <span className="text-[11px] text-amber-700">查看历史版本时不可修改</span>}
              </div>
            </div>
            <div className="space-y-2.5 p-3">
              {/* 自然语言指令 */}
              <div>
                <label htmlFor="instruction-input" className="mb-1 block text-xs font-medium text-slate-600">
                  输入修改要求（一句话）
                </label>
                <div className="relative">
                  <textarea
                    id="instruction-input"
                    className={`${inputCls} resize-none pr-9 text-sm`}
                    rows={2}
                    maxLength={LIMITS.instructionMax}
                    value={instruction}
                    onChange={(e) => {
                      setInstruction(e.target.value.slice(0, LIMITS.instructionMax));
                      if (instructionClarify) setInstructionClarify(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        if (!instructionSending) void guardEditDraft(() => void sendInstruction());
                      }
                    }}
                    placeholder="例如：更正式一点 / 加上输出不超过 300 字的限制 / 把语气改得更有说服力"
                    disabled={isViewingHistory || instructionSending || quickBusy !== null || generating}
                    aria-describedby="instruction-hint"
                  />
                  <button
                    type="button"
                    className="absolute right-1.5 top-1.5 rounded-md bg-brand-600 p-1.5 text-white hover:bg-brand-700 disabled:opacity-40"
                    onClick={() => void guardEditDraft(() => void sendInstruction())}
                    disabled={!instruction.trim() || isViewingHistory || instructionSending || quickBusy !== null || generating}
                    aria-label="发送修改指令"
                    title="发送（Enter）"
                  >
                    {instructionSending ? (
                      <span className="block h-3.5 w-3.5 animate-spin rounded-full border-2 border-white border-t-transparent" />
                    ) : (
                      <IconSend size={14} />
                    )}
                  </button>
                </div>
                <div id="instruction-hint" className="mt-1 flex items-center justify-between text-[11px] text-slate-400">
                  <span>Enter 发送 · Shift+Enter 换行</span>
                  <span className={instruction.length > 180 ? "text-amber-600" : ""}>
                    {instruction.length}/{LIMITS.instructionMax}
                  </span>
                </div>

                {/* 澄清气泡 */}
                {instructionClarify && (
                  <div className="mt-2 rounded-xl border border-amber-200 bg-amber-50 p-2.5 animate-fade-in">
                    <div className="flex items-start gap-1.5 text-xs leading-relaxed text-amber-900">
                      <IconAlert size={14} className="mt-0.5 shrink-0" />
                      <div>
                        <span className="font-medium">AI 需要确认：</span>
                        {instructionClarify.question}
                        <span className="ml-1 text-amber-700/70">{`（第 ${instructionClarify.attempt}/2 次）`}</span>
                      </div>
                    </div>
                    {instructionClarify.attempt >= 2 ? (
                      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-amber-900">
                        <span>还是没太明白，可以换个说法，或直接手动编辑。</span>
                        <Button
                          size="sm"
                          variant="warning"
                          onClick={() => {
                            setInstructionClarify(null);
                            setInstruction("");
                            setEditor({ mode: "whole" });
                          }}
                        >
                          手动编辑
                        </Button>
                      </div>
                    ) : (
                      <div className="mt-2 space-y-1.5">
                        <textarea
                          className={`${inputCls} resize-none bg-white text-xs`}
                          rows={2}
                          maxLength={120}
                          value={clarifyDraft}
                          onChange={(e) => setClarifyDraft(e.target.value)}
                          placeholder="补充说明你的意思（例如：改成更正式的语气）"
                        />
                        <div className="flex justify-end gap-1.5">
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => {
                              setInstructionClarify(null);
                              setClarifyDraft("");
                            }}
                          >
                            放弃
                          </Button>
                          <Button
                            size="sm"
                            variant="primary"
                            loading={instructionSending}
                            onClick={() => void guardEditDraft(() => void sendClarifyReply())}
                            disabled={!clarifyDraft.trim()}
                          >
                            补充说明并重发
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {!instructionClarify && (
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {suggestedInstructions.map((s) => (
                      <button
                        key={s}
                        type="button"
                        className="rounded-full border border-slate-200 px-2 py-0.5 text-[11px] text-slate-600 hover:border-brand-300 hover:bg-brand-50 hover:text-brand-700 disabled:opacity-50"
                        onClick={() => {
                          setInstruction(s);
                        }}
                        disabled={isViewingHistory || instructionSending || generating}
                        title="点击填入，再按 Enter 发送"
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* 快捷操作 */}
              <div>
                <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1">
                  <span className="text-xs font-medium text-slate-600">快捷操作</span>
                  {selectedModules.size > 0 ? (
                    <span className="inline-flex items-center gap-1 text-[11px] text-brand-700">
                      {`将应用到所选 ${selectedModules.size} 个模块`}
                      <button type="button" className="underline hover:text-brand-900" onClick={() => setSelectedModules(new Set())}>
                        改回全部
                      </button>
                    </span>
                  ) : (
                    <span className="text-[11px] text-slate-400">作用于全部模块（可在左侧勾选模块限定范围）</span>
                  )}
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {QUICK_ACTIONS.map((qa) => {
                    const isBusy = quickBusy === qa.action;
                    const disabled = isViewingHistory || instructionSending || quickBusy !== null || generating;
                    if (qa.action === "translate") {
                      return (
                        <div key={qa.action} className="relative">
                          <button
                            type="button"
                            className="flex h-9 w-full items-center justify-center gap-1 rounded-lg border border-slate-200 bg-white px-2 text-xs font-medium text-slate-700 transition-colors hover:border-brand-300 hover:bg-brand-50 hover:text-brand-700 disabled:cursor-not-allowed disabled:opacity-50"
                            title={qa.hint}
                            disabled={disabled}
                            onClick={() => setTranslatePick((v) => !v)}
                            aria-expanded={translatePick}
                          >
                            {isBusy ? (
                              <span className="h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent" />
                            ) : null}
                            {qa.label}
                          </button>
                          {translatePick && (
                            <div className="absolute right-0 top-10 z-20 w-40 rounded-lg border border-slate-200 bg-white p-1.5 shadow-lg animate-fade-in">
                              <div className="px-1.5 pb-1 text-[10px] text-slate-400">
                                翻译为（当前 {displayVersion?.lang === "en" ? "English" : "简体中文"}）
                              </div>
                              <button
                                type="button"
                                className="block w-full rounded-md px-2 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-50"
                                onClick={() => {
                                  setTranslatePick(false);
                                  void guardEditDraft(() => void runQuick("translate", "en"));
                                }}
                                disabled={displayVersion?.lang === "en"}
                              >
                                English
                              </button>
                              <button
                                type="button"
                                className="block w-full rounded-md px-2 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-50"
                                onClick={() => {
                                  setTranslatePick(false);
                                  void guardEditDraft(() => void runQuick("translate", "zh-CN"));
                                }}
                                disabled={displayVersion?.lang === "zh-CN"}
                              >
                                简体中文
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    }
                    return (
                      <button
                        key={qa.action}
                        type="button"
                        className="flex h-9 w-full items-center justify-center gap-1 rounded-lg border border-slate-200 bg-white px-2 text-xs font-medium text-slate-700 transition-colors hover:border-brand-300 hover:bg-brand-50 hover:text-brand-700 disabled:cursor-not-allowed disabled:opacity-50"
                        title={`${qa.hint}${selectedModules.size > 0 ? `（作用于所选 ${selectedModules.size} 个模块）` : ""}`}
                        disabled={disabled}
                        onClick={() => void guardEditDraft(() => void runQuick(qa.action))}
                      >
                        {isBusy && <span className="h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent" />}
                        {isBusy ? `${qa.label}中…` : qa.label}
                      </button>
                    );
                  })}
                </div>
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                  <span>快捷操作只修改提示词文本，每次成功都会生成新版本。</span>
                </div>
                {session.searchEnabled && (
                  <label className="mt-1.5 inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-500">
                    <input
                      type="checkbox"
                      className="h-3.5 w-3.5 rounded border-slate-300 text-brand-600"
                      checked={noSearchThisEdit}
                      onChange={(e) => setNoSearchThisEdit(e.target.checked)}
                    />
                    这次修改不联网（仅本次生效）
                  </label>
                )}
                {(quickBusy || instructionSending) && (
                  <div className="mt-2 flex items-center justify-between gap-2 rounded-lg bg-brand-50 px-2.5 py-1.5 text-xs text-brand-800">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-3 w-3 animate-spin rounded-full border-2 border-brand-600 border-t-transparent" />{" "}
                      {quickBusy ? `正在${QUICK_ACTIONS.find((q) => q.action === quickBusy)?.label ?? "修改"}…` : "正在按你的要求修改…"}
                    </span>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* 版本时间线 */}
          <VersionTimeline
            versions={detail.versions}
            currentVersionId={session.currentVersionId}
            viewingVersionId={viewingVersionId}
            viewingVersion={viewedVersion}
            busy={generating || restoreBusy || quickBusy !== null || instructionSending}
            onViewLatest={viewLatest}
            onViewVersion={(id) => void viewVersion(id)}
            onComparePrev={(id) => {
              const v = detail.versions.find((x) => x.id === id);
              const prev = detail.versions.find((x) => x.versionNo === (v?.versionNo ?? 1) - 1);
              setCompareInit({ base: prev?.id ?? null, target: id });
            }}
            onRestore={(v) => void restore(v)}
            onRun={(versionId) => openRun(versionId)}
            onOpenList={() => navigate(`/s/${session.id}?view=versions`)}
          />
        </aside>
      </div>

      {/* 手动编辑弹窗 */}
      {editor && effectiveVersion && (
        <ManualEditorModal
          open={!!editor}
          sessionId={session.id}
          version={effectiveVersion}
          mode={editor.mode}
          moduleKey={editor.moduleKey}
          onClose={() => setEditor(null)}
          onSave={saveManualEdit}
        />
      )}

      {/* 对比弹窗 */}
      <CompareModal
        open={!!compareInit}
        sessionId={session.id}
        versions={detail.versions}
        initialBaseId={compareInit?.base ?? null}
        initialTargetId={compareInit?.target ?? null}
        onClose={() => setCompareInit(null)}
      />

      {/* 试跑面板 */}
      {runTarget && (
        <RunPanel
          open={!!runTarget}
          sessionId={session.id}
          versionId={runTarget.versionId}
          versionNo={runTarget.versionNo}
          versionContentMd={runTarget.contentMd}
          versionIncomplete={runTarget.incomplete}
          onClose={() => setRunTarget(null)}
        />
      )}

      {/* 保存到提示词库弹窗 */}
      <Modal
        open={saveOpen}
        onClose={() => (saveBusy ? null : setSaveOpen(false))}
        title={
          <span className="flex items-center gap-1.5">
            <IconStar size={16} /> 保存到提示词库
          </span>
        }
        size="md"
        footer={
          <>
            <Button onClick={() => setSaveOpen(false)} disabled={saveBusy}>
              取消
            </Button>
            <Button variant="primary" loading={saveBusy} onClick={() => void submitSaveToLibrary()}>
              保存
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <p className="text-xs leading-relaxed text-slate-500">
            将把当前版本 <span className="font-medium text-slate-700">v{displayVersion?.versionNo}</span> 的完整 8
            模块提示词保存到本地提示词库（{displayVersion ? charCount(displayVersion.contentMd) : 0}{" "}
            字）。之后可在「提示词库」中搜索、复用、编辑或打包成 Skill。
          </p>
          <div>
            <label htmlFor="lib-save-title" className="mb-1 block text-sm font-medium text-slate-700">
              标题 <span className="text-red-500">*</span>
            </label>
            <input
              id="lib-save-title"
              className={`${inputCls} text-sm`}
              value={saveTitle}
              maxLength={120}
              onChange={(e) => setSaveTitle(e.target.value)}
              placeholder="给这条提示词起个容易查找的名字"
              autoFocus
            />
            <div className="mt-0.5 text-right text-[11px] text-slate-400">{saveTitle.length} / 120</div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="lib-save-cat" className="mb-1 block text-sm font-medium text-slate-700">
                分类
              </label>
              <select id="lib-save-cat" className={inputCls} value={saveCategory} onChange={(e) => setSaveCategory(e.target.value)}>
                {(libCategoriesLocal.length > 0
                  ? libCategoriesLocal
                  : [
                      { id: "writing", label: "写作文案" },
                      { id: "general", label: "通用" },
                    ]
                ).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="lib-save-tags" className="mb-1 block text-sm font-medium text-slate-700">
                标签 <span className="font-normal text-slate-400">（逗号分隔，最多 8 个）</span>
              </label>
              <input
                id="lib-save-tags"
                className={`${inputCls} text-sm`}
                value={saveTags}
                onChange={(e) => setSaveTags(e.target.value)}
                placeholder="如：周报, 汇报, 职场"
              />
            </div>
          </div>
          {saveError && <Banner tone="error">{saveError}</Banner>}
        </div>
      </Modal>

      {/* 未保存编辑草稿提示 */}
      <ConfirmDialog
        open={showUnsavedPrompt}
        title="有未保存的手动编辑草稿"
        message="检测到当前版本有未保存的手动编辑草稿。AI 修改将基于已保存的最新版本执行；请先保存或放弃当前修改。"
        confirmText="放弃草稿并继续修改"
        cancelText="返回编辑器"
        onCancel={() => {
          setShowUnsavedPrompt(false);
          setEditor({ mode: "whole" });
        }}
        onConfirm={() => {
          setShowUnsavedPrompt(false);
          try {
            localStorage.removeItem(`pc.draft.edit.${session.id}`);
          } catch {}
          const fn = (window as any).__pcPending as (() => void) | undefined;
          (window as any).__pcPending = undefined;
          fn?.();
        }}
      />
    </div>
  );

  // 搜索开关（供提示条一键开启）
  async function toggleSearchOn() {
    try {
      const r = await api.setSessionSearch(session.id, true);
      if (r.warning) {
        toast.warning(r.warning.message, { actionLabel: "去配置搜索", onAction: () => useUiStore.getState().openSettings("search") });
      } else {
        toast.success("已开启联网搜索（后续生成/修改生效）");
      }
      await onReload(true);
    } catch (e) {
      toast.error(describeError(e).message);
    }
  }
}

export function BriefPanel({ brief }: { brief: Brief }) {
  const fieldRow = (label: string, v: { value?: string; source?: string } | undefined) => (
    <tr className="border-t border-slate-100 align-top">
      <td className="whitespace-nowrap px-2.5 py-1.5 text-slate-500">{label}</td>
      <td className="px-2.5 py-1.5 text-slate-800">{v?.value || <span className="text-slate-400">（未明确）</span>}</td>
      <td className="whitespace-nowrap px-2.5 py-1.5 text-right text-[11px] text-slate-400">{sourceLabel(v?.source)}</td>
    </tr>
  );
  return (
    <div className="space-y-3">
      <div className="rounded-lg bg-slate-50 px-3 py-2 text-xs leading-relaxed text-slate-600">
        <div>
          <span className="font-medium text-slate-700">任务类型：</span>
          {domainLabel(brief.task.domain)} / {actionLabel(brief.task.action)}（{brief.task.actionType}）
          {brief.task.subject ? ` · ${brief.task.subject}` : ""}
        </div>
        <div className="mt-0.5">
          <span className="font-medium text-slate-700">语言：</span>
          {brief.lang === "en" ? "English" : "简体中文"}
        </div>
        <div className="mt-0.5 break-words">
          <span className="font-medium text-slate-700">原始需求：</span>
          <span data-no-i18n>{brief.rawInput}</span>
        </div>
      </div>
      <div className="overflow-x-auto rounded-lg border border-slate-200">
        <table className="w-full min-w-[420px] text-left text-xs">
          <thead className="bg-slate-50 text-slate-500">
            <tr>
              <th className="px-2.5 py-1.5 font-medium">字段</th>
              <th className="px-2.5 py-1.5 font-medium">内容</th>
              <th className="px-2.5 py-1.5 text-right font-medium">来源</th>
            </tr>
          </thead>
          <tbody>
            {fieldRow("任务目标", brief.goal)}
            {fieldRow("目标读者", brief.audience)}
            {fieldRow("背景与素材", brief.background)}
            {fieldRow("输出格式", brief.outputFormat)}
            {fieldRow("语气风格", brief.toneStyle)}
            {fieldRow("篇幅", brief.length)}
          </tbody>
        </table>
      </div>
      <div>
        <div className="mb-1 text-xs font-semibold text-slate-700">约束与边界（{brief.constraints.length}）</div>
        <ul className="space-y-1">
          {brief.constraints.map((c, i) => (
            <li key={i} className="flex items-start gap-1.5 rounded-lg border border-slate-100 px-2.5 py-1.5 text-xs text-slate-700">
              <span className="mt-0.5 shrink-0 rounded bg-slate-100 px-1 py-0.5 text-[10px] text-slate-500">
                {c.hard ? "硬约束" : "建议"}
              </span>
              <span className="min-w-0 flex-1 break-words">{c.value}</span>
              <span className="shrink-0 text-[10px] text-slate-400">{sourceLabel(c.source)}</span>
            </li>
          ))}
        </ul>
      </div>
      <div>
        <div className="mb-1 text-xs font-semibold text-slate-700">假设清单（按默认处理）</div>
        {brief.assumptions.length === 0 ? (
          <div className="text-xs text-slate-400">无（所有关键信息已确认）</div>
        ) : (
          <ul className="list-disc space-y-0.5 pl-4 text-xs leading-relaxed text-amber-800">
            {brief.assumptions.map((a, i) => (
              <li key={i} className="break-words">
                {a}
              </li>
            ))}
          </ul>
        )}
      </div>
      {brief.openQuestions.length > 0 && (
        <div>
          <div className="mb-1 text-xs font-semibold text-slate-700">未确认但不影响生成的信息</div>
          <ul className="list-disc space-y-0.5 pl-4 text-xs leading-relaxed text-slate-600">
            {brief.openQuestions.map((q, i) => (
              <li key={i} className="break-words">
                {q}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function sourceLabel(s?: string): string {
  return ({ user: "原文", answer: "回答", inferred: "推断", default: "默认" } as Record<string, string>)[s ?? ""] ?? "—";
}
function domainLabel(d: string): string {
  return (
    (
      {
        writing: "写作",
        coding: "编程",
        analysis: "分析",
        design: "设计",
        translation: "翻译",
        learning: "学习",
        business: "商业",
        daily: "日常",
        other: "其他",
      } as Record<string, string>
    )[d] ?? d
  );
}
function actionLabel(a: string): string {
  return (
    (
      {
        create: "生成",
        rewrite: "改写",
        summarize: "总结",
        translate: "翻译",
        optimize: "优化",
        analyze: "分析",
        brainstorm: "头脑风暴",
        plan: "计划",
        explain: "解释",
        other: "其他",
      } as Record<string, string>
    )[a] ?? a
  );
}
