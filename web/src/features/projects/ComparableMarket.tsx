import { useEffect, useId, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import type { MarketProfile, ProjectCard, ProjectMarket, ProjectOverview } from "../../api/projectClient";
import { t, uiText, useLocale } from "../../i18n";
import { histogram, priceSummary } from "../market/marketAnalysis";
import { money, PriceHistogram, type PriceBin } from "../market/PriceHistogram";
import { MarketReferenceSummary } from "../market/MarketReferenceSummary";
import { date, Panel, ProductThumbnail } from "./projectUi";

const fieldLabels: Record<string, string> = {
  model: "型号",
  chip: "处理器", memory: "内存", storage: "存储", screen: "屏幕",
  year: "年份", condition: "成色", region: "版本", box: "包装", cable: "线材",
};
const conditionLabels: Record<string, string> = {
  sealed: "全新未拆声明", opened: "二手或已拆", new_unspecified: "全新，未说明是否拆封",
};
const unknown = "未明确";
const marketViews = [["project", "项目行情"], ["listing", "单品对照"]] as const;
type MarketView = typeof marketViews[number][0];

function attribute(profile: MarketProfile | undefined, field: string): string {
  if (!profile) return unknown;
  if (field === "condition") return conditionLabels[profile.condition] ?? unknown;
  const value = profile.specs?.[field] ?? profile[field as keyof MarketProfile];
  return typeof value === "string" && value && value !== "unknown" ? value : unknown;
}

function matchesFilters(profile: MarketProfile | undefined, filters: Record<string, string>) {
  return Object.entries(filters).every(([key, value]) => attribute(profile, key) === value);
}

function facets(profiles: (MarketProfile | undefined)[], category?: string, filters: Record<string, string> = {}, recommended: string[] = []) {
  const mixed = new Set(profiles.flatMap(profile => profile ? [profile.category] : [])).size > 1;
  const categoryProfiles = profiles.filter(profile => profile?.category === category);
  const commonFields = category === "controller" ? ["condition", "region", "box"]
    : category === "computer" ? ["chip", "memory", "storage"] : [];
  const fields = [...new Set([
    ...(mixed ? ["model"] : []),
    ...recommended,
    ...commonFields,
    ...categoryProfiles.flatMap(profile => profile?.comparison_dimensions ?? []),
    "model", "condition", "region",
    ...Object.keys(filters),
  ])];
  const available = fields.flatMap(key => {
    const values = [...new Set(profiles.map(profile => attribute(profile, key)))];
    if (filters[key] && !values.includes(filters[key])) values.push(filters[key]);
    if (values.length < 2 && !filters[key]) return [];
    const label = fieldLabels[key] ?? profiles.find(profile => profile?.attribute_labels?.[key])?.attribute_labels?.[key] ?? key;
    return [{ key, label, values }];
  });
  const shownKeys = new Set([...new Set([...Object.keys(filters), ...available.map(({ key }) => key)])].slice(0, 3));
  return available.filter(({ key }) => shownKeys.has(key));
}

function MarketSampleList({ cards, pageSize, paginationLabel, profiles, fields, select }: {
  cards: ProjectCard[];
  pageSize: number;
  paginationLabel: string;
  profiles: Record<string, MarketProfile>;
  fields: ReturnType<typeof facets>;
  select: (id: number, sequence?: number[]) => void;
}) {
  const [requestedPage, setPage] = useState(0);
  const pageCount = Math.ceil(cards.length / pageSize);
  const page = Math.min(requestedPage, Math.max(0, pageCount - 1));
  return <>
    <div className="sp-market-samples">
      {cards.slice(page * pageSize, (page + 1) * pageSize).map(card => (
        <button key={card.listing_id} onClick={() => select(card.listing_id, cards.map(sample => sample.listing_id))}>
          <ProductThumbnail card={{ ...card, image_url: null }} />
          <span className="sp-market-sample-text">
            <strong>{card.title}</strong>
            <small>#{card.listing_id}{fields.map(({ key, label }) => (
              <span key={key}> · {t(label)} {t(attribute(profiles[card.listing_id], key))}</span>
            ))}</small>
          </span>
          <b>{money(card.price_value)}</b>
        </button>
      ))}
    </div>
    {pageCount > 1 ? <nav className="sp-market-pager" aria-label={paginationLabel}>
      <span>{t("第 {0} / {1} 页", [page + 1, pageCount])}</span>
      <button disabled={page === 0} onClick={() => setPage(page - 1)} aria-label={t("上一页")}><ChevronLeft size={16} /></button>
      <button disabled={page + 1 === pageCount} onClick={() => setPage(page + 1)} aria-label={t("下一页")}><ChevronRight size={16} /></button>
    </nav> : null}
  </>;
}

