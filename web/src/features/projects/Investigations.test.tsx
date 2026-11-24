import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { investigationApi, type Investigations as Data } from "../../api/investigationClient";
import { Investigations } from "./Investigations";
vi.mock("../../api/investigationClient", () => ({ investigationApi: { list: vi.fn(), suggestions: vi.fn(), collectDetail: vi.fn(), cancel: vi.fn() } }));
afterEach(cleanup);
let state: Data;
beforeEach(() => {
  vi.resetAllMocks();
  state = { items: [], skipped: [], automatic_research_held: false, max_listings: 3 };
  vi.mocked(investigationApi.list).mockImplementation(async () => state);
  vi.mocked(investigationApi.suggestions).mockResolvedValue({items: []});
});
function show(listing?: number) { render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Investigations id={3} listing={listing} /></QueryClientProvider>); }
function proposed(): Data { return { ...state, items: [{ id: 1, listing_id: 1879, goal_revision: 1, evidence_key: "a".repeat(64), kind: "detail", state: "pending", outdated: false, job_id: null, job_state: null, stage: null, error_code: null,
  plan: { title: "隔离手柄", objective: "补充公开详情", reason: "历史提名且缺少描述", evidence_gaps: ["完整描述"], expected_information: ["完整描述"], capability: "BrowserJob 详情", manual_questions: ["能否提供漂移测试视频？"], seller_public_questions: [], source_study_ids: [49] }, outcome: {} }] }; }
it("shows suggestions immediately and starts only after the single listing is confirmed", async () => {
  const scoped = proposed().items[0];
  vi.mocked(investigationApi.suggestions).mockImplementation(async () => ({items: state.items.length ? [] : [scoped]}));
  vi.mocked(investigationApi.collectDetail).mockImplementation(async () => {
    state = proposed();
    state.items[0] = {...state.items[0], state:"queued", job_state:"queued", job_id:91};
    return state;
  });
  show(1879);
  expect(await screen.findByText("能否提供漂移测试视频？")).toBeVisible();
  expect(investigationApi.suggestions).toHaveBeenCalledWith(3, 1879);
  expect(investigationApi.collectDetail).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "补充商品详情" }));
  expect(screen.getByText(/访问商品 #1879 的闲鱼详情一次/)).toBeVisible();
  expect(investigationApi.collectDetail).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: /^取消$/ }));
  expect(investigationApi.collectDetail).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "补充商品详情" }));
  await userEvent.click(screen.getByRole("button", { name: "确认访问一次" }));
  expect(investigationApi.collectDetail).toHaveBeenCalledExactlyOnceWith(3, {
    listing_id:1879, goal_revision:1, evidence_key:"a".repeat(64),
  });
  expect(await screen.findByText("执行已受理，尚未开始")).toBeVisible();
});
it("retains the existing pending record after a busy failure", async () => {
  state = proposed();
  vi.mocked(investigationApi.collectDetail).mockRejectedValue(new Error("浏览器繁忙，本次未创建任务"));
  show();
  await userEvent.click(await screen.findByRole("button", { name: "补充商品详情" }));
  await userEvent.click(screen.getByRole("button", { name: "确认访问一次" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("本次未创建任务");
  expect(screen.getByText("等待确认")).toBeVisible();
});
it("shows missing details without per-listing confirmation when the project is authorized", async () => {
  state = { ...proposed(), automatic_detail: { enabled:true, active:true, revision:1, goal_revision:1, daily_limit:2 } };
  show();
  expect(await screen.findByText("待补充详情")).toBeVisible();
  expect(screen.getByText("已授权 Agent 在文字研究后自动补充商品详情。")).toBeVisible();
  expect(screen.queryByRole("button", { name: "补充商品详情" })).toBeNull();
  expect(investigationApi.collectDetail).not.toHaveBeenCalled();
});
it("manual questions and stale goals never expose executable authorization", async () => {
  state = proposed(); state.items[0] = { ...state.items[0], kind: "manual", state: "manual", outdated: true }; show();
  expect(await screen.findByText("需要询问卖家或人工核实")).toBeVisible();
  expect(screen.queryByRole("button", { name: "补充商品详情" })).toBeNull(); expect(screen.getByText(/目标已变化/)).toBeVisible();
});
