import { useState, type ReactNode } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import type { MarketLayer, MarketReference, ProjectOverview } from "../../api/projectClient";
import type { ListingEvidence } from "../../api/types";
import { queries } from "../../api/queries";
import { StatusBadge } from "../../components/status/ExecutionStatus";
import { t, uiText, useLocale } from "../../i18n";
import { evidenceText } from "../inspector/evidencePresentation";
import { ListingEvidencePanel } from "../inspector/ListingEvidencePanel";
import { VisualEvidence } from "../inspector/VisualEvidence";
import { visualQuestionScope } from "../inspector/visualQuestion";
import { MarketReferenceSummary } from "../market/MarketReferenceSummary";
import { money } from "../market/PriceHistogram";
import { matchTone } from "./evidenceTone";
import { useGoalContinuity } from "./GoalContinuity";
import { ListingFavoriteButton } from "./ListingFavoriteButton";
import { ProductMediaGallery } from "./ProductMediaGallery";
import { productInsights } from "./productInsights";
import { useProjectAgent } from "./ProjectAgent";
import { SellerResearch } from "./SellerResearch";
import "./project-listing-details.css";

function savedWebLink(value?: string | null) {
  try {
    const url = new URL(value ?? "");
    return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password ? url.href : undefined;
  } catch { return undefined; }
}

function hasPriceRange(layer: MarketLayer) {
  const { min, median, max } = layer.summary;
  return layer.count >= 5 && min !== null && median !== null && max !== null
    && [min, median, max].every(Number.isFinite) && min > 0 && min <= median && median <= max;
}

function ListingPriceRange({ reference, current, onMarket }: { reference?: MarketReference; current: number | null; onMarket: () => void }) {
  const strict = reference && hasPriceRange(reference.strict);
  const layer = strict ? reference.strict : reference?.broad;
  const summary = layer && hasPriceRange(layer) ? layer.summary : undefined;
  function position(value: number, min: number, max: number) {
    if (value < min) return 0;
    if (value > max) return 100;
    return max === min ? 50 : 100 * (value - min) / (max - min);
  }
  return <section className="sp-listing-section" aria-label={t("挂牌价格参考")}>
    <div className="sp-listing-section-heading">
      <h3>{t("挂牌价格参考")}</h3>
      {summary && layer && <small>{t(strict ? "严格对照 · {0} 件" : "宽泛参考 · {0} 件", [layer.count])}</small>}
    </div>
    {summary ? <div className="sp-listing-range">
      <div className="sp-listing-range-labels">
        <strong>{t("当前 {0}", [current === null ? t("待确认") : money(current)])}</strong>
        <span>{t("中位 {0}", [money(summary.median)])}</span>
      </div>
      <div className="sp-listing-range-track" aria-hidden="true">
        <span className="sp-listing-range-median" style={{ left: `${position(summary.median!, summary.min!, summary.max!)}%` }} />
        {current !== null && <span className="sp-listing-range-current" style={{ left: `${position(current, summary.min!, summary.max!)}%` }}/>}
      </div>
      <div className="sp-listing-range-endpoints"><span>{money(summary.min)}</span><span>{money(summary.max)}</span></div>
      {current !== null && (current < summary.min! || current > summary.max!) &&
        <small>{t(current < summary.min! ? "当前挂牌价低于参考区间" : "当前挂牌价高于参考区间")}</small>}
      <small>{t(strict ? "按已知条件对照 · 挂牌样本" : "宽泛样本可能包含不同配置 · 挂牌价")}</small>
    </div> : <p className="sp-muted">{t("挂牌参考样本不足，暂不显示价格区间。")}</p>}
    <button type="button" className="sp-listing-link-button" onClick={onMarket}>{t("查看行情参考")}</button>
  </section>;
}

const questionKey = (value: string) => value.toLowerCase().replace(/^(?:请|请问|是否|能否|确认|核实)+/u, "").replace(/[^\p{L}\p{N}]/gu, "");