export function ComparableMarket({ data, market, select }: {
  data: ProjectOverview;
  market: ProjectMarket;
  select: (id: number, sequence?: number[]) => void;
}) {
  useLocale();
  const [params, setParams] = useSearchParams();
  const listingId = params.get("marketFor");
  const requestedView = params.get("market_view");
  const view: MarketView = requestedView === "listing" || (requestedView !== "project" && listingId) ? "listing" : "project";
  const comparing = view === "listing";
  const targetReference = listingId && Object.hasOwn(market.references, listingId) ? market.references[listingId] : undefined;
  const reference = comparing ? targetReference : undefined;
  const preferredLayer = targetReference?.strict.count ? "strict" : "broad";
  const [initialComparison, setInitialComparison] = useState({ listingId, layer: preferredLayer });
  useEffect(() => {
    if (targetReference && initialComparison.listingId !== listingId) {
      setInitialComparison({ listingId, layer: preferredLayer });
    }
  }, [targetReference, initialComparison.listingId, listingId, preferredLayer]);
  const firstGroupKey = market.groups[0]?.key;
  const [defaultGroup, setDefaultGroup] = useState(firstGroupKey);
  useEffect(() => {
    if (!defaultGroup && firstGroupKey) setDefaultGroup(firstGroupKey);
  }, [defaultGroup, firstGroupKey]);
  const [filterSelection, setFilterSelection] = useState<{ filters: Record<string, string>; groupKey?: string }>({ filters: {} });
  const filters = comparing ? {} : filterSelection.filters;
  const [ranges, setRanges] = useState<Partial<Record<MarketView, { scope: string; bin: PriceBin }>>>({});
  const [sorting, setSorting] = useState<Record<MarketView, string>>({ project: "new", listing: "new" });
  const sort = sorting[view];
  const groupSelectId = useId();
  const samplesHeading = useRef<HTMLHeadingElement>(null);
  const profiles = market.profiles ?? {};
  const groupKey = params.get("market_group") ?? defaultGroup;
  const groupOptions = market.groups.map(option => ({ option, profile: profiles[option.member_ids[0]] }));
  const visibleOptions = groupOptions.filter(({ profile }) => matchesFilters(profile, filters));
  const hasFilters = Object.keys(filters).length > 0;
  const preferredKey = hasFilters ? filterSelection.groupKey ?? groupKey : groupKey;
  const group = visibleOptions.find(({ option }) => option.key === preferredKey)?.option ?? visibleOptions[0]?.option;
  const activeProfile = profiles[(comparing ? reference?.target_id : group?.member_ids[0]) ?? ""];
  const facetCategory = (activeProfile ?? groupOptions.find(({ option }) => option.key === groupKey)?.profile
    ?? groupOptions[0]?.profile)?.category;
  const defaultLayer = initialComparison.listingId === listingId ? initialComparison.layer : preferredLayer;
  const layer = (params.get("market_layer") ?? defaultLayer) === "strict" ? "strict" : "broad";
  const ids = comparing ? reference?.[layer].member_ids ?? [] : group?.member_ids ?? [];
  const cardIndex = new Map(data.cards.map(card => [card.listing_id, card]));
  const target = reference ? cardIndex.get(reference.target_id) : undefined;
  const items = ids.flatMap(id => {
    const card = cardIndex.get(id);
    return card && card.price_value !== null && Number.isFinite(card.price_value) && card.price_value > 0
      ? [{ card, specs: {}, ambiguous: [] }] : [];
  });
  const summary = priceSummary(items);
  const distribution = histogram(items, items);
  const scope = reference ? `${reference.target_id}:${layer}` : group?.key ?? "";
  const selectedRange = ranges[view];
  const bin = selectedRange?.scope === scope ? selectedRange.bin : null;
  const rows = items.map(({ card }) => card);
  const shown = (bin ? rows.filter(card => card.price_value! >= bin.lower &&
    (card.price_value! < bin.upper || (bin.includesUpper && card.price_value === bin.upper))) : [...rows])
    .sort((a, b) => sort === "price" ? a.price_value! - b.price_value! || b.listing_id - a.listing_id : b.listing_id - a.listing_id);

  const suggestion = comparing ? undefined : market.facet_suggestion;
  const dimensions = facets(comparing ? ids.map(id => profiles[id]) : groupOptions.map(({ profile }) => profile), facetCategory, filters, suggestion?.keys);
  const usesSuggestion = suggestion && dimensions.some(({ key }) => suggestion.keys.includes(key));
  const labelCounts = new Map<string, number>();
  for (const { option } of groupOptions) labelCounts.set(option.label, (labelCounts.get(option.label) ?? 0) + 1);
  const budget = data.policy.budget;
  const inBudget = budget === null ? 0 : rows.filter(card => card.price_value! <= budget).length;
  const comparableIds = new Set(reference ? reference.broad.member_ids : ids);
  const eligibleIds = new Set(market.groups.flatMap(option => option.member_ids));
  const sameEdition = (card: ProjectCard) => activeProfile?.region && activeProfile.region === profiles[card.listing_id]?.region ? 1 : 0;
  const otherWithinBudget = budget !== null && activeProfile?.identity_key ? data.cards.filter(card =>
    card.listing_id !== reference?.target_id && eligibleIds.has(card.listing_id) && !comparableIds.has(card.listing_id) &&
    card.price_value !== null && card.price_value <= budget &&
    matchesFilters(profiles[card.listing_id], filters) &&
    profiles[card.listing_id]?.identity_key === activeProfile.identity_key
  ).sort((a, b) => sameEdition(b) - sameEdition(a) || b.listing_id - a.listing_id) : [];

  function viewParams(nextView: MarketView) {
    const next = new URLSearchParams(params);
    next.set("market_view", nextView);
    return next.toString();
  }
  function clearRange() {
    setRanges(previous => ({ ...previous, [view]: undefined }));
  }
  function change(name: string, value: string) {
    const next = new URLSearchParams(params);
    next.set(name, value);
    clearRange();
    setParams(next, { replace: true });
  }
  function updateFilter(key: string, value: string) {
    const nextFilters = { ...filters };
    if (value) nextFilters[key] = value;
    else delete nextFilters[key];
    if (Object.keys(nextFilters).length === 0) {
      resetFilters();
      return;
    }
    const matching = groupOptions.filter(({ profile }) => matchesFilters(profile, nextFilters));
    const preferred = value ? group?.key : groupKey;
    const nextGroup = matching.find(({ option }) => option.key === preferred)
      ?? matching.find(({ option }) => option.key === group?.key) ?? matching[0];
    setFilterSelection({ filters: nextFilters, groupKey: nextGroup?.option.key });
    if (nextGroup?.option.key !== group?.key) clearRange();
  }
  function resetFilters() {
    setFilterSelection({ filters: {} });
    clearRange();
  }
  function chooseGroup(key: string) {
    if (hasFilters) {
      setFilterSelection({ filters, groupKey: key });
      clearRange();
    } else change("market_group", key);
  }
  function selectBin(nextBin: PriceBin) {
    setRanges(previous => ({ ...previous, [view]: { scope, bin: nextBin } }));
    requestAnimationFrame(() => {
      const heading = samplesHeading.current;
      if (heading && heading.getBoundingClientRect().bottom > window.innerHeight - 120) {
        heading.scrollIntoView({ block: "start" });
      }
    });
  }
  function optionLabel(option: ProjectMarket["groups"][number], profile?: MarketProfile) {
    const qualifier = (labelCounts.get(option.label) ?? 0) > 1
      ? ` · ${[profile?.brand || t("品牌未明确"), profile?.product_type || t("类型未明确")].join(" / ")}` : "";
    const readableLabel = option.label.split(" · ").map(part => {
      const equals = part.indexOf("=");
      if (equals < 1) return uiText(part);
      const key = part.slice(0, equals);
      return `${t(fieldLabels[key] ?? profile?.attribute_labels?.[key] ?? key)} ${uiText(part.slice(equals + 1))}`;
    }).join(" · ");
    return `${readableLabel}${qualifier} · ${t("{0} 件", [option.member_ids.length])}`;
  }
  const candidatePrice = reference?.current_quote?.valid ? Number(reference.current_quote.amount) : null;
  const noSamples = reference
    ? reference.unavailable_reason ?? (layer === "strict" && reference.broad.count > 0
      ? "暂无严格对照样本，可切换到「宽泛参考」。" : "当前范围没有可比挂牌。")
    : market.unavailable_reason ?? "当前范围没有可比挂牌。";

  return <div className="sp-market-analysis sp-comparable-market">
    <Panel>
      <div className="sp-market-panel-head">
        <div><h2>{t("市场行情参考")}</h2><p>{t("已保存的挂牌价 · 统计于 {0}", [date(market.as_of)])}
          {usesSuggestion ? t(" · 筛选参考研究 #{0}", [suggestion.study_id]) : ""}</p></div>
        <span>{t("已收录 {0} 件商品", [market.scope_count])}</span>
      </div>
      <nav className="sp-market-tabs" aria-label={t("挂牌行情视图")}>
        {marketViews.map(([key, label]) => <Link key={key} to={{ search: viewParams(key) }} aria-current={view === key ? "page" : undefined}>
          {t(label)}
        </Link>)}
      </nav>
      {comparing && !reference && <div className="sp-market-target-empty">
        <p role="status">{t(listingId ? "这件商品暂无可用的对照资料。" : "请在商品详情里点击「查看行情参考」，选择要对照的商品。")}</p>
        <Link to={`/projects/${data.project.id}?view=products`}>{t("浏览全部商品 →")}</Link>
      </div>}
      {reference ? <div className="sp-market-reference-controls">
        <div className="sp-market-target">
          <strong>{t("正在对照商品 #{0}", [reference.target_id])}</strong>
          {target && <button type="button" className="sp-title-button" title={target.title} onClick={() => select(target.listing_id)}>{target.title}</button>}
          <MarketReferenceSummary reference={reference} select={select} compact showBroadSummary={false} />
        </div>
        <div className="sp-view-switch" role="group" aria-label={t("行情比较层级")}>
          <button type="button" aria-pressed={layer === "strict"} onClick={() => { if (layer !== "strict") change("market_layer", "strict"); }}>
            {t("严格对照 {0} 件", [reference.strict.count])}
          </button>
          <button type="button" aria-pressed={layer === "broad"} onClick={() => { if (layer !== "broad") change("market_layer", "broad"); }}>
            {t("宽泛参考 {0} 件", [reference.broad.count])}
          </button>
        </div>
      </div> : !comparing && (groupOptions.length > 0 || hasFilters) ? <div className="sp-market-controls">
        <div className="sp-market-controls-row">
          {dimensions.length > 0 ? <div className="sp-market-facets" role="group" aria-label={t("筛选行情")}>
            {dimensions.map(({ key, label, values }) => (
              <label key={key}>
                <span className="sp-market-field-label" title={t(label)}>{t(label)}</span>
                <span className="sp-market-select" data-active={!!filters[key]}>
                  <select aria-label={t(label)} value={filters[key] ?? ""} onChange={event => updateFilter(key, event.target.value)}>
                    <option value="">{t("不限")}</option>
                    {[...values].sort((a, b) => a === unknown ? 1 : b === unknown ? -1 : a.localeCompare(b, undefined, { numeric: true })).map(value => <option key={value} value={value}>{t(value)}</option>)}
                  </select>
                  <ChevronDown size={15} aria-hidden="true" />
                </span>
              </label>
            ))}
          </div> : null}
          <div className="sp-market-group-control">
            <div className="sp-market-group-head">
              <label className="sp-market-field-label" htmlFor={groupSelectId}>{t("可比商品分组")}</label>
              <span role="status">{t("{0} 个分组", [visibleOptions.length])}</span>
              {hasFilters ? <button type="button" onClick={resetFilters}>{t("清除筛选")}</button> : null}
            </div>
            <div className="sp-market-select">
              <select id={groupSelectId} disabled={!group} value={group?.key ?? ""} onChange={event => chooseGroup(event.target.value)}>
                {!group ? <option value="">{t("暂无匹配分组")}</option> : null}
                {visibleOptions.map(({ option, profile }) => <option key={option.key} value={option.key}>{optionLabel(option, profile)}</option>)}
              </select>
              <ChevronDown size={15} aria-hidden="true" />
            </div>
          </div>
        </div>
        {!hasFilters && groupKey && group && group.key !== groupKey ? <p className="sp-market-hint" role="status">{t("先前的分组已变化，当前显示默认分组。")}</p> : null}
      </div> : null}

      {summary.count ? <>
        <dl className="sp-market-metrics" aria-label={t("本组挂牌统计")}>
          <div><dt>{t("挂牌中位数")}</dt><dd>{money(summary.median)}</dd></div>
          <div><dt>{t("挂牌范围")}</dt><dd>{money(summary.min)} <span>–</span> {money(summary.max)}</dd></div>
          {budget !== null ? <div><dt>{t("预算 {0}", [money(budget)])}</dt><dd>{t("本组 {0} 件预算内", [inBudget])}</dd>
            {inBudget === 0 ? <small>{t("最低挂牌超出 {0}", [money(summary.min! - budget)])}</small> : null}</div>
            : <div><dt>{t("可比样本")}</dt><dd>{t("{0} 件", [summary.count])}</dd></div>}
        </dl>
        <div className="sp-market-chart-heading">
          <h3>{t("挂牌价格分布")} <span>{t("{0} 件", [summary.count])}</span></h3>
          <div className="sp-market-legend"><span>{t("中位数")}</span>
            {budget !== null && budget >= distribution.min && budget <= distribution.max ? <span className="is-budget">{t("预算")}</span> : null}
            {candidatePrice !== null ? <span className="is-candidate">{t("当前商品")}</span> : null}
          </div>
        </div>
        <PriceHistogram data={distribution} candidatePrice={candidatePrice} budget={budget} median={summary.median}
          selectedBin={bin} selectBin={(_, nextBin) => selectBin(nextBin)} />
        {candidatePrice !== null && (candidatePrice < distribution.min || candidatePrice > distribution.max)
          ? <p className="sp-market-hint">{t("当前挂牌 {0} 在图示范围外。", [money(candidatePrice)])}</p> : null}
      </> : hasFilters ? <p className="sp-market-empty" role="status">{t("没有符合筛选条件的行情分组。")}</p>
        : (!comparing || reference) && <p className="sp-market-hint" role="status">{t(noSamples)}</p>}
      {(!comparing || reference) && <p className="sp-market-hint">{summary.count > 0 ? t("点柱形查看对应价位的商品。") + " " : ""}
        {summary.count > 0 && summary.count < 5 ? t("样本少，适合逐件参考。") + " " : ""}
        {t("按已保存的型号与属性分组，挂牌不是成交价。")}</p>}
    </Panel>

    {otherWithinBudget.length ? <Panel>
      <div className="sp-market-panel-head">
        <div><h2>{t("预算内其他挂牌")}</h2><p>{t("同款的其他挂牌，版本、成色或已知配置可能不同。未计入上方统计。")}</p></div>
        <span>{t("{0} 件", [otherWithinBudget.length])}</span>
      </div>
      <MarketSampleList key={scope} cards={otherWithinBudget} pageSize={3} paginationLabel={t("预算内挂牌分页")} profiles={profiles} fields={dimensions} select={select} />
    </Panel> : null}

    {summary.count ? <Panel>
      <div className="sp-market-panel-head">
        <div><h2 ref={samplesHeading} className="sp-market-samples-heading">{t("比较样本 · {0} 件", [shown.length])}</h2>
          {bin ? <p>{t("已选价位 {0}–{1}", [money(bin.lower), money(bin.upper)])}{bin.includesUpper ? "" : t("（不含上界）")}</p> : null}</div>
        <div className="sp-market-sample-actions">
          {bin ? <button onClick={clearRange}>{t("显示本层全部样本")}</button> : null}
          <select aria-label={t("样本排序")} value={sort} onChange={event => setSorting({ ...sorting, [view]: event.target.value })}>
            <option value="new">{t("最新入库")}</option><option value="price">{t("价格从低到高")}</option>
          </select>
        </div>
      </div>
      {!shown.length ? <p>{t("当前价位暂无样本。")}</p> : null}
      <MarketSampleList key={JSON.stringify([scope, bin?.lower, bin?.upper, sort])} cards={shown} pageSize={8} paginationLabel={t("行情样本分页")} profiles={profiles} fields={dimensions} select={select} />
    </Panel> : null}
  </div>;
}
