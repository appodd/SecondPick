import { useState } from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { CircleMinus, CirclePlus, FileSearch, RefreshCw } from "lucide-react";
import { projectApi, type ProjectFinding, type ProjectOverview } from "../../api/projectClient";
import { t, useLocale } from "../../i18n";
import { Panel, date } from "./projectUi";
import { evidenceText } from "../inspector/evidencePresentation";

function listingIds(change: ProjectFinding): number[] {
  try {
    const values: unknown = JSON.parse(change.listing_ids_json ?? "[]");
    return Array.isArray(values) ? values.filter(id => Number.isSafeInteger(id) && id > 0) : [];
  } catch {
    return [];
  }
}

export function OverviewChanges({ data, go, select, busy, action }: {
  data: ProjectOverview; go: (view: string) => void; select: (id: number) => void; busy: boolean;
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
      : change.kind === "initial_report" ? t("首份有限样本研究报告已生成") : t(change.content);
    const Icon = change.kind === "candidate_entered" ? CirclePlus : change.kind === "candidate_exited" ? CircleMinus : FileSearch;
    return <li className="sp-finding-row" key={change.id}>
      <Icon className={`sp-finding-icon sp-finding-icon--${change.kind}`} size={18} aria-hidden="true"/>
      <div className="sp-finding-body">
        <div className="sp-finding-lead"><strong>{title}</strong>
          {ids.length > 0 && <span>{ids.map(id => <button aria-label={`${t("商品 #")}${id}`} key={id} onClick={() => select(id)}>#{id}</button>)}</span>}
        </div>
        {change.kind === "evidence_reassessed" && <>
          {reassessment && reassessment.length > 80 ? <details className="sp-overview-excerpt"><summary><span>{reassessment}</span><small>{t("展开完整复评")}</small></summary></details>
            : <p>{reassessment || t("在研究记录中查看本次复评。")}</p>}
          <p>{t("综合报告保留原快照。")}</p>
        </>}
        <small>{change.report_id ? `${t("报告 #")}${change.report_id} · ` : ""}{date(change.created_at)}</small>
        <button onClick={() => go("research")}>{t("查看依据 →")}</button>
        {inHistory && reportId && !change.read && <button disabled={busy} onClick={() => acknowledge([change.id])}>{t("将此条标为已查看")}</button>}
      </div>
    </li>;
  }

  return <Panel className="sp-overview-changes">
    <h2><RefreshCw size={19} aria-hidden="true"/> {t("重要变化")}</h2>
    {data.changes.length ? <ul>{data.changes.map(change => entry(change))}</ul> : <p className="sp-muted">
      {reportId ? t("没有未读的研究变化。") : t("首份研究报告完成后，这里会保留重要变化。")}
    </p>}
    {reportId && <div className="sp-actions">
      {!!data.changes.length && <button disabled={busy} onClick={() => acknowledge(data.changes.map(change => change.id))}>{t("将上方变化标为已查看")}</button>}
      <button aria-expanded={showHistory} onClick={() => setShowHistory(value => !value)}>{showHistory ? t("收起变化记录") : t("查看全部变化记录")}</button>
    </div>}
    {showHistory && <div>
      {history.isError && <p role="alert">{t("变化记录暂不可读取。")} <button onClick={() => void history.refetch()}>{t("重试")}</button></p>}
      {history.isPending && <p>{t("正在加载变化记录…")}</p>}
      {history.data && <ul>{history.data.pages.flatMap(page => page.items).map(change => entry(change, true))}</ul>}
      {history.data?.pages[0]?.items.length === 0 && <p>{t("暂无变化记录。")}</p>}
      {history.hasNextPage && <button disabled={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()}>{t("加载更早的变化")}</button>}
    </div>}
  </Panel>;
}
