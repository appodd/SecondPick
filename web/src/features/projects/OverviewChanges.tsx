import { useState } from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { CircleMinus, CirclePlus, FileSearch, RefreshCw } from "lucide-react";
import { projectApi, type ProjectFinding, type ProjectOverview } from "../../api/projectClient";
import { t, useLocale } from "../../i18n";
import { Panel, date } from "./projectUi";
import { EvidenceChanges, hasEvidenceChanges } from "./EvidenceChanges";
import { evidenceText } from "../inspector/evidencePresentation";

function listingIds(change: ProjectFinding): number[] {
  try {
    const values: unknown = JSON.parse(change.listing_ids_json ?? "[]");
    return Array.isArray(values) ? values.filter(id => Number.isSafeInteger(id) && id > 0) : [];
  } catch {
    return [];
  }
}

export function OverviewChanges({ data, go, select, openReport, busy, action }: {
  data: ProjectOverview; go: (view: string) => void; select: (id: number) => void; busy: boolean;
  openReport: () => void;
  action: (fn: () => Promise<unknown>) => Promise<void>;
}) {
  useLocale();
  const [showHistory, setShowHistory] = useState(false);
  const cache = useQueryClient();
  const projectId = data.project.id;
  const reportId = data.report?.id;
  const historyKey = ["project-findings", projectId, data.goal_context?.current_revision];
  const history = useInfiniteQuery({
    queryKey: historyKey, enabled: showHistory,
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam }) => projectApi.findings(projectId, pageParam),
    getNextPageParam: page => page.next_before_id ?? undefined,
    refetchInterval: showHistory ? 10000 : false,
  });

  function acknowledge(ids: number[]) {
    if (!reportId || !ids.length) return;
    void action(async () => {
      await projectApi.read(projectId, reportId, ids);
      await cache.invalidateQueries({ queryKey: historyKey });
    });
  }

  function entry(change: ProjectFinding, inHistory = false) {
    const ids = listingIds(change);
    const studyId = change.kind === "evidence_reassessed" ? Number(/\bAgentRun #(\d+)/.exec(change.content)?.[1]) : null;
    const study = data.studies.find(row => row.id === studyId);
    const update = ids.length === 1 ? study?.result?.research?.assessments.find(item => item.listing_id === ids[0]) : undefined;
    const reassessment = evidenceText(update?.summary);
    const title = change.kind === "candidate_entered" ? t("加入报告候选")
      : change.kind === "candidate_exited" ? t("退出当前候选，收藏保留")
      : change.kind === "candidate_reordered" ? t("报告中的候选顺序有变化")
      : change.kind === "candidate_risk_changed" ? t("候选的条件判断有变化")
      : change.kind === "evidence_reassessed" ? t("新证据已复评")
      : change.kind === "initial_report" ? t("首份研究报告已生成") : t(change.content);
    const Icon = change.kind === "candidate_entered" ? CirclePlus : change.kind === "candidate_exited" ? CircleMinus : FileSearch;
    return <li className="sp-finding-row" key={change.id}>
      <Icon className={`sp-finding-icon sp-finding-icon--${change.kind}`} size={18} aria-hidden="true"/>
      <div className="sp-finding-body">
        <strong>{title}</strong>
        {reassessment && (reassessment.length > 80
          ? <details className="sp-overview-excerpt"><summary><span>{reassessment}</span><small>{t("展开完整复评")}</small></summary></details>
          : <p>{reassessment}</p>)}
        <div className="sp-finding-meta">
          <small>{change.report_id ? `${t("报告 #")}${change.report_id} · ` : ""}{date(change.created_at)}</small>
          {ids.length === 0 && change.kind === "initial_report" && change.report_id === reportId
            ? <button onClick={openReport}>{t("查看报告 →")}</button>
            : (ids.length === 0 || change.kind === "evidence_reassessed") && <button onClick={() => go("research")}>{t("查看依据 →")}</button>}
        </div>
        {ids.length > 0 && <div className="sp-finding-listings">{ids.map(id =>
          <button aria-label={`${t("查看商品 #")}${id}`} key={id} onClick={() => select(id)}>
            {ids.length === 1 ? t("查看商品 #") : "#"}{id}{ids.length === 1 ? " →" : ""}
          </button>)}</div>}
        {inHistory && reportId && !change.read && <button disabled={busy} onClick={() => acknowledge([change.id])}>{t("将此条标为已查看")}</button>}
      </div>
    </li>;
  }

  const hasChanges = data.changes.length > 0;
  const hasEvidence = hasEvidenceChanges(data);
  const caughtUp = !!reportId && !hasChanges && !hasEvidence;
  const historyButton = reportId ? <button className="sp-finding-text-action" aria-expanded={showHistory} onClick={() => setShowHistory(value => !value)}>
    {showHistory ? t("收起变化记录") : t("查看全部变化记录")}
  </button> : null;

  return <Panel className={`sp-overview-changes${caughtUp ? " sp-overview-changes--caught-up" : ""}`}>
    <div className="sp-finding-header">
      <h2><RefreshCw size={caughtUp ? 15 : 19} aria-hidden="true"/> {t(caughtUp ? "暂无新变化" : "重要变化")}</h2>
      {hasChanges && reportId ? <button className="sp-finding-text-action" disabled={busy} onClick={() => acknowledge(data.changes.map(change => change.id))}>{t("标为已读")}</button> : null}
      {caughtUp && historyButton}
    </div>
    {hasChanges && <ul className="sp-finding-list">{data.changes.map(change => entry(change))}</ul>}
    {!hasChanges && !reportId && !hasEvidence && <p className="sp-muted">{t("首份研究报告完成后，这里会保留重要变化。")}</p>}
    {hasEvidence && <details className="sp-secondary-details">
      <summary>{t("商品证据变化")}</summary>
      <EvidenceChanges data={data} embedded />
    </details>}
    {!caughtUp && historyButton}
    {showHistory && <div>
      {history.isError && <p role="alert">{t("变化记录暂不可读取。")} <button onClick={() => void history.refetch()}>{t("重试")}</button></p>}
      {history.isPending && <p>{t("正在加载变化记录…")}</p>}
      {history.data && <ul>{history.data.pages.flatMap(page => page.items).map(change => entry(change, true))}</ul>}
      {history.data?.pages[0]?.items.length === 0 && <p>{t("暂无变化记录。")}</p>}
      {history.hasNextPage && <button disabled={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()}>{t("加载更早的变化")}</button>}
    </div>}
  </Panel>;
}
