import { t, useLocale } from "../../i18n";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, Image } from "lucide-react";
import { VisualActions } from "./VisualActions";
import { VisualInvestigationEntry } from "./VisualInvestigation";
import { ObservationReview } from "./ObservationReview";
import { useQuery } from "@tanstack/react-query";
import { request } from "../../api/client";
import { validObservations, currentFindings, highImpact, type VisualObservation } from "./visualPresentation";
import "./visual-evidence.css";

export interface VisualView {
  task_id:number; listing_id:number; goal_revision:number; state:string;
  approval_allowed:boolean; approval_blocked_reason:string; execution_enabled:boolean;
  configuration_enabled?:boolean;
  images:{media_id:number; sha256:string; width:number; height:number; source_url:string}[];
  observations:{id:string; listing_id:number; study_id:number; run_id:string; media_id:number; sha256:string;
    visible_content:string; limited_inference:string; uncertainty:string; status:string; provider:string; model:string;
    review_state:string; independently_verified:false; mode:string; freshness?:"fresh"|"stale"|"invalid"|"unknown";freshness_reasons?:string[];
    subject?:string;affects_criteria?:string[];origin?:string;source_type?:string;review_reason?:string;
    automatic?:boolean;decision_relevant?:boolean;
    original_visible_content?:string;original_limited_inference?:string;original_uncertainty?:string;human_review_action?:string;review_revision?:number;review_history?:{revision:number;action:string;reason:string}[];
    references:{study_id:number; criterion_id:string; status:string}[]}[];
  dependency_signature?:string;accepted_observation_ids?:string[];
  rejected_observations:number; unavailable_images:number;
  failures:{study_id:number; state:string; reason:string;error_code?:string}[];
  visual_decision?:{action:string;state:string;reasons:string[];gates:string[];reusable_observation_ids:string[];execution_enabled:false;
    suggested_checks?:{criterion_id:string;description:string;priority:"hard"|"soft";status:"UNKNOWN"|"CONFLICT"}[];
    dependent_studies?:{study_id:number;state:string;observation_ids:string[]}[]};
}

export function ImageFindings({taskId,rows,decision=false}:{taskId:number;rows:VisualObservation[];decision?:boolean}) {
  if (!rows.length) return null;
  return <section className="visual-current-findings" aria-label={t(decision?"购买相关的图片发现":"图片发现")}>
    <h4>{t(decision?"购买相关的图片发现":"图片发现")}</h4>
    <ul>{rows.map(o=><li key={o.id}>
      <strong>{decision?`#${o.listing_id} · `:""}{o.visible_content}</strong>
      <small>{o.review_state==="pending_review"?t("AI 图片观察 · 待复核"):t("AI 图片观察 · 非独立核验")}{o.uncertainty ? ` · ${o.uncertainty}` : ""}</small>
      <a href={`/api/projects/${taskId}/listings/${o.listing_id}/visual-images/${o.media_id}?sha256=${encodeURIComponent(o.sha256)}`} target="_blank" rel="noreferrer">{t("查看来源图片 #")}{o.media_id}</a>
    </li>)}</ul>
  </section>;
}

const freshnessReasons:Record<string,string>={
  same_pixels_goal_and_analysis:"图片、目标与分析版本一致",image_content_changed:"图片内容已变化",goal_changed:"选购目标已变化",
  item_evidence_changed:"商品文字或身份绑定已变化",analysis_model_changed:"视觉模型配置已变化",
  analysis_instructions_sha256_changed:"观察指令已变化",analysis_schema_sha256_changed:"观察协议已变化",analysis_purpose_changed:"观察用途已变化",
  observation_rejected_or_revoked:"观察已被标无效或撤销",observation_questioned:"观察存在人工异议",requires_human_review:"该观察尚待人工复核",
  original_image_unavailable:"原图片内容暂不可验证",analysis_version_unrecorded:"历史记录没有分析版本指纹",current_model_unknown:"当前模型配置无法确认",
  valid_uncertainty_not_positive_evidence:"只记录看不清或未展示，不作为符合条件的依据"
};

