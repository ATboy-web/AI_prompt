/** 对外 API 设置（F17，V1.1）：总开关、Key 管理（明文仅一次）、限流参数、OpenAPI 地址、调用示例 */
import { useEffect, useState } from "react";
import type { ExternalApiKey, ExternalApiSettings } from "../../../shared/types";
import { api, describeError } from "../../lib/api";
import { toast } from "../../lib/uiStore";
import { Banner, Button, CopyButton, Field, Spinner, inputCls, ConfirmDialog } from "../common";
import { IconPlus, IconTrash, IconKey, IconGlobe } from "../Icons";
import { absoluteTime } from "../../lib/utils";

export function ExternalApiSection() {
  const [data, setData] = useState<ExternalApiSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toggling, setToggling] = useState(false);
  const [confirmEnable, setConfirmEnable] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newKeyName, setNewKeyName] = useState("");
  const [newKeyRate, setNewKeyRate] = useState(30);
  const [newKeyDaily, setNewKeyDaily] = useState(2000);
  const [newKeyExpires, setNewKeyExpires] = useState("0");
  const [newKeyScopes, setNewKeyScopes] = useState<string[]>(["generate", "revise", "run"]);
  const [createdKey, setCreatedKey] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<ExternalApiKey | null>(null);
  const [localConfirm, setLocalConfirm] = useState(false);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await api.getExternalApiSettings());
    } catch (e) {
      setError(describeError(e).message);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
  }, []);

  const toggle = async (enabled: boolean) => {
    setToggling(true);
    try {
      await api.setExternalApiEnabled(enabled);
      toast.success(enabled ? "对外 API 已启用" : "对外 API 已关闭");
      setConfirmEnable(false);
      await load();
    } catch (e) {
      toast.error(describeError(e).message);
    } finally {
      setToggling(false);
    }
  };

  const createKey = async () => {
    const name = newKeyName.trim();
    if (!name) {
      toast.error("请填写 Key 用途标签");
      return;
    }
    if (newKeyRate < 1 || newKeyRate > 600) {
      toast.error("每分钟限流需在 1–600 之间");
      return;
    }
    if (newKeyDaily < 1 || newKeyDaily > 100000) {
      toast.error("每日上限需在 1–100000 之间");
      return;
    }
    const exp = Number(newKeyExpires);
    if (!Number.isFinite(exp) || exp < 0 || exp > 3650) {
      toast.error("有效期天数需在 0–3650 之间（0 表示永不过期）");
      return;
    }
    if (newKeyScopes.length === 0) {
      toast.error("请至少选择一个端点范围（generate / revise / run）");
      return;
    }
    setCreating(true);
    try {
      const r = await api.createApiKey({ name, ratePerMin: newKeyRate, dailyLimit: newKeyDaily, expiresInDays: exp, scopes: newKeyScopes });
      setCreatedKey(r.key);
      setNewKeyName("");
      await load();
    } catch (e) {
      toast.error(describeError(e).message);
    } finally {
      setCreating(false);
    }
  };

  const [rotateBusy, setRotateBusy] = useState<string | null>(null);
  const rotateKey = async (k: ExternalApiKey) => {
    setRotateBusy(k.id);
    try {
      const r = await api.rotateApiKey(k.id);
      setCreatedKey(r.key);
      toast.success("已轮换 Key：旧 Key 立即失效，新 Key 明文仅显示这一次");
      await load();
    } catch (e) {
      toast.error(describeError(e).message);
    } finally {
      setRotateBusy(null);
    }
  };

  const revoke = async () => {
    if (!revokeTarget) return;
    try {
      await api.revokeApiKey(revokeTarget.id);
      toast.success("已吊销该 Key（立即生效）");
      setRevokeTarget(null);
      await load();
    } catch (e) {
      toast.error(describeError(e).message);
    }
  };

  if (loading && !data) {
    return (
      <div className="flex items-center gap-2 py-10 text-sm text-slate-500">
        <Spinner size={16} className="text-brand-600" /> 正在加载对外 API 设置…
      </div>
    );
  }
  if (!data) return <Banner tone="error">{error ?? "加载失败"}</Banner>;

  const openapiUrl = data.openapiUrl;
  const baseUrl = openapiUrl.replace(/\/openapi\.json$/, "");
  const activeKeys = data.keys.filter((k) => !k.revokedAt && !(k.expiresAt && Date.parse(k.expiresAt) <= Date.now()));

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-[15px] font-semibold text-slate-900">对外 API 服务（供本机程序/脚本调用）</h3>
        <p className="mt-0.5 text-xs leading-relaxed text-slate-500">
          默认关闭；仅监听 127.0.0.1 且不启用 CORS。开启后可用独立的 API Key 调用生成提示词、修改提示词与试跑（同步 JSON）。
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3">
        <div className="flex items-center gap-2.5">
          <span
            className={`flex h-9 w-9 items-center justify-center rounded-lg ${data.enabled ? "bg-emerald-50 text-emerald-600" : "bg-slate-100 text-slate-500"}`}
          >
            <IconKey size={18} />
          </span>
          <div>
            <div className="text-sm font-medium text-slate-900">启用对外 API（/v1/*）</div>
            <div className="text-xs text-slate-500">
              {data.enabled ? "已启用：仅本机回环地址可调用，需携带有效 API Key" : "未启用：所有 /v1/* 请求返回 403 EXTERNAL_API_DISABLED"}
            </div>
          </div>
        </div>
        {data.enabled ? (
          <Button variant="danger" loading={toggling} onClick={() => void toggle(false)}>
            关闭对外 API
          </Button>
        ) : (
          <Button
            variant="primary"
            loading={toggling}
            onClick={() => {
              setLocalConfirm(false);
              setConfirmEnable(true);
            }}
          >
            启用对外 API
          </Button>
        )}
      </div>

      {data.enabled && (
        <div className="rounded-xl border border-slate-200 bg-white p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm font-medium text-slate-700">OpenAPI 文档地址</div>
            <CopyButton text={openapiUrl} label="复制 OpenAPI 地址" />
          </div>
          <code className="mt-1 block break-all rounded-lg bg-slate-50 px-2.5 py-1.5 font-mono text-xs text-slate-700">{openapiUrl}</code>
        </div>
      )}

      {createdKey && (
        <Banner
          tone="success"
          action={
            <Button
              size="sm"
              onClick={() => {
                void navigator.clipboard?.writeText(createdKey);
                toast.success("已复制 API Key");
              }}
            >
              复制 Key
            </Button>
          }
        >
          <div className="font-medium">API Key 已创建（明文仅显示这一次，请立即保存）：</div>
          <code className="mt-1 block break-all rounded-md bg-white/80 px-2 py-1 font-mono text-xs">{createdKey}</code>
          <button type="button" className="mt-1 text-xs underline" onClick={() => setCreatedKey(null)}>
            我已保存，关闭显示
          </button>
        </Banner>
      )}

      <div className="rounded-xl border border-slate-200 bg-white">
        <div className="flex items-center justify-between border-b border-slate-100 px-3 py-2">
          <div className="text-sm font-medium text-slate-700">
            API Key 管理（有效 {activeKeys.length} / 最多 {data.maxKeys}）
          </div>
        </div>
        <div className="space-y-3 p-3">
          <div className="grid gap-2 sm:grid-cols-[1fr_100px_120px_120px_auto]">
            <Field label="用途标签（1–30 字）">
              <input
                className={inputCls}
                value={newKeyName}
                maxLength={30}
                onChange={(e) => setNewKeyName(e.target.value)}
                placeholder="如：脚本调用 / 浏览器扩展"
              />
            </Field>
            <Field label="每分钟上限">
              <input
                className={inputCls}
                type="number"
                min={1}
                max={600}
                value={newKeyRate}
                onChange={(e) => setNewKeyRate(Number(e.target.value))}
              />
            </Field>
            <Field label="每日上限">
              <input
                className={inputCls}
                type="number"
                min={1}
                max={100000}
                value={newKeyDaily}
                onChange={(e) => setNewKeyDaily(Number(e.target.value))}
              />
            </Field>
            <Field label="有效期（天）" hint="0 = 永不过期">
              <input
                className={inputCls}
                type="number"
                min={0}
                max={3650}
                value={newKeyExpires}
                onChange={(e) => setNewKeyExpires(e.target.value)}
                aria-label="有效期天数"
              />
            </Field>
            <div className="flex items-end">
              <Button
                variant="primary"
                loading={creating}
                icon={<IconPlus size={15} />}
                onClick={() => void createKey()}
                disabled={activeKeys.length >= data.maxKeys}
              >
                创建 Key
              </Button>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-slate-600">端点范围：</span>
            {[
              { id: "generate", label: "生成 /v1/prompts" },
              { id: "revise", label: "修改 /revise" },
              { id: "run", label: "试跑 /run" },
            ].map((sc) => (
              <label
                key={sc.id}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-700"
              >
                <input
                  type="checkbox"
                  className="h-3.5 w-3.5 rounded border-slate-300 text-brand-600"
                  checked={newKeyScopes.includes(sc.id)}
                  onChange={(e) =>
                    setNewKeyScopes((prev) => (e.target.checked ? [...new Set([...prev, sc.id])] : prev.filter((x) => x !== sc.id)))
                  }
                />
                {sc.label}
              </label>
            ))}
            <span className="text-[11px] text-slate-400">
              未授权的端点将返回 403 API_KEY_SCOPE_FORBIDDEN；过期 Key 返回 401 API_KEY_EXPIRED。
            </span>
          </div>

          {data.keys.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-200 px-3 py-5 text-center text-xs text-slate-400">
              尚未创建 API Key。创建后明文只显示一次，服务端只保存哈希。
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] text-left text-xs">
                <thead className="bg-slate-50 text-slate-500">
                  <tr>
                    <th className="px-3 py-2 font-medium">用途</th>
                    <th className="px-3 py-2 font-medium">前缀</th>
                    <th className="px-3 py-2 font-medium">限流（/分 · /日）</th>
                    <th className="px-3 py-2 font-medium">端点</th>
                    <th className="px-3 py-2 font-medium">过期时间</th>
                    <th className="px-3 py-2 font-medium">状态</th>
                    <th className="px-3 py-2 font-medium">最近使用</th>
                    <th className="px-3 py-2 font-medium">创建时间</th>
                    <th className="px-3 py-2 text-right font-medium">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {data.keys.map((k) => (
                    <tr key={k.id} className="border-t border-slate-100">
                      <td className="px-3 py-1.5 font-medium text-slate-800">{k.name}</td>
                      <td className="px-3 py-1.5 font-mono text-slate-600">{k.keyPrefix}…</td>
                      <td className="px-3 py-1.5 text-slate-600">
                        {k.ratePerMin} / {k.dailyLimit}
                      </td>
                      <td className="px-3 py-1.5 text-slate-500">
                        {(k.scopes ?? ["generate", "revise", "run"])
                          .map((sc) => (({ generate: "生成", revise: "修改", run: "试跑" }) as Record<string, string>)[sc] ?? sc)
                          .join(" / ")}
                      </td>
                      <td className="px-3 py-1.5 text-slate-500">{k.expiresAt ? absoluteTime(k.expiresAt) : "永不过期"}</td>
                      <td className="px-3 py-1.5">
                        {k.revokedAt ? (
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">已吊销</span>
                        ) : k.expiresAt && Date.parse(k.expiresAt) <= Date.now() ? (
                          <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">已过期</span>
                        ) : (
                          <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">有效</span>
                        )}
                      </td>
                      <td className="px-3 py-1.5 text-slate-500">{k.lastUsedAt ? absoluteTime(k.lastUsedAt) : "—"}</td>
                      <td className="px-3 py-1.5 text-slate-500">{absoluteTime(k.createdAt)}</td>
                      <td className="px-3 py-1.5 text-right">
                        {!k.revokedAt && (
                          <span className="inline-flex items-center gap-1">
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => void rotateKey(k)}
                              loading={rotateBusy === k.id}
                              title="生成同权限的新 Key 并立即吊销旧 Key"
                            >
                              轮换
                            </Button>
                            <Button size="sm" variant="ghost" icon={<IconTrash size={13} />} onClick={() => setRevokeTarget(k)}>
                              吊销
                            </Button>
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-3">
        <div className="mb-2 flex items-center gap-1.5 text-sm font-medium text-slate-700">
          <IconGlobe size={15} /> 调用示例（PowerShell）
        </div>
        <pre
          data-no-i18n
          className="overflow-x-auto rounded-lg bg-slate-900 p-3 text-[11px] leading-relaxed text-slate-100"
        >{`$headers = @{ Authorization = "Bearer pc_live_你的Key"; "Content-Type" = "application/json" }
$body = @{ input = "帮我写个 300 字的小红书文案，推广便携咖啡机"; search = $false } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri "${baseUrl}/prompts" -Headers $headers -Body ([Text.Encoding]::UTF8.GetBytes($body))`}</pre>
        <div className="mt-2 text-[11px] leading-relaxed text-slate-400">
          端点：`POST /v1/prompts`（生成）、`POST /v1/prompts/:sessionId/revise`（修改）、`POST /v1/prompts/:sessionId/run`（试跑）。详见
          OpenAPI 文档；生成的会话默认不显示在界面会话列表（可用"显示 API 会话"筛选查看）。
        </div>
      </div>

      <ConfirmDialog
        open={confirmEnable}
        title="启用对外 API"
        message={
          <div className="space-y-2">
            <p>启用后，本机上任何能读取到你 API Key 的程序都可以调用本服务的生成/修改/试跑能力（消耗你配置的模型与搜索额度）。</p>
            <label className="flex cursor-pointer items-start gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                id="confirm-local"
                className="mt-1 h-4 w-4 rounded border-slate-300 text-brand-600"
                checked={localConfirm}
                onChange={(e) => setLocalConfirm(e.target.checked)}
              />
              <span>我确认：仅本机调用、不对外暴露（服务仅监听 127.0.0.1，不开启 CORS）</span>
            </label>
          </div>
        }
        confirmText="确认启用"
        onCancel={() => {
          setLocalConfirm(false);
          setConfirmEnable(false);
        }}
        onConfirm={() => {
          if (!localConfirm) {
            toast.warning("请先勾选确认项");
            return;
          }
          void toggle(true);
        }}
      />
      <ConfirmDialog
        open={!!revokeTarget}
        title="吊销 API Key"
        message={`吊销后使用「${revokeTarget?.name ?? ""}」的请求将立即返回 401 API_KEY_INVALID，且无法恢复。是否继续？`}
        confirmText="吊销"
        danger
        onCancel={() => setRevokeTarget(null)}
        onConfirm={() => void revoke()}
      />
    </div>
  );
}
