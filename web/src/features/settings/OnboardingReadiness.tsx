import { uiText, t, useLocale } from '../../i18n';
import { StatusBadge } from "./SystemPanels";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { request } from "../../api/client";
import type { VisionStatus } from "./VisionSettings";
import type { SetupMode, SystemState } from "./systemState";
import { useState } from "react";
import { readProgress, saveProgress } from "./systemState";
export { collectionPrepared, preparationsReady } from "./systemState";
export function OnboardingReadiness({system,mode='basic',prepareStep}:{system:SystemState;mode?:SetupMode;prepareStep:(step:number)=>void}) {
  useLocale();
  const [later,setLater]=useState(()=>readProgress('secondpick-onboarding-vision-later-v1')==='true');
  const vision=useQuery({queryKey:['onboarding-vision'],queryFn:()=>request<VisionStatus>('/api/vision/profiles'),retry:false,refetchOnWindowFocus:false});
  const current=vision.data?.profiles.find(p=>p.id===vision.data?.current_id);
  const usingCodex=vision.data?.source==='codex';
  const configured=usingCodex||!!current;
  const checked=usingCodex?vision.data?.codex?.state==='verified':current?.verification.state==='verified';
  const label=vision.isError?'状态暂不可确认':vision.isPending?'正在读取':!configured?'尚未配置':
    !usingCodex&&(!current?.key_configured||!current.capability_declared)?'配置需要完善':
    checked?(vision.data?.enabled?'已验证并启用':'已验证，当前关闭'):'已保存，尚未验证';
  return <div className="ss-onboarding-extras ss-readiness-stack">
    <section>
      <div className="ss-readiness-content"><div className="ss-readiness-heading"><h3>{t("基础与采集环境")}</h3><button className="ss-readiness-link" onClick={()=>prepareStep(0)}>{t("前往基础与采集环境 →")}</button></div>
        <dl className="ss-readiness-checks">{([[t("应用基础检查"),system.states.environment],[t("采集引擎"),system.states.collection]] as const).map(([title,state])=><div key={title}><dt>{uiText(title)}</dt><dd><StatusBadge state={state}/><small>{t(state.detail)}</small></dd></div>)}</dl>
      </div>
    </section>
    <section><div className="ss-readiness-content"><div className="ss-readiness-heading"><h3>{t("闲鱼连接")}</h3><button className="ss-readiness-link" onClick={()=>prepareStep(1)}>{system.states.xianyu.tone==='good'?t("查看连接"):t("前往验证")} →</button></div><StatusBadge state={system.states.xianyu}/><small>{t(system.states.xianyu.detail)}</small></div></section>
    <section><div className="ss-readiness-content"><div className="ss-readiness-heading"><h3>{mode==='ai'?t("AI 驱动"):t("AI 研究（可选）")}</h3><button className="ss-readiness-link" onClick={()=>prepareStep(2)}>{mode==='basic'?t("切换 AI 增强并配置"):system.states.codex.tone==='good'?t("查看配置"):t("前往配置")} →</button></div>{mode==='ai'?<><StatusBadge state={system.states.codex}/><small>{t(system.states.codex.detail)}</small><p>{t("研究授权按项目确认，默认不授权自动研究。完成配置不会创建研究任务。")}</p></>:<p>{t("基础模式无需 Codex CLI 或研究授权。以后可在设置中配置 AI，再按项目确认研究范围。")}</p>}</div></section>
    <section><div><h3>{t("视觉模型")}{" "}<span>{t("可选增强")}</span></h3><p>{uiText(label)}{usingCodex?` · ${t("Codex CLI 默认模型")}`:current?` · ${current.provider} / ${current.model}`:''}</p><small>{t("仅用于 AI 图片分析，不影响监控抓取、项目创建及可用的文字研究。保存配置不会自动分析图片。")}</small>{later&&!configured?<p className="ss-vision-later" role="status">{t("已选择稍后配置")}</p>:null}</div><div className="ss-optional-actions"><Link to="/settings?section=vision">{configured?t("查看配置"):t("配置视觉模型")} →</Link>{!configured&&!vision.isPending&&!later?<button onClick={()=>{setLater(true);saveProgress('secondpick-onboarding-vision-later-v1','true')}}>{t("跳过，稍后配置")}</button>:null}</div></section>
  </div>;
}
