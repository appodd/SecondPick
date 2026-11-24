import { expect, test } from "@playwright/test";
import type { Investigation } from "../src/api/investigationClient";

test("project authorization replaces individual detail confirmation", async ({ page }) => {
  const task = 10;
  const endpoint = `**/api/projects/${task}/investigations`;
  const policy = { enabled: false, active: false, goal_revision: 1, revision: 0, daily_limit: 2 };
  const requests: string[] = [];
  await page.route(`${endpoint}/automatic-detail`, async route => {
    requests.push(route.request().method());
    expect(route.request().postDataJSON()).toEqual({confirmed: true, enabled: true, goal_revision: 1, expected_revision: 0});
    Object.assign(policy, {enabled: true, active: true, revision: 1});
    await route.fulfill({json: policy});
  });
  await page.route(endpoint, route => route.fulfill({json: {items: [], automatic_detail: policy}}));
  await page.route(`${endpoint}/suggestions`, route => route.fulfill({json: {items: [{
    listing_id: 1879, goal_revision: 1, evidence_key: "a".repeat(64), kind: "detail",
    plan: {title: "隔离模拟商品", expected_information: ["完整描述"], manual_questions: [], seller_public_questions: []},
  }]}}));
  await page.route(`${endpoint}/collect-detail`, async route => {
    requests.push(route.request().url());
    await route.abort();
  });
  await page.goto(`/projects/${task}?view=research`);
  const attention = page.getByRole("region", {name:"待处理取证"});
  await expect(attention).toContainText("商品 #1879");
  await attention.getByRole("button", {name: "查看取证详情", exact: true}).click();
  const suggestions = page.getByRole("dialog", {name: "补充取证与调查建议"});
  await suggestions.getByRole("button", {name: "前往研究设置", exact: true}).click();
  const settings = page.getByRole("dialog", {name: "研究设置"});
  await expect(settings.getByRole("region", {name: "研究调度"}).getByRole("button", {name: /研究调度/})).toBeVisible();
  const detail = settings.getByRole("region", {name: "自动补充商品详情"});
  await expect(detail.getByText("未授权", {exact: true})).toBeVisible();
  await detail.getByRole("button", {name: "授权自动补充商品详情", exact: true}).click();
  await expect(detail.getByText("已授权", {exact: true})).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(attention).toHaveCount(0);
  expect(requests).toEqual(["PUT"]);
});

test("automatic collection is shown on its source study without a manual reminder", async ({ page }) => {
  const data = await (await page.request.get("/api/projects/10/overview")).json();
  data.studies = [{
    id: 42, kind: "incremental", origin: "automatic_incremental", state: "completed", listing_ids: [1879],
    goal_revision: data.goal_context?.current_revision, snapshot_at: "2026-10-24", created_at: "2026-10-24",
    result: { content: "需核对内存配置。", candidate_ids: [1879] }, error: null,
  }];
  await page.route("**/api/projects/10/overview", route => route.fulfill({ json: data }));
  await page.route("**/api/projects/10/investigations", route => route.fulfill({ json: {
    automatic_detail: { enabled: true, active: true, goal_revision: 1, revision: 1, daily_limit: 2 },
    items: [{
      id: 8, listing_id: 1879, kind: "detail", state: "new_evidence", outdated: false, goal_revision: 1,
      evidence_key: "a".repeat(64),
      job_id: 43, job_state: "completed", stage: "completed", error_code: null,
      plan: { title: "模拟商品", reason: "需核对内存配置", automatic_detail: { study_id: 42 },
        objective: "补充公开商品详情", capability: "模拟详情访问", evidence_gaps: ["内存配置"], expected_information: ["商品属性与版本"],
        manual_questions: [], seller_public_questions: [], source_study_ids: [42] },
      outcome: { new_evidence: true, updated_fields: ["attributes"] },
    } satisfies Investigation],
  } }));
  await page.route("**/api/projects/10/investigations/suggestions", route => route.fulfill({ json: { items: [] } }));
  await page.route("**/api/browser/jobs/43", route => route.fulfill({ status: 404, json: {} }));
  await page.goto("/projects/10?view=research");
  const study = page.locator("#research-run-42");
  await expect(study).toContainText("Agent 自动补充 · 商品 #1879 · 已获得新证据");
  await expect(page.getByRole("region", { name: "待处理取证" })).toHaveCount(0);
  await study.getByRole("button", { name: "查看取证记录" }).click();
  const drawer = page.getByRole("dialog", { name: "补充取证与调查建议" });
  await expect(drawer).toContainText("本次补到 商品属性与版本");
  await expect(drawer.getByText("建议依据", { exact: true })).toBeVisible();
  await expect(drawer.getByText(/需核对内存配置/)).toBeVisible();
  await expect(drawer.getByRole("button", { name: "补充商品详情", exact: true })).toHaveCount(0);
});

