import { uiText, t, useLocale } from '../../i18n';
import type { ProjectCard } from "../../api/projectClient";
import { StatusBadge } from "../../components/status/ExecutionStatus";
import { productResearchStatus } from "../../components/status/statusModel";
import { aiLabels, type ProductInsight, type ProductInsights } from "./productInsights";
import { ConditionJudgments } from "../conversation/ConditionJudgments";
import { matchTone, researchTone } from "./evidenceTone";

export function ConditionCell({ insight }: { insight: ProductInsight }) {
  useLocale();
  return <div className="sp-product-insight" title={uiText(insight.detail)}><StatusBadge status={insight.status} tone={matchTone(insight)} /><small>{uiText(insight.reason)}</small></div>;
}

export function ResearchCell({ card, insight, compact=false }: { card: ProjectCard; insight: ProductInsight; compact?:boolean }) {
  useLocale();
  if(compact)return <div className="sp-product-insight ux2-research-cell" title={uiText(insight.aiDetail)}>{insight.assessment?<><StatusBadge tone={researchTone(insight)} status={{kind:insight.ai==='not_met'?'attention':insight.ai==='insufficient_evidence'?'unknown':'ready',label:aiLabels[insight.ai]}}/>{insight.candidate?<small>{t("报告候选 · 已逐项分析")}</small>:<small>{t("已逐项分析 · 实物待核实")}</small>}</>:insight.candidate?<><StatusBadge tone="neutral" status={{kind:'ready',label:'报告候选'}}/><small>{t("尚无可展示的逐项判断")}</small></>:<StatusBadge tone="neutral" status={productResearchStatus(card.research_state)}/>}</div>;
  return <div className="sp-product-insight" title={uiText(insight.aiDetail)}>
    {insight.candidate ? <StatusBadge tone="neutral" status={{ kind: "ready", label: "报告重点候选", reason: insight.aiDetail }} /> : null}
    {insight.assessment ? <><StatusBadge tone={researchTone(insight)} status={{ kind: insight.ai === "not_met" ? "attention" : insight.ai === "insufficient_evidence" ? "unknown" : "ready", label: aiLabels[insight.ai], reason: insight.aiDetail }} /><small className="sp-ai-excerpt">{insight.assessment.summary}</small></> : null}
    <StatusBadge tone="neutral" status={productResearchStatus(card.research_state)} />
    {insight.assessment ? <ConditionJudgments assessment={insight.assessment} criteria={insight.criteria} /> : null}
    {!insight.assessment && card.research_state === "evaluated" ? <small>{t("具体判断请查看商品详情")}</small> : null}
  </div>;
}

export function ProductOverviewStats({ insights, hasReport, hideOutside, candidateOnly, toggleOutside, toggleCandidate }: {
  insights: ProductInsights; hasReport: boolean; hideOutside: boolean; candidateOnly: boolean;
  toggleOutside: () => void; toggleCandidate: () => void;
}) {
  useLocale();
  const candidatesAvailable = insights.version !== null && (!hasReport || insights.reportConfirmed);
  return <section className="sp-product-summary" aria-label={t("项目商品概况")}>
    <div className="sp-product-stats">
      <span className="sp-product-total">{t("已收录 {0} 件", [insights.total])}</span>
      <button type="button" aria-pressed={hideOutside} onClick={toggleOutside}
        title={t("数量按全项目和当前选购目标统计")}>
        {insights.version === null ? t("隐藏明确不符合") : t("隐藏明确不符合（{0} 件）", [insights.counts.outside])}
      </button>
      <button type="button" aria-pressed={candidateOnly} disabled={!candidatesAvailable && !candidateOnly}
        title={t("仅统计目标版本已核对的当前报告明确候选；独立于条件分类，不能相加。不是全项目逐项研究完成数量。")}
        onClick={toggleCandidate}>{t("仅看 AI 报告候选")} <strong>{candidatesAvailable ? insights.candidateCount : "—"}</strong></button>
    </div>
    {!insights.version ? <p className="sp-muted" role="status">{t("目标待确认，历史判断暂作参考。")}</p> : null}
  </section>;
}
