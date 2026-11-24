import { uiText, t, useLocale } from '../../i18n';
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { investigationApi, type InvestigationDetailScope } from "../../api/investigationClient";
import { browserApi, type BrowserJob } from "../../api/browserClient";
import { request } from "../../api/client";
import { CollectionAudit } from "../conversation/CollectionAudit";
import "./investigations.css";

export const investigationLabels: Record<string, string> = {
  pending: "等待确认", approved: "已批准，尚未执行", queued: "执行已受理，尚未开始", running: "执行中",
  new_evidence: "已获得新证据", no_new_evidence: "已执行，无新增证据", needs_attention: "需要人工处理",
  failed: "执行失败", interrupted: "服务重启，执行中断", cancelled: "已取消", manual: "需要询问卖家或人工核实", unsupported: "卖家公开资料调查暂不支持执行",
};
const detailFields: Record<string, string> = {
  description: "商品描述", attributes: "商品属性与版本", images: "商品图片链接",
};
export function useInvestigationList(id: number, listing?: number) {
  return useQuery({ queryKey: ["investigations", id, listing ?? "all"], queryFn: () => investigationApi.list(id, listing), refetchInterval: 3000 });
}

export function useInvestigationSuggestions(id: number, listing?: number, enabled = true) {
  return useQuery({
    queryKey: ["investigation-suggestions", id, listing ?? "all"],
    queryFn: () => investigationApi.suggestions(id, listing),
    enabled,
  });
}

