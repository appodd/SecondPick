import { CircleHelp } from "lucide-react";
import type { ProjectOverview } from "../../api/projectClient";
import { t } from "../../i18n";
import { ConditionJudgments } from "../conversation/ConditionJudgments";
import { evidenceText } from "../inspector/evidencePresentation";
import { MarketReferenceSummary } from "../market/MarketReferenceSummary";
import type { overviewReport } from "./overviewReport";
import { price, ProductThumbnail } from "./projectUi";

type Summary = ReturnType<typeof overviewReport>;
type Research = NonNullable<NonNullable<NonNullable<Summary["study"]>["result"]>["research"]>;
const INITIAL_PICK_COUNT = 4;

export function OverviewPicks({ data, summary, historical, select, go }: {
  data: ProjectOverview; summary: Summary; historical: boolean;
  select: (id: number) => void; go: (view: string) => void;
}) {
  if (!summary.candidates.length) return <div className="sp-overview-empty">
    <CircleHelp size={26}/>
    <h3>{t(!data.report ? "还没有研究候选" : summary.ids === null ? "候选名单暂不可读取" : "本轮没有列出推荐候选")}</h3>
    <button onClick={() => go("products")}>{t("浏览全部商品")}{data.total ? `（${data.total}）` : ""}</button>
  </div>;

  const criteria = summary.study?.result?.research?.criteria;
  const candidates = summary.candidates;
  const featured = historical ? candidates : candidates.filter(item => item.emphasis !== "backup");
  const backups = historical ? [] : candidates.filter(item => item.emphasis === "backup");
  const lacksPrices = candidates.every(({ id }) => data.market?.references[String(id)]?.strict.count === 0);
  const featuredOnFirstPage = featured.slice(0, INITIAL_PICK_COUNT);
  const backupsOnFirstPage = backups.slice(0, INITIAL_PICK_COUNT - featuredOnFirstPage.length);
  const moreCount = candidates.length - featuredOnFirstPage.length - backupsOnFirstPage.length;
  function renderCandidates(items: Summary["candidates"], className: string) {
    return items.length ? <div className={className}>
      {items.map(item => <Candidate key={item.id} item={item} criteria={criteria} data={data} select={select} historical={historical}/>)}
    </div> : null;
  }

  return <section className="sp-overview-picks" aria-label={t(historical ? "报告提及的候选" : "值得先看的商品")}>
    {historical && <h3>{t("报告提及的候选")}</h3>}
    {renderCandidates(featuredOnFirstPage, "sp-decision-candidates")}
    {renderCandidates(backupsOnFirstPage, "sp-decision-backups")}
    {moreCount > 0 && <details key={data.report?.id} className="sp-overview-disclosure">
      <summary>{t("另外 {0} 件报告候选", [moreCount])}</summary>
      {renderCandidates(featured.slice(featuredOnFirstPage.length), "sp-decision-candidates")}
      {renderCandidates(backups.slice(backupsOnFirstPage.length), "sp-decision-backups")}
    </details>}
    <p className="sp-decision-footnote">{t("所示价格为挂牌价。")} {t("报告中的候选，不代表已完成验货")}
      {lacksPrices && <> {t("当前缺少严格可比的挂牌样本，无法据此确定可靠的出价区间。")}</>}
    </p>
  </section>;
}

