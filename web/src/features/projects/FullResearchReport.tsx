import { t, useLocale } from "../../i18n";
import { useState } from "react";
import type { Report, Study } from "../../api/projectClient";
import { ResponsiveDrawer } from "../../components/layout/ResponsiveDrawer";
import { date } from "./projectUi";
import {useProjectAgent} from './ProjectAgent';
import {candidateIds} from './reportCandidates';
import { zeroCandidateOutcome } from "./overviewReport";

/** The open copy stays stable while the overview continues polling. */
export function FullResearchReport({ report, studies, latest, close, readLatest }: { report: Report; studies: Study[]; latest: Report | null; close: () => void; readLatest: () => void }) {
  useLocale();
  const agent=useProjectAgent();
  return <div className="sp-report-viewer"><ResponsiveDrawer title={t("完整研究报告")} triggerLabel={t("查看完整研究报告")} open onOpenChange={open => { if (!open) close(); }}>
    <article className="sp-full-report">
      <h2>{t("研究报告 #")}{report.id}</h2>
      {agent.data?<button onClick={()=>{close();agent.open({role:'interpret',ids:candidateIds({...agent.data!,report}),label:`报告 #${report.id} 的已保存背景`,report,reportId:report.id,question:'请解释这份报告的主要结论、依据和仍然存在的局限。'})}}>{t("向 Agent 追问这份报告")}</button>:null}
      <p className="sp-muted">{t("报告生成")}{" "}{date(report.created_at)} {" "}{t("· 本批输入快照")}{" "}{date(report.snapshot_at)}</p>
      <ZeroCandidateSummary key={report.id} report={report} studies={studies}/>
      <p className="sp-muted">{report.goal_revision ? t("本报告基于目标 v{0}；只有与项目当前目标版本相同的报告才可作为当前结论。", [report.goal_revision]) : t("接口尚未返回该报告绑定的选购目标版本，无法独立核验是否适用最新条件。")}</p>
      {report.goal_snapshot ? <details><summary>{t("报告采用的目标与条件")}</summary><p>{report.goal_snapshot.goal}</p><p>{t("预算上限：")}{report.goal_snapshot.budget ?? t("未设置")} {" "}{t("· 硬条件：")}{report.goal_snapshot.hard.join("；") || t("未设置")} {" "}{t("· 偏好：")}{report.goal_snapshot.soft.join("；") || t("未设置")}</p></details> : null}
      <p className="sp-muted">{t("这是有限批次研究，不能理解为全库证据均已更新到同一时间。以下保留已保存报告原文。")}</p>
      {latest && latest.id !== report.id ? <div className="sp-notice sp-report-update" role="status"><p>{latest.id > report.id ? t("已有新报告，当前阅读位置和原文保持不变。") : t("当前目标另有适用报告；正在阅读的历史报告与位置保持不变。")}</p><button onClick={readLatest}>{latest.id > report.id ? t("阅读最新报告") : t("查看当前目标报告")}</button></div> : null}
      {report.content.split(/\n\s*\n/).map((block, index) => {
        const heading = block.match(/^#{1,6}\s+([^\n]+)$/);
        return heading ? <h3 key={index}>{heading[1]}</h3> : <p className="sp-report-content" key={index}>{block}</p>;
      })}
    </article>
  </ResponsiveDrawer></div>;
}

function ZeroCandidateSummary({ report, studies }: { report: Report; studies: Study[] }) {
  const [outcome] = useState(() => zeroCandidateOutcome(report, studies));
  if (!outcome) return null;
  const { assessed, outcomes, blockers, followUp } = outcome;
  const counts = [
    [outcomes.not_met, "明确不符合 {0} 件"],
    [outcomes.insufficient_evidence, "证据不足 {0} 件"],
    [outcomes.conditional, "有条件考虑 {0} 件"],
    [outcomes.consider, "可考虑 {0} 件"],
  ] as const;
  const blockerText = { NOT_MET: "{0} · {1} 件未满足", UNKNOWN: "{0} · {1} 件待核实", CONFLICT: "{0} · {1} 件有证据冲突" } as const;
  return <section className="sp-report-outcome">
    <h3>{assessed ? t("本轮逐项分析 {0} 件 · 推荐 0 件", [assessed]) : t("本报告未列出候选")}</h3>
    {assessed ? <p>{counts.filter(([count]) => count > 0).map(([count, label]) => t(label, [count])).join(" · ")}</p>
      : <p>{t("暂无可用于汇总的逐项判断。")}</p>}
    {blockers.length > 0 && <ul>{blockers.map(({ status, description, listings }, index) =>
      <li key={index}>{t(blockerText[status], [description, listings.size])}</li>)}</ul>}
    {followUp && <p><strong>{t("商品 #{0} 可补核 {1}", [followUp.listingId, followUp.description])}</strong> · {followUp.reason}</p>}
  </section>;
}
