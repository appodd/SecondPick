import { expect, test, type Page } from "@playwright/test";
import type { ProjectFinding } from "../src/api/projectClient";

// These controlled results exist only in the isolated temporary fixture service.
async function overviewFixture(page: Page, options: {
  noReport?: boolean; running?: boolean; paused?: boolean; narrative?: boolean; changes?: ProjectFinding[];
} = {}) {
  let version = 1;
  const monitorState = options.paused ? "paused" : "waiting";
  await page.route("**/api/tasks/10/monitors", route => route.fulfill({ json: {
    enabled: true, platform_enabled: true, candidate_pool_count: 35,
    items: [{ id: 101, task_id: 10, state: monitorState, desired_state: null, error_code: null, result: {}, next_run_at: null, updated_at: "2026-10-22T02:00:00Z" }],
  } }));
  await page.route("**/api/projects/10/overview", async route => {
    const response = await route.fetch({ maxRetries: 2 }); const data = await response.json(); delete data.goal_context; const id = data.cards[0].listing_id;
    const content = options.narrative ? "一段没有明确综合结论的长报告。\n\n保留原文供查看。" : `## 综合结论\n\n建议先核实机器状态，再确定交易对象。\n\n## 完整原文\n\n${"本段是完整报告原文，包含保存证据及其局限。".repeat(120)}\n\n报告版本 ${version} 的结尾。`;
    data.policy = { ...data.policy, auto_research: 1, paused: 0, completed: 0 };
    data.project.status = "active"; data.phase = options.noReport ? "collecting_baseline" : "incremental";
    data.total = 35; data.eligible = 8;
    data.coverage = { rule_excluded: 10, waiting: 5, needs_information: 2, under_ai: 0, evaluated: 7, summarized: 11, blocked: 0 };
    data.changes = options.changes ?? [{ id: 1, content: "已保存的候选变化", created_at: "2026-10-22T02:10:00Z" }];
    data.report = options.noReport ? null : { id: version, study_id: 40, content, candidate_ids_json: JSON.stringify([id]), snapshot_at: "2026-10-22T01:00:00Z", created_at: "2026-10-22T02:00:00Z", limited: 1 };
    data.studies = options.noReport ? [] : [{ id: 40, kind: "initial", state: "completed", listing_ids: [id], snapshot_at: "2026-10-22T01:00:00Z", finished_at: "2026-10-22T02:00:00Z", created_at: "2026-10-22T01:00:00Z", error: null,
      result: { content, candidate_ids: [id], research: options.narrative ? null : { criteria: [{ criterion_id: "repair", description: "维修情况", priority: "hard", source_refs: ["task_goal"], source_message_ids: [] }],
        assessments: [{ listing_id: id, conclusion: "conditional", summary: "配置描述值得继续核对，尚不能直接下单。", judgments: [{ criterion_id: "repair", status: "UNKNOWN", source_type: "missing", reason: "维修记录与实物情况仍待核实", evidence_refs: [] }] }] } } }];
    if (options.running) { data.studies.unshift({ id: 41, kind: "incremental", state: "running", listing_ids: [id], snapshot_at: "2026-10-22T03:00:00Z", created_at: "2026-10-22T03:00:00Z", result: null, error: null }); data.coverage.under_ai = 1; }
    await route.fulfill({ json: data });
  });
  return { update: () => { version++; } };
}

test("overview coverage links back from research without repeating dedicated panels", async ({ page }) => {
  await overviewFixture(page);
  await page.goto("/projects/10?view=overview");
  await page.getByText("这份结论的依据与适用范围", { exact: true }).click();
  await page.getByRole("button", { name: "查看覆盖与历史报告 →", exact: true }).click();
  await page.getByRole("link", { name: "返回研究概览", exact: true }).click();
  await expect(page.getByRole("heading", { name: "你的选购判断", exact: true })).toBeVisible();
  await expect(page.getByText("运行详情", { exact: true })).toHaveCount(0);
  await expect(page.getByText("图片证据与视觉调查", { exact: true })).toHaveCount(0);
});

