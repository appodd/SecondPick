import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { FullResearchReport } from "./FullResearchReport";
import type { Report, Study } from "../../api/projectClient";
afterEach(cleanup);

it("a late old-goal report with a higher id never turns the current-goal report into a newer historical claim", () => {
  const saved = { id: 42, goal_revision: 1, content: "旧目标晚完成的历史结果", candidate_ids_json: "[]", snapshot_at: "2026-10-22T00:00:00Z", created_at: "2026-10-23T00:00:00Z", limited: 1 } satisfies Report;
  render(<FullResearchReport report={saved} studies={[]} latest={{ ...saved, id: 40, goal_revision: 2 }} close={() => {}} readLatest={() => {}} />);
  expect(screen.getByText(/本报告基于目标 v1/)).toBeVisible();
  expect(screen.getByRole("button", { name: "查看当前目标报告" })).toBeVisible();
  expect(screen.queryByText(/已有新报告/)).not.toBeInTheDocument();
});

const saved = {
  id: 7, study_id: 3, content: "保存的报告原文", candidate_ids_json: "[]",
  snapshot_at: "2026-10-22T00:00:00Z", created_at: "2026-10-23T00:00:00Z", limited: 1,
} satisfies Report;

const study = {
  id: 3, kind: "initial", state: "completed", listing_ids: [21, 22, 23],
  snapshot_at: saved.snapshot_at, created_at: saved.created_at, error: null,
  result: {
    content: saved.content, candidate_ids: [],
    research: {
      criteria: [{ criterion_id: "model", description: "型号", priority: "hard", source_refs: ["task_goal"], source_message_ids: [] }],
      assessments: [
        { listing_id: 21, conclusion: "not_met", summary: "发现不同型号", judgments: [
          { criterion_id: "model", status: "NOT_MET", source_type: "seller_claim", reason: "商品标题描述的是其他型号。", evidence_refs: [] },
        ] },
        { listing_id: 22, conclusion: "insufficient_evidence", summary: "缺少证据", judgments: [
          { criterion_id: "model", status: "UNKNOWN", source_type: "missing", reason: "商品资料无型号。", evidence_refs: [] },
        ] },
        { listing_id: 23, conclusion: "conditional", summary: "值得再核实型号", judgments: [
          { criterion_id: "model", status: "UNKNOWN", source_type: "missing", reason: "请核对机器背面的型号标识。", evidence_refs: [] },
        ] },
      ],
    },
  },
} satisfies Study;

it("summarizes only the saved report assessments and retains the original text", () => {
  const unrelated = { ...study, id: 99, kind: "incremental" };
  const { rerender } = render(<FullResearchReport report={saved} studies={[unrelated, study]} latest={saved} close={() => {}} readLatest={() => {}} />);
  expect(screen.getByRole("heading", { name: "本轮逐项分析 3 件 · 推荐 0 件" })).toBeVisible();
  expect(screen.getByText("明确不符合 1 件 · 证据不足 1 件 · 有条件考虑 1 件")).toBeVisible();
  expect(screen.getByText("型号 · 1 件未满足")).toBeVisible();
  expect(screen.getByText("型号 · 2 件待核实")).toBeVisible();
  expect(screen.getByText("商品 #23 可补核 型号")).toBeVisible();
  expect(screen.getByText(saved.content)).toBeVisible();

  rerender(<FullResearchReport report={saved} studies={[unrelated]} latest={saved} close={() => {}} readLatest={() => {}} />);
  expect(screen.getByRole("heading", { name: "本轮逐项分析 3 件 · 推荐 0 件" })).toBeVisible();
});

it("does not borrow analysis from other reports when the original assessments are unavailable", () => {
  render(<FullResearchReport report={{ ...saved, study_id: 9 }} studies={[study]} latest={saved} close={() => {}} readLatest={() => {}} />);
  expect(screen.getByRole("heading", { name: "本报告未列出候选" })).toBeVisible();
  expect(screen.getByText("暂无可用于汇总的逐项判断。")).toBeVisible();
  expect(screen.queryByText(/本轮逐项分析/)).not.toBeInTheDocument();
});

it.each(["[21]", "invalid"] as const)("does not show a zero-candidate summary for candidate data %s", candidate_ids_json => {
  render(<FullResearchReport report={{ ...saved, candidate_ids_json }} studies={[study]} latest={saved} close={() => {}} readLatest={() => {}} />);
  expect(screen.queryByText(/推荐 0 件|本报告未列出候选/)).not.toBeInTheDocument();
});
