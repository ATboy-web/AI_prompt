/** 联网搜索设置（F15）*/
import { useEffect, useMemo, useState } from "react";
import type { SearchConfig, SearchPreset } from "../../../shared/types";
import { api, describeError } from "../../lib/api";
import { toast } from "../../lib/uiStore";
import { Banner, Button, Field, Spinner, inputCls } from "../common";
import { IconEye, IconEyeOff, IconPlus, IconRefresh, IconTrash, IconCheck } from "../Icons";
import { formatMs } from "../../lib/utils";

interface SearchForm {
  id: string | null;
  presetId: string;
  name: string;
  provider: "tavily" | "brave" | "serpapi" | "searxng" | "custom";
  baseUrl: string;
  apiKey: string;
  clearApiKey: boolean;
  maxResults: number;
  maxContextSources: number;
  depth: "basic" | "advanced";
  timeoutMs: number;
  monthlyLimit: number;
}

const EMPTY: SearchForm = {
  id: null,
  presetId: "tavily",
  name: "Tavily",
  provider: "tavily",
  baseUrl: "",
  apiKey: "",
  clearApiKey: false,
  maxResults: 5,
  maxContextSources: 6,
  depth: "basic",
  timeoutMs: 8000,
  monthlyLimit: 300,
};

export function SearchSection() {
  const [configs, setConfigs] = useState<SearchConfig[]>([]);
  const [presets, setPresets] = useState<SearchPreset[]>([]);
  const [maxConfigs, setMaxConfigs] = useState(3);
  const [usage, setUsage] = useState<{ calls: number; credits: number | null; limit: number }>({ calls: 0, credits: null, limit: 300 });
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState<SearchForm | null>(null);
  const [showKey, setShowKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
    latencyMs?: number;
    resultsCount?: number;
    errorCode?: string;
  } | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);

  const reload = async () => {
    setLoading(true);
    try {
      const r = await api.getSearchSettings();
      setConfigs(r.configs);
      setPresets(r.presets);
      setMaxConfigs(r.maxConfigs);
      setUsage(r.usageThisMonth);
    } catch (e) {
      toast.error(describeError(e).message);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void reload();
  }, []);

  const preset = useMemo(() => presets.find((p) => p.id === form?.presetId), [presets, form?.presetId]);

  const startCreate = () => {
    setForm({ ...EMPTY });
    setTestResult(null);
    setShowKey(false);
  };

  const startEdit = (c: SearchConfig) => {
    setForm({
      id: c.id,
      presetId: c.provider,
      name: c.name,
      provider: c.provider,
      baseUrl: c.baseUrl ?? "",
      apiKey: "",
      clearApiKey: false,
      maxResults: c.maxResults,
      maxContextSources: c.maxContextSources,
      depth: c.depth,
      timeoutMs: c.timeoutMs,
      monthlyLimit: c.monthlyLimit,
    });
    setTestResult(null);
    setShowKey(false);
  };

  const applyPreset = (id: string) => {
    const p = presets.find((x) => x.id === id);
    if (!p || !form) return;
    setForm({
      ...form,
      presetId: id,
      provider: p.id as SearchForm["provider"],
      name: p.name,
      baseUrl: p.baseUrl ?? "",
      monthlyLimit: p.defaultMonthlyLimit,
      depth: "basic",
    });
  };

  const validate = (f: SearchForm): string | null => {
    if (!f.name.trim()) return "请填写显示名称";
    const needsKey = f.provider === "tavily" || f.provider === "brave" || f.provider === "serpapi";
    const saved = f.id ? configs.find((c) => c.id === f.id) : null;
    if (needsKey && !f.apiKey.trim() && !f.clearApiKey && !saved?.hasKey) return `${f.provider} 需要填写 API Key`;
    if (f.provider === "searxng" || f.provider === "custom") {
      if (!f.baseUrl.trim()) return "请填写 Base URL";
      try {
        const u = new URL(f.baseUrl.trim());
        const local = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(u.hostname.toLowerCase());
        if (u.protocol !== "https:" && !(u.protocol === "http:" && local))
          return "Base URL 必须为 https://，或本机 http://localhost / http://127.0.0.1";
      } catch {
        return "Base URL 格式不正确";
      }
    }
    if (f.maxResults < 1 || f.maxResults > 8) return "每次结果数需为 1–8";
    if (f.maxContextSources < 1 || f.maxContextSources > 6) return "注入最大条数需为 1–6";
    if (f.timeoutMs < 5000 || f.timeoutMs > 20000) return "超时需在 5000–20000ms";
    if (f.monthlyLimit < 1 || f.monthlyLimit > 5000) return "每月调用上限需为 1–5000";
    return null;
  };

  const handleSave = async () => {
    if (!form) return;
    const err = validate(form);
    if (err) {
      toast.error(err);
      return;
    }
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        name: form.name.trim(),
        provider: form.provider,
        baseUrl: form.baseUrl.trim() || null,
        maxResults: form.maxResults,
        maxContextSources: form.maxContextSources,
        depth: form.depth,
        timeoutMs: form.timeoutMs,
        monthlyLimit: form.monthlyLimit,
      };
      if (form.clearApiKey) payload.clearApiKey = true;
      else if (form.apiKey.trim()) payload.apiKey = form.apiKey.trim();
      if (form.id) {
        await api.updateSearchConfig(form.id, payload);
        toast.success("已保存搜索配置修改");
      } else {
        const r = await api.createSearchConfig(payload);
        toast.success('已保存搜索配置；点击"设为启用"后生效');
        void r;
      }
      setForm(null);
      setTestResult(null);
      await reload();
    } catch (e) {
      toast.error(`保存失败：${describeError(e).message}`);
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    if (!form) return;
    const err = validate(form);
    if (err) {
      toast.error(err);
      return;
    }
    setTesting(true);
    setTestResult(null);
    try {
      const body: Record<string, unknown> = {
        provider: form.provider,
        baseUrl: form.baseUrl.trim() || null,
        apiKey: form.apiKey.trim() || undefined,
        maxResults: form.maxResults,
      };
      if (form.id) body.id = form.id;
      const r = await api.testSearch(body);
      setTestResult({
        ok: r.ok,
        message: r.ok ? `连接成功，命中 ${r.resultsCount} 条` : r.message,
        latencyMs: r.latencyMs,
        resultsCount: r.resultsCount,
        errorCode: r.errorCode,
      });
    } catch (e) {
      const d = describeError(e);
      setTestResult({ ok: false, message: d.message, errorCode: d.code });
    } finally {
      setTesting(false);
    }
  };

  const handleActivate = async (c: SearchConfig) => {
    try {
      await api.activateSearchConfig(c.id);
      toast.success(`已启用「${c.name}」`);
      await reload();
    } catch (e) {
      toast.error(describeError(e).message);
    }
  };

  const handleDelete = async (c: SearchConfig) => {
    if (deleting !== c.id) {
      setDeleting(c.id);
      setTimeout(() => setDeleting((cur) => (cur === c.id ? null : cur)), 4000);
      return;
    }
    try {
      await api.deleteSearchConfig(c.id);
      toast.success("已删除搜索配置");
      setDeleting(null);
      if (form?.id === c.id) setForm(null);
      await reload();
    } catch (e) {
      toast.error(describeError(e).message);
    }
  };

  if (loading && configs.length === 0) {
    return (
      <div className="flex items-center gap-2 py-10 text-sm text-slate-500">
        <Spinner size={16} className="text-brand-600" /> 正在加载搜索设置…
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-[15px] font-semibold text-slate-900">联网搜索配置（可选增强）</h3>
          <p className="mt-0.5 text-xs leading-relaxed text-slate-500">
            网络搜索默认关闭，由会话开关决定是否使用。最多保存 {maxConfigs} 套搜索配置，同一时间仅 1 套启用；搜索 Key
            同样加密存储、只显示掩码。
          </p>
        </div>
        <Button variant="primary" icon={<IconPlus size={15} />} onClick={startCreate} disabled={!!form || configs.length >= maxConfigs}>
          新增搜索配置
        </Button>
      </div>

      <div className="grid gap-2 sm:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-3">
          <div className="text-xs text-slate-500">本月搜索调用</div>
          <div className="mt-1 text-xl font-semibold text-slate-900">
            {usage.calls} <span className="text-xs font-normal text-slate-500">{`/ ${usage.limit} 次`}</span>
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3">
          <div className="text-xs text-slate-500">Credits 估算（供应商返回时）</div>
          <div className="mt-1 text-xl font-semibold text-slate-900">{usage.credits ?? "—"}</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3">
          <div className="text-xs text-slate-500">已启用配置</div>
          <div className="mt-1 truncate text-sm font-medium text-slate-900">{configs.find((c) => c.isActive)?.name ?? "未启用"}</div>
        </div>
      </div>

      {configs.length === 0 && !form && (
        <Banner tone="info">
          尚未配置搜索服务。开启会话级"联网搜索"时若无可用的启用配置，将自动跳过联网并继续生成（不阻断主流程）。可使用 Tavily / Brave Search
          / SerpAPI / 自建 SearXNG（需在实例 settings.yml 的 search.formats 加入 json）/ 自定义 JSON 搜索代理。
        </Banner>
      )}

      <div className="space-y-2">
        {configs.map((c) => (
          <div
            key={c.id}
            className={`rounded-xl border bg-white p-3 ${c.isActive ? "border-brand-200 ring-1 ring-brand-100" : "border-slate-200"}`}
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-medium text-slate-900">{c.name}</span>
                  {c.isActive && (
                    <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700">已启用</span>
                  )}
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-500">{c.provider}</span>
                  {c.provider === "tavily" && (
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-500">深度：{c.depth}</span>
                  )}
                </div>
                <div className="mt-1 break-all text-xs text-slate-500">
                  Base URL：<span className="font-mono text-slate-700">{c.baseUrl || "（内置默认域名）"}</span>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                  <span>
                    API Key：
                    {c.hasKey ? (
                      <span className="font-mono text-slate-700">{c.apiKeyMasked}</span>
                    ) : (
                      <span className="text-slate-400">未设置</span>
                    )}
                  </span>
                  <span>{`每次 ${c.maxResults} 条`}</span>
                  <span>{`注入最多 ${c.maxContextSources} 条`}</span>
                  <span>{`超时 ${c.timeoutMs}ms`}</span>
                  <span>{`月上限 ${c.monthlyLimit} 次`}</span>
                </div>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                {!c.isActive && (
                  <Button size="sm" variant="primary" icon={<IconCheck size={13} />} onClick={() => void handleActivate(c)}>
                    设为启用
                  </Button>
                )}
                <Button size="sm" onClick={() => startEdit(c)} disabled={!!form}>
                  编辑
                </Button>
                <Button
                  size="sm"
                  variant={deleting === c.id ? "danger" : "ghost"}
                  icon={<IconTrash size={13} />}
                  onClick={() => void handleDelete(c)}
                >
                  {deleting === c.id ? "确认删除？" : "删除"}
                </Button>
              </div>
            </div>
          </div>
        ))}
      </div>

      {form && (
        <div className="rounded-xl border border-brand-200 bg-white p-4 shadow-sm animate-fade-in">
          <div className="mb-3 flex items-center justify-between">
            <h4 className="text-sm font-semibold text-slate-900">{form.id ? `编辑搜索配置：${form.name}` : "新增搜索配置"}</h4>
            <button
              type="button"
              className="text-xs text-slate-500 hover:text-slate-800"
              onClick={() => {
                setForm(null);
                setTestResult(null);
              }}
            >
              收起
            </button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="搜索供应商" hint={preset?.note}>
              <select className={inputCls} value={form.presetId} onChange={(e) => applyPreset(e.target.value)} disabled={!!form.id}>
                {presets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="显示名称" required>
              <input
                className={inputCls}
                value={form.name}
                maxLength={30}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="如：Tavily"
              />
            </Field>
            {(form.provider === "searxng" ||
              form.provider === "custom" ||
              form.provider === "tavily" ||
              form.provider === "brave" ||
              form.provider === "serpapi") && (
              <Field
                label={form.provider === "searxng" || form.provider === "custom" ? "Base URL（必填）" : "Base URL（可选，留空使用默认）"}
                hint={
                  form.provider === "searxng"
                    ? "如 http://127.0.0.1:8080；仅支持 https:// 或本机 http://"
                    : form.provider === "custom"
                      ? "你的搜索代理地址；服务端将调用 POST {baseUrl}/search"
                      : undefined
                }
              >
                <input
                  className={`${inputCls} font-mono`}
                  value={form.baseUrl}
                  onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
                  placeholder={
                    form.provider === "searxng"
                      ? "http://127.0.0.1:8080"
                      : form.provider === "custom"
                        ? "https://your-search-proxy.example.com"
                        : ""
                  }
                />
              </Field>
            )}
            <Field
              label={form.provider === "searxng" || form.provider === "custom" ? "API Key（可选）" : "API Key（必填）"}
              hint={form.id ? "留空表示不修改已保存的 Key" : "加密存储于本机"}
            >
              <div className="flex gap-1.5">
                <div className="relative flex-1">
                  <input
                    className={`${inputCls} pr-9 font-mono`}
                    type={showKey ? "text" : "password"}
                    value={form.apiKey}
                    onChange={(e) => setForm({ ...form, apiKey: e.target.value, clearApiKey: false })}
                    placeholder={
                      form.id && configs.find((c) => c.id === form.id)?.hasKey
                        ? `已保存（${configs.find((c) => c.id === form.id)?.apiKeyMasked}）`
                        : "API Key"
                    }
                    autoComplete="off"
                  />
                  <button
                    type="button"
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-700"
                    onClick={() => setShowKey((v) => !v)}
                    aria-label={showKey ? "隐藏 Key" : "显示 Key"}
                  >
                    {showKey ? <IconEyeOff size={15} /> : <IconEye size={15} />}
                  </button>
                </div>
                {form.id && configs.find((c) => c.id === form.id)?.hasKey && (
                  <Button
                    size="sm"
                    variant={form.clearApiKey ? "danger" : "ghost"}
                    onClick={() => setForm({ ...form, clearApiKey: !form.clearApiKey, apiKey: "" })}
                  >
                    {form.clearApiKey ? "将清除" : "清除 Key"}
                  </Button>
                )}
              </div>
            </Field>
            <Field label="每次结果数（1–8）">
              <input
                className={inputCls}
                type="number"
                min={1}
                max={8}
                value={form.maxResults}
                onChange={(e) => setForm({ ...form, maxResults: Number(e.target.value) })}
              />
            </Field>
            <Field label="注入最大条数（1–6）">
              <input
                className={inputCls}
                type="number"
                min={1}
                max={6}
                value={form.maxContextSources}
                onChange={(e) => setForm({ ...form, maxContextSources: Number(e.target.value) })}
              />
            </Field>
            {form.provider === "tavily" && (
              <Field label="检索深度" hint="advanced 消耗更多 credit（以 Tavily 官方为准）">
                <select
                  className={inputCls}
                  value={form.depth}
                  onChange={(e) => setForm({ ...form, depth: e.target.value as "basic" | "advanced" })}
                >
                  <option value="basic">basic（默认）</option>
                  <option value="advanced">advanced</option>
                </select>
              </Field>
            )}
            <Field label="单次查询超时（5000–20000ms）">
              <input
                className={inputCls}
                type="number"
                step={500}
                min={5000}
                max={20000}
                value={form.timeoutMs}
                onChange={(e) => setForm({ ...form, timeoutMs: Number(e.target.value) })}
              />
            </Field>
            <Field label="每月调用上限（1–5000）" hint="达到上限后拒绝搜索（不发请求），不自动扣费">
              <input
                className={inputCls}
                type="number"
                min={1}
                max={5000}
                value={form.monthlyLimit}
                onChange={(e) => setForm({ ...form, monthlyLimit: Number(e.target.value) })}
              />
            </Field>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button onClick={() => void handleTest()} loading={testing} icon={<IconRefresh size={14} />}>
              测试搜索
            </Button>
            <span className="text-xs text-slate-400">使用固定查询词 test 做一次轻量检索；不写入会话记录</span>
          </div>
          {testResult && (
            <div className="mt-3">
              <Banner tone={testResult.ok ? "success" : "error"}>
                {testResult.ok
                  ? `${testResult.message}${testResult.latencyMs !== undefined ? ` · 耗时 ${formatMs(testResult.latencyMs)}` : ""}`
                  : `测试失败：${testResult.message}${testResult.errorCode ? `（${testResult.errorCode}）` : ""}`}
              </Banner>
            </div>
          )}
          <div className="mt-4 flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 pt-3">
            <Button
              onClick={() => {
                setForm(null);
                setTestResult(null);
              }}
            >
              取消
            </Button>
            <Button variant="primary" loading={saving} onClick={() => void handleSave()}>
              {form.id ? "保存修改" : "保存配置"}
            </Button>
          </div>
        </div>
      )}

      <p className="text-[11px] leading-relaxed text-slate-400">
        说明：开启联网搜索后，查询词与必要上下文会发送给你配置的搜索服务商；搜索结果作为"外部资料"注入生成/修改，失败或为空不阻断主流程并记录
        warning。默认不内置任何搜索账号。
      </p>
    </div>
  );
}
