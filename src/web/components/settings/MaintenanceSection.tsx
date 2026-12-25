/** 数据与维护：完整备份导出、备份恢复、数据库快照、诊断信息、最近日志 */
import { useEffect, useRef, useState } from "react";
import { api, describeError } from "../../lib/api";
import { toast } from "../../lib/uiStore";
import { Banner, Button, CopyButton, Field, Spinner, inputCls } from "../common";
import { IconDownload, IconUpload, IconRefresh, IconShield, IconInfo, IconAlert, IconHistory } from "../Icons";
import { triggerDownload, formatBytes, relativeTime } from "../../lib/utils";

type Snap = { file: string; size: number; createdAt: string };

export function MaintenanceSection() {
  const [diag, setDiag] = useState<any | null>(null);
  const [snaps, setSnaps] = useState<Snap[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [logs, setLogs] = useState<{ lines: string[]; truncated: boolean; files: string[] } | null>(null);
  const [logOpen, setLogOpen] = useState(false);
  const [restoreText, setRestoreText] = useState("");
  const [restoreImportSessions, setRestoreImportSessions] = useState(false);
  const [restoreOpen, setRestoreOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const [d, s] = await Promise.all([api.getDiagnostics(), api.getSnapshots()]);
      setDiag(d);
      setSnaps(s.snapshots);
    } catch (e) {
      setError(describeError(e).message);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
  }, []);

  const exportBackup = async () => {
    setBusy("export");
    try {
      const res = await fetch("/api/backup/export?download=1");
      if (!res.ok) throw new Error("导出失败");
      triggerDownload(
        `promptcraft-backup-${new Date().toISOString().slice(0, 10)}.json`,
        await res.text(),
        "application/json;charset=utf-8",
      );
      toast.success("已导出完整备份（脱敏，不含任何 API Key）");
    } catch (e) {
      toast.error(describeError(e).message);
    } finally {
      setBusy(null);
    }
  };

  const makeSnapshot = async () => {
    if (busy) return;
    setBusy("snap");
    try {
      const r = await api.createSnapshot();
      setSnaps(r.snapshots);
      toast.success(`已创建数据库快照：${formatBytes(r.snapshot.size)}（位于数据目录 backups/）`);
    } catch (e) {
      toast.error(describeError(e).message);
    } finally {
      setBusy(null);
    }
  };

  const loadLogs = async () => {
    if (logOpen) {
      setLogOpen(false);
      return;
    }
    setLogOpen(true);
    try {
      const r = await api.getRecentLogs(300);
      setLogs(r);
    } catch (e) {
      toast.error(describeError(e).message);
      setLogOpen(false);
    }
  };

  const onPickBackupFile = async (file: File | null) => {
    if (!file) return;
    if (file.size > 24 * 1024 * 1024) {
      toast.error("备份文件过大（最多 24MB）");
      return;
    }
    try {
      setRestoreText(await file.text());
      setRestoreOpen(true);
    } catch {
      toast.error("读取文件失败");
    } finally {
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const doRestore = async () => {
    if (busy) return;
    let payload: any;
    try {
      payload = JSON.parse(restoreText);
    } catch {
      toast.error("备份内容不是合法 JSON");
      return;
    }
    setBusy("restore");
    try {
      const r = await api.restoreBackup(payload, restoreImportSessions);
      toast.success(
        `恢复完成：提示词库新增 ${r.library.added} 条（重复 ${r.library.duplicates}）` +
          (r.sessionsImported > 0 ? `，会话转存 ${r.sessionsImported} 条` : "") +
          `，抓取来源新增 ${r.crawlSources.added} 个，模型配置 ${r.settings.llmConfigs} 个，搜索配置 ${r.settings.searchConfigs} 个`,
      );
      setRestoreOpen(false);
      setRestoreText("");
      await load();
    } catch (e) {
      toast.error(describeError(e).message);
    } finally {
      setBusy(null);
    }
  };

  if (loading && !diag) {
    return (
      <div className="flex items-center gap-2 py-10 text-sm text-slate-500">
        <Spinner size={16} className="text-brand-600" /> 正在加载诊断信息…
      </div>
    );
  }
  if (!diag) return <Banner tone="error">{error ?? "加载失败"}</Banner>;

  const counts = diag.database?.counts ?? {};
  const stats: Array<{ key: string; label: string }> = [
    { key: "sessions", label: "会话" },
    { key: "versions", label: "提示词版本" },
    { key: "analyses", label: "分析记录" },
    { key: "searchRuns", label: "联网检索" },
    { key: "promptRuns", label: "试跑记录" },
    { key: "libraryItems", label: "词库条目" },
    { key: "crawlSources", label: "抓取来源" },
    { key: "skillPackages", label: "Skill 包" },
    { key: "apiCalls", label: "调用日志" },
  ];

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-[15px] font-semibold text-slate-900">数据备份、恢复与诊断</h3>
        <p className="mt-0.5 text-xs leading-relaxed text-slate-500">
          所有数据都在本机。这里可以导出/恢复脱敏备份、创建数据库快照、查看运行诊断与最近日志，便于迁移或排查问题。备份不包含任何 API
          Key、密钥密文与提示词正文以外无关的敏感信息。
        </p>
      </div>

      {error && <Banner tone="error">{error}</Banner>}

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white p-3">
          <div className="mb-1 flex items-center gap-1.5 text-sm font-medium text-slate-700">
            <IconDownload size={15} /> 完整备份（脱敏 JSON）
          </div>
          <p className="mb-2 text-[11px] leading-relaxed text-slate-500">
            包含会话与全部版本、需求简报、试跑回答、提示词库、自定义抓取来源、模型/搜索配置（不含 Key）。适合迁移到新机器后补 Key 使用。
          </p>
          <div className="flex flex-wrap gap-1.5">
            <Button
              size="sm"
              variant="primary"
              loading={busy === "export"}
              icon={<IconDownload size={13} />}
              onClick={() => void exportBackup()}
            >
              导出备份 JSON
            </Button>
            <Button size="sm" icon={<IconUpload size={13} />} onClick={() => setRestoreOpen(true)}>
              从备份恢复…
            </Button>
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3">
          <div className="mb-1 flex items-center gap-1.5 text-sm font-medium text-slate-700">
            <IconHistory size={15} /> 数据库快照（一致性副本）
          </div>
          <p className="mb-2 text-[11px] leading-relaxed text-slate-500">
            通过 SQLite VACUUM INTO 生成 app.db 的一致性副本，保存在数据目录 backups/ 下（自动保留最近 10 份）。可在异常后手动替换 app.db
            恢复。
          </p>
          <div className="flex flex-wrap gap-1.5">
            <Button
              size="sm"
              variant="primary"
              loading={busy === "snap"}
              icon={<IconRefresh size={13} />}
              onClick={() => void makeSnapshot()}
            >
              立即创建快照
            </Button>
            <Button size="sm" onClick={() => void load()} disabled={!!busy}>
              刷新状态
            </Button>
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-sm font-medium text-slate-700">
            <IconShield size={15} /> 运行诊断（脱敏）
          </div>
          <div className="flex flex-wrap gap-1.5">
            <CopyButton text={JSON.stringify(diag, null, 2)} label="复制诊断 JSON" />
            <Button size="sm" icon={<IconInfo size={13} />} onClick={() => void loadLogs()}>
              {logOpen ? "收起最近日志" : "查看最近日志"}
            </Button>
          </div>
        </div>
        <div className="grid gap-2 text-xs sm:grid-cols-2">
          <div className="rounded-lg bg-slate-50 p-2.5 leading-relaxed">
            <div className="font-medium text-slate-700">应用与系统</div>
            <div className="mt-1 space-y-0.5 text-slate-500">
              <div>
                版本：{diag.app.version} · {diag.app.platform} {diag.app.arch}
              </div>
              <div>
                Node：{diag.app.node}
                {diag.app.electron ? ` · Electron ${diag.app.electron}` : ""}
              </div>
              <div>系统：{diag.app.osRelease}</div>
              <div>
                内存：可用 {diag.app.freeMemMB} MB / 共 {diag.app.totalMemMB} MB · CPU {diag.app.cpus} 核
              </div>
              <div>运行时长：{Math.floor(diag.app.uptimeSec / 60)} 分钟</div>
            </div>
          </div>
          <div className="rounded-lg bg-slate-50 p-2.5 leading-relaxed">
            <div className="font-medium text-slate-700">服务与数据库</div>
            <div className="mt-1 space-y-0.5 text-slate-500">
              <div>
                监听：{diag.config.host}:{diag.config.port} · 日志级别 {diag.config.logLevel}
              </div>
              <div>
                数据目录：<span className="break-all font-mono text-[11px]">{diag.config.dataDir}</span>
              </div>
              <div>
                模式：Mock 模型 {diag.config.mockLlm ? "开" : "关"} · Mock 搜索 {diag.config.mockSearch ? "开" : "关"}
              </div>
              <div>
                数据库：schema v{diag.database.userVersion} · 全文索引 {diag.database.ftsReady ? "可用" : "回退 LIKE"} ·{" "}
                {formatBytes(diag.database.sizeBytes)}
              </div>
              <div>
                完整性检查：
                <span className={diag.database.integrity === "ok" ? "text-emerald-700" : "text-amber-700"}>{diag.database.integrity}</span>
              </div>
              <div>
                日志：{diag.files.logs.length} 个文件 · {formatBytes(diag.files.logSizeBytes)} · Skill 目录 {diag.files.skillFiles} 项
              </div>
            </div>
          </div>
        </div>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {stats.map((s) => (
            <span key={s.key} className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-600">
              {s.label} <strong className="text-slate-900">{counts[s.key] ?? 0}</strong>
            </span>
          ))}
        </div>
        {Array.isArray(diag.apiStats?.errorCodes) && diag.apiStats.errorCodes.length > 0 && (
          <div className="mt-2 text-[11px] text-slate-500">
            错误码统计：{diag.apiStats.errorCodes.map((e: any) => `${e.code}×${e.count}`).join("、")}
          </div>
        )}
        {logOpen && (
          <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50 p-2">
            {logs ? (
              <>
                <div className="mb-1 text-[11px] text-slate-500">
                  文件：{logs.files.join("、") || "无"} · 最多展示 300 行{logs.truncated ? "（已截断）" : ""}
                </div>
                <pre className="max-h-56 overflow-y-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-slate-600">
                  {logs.lines.slice(-300).join("\n") || "（暂无日志）"}
                </pre>
              </>
            ) : (
              <div className="flex items-center gap-1.5 py-2 text-xs text-slate-500">
                <Spinner size={12} className="text-brand-600" /> 读取日志…
              </div>
            )}
          </div>
        )}
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-3">
        <div className="mb-1.5 flex items-center gap-1.5 text-sm font-medium text-slate-700">
          <IconHistory size={15} /> 已创建的快照（{snaps.length}）
        </div>
        {snaps.length === 0 ? (
          <div className="text-xs text-slate-400">还没有快照。点击上方「立即创建快照」生成第一份。</div>
        ) : (
          <ul className="space-y-1 text-xs text-slate-600">
            {snaps.map((s) => (
              <li key={s.file} className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-[11px] text-slate-500">{s.file.split(/[\\/]/).pop()}</span>
                <span className="text-slate-400">{relativeTime(s.createdAt)}</span>
                <span className="text-slate-500">{formatBytes(s.size)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* 恢复弹窗（用 Modal 简化：复用 common 的 Modal 需引入） */}
      <RestoreModal
        open={restoreOpen}
        text={restoreText}
        setText={setRestoreText}
        importSessions={restoreImportSessions}
        setImportSessions={setRestoreImportSessions}
        busy={busy === "restore"}
        fileRef={fileRef}
        onPickFile={onPickBackupFile}
        onClose={() => {
          if (!busy) {
            setRestoreOpen(false);
            setRestoreText("");
          }
        }}
        onConfirm={() => void doRestore()}
      />
    </div>
  );
}

import { Modal } from "../common";

function RestoreModal({
  open,
  text,
  setText,
  importSessions,
  setImportSessions,
  busy,
  fileRef,
  onPickFile,
  onClose,
  onConfirm,
}: {
  open: boolean;
  text: string;
  setText: (v: string) => void;
  importSessions: boolean;
  setImportSessions: (v: boolean) => void;
  busy: boolean;
  fileRef: React.RefObject<HTMLInputElement | null>;
  onPickFile: (f: File | null) => void;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={
        <span className="flex items-center gap-1.5">
          <IconUpload size={16} /> 从备份恢复
        </span>
      }
      size="lg"
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" loading={busy} onClick={onConfirm} disabled={!text.trim()}>
            开始恢复
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Banner tone="warning">
          <span className="inline-flex items-start gap-1.5">
            <IconAlert size={14} className="mt-0.5 shrink-0" /> 恢复不会删除现有数据：提示词库按内容去重只新增、抓取来源按 URL
            去重只新增、模型/搜索配置同名同地址已存在则跳过（不会写入任何 Key）。
          </span>
        </Banner>
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={(e) => onPickFile(e.target.files?.[0] ?? null)}
          />
          <Button size="sm" icon={<IconUpload size={14} />} onClick={() => fileRef.current?.click()} disabled={busy}>
            选择备份 JSON 文件
          </Button>
          <span className="text-[11px] text-slate-400">或直接把本应用导出的备份内容粘贴到下方</span>
        </div>
        <Field label="备份 JSON 内容" required>
          <textarea
            className={`${inputCls} min-h-[200px] resize-y font-mono text-xs leading-relaxed`}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder='{"format":"promptcraft-backup","formatVersion":1,...}'
            aria-label="备份 JSON 内容"
            disabled={busy}
          />
        </Field>
        <label className="flex items-start gap-2 text-xs text-slate-700">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 rounded border-slate-300 text-brand-600"
            checked={importSessions}
            onChange={(e) => setImportSessions(e.target.checked)}
            disabled={busy}
          />
          <span>同时把备份中的历史会话（每个会话取最终版本正文）作为提示词库条目导入（不会重建会话或覆盖现有会话）</span>
        </label>
        <div className="text-[11px] text-slate-400">
          恢复完成后会提示新增/重复/跳过数量；如备份文件来自旧版本缺少必要字段会给出具体错误。
        </div>
      </div>
    </Modal>
  );
}