test("P1 scoped approval, results, refresh and narrow layout without AI", async ({ page }, info) => {
  let calls = 0, planned = false, busy = true;
  const writes: string[] = [];
  let item = { id: 1, listing_id: 1879, goal_revision: 1, evidence_key: "a".repeat(64), kind: "detail", state: "pending", outdated: false, job_id: null as number | null, job_state: null as string | null, stage: null as string | null, error_code: null,
    plan: { title: "隔离模拟 NS2 Pro 手柄", objective: "补充公开描述与图片链接", reason: "历史研究提名；关键公开证据缺失", evidence_gaps: ["完整描述"], expected_information: ["完整描述", "图片链接"], capability: "现有 BrowserJob 商品详情采集", manual_questions: ["能否提供摇杆测试视频？"], seller_public_questions: ["卖家主页公开评价"], source_study_ids: [49] }, outcome: {} };
  const result = () => ({ items: planned ? [item] : [], skipped: [], max_listings: 3, automatic_research_held: item.state === "new_evidence" });
  await page.route("**/api/projects/10/investigations**", async route => {
    const url = route.request().url();
    if (url.endsWith("/suggestions")) return route.fulfill({ json: { items: planned ? [] : [
      { listing_id: item.listing_id, goal_revision: item.goal_revision, evidence_key: item.evidence_key, kind: item.kind, plan: item.plan },
    ] } });
    if (route.request().method() === "POST") {
      writes.push(url.split("/").at(-1)!);
      expect(url.endsWith("/collect-detail")).toBe(true);
      expect(route.request().postDataJSON()).toEqual({ confirmed: true, listing_id: 1879, goal_revision: 1, evidence_key: "a".repeat(64) });
      if (busy) {
        busy = false;
        return route.fulfill({ status:409, json:{ error:{ code:"browser_busy", message:"采集资源正忙，本次未创建调查任务。" } } });
      }
      calls++;
      planned = true;
      item = { ...item, state: "new_evidence", job_id: 91, job_state: "completed", stage: "completed",
        outcome: { new_evidence: true, detail_snapshot_ids: [301], updated_fields: ["attributes"], missing_fields: ["images"] } };
    }
    await route.fulfill({ json: result() });
  });
  await page.route("**/api/browser/jobs/91**", route => route.fulfill({ json: route.request().url().endsWith("/audit") ? { job_id:91,items:[],has_more:false } :
    { id:91,kind:"collection",task_id:10,request_id:5,retry_of:null,query:"",max_pages:1,actions:["detail"],listing_ids:[1879],state:"completed",stage:"completed",error_code:null,error_detail:null,result:{run_ids:[1],listing_count:1},verify_requested:false,stop_requested:false,created_at:"2026-10-24",completed_at:"2026-10-24",analysis_operation_id:null } }));
  let aiCalls = 0; page.on("request", req => { if (req.method()==="POST" && /\/studies(?:\?|$)/.test(req.url())) aiCalls++; });
  await page.goto("/projects/10?view=research");
  const attention = page.getByRole("region", {name:"待处理取证"});
  const entry = attention.getByRole("button", {name:"查看取证详情",exact:true});
  await expect(attention).toContainText("商品 #1879");
  await entry.click();
  await expect(page.getByRole("dialog", {name:"补充取证与调查建议"})).toBeVisible();
  await expect(page.locator("main .app-shell__drawer-trigger")).toHaveCount(0);
  const panel=page.getByRole("region",{name:"调查建议与执行"});
  await expect(panel.getByText("能否提供摇杆测试视频？",{exact:true})).toBeVisible();
  expect(writes).toEqual([]);
  await panel.getByRole("button",{name:"补充商品详情"}).click();
  await expect(panel.getByText(/访问商品 #1879 的闲鱼详情一次/)).toBeVisible();
  expect(writes).toEqual([]);
  await panel.getByRole("button",{name:"取消",exact:true}).click();
  await page.keyboard.press("Escape");
  await expect(entry).toBeFocused();
  expect(writes).toEqual([]);
  await entry.click();
  await panel.getByRole("button",{name:"补充商品详情"}).click();
  await panel.getByRole("button",{name:"确认访问一次"}).click();
  await expect(panel.getByRole("alert")).toContainText("采集资源正忙");
  await expect(attention).toContainText("商品 #1879");
  await panel.getByRole("button",{name:"确认访问一次"}).click();
  await expect(panel.getByText("已获得新证据",{exact:true})).toBeVisible();
  await expect(panel.getByText("本次补到 商品属性与版本",{exact:true})).toBeVisible();
  await expect(panel.getByText("仍缺 商品图片链接",{exact:true})).toBeVisible();
  const audit = panel.locator("details.collection-audit");
  await expect(audit.getByText("访问与验证记录", { exact: true })).toBeVisible();
  await expect(audit).not.toHaveAttribute("open");
  await audit.getByText("访问与验证记录", { exact: true }).click();
  await expect(audit.getByText(/本次执行暂无记录/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(attention).toHaveCount(0);
  await page.reload();
  await expect(attention).toHaveCount(0);
  expect(calls).toBe(1); expect(aiCalls).toBe(0);
  await page.screenshot({path:info.outputPath("p1-investigations.png")});
  expect(await page.evaluate(() => document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
});

test("one reminder prioritizes verification and opens the shared investigation drawer", async ({ page }, info) => {
  const endpoint = "**/api/projects/10/investigations";
  const plan = { title: "模拟商品", objective: "补充商品详情", reason: "模拟证据缺口",
    expected_information: ["商品属性与版本", "图片链接"], source_study_ids: [], manual_questions: [], seller_public_questions: [] };
  const record = { kind: "detail", goal_revision: 1, evidence_key: "a".repeat(64), outdated: false,
    job_id: null, job_state: null, stage: null, error_code: null, outcome: {}, plan };
  await page.route(endpoint, route => route.fulfill({ json: { items: [
    { ...record, id: 1, listing_id: 1879, state: "pending" },
    { ...record, id: 2, listing_id: 1881, state: "running", job_id: 42, job_state: "running", stage: "waiting_verification" },
  ] } }));
  await page.route(`${endpoint}/suggestions`, route => route.fulfill({ json: { items: [
    { ...record, listing_id: 1887 },
    { ...record, kind: "manual", listing_id: 1889 },
  ] } }));
  await page.route("**/api/browser/jobs/42", route => route.fulfill({ status: 404, json: {} }));
  await page.goto("/projects/10?view=research");
  const attention = page.getByRole("region", { name: "待处理取证" });
  await expect(attention).toContainText("取证等待安全验证 · 商品 #1881");
  await expect(attention).toContainText("还有 2 项待处理");
  await expect(attention.getByRole("button")).toHaveCount(1);
  await expect(attention).not.toContainText("#1879");
  await expect(page.locator(".sp-research-resources")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("research-attention-preview.png") });
  await attention.getByRole("button", { name: "查看验证要求" }).click();
  const drawer = page.getByRole("dialog", { name: "补充取证与调查建议" });
  await expect(drawer.getByRole("article").first()).toContainText("#1881");
  await expect(drawer.getByRole("button", { name: "已在浏览器完成验证，继续" })).toBeVisible();
  await expect(drawer).toContainText("#1879");
  await expect(drawer).toContainText("#1887");
  await page.screenshot({ path: info.outputPath("research-attention-drawer.png") });
});
