import { t, useLocale } from "../../i18n";
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { projectApi, type ProjectOverview } from '../../api/projectClient';
import { Panel, date } from './projectUi';
import { useContextHref } from './contextNavigation';
import { GoalMonitorReview } from './GoalMonitorReview';

export function ProjectGoalCard({data, compact = false}:{data:ProjectOverview; compact?: boolean}) {
  useLocale();
  const href=useContextHref(data.project.id),[history,setHistory]=useState(false),[review,setReview]=useState(false);
  const query=useQuery({queryKey:['goal-history',data.project.id,data.goal_context?.current_revision],queryFn:()=>projectApi.goalHistory(data.project.id),enabled:history,retry:false});
  const title = <>{t("当前选购目标")}{" "}{data.goal_context ? <small>v{data.goal_context.current_revision}</small> : null}</>;
  const edit = <Link to={href(`/projects/${data.project.id}?view=overview&editGoal=1`)}>{t("调整目标 →")}</Link>;
  const content = <>
    <p className="sp-project-goal-text">{data.project.goal}</p>
    <dl className="sp-goal-summary"><div><dt>{t("预算上限")}</dt><dd>{data.policy.budget === null ? t("未设置") : `¥${data.policy.budget.toLocaleString()}`}</dd></div><div><dt>{t("必须条件")}</dt><dd>{data.policy.hard.join('；') || t("未单独设置")}</dd></div><div><dt>{t("个人偏好")}</dt><dd>{data.policy.soft.join('；') || t("未单独设置")}</dd></div></dl>
    {data.goal_context && data.goal_context.current_revision>1 ? <p className="sp-muted">{t("后续研究按当前目标进行。已有商品、收藏和历史研究保留；旧目标报告需重新核对，监控关键词不会自动改变。")}</p> : null}
    <div className="sp-actions"><button aria-expanded={review} onClick={()=>setReview(!review)}>{review?t("收起范围检查"):t("检查监控是否覆盖目标")}</button><button aria-expanded={history} onClick={()=>setHistory(!history)}>{t("查看历史目标")}</button></div>
    {review ? <GoalMonitorReview id={data.project.id} goal={data.project.goal} hard={data.policy.hard}/> : null}
    {history ? <section aria-label={t("历史选购目标")}><p className="sp-muted">{t("按版本倒序展示最近100条目标记录。")}</p>{query.isPending ? <p role="status">{t("正在读取历史目标…")}</p> : query.isError ? <p role="alert">{t("历史目标暂不可读。")}<button onClick={()=>void query.refetch()}>{t("重试")}</button></p> : query.data?.items.map(g=><div className="sp-goal-monitor-item" key={g.revision}><strong>{t("目标 v")}{g.revision}{g.revision===data.goal_context?.current_revision?t(" · 当前目标"):''}</strong><small> · {date(g.created_at)}</small><p>{g.goal}</p><p>{t("预算：")}{g.budget===null?t("未设置"):`¥${g.budget}`} {" "}{t("· 必须条件：")}{g.hard.join('；')||t("未设置")} {" "}{t("· 偏好：")}{g.soft.join('；')||t("未设置")}</p></div>)}</section> : null}
  </>;
  return <Panel className={`sp-project-goal${compact ? " sp-project-goal-compact" : ""}`}>
    {compact ? <>
      <details><summary><h2>{title}</h2><span>{data.project.title}{data.policy.budget === null ? "" : ` · ¥${data.policy.budget.toLocaleString()}`}</span></summary>{content}</details>
      {edit}
    </> : <><div className="sp-between"><h2>{title}</h2>{edit}</div>{content}</>}
  </Panel>;
}