export function ProjectListingDetails({ evidence, project, busy, action, error, onMarket, onQuestion, additional, openImageEvidence }: {
  evidence: ListingEvidence; project: ProjectOverview; busy: boolean; error?: string;
  action: (fn: () => Promise<unknown>) => Promise<void>;
  onMarket: () => void; onQuestion: () => void; additional?: ReactNode; openImageEvidence?: boolean;
}) {
  useLocale();
  const { listing_id: listingId, seller_fields: seller, current_quote: quote } = evidence;
  const projectId = project.project.id;
  const [showEvidence, setShowEvidence] = useState(false);
  const agent = useProjectAgent();
  const goal = useGoalContinuity();
  const card = project.cards.find(item => item.listing_id === listingId);
  const insight = card ? productInsights({ ...project, cards: [card] }, goal.state === "unversioned").items.get(listingId) : undefined;
  const checks = useInfiniteQuery(queries.candidateChecks(projectId, listingId));
  const conditionChecks = insight?.conditions ?? [];
  const preferenceRows = insight?.conditions ? project.policy.soft ?? [] : [];
  const cover = card?.product_images?.cover_url ?? card?.image_url;
  const title = evidenceText(evidence.title) ?? t("商品名称待补充");
  const originalLink = savedWebLink(evidence.url);
  const sellerId = evidence.external_source?.seller_profile?.["卖家ID"];
  // Match the pinned collector's public profile route and ID validation.
  const sellerLink = typeof sellerId === "string" && /^[0-9]{1,50}$/.test(sellerId)
    ? `https://www.goofish.com/personal?userId=${sellerId}` : undefined;
  const sellerName = evidenceText(evidence.seller_name);
  const credit = evidenceText(seller.seller_credit_level);
  const age = seller.seller_registered_days;
  const hasSellerAge = age !== null && age !== undefined && Number.isFinite(age) && age >= 0;
  const region = evidenceText(evidence.location);
  const priceText = evidenceText(evidence.price_text);
  const savedPrice = quote ? (quote.valid && quote.amount ? Number(quote.amount) : null) : evidence.price_value;
  const nonNumericPrice = !quote && priceText && !/^\d+(?:\.\d+)?$/.test(priceText) ? priceText : undefined;
  const currentPrice = !nonNumericPrice && savedPrice !== null && Number.isFinite(savedPrice) && savedPrice > 0 ? savedPrice : null;
  const priceLabel = nonNumericPrice ?? (currentPrice === null ? t("价格待确认") : money(currentPrice));
  const reference = project.market?.references[String(listingId)];

  const seen = new Set([...conditionChecks.map(check => check.label), ...preferenceRows].map(questionKey));
  const savedChecks = checks.data?.pages.flatMap(page => page.items ?? []) ?? [];
  for (const check of savedChecks) if (check.effective_state === "dismissed") seen.add(questionKey(check.question));
  const study = insight?.conditions && project.studies.find(run => run.state === "completed"
    && run.goal_revision === project.goal_context?.current_revision && !run.kind.startsWith("seller:")
    && (run.current_listing_ids ?? run.listing_ids).includes(listingId)
    && run.result?.check_suggestions?.some(item => item.listing_id === listingId));
  const questions: string[] = [];
  for (const raw of [
    ...savedChecks.filter(check => check.effective_state !== "dismissed").map(check => check.question),
    ...(study ? study.result?.check_suggestions ?? [] : []).filter(item => item.listing_id === listingId).map(item => item.question),
  ]) {
    const question = evidenceText(raw);
    const key = question && questionKey(question);
    if (!question || !key || seen.has(key)) continue;
    seen.add(key);
    questions.push(question);
    if (questions.length === 4) break;
  }

  return <section className="sp-listing-detail" aria-label={title}>
    <div className="sp-listing-hero">
      <div className="sp-listing-gallery">
        <ProductMediaGallery taskId={projectId} listingId={listingId} title={title} fallback={cover ? [cover] : []} compact />
      </div>
      <div className="sp-listing-identity">
        <div className="sp-listing-title-row">
          <h2>{title}</h2>
          <ListingFavoriteButton projectId={projectId} listingId={listingId} saved={project.favorites.includes(listingId)} busy={busy} action={action} iconOnly />
        </div>
        <strong className="sp-listing-price">{priceLabel}</strong>
        <p className="sp-listing-meta">
          {t("商品 #{0}", [listingId])}
          {sellerName && <> · {t("卖家：{0}", [sellerLink ? "" : sellerName])}{sellerLink && <a href={sellerLink} target="_blank" rel="noreferrer">{sellerName}<ExternalLink size={13} aria-hidden="true"/></a>}</>}
          {region && <> · {region}</>}
        </p>
        {(credit || hasSellerAge) && <ul className="sp-listing-tags">
          {credit && <li title={t("平台信用展示")}>{uiText(credit)}</li>}
          {hasSellerAge && <li title={t("平台注册天数")}>{t("注册约 {0} 天", [age])}</li>}
        </ul>}
      </div>
    </div>
    {originalLink && <a className="sp-listing-original" href={originalLink} rel="noreferrer" target="_blank">
      <ExternalLink size={17} aria-hidden="true"/>{t("打开闲鱼商品页面")}
    </a>}
    {error && <p className="sp-error" role="alert">{uiText(error)}</p>}
    <ListingPriceRange reference={reference} current={currentPrice} onMarket={onMarket} />
    <section className="sp-listing-section" aria-label={t("条件匹配")}>
      <div className="sp-listing-section-heading"><h3>{t("条件匹配")}</h3>{insight && <StatusBadge status={insight.status} tone={matchTone(insight)} />}</div>
      {(conditionChecks.length > 0 || preferenceRows.length > 0) ? <ul className="sp-listing-conditions">
        {conditionChecks.map((check, index) => {
          const name = check.value === undefined ? check.label : t(check.label, [check.label === "挂牌价不超过 {0}" ? money(check.value) : check.value]);
          const kind = check.kind === "outside" ? "attention" : check.kind === "unknown" ? "unknown" : "ready";
          return <li key={index}><span>{name}</span><StatusBadge status={{ kind, label: check.kind === "outside" ? "明确不符合" : check.kind === "unknown" ? "待核实" : "初步符合", reason: check.reason }}
            tone={kind === "attention" ? "negative" : kind === "unknown" ? "caution" : "positive"} /></li>;
        })}
        {preferenceRows.filter(label => label.trim()).map((label, index) => <li key={`preference-${index}`}><span>{label} <small>{t("偏好")}</small></span>
          <StatusBadge status={{ kind: "unknown", label: "待核实" }} tone="caution" /></li>)}
      </ul> : <p className="sp-muted">{uiText(insight?.reason ?? "尚未判断")}</p>}
      {conditionChecks.length > 0 && <small className="sp-muted">{t("按已保存字段初筛，实物状态仍需核实。")}</small>}
    </section>
    {questions.length > 0 && <section className="sp-listing-section" aria-label={t("待核实事项")}>
      <h3>{t("待核实事项")}</h3><ul className="sp-listing-questions">{questions.map(question => <li key={question}>{question}</li>)}</ul>
    </section>}
    <VisualEvidence taskId={projectId} listingId={listingId} compact initiallyOpen={openImageEvidence} onQuestion={agent.data ? observation => {
      onQuestion();
      agent.open(visualQuestionScope(observation));
    } : undefined} />
    <details className="sp-listing-more" onToggle={event => { if (event.currentTarget.open) setShowEvidence(true); }}>
      <summary>{t("更多商品与卖家证据")}</summary>
      {showEvidence && <>
        {additional}
        <MarketReferenceSummary reference={reference} compact />
        <ListingEvidencePanel supplemental taskId={projectId} project={project} evidence={evidence}
          sellerResearch={<SellerResearch id={projectId} listing={listingId} evidence={evidence} studies={project.studies} />} />
      </>}
    </details>
  </section>;
}