test("overview quotes real conclusions and per-item findings while the full report has a separate reader", async ({ page }, info) => {
  const writes: string[] = []; page.on("request", request => { if (request.url().includes("/api/") && request.method() !== "GET") writes.push(request.url()); });
  await overviewFixture(page); await page.goto("/projects/10");
  const current = page.locator(".sp-current-report");
  await expect(current.getByText("建议先核实机器状态，再确定交易对象。", { exact: true })).toBeVisible();
  await expect(page.getByText("配置描述值得继续核对，尚不能直接下单。", { exact: true })).toBeVisible();
  await expect(current.locator(".sp-decision-risk")).toHaveText("待核实 维修情况");
  await expect(page.locator(".sp-project-goal-compact details")).not.toHaveAttribute("open");
  await expect(page.locator(".sp-overview-priority .sp-overview-changes")).toBeVisible();
  await page.locator(".sp-overview-concerns summary").click();
  await expect(page.locator(".sp-overview-concerns").getByText("维修记录与实物情况仍待核实", { exact: true })).toBeVisible();
  await expect(current.getByText(/报告版本 1 的结尾/)).toHaveCount(0);
  expect(await current.evaluate(node => getComputedStyle(node).overflowY)).not.toMatch(/auto|scroll/);
  await current.getByRole("button", { name: "阅读完整报告" }).click();
  const reader = page.getByRole("dialog", { name: "完整研究报告" });
  await expect(reader.getByText("报告版本 1 的结尾。", { exact: true })).toBeVisible();
  expect(await reader.locator(".sp-report-content").first().evaluate(node => getComputedStyle(node).overflowY)).toBe("visible");
  await page.keyboard.press("Escape"); await expect(reader).toHaveCount(0);
  await page.locator(".sp-overview-product").first().click();
  const listing = page.getByRole("dialog", { name: "商品详情", exact: true });
  await expect(listing.locator(".sp-listing-hero")).toBeVisible();
  await expect(listing.getByRole("heading", { name: "条件匹配", exact: true })).toBeVisible();
  await expect(listing.locator(".sp-listing-more")).not.toHaveAttribute("open");
  await expect(listing.locator(".sp-listing-visual")).not.toHaveAttribute("open");
  await listing.locator(".sp-listing-visual > summary").click();
  await expect(listing.locator(".sp-listing-visual")).toHaveAttribute("open");
  await expect(listing.locator(".sp-listing-more")).not.toHaveAttribute("open");
  await page.keyboard.press("Escape");
  await expect(listing).toBeHidden();
  expect(writes).toEqual([]); expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await page.screenshot({ path: info.outputPath("overview-compact.png"), fullPage: true });
});

test("no-report overview can show active research without duplicate runtime controls", async ({ page }) => {
  await overviewFixture(page, { noReport: true, running: true, paused: true });
  await page.goto("/projects/10");
  await expect(page.getByRole("heading",{name:"正在进行首轮研究",exact:true})).toBeVisible();
  await expect(page.getByRole("button", { name: "阅读完整报告" })).toHaveCount(0);
  await expect(page.locator(".sp-overview-product")).toHaveCount(0);
  await expect(page.getByText("运行详情", { exact: true })).toHaveCount(0);
});

