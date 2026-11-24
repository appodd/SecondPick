import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { request } from "../../api/client";
import { t, useLocale } from "../../i18n";
import { useEntryHref } from "../projects/contextNavigation";
import { StatusBadge } from "../../components/status/ExecutionStatus";

type Limits = { listings_per_batch:number; images_per_listing:number; requests_per_day:number };
type Policy = { revision:number; enabled:boolean; ready:boolean; active:boolean; configured?:boolean; provider:string; model:string; scope:string; limits:Limits };
const limitFields = [
  {key:"listings_per_batch", label:"每批商品数", max:4},
  {key:"images_per_listing", label:"每件图片数", max:3},
  {key:"requests_per_day", label:"每 24 小时请求数", max:12},
] as const;

export function AutomaticVisualResearch({taskId}:{taskId:number}) {
  useLocale();
  const destination = useEntryHref(taskId);
  const path = `/api/projects/${taskId}/automatic-visual`;
  const key = ["automatic-visual",taskId] as const;
  const client = useQueryClient();
  const policy = useQuery({queryKey:key,queryFn:()=>request<Policy>(path),retry:false,refetchInterval:15000});
  const [draft, setDraft] = useState<Limits>();
  const save = useMutation({
    mutationFn: ({enabled,limits}:{enabled:boolean;limits?:Limits}) => request<Policy>(path,{method:"PUT",
      body:JSON.stringify({confirmed:true,enabled,limits,expected_revision:policy.data?.revision,expected_scope:policy.data?.scope})}),
    onSuccess: status => { client.setQueryData(key,status); setDraft(undefined); },
    onSettled: () => { void client.invalidateQueries({queryKey:key}); },
  });
  const status = policy.data;
  const modelName = status && !policy.isError
    ? status.configured === false ? t("尚未选择当前模型")
      : status.provider === "codex" ? t("Codex CLI 默认模型")
      : status.provider ? `${status.provider === "deepseek" ? "DeepSeek" : status.provider} / ${status.model}` : null
    : null;
  const limits = draft ?? status?.limits;
  const dirty = !!draft && limitFields.some(({key})=>draft[key]!==status?.limits?.[key]);
  function change(enabled:boolean) {
    if (!status || save.isPending || (enabled && !limits)) return;
    if (enabled && limits && !window.confirm(t("允许 Agent 将本项目的已缓存图片和相关商品文字发送给当前视觉模型？每批最多 {0} 件，每件最多 {1} 张，每 24 小时最多 {2} 次请求。用量计入你的账号。", [
      limits.listings_per_batch,limits.images_per_listing,limits.requests_per_day,
    ]))) return;
    save.mutate({enabled,limits:enabled?limits:undefined});
  }
  return <section className="sp-research-setting" aria-label={t("自动看图")}>
    <div className="sp-research-setting-heading">
      <h3>{t("自动看图")}</h3>
      {status && !policy.isError && <StatusBadge status={{
        kind: status.active ? "ready" : status.enabled ? "attention" : "inactive",
        label: status.active ? "已授权" : status.enabled ? "待重新确认" : "未授权",
      }} />}
    </div>
    <p>{t("文字研究先完成。Agent 只在图片可能解决具体疑点时补证，使用已缓存图片。")}</p>
    {policy.isPending && <p role="status">{t("读取状态…")}</p>}
    {policy.isError && <div className="sp-actions">
      <p role="alert">{t("视觉授权状态暂不可用")}</p>
      <button type="button" onClick={() => void policy.refetch()}>{t("重试")}</button>
    </div>}
    <div className="sp-research-setting-model">
      {modelName && <span className="sp-muted">{modelName}</span>}
      <Link to={destination("/settings?section=vision")}>{t("查看视觉模型设置")}</Link>
    </div>
    {status && !policy.isError && <>
      {limits && <>
        <fieldset className="ua-visual-limits" disabled={!status.ready || save.isPending}>
          <legend>{t("自动看图额度上限")}</legend>
          {limitFields.map(({key,label,max})=><label key={key}>
            {t(label)}
            <select value={limits[key]} onChange={event=>setDraft({...limits,[key]:Number(event.target.value)})}>
              {Array.from({length:max},(_,index)=>index+1).map(value=><option key={value}>{value}</option>)}
            </select>
          </label>)}
        </fieldset>
        {limits.images_per_listing===3 && <p className="sp-muted">{t("疑点涉及硬条件或证据冲突时，才会使用第 3 张已缓存图片。")}</p>}
      </>}
      {status.enabled && !status.active ? <p>{t("请检查当前视觉模型和项目状态。目标或模型变更后需要重新授权。")}</p> : null}
      <div className="sp-actions">
        {!status.active && status.ready ? <button disabled={save.isPending} onClick={()=>change(true)}>{t(status.enabled?"重新授权":"授权本项目自动看图")}</button> : null}
        {status.active && dirty ? <button disabled={save.isPending} onClick={()=>change(true)}>{t("更新额度")}</button> : null}
        {status.enabled ? <button disabled={save.isPending} onClick={()=>change(false)}>{t("关闭自动看图")}</button> : null}
      </div>
      {save.isError ? <p role="alert">{t("未能更新自动看图授权，请刷新后重试。")}</p> : null}
    </>}
  </section>;
}