export function VisualEvidence({taskId,listingId,studyId,referencedByStudy,onQuestion,compact=false,initiallyOpen=false}:{
  taskId:number;listingId?:number;studyId?:number;referencedByStudy?:number;
  onQuestion?:(o:VisualObservation)=>void;compact?:boolean;initiallyOpen?:boolean}) {
  useLocale();
  const [open, setOpen] = useState(initiallyOpen);
  const summary = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!compact || !initiallyOpen) return;
    const frame = requestAnimationFrame(() => summary.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [compact, initiallyOpen]);
  const base=`/api/projects/${taskId}/listings/${listingId}`;
  const query=useQuery({queryKey:["visual-evidence",taskId,listingId,studyId],retry:false,
    queryFn:()=>request<VisualView>(studyId?`/api/projects/${taskId}/visual-studies/${studyId}`:`${base}/visual-evidence`),staleTime:0,
    refetchInterval: q=>!studyId&&q.state.data?.configuration_enabled?15000:false});
  const data=query.data;
  const available = !query.error && data && Array.isArray(data.images) && Array.isArray(data.observations);
  const compactStatus = query.isLoading ? t("读取状态…") : !available ? t("视觉证据暂不可用")
    : !data.execution_enabled ? t("视觉执行已关闭") : !data.approval_allowed ? t("暂不能发起审批") : null;
  const findings=compact&&available ? currentFindings(validObservations(data,taskId,listingId)) : [];
  function panel(content?: ReactNode) {
    return compact ? <><ImageFindings taskId={taskId} rows={findings}/><details className="sp-listing-visual" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary ref={summary}>
        <span className="sp-listing-visual-icon"><Image size={16} aria-hidden="true" /></span>
        <span className="sp-listing-visual-label">
          <span>{t(findings.length ? "图片依据与高级操作" : available && data.execution_enabled ? "分析图片" : "查看图片分析")}</span>
          {compactStatus && <small className="sp-listing-visual-status">{compactStatus}</small>}
        </span>
        <ChevronDown className="sp-listing-visual-chevron" size={15} aria-hidden="true" />
      </summary>{open && content}
    </details></> : content;
  }
  if (compact && !open) return panel();
  if(query.isLoading)return panel(<section className="inspector-block"><h3>{t("图片观察与审批")}</h3><p role="status">{t("正在读取本地视觉证据…")}</p></section>);
  if(!available)return panel(<section className="inspector-block"><h3>{t("图片观察与审批")}</h3><p role="status">{t("视觉证据暂不可用；原文字研究不受影响。")}</p></section>);
  const imageUrl=(media:number,hash:string)=>`/api/projects/${taskId}/listings/${data.listing_id}/visual-images/${media}?sha256=${encodeURIComponent(hash)}`;
  const resolvedBase=`/api/projects/${taskId}/listings/${data.listing_id}`;
  const validated=validObservations(data,taskId,listingId);
  const observations=validated.filter(o=>referencedByStudy===undefined || o.references?.some(r=>r.study_id===referencedByStudy));
  return panel(<section className="inspector-block visual-evidence" aria-label={t("图片观察与审批")}>
    <h3>{t("图片观察与审批")}</h3><p>{t("卖家声明、未检查图片、AI 图片观察与独立核验是不同证据。AI 看图不等于实物已核验。")}</p>
    {!studyId&&referencedByStudy===undefined&&listingId!==undefined?<VisualInvestigationEntry taskId={taskId} listingId={listingId}/>:null}
    {referencedByStudy!==undefined?<p>{t("仅列出研究 #")}{referencedByStudy} {" "}{t("实际引用且当前可追溯的观察；原始判断保留，失效来源不会补造成有效证据。")}</p>:null}
    {data.visual_decision?<div aria-label={t("视觉研究决策")}><p>{data.visual_decision.reasons.map(reason => t(reason)).join("；")}</p>
      <p>{t("当前可复用")}{" "}{data.visual_decision.reusable_observation_ids.length} {" "}{t("条观察。决策不会自动执行或安排研究。")}</p>
      {data.visual_decision.dependent_studies?.some(s=>s.state!=="fresh")?<p role="status">{t("已有研究判断引用的视觉证据需要重新评估；原结果保留，不自动复评或整合报告。")}</p>:null}
      {data.visual_decision.action==="needs_analysis"&&data.visual_decision.gates.length?<p>{t("仍需满足审批、预算或当前调度条件；本阶段不开放真实执行。")}</p>:null}</div>:null}
    {!observations.length?<p className="le-empty">{t("暂无有效 AI 图片观察。")}{data.images.length?t("已有本地图片，尚无可用观察。"):t("仅有 URL 或缺少通过校验的本地图。")}</p>:null}
    {observations.map(o=><article key={o.id} className="visual-observation">
      <h4>{t("商品 #")}{o.listing_id} {" "}{t("· 图片 #")}{o.media_id}</h4><img src={imageUrl(o.media_id,o.sha256)} alt={t("观察依据：商品 {0} 的图片 {1}", [o.listing_id, o.media_id])} loading="lazy"/>
      <p className="visual-state">{o.mode==="mock"?t("离线 Mock · "):""}{t("AI 图片观察 · 非独立核验 ·")}{" "}{o.review_state==="pending_review"?t("待人工复核，未用于判断"):o.review_state==="historical"?t("历史版本，非当前证据"):o.review_state==="not_accepted"?t("人工未接受，未用于判断"):t("引用校验通过")}</p>
      {o.freshness?<p>{t("研究新鲜度：")}{({fresh:t("当前可复用"),stale:t("需要重新评估或复核"),invalid:t("证据无效"),unknown:t("缺少版本信息，暂不能确认")})[o.freshness]}</p>:null}
      <p>{o.status==="unreadable"?t("看不清，无法判断"):o.status==="not_shown"?t("该部位未展示"):o.visible_content}</p>
      {o.limited_inference?<p>{t("有限推断：")}{o.limited_inference}</p>:null}<p>{t("观察限制：")}{o.uncertainty}</p>
      {highImpact.has(o.subject??"")?<p className="visual-caution">{t("高影响观察：包装印刷图、数量、身份及内部状态须另行核实，人工接受也不等于独立验真。")}</p>:null}
      {o.review_reason?<p>{t("复核说明：")}{o.review_reason}</p>:null}
      <p><a href={imageUrl(o.media_id,o.sha256)} target="_blank" rel="noreferrer">{t("查看来源图片 #")}{o.media_id}</a>{onQuestion?<button type="button" onClick={()=>onQuestion(o)}>{t("就这条观察准备追问")}</button>:null}</p>
      {onQuestion?<p className="sp-muted">{t("仅打开问题草稿，不发送图片、不提交研究。是否采用观察仍需核对来源。")}</p>:null}
      <ObservationReview key={`${o.id}:${o.review_revision??0}`} o={o} base={resolvedBase} refresh={()=>{void query.refetch();}}/>
      <details><summary>{t("图片来源、版本与研究引用")}</summary><p>{o.provider} / {o.model} {" "}{t("· 研究 #")}{o.study_id} {" "}{t("· 运行")}{" "}{o.run_id}</p><p>SHA-256：<code>{o.sha256}</code></p><p>{data.images.find(i=>i.media_id===o.media_id)?.source_url}</p>
        {o.freshness_reasons?.length?<p>{t("版本检查：")}{o.freshness_reasons.map(reason=>freshnessReasons[reason]??"观察绑定或版本未通过当前检查").join("；")}</p>:null}
        <p>{t("观察标识：")}<code>{o.id}</code></p>
        {o.references?.length?<ul>{o.references.map((r,i)=><li key={i}><a href={`/projects/${taskId}?view=research#research-run-${r.study_id}`}>{t("研究 #")}{r.study_id}</a> {" "}{t("· 条件")}{" "}{r.criterion_id} · {r.status}{t("（原快照引用，不代表当前仍有效）")}</li>)}</ul>:<p>{t("尚无研究判断引用此观察。")}</p>}</details>
    </article>)}
    {data.rejected_observations||validated.length!==data.observations.length?<p role="status">{t("部分记录未通过归属或版本校验，未作为视觉事实展示。")}</p>:null}
    {data.unavailable_images?<p>{t("部分图片只有 URL、缺失或未通过本地校验。")}</p>:null}
    {data.images.some(i=>!validated.some(o=>o.media_id===i.media_id && o.freshness==='fresh' && o.review_state==='accepted'))?<details><summary>{t("尚无当前可用观察的本地图片")}</summary><p>{t("本地文件或浏览器预览不等于模型实际查看，也不证明图片内容已核实。")}</p>
      {data.images.filter(i=>!validated.some(o=>o.media_id===i.media_id && o.freshness==='fresh' && o.review_state==='accepted')).map(i=><p key={i.media_id}><a href={imageUrl(i.media_id,i.sha256)} target="_blank" rel="noreferrer">{t("本地图片 #")}{i.media_id}</a> · {i.width}×{i.height} · <code>{i.sha256}</code></p>)}</details>:null}
    {data.failures?.map(f=><p key={f.study_id}>{t("研究 #")}{f.study_id}：{f.reason}</p>)}
    {!studyId&&referencedByStudy===undefined?<VisualActions key={`${taskId}:${listingId}`} data={data} base={resolvedBase} refresh={()=>{void query.refetch();}}/>:null}
  </section>);
}
