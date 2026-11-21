import { t, useLocale } from "../../i18n";
import { useGoalContinuity } from "./GoalContinuity";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { monitorApi } from "../../api/monitorClient";
import { Link } from "react-router-dom";
import { marketHref } from "../market/marketAnalysis";
import { useContextHref } from "./contextNavigation";
import { useProjectAgent } from "./ProjectAgent";
import { defaultAgentScope } from "./agentContext";
import { ArrowUpRight, Sparkles, ArrowRight, LineChart, Play } from "lucide-react";
import { type ProjectOverview, type Report } from "../../api/projectClient";
import { Panel, date } from "./projectUi";
import { OverviewChanges } from "./OverviewChanges";
import { OverviewRuntime } from "./OverviewRuntime";
import { EvidenceChanges } from "./EvidenceChanges";
import { OverviewPicks, OverviewOtherPicks } from "./OverviewPicks";
import { overviewReport, reportOpening } from "./overviewReport";
import { overviewJourney } from "./overviewJourney";
import { FullResearchReport } from "./FullResearchReport";
import { ReportScopeSummary } from "./ReportScopeSummary";
import { evidenceText } from "../inspector/evidencePresentation";
import { VisualSummary } from "../inspector/VisualSummary";
import { VisualInvestigation } from "../inspector/VisualInvestigation";
import { ProjectGuide, projectGuide } from "./ProjectGuide";
import { ProjectGoalCard } from './ProjectGoalCard';
import "./overview.css";

