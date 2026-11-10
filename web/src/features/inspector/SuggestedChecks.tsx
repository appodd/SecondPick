import { uiText, t, useLocale } from '../../i18n';
import { useState } from "react";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client";
import { queries } from "../../api/queries";
import type { CheckSuggestionRecord } from "../../api/types";

export function SuggestedChecks({ taskId, listingId }: { taskId: number; listingId: number }) {
  useLocale();
  const query = useInfiniteQuery(queries.checkSuggestions(taskId, listingId));
  const items = [...new Map(query.data?.pages.flatMap(p => p.items).map(item => [item.id, item]) ?? []).values()];
  return <section aria-label={t("助手提出的核实建议")}>
    <h4>{t("助手建议 · 待确认保存")}</h4>
    <p className="muted">{t("未确认的建议不会加入清单。核对问题后逐项确认；保存不会联系卖家、分析商品或表示核实通过。")}</p>
    {query.isPending && <p>{t("正在读取助手建议…")}</p>}
    {query.error && <p role="alert">{query.error.message}<button onClick={() => void query.refetch()}>{t("重试读取建议")}</button></p>}
    {query.data?.pages[0].total_count === 0 && <p className="muted">{t("暂无助手建议，可继续提问或手动记录。")}</p>}
    {items.map(item => <Suggestion key={item.id} item={item} />)}
    {query.hasNextPage && <button disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>{t("加载更早建议")}</button>}
  </section>;
}

function Suggestion({ item }: { item: CheckSuggestionRecord }) {
  useLocale();
  const client = useQueryClient();
  const [notice, setNotice] = useState("");
  const refresh = () => client.invalidateQueries({ queryKey: ["task", item.task_id, "listing", item.listing_id] });
  const save = useMutation({ mutationFn: () => api.acceptCheckSuggestion(item.task_id, item.listing_id, item.id),
    onSuccess: async result => {
      setNotice(result.reused_existing ? (result.check.effective_state === "dismissed" ? t("已有相同问题且已暂不跟进；保留原状态，未重新打开。") : t("已有相同问题，沿用原项及其状态；未重复创建。")) : t("已加入待核实清单，尚未核实。"));
      await refresh();
    }, onError: () => { void refresh(); } });
  return <section className="check-item" aria-label={t("核实建议：{0}", [item.question])}>
    <strong>{item.question}</strong>
    <p className="message-content">{t("建议理由：")}{item.reason}</p>
    {item.check_id !== null ? <p>{item.reused_existing ? t("已对应已有问题，原状态保留") : t("已加入清单，仍需核实")}</p> :
      item.stale ? <p role="status">{t("建议依据的要求或证据已变化，请继续提问后重新核对建议。")}</p> :
      <button disabled={save.isPending} onClick={() => save.mutate()}>{t("确认保存此问题")}</button>}
    {notice && <p role="status">{uiText(notice)}</p>}
    {save.error && <p role="alert">{save.error.message}</p>}
  </section>;
}
