import type { WindowResearchSummary as Summary } from "../../api/projectClient";
import { t } from "../../i18n";

const labels: Record<Summary["state"], string> = {
  settling: "窗口已到期 · 正在结算采集数据",
  summarizing: "采集已结束 · 正在总结",
  paused: "采集已结束 · 研究暂停",
  completed: "窗口总结已完成",
  empty: "本窗口没有收录商品",
  disabled: "本窗口未启用自动研究",
  failed: "窗口总结未完成",
  sync_incomplete: "采集数据尚未完整入库，未生成窗口总结",
  unavailable: "窗口研究资料暂不可用",
};

export function windowResearchLabel(state: Summary["state"]) {
  return t(labels[state]);
}

export function WindowResearchSummary({ summary }: { summary: Summary }) {
  return <section aria-label={t("限时窗口总结")}>
    <h4>{windowResearchLabel(summary.state)}</h4>
    {summary.total !== undefined ? <p className="sp-muted">
      {t("收录 {0} 件 · 已研究 {1} 件（复用 {2} 件）· 规则排除 {3} 件", [summary.total, summary.reviewed ?? 0, summary.reused ?? 0, summary.excluded ?? 0])}
      {!!summary.unavailable && <> · {t("{0} 件证据未能读取", [summary.unavailable])}</>}
      {summary.goal_revision ? <> · {t("目标 v{0}", [summary.goal_revision])}</> : null}
    </p> : null}
    {summary.content?.split(/\n\s*\n/).map((block, index) => {
      const heading = block.match(/^#{1,6}\s+([^\n]+)$/);
      return heading ? <h5 key={index}>{heading[1]}</h5> : <p key={index} className="sp-report-content">{block}</p>;
    })}
  </section>;
}
