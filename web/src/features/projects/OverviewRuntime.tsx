import { uiText, getLocale, t, useLocale } from '../../i18n';
import { useGoalContinuity } from "./GoalContinuity";
import { useQuery } from "@tanstack/react-query";
import { monitorApi } from "../../api/monitorClient";
import type { ProjectOverview } from "../../api/projectClient";
import { StatusBadge, StatusSnapshot, useExecutionStatus } from "../../components/status/ExecutionStatus";
import { projectMonitorExecution, researchExecution, researchScheduling } from "../../components/status/statusModel";

function count(value: number) { return Number.isSafeInteger(value) && value >= 0 ? value.toLocaleString(getLocale()) : "—"; }
export function OverviewRuntime({ data, go }: { data: ProjectOverview; go: (view: string) => void }) {
  useLocale();
  const monitors = useQuery({ queryKey: ["monitors", data.project.id], queryFn: () => monitorApi.list(data.project.id), refetchInterval: 3000 });
  const unlinked = useGoalContinuity().state === "unlinked";
  const agent = useExecutionStatus(researchExecution(data));
  const schedule = useExecutionStatus(researchScheduling(data));
  return <section className="sp-overview-runtime" aria-label={t("项目运行概况")}>
    <div className="sp-runtime-items">
      <div><button className="sp-runtime-label" onClick={() => go("monitors")}>{t("监控采集 ↗")}</button>
        <StatusSnapshot observedAt={monitors.dataUpdatedAt} unavailable={monitors.isError || monitors.failureCount > 0 || monitors.fetchStatus === "paused"}>
          <StatusBadge status={projectMonitorExecution(monitors.data)} live />
        </StatusSnapshot>
        {monitors.isError ? <button className="sp-status-link" onClick={() => void monitors.refetch()}>{t("重试状态")}</button> : null}
      </div>
      <div><span className="sp-runtime-label">{t("全项目商品")}</span><span><strong>{count(data.total)}</strong> {" "}{t("件去重商品")}</span></div>
      <div><button className="sp-runtime-label" onClick={() => go("research")}>{t("Agent 研究 ↗")}</button><StatusBadge status={agent} />
        <small title={schedule.reason}>{uiText(schedule.label)}</small></div>
      <div><span className="sp-runtime-label">{data.goal_context ? t("当前目标 v{0} 研究覆盖", [data.goal_context.current_revision]) : unlinked ? t("历史证据研究覆盖") : t("当前商品版本研究覆盖")}</span><span><strong>{count(data.coverage.evaluated)}</strong> {" "}{t("件已逐项分析")}</span>
        <small>{data.coverage_history ? t("历史逐项分析 {0} 件 · ", [data.coverage_history.evaluated]) : ""}{count(data.coverage.summarized)} {" "}{t("件仅批次概述 ·")}{" "}{count(data.coverage.waiting)} {" "}{t("件待研究")}</small></div>
    </div>
    <p className="sp-runtime-note">{unlinked ? t("当前目标下已评估数量暂不可确认。") : ""}{t("运行状态按后端快照更新；规则初筛排除不计入 AI 分析。")}<button onClick={() => go("research")}>{t("查看覆盖与研究状态 →")}</button></p>
  </section>;
}
