import { sourceText, uiText, t, useLocale } from '../../i18n';
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Eye, LockKeyhole, Pencil, Save, Plus, RefreshCw, Check, Trash2 } from "lucide-react";
import { ApiError, request } from "../../api/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";

export type VisionConfig = { provider: string; model: string; timeout_seconds: number; max_output_tokens: number };
export type VisionProfile = VisionConfig & { id: string; revision: number; current: boolean; key_configured: boolean; capability_declared: boolean;
  verification: { state: string; checked_at?: string; message?: string }; imported?: boolean };
export type VisionStatus = { revision: number; enabled: boolean; current_id: string | null; storage: string; profiles: VisionProfile[];
  providers: { id: string; endpoint: string; models: string[] }[]; legacy_requires_verification?: boolean;
  source?: "codex" | "external"; codex?: { available: boolean; state: string; checked_at?: string | null };
  operation?: { state: string; kind: string } | null };
const defaults: VisionConfig = { provider: "deepseek", model: "deepseek-flash", timeout_seconds: 300, max_output_tokens: 3000 };
const providerName = (id: string) => id === "deepseek" ? "DeepSeek" : id;
function fields(p: VisionConfig): VisionConfig { return { provider: p.provider, model: p.model, timeout_seconds: p.timeout_seconds, max_output_tokens: p.max_output_tokens }; }
function verificationLabel(state: string) { return t(({ verified: "连接已验证", failed: "验证失败", verifying: "正在验证" } as Record<string,string>)[state] ?? "尚未验证"); }
function changeVision(status: VisionStatus, path: string, method: string, extra: object) {
  return request<VisionStatus>(path, { method, body: JSON.stringify({ expected_revision: status.revision, request_key: crypto.randomUUID(), ...extra }) });
}

