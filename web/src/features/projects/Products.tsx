import { uiText, t, useLocale } from '../../i18n';
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Search, ArrowUpRight, Columns3, SlidersHorizontal, X } from "lucide-react";
import { projectApi, type ProjectOverview } from "../../api/projectClient";
import { Panel, label, price, ProductThumbnail } from "./projectUi";
import { productFilters, productInsights, matchFilterLabels, aiLabels, type MatchKind } from "./productInsights";
import { ConditionCell, ProductOverviewStats, ResearchCell } from "./ProductInsightsView";
import { useGoalContinuity } from "./GoalContinuity";
import { MarketAnalysis } from "./MarketAnalysis";
import { marketHref } from "../market/marketAnalysis";
import { useContextHref } from "./contextNavigation";
import { useProjectAgent } from "./ProjectAgent";

import { filteredProducts, productAgentScope } from "./agentContext";
import { optionalProductColumns, productColumns, type ProductColumn } from "./productColumns";
import "./shopping-workbench.css";
import { ListingFavoriteButton } from "./ListingFavoriteButton";

const clearProductFilters = { q: null, state: null, match: null, ai: null, candidate: null, page: "0" };

export function Products({
  data,
  selected: selection,
  setSelected,
  select,
  action,
  busy,
}: {
  data: ProjectOverview;
  selected: number[];
  setSelected: (ids: number[]) => void;
  select: (id: number, sequence?: number[]) => void;
  action: (fn: () => Promise<unknown>) => Promise<void>;
  busy: boolean;
}) {
  useLocale();
  const [params, setParams] = useSearchParams();
  const agent = useProjectAgent();
  const navigate=useNavigate();
  const [filtersOpen,setFiltersOpen]=useState(false);
  const fieldPicker = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    function outside(event: PointerEvent) {
      const picker = fieldPicker.current;
      if (picker?.open && event.target instanceof Node && !picker.contains(event.target)) picker.open = false;
    }
    function escape(event: KeyboardEvent) {
      const picker = fieldPicker.current;
      if (event.key !== "Escape" || !picker?.open) return;
      picker.open = false;
      if (picker.contains(document.activeElement)) {
        event.preventDefault();
        picker.querySelector("summary")?.focus();
      }
    }
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape);
    };
  }, []);
  const goal = useGoalContinuity();
  const { search, state: filter, match, ai, candidateOnly } = productFilters(params);
  const [searchInput, setSearchInput] = useState(search);
  const composing = useRef(false), committedSearch = useRef(search);
  useEffect(() => { if (!composing.current) { setSearchInput(search); committedSearch.current = search; } }, [search]);
  function commitSearch(value: string) { if (committedSearch.current === value) return; committedSearch.current = value; update({ q: value, page: "0" }); }
  const display = params.get("display") ?? "table";
  const grid = display === "cards";
  const market = display === "market";
  const contextual = useContextHref(data.project.id);
  function update(values: Record<string, string | null>) {
    const next = new URLSearchParams(params);
    if (next.get("ai") === "candidate") {
      next.delete("ai");
      next.set("candidate", "1");
    }
    for (const [key, value] of Object.entries(values)) {
      if (value === null) next.delete(key);
      else next.set(key, value);
    }
    if (next.toString() !== params.toString()) setParams(next, { replace: true });
  }
  function setDisplay(value: string) {
    if (value === display) return;
    if (value === "market" && display !== "market") {
      const target = new URL(contextual(marketHref(data.project.id)), "https://secondpick.local");
      for (const key of ["q", "state", "sort", "match", "ai", "candidate"]) if (params.has(key)) target.searchParams.set(key, params.get(key)!);
      setParams(target.searchParams);
    } else { const next = new URLSearchParams(params); next.set("display", value); for (const key of [...next.keys()]) if (key.startsWith("market") || (key === "returnTo" && display === "market")) next.delete(key); setParams(next); }
  }
  const sort = ["price", "match", "ai"].includes(params.get("sort") ?? "") ? params.get("sort")! : "new";
  const activeFilters = [
    { key: "q", label: search ? t("搜索「{0}」", [search]) : "" },
    { key: "match", label: match === "all" ? "" : matchFilterLabels[match as keyof typeof matchFilterLabels] ?? match },
    { key: "ai", label: ai === "all" ? "" : aiLabels[ai as keyof typeof aiLabels] ?? ai },
    { key: "state", label: filter === "all" ? "" : label(filter) },
    { key: "candidate", label: candidateOnly ? t("仅看 AI 报告候选") : "" },
  ].filter(item => item.label);
  const advancedCount = [filter, ai, match === "not_outside" ? "all" : match].filter(value => value !== "all").length;
  const requestedPage = Number(params.get("page") ?? 0);
  const columns=productColumns(params),fields=columns.includes('match');
  const show=(column:ProductColumn)=>columns.includes(column);
  function toggleColumn(column:ProductColumn){update({columns:(show(column)?columns.filter(c=>c!==column):[...columns,column]).join(',')})}
  const insights = useMemo(() => productInsights(data, goal.state === "unversioned"), [data, goal.state]);
  const rows = useMemo(() => filteredProducts(data, params, insights), [data, params, insights]);
  const pageCount = Math.ceil(rows.length / 40);
  const page = Math.min(Number.isSafeInteger(requestedPage) && requestedPage >= 0 ? requestedPage : 0, Math.max(0, pageCount - 1));
  const visible = rows.slice(page * 40, page * 40 + 40);
  const openListing = (id: number) => select(id, rows.map(card => card.listing_id));
  const selected = selection.filter(id => rows.some(card => card.listing_id === id));
  useEffect(() => { if (selected.length !== selection.length) setSelected(selected); }, [rows, selection, setSelected]);
  const selectedMissing=selected.some(id=>!data.cards.some(card=>card.listing_id===id));
  function compareSelected(){if(selected.length<2||selected.length>4||selectedMissing)return;navigate(contextual(`/projects/${data.project.id}?view=shortlist&compare=${selected.join(',')}`))}
  function toggle(id: number) {
    setSelected(
      selected.includes(id)
        ? selected.filter((i) => i !== id)
        : [...selected, id],
    );
  }
  if (market && data.market) return <MarketAnalysis key={data.project.id} data={data} rows={rows} select={select} />;

  return (
    <div className={`ux2-products${market ? " is-market-view" : ""}${filtersOpen ? " is-filter-open" : ""}`}>

      {!market && <ProductOverviewStats insights={insights} hasReport={!!data.report} hideOutside={match === "not_outside"} candidateOnly={candidateOnly}
        toggleOutside={() => update({ match: match === "not_outside" ? null : "not_outside", page: "0" })}
        toggleCandidate={() => update({ candidate: candidateOnly ? null : "1", page: "0" })} />}
      <div className="sp-toolbar ux-polish-toolbar" aria-label={t("商品浏览工具")}>
        <label className="sp-search">
          <Search size={16} />
          <input
            aria-label={t("搜索商品")}
            placeholder={t("搜索商品、编号、卖家或地区")}
            value={searchInput}
            onCompositionStart={() => { composing.current = true; }}
            onCompositionEnd={event => { composing.current = false; setSearchInput(event.currentTarget.value); commitSearch(event.currentTarget.value); }}
            onChange={event => { setSearchInput(event.target.value); if (!composing.current && !(event.nativeEvent as InputEvent).isComposing) commitSearch(event.target.value); }}
          />
        </label>
        <button type="button" className="ux2-filter-toggle" aria-expanded={filtersOpen} aria-controls="ux2-product-filters" onClick={() => setFiltersOpen(value => !value)}>
          <SlidersHorizontal size={15} aria-hidden="true" />{t("更多筛选")}{advancedCount ? ` · ${advancedCount}` : ""}
        </button>
        <div id="ux2-product-filters" className="ux2-filter-controls" hidden={!market && !filtersOpen}><select
          aria-label={t("研究状态筛选")}
          value={filter}
          onChange={(event) => update({ state: event.target.value, page: "0" })}
        >
          <option value="all">{t("全部研究状态")}</option>
          {[
            "waiting",
            "evaluated",
            "summarized",
            "rule_excluded",
            "needs_information",
            "blocked",
            "queued",
          ].map((state) => (
            <option key={state} value={state}>
              {label(state)}
            </option>
          ))}
        </select>
        <select aria-label={t("条件匹配筛选")} title={t("数量按全项目和当前选购目标统计")} value={match} onChange={event => update({ match: event.target.value, page: "0" })}>
          <option value="all">{t("全部条件匹配")}</option>
          {Object.entries(matchFilterLabels).map(([key, value]) => <option key={key} value={key}>
            {key === "not_outside" ? value : t("{0}（{1} 件）", [value, insights.counts[key as MatchKind]])}
          </option>)}
        </select>
        <select aria-label={t("AI 判断筛选")} value={ai} onChange={event => update({ ai: event.target.value, page: "0" })}>
          <option value="all">{t("全部 AI 判断")}</option>{Object.entries(aiLabels).filter(([key]) => key !== "candidate").map(([key, value]) => <option key={key} value={key}>{value}</option>)}
        </select>
        </div>
        <select
          aria-label={t("商品排序")}
          value={sort}
          onChange={(event) => update({ sort: event.target.value, page: "0" })}
        >
          <option value="new">{t("最新入库")}</option>
          <option value="price">{t("价格从低到高")}</option>
          <option value="match">{t("条件匹配优先")}</option>
          <option value="ai">{t("报告候选优先")}</option>
        </select>
        <div className="sp-view-switch" role="group" aria-label={t("商品视图")}><button aria-pressed={display === "table"} onClick={() => setDisplay("table")}>
          {t("表格")}</button>
        <button aria-pressed={grid} onClick={() => setDisplay("cards")}>
          {t("卡片")}</button>
        <button aria-pressed={display === "market"} onClick={() => setDisplay("market")}><ArrowUpRight size={14}/>{t("行情分析")}</button></div>
        {display !== "market" ? <details ref={fieldPicker} className="ux2-field-picker"><summary>{t("字段显隐")}</summary><fieldset aria-label={t("显示字段")}>{optionalProductColumns.map(([key,name])=><label key={key}><input type="checkbox" checked={show(key)} onChange={()=>toggleColumn(key)}/>{uiText(name)}</label>)}<div><button onClick={()=>update({columns:optionalProductColumns.map(c=>c[0]).join(',')})}>{t("显示全部")}</button><button onClick={()=>update({columns:'match'})}>{t("恢复默认")}</button></div></fieldset></details> : null}

      </div>
      {!market && <div className="ux2-browser-meta">
        <div className="ux2-product-scope">
          <span role="status"><strong>{t("当前显示 {0} 件", [rows.length])}</strong>{visible.length > 0 && t(" · 本页 {0}–{1}", [page * 40 + 1, page * 40 + visible.length])}</span>
          {activeFilters.length > 0 && <div className="ux2-active-filters" role="group" aria-label={t("已选筛选条件")}>
            {activeFilters.map(({ key, label }) => <button type="button" key={key} aria-label={t("移除筛选：{0}", [label])}
              onClick={() => update({ [key]: null, page: "0" })}><span>{label}</span><X size={12} aria-hidden="true" /></button>)}
            <button type="button" className="ux2-clear-filters" onClick={() => update(clearProductFilters)}>{t("清除筛选")}</button>
          </div>}
        </div>
        {grid && visible.length > 0 && <button type="button" onClick={() => setSelected([...new Set([...selected, ...visible.map(card => card.listing_id)])])}>{t("选择当前页")}</button>}
      </div>}
      {display==='table'&&rows.length?<p className="ux2-table-hint">{t("左右滑动表格，查看价格、研究状态与操作。")}</p>:null}
      {selected.length && display !== "market" ? (
        <div className="sp-bulk">
          <strong>{t("已选择")}{" "}{selected.length} {" "}{t("件")}</strong>{" "}
          <button onClick={() => setSelected([])}>{t("取消选择")}</button>
          <button disabled={selected.length > 20||selectedMissing} onClick={() => agent.open(productAgentScope(data, params, selected))}>{t("AI 分析选中商品")}</button>
          <button disabled={selected.length<2||selected.length>4||selectedMissing} onClick={compareSelected}><Columns3 size={14}/>{t("比较所选")}</button>
          {selectedMissing?<small role="status">{t("部分已选商品资料不可用，请重新选择。")}</small>:null}
          {selected.length > 20 ? <small>{t("最多20件，请减少选择。")}</small> : null}
        </div>
      ) : null}
      {display === "market" ? <MarketAnalysis key={`${data.project.id}:${params.get("marketFor") ?? "project"}`} data={data} rows={rows} select={select} /> : !rows.length ? (
        <Panel>
          <h2>{data.total?t("没有匹配的商品"):t("还没有收录商品")}</h2>
          <p>{data.total?t("试试调整筛选条件，已有商品仍然保留。"):t("设置监控计划后，收集到的商品会出现在这里。")}</p>
          {!data.total && <button onClick={() => navigate(contextual(`/projects/${data.project.id}?view=monitors`))}>{t("查看监控计划")}</button>}
        </Panel>
      ) : grid ? (
        <div className="sp-products-grid">
          {visible.map((card) => (
            <Panel key={card.listing_id}>
              <label>
                <input
                  type="checkbox"
                  aria-label={t("选择 {0}", [card.title])}
                  checked={selected.includes(card.listing_id)}
                  onChange={() => toggle(card.listing_id)}
                />
                {t("选择商品")}</label>
              <button
                className="sp-card-image"
                aria-label={t("查看 {0} 的图片与详情", [card.title])}
                onClick={() => openListing(card.listing_id)}
              >
                <ProductThumbnail card={card} large />
              </button>
              <button
                className="sp-title-button"
                title={card.title}
                onClick={() => openListing(card.listing_id)}
              >
                {card.title}
              </button>
              <h2>{price(card)}</h2>
              <p>
                {card.location ?? t("地区未知")} · {card.seller_name ?? t("卖家未知")}
              </p>
              {fields ? <ConditionCell insight={insights.items.get(card.listing_id)!} /> : null}
              {show('condition')?<p>{t("成色声明：")}{card.search_condition??t("未知")}</p>:null}
              {show('repair')?<p>{t("维修等情况需在商品证据中核实")}</p>:null}
              {show('source')?<p>{t("采集来源：")}{card.source_run_ids.map(id=>`#${id}`).join(', ')||t("待确认")}</p>:null}
              <ResearchCell card={card} insight={insights.items.get(card.listing_id)!} compact />
              <div className="ux2-product-actions"><button onClick={()=>openListing(card.listing_id)}>{t("查看详情")}{" "}<ArrowUpRight size={13}/></button><ListingFavoriteButton projectId={data.project.id} listingId={card.listing_id} saved={data.favorites.includes(card.listing_id)} busy={busy} action={action}/></div>
            </Panel>
          ))}
        </div>
      ) : (
        <div className="sp-table-wrap">
          <table className="sp-table">
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    aria-label={t("全选当前页")}
                    ref={input=>{if(input)input.indeterminate=visible.some(c=>selected.includes(c.listing_id))&&!visible.every(c=>selected.includes(c.listing_id))}}
                    checked={
                      visible.length > 0 &&
                      visible.every((c) => selected.includes(c.listing_id))
                    }
                    onChange={(event) =>
                      setSelected(
                        event.target.checked
                          ? [
                              ...new Set([
                                ...selected,
                                ...visible.map((c) => c.listing_id),
                              ]),
                            ]
                          : selected.filter(
                              (id) => !visible.some((c) => c.listing_id === id),
                            ),
                      )
                    }
                  />
                </th>
                <th>{t("商品信息")}</th>
                <th>{t("挂牌价格")}</th>
                {fields ? <th aria-sort={sort === "match" ? "ascending" : undefined}><button className="sp-column-sort" title={t("按初步符合、待核实、尚未判断、明确不符合排序")} onClick={() => update({ sort: "match", page: "0" })}>{t("条件匹配")}</button></th> : null}
                <th>{t("卖家 / 地区")}</th>
                <th aria-sort={sort === "ai" ? "descending" : undefined}><button className="sp-column-sort" title={t("当前报告候选优先；具体判断可单独筛选")} onClick={() => update({ sort: "ai", page: "0" })}>{t("AI 判断 / 研究覆盖")}</button></th>
                {show('condition')?<th>{t("成色声明")}</th>:null}
                {show('repair')?<th>{t("维修与待核实")}</th>:null}
                {show('source')?<th>{t("采集来源")}</th>:null}
                <th>{t("操作")}</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((card) => (
                <tr key={card.listing_id}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={t("选择 {0}", [card.title])}
                      checked={selected.includes(card.listing_id)}
                      onChange={() => toggle(card.listing_id)}
                    />
                  </td>
                  <td>
                    <button
                      className="sp-product-cell"
                      title={card.title}
                      onClick={() => openListing(card.listing_id)}
                    >
                      <ProductThumbnail card={card} />
                      <span>
                        <strong>{card.title || t("未记录标题")}</strong>
                        <small>{t("闲鱼 · 商品 #")}{card.listing_id}</small>
                      </span>
                    </button>
                  </td>
                  <td className="sp-price">{price(card)}</td>
                  {fields ? <td><ConditionCell insight={insights.items.get(card.listing_id)!} /></td> : null}
                  <td>
                    {card.seller_name ?? t("未知")}
                    <small>{card.location ?? t("地区未知")}</small>
                  </td>
                  <td>
                    <ResearchCell card={card} insight={insights.items.get(card.listing_id)!} compact />
                  </td>
                  {show('condition')?<td>{card.search_condition??t("未知")}</td>:null}
                  {show('repair')?<td><button onClick={()=>openListing(card.listing_id)}>{t("查看证据")}</button></td>:null}
                  {show('source')?<td>{card.source_run_ids.map(id=>`#${id}`).join(', ')||t("来源待确认")}</td>:null}
                  <td><div className="ux2-product-actions"><button onClick={()=>openListing(card.listing_id)} aria-label={t("查看商品 #{0} 详情", [card.listing_id])}>{t("详情")}</button><ListingFavoriteButton projectId={data.project.id} listingId={card.listing_id} saved={data.favorites.includes(card.listing_id)} busy={busy} action={action} iconOnly/></div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!market && <ProductPagination rows={rows.length} page={page + 1} pageCount={pageCount}
        goToPage={number => update({ page: String(number - 1) })} />}
    </div>
  );
}

function ProductPagination({ rows, page, pageCount, goToPage }: {
  rows: number; page: number; pageCount: number; goToPage: (page: number) => void;
}) {
  const firstMiddle = Math.max(2, Math.min(page - 1, pageCount - 3));
  const numbers = pageCount <= 6 ? Array.from({ length: pageCount }, (_, index) => index + 1)
    : [1, firstMiddle, firstMiddle + 1, firstMiddle + 2, pageCount];
  return <nav className="sp-pagination" aria-label={t("商品分页")}>
    <span aria-live="polite">{t("共")}{" "}{rows} {" "}{t("件 · 每页 40 件 · 第")}{" "}{pageCount ? page : 0} / {pageCount} {" "}{t("页")}</span>
    <div className="sp-pagination-controls">
      <button type="button" disabled={page <= 1} onClick={() => goToPage(page - 1)}>{t("上一页")}</button>
      {pageCount > 1 && <ul className="sp-page-numbers">
        {numbers.map((number, index) => <li key={number}>
          {index > 0 && numbers[index - 1] + 1 < number && <span aria-hidden="true">…</span>}
          <button type="button" aria-label={t("第 {0} 页", [number])} aria-current={number === page ? "page" : undefined}
            onClick={() => goToPage(number)}>{number}</button>
        </li>)}
      </ul>}
      <button type="button" disabled={page >= pageCount} onClick={() => goToPage(page + 1)}>{t("下一页")}</button>
    </div>
  </nav>;
}
