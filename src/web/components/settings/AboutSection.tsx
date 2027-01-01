/** 资源与关于：版本信息、数据目录说明、参考资源导航（F14） */
import { useEffect, useState } from "react";
import { usePrefs, nextTheme } from "../../lib/prefs";
import { useI18n } from "../../lib/i18n";
import { IconGlobe } from "../Icons";
import { api } from "../../lib/api";
import { ReferenceLinksPanel } from "../ReferenceLinks";
import { Banner } from "../common";
import { IconInfo, IconShield, IconBook, IconRefresh, IconDownload, IconPlay } from "../Icons";
import { Button } from "../common";
import { toast, useUiStore } from "../../lib/uiStore";

export function AboutSection() {
  const [health, setHealth] = useState<{
    version: string;
    mockLlm: boolean;
    mockSearch: boolean;
    portable?: boolean;
    portableDir?: string | null;
    dataDir?: string;
  } | null>(null);
  const theme = usePrefs((st) => st.theme);
  const setTheme = usePrefs((st) => st.setTheme);
  const i18n = useI18n();
  const tr = i18n.tr;
  const openHelp = useUiStore((s) => s.openHelp);
  const openTour = useUiStore((s) => s.openTour);
  const [err, setErr] = useState<string | null>(null);
  const [upd, setUpd] = useState<any>(null);
  const [updBusy, setUpdBusy] = useState(false);
  const desktop = (typeof window !== "undefined" ? (window as any).promptcraft?.desktop : false) ? (window as any).promptcraft : null;

  useEffect(() => {
    // 桌面端：订阅自动更新状态（安装版 + 已配置更新源时由主进程推送）
    if (desktop?.onUpdateStatus) {
      let off: (() => void) | undefined;
      try {
        desktop
          .updateStatus?.()
          .then((s: any) => setUpd(s))
          .catch(() => {});
        off = desktop.onUpdateStatus((s: any) => setUpd(s));
      } catch {
        /* ignore */
      }
      return () => {
        try {
          off?.();
        } catch {
          /* ignore */
        }
      };
    }
  }, [desktop]);

  const checkUpdate = async () => {
    if (!desktop?.updateCheck) {
      toast.info("自动更新仅在 Windows 安装版中可用；开发模式/浏览器访问请手动下载新版本安装包。");
      return;
    }
    setUpdBusy(true);
    try {
      const s = await desktop.updateCheck();
      setUpd(s);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setUpdBusy(false);
    }
  };

  const installUpdate = async () => {
    try {
      await desktop?.updateInstall?.();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };

  useEffect(() => {
    api
      .health()
      .then((h) => setHealth(h))
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)));
  }, []);

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-4">
        <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-brand-600 text-white">
          <IconBook size={22} />
        </span>
        <div>
          <div className="text-[15px] font-semibold text-slate-900">提示词工坊 PromptCraft</div>
          <div className="text-xs text-slate-500">
            {health ? `版本 v${health.version} · 服务运行正常（${health.version}）` : err ? "版本 · 服务状态未知" : "版本"}
          </div>
          <div className="mt-0.5 text-xs text-slate-400">
            本地优先的 AI 提示词工作台：需求 → 追问 → 固定 8 模块提示词 → 可回退修改 → 试跑验证
          </div>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <Button size="sm" icon={<IconRefresh size={13} />} loading={updBusy} onClick={() => void checkUpdate()}>
            检查更新
          </Button>
          {upd?.state === "downloaded" && (
            <Button size="sm" variant="primary" icon={<IconDownload size={13} />} onClick={() => void installUpdate()}>
              重启安装 v{upd.version}
            </Button>
          )}
        </div>
      </div>
      {upd && (
        <div className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600" aria-live="polite">
          {upd.state === "disabled" && <span>{`自动更新：未启用（${upd.reason ?? "当前环境不支持"}）。`}</span>}
          {upd.state === "idle" && <span>{`自动更新：就绪（当前 v${upd.currentVersion || health?.version || "1.4.1"}）。`}</span>}
          {upd.state === "checking" && <span>自动更新：正在检查新版本…</span>}
          {upd.state === "not-available" && <span>{`自动更新：已是最新版本（v${upd.currentVersion}）。`}</span>}
          {upd.state === "available" && (
            <span>{`自动更新：发现新版本 v${upd.version}（当前 v${upd.currentVersion}），将弹窗提示下载。`}</span>
          )}
          {upd.state === "downloading" && <span>{`自动更新：正在下载 v${upd.version}… ${upd.percent ?? 0}%`}</span>}
          {upd.state === "downloaded" && (
            <span className="text-emerald-700">{`自动更新：v${upd.version} 已下载完成，点击右上角「重启安装」生效（数据不受影响）。`}</span>
          )}
          {upd.state === "error" && (
            <span className="text-amber-700">{`自动更新：检查失败（${upd.message}），可稍后重试或手动下载。`}</span>
          )}
        </div>
      )}

      {err && <Banner tone="warning">无法读取本地服务状态：{err}</Banner>}
      {health?.mockLlm && (
        <Banner tone="warning">
          当前运行在离线演示（Mock）模式：模型调用由内置模拟实现返回，不访问任何真实 AI 服务。适合体验完整流程与验收测试。
        </Banner>
      )}
      {health?.mockSearch && <Banner tone="info">当前搜索也运行在 Mock 模式：联网搜索返回示例资料，不发起真实网络请求。</Banner>}
      {health?.portable && (
        <Banner tone="info">
          <b>免安装（便携）版：</b>
          {tr("数据保存在程序目录的")}
          <code className="rounded bg-white/70 px-1">{health.dataDir || "PromptCraft-Data"}</code>
          {tr("，复制整个文件夹即可迁移或带走；若程序目录不可写会自动回退到")}
          <code className="rounded bg-white/70 px-1">%APPDATA%\PromptCraft-Portable</code>
          {tr("。免安装版不支持自动更新，请手动下载新版本；如需自动更新与开始菜单快捷方式，请改用安装版。")}
        </Banner>
      )}

      <div className="rounded-xl border border-slate-200 bg-white p-3 text-sm">
        <div className="mb-2 flex items-center gap-1.5 font-medium text-slate-700">
          <IconShield size={15} /> 数据与隐私
        </div>
        <ul className="list-disc space-y-1.5 pl-5 text-xs leading-relaxed text-slate-600">
          <li>
            {tr("会话、版本、需求简报、调用日志、API Key 密文都保存在本机数据目录：")}
            <code className="rounded bg-slate-100 px-1">%APPDATA%\PromptCraft\data\</code>
            {tr("（或安装时自定义的 DATA_DIR）。")}
          </li>
          <li>
            模型 API Key 与搜索 API Key 使用系统加密（Windows DPAPI / 本机密钥）保存，界面与接口只返回掩码，日志不记录 Key 与提示词正文。
          </li>
          <li>只有在你发起分析、生成、修改、搜索或试跑时，才会把必要内容发送给你自己配置的模型/搜索服务商；费用由你与服务商结算。</li>
          <li>卸载默认保留用户数据；如需彻底清理，请卸载后手动删除数据目录。</li>
          <li>
            {tr("数据库为单文件")} <code className="rounded bg-slate-100 px-1">app.db</code>
            {tr("（WAL 模式含 -wal/-shm），备份时请先退出应用并复制整个 data 目录。")}
          </li>
          <li>
            {tr("免安装（便携）版的数据默认位于程序所在目录（")}
            <code className="rounded bg-slate-100 px-1">PromptCraft-Data</code>、
            <code className="rounded bg-slate-100 px-1">PromptCraft-UserData</code>
            {tr("），与安装版数据目录相互独立；可在「数据与维护」用备份/恢复在两者之间迁移。")}
          </li>
        </ul>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-3 text-sm">
        <div className="mb-2 flex items-center gap-1.5 font-medium text-slate-700">
          <IconGlobe size={15} /> 外观与语言
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
          <span>{`当前主题：${tr(theme === "dark" ? "深色" : theme === "light" ? "浅色" : "跟随系统")}`}</span>
          <button
            type="button"
            className="rounded-lg border border-slate-300 px-2.5 py-1 text-[11px] hover:bg-slate-50"
            onClick={() => setTheme(nextTheme(theme))}
          >
            {tr("切换主题（浅色 → 深色 → 跟随系统）")}
          </button>
          <button
            type="button"
            className="rounded-lg border border-slate-300 px-2.5 py-1 text-[11px] hover:bg-slate-50"
            onClick={() => i18n.setLang(i18n.lang === "en" ? "zh-CN" : "en")}
          >
            {i18n.lang === "en" ? "Switch to English UI" : "切换到中文界面"}
          </button>
        </div>
        <p className="mt-1 text-[11px] text-slate-400">
          {tr("外观设置对全部页面生效并记录在本机；English 覆盖整页界面，用户内容保持原文。")}
        </p>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-3 text-sm">
        <div className="mb-2 flex items-center gap-1.5 font-medium text-slate-700">
          <IconInfo size={15} /> {tr("v1.4 与 v1.2 增强")}
        </div>
        <div className="space-y-1.5 text-xs leading-relaxed text-slate-600">
          <p>
            <b>{tr("使用帮助与引导：")}</b>{" "}
            {tr(
              "首次启动的多步新手引导（可跳过、可重看），顶部与「资源与关于」提供帮助中心（快速上手、8 模块、修改与版本、词库与 Skill、模型与搜索、数据隐私、快捷键、常见问题）。",
            )}
          </p>
          <p>
            <b>{tr("中英文切换一致性：")}</b>{" "}
            {tr(
              "运行时 DOM 翻译引擎重写（模板匹配、属性与下拉项、页面标题），词典 2200+ 条；界面与内置帮助全量切换，用户内容与抓取内容保持原文。",
            )}
          </p>
          <p>
            <b>{tr("内置提示词库扩充：")}</b>{" "}
            {tr(
              "新增 150 条精编模板（10 大分类各 15 条，带摘要与质量分），加上 10 条示例与开源语料合计 600+ 条；词库页新增按分类浏览与条目数量。",
            )}
          </p>
          <p>
            <b>{tr("词库检索与维护：")}</b>{" "}
            {tr("SQLite FTS5 全文索引（trigram）与关键词检索双引擎；支持批量收藏/删除、标签重命名、重复内容清理、按条件删除。")}
          </p>
          <p>
            <b>{tr("抓取与试跑对比：")}</b>{" "}
            {tr("遵守 robots.txt、增量抓取、可配置并发；同一版本多模型并排试跑（最多 5 个 × 3 次）与版本语义化变更摘要。")}
          </p>
          <p>
            <b>{tr("安全与交付：")}</b>{" "}
            {tr("对外 API Key 支持过期时间、端点范围与一键轮换；「数据与维护」提供脱敏备份/恢复、数据库快照、诊断信息与最近日志。")}
          </p>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-3 text-sm">
        <div className="mb-2 flex items-center gap-1.5 font-medium text-slate-700">
          <IconInfo size={15} /> {tr("v1.1 新增：提示词库与 Skill 工坊")}
        </div>
        <div className="space-y-2 text-xs leading-relaxed text-slate-600">
          <p>
            <b>{tr("保存提示词：")}</b>{" "}
            {tr("结果页工具栏点「保存到提示词库」；首页右上角「提示词库」集中管理（搜索/分类/标签/收藏/导入导出/去重）。")}
          </p>
          <p>
            <b>{tr("抓取外部提示词：")}</b>{" "}
            {tr(
              "「Skill 工坊」内置离线语料（150 条精编模板 + 开源语料）、AiShort、ChatGPT-Shortcut、Best Chinese Prompt、Awesome ChatGPT Prompts，可一键限量抓取；也可新增自定义 https 数据源。",
            )}
          </p>
          <p>
            <b>{tr("制作 Skill：")}</b>{" "}
            {tr(
              "在 Skill 工坊第 2 步按分类/来源/关键词挑选提示词，生成 SKILL.md + prompts/ + manifest.json + ZIP，可下载后放入支持 Skill 的 AI 工具使用。",
            )}
          </p>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-3 text-sm">
        <div className="mb-2 flex items-center gap-1.5 font-medium text-slate-700">
          <IconInfo size={15} /> {tr("使用帮助与引导")}
        </div>
        <p className="text-xs leading-relaxed text-slate-600">
          {tr(
            "帮助中心汇总了快速上手、8 模块结构、修改与版本对比、提示词库、Skill 工坊、模型与搜索、数据与隐私、快捷键与常见问题；新手引导可随时重看。",
          )}
        </p>
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          <Button size="sm" variant="primary" icon={<IconBook size={13} />} onClick={openHelp}>
            {tr("打开帮助中心")}
          </Button>
          <Button size="sm" icon={<IconPlay size={13} />} onClick={openTour}>
            {tr("重新查看引导")}
          </Button>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-3 text-sm">
        <div className="mb-2 flex items-center gap-1.5 font-medium text-slate-700">
          <IconInfo size={15} /> {tr("常见问题")}
        </div>
        <div className="space-y-2 text-xs leading-relaxed text-slate-600">
          <p>
            <b>{tr("没有 API Key 能用吗？")}</b>{" "}
            {tr("可以。默认使用内置离线引擎，分析、追问、生成、修改、试跑、提示词库与 Skill 工坊全部可用，不联网不产生费用。")}
          </p>
          <p>
            <b>{tr("联网搜索没有生效？")}</b>{" "}
            {tr(
              "需同时满足：会话级「联网搜索」开关为开 + 设置中存在一套「已启用」的搜索配置。搜索失败或为空不会阻断生成，会写入版本警告。",
            )}
          </p>
          <p>
            <b>{tr("试跑会影响我的提示词吗？")}</b> {tr("不会。试跑记录独立保存在历史中，不修改任何版本、不改变会话状态。")}
          </p>
          <p>
            <b>{tr("提示词被误改了？")}</b>{" "}
            {tr(
              "每次生成、修改、恢复都会产生新版本，可在版本时间线中查看、对比并恢复到任意历史版本；恢复同样会创建一个新版本，旧版本永不删除。",
            )}
          </p>
          <p>
            <b>{tr("数据存在哪里？")}</b>{" "}
            {tr("本机数据目录下的 app.db 单文件；可在「数据与维护」创建备份包，免安装版复制整个文件夹即可迁移。")}
          </p>
        </div>
      </div>

      <ReferenceLinksPanel />
    </div>
  );
}