export function Overview({ data, go, select, openImageEvidence, busy, action }: {
  data: ProjectOverview; go: (view: string) => void; select: (id: number) => void; busy: boolean;
  openImageEvidence: (id: number) => void;
  action: (fn: () => Promise<unknown>) => Promise<void>;
}) {
  const locale = useLocale();
  const [reading, setReading] = useState<Report | null>(null);
  const [visualOpen, setVisualOpen] = useState(false);
  const summary = overviewReport(data), report = data.report, baseJourney = overviewJourney(data);
  const opening = report && reportOpening(report.content);
  const hasAssessments = summary.candidates.some(({ assessment }) => assessment);
  const shortOpening = opening && opening.length <= 240 && opening.split(/[。！？]+|[.!?](?:\s+|$)/u).filter(part => part.trim()).length <= 3 ? opening : null;
  const conclusion = summary.conclusion ?? (!hasAssessments ? shortOpening : null);
  const contextual = useContextHref(data.project.id), agent = useProjectAgent();
  const continuity = useGoalContinuity(), goalState = continuity.state;
  const unresolvedGoal = !data.project.goal.trim() || !continuity.loading && (goalState === "unknown" || goalState === "unlinked");
  const needsGoalSetup = !report && unresolvedGoal && !["running", "queued", "completed"].includes(baseJourney.kind);
  const monitors = useQuery({queryKey:['monitors',data.project.id],queryFn:()=>monitorApi.list(data.project.id),enabled:!report,retry:false,refetchInterval:report?false:5000});
  const journey = needsGoalSetup ? { ...baseJourney, kind: "goal", title: "先确认你的选购目标", description: "当前目标尚未明确或暂不可核对。先确认预算和关键条件，已有商品仍可浏览。", action: "核对选购目标", step: 0 } : report ? baseJourney : projectGuide(data,monitors.isError?undefined:monitors.data);
  const unlinked = goalState === "unlinked" || !!report && data.goal_context?.report_current === false;
  const evidenceChanged = report?.evidence_current === false;
  const historical = unlinked || evidenceChanged || goalState === "unknown";
  const ask = () => agent.open(defaultAgentScope(data, !report && !data.total ? "monitors" : "overview"));
  const picks = <OverviewPicks data={data} summary={summary} historical={historical} select={select} go={go}/>;
  const preferredIds = historical ? [] : summary.candidates.filter(item => item.card && item.emphasis === "primary").map(item => `#${item.id}`);
  const judgment = conclusion ?? (historical ? t("先核对变化，再参考这份结论") : preferredIds.length
    ? t("优先核对 {0}，确认关键条件后再决定是否下单。", [new Intl.ListFormat(locale).format(preferredIds)])
    : t(hasAssessments ? "优先核对下列候选的关键条件，再决定是否下单。" : "已有研究报告，打开全文查看本轮判断。"));
  return <div className="sp-overview">
    {!report && <ProjectGuide key={`guide-${data.project.id}`} data={data} go={go}/>}
    <ProjectGoalCard key={`goal-${data.project.id}`} data={data} compact={!!report}/>
    <div className={report ? "sp-overview-priority" : undefined}>
    <div className="sp-overview-priority-main">
    <Panel variant="emphasis" className={`sp-report sp-current-report sp-overview-hero${historical ? " sp-report-historical" : ""}`}>
      <div className="sp-between">{report ? <h2 className="sp-decision-heading"><Sparkles size={20} aria-hidden="true"/> {t("你的选购判断")}</h2> : <p className="sp-eyebrow"><Sparkles size={16} />{t("开始你的选购研究")}</p>}
        <span className={`sp-journey-tag sp-journey-${journey.kind}`}>{journey.kind === "running" ? t("研究进行中") : journey.kind === "paused" ? t("研究暂停") : journey.kind === "completed" ? t("项目已结束") : journey.kind === "goal" ? data.policy.paused ? t("目标待确认 · 研究已暂停") : t("目标待确认") : report ? t("已有研究报告") : t("尚无研究报告")}</span></div>
      {report ? <>
        <p className="sp-overview-conclusion">{judgment}</p>
        <p className="sp-decision-report-meta">{t("报告 #")}{report.id} · {date(report.created_at)}</p>
        {historical ? <p className="sp-overview-caution">{evidenceChanged ? t("商品证据已有更新，本结论仍基于原快照。") : unlinked ? t("报告尚未与当前目标完成衔接，候选仅作历史参考。") : t("目标适用性暂不可确认，保留原报告供核对。")}</p> : null}
        {picks}
        <div className="sp-actions sp-decision-actions"><button className="sp-primary" onClick={ask}><Sparkles size={15} />{t("带着结论继续问")}</button><button onClick={() => setReading({ ...report })}>{t("阅读完整报告")}<ArrowUpRight size={14} /></button></div>
      </> : <>
        <h2 className="sp-overview-welcome">{t(journey.title)}</h2><p className="sp-overview-intro">{t(journey.description)}</p>
        <div className="sp-actions">{needsGoalSetup ? <Link className="sp-primary" to={contextual(`/projects/${data.project.id}?view=overview&editGoal=1`)}>{t(journey.action)}<ArrowRight size={15}/></Link> : <button className="sp-primary" onClick={() => go(journey.view)}>{t(journey.action)}<ArrowRight size={15}/></button>}{data.total ? journey.view!=="products" ? <button onClick={() => go("products")}>{t("先浏览")}{" "}{data.total} {" "}{t("件商品")}</button> : null : !needsGoalSetup ? <button className="sp-overview-agent-link" onClick={ask}>{t("和 Agent 梳理采集计划")}</button> : null}</div>
      </>}
    </Panel>
    {report && <OverviewOtherPicks data={data} summary={summary} select={select}/>}
    </div>
      {report && <aside className="sp-overview-priority-aside" aria-label={t("下一步与重要变化")}>
      <OverviewChanges data={data} go={go} select={select} busy={busy} action={action}/>
      <Panel className="sp-overview-next">
          <h2><Play size={17} aria-hidden="true"/> {t("接下来")}</h2>
          <h3>{t(journey.title)}</h3>
          <button className="sp-primary" onClick={() => go(journey.view)}>{t(journey.action)}<ArrowRight size={15}/></button>
          <Link className="sp-overview-market-link" to={contextual(marketHref(data.project.id))}><LineChart size={15}/>{t("查看挂牌行情")}</Link>
      </Panel>
      </aside>}
    </div>
    <div className={report ? "sp-overview-grid sp-overview-followup" : "sp-overview-grid"}>
      <div className="sp-overview-main">
        {!report && <Panel>{picks}</Panel>}
        {report && <details className="sp-secondary-details"><summary>{t("这份结论的依据与适用范围")}</summary><ReportScopeSummary data={data}/><p className="sp-muted">{t("候选旁的价格是当前已保存挂牌价；原文价格以当时输入为准。")}</p><p className="sp-muted">{data.pending} {t("件当前版本未纳入报告，不等于应调用 AI 的数量。")}</p><button onClick={() => go("research")}>{t("查看覆盖与历史报告 →")}</button></details>}
        {summary.concerns.length ? <details className="sp-secondary-details sp-overview-concerns"><summary>{t("下单前，先问清这些")}</summary><ul>{summary.concerns.slice(0, 3).map((item, index) => <li key={`${item.listingId}:${item.criterion_id}:${index}`}><button onClick={() => select(item.listingId)}>{t("商品 #")}{item.listingId}</button><span className="sp-concern-kind">{item.status === "CONFLICT" ? t("证据冲突") : item.status === "UNKNOWN" ? t("信息不足") : t("与要求不符")}</span><OverviewExcerpt text={item.reason}/></li>)}</ul><p className="sp-muted">{t("来自本报告批次的逐项判断；信息缺失不等于不合格，也不代表已覆盖所有风险。")}</p></details> : null}
      </div>
      <aside className="sp-overview-aside" aria-label={t("下一步与重要变化")}>
        {!report && <OverviewChanges data={data} go={go} select={select} busy={busy} action={action}/>}
        <details className="sp-secondary-details"><summary>{t("证据变化与待复评")}</summary><EvidenceChanges data={data} compact /></details>
      </aside>
    </div>
    <details className="sp-overview-more"><summary>{t("运行详情")}{" "}<span>{t("监控、研究任务与覆盖范围")}</span></summary><OverviewRuntime data={data} go={go}/></details>
    <details className="sp-overview-more" onToggle={event => setVisualOpen(event.currentTarget.open)}><summary>{t("图片证据与视觉调查")}{" "}<span>{t("按需查看，不会自动分析图片")}</span></summary>{visualOpen ? <Panel><p className="sp-muted">{t("图片已缓存不代表 AI 已查看；AI 观察也不是独立核验。以下仅查看重点候选或收藏前 3 件，不重写已保存报告。")}</p><VisualInvestigation taskId={data.project.id} select={select}/>{(summary.candidates.length ? summary.candidates.map(c => c.id) : data.favorites).slice(0, 3).map(id => <VisualSummary key={id} taskId={data.project.id} listingId={id} select={openImageEvidence}/>)}{!summary.candidates.length && !data.favorites.length ? <p>{t("暂无明确重点范围，可在商品详情查看已有图片证据。")}</p> : null}</Panel> : null}</details>
    {report && <ProjectGuide key={`guide-${data.project.id}`} data={data} go={go}/>}
    {reading ? <FullResearchReport report={reading} latest={report} close={() => setReading(null)} readLatest={() => { if (report) setReading({ ...report }); }}/> : null}
  </div>;
}

function OverviewExcerpt({ text }: { text: string }) {
  useLocale();
  return text.length > 180 ? <details className="sp-overview-excerpt"><summary><span>{text}</span><small>{t("展开原文")}</small></summary></details> : <p className="sp-overview-reason">{text}</p>;
}
