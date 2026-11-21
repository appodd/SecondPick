import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import type { BrowserJob, BrowserStatus } from "../../api/browserClient";
import { setLocale } from "../../i18n";
import { XianyuPanel } from "./SystemPanels";
import { serviceStates, type SystemState } from "./systemState";

const loginJob: BrowserJob = {
  id: 22, kind: "login", task_id: null, request_id: null, retry_of: null, query: "", max_pages: 1, actions: [], listing_ids: [],
  state: "running", stage: "waiting_login", error_code: null, error_detail: null, result: { run_ids: [], listing_count: 0 },
  verify_requested: false, stop_requested: false, created_at: "", completed_at: null,
};
const verified: BrowserStatus = { enabled: true, auth_status: "verified", max_pages: 3, active_job: null, login_job: null };
const withJob = (job: BrowserJob) => ({ ...verified, active_job: job, login_job: job });

function panel(browser: BrowserStatus, mutate: ReturnType<typeof vi.fn>, pending?: string) {
  const system = {
    browser: { data: browser, isError: false }, setup: {},
    states: serviceStates(undefined, browser, undefined),
    action: { isPending: !!pending, variables: pending, mutate },
  } as unknown as SystemState;
  return <MemoryRouter><XianyuPanel system={system} /></MemoryRouter>;
}

afterEach(() => { cleanup(); setLocale("zh-CN"); });

it("keeps a single primary login button through opening, verification, and success", () => {
  const mutate = vi.fn();
  const { rerender } = render(panel(verified, mutate));
  const main = screen.getByRole("button", { name: "重新打开登录窗口" });
  expect(screen.getByText(/账号已验证。/)).toBeVisible();
  fireEvent.click(main);
  expect(mutate).toHaveBeenCalledWith("login");

  rerender(panel(verified, mutate, "login"));
  expect(screen.getByRole("button", { name: "正在打开登录窗口…" })).toBe(main);
  expect(main).toBeDisabled();
  expect(screen.queryByText(/账号已验证。/)).toBeNull();

  rerender(panel(withJob(loginJob), mutate));
  expect(screen.getByRole("button", { name: "我已登录，验证连接" })).toBe(main);
  expect(main).toBeEnabled();
  expect(screen.queryByRole("button", { name: "刷新已保存状态" })).toBeNull();
  expect(screen.getByRole("button", { name: "取消登录任务" })).toBeEnabled();
  fireEvent.click(main);
  expect(mutate).toHaveBeenLastCalledWith("verify");

  rerender(panel(withJob({ ...loginJob, verify_requested: true }), mutate));
  expect(screen.getByRole("button", { name: "正在验证连接…" })).toBe(main);
  expect(main).toBeDisabled();
  expect(screen.queryByText(/账号已验证。/)).toBeNull();
  expect(screen.getByRole("note")).toHaveTextContent("等待验证结果");

  rerender(panel({ ...verified, login_job: { ...loginJob, state: "completed", stage: "completed" } }, mutate));
  expect(screen.getByRole("button", { name: "重新打开登录窗口" })).toBe(main);
  expect(screen.getByText(/仍需你明确恢复/)).toBeVisible();
  expect(screen.queryByText(/登录任务 #22/)).toBeNull();
  expect(mutate.mock.calls).toEqual([["login"], ["verify"]]);

  rerender(panel({ ...verified, login_job: { ...loginJob, state: "failed", stage: "failed",
    error_detail: "浏览器已关闭" } }, mutate));
  expect(screen.getByText("浏览器已关闭")).toBeVisible();
});

it("shows retry and cancel while keeping the safety latch visible in both languages", () => {
  const mutate = vi.fn();
  const active = { ...withJob({ ...loginJob, stage: "login_not_verified" }), manual_requirement: {
    required: true, reason: "verification_inconclusive", source: "monitor_engine", triggered_at: null,
  } };
  const { rerender } = render(panel(active, mutate));
  expect(screen.getByRole("button", { name: "我已登录，验证连接" })).toBeEnabled();
  expect(screen.getAllByText("疑似安全验证，待人工检查").length).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole("button", { name: "取消登录任务" }));
  expect(mutate).toHaveBeenCalledWith("cancel");
  rerender(panel(active, mutate, "cancel"));
  expect(screen.getByRole("button", { name: "正在取消登录…" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "取消登录任务" })).toBeDisabled();
  act(() => setLocale("en"));
  expect(screen.getByRole("button", { name: "Cancelling Login…" })).toBeVisible();
});
