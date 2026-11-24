import { uiText, getLocale, t, useLocale } from '../../i18n';
import { useId } from "react";
import { histogram } from "./marketAnalysis";

export const money = (value: number | null) => value === null || !Number.isFinite(value) ? "—" : `¥${value.toLocaleString(getLocale(), { maximumFractionDigits: 2 })}`;
export interface PriceBin { lower: number; upper: number; includesUpper: boolean }

export function PriceHistogram({ data, candidatePrice, budget, median, selectedBin, selectBin }: {
  data: ReturnType<typeof histogram>;
  candidatePrice?: number | null;
  budget?: number | null;
  median?: number | null;
  selectedBin?: PriceBin | null;
  selectBin: (ids: number[], bin: PriceBin) => void;
}) {
  useLocale();
  const id = useId();
  if (!data.bins.length) return null;
  const left = 45, width = 630, top = 30, height = 180, bottom = top + height;
  const maxCount = Math.max(1, ...data.bins.map(bin => bin.ids.length)), column = width / data.bins.length;
  const candidate = candidatePrice !== undefined && candidatePrice !== null && candidatePrice > 0 && Number.isFinite(candidatePrice) ? candidatePrice : null;
  const priceX = (price: number) => left + Math.max(0, Math.min(1, (price - data.min) / (data.max - data.min))) * width;
  const x = candidate === null ? null : priceX(candidate);
  return <div className="sp-market-chart"><svg viewBox="0 0 700 270" role="group" aria-labelledby={id}>
    <title id={id}>{t("本项目样本挂牌价格区间分布，横轴为人民币价格区间，纵轴为商品数量")}</title>
    {[...new Set([0, Math.ceil(maxCount / 2), maxCount])].map(value => <g key={value}><line x1={left} x2={left + width} y1={bottom - value / maxCount * height} y2={bottom - value / maxCount * height} className="sp-market-gridline" /><text x={left - 10} y={bottom - value / maxCount * height + 4} textAnchor="end">{value}</text></g>)}
    <text x={left} y={16}>{t("数量（件）")}</text>
    {data.bins.map((bin, index) => {
      const includesUpper = index === data.bins.length - 1;
      const pressed = selectedBin?.lower === bin.lower && selectedBin.upper === bin.upper && selectedBin.includesUpper === includesUpper;
      const choose = () => selectBin(bin.ids, { lower: bin.lower, upper: bin.upper, includesUpper });
      const barHeight = bin.ids.length / maxCount * height, label = `${money(bin.lower)}–${money(bin.upper)}${includesUpper ? "（含上界）" : "（不含上界）"}：${bin.ids.length} 件`;
      return <g key={bin.lower} className="sp-market-bin" role="button" tabIndex={0} aria-pressed={selectedBin === undefined ? undefined : pressed} aria-label={uiText(label)} onClick={choose} onKeyDown={event => { if (["Enter", " "].includes(event.key)) { event.preventDefault(); choose(); } }}>
        <title>{uiText(label)}{t("，点击查看样本")}</title><rect x={left + column * index + 6} y={top} width={Math.max(1, column - 12)} height={height} fill="transparent" />
        <rect className="sp-market-bar" x={left + column * index + 6} y={bottom - barHeight} width={Math.max(1, column - 12)} height={barHeight} rx={5} />
        <text className="sp-market-bar-count" x={left + column * (index + .5)} y={Math.max(25, bottom - barHeight - 7)} textAnchor="middle">{bin.ids.length}</text>
        <text x={left + column * (index + .5)} y={230} textAnchor="middle">{bin.lower.toLocaleString(getLocale())}</text>
        <text x={left + column * (index + .5)} y={245} textAnchor="middle">–{bin.upper.toLocaleString(getLocale())}</text>
      </g>;
    })}
    {median != null && median >= data.min && median <= data.max ? <line className="sp-market-median-line" x1={priceX(median)} x2={priceX(median)} y1={top - 5} y2={bottom} /> : null}
    {budget != null && budget >= data.min && budget <= data.max ? <line className="sp-market-budget-line" x1={priceX(budget)} x2={priceX(budget)} y1={top} y2={bottom} /> : null}
    {x !== null ? <g className="sp-market-marker"><line x1={x} x2={x} y1={top - 5} y2={bottom} /><circle cx={x} cy={top - 5} r={4} /><title>{t("当前候选")}{" "}{money(candidate)}{candidate! < data.min ? t("，低于图示下界") : candidate! > data.max ? t("，高于图示上界") : ""}</title></g> : null}
    <text x={left + width} y={265} textAnchor="end">{t("挂牌价格区间（元）")}</text>
  </svg></div>;
}
