import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { ProductMediaGallery } from "./ProductMediaGallery";

const hash = "a".repeat(64);
const base = "/api/tasks/1/listings/1879/images";
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function setup({ cached = [2], missing = [], enabled = true, compact = false }: {
  cached?: number[]; missing?: number[]; enabled?: boolean; compact?: boolean;
} = {}) {
  const calls: { url: string; method: string; body?: { media_ids?: number[]; source_signature?: string; ticket?: string; confirmed?: boolean } }[] = [];
  const imageIds = [...cached, ...missing];
  const cachedIds = new Set(cached);
  const source = (id: number) => `https://example.test/photo-${id}.webp`;
  let selected: number[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ url, method: init?.method ?? "GET", body });
    if (url.endsWith("/prepare-preview")) {
      selected = body.media_ids;
      return Response.json({ ticket: "single-image-ticket-123456", media: selected.map(id => ({ id, source_url: source(id) })) });
    }
    if (url.endsWith("/prepare")) {
      selected.forEach(id => cachedIds.add(id));
      return Response.json({ state: "prepared" });
    }
    return Response.json({
      listing_id: 1879, state: cachedIds.size ? "local_available" : imageIds.length ? "not_prepared" : "source_missing",
      source_count: imageIds.length, local_count: cachedIds.size, preparation_enabled: enabled, source_signature: hash,
      images: imageIds.map(id => ({
        id, url: source(id), created_at: "2026-10-27",
        display_url: cachedIds.has(id) ? `${base}/${id}/content?sha256=${hash}` : null,
        state: cachedIds.has(id) ? "local_available" : "not_prepared",
      })),
    });
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}>
    <ProductMediaGallery taskId={1} listingId={1879} title="商品实图" compact={compact} />
  </QueryClientProvider>);
  return calls;
}

it("shows a cached cover without offering a redundant download", async () => {
  const calls = setup({ compact: true });
  const image = await screen.findByRole("img", { name: "商品实图" });
  expect(image).toHaveAttribute("src", expect.stringContaining("/images/2/content?sha256="));
  expect(screen.queryByRole("button", { name: /下载.*图片/ })).not.toBeInTheDocument();
  expect(calls.every(call => call.method === "GET")).toBe(true);
});

it("distinguishes missing source history from a failed image request", async () => {
  setup({ cached: [] });
  await screen.findByText(/历史采集未保存商品图片来源/);
  expect(screen.queryByText(/图片获取失败/)).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /下载.*图片/ })).not.toBeInTheDocument();
});

it("shows links without loading them as images or offering unavailable downloads", async () => {
  const calls = setup({ cached: [], missing: [2], enabled: false });
  await screen.findByText("已保存图片链接，尚无可浏览的图片。");
  expect(document.querySelector("img[src]")).toBeNull();
  expect(screen.queryByRole("button", { name: /下载.*图片/ })).not.toBeInTheDocument();
  expect(calls).toHaveLength(1);
});

it("requires confirmation before downloading only the uncached image", async () => {
  const calls = setup({ cached: [2], missing: [3] });
  fireEvent.click(await screen.findByRole("button", { name: "下载更多图片" }));
  const confirmation = await screen.findByRole("group", { name: "下载 1 张图片到本机" });
  expect(confirmation).toBeVisible();
  expect(confirmation).toHaveTextContent("https://example.test/photo-3.webp");
  expect(calls.filter(call => call.method === "POST").map(call => call.body)).toEqual([{ media_ids: [3], source_signature: hash }]);
  fireEvent.click(screen.getByRole("button", { name: "确认下载" }));
  await screen.findByText("图片已下载");
  await screen.findByText("2 张可浏览 · 2 条已存来源");
  expect(screen.queryByRole("button", { name: "下载更多图片" })).not.toBeInTheDocument();
  expect(calls.filter(call => call.url.endsWith("/prepare")).map(call => call.body))
    .toEqual([{ ticket: "single-image-ticket-123456", confirmed: true }]);
  expect(calls.some(call => /execute|research|vision/.test(call.url))).toBe(false);
});

it("limits the confirmation to three missing photos and cancels without downloading", async () => {
  const calls = setup({ cached: [], missing: [2, 3, 4, 5] });
  fireEvent.click(await screen.findByRole("button", { name: "下载商品图片" }));
  await screen.findByRole("group", { name: "下载 3 张图片到本机" });
  expect(calls.find(call => call.url.endsWith("/prepare-preview"))?.body?.media_ids).toEqual([2, 3, 4]);
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "确认下载" })).not.toBeInTheDocument());
  expect(calls.some(call => call.url.endsWith("/prepare"))).toBe(false);
});
