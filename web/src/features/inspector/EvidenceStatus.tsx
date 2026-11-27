import { ui, useLocale } from "../../i18n";
import type { ListingEvidence } from "../../api/types";

type DetailDisplayStatus = ListingEvidence["detail_status"] | "monitor_detail";

const statusLabels: Record<DetailDisplayStatus, string> = ui({
  not_captured: "尚未采集详情",
  blocked: "详情访问被阻断",
  captured: "详情已保存",
  monitor_detail: "已保存接口详情",
});

export function EvidenceStatus({
  status,
}: {
  status: DetailDisplayStatus;
}) {
  useLocale();
  return (
    <span className={`evidence-status evidence-status--${status === "monitor_detail" ? "captured" : status}`}>
      {statusLabels[status]}
    </span>
  );
}