function Candidate({ item, criteria, data, select, historical }: {
  item: Summary["candidates"][number]; criteria?: Research["criteria"];
  data: ProjectOverview; select: (id: number) => void; historical: boolean;
}) {
  const { id, card, assessment } = item;
  const emphasis = historical ? "standard" : item.emphasis;
  const judgments = assessment?.judgments;
  const risk = judgments?.find(value => value.status === "CONFLICT" || value.status === "NOT_MET")
    ?? judgments?.find(value => value.status === "UNKNOWN" && criteria?.some(criterion => criterion.criterion_id === value.criterion_id && criterion.priority === "hard"))
    ?? judgments?.find(value => value.status === "UNKNOWN");
  const riskName = criteria?.find(value => value.criterion_id === risk?.criterion_id)?.description;
  const reason = evidenceText(assessment?.summary);
  const firstSentence = reason?.match(/^[^。！？]+[。！？]/u)?.[0];
  const preview = firstSentence && firstSentence.length <= 145 ? firstSentence : reason;
  const nextClause = firstSentence && reason?.slice(firstSentence.length).trim().split(/[，；。！？]/u)[0];
  const savedCaveat = nextClause && /未知|待核实|未(?:经|独立)?核实|尚未确认|仍需确认|证据不足|unverified|unknown/iu.test(nextClause) ? nextClause : null;
  const status = emphasis === "primary" ? t("优先核对") : emphasis === "backup" ? t("后备") : null;

  return <article className={`sp-overview-candidate sp-decision-candidate--${emphasis}`}>
    {card ? <button onClick={() => select(id)} className="sp-overview-product" aria-label={`${t("查看商品与证据")} #${id} · ${card.title}`}>
      <ProductThumbnail card={card}/>
      <span className="sp-decision-product-text">
        <span className="sp-decision-product-id">#{id} {status && <small className="sp-decision-rank">{status}</small>}</span>
        <strong title={card.title}>{card.title}</strong>
        <b className="sp-decision-price">{price(card)}</b>
      </span>
    </button> : <p>{t("候选 #")}{id} {t("· 当前商品资料暂不可读取")}</p>}
    <p className={`sp-overview-reason${preview && preview.length > 145 ? " sp-decision-preview-clamped" : ""}`}>{preview ?? t("报告提及此商品，尚无可归属的逐项推荐理由；请核对原文与商品证据。")}</p>
    {(riskName || savedCaveat) && <p className="sp-decision-risk">
      <strong>{t(risk?.status === "CONFLICT" ? "证据冲突" : risk?.status === "NOT_MET" ? "与要求不符" : "待核实")}</strong> {riskName || savedCaveat}
    </p>}
    {assessment?.conclusion === "not_met" && <p className="sp-overview-caution">{t("候选名单与本批“不符合要求”的判断不一致，请核对原报告。")}</p>}
    <details className="sp-overview-disclosure">
      <summary>{t("逐项判断与价格依据")}</summary>
      {reason && (reason !== preview || reason.length > 145) && <p className="sp-overview-reason">{reason}</p>}
      {card && <MarketReferenceSummary reference={data.market?.references[String(id)]} select={select} compact/>}
      {assessment ? <ConditionJudgments assessment={assessment} criteria={criteria}/> : <p className="sp-muted">{t("本批没有有效逐项判断。")}</p>}
    </details>
  </article>;
}

export function OverviewOtherPicks({ data, summary, select }: {
  data: ProjectOverview; summary: Summary; select: (id: number) => void;
}) {
  if (!summary.ids) return null;
  const ids = summary.ids;
  const research = summary.study?.result?.research;
  const others = research?.assessments.filter(item => !ids.includes(item.listing_id)
    && evidenceText(item.summary)
    && (item.conclusion !== "insufficient_evidence" || item.judgments.some(judgment => judgment.status === "CONFLICT"))) ?? [];
  if (!others.length) return null;
  return <section className="sp-overview-other-picks sp-panel">
    <h2>{t("其他候选与处理")}</h2>
    <ul>{others.map(item => {
      const id = item.listing_id;
      const card = data.cards.find(value => value.listing_id === id);
      const reason = evidenceText(item.summary);
      const conflict = item.judgments.find(value => value.status === "CONFLICT");
      const condition = research?.criteria.find(value => value.criterion_id === conflict?.criterion_id)?.description;
      const statedConflict = reason?.split(/[，；。！？]/u).map(part => part.trim()).find(part => part.length <= 24 && /说法(?:有|相互)?冲突|说法矛盾/u.test(part));
      const label = conflict ? "证据冲突" : item.conclusion === "not_met" ? "与要求不符" : "未列入报告候选";
      return <li key={id}>
        {card ? <button className="sp-overview-other-item" onClick={() => select(id)}>
          <ProductThumbnail card={card}/> <strong>#{id}</strong> <b>{price(card)}</b>
        </button> : <strong>#{id}</strong>}
        <details><summary>{statedConflict || t(label)}{!statedConflict && condition && condition.length <= 40 ? ` · ${condition}` : ""}</summary><p>{reason}</p></details>
      </li>;
    })}</ul>
  </section>;
}
