/** 模型设置：供应商预设、API Key 掩码、测试连接、拉取模型列表、单价、默认配置（F12 / F16-A） */
import { useEffect, useMemo, useState } from "react";
import type { LlmConfig, ProviderPreset } from "../../../shared/types";
import { api, describeError } from "../../lib/api";
import { toast, useUiStore } from "../../lib/uiStore";
import { useI18n } from "../../lib/i18n";
import { Banner, Button, Field, Spinner, inputCls } from "../common";
import { IconEye, IconEyeOff, IconPlus, IconRefresh, IconTrash, IconCheck } from "../Icons";
import { formatMs } from "../../lib/utils";

interface FormState {
  id: string | null;
  presetId: string;
  name: string;
  providerType: "openai_compat" | "anthropic";
  baseUrl: string;
  model: string;
  apiKey: string;
  clearApiKey: boolean;
  temperature: string;
  maxTokens: string;
  disableThinking: boolean;
  extraHeadersText: string;
  pricingInput: string;
  pricingOutput: string;
  pricingCurrency: "CNY" | "USD";
  pricingEnabled: boolean;
}

const EMPTY_FORM: FormState = {
  id: null,
  presetId: "deepseek",
  name: "DeepSeek",
  providerType: "openai_compat",
  baseUrl: "https://api.deepseek.com",
  model: "deepseek-chat",
  apiKey: "",
  clearApiKey: false,
  temperature: "0.7",
  maxTokens: "4096",
  disableThinking: true,
  extraHeadersText: "",
  pricingInput: "",
  pricingOutput: "",
  pricingCurrency: "CNY",
  pricingEnabled: false,
};

