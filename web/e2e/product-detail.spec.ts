import { expect, test } from "@playwright/test";
import { syntheticMarket } from "./synthetic-market";

test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } });

test("listing drawer shows saved decision data, shares favorites and keeps research secondary", async ({ page }, info) => {
  const data = await syntheticMarket(page, "MacBook Pro");
  data.policy.budget = 105;
  data.policy.hard = ["MacBook Pro", "须无拆修"];
  data.policy.soft = ["成色好"];
  data.favorites = [];
  data.cards[1].title += " with original packaging and accessories for the extended desktop layout sample";
  const reference = data.market.references["101"];
  reference.broad = { ...reference.broad, count: 6, summary: {
    count: 6, min: 95, max: 125, median: 115, q1: 105, q3: 120,
  } };
  const baseEvidence = await (await page.request.get("/api/listings/1/evidence?task_id=1")).json();
  await page.route("**/api/listings/101/evidence?*", route => route.fulfill({ json: { ...baseEvidence, ...data.cards[0],
    current_quote: reference.current_quote, seller_name: "Demo seller", location: "湖北",
    external_source: { type: "external_monitor", seller_profile: { 卖家ID: "12345" } } } }));
  await page.route("**/api/listings/102/evidence?*", route => route.fulfill({ json: { ...baseEvidence, ...data.cards[1],
    current_quote: null, seller_name: "Demo seller",
    external_source: { type: "external_monitor", seller_profile: { 卖家ID: "12345&other=1" } } } }));
  const imagePath = "/api/tasks/10/listings/101/images/1/content";
  await page.route("**/api/tasks/10/listings/101/images", route => route.fulfill({ json: {
    listing_id: 101, state: "local_cached", source_count: 1, images: [{
      id: 1, url: "/test-media/demo.svg", display_url: imagePath + "?sha256=" + "a".repeat(64),
      created_at: "2026-10-22", state: "local_available",
    }],
  } }));
  await page.route(`**${imagePath}?*`, route => route.fulfill({ contentType: "image/svg+xml", body:
    '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="130" viewBox="0 0 160 130"><rect width="160" height="130" fill="#e0ebfe"/><rect x="25" y="27" width="110" height="75" rx="5" fill="#263955"/><rect x="32" y="34" width="96" height="62" rx="3" fill="#7ea9fc"/><path d="M24 104h112l13 7H11z" fill="#657b9b"/></svg>' }));
  await page.route(/\/api\/tasks\/10\/listings\/101\/checks(?:\?|$)/, route => route.fulfill({ json: {
    items: [{ id: 1, question: "须无拆修？", effective_state: "pending" },
      { id: 2, question: "电池循环次数是多少？", effective_state: "pending" },
      { id: 3, question: "旧问题", effective_state: "dismissed" }].map(check => ({
        ...check, state: check.effective_state, task_id: 10, listing_id: 101, created_at: "2026-11-03",
        revision_id: 1, statement_id: null, statement_revision_id: null, statement_kind: null,
        statement_text: null, note: null, changed_at: null, evidence_current: false, needs_recheck: false,
      })),
    total_count: 3, counts: { pending: 2, evidence_linked: 0, dismissed: 1 },
    has_more: false, next_before_id: null, available_statements: [], statement_count: 0, statements_truncated: false,
  } }));
  const writes: string[] = [];
  await page.route("**/api/projects/10/favorites/101", route => {
    writes.push(route.request().method());
    data.favorites = route.request().method() === "DELETE" ? [] : [101];
    return route.fulfill({ json: { saved: !!data.favorites.length } });
  });
  await page.route("**/api/projects/10/listings/*/visual-evidence", route => route.fulfill({ json: {
    task_id: 10, listing_id: 101, state: "idle", images: [], observations: [], execution_enabled: false, approval_allowed: false,
  } }));
  const mutations: string[] = [];
  page.on("request", request => { if (request.method() !== "GET" && !request.url().includes("/favorites/101")) mutations.push(request.url()); });

  await page.goto("/projects/10?view=products&sort=price");
  const first = page.locator("tbody tr").filter({ hasText: "商品 #101" });
  await expect(first.locator(".sp-product-insight").first()).toContainText("待核实");
  await first.getByRole("button", { name: /查看商品.*详情/ }).click();
  const drawer = page.getByRole("dialog", { name: "商品详情", exact: true });
  const cover = drawer.getByRole("button", { name: "放大商品首图" }).locator("img");
  await expect.poll(() => cover.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  const range = drawer.getByRole("region", { name: "挂牌价格参考" });
  await expect(range).toContainText("宽泛参考 · 6 件");
  await expect(range).toContainText("中位 ¥115");
  await expect(range).toContainText("当前 ¥100.5");
  await expect(drawer.locator(".sp-listing-price")).toHaveText("¥100.5");
  await expect(range.locator(".sp-listing-range-current")).toBeVisible();
  const matches = drawer.getByRole("region", { name: "条件匹配", exact: true });
  await expect(matches.getByRole("listitem").filter({ hasText: "挂牌价不超过" })).toContainText("初步符合");
  await expect(matches.getByRole("listitem").filter({ hasText: "须无拆修" })).toContainText("待核实");
  await expect(drawer.getByRole("link", { name: "打开闲鱼商品页面" })).toHaveAttribute("href", data.cards[0].url);
  await expect(drawer.getByRole("link", { name: "Demo seller" })).toHaveAttribute("href", "https://www.goofish.com/personal?userId=12345");
  await expect(drawer.getByRole("link", { name: "Demo seller" })).toHaveAttribute("target", "_blank");
  const meta = drawer.locator(".sp-listing-meta");
  await expect(meta).toHaveText("商品 #101 · 卖家：Demo seller · 湖北");
  await expect(drawer.locator(".sp-listing-tags")).not.toContainText("湖北");
  await expect(drawer.getByRole("region", { name: "待核实事项" })).toHaveText(/电池循环次数是多少？/);
  await expect(drawer.getByRole("region", { name: "待核实事项" })).not.toContainText("须无拆修");
  await expect(drawer.getByRole("button", { name: "准备询问卖家" })).toHaveCount(0);
  const visual = drawer.locator(".sp-listing-visual");
  const visualSummary = visual.locator("summary");
  await expect(visualSummary.getByText("查看图片分析", { exact: true })).toBeVisible();
  await expect(visualSummary.getByText("视觉执行已关闭", { exact: true })).toBeVisible();
  await expect(visual).not.toHaveAttribute("open");
  await visualSummary.press("Enter");
  await expect(visual.getByRole("heading", { name: "图片观察与审批" })).toBeVisible();
  await visualSummary.press("Enter");
  await expect(visual).not.toHaveAttribute("open");
  await expect(drawer.getByRole("heading", { name: "AI 选购判断" })).toBeHidden();
  await page.screenshot({ path: info.outputPath("listing-decision-zh.png") });

  await drawer.getByRole("button", { name: /收藏商品 #101/ }).click();
  await expect(drawer.getByRole("button", { name: /取消收藏商品 #101/ })).toBeVisible();
  await drawer.getByRole("button", { name: "下一件商品" }).click();
  await expect(drawer.getByRole("heading", { name: data.cards[1].title })).toBeVisible();
  await expect(drawer.getByRole("link", { name: "Demo seller" })).toHaveCount(0);
  await expect(meta).toHaveText("商品 #102 · 卖家：Demo seller");
  await expect(drawer.getByRole("region", { name: "条件匹配", exact: true }).getByRole("listitem").filter({ hasText: "挂牌价不超过" })).toContainText("明确不符合");
  await drawer.getByRole("button", { name: "上一件商品" }).click();
  await expect(drawer.getByRole("button", { name: /取消收藏商品 #101/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(first.getByRole("button", { name: /取消收藏商品 #101/ })).toBeVisible();
  expect(writes).toEqual(["PUT"]);
  expect(mutations).toEqual([]);

  await page.locator(".sp-language select").selectOption("en");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator("tbody .sp-product-cell").filter({ hasText: data.cards[0].title }).click();
  const english = page.getByRole("dialog", { name: "Listing Details", exact: true });
  await expect(english.getByRole("link", { name: "Open Listing on Xianyu" })).toBeVisible();
  await expect(english.getByRole("region", { name: "Asking Price Reference" })).toContainText("Broad sample · 6 listings");
  const englishVisual = english.locator(".sp-listing-visual > summary");
  await expect(englishVisual.getByText("View Image Analysis", { exact: true })).toBeVisible();
  await expect(englishVisual.getByText("Image analysis is disabled", { exact: true })).toBeVisible();
  expect(await englishVisual.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  expect(await english.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: info.outputPath("listing-decision-en-narrow.png") });
  await english.getByRole("button", { name: "Next listing" }).click();
  await expect(english.getByRole("heading", { name: data.cards[1].title })).toBeVisible();
  await expect(english.getByRole("region", { name: "Asking Price Reference" })).toContainText("Too few asking prices to show a reference range.");
  expect(await english.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
});

// All response overrides below belong to the isolated offline fixture service.
test("drawer surfaces saved seller information and hides missing fields and technical records", async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 1100 });
  const writes: string[] = [];
  page.on("request", request => { if (request.url().includes("/api/") && request.method() !== "GET") writes.push(request.url()); });
  await page.route("**/api/projects/10/listings/*/seller", route => route.fulfill({ json: { seller_id: "12345", profile: {
    卖家芝麻信用: "none", 卖家注册时长: "来闲鱼9年1个月", 作为卖家的好评率: "100.00%", "卖家在售/已售商品数": "23",
  }, result: null, fresh: false, observed_at: "2026-10-22T00:00:00Z", researched_at: null } }));
  await page.route("**/api/listings/*/evidence?*", async route => {
    const response = await route.fetch(); const data = await response.json();
    data.detail_status = "captured";
    data.detail = { snapshot_id: 18, run_id: 1, description: "卖家自述：自用闲置，键盘有使用痕迹。", attributes: { 内存: "16GB", 硬盘: "512GB", 空值: "null" }, attributes_source: "seller_entered_attribute", evidence_source: "seller_entered_attribute", independently_verified: false };
    Object.keys(data.seller_fields.field_sources).forEach(key => { data.seller_fields[key] = null; data.seller_fields.field_sources[key] = "none"; });
    data.seller_fields.data_source = "none";
    await route.fulfill({ json: data });
  });
  await page.goto("/projects/10?view=products"); await page.locator(".sp-product-cell").first().click();
  // Exercise a scrollbar that takes up layout space even on overlay-scrollbar hosts.
  await page.addStyleTag({ content: ".sp-listing-drawer .responsive-drawer__content::-webkit-scrollbar { width: 16px; }" });
  const drawer = page.getByRole("dialog", { name: "商品详情", exact: true });
  await expect(drawer.getByRole("heading", { name: "AI 选购判断", exact: true })).toBeHidden();
  const content = drawer.locator(".responsive-drawer__content");
  const drawerSize = () => content.evaluate(node => ({
    drawerWidth: node.parentElement!.getBoundingClientRect().width,
    contentWidth: node.clientWidth,
  }));
  const hasVerticalOverflow = () => content.evaluate(node => node.scrollHeight > node.clientHeight);
  await expect.poll(hasVerticalOverflow).toBe(false);
  const collapsedSize = await drawerSize();
  const moreEvidence = drawer.getByText("更多商品与卖家证据", { exact: true });
  await moreEvidence.click();
  await expect(drawer.getByRole("heading", { name: "AI 选购判断", exact: true })).toBeVisible();
  await expect(drawer.getByText("卖家自述：自用闲置，键盘有使用痕迹。", { exact: true })).toBeVisible();
  const seller = drawer.getByRole("region", { name: "卖家研究", exact: true });
  await expect(seller.getByText("100.00%", { exact: true })).toBeVisible();
  await expect(seller.getByText("来闲鱼9年1个月", { exact: true })).toBeVisible();
  await expect(seller.getByText("平台信用展示", { exact: true })).toHaveCount(0);
  await expect(seller.getByText("尚无已完成的卖家研究结论。", { exact: true })).toBeVisible();
  await expect.poll(hasVerticalOverflow).toBe(true);
  expect(await content.evaluate(node => node.offsetWidth - node.clientWidth)).toBeGreaterThan(0);
  expect(await drawerSize()).toEqual(collapsedSize);
  await expect(drawer.getByText("null", { exact: true })).toHaveCount(0);
  await expect(drawer.getByText("未记录", { exact: true })).toHaveCount(0);
  const diagnostics = drawer.locator(".le-diagnostics");
  await expect(diagnostics).not.toHaveAttribute("open"); await expect(diagnostics.getByText("详情快照记录")).toBeHidden();
  await seller.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("seller-saved-evidence.png") });
  await diagnostics.locator("summary").first().click(); await expect(diagnostics.getByText("详情快照记录")).toBeVisible();
  expect(await drawer.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await moreEvidence.click();
  await expect.poll(hasVerticalOverflow).toBe(false);
  expect(await drawerSize()).toEqual(collapsedSize);
  await page.keyboard.press("Escape"); await expect(drawer).toHaveCount(0);
  expect(writes).toEqual([]);
});

test("AI summary distinguishes seller claims, missing evidence and report membership", async ({ page }, info) => {
  await page.route("**/api/projects/10/overview", async route => {
    const response = await route.fetch({ maxRetries: 2 }); const data = await response.json();
    data.cards.sort((a: { listing_id: number }, b: { listing_id: number }) => b.listing_id - a.listing_id);
    const id = data.cards[0].listing_id;
    data.cards[0].research_state = "evaluated";
    data.report = { id: 20, candidate_ids_json: JSON.stringify([id]), content: "批次报告，仅用于上下文", snapshot_at: "2026-10-22T00:00:00Z", created_at: "2026-10-22T00:01:00Z", limited: 1 };
    data.studies = [{ id: 18, kind: "initial", state: "completed", listing_ids: [id], snapshot_at: "2026-10-22T00:00:00Z", created_at: "2026-10-22T00:00:00Z", finished_at: "2026-10-22T00:01:00Z", error: null,
      result: { content: "批次报告", candidate_ids: [id], research: { criteria: [
        { criterion_id: "memory", description: "内存要求", priority: "hard", source_refs: ["task_goal"], source_message_ids: [] },
        { criterion_id: "repair", description: "维修情况", priority: "hard", source_refs: ["task_goal"], source_message_ids: [] }],
        assessments: [{ listing_id: id, conclusion: "conditional", summary: "配置描述可参考，维修情况待核对", judgments: [
          { criterion_id: "memory", status: "MET", source_type: "seller_claim", reason: "卖家称内存16GB，尚未实物核对", evidence_refs: ["candidate:1"] },
          { criterion_id: "repair", status: "UNKNOWN", source_type: "missing", reason: "缺少可核验的维修记录", evidence_refs: [] }],
        }] } } }];
    data.studies[0].goal_revision = data.goal_context.current_revision;
    data.report.goal_revision = data.goal_context.current_revision;
    data.goal_context.report_current = true; data.goal_context.calibration = "current";
    await route.fulfill({ json: data });
  });
  await page.goto("/projects/10?view=products"); await page.locator(".sp-product-cell").first().click();
  const drawer = page.getByRole("dialog", { name: "商品详情", exact: true }); const summary = drawer.locator(".le-ai");
  await drawer.getByText("更多商品与卖家证据", { exact: true }).click();
  await expect(summary.getByText("有条件考虑", { exact: true })).toBeVisible();
  await expect(summary.getByText("符合（据当前证据） · 卖家自述 · 实物待核实", { exact: true })).toBeVisible();
  await expect(summary.getByText("未知，待核实 · 信息缺失", { exact: true })).toBeVisible();
  await expect(summary.getByText(/目标版本及商品证据是否适用需结合当前研究状态核对/)).toBeVisible();
  await expect(summary.getByText("批次报告，仅用于上下文", { exact: true })).toBeHidden();
  await summary.getByText("查看引用依据（1）", { exact: true }).click();
  await expect(summary.getByText(/尚未返回对应输入原文/)).toBeVisible();
  await summary.scrollIntoViewIfNeeded(); await page.screenshot({ path: info.outputPath("ai-judgment-evidence.png") });
  expect(await drawer.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
});

test("unreadable seller data remains unknown while product evidence stays usable", async ({ page }) => {
  await page.route("**/api/projects/10/listings/*/seller", route => route.fulfill({ status: 503, json: { detail: "暂不可用" } }));
  await page.goto("/projects/10?view=products"); await page.locator(".sp-product-cell").first().click();
  const drawer = page.getByRole("dialog", { name: "商品详情", exact: true });
  await drawer.getByText("更多商品与卖家证据", { exact: true }).click();
  await expect(drawer.getByRole("alert")).toContainText("不能据此判断研究是否完成", { timeout: 15000 });
  await expect(drawer.getByText("尚无已完成的卖家研究结论。", { exact: true })).toHaveCount(0);
  await expect(drawer.getByRole("link", { name: "打开闲鱼商品页面" })).toBeVisible();
});