const visionStatusKey = ["vision", "profiles"] as const;
export function useVisionSettingsStatus() {
  return useQuery({
    queryKey: visionStatusKey,
    queryFn: () => request<VisionStatus>("/api/vision/profiles"),
    staleTime: 30_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
}

export function VisionSettings() {
  useLocale();
  const featureHintId = useId();
  const cache = useQueryClient();
  const query = useVisionSettingsStatus();
  const { data: status, refetch, isError: readFailed } = query;
  const [form, setForm] = useState<VisionConfig>();
  const [editing, setEditing] = useState<string | null>(null), [pendingPath, setPendingPath] = useState<string | null>(null);
  const [error, setError] = useState(""), [notice, setNotice] = useState("");
  const keyInput = useRef<HTMLInputElement>(null), busy = useRef(false), mounted = useRef(false), editor = useRef<HTMLFormElement>(null);
  const pending = pendingPath !== null;
  const changingSource = pendingPath === "/api/vision/source";
  function clearKey() { if (keyInput.current) keyInput.current.value = ""; }
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; clearKey(); };
  }, []);
  function open(p?: VisionProfile) {
    clearKey(); setEditing(p?.id ?? "new"); setForm(p ? fields(p) : { ...defaults, provider: status?.providers[0]?.id ?? defaults.provider, model: status?.providers[0]?.models[0] ?? defaults.model }); setError(""); setNotice("");
  }
  useEffect(() => { if (editing) editor.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" }); }, [editing]);
  useEffect(() => {
    if (status?.operation?.state !== "running" || pending || readFailed) return;
    const timer = window.setTimeout(() => { void refetch(); }, 1500);
    return () => window.clearTimeout(timer);
  }, [status, pending, readFailed, query.dataUpdatedAt, refetch]);
  const original = status?.profiles.find(p => p.id === editing);
  const needsKey = !original?.key_configured || original.provider !== form?.provider;
  const current = status?.profiles.find(p => p.id === status.current_id);
  const usingCodex = status?.source === "codex";
  const disabled = pending || query.isFetching || readFailed || status?.operation?.state === "running";
  const needsCodexVerification = usingCodex && status.codex?.state !== "verified";
  const enableBlocked = status?.enabled === false && (usingCodex ? !status.codex?.available : !current);
  const featureHint = status?.enabled === false
    ? usingCodex
      ? enableBlocked ? "请先在「AI 研究驱动」检查 Codex CLI。"
        : needsCodexVerification ? "打开时会先验证图片能力。" : null
      : enableBlocked ? "选择一个独立视觉模型后即可开启。" : null
    : null;
  function confirmVerification() { return window.confirm(t("将向所选服务商发送一张内置的 8×8 测试图（不是商品图片），验证真实图片输入与响应，可能产生少量费用。只提交一次，失败不自动重试。继续吗？")); }
  async function mutate(path: string, method: string, extra: object, message = "",
    options: { closeForm?: boolean; followUp?: (value: VisionStatus) => Promise<VisionStatus> } = {}) {
    if (busy.current || !status || disabled) return;
    busy.current = true; setPendingPath(path); setError(""); setNotice("");
    try {
      const result = await changeVision(status, path, method, extra);
      const value = options.followUp ? await options.followUp(result) : result;
      await cache.cancelQueries({ queryKey: visionStatusKey });
      cache.setQueryData(visionStatusKey, value);
      if (mounted.current) { setNotice(message); if (options.closeForm) { setEditing(null); setForm(undefined); } }
    } catch (err) {
      if (mounted.current) setError(err instanceof ApiError ? err.message : t("操作结果未确认，请刷新状态后核对；不会自动重试。"));
      await refetch();
    } finally { clearKey(); busy.current = false; if (mounted.current) setPendingPath(null); }
  }
  async function save(e: FormEvent) {
    e.preventDefault(); if (!form || !status || busy.current) return;
    const key = keyInput.current?.value ?? "";
    if (needsKey && !key) { setError(sourceText("请填写该配置的 API Key。")); return; }
    const verifying = !!(original?.current && status.enabled && (JSON.stringify(fields(original)) !== JSON.stringify(form) || key));
    if (verifying && !confirmVerification()) return;
    clearKey();
    await mutate(editing === "new" ? "/api/vision/profiles" : `/api/vision/profiles/${editing}`, editing === "new" ? "POST" : "PATCH",
      { config: form, ...(key ? { key } : {}), verification_confirmed: verifying }, verifying ? "配置已验证并更新，视觉研究保持启用。" : "配置已保存。保存不会验证连接或开启视觉研究。", { closeForm: true });
  }
  function action(p: VisionProfile, kind: "verify" | "select") {
    const verifying = kind === "verify" || !!status?.enabled;
    if (verifying && !confirmVerification()) return;
    void mutate(`/api/vision/profiles/${p.id}/${kind}`, "POST", { verification_confirmed: verifying }, kind === "verify" ? "连接验证通过。视觉研究开关未自动开启。" : "当前模型已切换。");
  }
  function toggle() {
    if (!status || disabled || enableBlocked || editing !== null) return;
    if (!status.enabled && needsCodexVerification) {
      verifyCodex(true);
      return;
    }
    if (!usingCodex && !status.enabled && !confirmVerification()) return;
    void mutate("/api/vision/feature", "PUT", { enabled: !status.enabled, verification_confirmed: !usingCodex && !status.enabled });
  }
  function verifyCodex(enableAfter = false) {
    if (!status?.codex?.available || disabled) return;
    const confirmation = enableAfter
      ? "将通过 Codex CLI 发送一张合成测试图，可能消耗账号用量。验证通过后将开启视觉研究。继续吗？"
      : "将通过 Codex CLI 发送一张合成色块图验证图片能力，可能消耗账号用量。继续吗？";
    if (!window.confirm(t(confirmation))) return;
    void mutate("/api/vision/codex/verify", "POST", { verification_confirmed: true }, "",
      enableAfter ? { followUp: verified => {
        if (verified.source !== "codex" || verified.codex?.state !== "verified") {
          throw new ApiError({ status: 409, code: "codex_image_check_required", message: t("请先验证 Codex CLI 的图片能力。") });
        }
        return changeVision(verified, "/api/vision/feature", "PUT", { enabled: true, verification_confirmed: false });
      } } : {});
  }
  const errorMessage = readFailed || error ? <p className="vision-error" role="alert">{readFailed ? t("无法读取视觉模型配置，请稍后重试。") : uiText(error)}<button disabled={pending || query.isFetching} onClick={() => { setError(""); void refetch(); }}>{t("刷新状态")}</button></p> : null;
  return <section className="ss-card vision-settings" aria-label={t("视觉模型配置")}>
    <header className="vision-header"><div className="vision-heading"><Eye size={22} aria-hidden="true"/><h2>{t("视觉模型")}</h2></div></header>
    {!status ? <>{errorMessage}<p role="status">{readFailed ? t("读取失败") : t("正在读取本地配置…")}</p></> : <>
      <fieldset className="vision-source" disabled={disabled || editing !== null} aria-busy={changingSource}>
        <legend>{t("图片分析来源")}</legend>
        <label><input type="radio" name="vision-source" checked={usingCodex} onChange={() => void mutate("/api/vision/source", "PUT", { source: "codex" })}/>{t("复用 Codex CLI")}</label>
        <label><input type="radio" name="vision-source" checked={!usingCodex} onChange={() => void mutate("/api/vision/source", "PUT", { source: "external" })}/>{t("独立视觉模型")}</label>
      </fieldset>
      <div className="vision-feature">
        <div>
          <strong>{t("视觉研究")}</strong>
          <p aria-live="polite">{status.enabled ? t("已启用") : t("已关闭")} · {usingCodex ? t("Codex CLI 默认模型") : current ? t("当前模型：{0} / {1}", [providerName(current.provider), current.model]) : t("尚未选择当前模型")}</p>
          {featureHint && <p id={featureHintId} className="vision-feature-hint">{t(featureHint)}</p>}
        </div>
        <button type="button" role="switch" aria-checked={status.enabled} aria-label={t("启用视觉研究")} aria-describedby={featureHint ? featureHintId : undefined} className={`vision-switch${status.enabled ? " is-on" : ""}`} disabled={disabled || editing !== null || enableBlocked} onClick={toggle}><span/></button>
      </div>
      {errorMessage}
      {notice ? <p className="vision-notice" role="status">{uiText(notice)}</p> : null}
      {status.operation?.state === "interrupted" ? <p className="vision-error">{t("上次操作被中断，未自动重试。请核对配置后再操作。")}</p> : null}
      {usingCodex ? <div className="vision-codex">
        <div className="vision-codex-check">
          <strong aria-live="polite">{!status.codex?.available ? t("工作台未找到 Codex CLI") : verificationLabel(status.codex.state)}</strong>
          {!status.enabled && <button type="button" disabled={disabled || !status.codex?.available} onClick={() => verifyCodex()}>
            <RefreshCw size={13}/>{t("验证图片能力")}
          </button>}
        </div>
        {status.codex?.checked_at ? <p className="vision-help">{t("验证于")} {new Date(status.codex.checked_at).toLocaleString()}</p> : null}
      </div> : <section className="vision-external-config" aria-labelledby="vision-external-heading">
      <div className="vision-external-header">
        <h3 id="vision-external-heading">{t("独立模型配置")}</h3>
        <button type="button" disabled={disabled || editing !== null} onClick={() => open()}>
          <Plus size={15}/>{t(status.profiles.length ? "添加配置" : "添加第一个配置")}
        </button>
      </div>
      {status.legacy_requires_verification ? <p className="vision-help">{t("原配置与密钥已保留；首次启用需重新验证连接。")}</p> : null}
      {status.profiles.length ? <div className="vision-profile-grid">{status.profiles.map(p => <article className={`vision-profile${p.current ? " is-current" : ""}`} key={p.id} aria-label={t("{0} {1} 配置", [providerName(p.provider), p.model])}>
        <div className="vision-profile-heading"><Eye size={20}/><div><h3>{providerName(p.provider)}</h3><p>{p.model}</p></div>{p.current ? <span className="vision-current"><Check size={12}/>{t("当前模型")}</span> : null}</div>
        <dl className="vision-summary"><div><dt>API Key</dt><dd><LockKeyhole size={13}/>{p.key_configured ? status.storage === "windows_dpapi" ? t("已安全保存") : t("仅当前进程保存") : t("未配置")}</dd></div><div><dt>{t("连接状态")}</dt><dd className={`vision-connection is-${p.verification.state}`}>{verificationLabel(p.verification.state)}</dd></div></dl>
        {p.verification.checked_at ? <p className="vision-help">{t("验证于")} {new Date(p.verification.checked_at).toLocaleString()}</p> : null}
        <p className="vision-help">{t("超时")}{" "}{p.timeout_seconds} {" "}{t("秒 · 输出上限")}{" "}{p.max_output_tokens} Token</p>
        {p.verification.message ? <p className="vision-error">{p.verification.message}</p> : null}
        {!p.capability_declared ? <p className="vision-error">{t("此模型尚无图片输入适配支持，暂不能启用。")}</p> : null}
        <div className="sp-actions vision-profile-actions"><button disabled={disabled || editing !== null} onClick={() => open(p)}><Pencil size={13}/>{t("修改配置")}</button><button disabled={disabled || editing !== null || !p.key_configured || !p.capability_declared} onClick={() => action(p,"verify")}><RefreshCw size={13}/>{t("重新验证")}</button>
          {!p.current ? <button disabled={disabled || editing !== null} onClick={() => action(p,"select")}>{t("设为当前模型")}</button> : null}
          <button aria-label={t("删除配置 {0}", [p.id])} title={p.current && status.enabled ? t("请先关闭视觉研究或切换当前模型") : t("删除配置")} disabled={disabled || editing !== null || (p.current && status.enabled)} onClick={() => { if (window.confirm(p.current ? t("删除当前配置后将不再选择任何模型。确定删除吗？") : t("确定删除这份配置吗？其他配置不受影响。"))) void mutate(`/api/vision/profiles/${p.id}`,"DELETE",{confirmed:true},"配置已删除。"); }}><Trash2 size={13}/></button></div>
      </article>)}</div> : !editing ? <p className="vision-empty">{t("还没有视觉模型配置")}</p> : null}
      {editing && form ? <form ref={editor} className="vision-editor" onSubmit={e => void save(e)} autoComplete="off" onInvalid={e => { if (e.target instanceof HTMLElement) { const d = e.target.closest("details"); if(d) d.open=true; } }}>
        <h3>{editing === "new" ? t("添加配置") : t("修改配置")}</h3><fieldset disabled={disabled}><section className="vision-step"><h3><span>1</span>{t("选择服务商和模型")}</h3><div className="vision-fields">
          <label>{t("服务商")}<select value={form.provider} onChange={e => { clearKey(); setForm({...form, provider:e.target.value, model:status.providers.find(p=>p.id===e.target.value)?.models[0] ?? ""}); }}>{status.providers.map(p => <option key={p.id} value={p.id}>{providerName(p.id)}</option>)}</select></label><label>{t("模型 ID")}<input required maxLength={120} pattern="[A-Za-z0-9._:\-]+" value={form.model} onChange={e => setForm({...form,model:e.target.value})}/></label></div><p className="vision-help">{t("可用的图片模型：")}{status.providers.find(p=>p.id===form.provider)?.models.join("、")}{t("。其他模型需先有服务端适配。")}</p></section>
          <section className="vision-step"><h3><span>2</span>{t("填写 API Key")}</h3><label>{needsKey ? "API Key" : t("API Key（留空保留现有密钥）")}<input ref={keyInput} type="password" required={needsKey} maxLength={4096} autoComplete="off" spellCheck={false} placeholder={needsKey ? t("输入你的 API Key") : t("已保存，无需重复填写")}/></label><p className="vision-help">{status.storage === "windows_dpapi" ? t("在本机加密保存，不再显示完整内容。") : t("仅保存在当前进程，重启后需重新填写。")}</p></section>
          <details className="vision-advanced"><summary>{t("高级设置")}</summary><div className="vision-fields"><label>{t("请求超时（秒）")}<input type="number" required min={1} max={300} value={form.timeout_seconds} onChange={e=>setForm({...form,timeout_seconds:Number(e.target.value)})}/></label><label>{t("输出 Token 上限")}<input type="number" required min={128} max={4000} value={form.max_output_tokens} onChange={e=>setForm({...form,max_output_tokens:Number(e.target.value)})}/></label></div></details></fieldset>
        <div className="vision-save-actions"><button className="sp-primary" type="submit" disabled={disabled}><Save size={15}/>{pending ? t("处理中…") : t("保存配置")}</button><button type="button" disabled={disabled} onClick={()=>{clearKey();setEditing(null);setForm(undefined);setError("");}}>{t("取消")}</button></div>{original?.current && status.enabled ? <p className="vision-footnote">{t("修改当前启用的配置会先验证，失败时保留原配置。")}</p> : null}
      </form> : null}
      </section>}{pending && !changingSource ? <p role="status">{t("正在处理，请勿重复提交…")}</p> : null}
    </>}
  </section>;
}