export function ModelSection() {
  const { tr } = useI18n();
  const [configs, setConfigs] = useState<LlmConfig[]>([]);
  const [presets, setPresets] = useState<ProviderPreset[]>([]);
  const [maxConfigs, setMaxConfigs] = useState(5);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [showKey, setShowKey] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
    latencyMs?: number;
    errorCode?: string;
    streamSupported?: boolean | null;
  } | null>(null);
  const [savedModels, setSavedModels] = useState<string[]>([]);
  const [deleting, setDeleting] = useState<string | null>(null);

  const reload = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const r = await api.getSettings();
      setConfigs(r.configs);
      setPresets(r.presets);
      setMaxConfigs(r.maxConfigs);
    } catch (e) {
      const d = describeError(e);
      setLoadError(d.message);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void reload();
  }, []);

  const preset = useMemo(() => presets.find((p) => p.id === form?.presetId), [presets, form?.presetId]);
  const editing = form?.id ? (configs.find((c) => c.id === form.id) ?? null) : null;

  const startCreate = () => {
    const p = presets[0];
    setForm({
      ...EMPTY_FORM,
      presetId: p?.id ?? "custom",
      name: p?.name ?? "",
      providerType: p?.providerType ?? "openai_compat",
      baseUrl: p?.baseUrl ?? "",
      model: p?.models[0] ?? "",
    });
    setSavedModels([]);
    setTestResult(null);
    setShowKey(false);
    setAdvanced(false);
  };

  const startEdit = (c: LlmConfig) => {
    setForm({
      id: c.id,
      presetId: presets.find((p) => p.baseUrl === c.baseUrl && p.providerType === c.providerType)?.id ?? "custom",
      name: c.name,
      providerType: c.providerType,
      baseUrl: c.baseUrl,
      model: c.model,
      apiKey: "",
      clearApiKey: false,
      temperature: String(c.temperature),
      maxTokens: String(c.maxTokens),
      disableThinking: c.disableThinking,
      extraHeadersText: Object.entries(c.extraHeaders ?? {})
        .map(([k, v]) => `${k}: ${v}`)
        .join("\n"),
      pricingInput: c.pricing ? String(c.pricing.inputPerMillion) : "",
      pricingOutput: c.pricing ? String(c.pricing.outputPerMillion) : "",
      pricingCurrency: c.pricing?.currency ?? "CNY",
      pricingEnabled: !!c.pricing,
    });
    setSavedModels([]);
    setTestResult(null);
    setShowKey(false);
    setAdvanced(false);
  };

  const applyPreset = (presetId: string) => {
    const p = presets.find((x) => x.id === presetId);
    if (!p || !form) return;
    setForm({
      ...form,
      presetId,
      name: p.name,
      providerType: p.providerType,
      baseUrl: p.baseUrl,
      model: p.id === "custom" ? form.model : (p.models[0] ?? ""),
    });
  };

  const parseHeaders = (text: string): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const line of text.split(/\r?\n/)) {
      const idx = line.indexOf(":");
      if (idx <= 0) continue;
      const k = line.slice(0, idx).trim();
      const v = line.slice(idx + 1).trim();
      if (k) out[k] = v;
    }
    return out;
  };

  const validateForm = (f: FormState): string | null => {
    if (!f.name.trim()) return "请填写显示名称";
    if (f.name.trim().length > 30) return "显示名称最多 30 字";
    if (!f.baseUrl.trim()) return "请填写 Base URL";
    let url: URL;
    try {
      url = new URL(f.baseUrl.trim());
    } catch {
      return "Base URL 格式不正确";
    }
    const local = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname.toLowerCase());
    if (url.protocol !== "https:" && !(url.protocol === "http:" && local))
      return "Base URL 必须为 https://，或本机 http://localhost / http://127.0.0.1";
    if (url.username || url.password) return "Base URL 不能包含用户名密码";
    if (!f.model.trim()) return "请填写模型名称";
    const editingCfg = f.id ? configs.find((c) => c.id === f.id) : null;
    if (!editingCfg && !f.apiKey.trim() && !local) return "请填写 API Key（本机 Ollama 等本地服务可不填）";
    const temp = Number(f.temperature);
    if (!Number.isFinite(temp) || temp < 0 || temp > 1.5) return "temperature 需在 0–1.5 之间";
    const mt = Number(f.maxTokens);
    if (!Number.isInteger(mt) || mt < 512 || mt > 8192) return "max_tokens 需为 512–8192 的整数";
    if (f.pricingEnabled) {
      const a = Number(f.pricingInput),
        b = Number(f.pricingOutput);
      if (!Number.isFinite(a) || a < 0 || !Number.isFinite(b) || b < 0) return "单价需为非负数字";
    }
    return null;
  };

  const buildPayload = (f: FormState): Record<string, unknown> => {
    const payload: Record<string, unknown> = {
      name: f.name.trim(),
      providerType: f.providerType,
      baseUrl: f.baseUrl.trim(),
      model: f.model.trim(),
      temperature: Number(f.temperature),
      maxTokens: Number(f.maxTokens),
      disableThinking: f.disableThinking,
      extraHeaders: parseHeaders(f.extraHeadersText),
    };
    if (f.clearApiKey) payload.clearApiKey = true;
    else if (f.apiKey.trim()) payload.apiKey = f.apiKey.trim();
    return payload;
  };

  const handleTest = async () => {
    if (!form) return;
    const err = validateForm(form);
    if (err) {
      toast.error(err);
      return;
    }
    setTesting(true);
    setTestResult(null);
    try {
      // 未保存（或改动）使用 /api/settings/test 传完整参数；若已保存且未改 Key 则用 id
      const body: Record<string, unknown> = buildPayload(form);
      if (form.id) body.id = form.id;
      else body.id = "new";
      // 编辑且未输入新 Key：后端会用已保存 Key
      const r = await api.testModel(String(body.id ?? "new"), body);
      setTestResult({
        ok: r.ok,
        message: r.ok ? `连接成功（${r.model}）` : r.message,
        latencyMs: r.latencyMs,
        errorCode: r.errorCode,
        streamSupported: r.streamSupported,
      });
    } catch (e) {
      const d = describeError(e);
      setTestResult({ ok: false, message: d.message, errorCode: d.code });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    if (!form) return;
    const err = validateForm(form);
    if (err) {
      toast.error(err);
      return;
    }
    setSaving(true);
    try {
      const payload = buildPayload(form);
      let savedId = form.id;
      if (form.id) {
        await api.updateModel(form.id, payload);
        if (form.pricingEnabled) {
          await api.savePricing(form.id, {
            inputPerMillion: Number(form.pricingInput),
            outputPerMillion: Number(form.pricingOutput),
            currency: form.pricingCurrency,
          });
        } else {
          await api.savePricing(form.id, null);
        }
        toast.success("已保存修改");
      } else {
        const r = await api.createModel(payload);
        savedId = r.config.id;
        if (useUiStore.getState().autoContinueHome) {
          // 首页等待"未配置模型 → 保存后自动继续提交"：保存成功即收起设置抽屉
          setTimeout(() => useUiStore.getState().closeSettings(), 220);
        }
        if (form.pricingEnabled) {
          await api.savePricing(r.config.id, {
            inputPerMillion: Number(form.pricingInput),
            outputPerMillion: Number(form.pricingOutput),
            currency: form.pricingCurrency,
          });
        }
        toast.success("已保存模型配置");
      }
      setForm(null);
      setTestResult(null);
      await reload();
      void savedId;
    } catch (e) {
      const d = describeError(e);
      if (d.code === "LIMIT_REACHED") toast.error(d.message);
      else toast.error(`保存失败：${d.message}`);
    } finally {
      setSaving(false);
    }
  };

  const handleSetDefault = async (c: LlmConfig) => {
    try {
      await api.setDefaultModel(c.id);
      toast.success(`已将「${c.name}」设为默认模型`);
      await reload();
    } catch (e) {
      toast.error(describeError(e).message);
    }
  };

  const handleDelete = async (c: LlmConfig) => {
    if (deleting === c.id) {
      try {
        await api.deleteModel(c.id);
        toast.success("已删除模型配置");
        setDeleting(null);
        if (form?.id === c.id) setForm(null);
        await reload();
      } catch (e) {
        toast.error(describeError(e).message);
      }
      return;
    }
    setDeleting(c.id);
    setTimeout(() => setDeleting((cur) => (cur === c.id ? null : cur)), 4000);
  };

  const handleFetchModels = async () => {
    if (!form?.id) {
      toast.info("请先保存配置后再拉取模型列表");
      return;
    }
    try {
      const r = await api.fetchModels(form.id);
      if (r.error) {
        toast.warning(r.error.message);
        setSavedModels([]);
      } else {
        setSavedModels(r.models);
        toast.success(`已拉取 ${r.models.length} 个模型（${formatMs(r.latencyMs)}）`);
      }
    } catch (e) {
      toast.warning(describeError(e).message);
    }
  };

  if (loading && configs.length === 0) {
    return (
      <div className="flex items-center gap-2 py-10 text-sm text-slate-500">
        <Spinner size={16} className="text-brand-600" /> 正在加载设置…
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-[15px] font-semibold text-slate-900">AI 模型配置</h3>
          <p className="mt-0.5 text-xs leading-relaxed text-slate-500">
            配置你自己的 AI API（最多 {maxConfigs} 套）。API Key 仅保存在本机并加密存储；界面只显示掩码，不回传明文。
          </p>
        </div>
        <Button variant="primary" icon={<IconPlus size={15} />} onClick={startCreate} disabled={!!form || configs.length >= maxConfigs}>
          新增模型配置
        </Button>
      </div>

      {loadError && <Banner tone="error">{loadError}</Banner>}
      {configs.length === 0 && !form && (
        <Banner
          tone="info"
          action={
            <Button size="sm" variant="primary" onClick={startCreate}>
              新增模型配置（可选）
            </Button>
          }
        >
          {tr("尚未配置 API 模型：应用默认使用")}
          <strong>{tr("内置离线引擎")}</strong>
          {tr(
            "，无需填写任何 API Key 也能完成分析、生成、修改、试跑与词库管理。配置大模型后可获得更高质量的生成效果（本地 Ollama 等可免 Key）。",
          )}
        </Banner>
      )}
      {configs.length >= maxConfigs && !form && (
        <Banner tone="info">已达上限：最多保存 {maxConfigs} 套模型配置，如需新增请先删除旧配置。</Banner>
      )}

      {/* 配置列表 */}
      <div className="space-y-2">
        {configs.map((c) => (
          <div
            key={c.id}
            className={`rounded-xl border bg-white p-3 ${c.isDefault ? "border-brand-200 ring-1 ring-brand-100" : "border-slate-200"}`}
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-medium text-slate-900">{c.name}</span>
                  {c.isDefault && <span className="rounded bg-brand-50 px-1.5 py-0.5 text-[11px] font-medium text-brand-700">默认</span>}
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-500">
                    {c.providerType === "anthropic" ? "Anthropic" : "OpenAI 兼容"}
                  </span>
                </div>
                <div className="mt-1 break-all text-xs text-slate-500">
                  模型：<span className="font-mono text-slate-700">{c.model}</span>
                </div>
                <div className="break-all text-xs text-slate-500">
                  Base URL：<span className="font-mono text-slate-700">{c.baseUrl}</span>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                  <span>
                    API Key：
                    {c.hasKey ? (
                      <span className="font-mono text-slate-700">{c.apiKeyMasked}</span>
                    ) : (
                      <span className="text-slate-400">未设置（本地服务）</span>
                    )}
                  </span>
                  <span>temperature {c.temperature}</span>
                  <span>max_tokens {c.maxTokens}</span>
                  <span>{c.disableThinking ? "已禁用深度思考" : "允许思考模式"}</span>
                  {c.pricing && (
                    <span>
                      单价：输入 {c.pricing.inputPerMillion}/{c.pricing.currency} 输出 {c.pricing.outputPerMillion}/{c.pricing.currency}
                      （每百万 tokens）
                    </span>
                  )}
                </div>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                {!c.isDefault && (
                  <Button size="sm" onClick={() => void handleSetDefault(c)} icon={<IconCheck size={13} />}>
                    设为默认
                  </Button>
                )}
                <Button size="sm" onClick={() => startEdit(c)} disabled={!!form}>
                  编辑
                </Button>
                <Button
                  size="sm"
                  variant={deleting === c.id ? "danger" : "ghost"}
                  onClick={() => void handleDelete(c)}
                  icon={<IconTrash size={13} />}
                >
                  {deleting === c.id ? "确认删除？" : "删除"}
                </Button>
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* 编辑/新增表单 */}
      {form && (
        <div className="rounded-xl border border-brand-200 bg-white p-4 shadow-sm animate-fade-in">
          <div className="mb-3 flex items-center justify-between">
            <h4 className="text-sm font-semibold text-slate-900">
              {form.id ? `编辑模型配置：${editing?.name ?? form.name}` : "新增模型配置"}
            </h4>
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
            <Field label="供应商预设" hint="选择后自动填入 Base URL 与常用模型列表，可继续手动修改">
              <select className={inputCls} value={form.presetId} onChange={(e) => applyPreset(e.target.value)}>
                {presets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="显示名称" required htmlFor="m-name">
              <input
                id="m-name"
                className={inputCls}
                value={form.name}
                maxLength={30}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="如：DeepSeek"
              />
            </Field>
            <Field
              label="Base URL"
              required
              hint="https:// 地址，或本机 http://localhost / http://127.0.0.1（自动补全 /chat/completions 或 /v1/messages）"
              htmlFor="m-url"
            >
              <input
                id="m-url"
                className={`${inputCls} font-mono`}
                value={form.baseUrl}
                onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
                placeholder="https://api.deepseek.com"
              />
            </Field>
            <Field label="模型名称" required htmlFor="m-model">
              <input
                id="m-model"
                className={`${inputCls} font-mono`}
                list="model-suggestions"
                value={form.model}
                onChange={(e) => setForm({ ...form, model: e.target.value })}
                placeholder="deepseek-chat"
              />
              <datalist id="model-suggestions">
                {(preset?.models ?? []).map((m) => (
                  <option key={m} value={m} />
                ))}
                {savedModels.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </Field>
            <Field
              label="API Key"
              required={!form.id && !/^http:\/\/(127\.0\.0\.1|localhost)/.test(form.baseUrl)}
              hint={
                form.id
                  ? "留空表示不修改已保存的 Key；"
                  : form.providerType === "openai_compat"
                    ? "加密存储于本机；本地服务可不填"
                    : "加密存储于本机"
              }
              htmlFor="m-key"
            >
              <div className="flex gap-1.5">
                <div className="relative flex-1">
                  <input
                    id="m-key"
                    className={`${inputCls} pr-9 font-mono`}
                    type={showKey ? "text" : "password"}
                    value={form.apiKey}
                    onChange={(e) => setForm({ ...form, apiKey: e.target.value, clearApiKey: false })}
                    placeholder={form.id && editing?.hasKey ? `已保存（${editing.apiKeyMasked}），留空不修改` : "sk-…"}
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
                {editing?.hasKey && (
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
            <div className="flex items-end">
              <div className="flex flex-wrap items-center gap-2">
                <Button onClick={() => void handleTest()} loading={testing} icon={<IconRefresh size={14} />}>
                  测试连接
                </Button>
                {form.id && (
                  <Button onClick={() => void handleFetchModels()} icon={<IconRefresh size={14} />}>
                    拉取模型列表
                  </Button>
                )}
                <Button variant="ghost" size="sm" onClick={() => setAdvanced((v) => !v)}>
                  {advanced ? "收起高级设置" : "高级设置"}
                </Button>
              </div>
            </div>
          </div>

          {savedModels.length > 0 && (
            <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-2.5">
              <div className="mb-1.5 text-xs font-medium text-slate-600">{`已拉取 ${savedModels.length} 个模型（点击填入）：`}</div>
              <div className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto">
                {savedModels.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setForm({ ...form, model: m })}
                    className={`rounded-md border px-2 py-0.5 font-mono text-xs ${form.model === m ? "border-brand-400 bg-brand-50 text-brand-700" : "border-slate-200 bg-white text-slate-600 hover:border-brand-300"}`}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>
          )}

          {testResult && (
            <div className="mt-3">
              <Banner tone={testResult.ok ? "success" : "error"}>
                {testResult.ok
                  ? `连接成功 · ${testResult.message}${testResult.latencyMs !== undefined ? ` · 延迟 ${testResult.latencyMs}ms` : ""}${testResult.streamSupported === true ? " · 支持流式" : testResult.streamSupported === false ? " · 流式未探测到（将整体读取）" : ""}`
                  : `测试失败：${testResult.message}${testResult.errorCode ? `（${testResult.errorCode}）` : ""}`}
              </Banner>
            </div>
          )}

          {advanced && (
            <div className="mt-4 space-y-3 rounded-lg border border-slate-200 bg-slate-50/60 p-3 animate-fade-in">
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="temperature（0–1.5）" htmlFor="m-temp">
                  <input
                    id="m-temp"
                    className={inputCls}
                    type="number"
                    step="0.1"
                    min={0}
                    max={1.5}
                    value={form.temperature}
                    onChange={(e) => setForm({ ...form, temperature: e.target.value })}
                  />
                </Field>
                <Field label="max_tokens（512–8192）" htmlFor="m-max">
                  <input
                    id="m-max"
                    className={inputCls}
                    type="number"
                    step="256"
                    min={512}
                    max={8192}
                    value={form.maxTokens}
                    onChange={(e) => setForm({ ...form, maxTokens: e.target.value })}
                  />
                </Field>
                <div className="flex items-end pb-2">
                  <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-slate-700">
                    <input
                      type="checkbox"
                      className="h-4 w-4 rounded border-slate-300 text-brand-600"
                      checked={form.disableThinking}
                      onChange={(e) => setForm({ ...form, disableThinking: e.target.checked })}
                    />
                    生成时禁用深度思考
                  </label>
                </div>
              </div>
              <Field label="自定义请求头（可选，每行 Key: Value）" hint="用于部分网关代理；Cookie / Host / Content-Length 会被忽略">
                <textarea
                  className={`${inputCls} font-mono`}
                  rows={2}
                  value={form.extraHeadersText}
                  onChange={(e) => setForm({ ...form, extraHeadersText: e.target.value })}
                  placeholder={"X-Custom-Header: value"}
                />
              </Field>
              <div className="space-y-2">
                <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-slate-700">
                  <input
                    type="checkbox"
                    className="h-4 w-4 rounded border-slate-300 text-brand-600"
                    checked={form.pricingEnabled}
                    onChange={(e) => setForm({ ...form, pricingEnabled: e.target.checked })}
                  />
                  配置模型单价（用于用量页估算费用，可选）
                </label>
                {form.pricingEnabled && (
                  <div className="grid gap-3 sm:grid-cols-3">
                    <Field label={`输入单价（每百万 tokens）`}>
                      <input
                        className={inputCls}
                        type="number"
                        min={0}
                        step="0.01"
                        value={form.pricingInput}
                        onChange={(e) => setForm({ ...form, pricingInput: e.target.value })}
                        placeholder="如 2.0"
                      />
                    </Field>
                    <Field label={`输出单价（每百万 tokens）`}>
                      <input
                        className={inputCls}
                        type="number"
                        min={0}
                        step="0.01"
                        value={form.pricingOutput}
                        onChange={(e) => setForm({ ...form, pricingOutput: e.target.value })}
                        placeholder="如 8.0"
                      />
                    </Field>
                    <Field label="货币">
                      <select
                        className={inputCls}
                        value={form.pricingCurrency}
                        onChange={(e) => setForm({ ...form, pricingCurrency: e.target.value as "CNY" | "USD" })}
                      >
                        <option value="CNY">CNY（人民币）</option>
                        <option value="USD">USD（美元）</option>
                      </select>
                    </Field>
                  </div>
                )}
              </div>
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
        说明：输入内容会发送到你配置的模型服务商（仅调用时发送必要内容）；费用由你与服务商结算，本产品只在本机记录 token
        用量与估算费用。测试连接不会保存配置。
      </p>
      <PricingSummary configs={configs} />
    </div>
  );
}

function PricingSummary({ configs }: { configs: LlmConfig[] }) {
  return null;
  void configs;
}
