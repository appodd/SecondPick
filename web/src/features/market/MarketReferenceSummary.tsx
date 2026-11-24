import { uiText, getLocale, t, useLocale } from '../../i18n';
import type { MarketReference } from "../../api/projectClient";
import { money } from "./PriceHistogram";

export function MarketReferenceSummary({ reference, select, compact = false, showBroadSummary = true }: {
  reference?: MarketReference; select?: (id: number) => void; compact?: boolean; showBroadSummary?: boolean;
}) {
  useLocale();
  if (!reference) return null;
  const q = reference.current_quote;
  return <div className="sp-local-market" aria-label={t("商品 {0} 挂牌参考", [reference.target_id])}>
    <p><strong>{t("当前保存挂牌：")}{q?.valid ? money(Number(q.amount)) : t("待确认")}</strong>{compact && showBroadSummary ? t(" · 宽泛参考 {0} 件，中位 {1}", [reference.broad.count, money(reference.broad.summary.median)]) : null}</p>
    {reference.unavailable_reason ? <p role="status">{t("无法建立可靠同款基线：")}{t(reference.unavailable_reason)}。</p> : null}
    {!compact ? <><p>{t("宽泛可比")}{" "}{reference.broad.count} {" "}{t("件 · 中位")}{" "}{money(reference.broad.summary.median)} · {t(reference.broad.position)}</p>
      <p>{t("当前明确维度的严格对照")}{" "}{reference.strict.count} {" "}{t("件 · 中位")}{" "}{money(reference.strict.summary.median)} · {t(reference.strict.position)}{t("（宽泛层的子集）")}</p></> : null}
    <details><summary>{t("样本条件、来源与限制")}</summary>
      <p>{t("宽泛：")}{t(reference.criteria.broad)}{t("。更严格：")}{t(reference.criteria.strict)}。</p>
      <p>{t("其他商品")}{" "}{reference.peer_total} {" "}{t("件，宽泛排除")}{" "}{reference.excluded_count} {" "}{t("件；目标自身不参与统计。")}</p>
      <p>{t("报价时点：")}{q?.observed_at ?? t("未提供")} · {q?.time_basis === "recorded_time_fallback" ? t("来源时间不可直接比较，按保存时间有限排序") : t("按保存的观察时间")}{t("。统计重算：")}{new Date(reference.as_of).toLocaleString(getLocale())}。</p>
      {q?.warnings.map((warning, index) => <p key={index}>{t(warning)}</p>)}
      <ul>{reference.limitations.map((limit, index) => <li key={index}>{t(limit)}</li>)}</ul>
      <p>{t("这是当前本地挂牌统计，不表示 AI 已用这些数据更新历史判断或建议购买。")}</p>
      {Object.entries(reference.exclusion_counts).map(([reason, count]) => <p key={reason}>{uiText(reason)}：{count} {" "}{t("件")}</p>)}
      {select ? <details><summary>{t("查看真实比较商品与排除原因")}</summary>
        <p>{t("宽泛样本：")}{reference.broad.member_ids.map(id => <button key={id} onClick={() => select(id)}>#{id}</button>)}</p>
        <p>{t("更严格样本：")}{reference.strict.member_ids.map(id => <button key={id} onClick={() => select(id)}>#{id}</button>)}</p>
        <ul>{reference.excluded.map(item => <li key={item.listing_id}><button onClick={() => select(item.listing_id)}>#{item.listing_id}</button>：{t(item.reason)}</li>)}</ul>
      </details> : null}
    </details>
  </div>;
}