function ExecutionAudit({ job }: { job: number }) {
  useLocale();
  const data = useQuery({ queryKey: ["investigation-browser-job", job], queryFn: () => request<BrowserJob>(`/api/browser/jobs/${job}`),
    refetchInterval: q => !q.state.data || ["queued", "running"].includes(q.state.data.state) ? 2000 : false });
  return data.data ? <CollectionAudit job={data.data} /> : null;
}
export function Investigations({ id, listing, select, firstInvestigation, firstSuggestion, openAutomaticSettings }: {
  id: number; listing?: number; select?: (listing: number) => void; firstInvestigation?: number; firstSuggestion?: number;
  openAutomaticSettings?: () => void;
}) {
  useLocale();
  const cache = useQueryClient();
  const query = useInvestigationList(id, listing);
  const suggestions = useInvestigationSuggestions(id, listing);
  const [pending, setPending] = useState(false), [error, setError] = useState("");
  const [confirmation, setConfirmation] = useState<InvestigationDetailScope | null>(null);
  const confirmationRef = useRef<HTMLDivElement>(null);
  useEffect(() => { setError(""); setConfirmation(null); }, [id, listing]);
  useEffect(() => { if (confirmation) confirmationRef.current?.focus({preventScroll: true}); }, [confirmation]);
  async function run(action: () => Promise<unknown>) {
    if (pending) return;
    setPending(true); setError("");
    try {
      await action();
      void cache.invalidateQueries({ queryKey: ["project", id, "evidence"] });
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally {
      await Promise.all([
        cache.invalidateQueries({ queryKey: ["investigations", id] }),
        cache.invalidateQueries({ queryKey: ["investigation-suggestions", id] }),
      ]);
      setPending(false);
    }
  }

  function detailAction({ listing_id, goal_revision, evidence_key }: InvestigationDetailScope) {
    return <button type="button" disabled={pending} onClick={() => {
      setError("");
      setConfirmation({ listing_id, goal_revision, evidence_key });
    }}>{t("补充商品详情")}</button>;
  }

  function confirmDetail(listingId: number) {
    if (confirmation?.listing_id !== listingId) return null;
    return <div className="sp-investigation-confirm" ref={confirmationRef} tabIndex={-1}>
      <p>{t("访问商品 #{0} 的闲鱼详情一次，并保存获取到的公开资料。", [listingId])}</p>
      <div className="sp-actions">
        <button type="button" className="sp-primary" disabled={pending} onClick={() => void run(async () => {
          await investigationApi.collectDetail(id, confirmation);
          setConfirmation(null);
        })}>{pending ? t("正在提交…") : t("确认访问一次")}</button>
        <button type="button" disabled={pending} onClick={() => { setConfirmation(null); setError(""); }}>{t("取消")}</button>
      </div>
    </div>;
  }

  const items = (query.data?.items ?? []).filter(item => listing === undefined || item.listing_id === listing);
  if (firstInvestigation !== undefined) items.sort((a, b) => Number(b.id === firstInvestigation) - Number(a.id === firstInvestigation));
  const proposed = suggestions.isError ? [] : [...(suggestions.data?.items ?? [])];
  if (firstSuggestion !== undefined) proposed.sort((a, b) => Number(b.listing_id === firstSuggestion) - Number(a.listing_id === firstSuggestion));
  const automatic = query.data?.automatic_detail?.active;
  const terminalKey = items.filter(i => i.job_id && !["queued", "running"].includes(i.job_state ?? "")).map(i => `${i.id}:${i.state}`).join(",");
  useEffect(() => { if (terminalKey) void cache.invalidateQueries({ queryKey: ["project", id] }); }, [terminalKey, id, cache]);
  const suggestionsPanel = proposed.length > 0 && <div className="sp-investigation-suggestions">
      <h3>{t("待核实建议")}</h3>
      {proposed.map(suggestion => {
        const { listing_id, kind, plan } = suggestion;
        return <article className="sp-investigation-row" key={listing_id}>
        <strong>#{listing_id} · {plan.title}</strong>
        {kind === "detail" && <p>{t("建议补充 {0}", [plan.expected_information.map(uiText).join(t("、"))])}</p>}
        {!!(plan.manual_questions.length || plan.seller_public_questions.length) && <ul>
          {[...plan.manual_questions, ...plan.seller_public_questions].map((question, index) => <li key={index}>{question}</li>)}
        </ul>}
        {kind === "detail" && !automatic && (confirmDetail(listing_id) ?? detailAction(suggestion))}
      </article>})}
    </div>;
  return <section className={listing ? "sp-investigations sp-panel" : "sp-investigations"} id={listing ? `listing-investigations-${listing}` : "project-investigations"} aria-label={t("调查建议与执行")}>
    {listing ? <h2>{t("本商品调查与证据缺口")}</h2> : null}
    {automatic && <p>{t("已授权 Agent 在文字研究后自动补充商品详情。")}</p>}
    {openAutomaticSettings && (proposed.some(item => item.kind === "detail")
      || items.some(item => item.kind === "detail" && !item.outdated && !item.job_id && ["pending", "approved"].includes(item.state))) &&
      <div className="sp-investigation-confirm">
        <p>{t("想让 Agent 处理后续补查？可在研究设置中开启自动补充商品详情。")}</p>
        <button type="button" onClick={openAutomaticSettings}>{t("前往研究设置")}</button>
      </div>}
    {query.data?.automatic_research_held ? <p role="status">{t("等待取证处理，自动研究暂缓。")}</p> : null}
    {query.isPending || suggestions.isPending ? <p role="status">{t("正在读取调查建议…")}</p> : null}
    {query.error ? <p role="alert">{t("调查记录加载失败。")}<button onClick={() => void query.refetch()}>{t("重试")}</button></p> : null}
    {suggestions.isError ? <p role="alert">{t("调查建议暂不可读取。")}<button onClick={() => void suggestions.refetch()}>{t("重试")}</button></p> : null}
    {error ? <p role="alert">{uiText(error)}</p> : null}
    {query.isSuccess && suggestions.isSuccess && !items.length && !proposed.length ? <p>{t("暂无需要补充核实的建议。")}</p> : null}
    {firstInvestigation === undefined && suggestionsPanel}
    {proposed.length > 0 && items.length > 0 ? <h3>{t("取证记录")}</h3> : null}
    {items.map(item => <article key={item.id} className="sp-investigation-row" aria-label={t("商品 #{0} 调查", [item.listing_id])}>
      <div className="sp-between"><strong>#{item.listing_id} · {item.plan.title}</strong><span role="status">{t(automatic && item.kind === "detail" && item.state === "pending" ? "待补充详情" : investigationLabels[item.state] ?? "状态待确认")}</span></div>
      {item.plan.automatic_detail && <p className="sp-muted">{t("Agent 自动补充")} · {t("研究 #")}{item.plan.automatic_detail.study_id}</p>}
      {item.kind === "detail" && !item.job_id && item.plan.expected_information.length > 0 &&
        <p>{t("建议补充 {0}", [item.plan.expected_information.map(uiText).join(t("、"))])}</p>}
      {item.outdated ? <p>{t("目标已变化，此计划不能再执行；请取消后重新整理。")}</p> : null}
      {item.plan.manual_questions.length ? <details><summary>{t("需询问卖家或人工核实（不会自动联系）")}</summary><ul>{item.plan.manual_questions.map((q, n) => <li key={n}>{q}</li>)}</ul></details> : null}
      {item.plan.seller_public_questions.length ? <details><summary>{t("卖家公开资料需求（当前不支持执行）")}</summary><ul>{item.plan.seller_public_questions.map((q, n) => <li key={n}>{q}</li>)}</ul></details> : null}
      {item.error_code ? <p>{t("执行原因：")}{item.error_code}{t("。不会自动重试或抢占其他任务。")}</p> : null}
      {item.outcome.new_evidence ? <p>{t("新证据已保存")}{item.outcome.detail_snapshot_ids?.length ? t("（详情记录 {0}）", [item.outcome.detail_snapshot_ids.map(i => `#${i}`).join("、")]) : ""}。{item.outcome.reassessed ? t("已按新证据完成逐项复评；综合报告整合状态见研究概览") : item.outcome.manually_reassessed ? t("已有后续手动逐项研究") : t("待重新评估；原报告和历史判断尚未按新证据更新")}。</p> : null}
      {!!item.outcome.updated_fields?.length && <p>{t("本次补到 {0}", [item.outcome.updated_fields.map(key => t(detailFields[key] ?? key)).join(t("、"))])}</p>}
      {item.job_state === "completed" && !!item.outcome.missing_fields?.length &&
        <p>{t("仍缺 {0}", [item.outcome.missing_fields.map(key => t(detailFields[key] ?? key)).join(t("、"))])}</p>}
      {item.plan.reason && <p className="sp-investigation-basis">
        <strong>{t("建议依据")}</strong>{" "}{uiText(item.plan.reason)}
      </p>}
      {item.kind === "detail" && !item.outdated && (!automatic || item.state === "approved") &&
        ["pending", "approved"].includes(item.state) && confirmDetail(item.listing_id)}
      <div className="sp-actions">
        {select ? <button onClick={() => select(item.listing_id)}>{t("查看商品证据")}</button> : null}
        {item.kind === "detail" && !item.outdated && confirmation?.listing_id !== item.listing_id &&
          (!automatic || item.state === "approved") && ["pending", "approved"].includes(item.state) && detailAction(item)}
        {!item.job_id && item.state !== "cancelled" ? <button disabled={pending} onClick={() => void run(async () => {
          await investigationApi.cancel(id, item.id);
          if (confirmation?.listing_id === item.listing_id) setConfirmation(null);
        })}>{item.state === "approved" ? t("取消未执行调查") : t("跳过")}</button> : null}
        {item.job_id && ["queued","running","needs_attention"].includes(item.state) && ["queued","running"].includes(item.job_state ?? "") ? <button disabled={pending} onClick={() => void run(() => browserApi.cancel(item.job_id!))}>{t("取消执行")}</button> : null}
        {item.job_id && item.stage === "waiting_verification" && item.job_state === "running" ? <button disabled={pending} onClick={() => void run(() => browserApi.resumeVerification(item.job_id!))}>{t("已在浏览器完成验证，继续")}</button> : null}
      </div>
      <small>{t("目标 v{0}", [item.goal_revision])} · {t("调查 #")}{item.id}{item.job_id ? ` · BrowserJob #${item.job_id}` : ""}
        {" "}{t("· 来源研究")}{" "}{item.plan.source_study_ids.map(i => `#${i}`).join("、") || t("用户指定 / 收藏")}</small>
      {item.job_id ? <ExecutionAudit job={item.job_id} /> : null}
    </article>)}
    {firstInvestigation !== undefined && suggestionsPanel}
  </section>;
}
