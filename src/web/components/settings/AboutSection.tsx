/** 资源与关于：版本信息、数据目录说明、参考资源导航（F14） */
import { useEffect, useState } from "react";
import { usePrefs, nextTheme } from "../../lib/prefs";
import { useI18n } from "../../lib/i18n";
import { IconGlobe } from "../Icons";
import { api } from "../../lib/api";
import { ReferenceLinksPanel } from "../ReferenceLinks";
import { Banner } from "../common";
import { IconInfo, IconShield, IconBook, IconRefresh, IconDownload } from "../Icons";
import { Button } from "../common";
import { toast } from "../../lib/uiStore";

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
            版本 v1.3.0{health ? ` · 服务运行正常（${health.version}）` : err ? ` · 服务状态未知` : ""}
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
          {upd.state === "disabled" && <span>自动更新：未启用（{upd.reason ?? "当前环境不支持"}）。</span>}
          {upd.state === "idle" && <span>自动更新：就绪（当前 v{upd.currentVersion || health?.version || "1.2.0"}）。</span>}
          {upd.state === "checking" && <span>自动更新：正在检查新版本…</span>}
          {upd.state === "not-available" && <span>自动更新：已是最新版本（v{upd.currentVersion}）。</span>}
          {upd.state === "available" && (
            <span>
              自动更新：发现新版本 v{upd.version}（当前 v{upd.currentVersion}），将弹窗提示下载。
            </span>
          )}
          {upd.state === "downloading" && (
            <span>
              自动更新：正在下载 v{upd.version}… {upd.percent ?? 0}%
            </span>
          )}
          {upd.state === "downloaded" && (
            <span className="text-emerald-700">自动更新：v{upd.version} 已下载完成，点击右上角「重启安装」生效（数据不受影响）。</span>
          )}
          {upd.state === "error" && <span className="text-amber-700">自动更新：检查失败（{upd.message}），可稍后重试或手动下载。</span>}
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
          <b>免安装（便携）版：</b>数据保存在程序目录的{" "}
          <code className="rounded bg-white/70 px-1">{health.dataDir || "PromptCraft-Data"}</code>
          ，复制整个文件夹即可迁移或带走；若程序目录不可写会自动回退到{" "}
          <code className="rounded bg-white/70 px-1">%APPDATA%\PromptCraft-Portable</code>
          。免安装版不支持自动更新，请手动下载新版本；如需自动更新与开始菜单快捷方式，请改用安装版。
        </Banner>
      )}

      <div className="rounded-xl border border-slate-200 bg-white p-3 text-sm">
        <div className="mb-2 flex items-center gap-1.5 font-medium text-slate-700">
          <IconShield size={15} /> 数据与隐私
        </div>
        <ul className="list-disc space-y-1.5 pl-5 text-xs leading-relaxed text-slate-600">
          <li>
            会话、版本、需求简报、调用日志、API Key 密文都保存在本机数据目录：
            <code className="rounded bg-slate-100 px-1">%APPDATA%\PromptCraft\data\</code>（或安装时自定义的 DATA_DIR）。
          </li>
          <li>
            模型 API Key 与搜索 API Key 使用系统加密（Windows DPAPI / 本机密钥）保存，界面与接口只返回掩码，日志不记录 Key 与提示词正文。
          </li>
          <li>只有在你发起分析、生成、修改、搜索或试跑时，才会把必要内容发送给你自己配置的模型/搜索服务商；费用由你与服务商结算。</li>
          <li>卸载默认保留用户数据；如需彻底清理，请卸载后手动删除数据目录。</li>
          <li>
            数据库为单文件 <code className="rounded bg-slate-100 px-1">app.db</code>（WAL 模式含 -wal/-shm），备份时请先退出应用并复制整个
            data 目录。
          </li>
          <li>
            免安装（便携）版的数据默认位于程序所在目录（<code className="rounded bg-slate-100 px-1">PromptCraft-Data</code>、
            <code className="rounded bg-slate-100 px-1">PromptCraft-UserData</code>
            ），与安装版数据目录相互独立；可在「数据与维护」用备份/恢复在两者之间迁移。
          </li>
        </ul>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-3 text-sm">
        <div className="mb-2 flex items-center gap-1.5 font-medium text-slate-700">
          <IconGlobe size={15} /> 外观与语言
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
          <span>当前主题：{theme === "dark" ? "深色" : theme === "light" ? "浅色" : "跟随系统"}</span>
          <button
            type="button"
            className="rounded-lg border border-slate-300 px-2.5 py-1 text-[11px] hover:bg-slate-50"
            onClick={() => setTheme(nextTheme(theme))}
          >
            切换主题（浅色 → 深色 → 跟随系统）
          </button>
          <button
            type="button"
            className="rounded-lg border border-slate-300 px-2.5 py-1 text-[11px] hover:bg-slate-50"
            onClick={() => i18n.setLang(i18n.lang === "en" ? "zh-CN" : "en")}
          >
            {i18n.lang === "en" ? "切换到中文界面" : "Switch to English UI"}
          </button>
        </div>
        <p className="mt-1 text-[11px] text-slate-400">
          外观设置对全部页面生效并记录在本机；English 目前覆盖核心导航与设置分区，其余中文文案保持原样。
        </p>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-3 text-sm">
        <div className="mb-2 flex items-center gap-1.5 font-medium text-slate-700">
          <IconInfo size={15} /> v1.2 增强：更稳、更快、可诊断
        </div>
        <div className="space-y-1.5 text-xs leading-relaxed text-slate-600">
          <p>
            <b>词库检索：</b> SQLite FTS5 全文索引（trigram）与关键词检索双引擎；支持批量收藏/删除、标签重命名、重复内容清理、按条件删除。
          </p>
          <p>
            <b>抓取引擎：</b> 遵守 robots.txt、增量抓取（跳过已抓 URL）、可配置并发（1–5 页）、强制全量重抓。
          </p>
          <p>
            <b>试跑与对比：</b> 同一版本多模型并排试跑（最多 5 个 × 3 次）与版本语义化变更摘要（新增约束/示例/步骤/精简/语气变化等）。
          </p>
          <p>
            <b>安全与交付：</b> 对外 API Key
            支持过期时间、端点范围与一键轮换；设置新增「数据与维护」分区（脱敏备份/恢复、数据库快照、诊断信息与最近日志）。
          </p>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-3 text-sm">
        <div className="mb-2 flex items-center gap-1.5 font-medium text-slate-700">
          <IconInfo size={15} /> v1.1 新增：提示词库与 Skill 工坊
        </div>
        <div className="space-y-2 text-xs leading-relaxed text-slate-600">
          <p>
            <b>保存提示词：</b> 结果页工具栏点「保存到提示词库」；首页右上角「提示词库」集中管理（搜索/分类/标签/收藏/导入导出/去重）。
          </p>
          <p>
            <b>抓取外部提示词：</b> 「Skill 工坊」内置 AiShort、ChatGPT-Shortcut、Best Chinese Prompt、Awesome ChatGPT Prompts 与 54
            条离线语料，可一键限量抓取；也可新增自定义 https 数据源。
          </p>
          <p>
            <b>制作 Skill：</b> 在 Skill 工坊第 2 步按分类/来源/关键词挑选提示词，生成 SKILL.md + prompts/ + manifest.json +
            ZIP，可下载后放入支持 Skill 的 AI 工具使用。
          </p>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-3 text-sm">
        <div className="mb-2 flex items-center gap-1.5 font-medium text-slate-700">
          <IconInfo size={15} /> 常见问题
        </div>
        <div className="space-y-2 text-xs leading-relaxed text-slate-600">
          <p>
            <b>生成时提示"尚未配置模型"？</b> 前往"设置 → 模型"新增一套配置并测试连接；本地 Ollama 可不填 Key。
          </p>
          <p>
            <b>联网搜索没有生效？</b> 需同时满足：会话级"联网搜索"开关为开 +
            设置中存在一套"已启用"的搜索配置。搜索失败或为空不会阻断生成，会写入版本 warnings。
          </p>
          <p>
            <b>试跑会影响我的提示词吗？</b> 不会。试跑记录独立保存在历史中，不修改任何版本、不改变会话状态。
          </p>
          <p>
            <b>提示词被误改了？</b>{" "}
            每次生成/修改/恢复都会产生新版本，可在版本时间线中查看、对比并恢复到任意历史版本（恢复也会创建一个新版本，旧版本永不删除）。
          </p>
        </div>
      </div>

      <ReferenceLinksPanel />
    </div>
  );
}
