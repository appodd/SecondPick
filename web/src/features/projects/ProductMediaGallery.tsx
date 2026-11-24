import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, request } from "../../api/client";
import { t, useLocale } from "../../i18n";
import { ProductGallery } from "./ProductImages";

export type ProductMediaResponse = {
  listing_id: number; state?: string; source_count?: number; local_count?: number; source_signature?: string; preparation_enabled?: boolean;
  images: { id: number; url: string; created_at: string; source_url?: string; display_url?: string | null; state?: string; sha256?: string | null }[];
};
type DownloadPreview = { ticket: string; media: { id: number; source_url: string }[] };

export function ProductMediaGallery({ taskId, listingId, title, fallback = [], compact = false }: {
  taskId: number; listingId: number; title: string; fallback?: string[]; compact?: boolean;
}) {
  useLocale();
  const client = useQueryClient();
  const gallery = useQuery({
    queryKey: ["product-images", taskId, listingId],
    queryFn: () => api.getProductImages(taskId, listingId) as Promise<ProductMediaResponse>,
    retry: false,
    staleTime: 30_000,
    refetchInterval: query => ["waiting", "preparing"].includes(query.state.data?.state ?? "") ? 2000 : false,
  });
  const lock = useRef(false);
  const downloadButton = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [confirmation, setConfirmation] = useState<{ preview: DownloadPreview; signature: string }>();
  const [message, setMessage] = useState("");
  const base = `/api/tasks/${taskId}/listings/${listingId}/images`;
  const safeCache = (url: string | null | undefined): url is string => typeof url === "string" && url.startsWith(base + "/");
  const data = gallery.data;
  const images = data?.images ?? [];
  const local = images.map(image => image.display_url).filter(safeCache);
  const cachedCover = fallback.filter(safeCache);
  const missing = images.filter(image => !safeCache(image.display_url) && image.state !== "local_available").slice(0, 3);
  const canDownload = !gallery.isError && data?.preparation_enabled === true && !!data.source_signature && missing.length > 0
    && !["waiting", "preparing"].includes(data.state ?? "");
  const preview = canDownload && confirmation?.signature === data?.source_signature ? confirmation?.preview : undefined;

  async function download(confirm: boolean) {
    const signature = data?.source_signature;
    if (lock.current || !canDownload || !signature || (confirm && !preview)) return;
    lock.current = true;
    setBusy(true);
    setMessage("");
    try {
      if (confirm && preview) {
        setConfirmation(undefined);
        const result = await request<{ state: string }>(base + "/prepare", {
          method: "POST", body: JSON.stringify({ ticket: preview.ticket, confirmed: true }),
        });
        setMessage(result.state === "prepared" ? "图片已下载" : "图片下载未完成，可稍后重试。");
        await Promise.all([
          gallery.refetch(),
          client.invalidateQueries({ queryKey: ["project", taskId] }),
          client.invalidateQueries({ queryKey: ["visual-evidence", taskId] }),
          client.invalidateQueries({ queryKey: ["visual-investigations", taskId] }),
        ]);
      } else {
        const scope = await request<DownloadPreview>(base + "/prepare-preview", {
          method: "POST", body: JSON.stringify({ media_ids: missing.map(image => image.id), source_signature: signature }),
        });
        setConfirmation({ preview: scope, signature });
      }
    } catch {
      setConfirmation(undefined);
      setMessage("无法完成图片下载，请稍后重试。");
      await gallery.refetch();
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  if (!data && compact) return <>
    <ProductGallery images={cachedCover} title={title} compact state={gallery.isPending ? "preparing" : undefined} />
    {gallery.isError && <button className="sp-gallery-refresh" onClick={() => void gallery.refetch()}>{t("重试图片列表")}</button>}
  </>;
  if (gallery.isPending) return <section className="sp-gallery">
    <h3>{t("商品图片")}</h3><p role="status">{t("正在读取图片来源和本地缓存…")}</p>
  </section>;
  if (!data) return <section className="sp-gallery">
    <h3>{t("商品图片状态暂不可用")}</h3><p>{t("无法读取图片列表；这不表示历史没有图片。")}</p>
    <ProductGallery images={fallback.filter(url => url.startsWith("/api/tasks/"))} title={title} />
    <button onClick={() => void gallery.refetch()}>{t("重试图片列表")}</button>
  </section>;

  const state = data.state ?? (images.length ? "not_prepared" : "source_missing");
  return <>
    <ProductGallery key={String(gallery.dataUpdatedAt)} images={local} title={title} complete compact={compact} state={state}
      sourceCount={data.source_count ?? images.length} onRefresh={() => void gallery.refetch()} />
    {(canDownload || busy || message) && <div className="sp-gallery-download">
      {canDownload && !preview && <button ref={downloadButton} type="button" disabled={busy} onClick={() => void download(false)}>
        {t(local.length ? "下载更多图片" : "下载商品图片")}
      </button>}
      {preview && <fieldset disabled={busy}>
        <legend>{t("下载 {0} 张图片到本机", [preview.media.length])}</legend>
        <details><summary>{t("查看图片来源")}</summary>
          <ul>{preview.media.map(image => <li key={image.id}>{image.source_url}</li>)}</ul>
        </details>
        <div className="sp-actions">
          <button type="button" onClick={() => void download(true)}>{t("确认下载")}</button>
          <button type="button" autoFocus onClick={() => {
            setConfirmation(undefined);
            requestAnimationFrame(() => downloadButton.current?.focus());
          }}>{t("取消")}</button>
        </div>
      </fieldset>}
      {(busy || message) && <p role="status">{t(busy ? "正在处理图片…" : message)}</p>}
    </div>}
  </>;
}
