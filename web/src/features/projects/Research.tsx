import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, FileSearch, Plus, RotateCcw, Settings2 } from "lucide-react";
import { t, uiText, useLocale } from "../../i18n";
import { projectApi, type ProjectOverview, type Study } from "../../api/projectClient";
import { investigationApi, type AutomaticDetailPolicy, type Investigation } from "../../api/investigationClient";
import { ExecutionStatus, StatusBadge, useExecutionStatus } from "../../components/status/ExecutionStatus";
import { researchExecution, researchScheduling, studyStatus } from "../../components/status/statusModel";
import { AutomaticVisualResearch } from "../inspector/AutomaticVisualResearch";
import { ConditionJudgments } from "../conversation/ConditionJudgments";
import { VisualEvidence } from "../inspector/VisualEvidence";
import { visualQuestionScope } from "../inspector/visualQuestion";
import { AgentResearchStatus } from "./AgentResearchStatus";
import { useGoalContinuity } from "./GoalContinuity";
import { Investigations, investigationLabels, useInvestigationList, useInvestigationSuggestions } from "./Investigations";
import { useProjectAgent } from "./ProjectAgent";
import { ReportHistory } from "./ReportHistory";
import { ReportScopeSummary } from "./ReportScopeSummary";
import { defaultAgentScope } from "./agentContext";
import { Modal, Panel, date } from "./projectUi";
import { researchConclusion, researchOrigin, researchPurpose } from "./researchPresentation";
import { useEntryHref } from "./contextNavigation";
import "./research-activity.css";

type ResearchProps = {
  data: ProjectOverview;
  action: (fn: () => Promise<unknown>) => Promise<void>;
  busy: boolean;
  select?: (listing: number) => void;
};

type InvestigationTarget = { record: number } | { suggestion: number };

