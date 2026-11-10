import { ui, useLocale } from "../../i18n";
import type { ListingEvidence } from "../../api/types";

const statusLabels: Record<ListingEvidence["detail_status"], string> = ui({
  not_captured: "尚未采集详情",
  blocked: "详情访问被阻断",
  captured: "详情已保存",
});

export function EvidenceStatus({
  status,
}: {
  status: ListingEvidence["detail_status"];
}) {
  useLocale();
  return (
    <span className={`evidence-status evidence-status--${status}`}>
      {statusLabels[status]}
    </span>
  );
}