test("important changes open the relevant evidence and stay in history after marking as read", async ({ page }) => {
  const initial = { id: 9, report_id: 1, kind: "initial_report", content: "", created_at: "2026-10-22T02:10:00Z" };
  const candidate = { ...initial, id: 10, kind: "candidate_risk_changed" };
  const changes: ProjectFinding[] = [candidate, initial];
  await overviewFixture(page, { changes });
  const overview = await (await page.request.get("/api/projects/10/overview")).json();
  const listingId = overview.cards[0].listing_id;
  changes[0] = { ...candidate, listing_ids_json: JSON.stringify([listingId]) };
  const seen = [...changes].map(change => ({ ...change, read: 1 }));
  await page.route("**/api/projects/10/read", async route => {
    expect(route.request().postDataJSON()).toEqual({ report_id: 1, finding_ids: [10, 9] });
    changes.length = 0;
    await route.fulfill({ json: { report_id: 1 } });
  });
  await page.route("**/api/projects/10/findings", route => route.fulfill({ json: { items: seen, next_before_id: null } }));
  await page.goto("/projects/10?view=overview");
  const updates = page.locator(".sp-overview-changes");
  const header = updates.locator(".sp-finding-header");
  await expect(header.getByRole("heading", { name: "重要变化" })).toBeVisible();
  await updates.getByRole("button", { name: `查看商品 #${listingId}`, exact: true }).click();
  await expect(page.getByRole("dialog", { name: "商品详情", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await updates.getByRole("button", { name: "查看报告 →", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "完整研究报告" })).toBeVisible();
  await page.keyboard.press("Escape");
  await header.getByRole("button", { name: "标为已读" }).click();
  await expect(header.getByRole("heading", { name: "暂无新变化" })).toBeVisible();
  await expect(header.getByRole("button", { name: "标为已读" })).toHaveCount(0);
  await header.getByRole("button", { name: "查看全部变化记录" }).click();
  await expect(updates.getByText("候选的条件判断有变化", { exact: true })).toBeVisible();
  await expect(updates.getByRole("button", { name: "将此条标为已查看" })).toHaveCount(0);
});

test("the compact goal edit link stays aligned with the summary when expanded", async ({ page }) => {
  await page.setViewportSize({ width: 1276, height: 1251 });
  await overviewFixture(page);
  await page.goto("/projects/10?view=overview");
  const goal = page.locator(".sp-project-goal-compact");
  const summary = goal.locator("summary");
  const edit = goal.getByRole("link", { name: "调整目标 →", exact: true });
  await expect(edit).toBeVisible();

  const summaryBox = (await summary.boundingBox())!;
  const editBox = (await edit.boundingBox())!;
  expect(editBox.x).toBeGreaterThanOrEqual(summaryBox.x + summaryBox.width);
  expect(Math.abs(editBox.y + editBox.height / 2 - summaryBox.y - summaryBox.height / 2)).toBeLessThan(1);

  await summary.click();
  await expect(goal.locator("details")).toHaveAttribute("open");
  await expect(goal.locator(".sp-project-goal-text")).toBeVisible();
  expect(Math.abs((await edit.boundingBox())!.y - editBox.y)).toBeLessThan(1);
  await edit.click();
  await expect(page.getByRole("dialog", { name: "调整选购条件", exact: true })).toBeVisible();
});

for (const width of [1276, 974]) {
  test(`overview follow-up entries stack and align at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1091 });
    await overviewFixture(page);
    await page.goto("/projects/10?view=overview");
    const rows = page.locator(".sp-overview-followup > details > summary");
    await expect(rows).toHaveText(["这份结论的依据与适用范围", "购买前核对"]);
    const [scope, checks] = await rows.evaluateAll(elements =>
      elements.map(element => element.getBoundingClientRect().toJSON()));
    expect(checks.x).toBe(scope.x);
    expect(checks.y).toBeGreaterThanOrEqual(scope.bottom);
  });
}

test("photo investigation lives with the product and loads only when requested", async ({ page }) => {
  await overviewFixture(page);
  let requests = 0;
  page.on("request", request => { if (/\/visual-investigations\?listing=/.test(request.url())) requests++; });
  await page.goto("/projects/10?view=research");
  await expect(page.getByRole("button", { name: "图片调查", exact: true })).toHaveCount(0);
  await page.goto("/projects/10?view=products");
  await page.locator("button.sp-product-cell").first().click();
  const drawer = page.getByRole("dialog", { name: "商品详情", exact: true });
  await drawer.locator(".sp-listing-visual > summary").click();
  expect(requests).toBe(0);
  await drawer.getByRole("button", { name: "查看 Agent 视觉调查计划" }).click();
  await expect(page.getByRole("heading", { name: "Agent 选择性视觉调查" })).toBeVisible();
  expect(requests).toBe(1);
});

test("missing narrative summary is explicit and unrelated short answers never become report conclusions", async ({ page }) => {
  await overviewFixture(page, { narrative: true }); await page.goto("/projects/10");
  await expect(page.getByText("报告开篇原文",{exact:true})).toHaveCount(0);
  await expect(page.locator(".sp-overview-conclusion")).toHaveText("一段没有明确综合结论的长报告。");
  await expect(page.getByText(/尚无可归属的逐项推荐理由/)).toBeVisible();
  await page.locator(".sp-overview-candidate summary").first().click();
  await expect(page.getByText("本批没有有效逐项判断。",{exact:true})).toBeVisible();
});

test("report polling keeps an open version and its scroll position stable", async ({ page }) => {
  const scenario = await overviewFixture(page); await page.goto("/projects/10");
  await page.getByRole("button", { name: "阅读完整报告" }).click();
  const reader = page.getByRole("dialog", { name: "完整研究报告" });
  await reader.locator(".responsive-drawer__content").evaluate(node => { node.scrollTop = 180; });
  const top = await reader.locator(".responsive-drawer__content").evaluate(node => node.scrollTop);
  scenario.update();
  await expect(reader.getByText(/已有新报告，当前阅读位置和原文保持不变/)).toBeVisible({ timeout: 8000 });
  await expect(reader.getByRole("heading", { name: "研究报告 #1", exact: true })).toBeVisible();
  expect(await reader.locator(".responsive-drawer__content").evaluate(node => node.scrollTop)).toBe(top);
  await reader.getByRole("button", { name: "阅读最新报告" }).click();
  await expect(reader.getByRole("heading", { name: "研究报告 #2", exact: true })).toBeVisible();
});
