import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { WindowResearchSummary } from "./WindowResearchSummary";

afterEach(cleanup);

it("distinguishes import settlement from research and shows final coverage", () => {
  const { rerender } = render(<WindowResearchSummary summary={{ state: "settling" }} />);
  expect(screen.getByRole("heading", { name: "窗口已到期 · 正在结算采集数据" })).toBeVisible();
  rerender(<WindowResearchSummary summary={{ state: "summarizing", total: 24, reviewed: 20, reused: 20, excluded: 1 }} />);
  expect(screen.getByRole("heading", { name: "采集已结束 · 正在总结" })).toBeVisible();
  expect(screen.queryByText("窗口总结已完成")).toBeNull();
  rerender(<WindowResearchSummary summary={{ state: "completed", total: 24, reviewed: 23, reused: 20, excluded: 1, content: "## 候选\n\n优先核实电池。" }} />);
  expect(screen.getByRole("heading", { name: "窗口总结已完成" })).toBeVisible();
  expect(screen.getByText("收录 24 件 · 已研究 23 件（复用 20 件）· 规则排除 1 件")).toBeVisible();
  expect(screen.getByText("优先核实电池。")).toBeVisible();
});
