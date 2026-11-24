import { render, screen, fireEvent, within, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectOverview } from "../../api/projectClient";
import { Overview } from "./Overview";
import { GoalContinuityProvider } from "./GoalContinuity";
import { setLocale } from "../../i18n";
const agentOpen = vi.hoisted(() => vi.fn());
beforeEach(()=>vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({items:[],enabled:true,platform_enabled:true,candidate_pool_count:0}),{status:200}))));
afterEach(() => { cleanup(); setLocale("zh-CN"); localStorage.clear(); vi.clearAllMocks(); vi.unstubAllGlobals(); });
vi.mock("./ProjectAgent", () => ({ useProjectAgent: () => ({ open: agentOpen }) }));
vi.mock("../inspector/VisualSummary", () => ({ VisualSummary: () => null }));

function fixture(): ProjectOverview {
  return { project: { id: 1, title: "选购项目", goal: "预算内选购", status: "active" }, policy: { budget: 500, hard: [], soft: [], minimum: 20, paused: 0, auto_research: 0 }, total: 3, eligible: 3, pending: 1, coverage: { evaluated: 2, summarized: 0, waiting: 1, needs_information: 0 }, phase: "incremental", report: { id: 47, study_id: 1, content: "## 综合结论\n\n建议先核实配件，再决定是否购买。", candidate_ids_json: "[12]", snapshot_at: "2026-10-27", created_at: "2026-10-27", limited: 1, evidence_current: true }, cards: [{ listing_id: 12, title: "真实商品标题", price_value: 300, price_text: "300", url: "", location: null, seller_name: null, search_condition: null, detail_status: "unknown", research_state: "evaluated", source_run_ids: [] }], favorites: [], changes: [{ id: 1, content: "报告中的配件仍待确认", created_at: "2026-10-27" }], studies: [], goal_context: { current_revision: 1, original_goal: "预算内选购", report_current: true, calibration: "current", legacy_unmerged: false, updated_at: "2026-10-27", automatic_calibration_supported: true } };
}
function mount(d = fixture()) {
  const go = vi.fn(), select = vi.fn(), action = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = (data: ProjectOverview) => <QueryClientProvider client={client}><MemoryRouter><GoalContinuityProvider data={data}><Overview data={data} go={go} select={select} openImageEvidence={vi.fn()} action={action} busy={false}/></GoalContinuityProvider></MemoryRouter></QueryClientProvider>;
  const view = render(tree(d));
  return { go, select, action, refresh: (data: ProjectOverview) => view.rerender(tree(data)) };
}
describe("overview reading and onward navigation", () => {
  it("omits non-recommended listings with missing evidence and keeps actual conflicts", () => {
    const data = fixture();
    data.cards = [12, 13, 14].map(listing_id => ({ ...data.cards[0], listing_id, title: `测试商品 ${listing_id}` }));
    const missing: NonNullable<NonNullable<ProjectOverview["studies"][number]["result"]>["research"]>["assessments"][number] = {
      listing_id: 13, conclusion: "insufficient_evidence", summary: "普通资料缺失", judgments: [],
    };
    const research = { criteria: [], assessments: [missing] };
    const study: ProjectOverview["studies"][number] = {
      id: 1, kind: "initial", state: "completed", listing_ids: [12, 13, 14], snapshot_at: "", created_at: "", error: null,
      result: { content: "测试报告", candidate_ids: [12], research },
    };
    const { refresh } = mount({ ...data, studies: [study] });
    expect(screen.queryByRole("heading", { name: "其他候选与处理" })).toBeNull();
    const conflict = { ...missing, listing_id: 14, summary: "两份资料的内存配置不同", judgments: [
      { criterion_id: "memory", status: "CONFLICT" as const, source_type: "seller_claim" as const, reason: "内存配置需要核对", evidence_refs: [] },
    ] };
    refresh({ ...data, studies: [{ ...study, result: { ...study.result!, research: { ...research, assessments: [missing, conflict] } } }] });
    const otherPicks = screen.getByRole("heading", { name: "其他候选与处理" }).closest("section")!;
    expect(within(otherPicks).getByText("#14")).toBeVisible();
    expect(within(otherPicks).getByText("证据冲突")).toBeVisible();
    expect(within(otherPicks).queryByText("#13")).toBeNull();
  });

  it("opens the rest of the report picks after the first four", () => {
    const data = fixture();
    const ids = [14, 12, 18, 23, 35, 26, 27];
    data.report!.candidate_ids_json = JSON.stringify(ids);
    data.cards = ids.map(listing_id => ({ ...data.cards[0], listing_id, title: `测试商品 ${listing_id}` }));
    data.total = ids.length;
    const { select } = mount(data);
    const picks = screen.getByRole("region", { name: "值得先看的商品" });
    for (const id of ids.slice(0, 4)) {
      expect(within(picks).getByRole("button", { name: `查看商品与证据 #${id} · 测试商品 ${id}` })).toBeVisible();
    }
    for (const id of ids.slice(4)) {
      expect(within(picks).getByRole("button", { name: `查看商品与证据 #${id} · 测试商品 ${id}` })).not.toBeVisible();
    }
    fireEvent.click(within(picks).getByText("另外 3 件报告候选"));
    const all = within(picks).getAllByRole("button", { name: /查看商品与证据/ });
    expect(all.map(item => item.getAttribute("aria-label")?.match(/#(\d+)/)?.[1])).toEqual(ids.map(String));
    expect(all[4]).toBeVisible();
    fireEvent.click(all[4]);
    expect(select).toHaveBeenCalledWith(35);
  });
  it('keeps page introductions separate from one concrete next action',async()=>{const d=fixture();d.report=null;d.total=0;d.cards=[];d.eligible=0;const {go,action}=mount(d);await screen.findByRole('heading',{name:'目标已保存，下一步设置监控'});expect(screen.queryByRole('list',{name:'选购研究流程'})).toBeNull();fireEvent.click(screen.getByRole('button',{name:'新建监控'}));expect(go).toHaveBeenCalledWith('monitors');expect(action).not.toHaveBeenCalled();expect(document.querySelector('.sp-project-guide .sp-guide-next')).toBeNull()});
  it("keeps collection progress uncertain when monitor status is unavailable", async () => {
    vi.mocked(fetch).mockRejectedValue(new Error("offline"));
    const data = fixture();
    Object.assign(data, { report: null, total: 0, cards: [], eligible: 0 });
    mount(data);
    expect(await screen.findByRole("heading", { name: "确认商品收集进度" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "新建监控" })).toBeNull();
    expect(screen.queryByText("正在积累可比较的样本")).toBeNull();
  });
  it("routes an unclear goal to the existing goal editor rather than offering research", () => { const d=fixture();d.project.goal='';d.report=null;d.total=0;d.cards=[];mount(d);expect(screen.getByRole('heading',{name:'先确认你的选购目标'})).toBeVisible();expect(screen.getByRole('link',{name:'核对选购目标'})).toHaveAttribute('href',expect.stringContaining('editGoal=1'));expect(screen.queryByRole('button',{name:'和 Agent 梳理采集计划'})).toBeNull(); });
  it("shows the saved conclusion and leaves operational and photo-investigation panels to their dedicated pages", () => {
    mount();
    expect(screen.getByText("建议先核实配件，再决定是否购买。")).toBeVisible();
    expect(screen.queryByText("运行详情", { exact: true })).toBeNull();
    expect(screen.queryByText("图片证据与视觉调查", { exact: true })).toBeNull();
  });
  it("opens the existing product evidence with the correct ID", () => { const { select } = mount(); fireEvent.click(screen.getByRole("button", { name: /查看商品与证据/ })); expect(select).toHaveBeenCalledWith(12); });
  it("opens a scoped Agent draft without executing a study", () => { const { action } = mount(); fireEvent.click(screen.getByRole("button", { name: /带着结论继续问/ })); expect(agentOpen).toHaveBeenCalled(); expect(action).not.toHaveBeenCalled(); });
  it("gives an empty project a planning draft rather than a research request with no products", () => { const d=fixture();d.report=null;d.total=0;d.cards=[];const {action}=mount(d);fireEvent.click(screen.getByRole("button",{name:"和 Agent 梳理采集计划"}));expect(agentOpen).toHaveBeenCalledWith(expect.objectContaining({role:"planning",ids:[]}));expect(action).not.toHaveBeenCalled(); });
  it("offers the stage-specific next action and the market without mutation", () => {
    const { go, action } = mount();
    fireEvent.click(screen.getByRole("button", { name: "比较候选商品" }));
    expect(go).toHaveBeenCalledWith("shortlist");
    expect(screen.getByRole("link", { name: "查看挂牌行情" })).toBeVisible();
    expect(action).not.toHaveBeenCalled();
  });
  it("shows stale reports as historical with a visible warning", () => { const d = fixture(); d.report!.evidence_current = false; mount(d); expect(screen.getByText("商品证据已有更新，本结论仍基于原快照。")).toBeVisible(); expect(screen.getByRole("heading", { name: "报告提及的候选" })).toBeVisible(); });
  it("does not turn favorites into AI recommendations before the first report", () => { const d = fixture(); d.report = null; d.favorites = [12]; mount(d); expect(screen.getByRole("heading", { name: "还没有研究候选" })).toBeVisible(); expect(screen.queryByRole("button", { name: /真实商品标题/ })).toBeNull(); });
  it("uses refreshed changes and acknowledges only the displayed IDs", async () => {
    const d = fixture();
    const { action, refresh } = mount(d);
    expect(screen.getByText("报告中的配件仍待确认")).toBeVisible();
    refresh({ ...d, changes: [{ ...d.changes[0], id: 8, kind: "candidate_entered" }] });
    expect(screen.getAllByRole("link", { name: "调整目标 →" })).toHaveLength(1);
    expect(screen.queryByText("报告中的配件仍待确认")).toBeNull();
    expect(screen.getByText("加入报告候选")).toBeVisible();
    expect(action).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "标为已读" }));
    await action.mock.calls[0][0]();
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining("/read"),
      expect.objectContaining({ body: JSON.stringify({ report_id: 47, finding_ids: [8] }) }));
    refresh({ ...d, changes: [] });
    expect(screen.getByRole("heading", { name: "暂无新变化" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "标为已读" })).toBeNull();
    expect(screen.getByRole("button", { name: "查看全部变化记录" })).toBeVisible();
  });
  it("opens history in English and loads an earlier page without marking it seen", async () => {
    setLocale("en");
    vi.mocked(fetch).mockImplementation(async input => {
      const older = String(input).includes("before_id=5");
      return new Response(JSON.stringify({
        items: [{ id: older ? 2 : 5, kind: older ? "candidate_exited" : "candidate_reordered", report_id: 47, listing_ids_json: "[12]", created_at: "2026-10-27", read: older }],
        next_before_id: older ? null : 5,
      }));
    });
    const { action } = mount();
    fireEvent.click(screen.getByRole("button", { name: "View All Updates" }));
    expect(await screen.findByText("Report Shortlist Order Changed")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Load Earlier Updates" }));
    expect(await screen.findByText("Removed from the Report Shortlist. Saved listings are kept.")).toBeVisible();
    expect(screen.getAllByRole("button", { name: "Mark This Update as Seen" })).toHaveLength(1);
    expect(action).not.toHaveBeenCalled();
  });
  it("keeps report detail behind its explicit viewer", () => { mount(); fireEvent.click(screen.getByRole("button", { name: /阅读完整报告/ })); expect(within(screen.getByRole("dialog")).getByText(/建议先核实配件/)).toBeVisible(); });
});