export function Research({ data, action, busy, select }: ResearchProps) {
  useLocale();
  const agent = useProjectAgent();
  const { hash } = useLocation();
  const [origin, setOrigin] = useState("全部");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [investigation, setInvestigation] = useState<InvestigationTarget | null>(null);
  const [resource, setResource] = useState<"coverage" | "reports" | null>(null);
  const manual = useRef<HTMLDetailsElement>(null);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const investigationTrigger = useRef<HTMLButtonElement>(null);
  const taskId = data.project.id;
  const entry = useEntryHref(taskId);
  const resourcePanelId = `research-activity-context-${taskId}`;
  const activeResource = resource === "reports" && !data.goal_context ? null : resource;
  const { data: investigationData, isError: investigationUnavailable, isPending: investigationLoading,
    refetch: reloadInvestigations } = useInvestigationList(taskId);
  const queryClient = useQueryClient();
  const automaticDetail = investigationData?.automatic_detail;
  const setAutoDetail = useMutation({
    mutationFn: ({policy, enabled}: {policy:AutomaticDetailPolicy; enabled:boolean}) =>
      investigationApi.setAutomaticDetail(taskId, policy, enabled),
    onSuccess: () => queryClient.invalidateQueries({queryKey:["investigations", taskId]}),
  });
  const goalRevision = data.goal_context?.current_revision;
  const goalUnavailable = useGoalContinuity().state !== "unversioned";
  const schedule = useExecutionStatus(researchScheduling(data));
  const execution = useExecutionStatus(researchExecution(data));
  const current = execution.kind === "attention" && schedule.kind !== "attention"
    ? { kind: "waiting" as const, label: "本项目研究当前空闲" } : execution;
  const blocking = schedule.kind === "attention"
    ? data.studies.find(study => study.state === "failed" && ["initial", "incremental"].includes(study.kind)
      && (goalRevision === undefined || study.goal_revision === goalRevision))
    : undefined;
  const anchor = /^#research-run-[1-9]\d*$/.test(hash) ? hash.slice(1) : undefined;
  const hasAnchor = !!anchor && data.studies.some(study => `research-run-${study.id}` === anchor);
  useEffect(() => {
    if (!hasAnchor || !anchor) return;
    const frame = requestAnimationFrame(() => document.getElementById(anchor)?.scrollIntoView?.({ block: "start" }));
    return () => cancelAnimationFrame(frame);
  }, [anchor, hasAnchor]);

  function priority(study: Study) {
    if (study.id === blocking?.id) return 0;
    if (study.state === "running") return 1;
    if (study.state === "queued") return 2;
    return 3;
  }

  const origins = [...new Set(data.studies.map(researchOrigin))];
  const activeOrigin = origins.some(label => label === origin) ? origin : "全部";
  const activities = data.studies
    .filter(study => activeOrigin === "全部" || researchOrigin(study) === activeOrigin || `research-run-${study.id}` === anchor)
    .sort((a, b) => priority(a) - priority(b));
  const completed = !!data.policy.completed || data.project.status === "completed";
  const cannotStart = busy || !data.total || goalUnavailable || !!data.policy.paused || completed;
  const activeStudy = data.studies.some(study => study.state === "queued" || study.state === "running")
    || data.research_work?.gate === "active";
  const retryStudy = current.kind === "attention" && goalRevision !== undefined && !goalUnavailable
    ? blocking : undefined;
  const checkDriver = retryStudy && /^Codex request failed \((?:unsupported_configuration|configuration_parse|unsupported_argument|configuration_value|dependency_missing|authentication|credential_unavailable)\)\.$/.test(retryStudy.error ?? "");
  const visibleStatus = retryStudy
    ? { ...current, reason: t("研究 #{0} 未完成，自动研究暂时受阻。", [retryStudy.id]) }
    : current.reason === "自动研究未启用，可手动提交研究。" ? { ...current, reason: undefined } : current;
  const { evaluated, under_ai: scheduled } = data.coverage;
  const suggestions = useInvestigationSuggestions(taskId, undefined,
    !!investigationData && !investigationUnavailable && !automaticDetail?.active && !completed && !!data.total);
  type AttentionItem = { listing: number; title: string; label: string; description: string; target: InvestigationTarget };
  const pendingRecords = investigationUnavailable ? [] : (investigationData?.items ?? []).flatMap((item): AttentionItem[] => {
    if (item.kind !== "detail" || item.outdated) return [];
    const details = item.plan.expected_information.join("、") || item.plan.objective;
    const row = { listing: item.listing_id, title: item.plan.title, description: details, target: { record: item.id } };
    if (item.job_id && item.job_state === "running" && item.stage === "waiting_verification") {
      return [{ ...row, label: "取证等待安全验证" }];
    }
    if (completed || item.job_id) return [];
    if (item.state === "pending" && !automaticDetail?.active) return [{ ...row, label: "取证待确认" }];
    if (item.state === "approved") return [{ ...row, label: "取证待执行" }];
    return [];
  });
  const pendingSuggestions: AttentionItem[] = !investigationData || investigationUnavailable || automaticDetail?.active || completed || suggestions.isError
    ? [] : (suggestions.data?.items ?? []).filter(item => item.kind === "detail").map(item => ({
      listing: item.listing_id, title: item.plan.title, label: "取证待确认", description: item.plan.expected_information.join("、"),
      target: { suggestion: item.listing_id },
    }));
  const first = pendingRecords.find(item => item.label === "取证等待安全验证") ?? pendingRecords[0] ?? pendingSuggestions[0];
  const pendingCount = new Set([...pendingRecords, ...pendingSuggestions].map(item => item.listing)).size;
  const automaticDetails = new Map<number, Investigation>();
  if (!investigationUnavailable) {
    for (const item of investigationData?.items ?? []) {
      const source = item.plan.automatic_detail?.study_id;
      if (source !== undefined && !automaticDetails.has(source)) automaticDetails.set(source, item);
    }
  }

  function closeSettings() {
    setSettingsOpen(false);
    settingsButton.current?.focus();
  }
  function openInvestigation(target: InvestigationTarget, trigger: HTMLButtonElement) {
    investigationTrigger.current = trigger;
    setInvestigation(target);
  }
  function closeInvestigations() {
    setInvestigation(null);
    const trigger = investigationTrigger.current;
    (trigger?.isConnected ? trigger : settingsButton.current)?.focus({ preventScroll: true });
  }

  function resourceButton(key: NonNullable<typeof resource>, label: string, accessibleLabel?: string) {
    const expanded = activeResource === key;
    return <button type="button" className="sp-research-resource-link" aria-label={accessibleLabel}
      aria-expanded={expanded} aria-controls={resourcePanelId}
      onClick={() => setResource(expanded ? null : key)}>
      <ChevronRight size={12} aria-hidden="true" />{label}
    </button>;
  }

  return <div className="sp-research-page">
    <Panel className="sp-research-today">
      <div className="sp-research-today-status">
        <ExecutionStatus status={visibleStatus}>
          {!retryStudy && schedule.label !== visibleStatus.label && <StatusBadge status={schedule} live />}
        </ExecutionStatus>
        {checkDriver && <p className="sp-research-driver">
          {t("上次失败涉及 AI 驱动配置或授权。")}{" "}
          <Link to={entry("/settings?section=codex")}>{t("检查 AI 研究驱动")}</Link>
        </p>}
      </div>
      <div className="sp-research-tools" role="group" aria-label={t("研究操作")}>
        {retryStudy ? <button type="button" className="sp-primary" disabled={busy || activeStudy}
          onClick={() => void action(() => projectApi.retry(taskId, retryStudy.id, goalRevision))}>
          <RotateCcw size={15} aria-hidden="true" />{t("重试研究")}
        </button> : null}
        <details ref={manual} className="sp-research-manual">
          <summary><Plus size={15} aria-hidden="true" />{t("手动研究")}</summary>
          <div className="sp-research-manual-choices">
            <button type="button" disabled={cannotStart} onClick={() => {
              if (manual.current) manual.current.open = false;
              void action(() => projectApi.study(taskId, undefined, undefined, undefined, goalRevision));
            }}>{t("研究下一个有限批次")}</button>
            <button type="button" disabled={!data.total} onClick={() => {
              if (manual.current) manual.current.open = false;
              agent.open({ ...defaultAgentScope(data, "research"), question: "深入调查这些商品，请重点核实：" });
            }}>{t("指定商品或问题")}</button>
          </div>
        </details>
        <button type="button" ref={settingsButton} onClick={() => setSettingsOpen(true)}>
          <Settings2 size={15} aria-hidden="true" />{t("研究设置")}
        </button>
      </div>
    </Panel>

    {first && <section className="sp-research-attention" aria-label={t("待处理取证")}>
      <div className="sp-research-attention-summary">
        <div className="sp-research-attention-heading">
          <strong>{t(first.label)} · {t("商品 #{0}", [first.listing])}</strong>
          {first.title && <span title={first.title}>{first.title}</span>}
        </div>
        {first.description && <p>{uiText(first.description)}</p>}
      </div>
      <div className="sp-research-attention-action">
        {pendingCount > 1 && <small>{t("还有 {0} 项待处理", [pendingCount - 1])}</small>}
        <button type="button" onClick={event => openInvestigation(first.target, event.currentTarget)}>
          {t(first.label === "取证等待安全验证" ? "查看验证要求" : "查看取证详情")}
        </button>
      </div>
    </section>}

    <Panel className="sp-research-activity">
      <div className="sp-research-activity-header">
        <div className="sp-research-activity-title">
          <h2>{t("研究活动")}</h2>
          {resourceButton("coverage", data.total && Number.isSafeInteger(evaluated) && evaluated >= 0
            ? t("已逐项分析 {0} 件", [evaluated]) : t("研究覆盖与选样"), t("研究覆盖与选样"))}
          {!!data.total && Number.isSafeInteger(scheduled) && scheduled > 0 && <p>{t("已安排研究 {0} 件", [scheduled])}</p>}
        </div>
        <div className="sp-research-activity-actions">
          {origins.length > 1 && <div className="sp-history-filters" role="group" aria-label={t("研究来源")}>
            {["全部", ...origins].map(label =>
              <button key={label} aria-pressed={activeOrigin === label} onClick={() => setOrigin(label)}>{t(label)}</button>)}
          </div>}
          {data.goal_context && resourceButton("reports", t("查看历史报告"))}
        </div>
      </div>
      <div id={resourcePanelId} className="sp-research-activity-context" hidden={activeResource === null}>
        {activeResource === "coverage" && <>
          <AgentResearchStatus data={data} showSchedule={false} showExecution={execution.kind === "attention" && current.kind !== "attention"} />
          <ReportScopeSummary data={data} research />
        </>}
        {activeResource === "reports" && <ReportHistory data={data} />}
      </div>
      {activities.length ? activities.map(study =>
        <ResearchActivity key={study.id} study={study} taskId={taskId} goalRevision={goalRevision}
          blocking={study.id === blocking?.id} busy={busy} paused={!!data.policy.paused}
          action={action} select={select} automaticDetail={automaticDetails.get(study.id)}
          readInvestigation={(id, trigger) => openInvestigation({ record: id }, trigger)} />)
        : <div className="sp-research-empty" role="status">
          <strong>{t("还没有研究记录")}</strong>
          <p>{t(data.total ? "研究进展、结果和图片补证会显示在这里。" : "先通过监控积累商品，之后可开展研究。")}</p>
        </div>}
    </Panel>

    {investigation !== null && <Modal title={t("补充取证与调查建议")} close={closeInvestigations} bodyTitle={false}>
      <Investigations id={taskId} firstInvestigation={"record" in investigation ? investigation.record : undefined}
        firstSuggestion={"suggestion" in investigation ? investigation.suggestion : undefined}
        openAutomaticSettings={automaticDetail && !automaticDetail.active && !completed ? () => {
          closeInvestigations();
          setSettingsOpen(true);
        } : undefined}
        select={select && (listing => { closeInvestigations(); select(listing); })} />
    </Modal>}

    {settingsOpen && <Modal title={t("研究设置")} close={closeSettings} bodyTitle={false}>
      <div className="sp-research-settings">
        <section className="sp-research-setting" aria-label={t("研究调度")}>
          <div className="sp-research-setting-heading">
            <h3>{t("研究调度")}</h3>
            <StatusBadge status={schedule} />
          </div>
          <p className="sp-muted">{t(schedule.kind === "ready" || schedule.kind === "attention"
            ? "暂停仅影响后续研究，当前任务仍会保存结果。"
            : schedule.reason ?? "暂停仅影响后续研究，当前任务仍会保存结果。")}</p>
          <div className="sp-actions">
            <button disabled={busy || completed || schedule.kind === "unknown"} onClick={() => void action(() =>
              projectApi.control(taskId, data.policy.paused ? "resume" : "pause")
            )}>{t(data.policy.paused ? "恢复研究调度" : "暂停研究调度")}</button>
          </div>
        </section>
        <section className="sp-research-setting" aria-label={t("自动补充商品详情")}>
          <div className="sp-research-setting-heading">
            <h3>{t("自动补充商品详情")}</h3>
            {automaticDetail && !investigationUnavailable && <StatusBadge status={{
              kind: automaticDetail.active ? "ready" : automaticDetail.enabled ? "attention" : "inactive",
              label: automaticDetail.active ? "已授权" : automaticDetail.enabled ? "待重新确认" : "未授权",
            }} />}
          </div>
          {investigationLoading ? <p role="status">{t("读取状态…")}</p> : null}
          {investigationUnavailable ? <div className="sp-actions">
            <p role="alert">{t("调查记录加载失败。")}</p>
            <button type="button" onClick={() => void reloadInvestigations()}>{t("重试")}</button>
          </div> : null}
          {!investigationLoading && !investigationUnavailable && !automaticDetail
            ? <p>{t("取证授权状态暂不可用")}</p> : null}
          {automaticDetail && !investigationUnavailable && <>
            <p>{t("允许 Agent 在文字研究后补采重点商品的公开详情。每次研究最多 1 件，每 24 小时最多 {0} 件。", [automaticDetail.daily_limit])}</p>
            {automaticDetail.enabled && !automaticDetail.active && <p>{t("选购目标已变更，请按当前目标重新授权。")}</p>}
            <div className="sp-actions">
              {!automaticDetail.active && !completed && automaticDetail.goal_revision !== null && <button type="button"
                disabled={setAutoDetail.isPending} onClick={() => setAutoDetail.mutate({policy:automaticDetail, enabled:true})}>
                {t("授权自动补充商品详情")}
              </button>}
              {automaticDetail.enabled && <button type="button" disabled={setAutoDetail.isPending}
                onClick={() => setAutoDetail.mutate({policy:automaticDetail, enabled:false})}>{t("关闭自动补充")}</button>}
            </div>
            {setAutoDetail.isError && <p role="alert">{uiText(setAutoDetail.error.message)}</p>}
          </>}
        </section>
        <AutomaticVisualResearch taskId={taskId} />
      </div>
    </Modal>}
  </div>;
}

