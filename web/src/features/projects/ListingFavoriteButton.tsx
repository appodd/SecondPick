import { useRef } from "react";
import { Bookmark } from "lucide-react";
import { projectApi } from "../../api/projectClient";
import { t, useLocale } from "../../i18n";

export function ListingFavoriteButton({ projectId, listingId, saved, busy, action, iconOnly = false }: {
  projectId: number; listingId: number; saved: boolean; busy: boolean;
  action: (fn: () => Promise<unknown>) => Promise<void>; iconOnly?: boolean;
}) {
  useLocale();
  const lock = useRef(false);
  const label = t("{0}商品 #{1}", [saved ? t("取消收藏") : t("收藏"), listingId]);
  async function toggle() {
    if (busy || lock.current) return;
    lock.current = true;
    try { await action(() => projectApi.favorite(projectId, listingId, !saved)); }
    finally { lock.current = false; }
  }
  return <button type="button" disabled={busy} aria-label={label} title={label} onClick={() => void toggle()}>
    <Bookmark size={16} fill={saved ? "currentColor" : "none"} aria-hidden="true"/>
    {!iconOnly && (saved ? t("已收藏") : t("收藏"))}
  </button>;
}