function activityType(study: Study) {
  if (study.kind === "visual") return "图片补证";
  if (study.kind === "reassessment") return "新证据有限复评";
  if (study.kind === "integration") return "重要变化整合报告";
  if (study.kind === "followup") return "有限逐项补研";
  if (study.kind === "window_review") return "限时窗口收尾补研";
  if (study.kind === "window_summary") return "限时窗口总结";
  if (study.origin === "automatic_calibration") return "目标校准";
  if (study.kind === "initial") return "首轮研究";
  if (study.kind === "selected") return "定向调查";
  if (study.kind.startsWith("seller:")) return "卖家公开信息研究";
  return "增量研究";
}

function ResearchActivity({ study, taskId, goalRevision, blocking, busy, paused, action, select, automaticDetail, readInvestigation }: {
  study: Study; taskId: number; goalRevision?: number; blocking: boolean; busy: boolean; paused: boolean;
  action: ResearchProps["action"]; select?: ResearchProps["select"];
  automaticDetail?: Investigation; readInvestigation: (id: number, trigger: HTMLButtonElement) => void;
}) {
  const agent = useProjectAgent();
  const status = study.state === "failed" && !blocking
    ? { kind: "inactive" as const, label: "本次研究未完成", reason: study.error ?? undefined } : studyStatus(study);
  const purpose = researchPurpose(study);
  const topic = purpose.replace(/\s+/g, " ");
  const title = topic.length > 96 ? `${topic.slice(0, 96)}…` : topic;
  const runLabel = <>{t("研究 #")}{study.id} · {t(activityType(study))}</>;
  const isVisual = study.kind === "visual";
  const historical = goalRevision !== undefined && study.goal_revision !== goalRevision;
  const summary = study.state === "failed" ? uiText(study.error ?? "")
    : study.result ? researchConclusion(study.result.content) : "";
  const questions = study.result?.check_suggestions ?? [];

  return <article id={`research-run-${study.id}`} className={`sp-research-history-card${blocking ? " is-blocking" : ""}`}>
    <header className="sp-research-history-heading">
      <div className="sp-research-history-title">
        <h3>{title || runLabel}</h3>
        <p className="sp-research-activity-meta">
          {title ? <>{runLabel} · </> : null}
          {t(researchOrigin(study))} · {study.listing_ids.length} {t("件")} · {date(study.finished_at ?? study.created_at)}
          {historical ? t(" · 历史目标") : ""}
        </p>
      </div>
      <StatusBadge status={status} live={["running", "queued"].includes(study.state) || blocking} />
    </header>
    {summary ? <p className="sp-research-result-summary">{summary.length > 180 ? `${summary.slice(0,180)}…` : summary}</p> : null}
    {automaticDetail && <div className="sp-research-automatic-detail">
      <span><FileSearch size={14} aria-hidden="true" />{t("Agent 自动补充")} · {t("商品 #{0}", [automaticDetail.listing_id])} · {t(investigationLabels[automaticDetail.state] ?? "状态待确认")}</span>
      <button type="button" onClick={event => readInvestigation(automaticDetail.id, event.currentTarget)}>{t("查看取证记录")}</button>
    </div>}
    <details className="sp-research-task-details">
      <summary>{t("任务详情与证据")}</summary>
      {purpose !== title ? <details><summary>{t("研究重点")}</summary><p>{purpose}</p></details> : null}
      <p>
        {goalRevision !== undefined ? t("目标 {0}{1} · ", [study.goal_revision ? `v${study.goal_revision}` : t("版本未核验"), historical ? t("（历史目标，不覆盖当前结论）") : ""]) : ""}
        {t("固定快照")} {date(study.snapshot_at)} · {isVisual ? t("单商品图片辅助证据，不计逐项研究覆盖")
          : t("{0} 件 · 商品 {1}", [study.listing_ids.length, study.listing_ids.map(id => `#${id}`).join("、")])}
      </p>
      {study.listing_ids.length > 0 && select ? <div className="sp-actions">
        {study.listing_ids.map(id => <button key={id} onClick={() => select(id)}>{t("查看商品 #")}{id}</button>)}
      </div> : null}
      {study.goal_text ? <details><summary>{t("启动时的目标")}</summary><p>{study.goal_text}</p></details> : null}
      {isVisual ? <VisualEvidence taskId={taskId} studyId={study.id} onQuestion={agent.data ? o => agent.open(visualQuestionScope(o)) : undefined} /> : null}
      {study.result ? <button onClick={() => agent.open({
        role: "interpret", ids: study.listing_ids, studyId: study.id,
        label: `研究 #${study.id} 的商品与证据`, question: "请解释这次研究的主要结论和未解决的问题。",
        researchContext: study.result!.content.slice(0, 3000),
      })}>{t("追问这次研究")}</button> : null}
      {study.finished_at ? <p className="sp-status-time">{t("本次结束")} {date(study.finished_at)}</p> : null}
      {study.kind === "followup" ? <p className="sp-status-time">{t("补研结果保存在本次记录并计入有效覆盖；不将有限补研小结替换为全项目综合报告。同目标同证据不自动重复尝试。")}</p> : null}
      {study.error ? <details><summary>{t(study.state === "superseded" ? "本次未执行" : "失败原因")}</summary><p>{uiText(study.error)}</p></details> : null}
      {study.state === "failed" && !isVisual ? <button
        disabled={busy || paused || study.goal_revision !== goalRevision}
        onClick={() => void action(() => projectApi.retry(taskId, study.id))}
      >{t("重试原快照")}</button> : null}
      {study.result ? <details>
        <summary>{t("研究结论与依据")}</summary>
        <p className="sp-report-content">{study.result.content}</p>
        <p className="sp-muted">{t("以下为本次固定快照的原始判断；是否仍适用请核对目标与商品证据版本。")}</p>
        {study.result.research?.assessments.map(item => <div key={item.listing_id}>
          <strong>{t("商品 #")}{item.listing_id}</strong>
          <ConditionJudgments assessment={item} criteria={study.result!.research!.criteria} />
        </div>)}
        {!isVisual ? study.result.research?.assessments.filter(item => item.judgments.some(j => j.evidence_refs.some(ref => ref.startsWith("visual:"))))
          .map(item => <details key={item.listing_id}>
            <summary>{t("商品 #")}{item.listing_id} {t("的视觉引用依据")}</summary>
            <VisualEvidence taskId={taskId} listingId={item.listing_id} referencedByStudy={study.id}
              onQuestion={agent.data ? o => agent.open(visualQuestionScope(o)) : undefined} />
          </details>) : null}
        {questions.length ? <section className="ua-open-questions">
          <h4>{t("仍需核实")}</h4>
          <ul>{questions.slice(0, 3).map((q, index) => <li key={index}>{t("商品 #")}{q.listing_id}：{q.question}</li>)}</ul>
          <small className="sp-muted">{t("调查建议，尚未向卖家提问或完成核实。")}</small>
        </section> : null}
      </details> : null}
    </details>
  </article>;
}
